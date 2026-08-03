//! Vision-capable LLM call for interview mode's screenshot question extraction.
//!
//! `generate_summary` (`llm_client.rs`) is text-only (`ChatMessage.content: String`), so
//! this is a deliberately separate, minimal request path — only OpenAI and Claude are
//! supported (the only two vision-capable providers this app configures credentials for).

use reqwest::{header, Client};
use std::time::Duration;

use crate::summary::llm_client::{provider_name, ChatResponse, ClaudeChatResponse, LLMProvider};

const REQUEST_TIMEOUT_DURATION: Duration = Duration::from_secs(120);

const VISION_EXTRACT_SYSTEM_PROMPT: &str = "You are shown a single screenshot from a live interview or conversation. Identify the interview question visible in the image (e.g. in a chat window, shared document, or coding prompt). Respond with ONLY the question text, verbatim if possible. If no question is visible, respond with exactly: No question found.";

/// Extracts the interview question shown in a screenshot. `image_base64` must be a JPEG
/// image, base64-encoded (see `screenshot::capture::capture_screenshot`).
pub async fn extract_question_from_image(
    client: &Client,
    provider: &LLMProvider,
    model_name: &str,
    api_key: &str,
    image_base64: &str,
) -> Result<String, String> {
    match provider {
        LLMProvider::OpenAI => {
            extract_via_openai_compatible(
                client,
                "https://api.openai.com/v1/chat/completions",
                model_name,
                api_key,
                image_base64,
            )
            .await
        }
        LLMProvider::Claude => extract_via_claude(client, model_name, api_key, image_base64).await,
        other => Err(format!(
            "Vision is not supported for provider {}. Pick OpenAI or Claude for screenshot extraction in Settings > Interview.",
            provider_name(other)
        )),
    }
}

async fn extract_via_openai_compatible(
    client: &Client,
    api_url: &str,
    model_name: &str,
    api_key: &str,
    image_base64: &str,
) -> Result<String, String> {
    let mut headers = header::HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        format!("Bearer {api_key}")
            .parse()
            .map_err(|_| "Invalid authorization header".to_string())?,
    );
    headers.insert(
        header::CONTENT_TYPE,
        "application/json"
            .parse()
            .map_err(|_| "Invalid content type".to_string())?,
    );

    let body = openai_vision_request_body(model_name, image_base64);

    let response = client
        .post(api_url)
        .headers(headers)
        .json(&body)
        .timeout(REQUEST_TIMEOUT_DURATION)
        .send()
        .await
        .map_err(|e| format!("Failed to send request to LLM: {e}"))?;

    if !response.status().is_success() {
        let error_body = response
            .text()
            .await
            .unwrap_or_else(|_| "Unknown error".to_string());
        return Err(format!("Vision API request failed: {error_body}"));
    }

    let chat_response = response
        .json::<ChatResponse>()
        .await
        .map_err(|e| format!("Failed to parse vision LLM response: {e}"))?;

    let content = chat_response
        .choices
        .get(0)
        .ok_or("No content in vision LLM response")?
        .message
        .content
        .trim();

    Ok(content.to_string())
}

fn openai_vision_request_body(model_name: &str, image_base64: &str) -> serde_json::Value {
    serde_json::json!({
        "model": model_name,
        "messages": [
            { "role": "system", "content": VISION_EXTRACT_SYSTEM_PROMPT },
            { "role": "user", "content": [
                { "type": "text", "text": "What is the interview question shown in this screenshot?" },
                { "type": "image_url", "image_url": { "url": format!("data:image/jpeg;base64,{image_base64}") } }
            ] }
        ],
        "max_completion_tokens": 500
    })
}

async fn extract_via_claude(
    client: &Client,
    model_name: &str,
    api_key: &str,
    image_base64: &str,
) -> Result<String, String> {
    let mut headers = header::HeaderMap::new();
    headers.insert(
        "x-api-key",
        api_key
            .parse()
            .map_err(|_| "Invalid API key format".to_string())?,
    );
    headers.insert(
        "anthropic-version",
        "2023-06-01"
            .parse()
            .map_err(|_| "Invalid anthropic version".to_string())?,
    );
    headers.insert(
        header::CONTENT_TYPE,
        "application/json"
            .parse()
            .map_err(|_| "Invalid content type".to_string())?,
    );

    let body = serde_json::json!({
        "model": model_name,
        "max_tokens": 500,
        "system": VISION_EXTRACT_SYSTEM_PROMPT,
        "messages": [
            { "role": "user", "content": [
                { "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": image_base64 } },
                { "type": "text", "text": "What is the interview question shown in this screenshot?" }
            ] }
        ]
    });

    let response = client
        .post("https://api.anthropic.com/v1/messages")
        .headers(headers)
        .json(&body)
        .timeout(REQUEST_TIMEOUT_DURATION)
        .send()
        .await
        .map_err(|e| format!("Failed to send request to LLM: {e}"))?;

    if !response.status().is_success() {
        let error_body = response
            .text()
            .await
            .unwrap_or_else(|_| "Unknown error".to_string());
        return Err(format!("Vision API request failed: {error_body}"));
    }

    let chat_response = response
        .json::<ClaudeChatResponse>()
        .await
        .map_err(|e| format!("Failed to parse vision LLM response: {e}"))?;

    let content = chat_response
        .content
        .get(0)
        .ok_or("No content in vision LLM response")?
        .text
        .trim();

    Ok(content.to_string())
}

#[cfg(test)]
mod tests {
    use super::openai_vision_request_body;

    #[test]
    fn openai_vision_request_uses_completion_token_parameter() {
        let body = openai_vision_request_body("gpt-5.6-luna", "encoded-image");

        assert_eq!(body["model"], "gpt-5.6-luna");
        assert_eq!(body["max_completion_tokens"], 500);
        assert!(body.get("max_tokens").is_none());
        assert_eq!(
            body["messages"][1]["content"][1]["image_url"]["url"],
            "data:image/jpeg;base64,encoded-image"
        );
    }
}
