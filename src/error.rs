use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};

use serde_json::json;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum AppError {
    //     A chat ID that doesn't exist
    #[error("Conversation not found")]
    NotFound,

    //     User sends something invalid
    #[error("{0}")]
    BadRequest(String),
    //     Something went wrong talking to Model
    #[error("AI provider error: {0}")]
    Llm(String),

    //     Something went wrong saving or loading chats
    #[error("Chat storage error: {0}")]
    Storage(String),
}

impl IntoResponse for AppError {
    //     converts error into http response
    fn into_response(self) -> Response {
        let status = match &self {
            AppError::NotFound => StatusCode::NOT_FOUND, // 404 not found
            AppError::BadRequest(_) => StatusCode::BAD_REQUEST, // 400 you sent something wrong
            AppError::Llm(_) => StatusCode::BAD_GATEWAY, // 502 the service behind us failed
            AppError::Storage(_) => StatusCode::INTERNAL_SERVER_ERROR, // 500 something went wrong on our end
        };

        if status.is_server_error() {
            tracing::error!("{self}");
        }

        (
            status,
            Json(json!({
                "error": self.to_string()
            })),
        )
            .into_response()
    }
}

impl From<reqwest::Error> for AppError {
    fn from(err: reqwest::Error) -> Self {
        AppError::Llm(err.to_string())
    }
}
