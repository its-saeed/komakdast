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
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::database::repositories::setting::SettingsRepository;
use crate::repo_index::query::fetch_repo_context;
use crate::state::AppState;
use crate::summary::llm_client::{generate_summary, generate_summary_streaming};
use crate::summary::llm_config::{
    resolve_extraction_llm_config, resolve_interview_llm_config, resolve_vision_llm_config,
};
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
const ASK_SPECIFIC_QUESTION_INSTRUCTIONS: &str = "Answer the specific question given below concisely and helpfully, using the persona/context above if provided. Use the transcript excerpt as optional supporting context only if relevant - the question itself is authoritative. Respond with just the answer in Markdown: no JSON and no restating the question. Fenced code blocks and a Mermaid block are allowed when the answer guidelines call for them; never wrap the entire response in one code fence.";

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

/// Single-request counterpart to extraction followed by answering. The model reconstructs
/// the newest complete question group and answers that exact group in the same JSON response.
const EXTRACT_AND_ANSWER_JSON_INSTRUCTIONS: &str = r#"You are given the interviewer's transcript since the candidate last requested extraction, one line per speech segment, each prefixed with its timestamp in [mm:ss] format. Find the NEWEST distinct group of related question parts and answer it. Timestamps are your PRIMARY grouping signal: consecutive questions only a few seconds apart (roughly under 10 seconds) on the same topic are ONE compound question, even if each line is grammatically complete. Preserve every part and the interviewer's technical wording in the reconstructed question, while smoothing disfluencies and dropping timestamps. If the window contains multiple unrelated question groups, choose only the newest group. Ignore statements, acknowledgements, filler, small talk, and logistics. PENDING questions may be supplied as context; if the newest transcript extends one, reconstruct the full combined question before answering. Answer concisely and helpfully using the persona, session, transcript, and repository context when relevant. Respond with STRICT JSON only, no markdown code fences, in exactly this shape: {"question": "<complete newest question>", "answer": "<answer>"}. If no question is present, respond exactly with: {"question": null, "answer": null}"#;

pub const DEFAULT_EXTRACTION_PROMPT_TEMPLATE: &str = r#"Act as an interview question detector for this role:
{{role}}

Use this interview context when it helps disambiguate terminology:
{{interview_context}}

Prioritize complete, actionable questions. Preserve related follow-up clauses as one compound question and avoid extracting conversational filler."#;

pub const DEFAULT_ANSWER_PROMPT_TEMPLATE: &str = r#"Act as a calm, concise interview copilot for this role:
{{role}}

Interview context:
{{interview_context}}

Lead with a 1-2 sentence direct approach so the candidate can start speaking immediately.

For coding questions, present the answer in this interview-ready order:
1. Approach and only the assumptions needed to resolve missing constraints.
2. The algorithm and the invariant or reason it is correct.
3. Idiomatic, runnable code in the requested language, or the role's likely language when none is specified. Comment important decisions and invariants, not obvious syntax. Prefer the best practical CPU and memory complexity without sacrificing clarity.
4. Time and space complexity.
5. Important edge cases and one small walkthrough or test.
6. The most relevant alternative and its trade-off, when one exists.

When control or data flow has at least three meaningful stages and a diagram would materially improve understanding, include one Mermaid `flowchart TD` block before the implementation. Keep it under eight nodes with short labels and do not duplicate the prose. Omit the diagram for straightforward loops, lookups, two-pointer scans, and other simple flows.

For non-coding questions, lead with the direct answer, then the strongest supporting points and practical trade-offs. Stay concise enough to scan during a live interview."#;

pub const PROMPT_PLACEHOLDERS: &[&str] = &[
    "{{role}}",
    "{{interview_context}}",
    "{{transcript}}",
    "{{pending_questions}}",
    "{{question}}",
    "{{repository_context}}",
];

const MAX_PROMPT_TEMPLATE_CHARS: usize = 12_000;

struct PromptTemplateValues<'a> {
    role: Option<&'a str>,
    interview_context: Option<&'a str>,
    transcript: Option<&'a str>,
    pending_questions: Option<&'a str>,
    question: Option<&'a str>,
    repository_context: Option<&'a str>,
}

fn prompt_value(value: Option<&str>) -> &str {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("(not provided)")
}

fn render_prompt_template(template: &str, values: &PromptTemplateValues<'_>) -> String {
    template
        .replace("{{role}}", prompt_value(values.role))
        .replace(
            "{{interview_context}}",
            prompt_value(values.interview_context),
        )
        .replace("{{transcript}}", prompt_value(values.transcript))
        .replace(
            "{{pending_questions}}",
            prompt_value(values.pending_questions),
        )
        .replace("{{question}}", prompt_value(values.question))
        .replace(
            "{{repository_context}}",
            prompt_value(values.repository_context),
        )
}

pub fn validate_prompt_template(template: Option<&str>) -> Result<(), String> {
    let Some(template) = template.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(());
    };
    if template.chars().count() > MAX_PROMPT_TEMPLATE_CHARS {
        return Err(format!(
            "Prompt templates cannot exceed {MAX_PROMPT_TEMPLATE_CHARS} characters."
        ));
    }

    let mut remainder = template;
    while let Some(start) = remainder.find("{{") {
        let after_start = &remainder[start..];
        let Some(end) = after_start.find("}}") else {
            return Err("Prompt contains an unclosed placeholder.".to_string());
        };
        let placeholder = &after_start[..end + 2];
        if !PROMPT_PLACEHOLDERS.contains(&placeholder) {
            return Err(format!("Unknown prompt placeholder: {placeholder}"));
        }
        remainder = &after_start[end + 2..];
    }
    if remainder.contains("}}") {
        return Err("Prompt contains a closing placeholder without an opening {{.".to_string());
    }
    Ok(())
}

fn configured_prompt<'a>(override_prompt: Option<&'a str>, default_prompt: &'a str) -> &'a str {
    override_prompt
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(default_prompt)
}

fn assemble_system_prompt(
    template: &str,
    contract: &str,
    values: &PromptTemplateValues<'_>,
) -> String {
    format!(
        "{}\n\n{}",
        render_prompt_template(template, values),
        contract
    )
}

#[derive(Debug, Serialize, Deserialize)]
pub struct InterviewAnswer {
    pub question_context: String,
    pub answer: String,
}

#[derive(Clone, Serialize)]
struct InterviewAnswerDelta<'a> {
    request_id: &'a str,
    delta: &'a str,
}

#[derive(Clone, Serialize)]
struct InterviewQuestionDetected<'a> {
    request_id: &'a str,
    question: &'a str,
}

#[derive(Debug, PartialEq)]
enum PartialJsonField {
    Missing,
    Null { end: usize },
    InProgress(String),
    Complete { value: String, end: usize },
}

/// Incrementally decodes the two ordered string fields in the Extract & Answer JSON
/// response. It reparses the small accumulated response on each provider delta, but only
/// emits newly decoded answer bytes. This keeps JSON escaping (including split Unicode
/// escapes) out of the UI while preserving the final strict-JSON validation path.
#[derive(Default)]
struct ExtractAnswerStreamParser {
    raw: String,
    question_end: Option<usize>,
    question_emitted: bool,
    emitted_answer_bytes: usize,
}

#[derive(Debug, PartialEq)]
enum ExtractAnswerProgress {
    Question(String),
    AnswerDelta(String),
}

impl ExtractAnswerStreamParser {
    fn push(&mut self, delta: &str) -> Vec<ExtractAnswerProgress> {
        self.raw.push_str(delta);
        let mut progress = Vec::new();

        if self.question_end.is_none() {
            match parse_partial_json_field(&self.raw, "question", 0) {
                PartialJsonField::Complete { value, end } => {
                    self.question_end = Some(end);
                    if !value.trim().is_empty() {
                        self.question_emitted = true;
                        progress.push(ExtractAnswerProgress::Question(value));
                    }
                }
                PartialJsonField::Null { end } => self.question_end = Some(end),
                PartialJsonField::Missing | PartialJsonField::InProgress(_) => {}
            }
        }

        if self.question_emitted {
            let answer =
                match parse_partial_json_field(&self.raw, "answer", self.question_end.unwrap_or(0))
                {
                    PartialJsonField::InProgress(value)
                    | PartialJsonField::Complete { value, .. } => Some(value),
                    PartialJsonField::Missing | PartialJsonField::Null { .. } => None,
                };

            if let Some(answer) = answer {
                if answer.len() > self.emitted_answer_bytes
                    && answer.is_char_boundary(self.emitted_answer_bytes)
                {
                    progress.push(ExtractAnswerProgress::AnswerDelta(
                        answer[self.emitted_answer_bytes..].to_string(),
                    ));
                    self.emitted_answer_bytes = answer.len();
                }
            }
        }

        progress
    }
}

fn parse_partial_json_field(source: &str, key: &str, search_from: usize) -> PartialJsonField {
    let Some(relative_key_start) = source[search_from..].find(&format!("\"{key}\"")) else {
        return PartialJsonField::Missing;
    };
    let key_start = search_from + relative_key_start;
    let after_key = key_start + key.len() + 2;
    let Some(relative_colon) = source[after_key..].find(':') else {
        return PartialJsonField::Missing;
    };
    let value_start = after_key + relative_colon + 1;
    let value = source[value_start..].trim_start();
    let whitespace_bytes = source[value_start..].len() - value.len();
    let absolute_value_start = value_start + whitespace_bytes;

    if value.starts_with("null") {
        return PartialJsonField::Null {
            end: absolute_value_start + 4,
        };
    }
    let Some(encoded) = value.strip_prefix('"') else {
        return PartialJsonField::Missing;
    };

    let (decoded, consumed, complete) = decode_partial_json_string(encoded);
    if complete {
        PartialJsonField::Complete {
            value: decoded,
            end: absolute_value_start + 1 + consumed,
        }
    } else {
        PartialJsonField::InProgress(decoded)
    }
}

/// Returns decoded text, encoded bytes consumed (including the closing quote when
/// complete), and whether the JSON string is closed. Incomplete escape sequences are
/// withheld until a later chunk completes them.
fn decode_partial_json_string(encoded: &str) -> (String, usize, bool) {
    let mut decoded = String::new();
    let mut chars = encoded.char_indices().peekable();

    while let Some((index, character)) = chars.next() {
        match character {
            '"' => return (decoded, index + 1, true),
            '\\' => {
                let Some((_, escaped)) = chars.next() else {
                    return (decoded, index, false);
                };
                match escaped {
                    '"' => decoded.push('"'),
                    '\\' => decoded.push('\\'),
                    '/' => decoded.push('/'),
                    'b' => decoded.push('\u{0008}'),
                    'f' => decoded.push('\u{000c}'),
                    'n' => decoded.push('\n'),
                    'r' => decoded.push('\r'),
                    't' => decoded.push('\t'),
                    'u' => {
                        let mut digits = String::with_capacity(4);
                        for _ in 0..4 {
                            let Some((_, digit)) = chars.next() else {
                                return (decoded, index, false);
                            };
                            digits.push(digit);
                        }
                        let Ok(code_unit) = u16::from_str_radix(&digits, 16) else {
                            decoded.push(char::REPLACEMENT_CHARACTER);
                            continue;
                        };

                        if (0xD800..=0xDBFF).contains(&code_unit) {
                            let mut lookahead = chars.clone();
                            let Some((_, '\\')) = lookahead.next() else {
                                return (decoded, index, false);
                            };
                            let Some((_, 'u')) = lookahead.next() else {
                                decoded.push(char::REPLACEMENT_CHARACTER);
                                continue;
                            };
                            let mut low_digits = String::with_capacity(4);
                            for _ in 0..4 {
                                let Some((_, digit)) = lookahead.next() else {
                                    return (decoded, index, false);
                                };
                                low_digits.push(digit);
                            }
                            let Ok(low) = u16::from_str_radix(&low_digits, 16) else {
                                decoded.push(char::REPLACEMENT_CHARACTER);
                                continue;
                            };
                            if !(0xDC00..=0xDFFF).contains(&low) {
                                decoded.push(char::REPLACEMENT_CHARACTER);
                                continue;
                            }
                            chars = lookahead;
                            let scalar = 0x10000
                                + (((code_unit as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                            decoded.push(
                                char::from_u32(scalar).unwrap_or(char::REPLACEMENT_CHARACTER),
                            );
                        } else {
                            decoded.push(
                                char::from_u32(code_unit as u32)
                                    .unwrap_or(char::REPLACEMENT_CHARACTER),
                            );
                        }
                    }
                    _ => decoded.push(char::REPLACEMENT_CHARACTER),
                }
            }
            value => decoded.push(value),
        }
    }

    (decoded, encoded.len(), false)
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
fn parse_questions_response(
    cleaned: &str,
) -> Result<ExtractQuestionsLlmResponse, serde_json::Error> {
    match serde_json::from_str::<ExtractQuestionsLlmResponse>(cleaned) {
        Ok(parsed) => Ok(parsed),
        Err(original_err) => match repair_truncated_json(cleaned) {
            Some(repaired) => serde_json::from_str::<ExtractQuestionsLlmResponse>(&repaired)
                .map_err(|_| original_err),
            None => Err(original_err),
        },
    }
}

fn parse_extract_and_answer_response(cleaned: &str) -> Result<AskLlmResponse, serde_json::Error> {
    match serde_json::from_str::<AskLlmResponse>(cleaned) {
        Ok(parsed) => Ok(parsed),
        Err(original_err) => match repair_truncated_json(cleaned) {
            Some(repaired) => {
                serde_json::from_str::<AskLlmResponse>(&repaired).map_err(|_| original_err)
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

    #[test]
    fn parses_single_call_question_and_answer() {
        let raw = r#"{"question":"How would you design a rate limiter, and what trade-offs would you consider?","answer":"Use a token bucket when controlled bursts are acceptable."}"#;
        let parsed = parse_extract_and_answer_response(raw).expect("should parse");
        assert!(parsed.question.unwrap().contains("trade-offs"));
        assert!(parsed.answer.unwrap().contains("token bucket"));
    }

    #[test]
    fn streams_question_then_decoded_answer_without_json_syntax() {
        let mut parser = ExtractAnswerStreamParser::default();
        assert_eq!(
            parser.push(
                r#"```json
{"question":"Design an LRU cache","ans"#
            ),
            vec![ExtractAnswerProgress::Question(
                "Design an LRU cache".to_string()
            )]
        );

        assert_eq!(
            parser.push(r#"wer":"Use a map.\nThen evict "#),
            vec![ExtractAnswerProgress::AnswerDelta(
                "Use a map.\nThen evict ".to_string()
            )]
        );
        assert_eq!(
            parser.push(
                r#"the least recently used entry."}
```"#
            ),
            vec![ExtractAnswerProgress::AnswerDelta(
                "the least recently used entry.".to_string()
            )]
        );
    }

    #[test]
    fn withholds_split_unicode_escape_until_complete() {
        let mut parser = ExtractAnswerStreamParser::default();
        assert_eq!(
            parser.push(r#"{"question":"Q","answer":"Launch \uD83D"#),
            vec![
                ExtractAnswerProgress::Question("Q".to_string()),
                ExtractAnswerProgress::AnswerDelta("Launch ".to_string()),
            ]
        );
        assert_eq!(
            parser.push(r#"\uDE80"}"#),
            vec![ExtractAnswerProgress::AnswerDelta("🚀".to_string())]
        );
    }

    #[test]
    fn renders_supported_prompt_placeholders() {
        let rendered = render_prompt_template(
            "Role={{role}} Context={{interview_context}} Question={{question}} Repo={{repository_context}}",
            &PromptTemplateValues {
                role: Some("Backend engineer"),
                interview_context: Some("Fintech"),
                transcript: None,
                pending_questions: None,
                question: Some("Design a rate limiter"),
                repository_context: None,
            },
        );
        assert!(rendered.contains("Role=Backend engineer"));
        assert!(rendered.contains("Question=Design a rate limiter"));
        assert!(rendered.contains("Repo=(not provided)"));
    }

    #[test]
    fn rejects_unknown_and_unclosed_prompt_placeholders() {
        assert!(validate_prompt_template(Some("Use {{company_name}}")).is_err());
        assert!(validate_prompt_template(Some("Use {{role")).is_err());
        assert!(validate_prompt_template(Some("Use {{role}}")).is_ok());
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

    let persona = resolve_persona(
        role_prompt.as_deref(),
        interview_settings.system_prompt.as_deref(),
    );
    let (resolved, model_name) = resolve_interview_llm_config(pool).await?;

    let repo_context = fetch_repo_context(pool, truncated).await;
    let system_prompt = assemble_system_prompt(
        configured_prompt(
            interview_settings.answer_prompt.as_deref(),
            DEFAULT_ANSWER_PROMPT_TEMPLATE,
        ),
        ASK_JSON_INSTRUCTIONS,
        &PromptTemplateValues {
            role: Some(persona),
            interview_context: session_context.as_deref(),
            transcript: Some(truncated),
            pending_questions: None,
            question: None,
            repository_context: repo_context.as_deref(),
        },
    );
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
        (Some(q), Some(a)) if !q.trim().is_empty() && !a.trim().is_empty() => Ok(InterviewAnswer {
            question_context: q,
            answer: a,
        }),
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
    answer_specific_question_internal(
        pool,
        app_data_dir,
        question,
        transcript_context,
        role_prompt,
        session_context,
        None,
    )
    .await
}

async fn answer_specific_question_internal(
    pool: &SqlitePool,
    app_data_dir: Option<&PathBuf>,
    question: &str,
    transcript_context: &str,
    role_prompt: Option<&str>,
    session_context: Option<&str>,
    mut on_delta: Option<&mut (dyn FnMut(&str) + Send)>,
) -> Result<InterviewAnswer, String> {
    let interview_settings = SettingsRepository::get_interview_settings(pool)
        .await
        .map_err(|e| format!("Failed to load interview settings: {e}"))?;

    let persona = resolve_persona(role_prompt, interview_settings.system_prompt.as_deref());

    let trimmed_context = transcript_context.trim();
    let truncated_context = if trimmed_context.len() > MAX_TRANSCRIPT_CHARS {
        let start = trimmed_context.len() - MAX_TRANSCRIPT_CHARS;
        let safe_start = (start..trimmed_context.len())
            .find(|&i| trimmed_context.is_char_boundary(i))
            .unwrap_or(start);
        &trimmed_context[safe_start..]
    } else {
        trimmed_context
    };
    let user_prompt = if truncated_context.is_empty() {
        format!("Question to answer: {question}")
    } else {
        format!(
            "Question to answer: {question}\n\nTranscript context (optional):\n{truncated_context}"
        )
    };

    let repo_context = fetch_repo_context(pool, question).await;
    let system_prompt = assemble_system_prompt(
        configured_prompt(
            interview_settings.answer_prompt.as_deref(),
            DEFAULT_ANSWER_PROMPT_TEMPLATE,
        ),
        ASK_SPECIFIC_QUESTION_INSTRUCTIONS,
        &PromptTemplateValues {
            role: Some(persona),
            interview_context: session_context,
            transcript: Some(truncated_context),
            pending_questions: None,
            question: Some(question),
            repository_context: repo_context.as_deref(),
        },
    );
    let user_prompt = match &repo_context {
        Some(context) => format!("{user_prompt}\n\n{context}"),
        None => user_prompt,
    };
    let user_prompt = with_session_context(user_prompt, session_context);

    let (resolved, model_name) = resolve_interview_llm_config(pool).await?;
    let client = Client::new();

    let raw = if let Some(callback) = on_delta.as_mut() {
        generate_summary_streaming(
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
            |delta| callback(delta),
        )
        .await?
    } else {
        generate_summary(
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
        .await?
    };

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

    let persona = resolve_persona(
        role_prompt.as_deref(),
        interview_settings.system_prompt.as_deref(),
    );
    let (resolved, model_name) = resolve_extraction_llm_config(pool).await?;

    let pending_list = pending_questions
        .iter()
        .map(|question| format!("- {question}"))
        .collect::<Vec<_>>()
        .join("\n");
    let system_prompt = assemble_system_prompt(
        configured_prompt(
            interview_settings.extraction_prompt.as_deref(),
            DEFAULT_EXTRACTION_PROMPT_TEMPLATE,
        ),
        EXTRACT_QUESTIONS_JSON_INSTRUCTIONS,
        &PromptTemplateValues {
            role: Some(persona),
            interview_context: session_context.as_deref(),
            transcript: Some(truncated),
            pending_questions: Some(&pending_list),
            question: None,
            repository_context: None,
        },
    );

    let user_prompt = if pending_list.is_empty() {
        format!("Transcript since last extraction (each line timestamped [mm:ss]):\n{truncated}")
    } else {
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

/// Extracts the newest complete question group and answers it with exactly one model
/// request. The returned question and answer originate from one structured response.
#[tauri::command]
pub async fn extract_and_answer_interview_question<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    request_id: Option<String>,
    transcript_text: String,
    pending_questions: Vec<String>,
    role_prompt: Option<String>,
    session_context: Option<String>,
) -> Result<Option<InterviewAnswer>, String> {
    let trimmed = transcript_text.trim();
    if trimmed.is_empty() {
        return Err("No transcript available yet to extract a question from.".to_string());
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
    let persona = resolve_persona(
        role_prompt.as_deref(),
        interview_settings.system_prompt.as_deref(),
    );

    let pending_list = pending_questions
        .iter()
        .map(|question| format!("- {question}"))
        .collect::<Vec<_>>()
        .join("\n");
    let pending_context = if pending_list.is_empty() {
        String::new()
    } else {
        format!("PENDING questions already detected:\n{pending_list}\n\n")
    };
    let user_prompt = format!("{pending_context}Transcript since last extraction (each line timestamped [mm:ss]):\n{truncated}");
    let repo_context = fetch_repo_context(pool, truncated).await;
    let template_values = PromptTemplateValues {
        role: Some(persona),
        interview_context: session_context.as_deref(),
        transcript: Some(truncated),
        pending_questions: Some(&pending_list),
        question: Some("the newest complete question extracted from the transcript"),
        repository_context: repo_context.as_deref(),
    };
    let extraction_guidance = render_prompt_template(
        configured_prompt(
            interview_settings.extraction_prompt.as_deref(),
            DEFAULT_EXTRACTION_PROMPT_TEMPLATE,
        ),
        &template_values,
    );
    let answer_guidance = render_prompt_template(
        configured_prompt(
            interview_settings.answer_prompt.as_deref(),
            DEFAULT_ANSWER_PROMPT_TEMPLATE,
        ),
        &template_values,
    );
    let system_prompt = format!(
        "{extraction_guidance}\n\n{answer_guidance}\n\n{EXTRACT_AND_ANSWER_JSON_INSTRUCTIONS}"
    );
    let user_prompt = match &repo_context {
        Some(context) => format!("{user_prompt}\n\n{context}"),
        None => user_prompt,
    };
    let user_prompt = with_session_context(user_prompt, session_context.as_deref());

    let (resolved, model_name) = resolve_interview_llm_config(pool).await?;
    let app_data_dir = app.path().app_data_dir().ok();
    let client = Client::new();
    let raw = if let Some(request_id) = request_id.as_deref() {
        let event_app = app.clone();
        let mut parser = ExtractAnswerStreamParser::default();
        generate_summary_streaming(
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
            |delta| {
                for progress in parser.push(delta) {
                    let result = match &progress {
                        ExtractAnswerProgress::Question(question) => event_app.emit(
                            "interview-question-detected",
                            InterviewQuestionDetected {
                                request_id,
                                question,
                            },
                        ),
                        ExtractAnswerProgress::AnswerDelta(answer_delta) => event_app.emit(
                            "interview-answer-delta",
                            InterviewAnswerDelta {
                                request_id,
                                delta: answer_delta,
                            },
                        ),
                    };
                    if let Err(error) = result {
                        log::warn!("Failed to emit Extract & Answer progress: {error}");
                    }
                }
            },
        )
        .await?
    } else {
        generate_summary(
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
        .await?
    };

    log::info!(
        "[extract_and_answer_interview_question] Raw model response:\n{}",
        raw
    );

    let cleaned = clean_llm_markdown_output(&raw);
    let parsed = parse_extract_and_answer_response(&cleaned)
        .map_err(|e| format!("Model returned an unexpected response: {e}"))?;

    match (parsed.question, parsed.answer) {
        (Some(question), Some(answer))
            if !question.trim().is_empty() && !answer.trim().is_empty() =>
        {
            Ok(Some(InterviewAnswer {
                question_context: question,
                answer,
            }))
        }
        _ => Ok(None),
    }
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

/// Streams an already-detected question's answer through request-scoped delta events.
/// The command still resolves with the canonical complete answer so the frontend can
/// replace any transient Markdown state and persist only validated output.
#[tauri::command]
pub async fn stream_answer_detected_question<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    request_id: String,
    question: String,
    transcript_context: String,
    role_prompt: Option<String>,
    session_context: Option<String>,
) -> Result<InterviewAnswer, String> {
    let pool = state.db_manager.pool();
    let app_data_dir = app.path().app_data_dir().ok();
    let event_app = app.clone();
    let event_request_id = request_id.clone();
    let mut emit_delta = move |delta: &str| {
        if let Err(error) = event_app.emit(
            "interview-answer-delta",
            InterviewAnswerDelta {
                request_id: &event_request_id,
                delta,
            },
        ) {
            log::warn!("Failed to emit interview answer delta: {error}");
        }
    };

    answer_specific_question_internal(
        pool,
        app_data_dir.as_ref(),
        question.trim(),
        &transcript_context,
        role_prompt.as_deref(),
        session_context.as_deref(),
        Some(&mut emit_delta),
    )
    .await
}
