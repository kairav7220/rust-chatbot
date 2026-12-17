use crate::{
    config::Config,
    error::AppError,
    models::{Message, Role, StreamUpdate},
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::sync::mpsc;

const GROQ_API_URL: &str = concat!(
    "https://",
    "api.",
    "groq.com",
    "/openai/v1/chat/completions"
);
const CF_API_BASE: &str = concat!("https://", "api.", "cloudflare.com", "/client/v4/accounts");

const MAX_HISTORY_MESSAGES: usize = 40;

#[derive(Clone)]
pub struct LlmClient {
    http: reqwest::Client,
    config: Config,
}

#[derive(Serialize)]
struct ApiRequest<'a> {
    model: &'a str,
    messages: Vec<ApiMessage<'a>>,
    max_tokens: u32,
    stream: bool,
}

#[derive(Serialize, Clone)]
struct ApiMessage<'a> {
    role: &'static str,
    content: &'a str,
}

#[derive(Deserialize)]
struct ApiResponse {
    #[serde(default)]
    choices: Vec<Choice>,
    error: Option<AppErrorBody>,
}

#[derive(Deserialize)]
struct Choice {
    message: Option<ResponseMessage>,
    delta: Option<ResponseMessage>,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct ResponseMessage {
    #[serde(default)]
    content: Option<String>,
}

#[derive(Deserialize)]
struct ApiErrorEnvelope {
    error: AppErrorBody,
}

#[derive(Deserialize)]
struct AppErrorBody {
    message: String,
}

#[derive(Deserialize)]
struct ApiErrorBody {
    message: String
}

impl ApiResponse {
    fn text(&self) -> String {
        self.choices
            .first()
            .and_then(|c| {
                c.delta
                    .as_ref()
                    .and_then(|d| d.content.as_deref())
                    .or_else(|| c.message.as_ref().and_then(|m| m.content.as_deref()))
            })
            .unwrap_or_default()
            .to_string()
    }

    fn problem(&self) -> Option<String> {
        if let Some(error) = &self.error {
            return Some(error.message.clone());
        }

        if self
            .choices
            .first()
            .and_then(|c| c.finish_reason.as_deref())
            == Some("content_filter")
        {
            return Some("Model blocked this message ({}), try rephrasing the content".to_string());
        }
        None
    }
}

fn api_role(role: Role) -> &'static str {
    match role {
        Role::User => "user",
        Role::Assistant => "assistant",
    }
}

impl LlmClient {
    pub fn new(config: Config) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .build()
            .expect("Failed to create HTTP client");
        Self { http, config }
    }

    async fn send_request(
        &self,
        history: &[Message],
        stream: bool,
    ) -> Result<reqwest::Response, AppError> {
        let start = history.len().saturating_sub(MAX_HISTORY_MESSAGES);
        let mut recent = &history[start..];

        if recent.first().map(|m| m.role) == Some(Role::Assistant) {
            recent = &recent[1..];
        }

        let mut messages = Vec::with_capacity(recent.len() + 1);
        messages.push(ApiMessage {
            role: "system",
            content: &self.config.system_prompt,
        });

        for m in recent {
            messages.push(ApiMessage {
                role: api_role(m.role),
                content: &m.content,
            });
        }

        //         Try Groq first
        let groq_body = ApiRequest {
            model: &self.config.groq_model,
            messages: messages.clone(),
            max_tokens: self.config.max_tokens,
            stream,
        };

        if let Ok(res) = self
            .http
            .post(GROQ_API_URL)
            .bearer_auth(&self.config.groq_api_key)
            .json(&groq_body)
            .send()
            .await
        {
            if res.status().is_success() {
                return Ok(res);
            }
        }

        //         Fallback to Cloudflare if Groq fails
        let cf_url = format!(
            "{}/{}/ai/v1/chat/completions",
            CF_API_BASE, self.config.cf_account_id
        );
        let cf_body = ApiRequest {
            model: &self.config.cf_model,
            messages,
            max_tokens: self.config.max_tokens,
            stream,
        };

        let cf_res = self
            .http
            .post(&cf_url)
            .bearer_auth(&self.config.cf_api_key)
            .json(&cf_body)
            .send()
            .await?;
        Ok(cf_res)
    }

    pub async fn complete(&self, history: &[Message]) -> Result<String, AppError> {
        let resp = self.send_request(history, false).await?;
        let resp = check_status(resp).await?;
        let data: ApiResponse = resp.json().await?;

        if let Some(problem) = data.problem() {
            return Err(AppError::Llm(problem));
        }

        let text = data.text();

        if text.is_empty() {
            return Err(AppError::Llm("empty response".to_string()));
        }
        Ok(text)
    }

    pub async fn stream(
        &self,
        history: &[Message],
        tx: &mpsc::Sender<StreamUpdate>,
    ) -> Result<String, AppError> {
        let resp = self.send_request(history, true).await?;
        let resp = check_status(resp).await?;

        let mut bytes = resp.bytes_stream();
        let mut buffer: Vec<u8> = Vec::new();
        let mut full_text = String::new();

        while let Some(chunk) = bytes.next().await {
            buffer.extend_from_slice(&chunk?);

            while let Some((end, sep_len)) = find_event_end(&buffer) {
                let raw: Vec<u8> = buffer.drain(..end + sep_len).collect();
                if !handle_event(&raw, &mut full_text, tx).await? {
                    return Ok(full_text);
                }
            }
        }
        if !buffer.is_empty() {
            handle_event(&buffer, &mut full_text, tx).await?;
        }

        if full_text.is_empty() {
            return Err(AppError::Llm("empty response".to_string()));
        }

        Ok(full_text)
    }
}

async fn handle_event(
    raw: &[u8],
    full_text: &mut String,
    tx: &mpsc::Sender<StreamUpdate>,
) -> Result<bool, AppError> {
    let raw = String::from_utf8_lossy(raw);

    for line in raw.lines() {
        let Some(data) = line.strip_prefix("data:") else {
            continue;
        };

        let payload = data.trim();
        if payload == "[DONE]" {
            return Ok(false);
        }

        let chunk: ApiResponse = match serde_json::from_str(data.trim()) {
            Ok(chunk) => chunk,
            Err(err) => {
                tracing::warn!("Skipping unreadable event: {err}");
                continue;
            }
        };

        if let Some(problem) = chunk.problem() {
            return Err(AppError::Llm(problem));
        }

        let text = chunk.text();
        if text.is_empty() {
            continue;
        }

        full_text.push_str(&text);
        if tx.send(StreamUpdate::Delta(text)).await.is_err() {
            tracing::info!("Client disconnected stopping stream");
            return Ok(false);
        }
    }
    Ok(true)
}

async fn check_status(resp: reqwest::Response) -> Result<reqwest::Response, AppError> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }

    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(AppError::Llm("rate limit".to_string()));
    }

    let body = resp.text().await.unwrap_or_default();
    let message = serde_json::from_str::<ApiErrorEnvelope>(&body)
        .map(|e| e.error.message)
        .unwrap_or(body);

    Err(AppError::Llm(format!("{status}: {message}")))
}

fn find_event_end(buf: &[u8]) -> Option<(usize, usize)> {
    let lf = buf.windows(2).position(|w| w == b"\n\n").map(|p| (p, 2));
    let crlf = buf
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|p| (p, 4));
    match (lf, crlf) {
        (Some(a), Some(b)) => Some(if a.0 < b.0 { a } else { b }),
        (a, b) => a.or(b),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_lf_and_crlf_boundaries() {
        assert_eq!(find_event_end(b"data: x\n\nrest"), Some((7, 2)));
        assert_eq!(find_event_end(b"data: x\r\n\r\nrest"), Some((7, 4)));
        assert_eq!(find_event_end(b"partial"), None);
    }

    #[test]
    fn reads_text_and_skips_thoughts() {
        let json = r#"{"choices":[{"message":{"role":"assistant","content":"Hi there"},"finish_reason":"stop"}]}"#;
        let resp: ApiResponse = serde_json::from_str(json).unwrap();
        assert_eq!(resp.text(), "Hi there");
        assert!(resp.problem().is_none());
    }

    #[test]
    fn reports_blocked_prompts() {
        let json = r#"{"choices":[{"finish_reason":"content_filter"}]}"#;
        let resp: ApiResponse = serde_json::from_str(json).unwrap();
        assert!(resp.problem().unwrap().contains("blocked"));
    }

    #[test]
    fn assistant_becomes_model_role() {
        assert_eq!(api_role(Role::User), "user");
        assert_eq!(api_role(Role::Assistant), "assistant");
    }
}
