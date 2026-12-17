use crate::{
    error::AppError,
    models::{Conversation, ConversationSummary, Message},
};
use std::{collections::HashMap, fmt::Display, path::PathBuf, sync::Arc};
use tokio::sync::{Mutex, RwLock};
use uuid::Uuid;
use chrono::{Duration, Utc};
use reqwest::Client;
use serde::Deserialize;

#[derive(Clone)]
pub struct Store {
    inner: Arc<RwLock<HashMap<Uuid, Conversation>>>,
    path: PathBuf,
    save_lock: Arc<Mutex<()>>,
    http: Client,
    redis_url: Option<String>,
    redis_token: Option<String>,
    max_bytes: usize,
    retention_days: i64,
}

fn storage_err(e: impl Display) -> AppError {
    AppError::Storage(format!("Storage error: {}", e.to_string()))
}

fn prune(map: &mut HashMap<Uuid, Conversation>, max_bytes: usize, retention_days: i64) {
    const MAX_MESSAGES: usize = 80;
    for convo in map.values_mut() {
        if convo.messages.len() > MAX_MESSAGES {
            let start = convo.messages.len() - MAX_MESSAGES;
            convo.messages.drain(..start);
        }
    }

    if retention_days > 0 {
        let cutoff = Utc::now() - Duration::days(retention_days);
        map.retain(|_, convo| convo.updated_at >= cutoff);
    }

    loop {
        let all: Vec<&Conversation> = map.values().collect();
        let size = serde_json::to_string_pretty(&all).map(|s| s.len()).unwrap_or(0);
        if size <= max_bytes || map.is_empty() {
            break;
        }
        let oldest = map.values().min_by(|a, b| a.updated_at.cmp(&b.updated_at)).map(|c| c.id);
        match oldest {
            Some(id) => { map.remove(&id); }
            None => break,
        }
    }
}


impl Store {
    //     load from disk or start empty
    pub async fn load(
        path: impl Into<PathBuf>,
        max_bytes: usize,
        retention_days: i64,
        redis_url: Option<String>,
        redis_token: Option<String>,
    ) -> Self {
        let path = path.into();
        let http = Client::new();
        if redis_url.is_some() && redis_token.is_some() {
            tracing::info!("Using Upstash Redis storage");
        } else {
            tracing::info!("Using local file storage");
        }

        #[derive(Deserialize)]
        struct RedisResponse { result: Option<String>, error: Option<String> }

        let conversations: Vec<Conversation> = if let (Some(url), Some(token)) = (&redis_url, &redis_token) {
            let body = serde_json::json!(["GET", "cody:conversations"]).to_string();
            match http.post(url)
                .header("Authorization", format!("Bearer {token}"))
                .header("Content-Type", "application/json")
                .body(body)
                .send().await {
                Ok(res) if res.status().is_success() => match res.json::<RedisResponse>().await {
                    Ok(data) => match data.error {
                        Some(err) => { tracing::warn!("Upstash error: {err}"); Vec::new() }
                        None => data.result.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default(),
                    },
                    Err(err) => { tracing::warn!("Bad Upstash response: {err}"); Vec::new() }
                },
                Ok(res) => { tracing::warn!("Upstash read failed: {}", res.status()); Vec::new() }
                Err(err) => { tracing::warn!("Upstash request failed: {err}"); Vec::new() }
            }
        } else {
            match tokio::fs::read_to_string(&path).await {
                Ok(text) => serde_json::from_str(&text).unwrap_or_else(|err| {
                    tracing::warn!("Could not read {}: {err}", path.display());
                    Vec::new()
                }),
                Err(_) => Vec::new(),
            }
        };

        tracing::info!("Loaded {} conversation(s)", conversations.len());

        let map = conversations.into_iter().map(|c| (c.id, c)).collect();

        Self {
            inner: Arc::new(RwLock::new(map)),
            path,
            save_lock: Arc::new(Mutex::new(())),
            max_bytes,
            retention_days,
            http,
            redis_url,
            redis_token,
        }
    }

    //     write to disk safely
    async fn persist(&self) -> Result<(), AppError> {
        let _guard = self.save_lock.lock().await;

        let json = {
            let mut map = self.inner.write().await;
            prune(&mut map, self.max_bytes, self.retention_days);
            let all: Vec<&Conversation> = map.values().collect();
            serde_json::to_string_pretty(&all).map_err(storage_err)?
        };

        if let (Some(url), Some(token)) = (&self.redis_url, &self.redis_token) {
            let body = serde_json::json!(["SET", "cody:conversations", json]).to_string();
            self.http.post(url)
                .header("Authorization", format!("Bearer {token}"))
                .header("Content-Type", "application/json")
                .body(body)
                .send()
                .await
                .map_err(storage_err)?
                .error_for_status()
                .map_err(storage_err)?;
        } else {
            if let Some(parent) = self.path.parent() {
                if !parent.as_os_str().is_empty() {
                    tokio::fs::create_dir_all(parent)
                        .await
                        .map_err(storage_err)?;
                }
            }
            let tmp = self.path.with_extension("json.tmp");
            tokio::fs::write(&tmp, json).await.map_err(storage_err)?;
            tokio::fs::rename(&tmp, &self.path)
                .await
                .map_err(storage_err)?;
        }
        Ok(())
    }

    pub async fn list(&self) -> Vec<ConversationSummary> {
        let map = self.inner.read().await;
        let mut list: Vec<ConversationSummary> =
            map.values().map(ConversationSummary::from).collect();
        list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        list
    }

    pub async fn create(&self) -> Result<Conversation, AppError> {
        let convo = Conversation::new();
        self.inner.write().await.insert(convo.id, convo.clone());
        self.persist().await?;
        Ok(convo)
    }

    pub async fn get(&self, id: Uuid) -> Result<Conversation, AppError> {
        self.inner
            .read()
            .await
            .get(&id)
            .cloned()
            .ok_or(storage_err("Conversation not found"))
    }

    pub async fn delete(&self, id: Uuid) -> Result<(), AppError> {
        let removed = self.inner.write().await.remove(&id);
        if removed.is_none() {
            return Err(AppError::NotFound);
        }

        self.persist().await
    }

    pub async fn add_message(&self, id: Uuid, message: Message) -> Result<Conversation, AppError> {
        let updated = {
            let mut map = self.inner.write().await;
            let convo = map.get_mut(&id).ok_or(AppError::NotFound)?;
            convo.push(message);
            convo.clone()
        };
        self.persist().await?;
        Ok(updated)
    }

    pub async fn pop_last_message(&self, id: Uuid) -> Result<(), AppError> {
        {
            let mut map = self.inner.write().await;
            let convo = map.get_mut(&id).ok_or(AppError::NotFound)?;
            convo.messages.pop();
        }
        self.persist().await
    }
}
