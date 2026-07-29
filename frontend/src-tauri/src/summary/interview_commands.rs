//! Interview mode "Ask" command: given the accumulated transcript, find and
//! answer the last question in it using the user's configured summary LLM.
//!
//! This intentionally bypasses the chunk/combine/template pipeline in
//! `processor.rs` — interview-mode transcripts are expected to be short
//! enough to send whole, and this is a one-shot Q&A, not a meeting summary.

use reqwest::Client;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

use crate::database::repositories::setting::SettingsRepository;
use crate::repo_index::query::fetch_repo_context;
use crate::state::AppState;
use crate::summary::llm_client::generate_summary;
use crate::summary::llm_config::{resolve_interview_llm_config, resolve_vision_llm_config};
use crate::summary::processor::clean_llm_markdown_output;
use crate::summary::vision_client::extract_question_from_image;

/// Transcript text longer than this is truncated to its tail before being sent to the
/// LLM, since the last question is virtually always near the end and this keeps Ask
/// well within context limits for smaller/local models.
const MAX_TRANSCRIPT_CHARS: usize = 12_000;

/// Default persona/domain instruction, editable by the user in Settings > Interview.
const ASK_SYSTEM_PROMPT_PREFIX_DEFAULT: &str =
    "You're in a Rust programming language interview, try to answer the questions with examples.";

/// Fixed find-and-answer-as-JSON contract. Always appended last, after the (possibly
/// user-edited) persona text, so JSON parsing stays reliable regardless of what the
/// user writes above it.
const ASK_JSON_INSTRUCTIONS: &str = r#"You are given a transcript excerpt from a live conversation. Find the LAST question asked by any speaker and answer it concisely and helpfully, using the persona/context above if provided. Respond with STRICT JSON only, no markdown code fences, in exactly this shape: {"question": "<the question text>", "answer": "<your answer>"}. If no question is present anywhere in the transcript, respond exactly with: {"question": null, "answer": null}"#;

/// Fixed instruction for answering a single, already-known question directly (used by
/// screenshot extraction, where the question was already read from the image) — plain
/// text response, no JSON, since there's no "find the question" step to verify.
const ASK_SPECIFIC_QUESTION_INSTRUCTIONS: &str = "Answer the specific question given below concisely and helpfully, using the persona/context above if provided. Use the transcript excerpt as optional supporting context only if relevant - the question itself is authoritative. Respond in plain text with just the answer: no JSON, no markdown code fences, no restating the question.";

#[derive(Debug, Serialize, Deserialize)]
pub struct InterviewAnswer {
    pub question_context: String,
    pub answer: String,
}

#[derive(Debug, Deserialize)]
struct AskLlmResponse {
    question: Option<String>,
    answer: Option<String>,
}

#[tauri::command]
pub async fn ask_interview_question<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    transcript_text: String,
) -> Result<InterviewAnswer, String> {
    let trimmed = transcript_text.trim();
    if trimmed.is_empty() {
        return Err("No transcript available yet to ask a question about.".to_string());
    }

    let truncated = if trimmed.len() > MAX_TRANSCRIPT_CHARS {
        let start = trimmed.len() - MAX_TRANSCRIPT_CHARS;
        // Avoid splitting in the middle of a UTF-8 character
        let safe_start = (start..trimmed.len())
            .find(|&i| trimmed.is_char_boundary(i))
            .unwrap_or(start);
        &trimmed[safe_start..]
    } else {
        trimmed
    };

    let pool = state.db_manager.pool();

    let interview_settings = SettingsRepository::get_interview_settings(pool)
        .await
        .map_err(|e| format!("Failed to load interview settings: {e}"))?;

    let persona = interview_settings
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(ASK_SYSTEM_PROMPT_PREFIX_DEFAULT);
    let system_prompt = format!("{persona}\n\n{ASK_JSON_INSTRUCTIONS}");

    let (resolved, model_name) = resolve_interview_llm_config(pool).await?;

    let repo_context = fetch_repo_context(pool, truncated).await;
    let user_prompt = match &repo_context {
        Some(context) => format!("{truncated}\n\n{context}"),
        None => truncated.to_string(),
    };

    let app_data_dir = app.path().app_data_dir().ok();
    let client = Client::new();

    let raw = generate_summary(
        &client,
        &resolved.provider,
        &model_name,
        &resolved.api_key,
        &system_prompt,
        &user_prompt,
        resolved.ollama_endpoint.as_deref(),
        resolved.custom_openai_endpoint.as_deref(),
        resolved.custom_openai_max_tokens,
        resolved.custom_openai_temperature,
        resolved.custom_openai_top_p,
        app_data_dir.as_ref(),
        None,
    )
    .await?;

    let cleaned = clean_llm_markdown_output(&raw);
    let parsed: AskLlmResponse = serde_json::from_str(&cleaned)
        .map_err(|e| format!("Model returned an unexpected response: {e}"))?;

    match (parsed.question, parsed.answer) {
        (Some(q), Some(a)) if !q.trim().is_empty() && !a.trim().is_empty() => {
            Ok(InterviewAnswer {
                question_context: q,
                answer: a,
            })
        }
        _ => Err("No question found in the transcript yet.".to_string()),
    }
}

/// Answers a single, already-known question directly, skipping the "find the last
/// question" search entirely — used by screenshot extraction, where the question was
/// already read from an image. Always resolves the regular interview text model
/// (never the vision override), so the answering step follows the user's normal
/// (possibly local/Ollama) interview setup regardless of which provider read the screenshot.
async fn answer_specific_question(
    pool: &SqlitePool,
    app_data_dir: Option<&PathBuf>,
    question: &str,
    transcript_context: &str,
) -> Result<InterviewAnswer, String> {
    let interview_settings = SettingsRepository::get_interview_settings(pool)
        .await
        .map_err(|e| format!("Failed to load interview settings: {e}"))?;

    let persona = interview_settings
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(ASK_SYSTEM_PROMPT_PREFIX_DEFAULT);
    let system_prompt = format!("{persona}\n\n{ASK_SPECIFIC_QUESTION_INSTRUCTIONS}");

    let trimmed_context = transcript_context.trim();
    let user_prompt = if trimmed_context.is_empty() {
        format!("Question to answer: {question}")
    } else {
        let truncated_context = if trimmed_context.len() > MAX_TRANSCRIPT_CHARS {
            let start = trimmed_context.len() - MAX_TRANSCRIPT_CHARS;
            let safe_start = (start..trimmed_context.len())
                .find(|&i| trimmed_context.is_char_boundary(i))
                .unwrap_or(start);
            &trimmed_context[safe_start..]
        } else {
            trimmed_context
        };
        format!("Question to answer: {question}\n\nTranscript context (optional):\n{truncated_context}")
    };

    let repo_context = fetch_repo_context(pool, question).await;
    let user_prompt = match &repo_context {
        Some(context) => format!("{user_prompt}\n\n{context}"),
        None => user_prompt,
    };

    let (resolved, model_name) = resolve_interview_llm_config(pool).await?;
    let client = Client::new();

    let raw = generate_summary(
        &client,
        &resolved.provider,
        &model_name,
        &resolved.api_key,
        &system_prompt,
        &user_prompt,
        resolved.ollama_endpoint.as_deref(),
        resolved.custom_openai_endpoint.as_deref(),
        resolved.custom_openai_max_tokens,
        resolved.custom_openai_temperature,
        resolved.custom_openai_top_p,
        app_data_dir,
        None,
    )
    .await?;

    Ok(InterviewAnswer {
        question_context: question.to_string(),
        answer: clean_llm_markdown_output(&raw),
    })
}

/// Captures no image itself (the frontend already captured and previewed one via
/// `screenshot::capture::capture_screenshot`) — extracts the question shown in it via a
/// vision-capable LLM, then answers it using the regular interview model.
#[tauri::command]
pub async fn extract_and_answer_screenshot_question<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    image_base64: String,
    transcript_context: String,
) -> Result<InterviewAnswer, String> {
    let pool = state.db_manager.pool();

    let (vision_resolved, vision_model_name) = resolve_vision_llm_config(pool).await?;
    let client = Client::new();

    let question = extract_question_from_image(
        &client,
        &vision_resolved.provider,
        &vision_model_name,
        &vision_resolved.api_key,
        &image_base64,
    )
    .await?;

    let trimmed_question = question.trim();
    if trimmed_question.is_empty() || trimmed_question.eq_ignore_ascii_case("no question found.") {
        return Err("No question found in the screenshot.".to_string());
    }

    let app_data_dir = app.path().app_data_dir().ok();
    answer_specific_question(pool, app_data_dir.as_ref(), trimmed_question, &transcript_context).await
}
