use std::env;

#[derive(Debug, Clone)]
pub struct Config {
    pub groq_api_key: String,
    pub groq_model: String,
    pub cf_account_id: String,
    pub cf_api_key: String,
    pub cf_model: String,
    pub max_tokens: u32,
    pub system_prompt: String,
    pub port: u16,
    pub data_file: String,
    pub max_storage_bytes: usize,
    pub retention_days: i64,
    pub upstash_url: Option<String>,
    pub upstash_token: Option<String>,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        //         Load Groq API KEY from .env otherwise error
        let groq_api_key = env::var("GROQ_API_KEY")
            .map_err(|_| "GROQ_API_KEY environment variable not set".to_string())?;

        //         Load Groq Model from .env otherwise default to openai/gpt-oss-20b
        let groq_model =
            env::var("GROQ_MODEL").unwrap_or_else(|_| "openai/gpt-oss-20b".to_string());

        //         Load Cloudflare Account ID from .env otherwise error
        let cf_account_id = env::var("CLOUDFLARE_ACCOUNT_ID")
            .map_err(|_| "CLOUDFLARE_ACCOUNT_ID environment variable not set".to_string())?;

        //         Load Cloudflare API KEY from .env otherwise error
        let cf_api_key = env::var("CLOUDFLARE_API_KEY")
            .map_err(|_| "CLOUDFLARE_API_KEY environment variable not set".to_string())?;

        //         Load Cloudflare Model from .env otherwise default to @cf/openai/gpt-oss-20b
        let cf_model =
            env::var("CLOUDFLARE_MODEL").unwrap_or_else(|_| "@cf/openai/gpt-oss-20b".to_string());

        //         Read MAX_TOKENS otherwise default to 1024
        let max_tokens = env::var("MAX_TOKENS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(1024);

        //         Load SYSTEM_PROMPT from .env otherwise default to instructions
        let system_prompt = env::var("SYSTEM_PROMPT").unwrap_or_else(|_| "You are Cody. A friendly, sassy, helpful assistant. Keep answers clear and concise.".to_string());

        //         Load PORT or default to 3000
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(3000);

        //         Load Data File otherwise default to conversations.json
        let data_file =
            env::var("DATA_FILE").unwrap_or_else(|_| "data/conversations.json".to_string());
//         Load MAX_STORAGE_BYTES or default to 80 KB
        let max_storage_bytes = env::var("MAX_STORAGE_BYTES").ok().and_then(|v| v.parse().ok()).unwrap_or(80 * 1024);

//         Load RETENTION_DAYS or default to 20 days
        let retention_days = env::var("RETENTION_DAYS").ok().and_then(|v| v.parse().ok()).unwrap_or(20);

        let upstash_url = env::var("UPSTASH_REDIS_REST_URL").ok();
        let upstash_token = env::var("UPSTASH_REDIS_REST_TOKEN").ok();

        Ok(Self {
            groq_api_key,
            groq_model,
            cf_account_id,
            cf_api_key,
            cf_model,
            max_tokens: max_tokens as u32,
            system_prompt,
            port: port as u16,
            data_file,
            max_storage_bytes,
            retention_days,
            upstash_url,
            upstash_token,
        })
    }
}
