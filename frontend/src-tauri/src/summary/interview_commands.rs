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
use crate::summary::llm_config::{resolve_extraction_llm_config, resolve_interview_llm_config, resolve_vision_llm_config};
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

/// System prompt for the rolling-summary compression step used on long interviews (see
/// `summarize_transcript_chunk`). Plain text response, no JSON.
const ROLLING_SUMMARY_SYSTEM_PROMPT: &str = "You are compressing a running interview transcript into a concise summary for later reference. Preserve every distinct question asked and the key points of each answer given. Be terse - this summary will be combined with more recent raw transcript text, not read on its own. Respond in plain text only: no markdown code fences, no headers, no preamble.";

/// Fixed find-questions-as-JSON contract for `extract_interview_questions`. Manually
/// triggered (an "Extract Questions" button, not a background timer) over the WHOLE
/// transcript window since the candidate's last extraction - one line per speech segment,
/// each prefixed with its [mm:ss] timestamp. Grouping related multi-part questions into one
/// item is the model's job precisely because it can see the whole window and the real gaps
/// between segments at once; splitting extraction into smaller per-segment/per-turn calls
/// (tried and abandoned) blinds each call to the others and defeats grouping whenever a
/// natural pause separates two related follow-ups, which is common in real speech.
const EXTRACT_QUESTIONS_JSON_INSTRUCTIONS: &str = r#"You are given the interviewer's transcript since the candidate last requested extraction - potentially several minutes of it, one line per speech segment, each prefixed with its timestamp in [mm:ss] format (time since the interview started). Using the interview persona/context given above, find every distinct GROUP of question(s) the interviewer asked in this window: technical questions, behavioral questions, requests to explain/design/code something, and follow-ups on the candidate's background all count, even if casually phrased. Timestamps are your PRIMARY signal for grouping, not wording: if consecutive lines are only a few seconds apart (roughly under 10 seconds) and on the same general topic, combine them into ONE item by default - do this even when each line is its own grammatically-complete sentence and there is no "and"/"also"/other linking word joining them, since real speech often asks connected follow-ups as separate short sentences with brief pauses, not one run-on sentence. For example, three separate lines like "[00:03] How would you design a rate limiter?", "[00:09] What trade-offs would you consider?", "[00:15] How would you test it?" are three parts of ONE connected line of questioning (same topic, only a few seconds apart each) and MUST be returned as a SINGLE combined item, never as three. Only start a new item when the topic clearly changes, or there is a large time gap (tens of seconds or more) with unrelated conversation in between. For each item, write out the COMPLETE combined question text, preserving every part and the interviewer's technical wording (you may smooth out disfluencies and transcription noise, and drop the timestamps themselves from the output text). Ignore statements, acknowledgements, filler, small talk, and pure logistics (e.g. "can you hear me?", "let's take a break"). You may also be given a list of PENDING questions already detected but not yet answered - do not re-report one of those unless this window adds new related content to it. Respond with STRICT JSON only, no markdown code fences, in exactly this shape: {"questions": [{"text": "<complete combined question text>"}]}. If nothing was asked, respond exactly with: {"questions": []}"#;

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

/// One question found by `extract_interview_questions`. `updates` is a legacy field from
/// the old incremental-excerpt contract (cross-cycle refinement links); the current
/// turn-based prompt no longer asks the model to produce it, so it defaults to `None` when
/// absent from the response - kept for wire compatibility with the frontend merge logic.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractedQuestionItem {
    pub text: String,
    #[serde(default)]
    pub updates: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ExtractQuestionsLlmResponse {
    questions: Vec<ExtractedQuestionItem>,
}

/// Best-effort repair for a JSON value that got cut off mid-generation - small local models
/// occasionally emit their end-of-generation token before finishing a response, leaving
/// valid-so-far JSON missing its closing braces/brackets (observed directly with the
/// qwen3.5:4b built-in model on a multi-question response). Counts unterminated `{`/`[`
/// outside of string content and appends the matching closers. Returns `None` if the input
/// already looks complete (no repair to attempt).
fn repair_truncated_json(s: &str) -> Option<String> {
    let mut closers = Vec::new();
    let mut in_string = false;
    let mut escaped = false;
    for ch in s.chars() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => closers.push('}'),
            '[' => closers.push(']'),
            '}' | ']' => {
                closers.pop();
            }
            _ => {}
        }
    }

    if closers.is_empty() && !in_string {
        return None;
    }

    let mut repaired = s.trim_end().to_string();
    if in_string {
        repaired.push('"');
    }
    while let Some(closer) = closers.pop() {
        repaired.push(closer);
    }
    Some(repaired)
}

/// Parses the extraction response, retrying once through `repair_truncated_json` if strict
/// parsing fails - rather than losing the whole (correctly-formed-up-to-that-point) response
/// to a truncated final brace.
fn parse_questions_response(cleaned: &str) -> Result<ExtractQuestionsLlmResponse, serde_json::Error> {
    match serde_json::from_str::<ExtractQuestionsLlmResponse>(cleaned) {
        Ok(parsed) => Ok(parsed),
        Err(original_err) => match repair_truncated_json(cleaned) {
            Some(repaired) => {
                serde_json::from_str::<ExtractQuestionsLlmResponse>(&repaired).map_err(|_| original_err)
            }
            None => Err(original_err),
        },
    }
}

#[cfg(test)]
mod parse_questions_response_tests {
    use super::*;

    #[test]
    fn parses_well_formed_response() {
        let raw = r#"{"questions": [{"text": "What is ownership?", "updates": null}]}"#;
        let parsed = parse_questions_response(raw).expect("should parse");
        assert_eq!(parsed.questions.len(), 1);
    }

    #[test]
    fn repairs_response_truncated_before_final_closing_brace() {
        // Missing the outer object's closing `}`, as observed from a small local model that
        // emitted its end-of-generation token one token early on a longer response.
        let raw = r#"{"questions": [{"text": "What is ownership?", "updates": null}, {"text": "What about async?", "updates": null}]"#;
        let parsed = parse_questions_response(raw).expect("should repair and parse");
        assert_eq!(parsed.questions.len(), 2);
        assert_eq!(parsed.questions[1].text, "What about async?");
    }

    #[test]
    fn repairs_response_truncated_mid_string() {
        let raw = r#"{"questions": [{"text": "What is ownership"#;
        let parsed = parse_questions_response(raw).expect("should repair and parse");
        assert_eq!(parsed.questions.len(), 1);
        assert_eq!(parsed.questions[0].text, "What is ownership");
    }

    #[test]
    fn genuinely_invalid_response_still_errors() {
        let raw = "not json at all";
        assert!(parse_questions_response(raw).is_err());
    }
}

/// Resolves the persona/domain instruction to use, in priority order: the current
/// session's selected Role (if one was picked in the New Interview setup flow) → the
/// vestigial `interview_settings.system_prompt` fallback (pre-Roles sessions) → the
/// hardcoded default.
fn resolve_persona<'a>(role_prompt: Option<&'a str>, settings_prompt: Option<&'a str>) -> &'a str {
    role_prompt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| settings_prompt.map(str::trim).filter(|s| !s.is_empty()))
        .unwrap_or(ASK_SYSTEM_PROMPT_PREFIX_DEFAULT)
}

/// Splices the session's optional extra context (e.g. company/job description from the
/// New Interview setup flow) in as a labeled paragraph ahead of the rest of the prompt.
fn with_session_context(user_prompt: String, session_context: Option<&str>) -> String {
    match session_context.map(str::trim).filter(|s| !s.is_empty()) {
        Some(ctx) => format!("Session context: {ctx}\n\n{user_prompt}"),
        None => user_prompt,
    }
}

#[tauri::command]
pub async fn ask_interview_question<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    transcript_text: String,
    role_prompt: Option<String>,
    session_context: Option<String>,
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

    let persona = resolve_persona(role_prompt.as_deref(), interview_settings.system_prompt.as_deref());
    let system_prompt = format!("{persona}\n\n{ASK_JSON_INSTRUCTIONS}");

    let (resolved, model_name) = resolve_interview_llm_config(pool).await?;

    let repo_context = fetch_repo_context(pool, truncated).await;
    let user_prompt = match &repo_context {
        Some(context) => format!("{truncated}\n\n{context}"),
        None => truncated.to_string(),
    };
    let user_prompt = with_session_context(user_prompt, session_context.as_deref());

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
    role_prompt: Option<&str>,
    session_context: Option<&str>,
) -> Result<InterviewAnswer, String> {
    let interview_settings = SettingsRepository::get_interview_settings(pool)
        .await
        .map_err(|e| format!("Failed to load interview settings: {e}"))?;

    let persona = resolve_persona(role_prompt, interview_settings.system_prompt.as_deref());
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
    let user_prompt = with_session_context(user_prompt, session_context);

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
    role_prompt: Option<String>,
    session_context: Option<String>,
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
    answer_specific_question(
        pool,
        app_data_dir.as_ref(),
        trimmed_question,
        &transcript_context,
        role_prompt.as_deref(),
        session_context.as_deref(),
    )
    .await
}

/// Compresses a chunk of raw transcript text into a short summary, optionally folding in
/// a previous rolling summary so context accumulates rather than resetting each call. Used
/// by the frontend to keep long interviews' Ask/screenshot context within a reasonable size
/// without blindly truncating older parts of the conversation (see `TranscriptContext.tsx`'s
/// rolling-summary tracking). Reuses the same interview text model as Ask itself.
#[tauri::command]
pub async fn summarize_transcript_chunk<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    text: String,
    previous_summary: Option<String>,
) -> Result<String, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("No transcript text to summarize.".to_string());
    }

    let pool = state.db_manager.pool();
    let (resolved, model_name) = resolve_interview_llm_config(pool).await?;

    let user_prompt = match previous_summary.as_deref().map(str::trim) {
        Some(prev) if !prev.is_empty() => format!(
            "Previous summary so far:\n{prev}\n\nNew transcript text to fold in:\n{trimmed}"
        ),
        _ => format!("Transcript text to summarize:\n{trimmed}"),
    };

    let app_data_dir = app.path().app_data_dir().ok();
    let client = Client::new();

    let raw = generate_summary(
        &client,
        &resolved.provider,
        &model_name,
        &resolved.api_key,
        ROLLING_SUMMARY_SYSTEM_PROMPT,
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

    Ok(clean_llm_markdown_output(&raw))
}

/// Extracts the question(s) asked since the candidate's last extraction, triggered by the
/// "Extract Questions" button (see `TranscriptContext.tsx`'s `extractQuestionsNow`) rather
/// than a background timer. `transcript_text` is the whole window since the last click,
/// pre-formatted frontend-side as one `[mm:ss] text` line per segment so the model can use
/// real timing (not a pre-computed boundary) to decide which related questions to combine
/// into a single item. `pending_questions` carries already-detected unanswered questions so
/// a window that merely repeats one returns empty for it. An empty result is a normal,
/// successful `Ok(vec![])`, not an error - the window may simply contain no questions.
#[tauri::command]
pub async fn extract_interview_questions<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    transcript_text: String,
    pending_questions: Vec<String>,
    role_prompt: Option<String>,
    session_context: Option<String>,
) -> Result<Vec<ExtractedQuestionItem>, String> {
    let trimmed = transcript_text.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let truncated = if trimmed.len() > MAX_TRANSCRIPT_CHARS {
        let start = trimmed.len() - MAX_TRANSCRIPT_CHARS;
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

    let persona = resolve_persona(role_prompt.as_deref(), interview_settings.system_prompt.as_deref());
    let system_prompt = format!("{persona}\n\n{EXTRACT_QUESTIONS_JSON_INSTRUCTIONS}");

    let (resolved, model_name) = resolve_extraction_llm_config(pool).await?;

    let user_prompt = if pending_questions.is_empty() {
        format!("Transcript since last extraction (each line timestamped [mm:ss]):\n{truncated}")
    } else {
        let pending_list = pending_questions
            .iter()
            .map(|q| format!("- {q}"))
            .collect::<Vec<_>>()
            .join("\n");
        format!(
            "PENDING questions already detected but not yet answered:\n{pending_list}\n\nTranscript since last extraction (each line timestamped [mm:ss]):\n{truncated}"
        )
    };
    let user_prompt = with_session_context(user_prompt, session_context.as_deref());

    let app_data_dir = app.path().app_data_dir().ok();
    let client = Client::new();

    log::info!(
        "[extract_interview_questions] Sending request - provider={:?} model={}\n--- system prompt ---\n{}\n--- user prompt ---\n{}",
        resolved.provider,
        model_name,
        system_prompt,
        user_prompt
    );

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

    log::info!("[extract_interview_questions] Raw model response:\n{}", raw);

    let cleaned = clean_llm_markdown_output(&raw);
    let parsed = parse_questions_response(&cleaned)
        .map_err(|e| format!("Model returned an unexpected response: {e}"))?;

    Ok(parsed
        .questions
        .into_iter()
        .filter(|q| !q.text.trim().is_empty())
        .collect())
}

/// Answers an already-detected question directly - a thin wrapper around the same
/// `answer_specific_question` helper `extract_and_answer_screenshot_question` uses, just
/// skipping the vision-extraction step since the question text is already known (surfaced
/// by `extract_interview_questions` instead of read from an image).
#[tauri::command]
pub async fn answer_detected_question<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    question: String,
    transcript_context: String,
    role_prompt: Option<String>,
    session_context: Option<String>,
) -> Result<InterviewAnswer, String> {
    let pool = state.db_manager.pool();
    let app_data_dir = app.path().app_data_dir().ok();
    answer_specific_question(
        pool,
        app_data_dir.as_ref(),
        question.trim(),
        &transcript_context,
        role_prompt.as_deref(),
        session_context.as_deref(),
    )
    .await
}

