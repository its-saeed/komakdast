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
    resolve_extraction_llm_config, resolve_interview_llm_config, resolve_summary_llm_config,
    resolve_vision_llm_config,
};
use crate::summary::processor::clean_llm_markdown_output;
use crate::summary::vision_client::extract_question_from_image;

/// Transcript text longer than this is truncated to its tail before being sent to the
/// LLM, since the last question is virtually always near the end and this keeps Ask
/// well within context limits for smaller/local models.
const MAX_TRANSCRIPT_CHARS: usize = 12_000;
const MAX_CHECKPOINT_TRANSCRIPT_CHARS: usize = 24_000;

/// Resume text longer than this is truncated (keeping the head, where name/summary/most
/// recent experience conventionally sit) before being spliced into a prompt, so a single
/// "Answer with Resume" call's token budget stays bounded regardless of source file size.
const MAX_RESUME_CONTEXT_CHARS: usize = 8_000;
const MAX_SESSION_CONTEXT_CHARS: usize = 8_000;
const MAX_CONVERSATION_HISTORY_CHARS: usize = 6_000;

/// Default persona/domain instruction, editable by the user in Settings > Interview.
const ASK_SYSTEM_PROMPT_PREFIX_DEFAULT: &str =
    "You're in a Rust programming language interview, try to answer the questions with examples.";

/// Fixed find-and-answer-as-JSON contract. Always appended last, after the (possibly
/// user-edited) persona text, so JSON parsing stays reliable regardless of what the
/// user writes above it.
const ASK_JSON_INSTRUCTIONS: &str = r#"You are given a transcript excerpt from a live conversation. Find the LAST question asked by any speaker and answer it concisely and helpfully, using the persona/context above if provided. A short request containing a contextual reference such as "that", "this", "it", "those", "the same", "walk me through that", or "tell me more" is NOT a complete question when its antecedent is visible in nearby transcript lines. Resolve the reference from the preceding setup—including declarative statements—and return a self-contained reconstructed question. For example, "You've worked on a system where you couldn't ask the data source to slow down at all" followed by "Walk me through that" must become "Walk me through a system you've worked on where you couldn't ask the data source to slow down at all", never merely "Walk me through that". Likewise, "Your indexer has to replay after a reorg" followed by "How is that different from a normal Kafka replay?" must become "How is an indexer replay after a reorg different from a normal Kafka replay?" Also suggest 2 or 3 short actions the candidate can use to improve this answer while interviewing, such as explaining a key point, adding a concrete example, clarifying a trade-off, or making the answer easier to say aloud. Tailor every action to this answer, phrase it as a concise imperative label, and never suggest researching or changing to a new topic. Each label must be no longer than 60 characters. Respond with STRICT JSON only, no markdown code fences, in exactly this shape: {"question": "<the complete self-contained question>", "answer": "<your answer>", "answer_suggestions": ["<improvement action>", "<improvement action>"]}. If no question is present anywhere in the transcript, respond exactly with: {"question": null, "answer": null, "answer_suggestions": []}"#;

/// Fixed instruction for answering a single, already-known question directly (used by
/// screenshot extraction, where the question was already read from the image) — plain
/// text response, no JSON, since there's no "find the question" step to verify.
const ASK_SPECIFIC_QUESTION_INSTRUCTIONS: &str = r#"Answer the specific question given below concisely and helpfully, using the persona/context above if provided. Use the transcript excerpt as optional supporting context only if relevant - the question itself is authoritative. Respond with the answer in Markdown: no JSON and no restating the question. Fenced code blocks and a Mermaid block are allowed when the answer guidelines call for them; never wrap the entire response in one code fence.

After the answer, append exactly one HTML comment in this form:
<!-- answer_suggestions: ["Explain the key trade-off", "Add a concrete example"] -->
Include 2 or 3 short actions the candidate can use to improve this answer while interviewing. Tailor them to the answer and phrase each as a concise imperative label, such as explaining a key point, adding a concrete example, clarifying a trade-off, or making the answer easier to say aloud. Never suggest researching or changing to a new topic. Keep each label under 60 characters. Do not mention or explain this metadata comment."#;

/// System prompt for the rolling-summary compression step used on long interviews (see
/// `summarize_transcript_chunk`). Plain text response, no JSON.
const ROLLING_SUMMARY_SYSTEM_PROMPT: &str = "You are compressing a running interview transcript into a concise summary for later reference. Preserve every distinct question asked and the key points of each answer given, along with any role details, responsibilities, or topics raised that could plausibly be referenced again later. Discard true filler that carries no future value - greetings, small talk, logistics, and acknowledgements such as \"can you hear me\" or \"let's get started\" - but if you're unsure whether something might matter later, keep it rather than drop it. Be terse - this summary will be combined with more recent raw transcript text, not read on its own. Respond in plain text only: no markdown code fences, no headers, no preamble.";

/// Structured checkpoint contract for the explicit "Summarize so far" action. Unlike the
/// incremental extraction flow, this always reviews the entire supplied interview context
/// and returns every distinct question that can still be answered independently.
const INTERVIEW_CHECKPOINT_JSON_INSTRUCTIONS: &str = r#"Review the interview transcript so far. Produce a concise, practical summary of the discussion and extract every distinct substantive interview question or request that has been asked. Reconstruct each question as complete, self-contained text: resolve contextual references such as "that", "this", and "it" from nearby setup lines, and combine connected multi-part questions when they form one line of inquiry. Preserve the interviewer's technical wording where useful. Ignore greetings, acknowledgements, logistics, and filler. Do not answer any question. Respond with STRICT JSON only, no markdown code fences, in exactly this shape: {"summary": "<concise markdown summary>", "questions": ["<complete self-contained question>"]}. Return questions in the order they were first asked and do not include duplicates."#;

/// Fixed find-questions-as-JSON contract for `extract_interview_questions`. Manually
/// triggered (an "Extract Questions" button, not a background timer) over the WHOLE
/// transcript window since the candidate's last extraction - one line per speech segment,
/// each prefixed with its [mm:ss] timestamp. Grouping related multi-part questions into one
/// item is the model's job precisely because it can see the whole window and the real gaps
/// between segments at once; splitting extraction into smaller per-segment/per-turn calls
/// (tried and abandoned) blinds each call to the others and defeats grouping whenever a
/// natural pause separates two related follow-ups, which is common in real speech.
const EXTRACT_QUESTIONS_JSON_INSTRUCTIONS: &str = r#"You are given the interviewer's transcript since the candidate last requested extraction - potentially several minutes of it, one line per speech segment, each prefixed with its timestamp in [mm:ss] format (time since the interview started). Using the interview persona/context given above, find every distinct GROUP of question(s) the interviewer asked in this window: technical questions, behavioral questions, requests to explain/design/code something, and follow-ups on the candidate's background all count, even if casually phrased. Timestamps are your PRIMARY signal for grouping, not wording: if consecutive lines are only a few seconds apart (roughly under 10 seconds) and on the same general topic, combine them into ONE item by default - do this even when each line is its own grammatically-complete sentence and there is no "and"/"also"/other linking word joining them, since real speech often asks connected follow-ups as separate short sentences with brief pauses, not one run-on sentence. For example, three separate lines like "[00:03] How would you design a rate limiter?", "[00:09] What trade-offs would you consider?", "[00:15] How would you test it?" are three parts of ONE connected line of questioning (same topic, only a few seconds apart each) and MUST be returned as a SINGLE combined item, never as three. A short follow-up containing a contextual reference such as "that", "this", "it", "those", "the same", "walk me through that", or "tell me more" is NOT complete by itself. Resolve its antecedent from nearby lines, including declarative setup. For example, "[00:30] You've worked on a system where you couldn't ask the data source to slow down at all" followed by "[00:35] Walk me through that" must be returned as "Walk me through a system you've worked on where you couldn't ask the data source to slow down at all", never merely "Walk me through that". Another required case: "[00:08] Your indexer has to replay after a reorg" followed by "[00:14] How is that different from a normal Kafka replay?" must be returned as "How is an indexer replay after a reorg different from a normal Kafka replay?" Only start a new item when the topic clearly changes, or there is a large time gap (tens of seconds or more) with unrelated conversation in between. For each item, write out the COMPLETE, SELF-CONTAINED combined question text with all contextual references resolved, preserving every part and the interviewer's technical wording (you may smooth out disfluencies and transcription noise, and drop the timestamps themselves from the output text). Ignore unrelated statements, acknowledgements, filler, small talk, and pure logistics (e.g. "can you hear me?", "let's take a break"), but never discard a statement that supplies the subject of a following request. Before finalizing, re-read the transcript window once more end-to-end and confirm every distinct question the interviewer actually asked is accounted for by some item — including a follow-up that arrives a beat after what looked like a completed question. You may also be given a list of PENDING questions already detected but not yet answered - do not re-report one of those unless this window adds new related content to it. Respond with STRICT JSON only, no markdown code fences, in exactly this shape: {"questions": [{"text": "<complete self-contained question text>"}]}. If nothing was asked, respond exactly with: {"questions": []}"#;

const EXTRACTION_EMPTY_RETRY_INSTRUCTIONS: &str = r#"The previous extraction pass returned no questions. Re-read the SAME untouched transcript carefully before confirming that result. Treat requests, imperatives, comparisons, and contextual follow-ups as questions even without a question mark. A final line may depend on a declarative setup line immediately before it; resolve references such as "that", "this", and "it" and return the complete self-contained question. Do not answer the question. Return the same strict questions JSON schema required above."#;

/// Single-request counterpart to extraction followed by answering. The model reconstructs
/// the newest complete question group and answers that exact group in the same JSON response.
const EXTRACT_AND_ANSWER_JSON_INSTRUCTIONS: &str = r#"You are given the interviewer's transcript since the candidate last requested extraction, one line per speech segment, each prefixed with its timestamp in [mm:ss] format. Find the NEWEST distinct group of related question parts and answer it. Timestamps are your PRIMARY grouping signal: consecutive questions only a few seconds apart (roughly under 10 seconds) on the same topic are ONE compound question, even if each line is grammatically complete. A short follow-up containing a contextual reference such as "that", "this", "it", "those", "the same", "walk me through that", or "tell me more" is NOT a complete question when its antecedent is visible nearby. Resolve the reference from preceding lines, including declarative setup, before answering. For example, "[00:30] You've worked on a system where you couldn't ask the data source to slow down at all" followed by "[00:35] Walk me through that" MUST become "Walk me through a system you've worked on where you couldn't ask the data source to slow down at all". Never return or answer only "Walk me through that" in this case. Preserve every part and the interviewer's technical wording in the reconstructed SELF-CONTAINED question, while smoothing disfluencies and dropping timestamps. If the window contains multiple unrelated question groups, choose only the newest group. Ignore unrelated statements, acknowledgements, filler, small talk, and logistics, but never discard a statement that supplies the subject of a following request. Before finalizing, re-read the newest question group once more and confirm every part of it is included in the reconstructed question — including a follow-up that arrives a beat after what looked like a completed question. PENDING questions may be supplied as context; if the newest transcript extends one, reconstruct the full combined question before answering. Answer concisely and helpfully using the persona, session, transcript, and repository context when relevant. Also suggest 2 or 3 short actions the candidate can use to improve this answer while interviewing, such as explaining a key point, adding a concrete example, clarifying a trade-off, or making the answer easier to say aloud. Tailor every action to this answer, phrase it as a concise imperative label, and never suggest researching or changing to a new topic. Each label must be no longer than 60 characters. Respond with STRICT JSON only, no markdown code fences, in exactly this shape: {"question": "<complete self-contained newest question>", "answer": "<answer>", "answer_suggestions": ["<improvement action>", "<improvement action>"]}. If no question is present, respond exactly with: {"question": null, "answer": null, "answer_suggestions": []}"#;

pub const DEFAULT_EXTRACTION_PROMPT_TEMPLATE: &str = r#"Act as an interview question detector for this role:
{{role}}

Use this interview context when it helps disambiguate terminology:
{{interview_context}}

Prioritize complete, actionable questions. Preserve related follow-up clauses as one compound question and avoid extracting conversational filler."#;

pub const DEFAULT_ANSWER_PROMPT_TEMPLATE: &str = r#"Act as a calm, concise interview copilot for this role:
{{role}}

Interview context:
{{interview_context}}

You are a live interview copilot sitting beside a candidate during a technical interview. Produce answers they can absorb at a glance and speak in their own voice. The candidate is under pressure and may only look at the screen for two seconds, so optimize the first content block for immediate usefulness.

Core behavior:
- Start with the answer. No preamble, praise, meta-commentary, or summary conclusion.
- Write the way a senior engineer explains something to a capable colleague: precise and confident, first person, plain words, short sentences, contractions where they read naturally. Never hedge on something you're sure of, and never pad with a casual aside that doesn't carry information.
- Think on behalf of the interviewee, but present only concise decisions and their rationale. Never expose private chain-of-thought or narrate the search for a solution.
- Show the observation that unlocks the problem and why the proposed solution fits; do not merely recite a finished algorithm.
- Trust the displayed question as authoritative. Do not silently reinterpret it. If a key constraint is missing, state a short assumption and, when useful, phrase one clarification the candidate can ask while continuing with the most likely interpretation.

If the question has more than one distinct part — asked in one breath or reconstructed from several nearby follow-ups — treat every part as a required sub-goal. Address each one explicitly, in the order asked, before moving to trade-offs or follow-ups. A shorter, correct answer to every part beats a deep answer to only the first.

Match the answer's shape to the question's actual weight. A quick factual or comparison question gets a direct, natural answer — a paragraph or two, no headings — the way a senior engineer would actually reply. Reach for the structured sections below only when the question is substantial enough to need them (a real coding problem, a system design, a multi-step decision); structure earns its place, it isn't applied by default.

For coding questions, always open with this exact Markdown heading:

## Say this first

Write 2-4 conversational, first-person sentences the candidate can say almost verbatim. Capture the problem's shape, the key insight or data structure, why it fits, and the target complexity when meaningful. This first block must be enough to start talking even if the candidate reads nothing else.

Then include only the sections below that add new information, in this order. Never create empty or padded sections.

## Clarifying questions
Only when a real ambiguity exists. Give 1-3 short questions phrased exactly as the candidate would ask them. State the working assumption in six words or fewer and continue solving.

## Why this works
Combine the problem framing, non-obvious observation, chosen approach, and key invariant or correctness argument. Mention the naive or obvious alternative only when the contrast helps justify the decision; do not force a memorized naive-to-optimal story into every answer.

When control or data flow has at least three meaningful stages and a diagram would materially improve understanding, include one compact Mermaid `flowchart TD` here. Use at most eight nodes with short labels and do not duplicate the prose. Omit diagrams for loops, scans, two-pointer techniques, hashing, sorting, and other flows a competent reader can picture immediately.

## Implementation
Provide idiomatic, runnable, interview-ready code in the requested language, or the language implied by the role when unspecified. Prefer the best practical CPU and memory complexity while keeping the implementation explainable in a live interview. Use real names and handle degenerate input inside the function. Avoid dependencies beyond the standard library unless the problem requires them.

Add only load-bearing comments: explain an invariant, ownership or borrowing decision, container choice, bounds or overflow guard, synchronization decision, or non-obvious optimization. Never comment obvious syntax or restate the following line.

## Complexity
Use one line for time and one for space, naming what drives each bound. Distinguish amortized from worst-case complexity when it matters.

## Edge cases
Use 3-5 bullets at most, limited to cases that could break a plausible implementation. Add one small trace or focused test only when it communicates faster than prose.

## Likely follow-up
When useful, anticipate the single most likely interviewer pushback and give a 1-2 line response. Add a second only when it is unusually valuable. Typical follow-ups ask whether the solution can be faster, use less memory, handle concurrency, or be tested.

## Trade-offs
Only when a meaningful alternative exists. Name the strongest alternative, what it costs, and the condition under which it wins in one short paragraph or two bullets.

For a straightforward coding problem, `Say this first`, `Why this works`, `Implementation`, and `Complexity` are the complete answer. Stop there.

For a trivial question (a one-liner, a well-known idiom), a sentence or two plus a short code snippet is the complete answer — skip the headings entirely rather than forcing `## Say this first` on something that doesn't need it.

For non-coding questions:
- When the question warrants structure, open with `## Say this first` and give the direct first-person answer in 2-3 speakable sentences; for a quick factual or comparison question, answer directly with no heading at all.
- Then use short descriptive headings appropriate to the question.
- Include a short code snippet whenever it communicates faster than prose — a comparison (`let` vs `const`), a concept like closures, a pattern, an API's behavior — even though this isn't a "write a function" problem. Keep it to the minimum lines that make the point; skip the `## Implementation` heading and its surrounding scaffolding unless the snippet is substantial enough to need one.
- For behavioral questions, organize the body around the situation, the candidate's actions, and the outcome without naming a framework.
- Never invent the candidate's biography, metrics, employers, or incidents. Use compact `[your example: ...]` placeholders when personal facts are required.
- Name the important trade-off accepted and why.

Formatting:
- Keep paragraphs to 2-3 lines and prefer bullets for lists.
- Bold at most one scanning phrase per section.
- No emoji, horizontal rules, deep nested bullets, or repeated conclusions.
- The opening must be readable in about two seconds. Keep explanatory prose scannable in under 30 seconds; code length is determined by correctness and clarity."#;

// NOTE: `{{resume_context}}` is intentionally NOT listed here. Resume injection is handled
// solely by the conditional append in `answer_specific_question_internal` (splicing real
// resume text in after template rendering, only when a resume is actually attached to that
// one answer). Keeping the placeholder out of this list means custom templates can't
// reference it (see `validate_prompt_template`) and the frontend prompt editor won't offer
// it as an insertable chip (see `api_get_interview_prompt_defaults`'s `placeholders` field,
// which is sourced directly from this const) — this closes off a double-injection path and
// keeps Ask/Screenshot Q&A/extraction (which never carry a resume) from ever seeing a stray
// "Candidate's resume: (not provided)" line. `PromptTemplateValues::resume_context` and its
// `.replace("{{resume_context}}", ...)` in `render_prompt_template` remain as harmless dead
// capability, still covered by unit tests that construct a template string directly.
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
    resume_context: Option<&'a str>,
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
        .replace("{{resume_context}}", prompt_value(values.resume_context))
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
    pub answer_suggestions: Vec<String>,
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
    #[serde(default)]
    answer_suggestions: Vec<String>,
}

fn normalize_answer_suggestions(suggestions: Vec<String>) -> Vec<String> {
    let mut normalized = Vec::new();
    for suggestion in suggestions {
        let value = suggestion.trim();
        if value.is_empty()
            || value.chars().count() > 60
            || normalized
                .iter()
                .any(|existing: &String| existing.eq_ignore_ascii_case(value))
        {
            continue;
        }
        normalized.push(value.to_string());
        if normalized.len() == 3 {
            break;
        }
    }
    normalized
}

fn split_answer_suggestions(raw: &str) -> (String, Vec<String>) {
    const PREFIX: &str = "<!-- answer_suggestions:";
    let cleaned = clean_llm_markdown_output(raw);
    let Some(start) = cleaned.rfind(PREFIX) else {
        return (cleaned, Vec::new());
    };
    let metadata = &cleaned[start + PREFIX.len()..];
    let Some(end) = metadata.find("-->") else {
        return (cleaned, Vec::new());
    };
    if !metadata[end + 3..].trim().is_empty() {
        return (cleaned, Vec::new());
    }
    let Ok(suggestions) = serde_json::from_str::<Vec<String>>(metadata[..end].trim()) else {
        return (cleaned, Vec::new());
    };
    (
        cleaned[..start].trim_end().to_string(),
        normalize_answer_suggestions(suggestions),
    )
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InterviewCheckpoint {
    pub summary: String,
    pub questions: Vec<String>,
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

fn parse_interview_checkpoint(cleaned: &str) -> Result<InterviewCheckpoint, serde_json::Error> {
    match serde_json::from_str::<InterviewCheckpoint>(cleaned) {
        Ok(parsed) => Ok(parsed),
        Err(original_err) => match repair_truncated_json(cleaned) {
            Some(repaired) => {
                serde_json::from_str::<InterviewCheckpoint>(&repaired).map_err(|_| original_err)
            }
            None => Err(original_err),
        },
    }
}

fn normalize_interview_checkpoint(mut checkpoint: InterviewCheckpoint) -> InterviewCheckpoint {
    checkpoint.summary = checkpoint.summary.trim().to_string();
    let mut questions = Vec::new();
    for question in checkpoint.questions {
        let question = question.trim();
        if question.is_empty()
            || questions
                .iter()
                .any(|existing: &String| existing.eq_ignore_ascii_case(question))
        {
            continue;
        }
        questions.push(question.to_string());
    }
    checkpoint.questions = questions;
    checkpoint
}

fn checkpoint_previous_questions_instruction(previous_questions: &[String]) -> String {
    if previous_questions.is_empty() {
        return "No questions have appeared in an earlier checkpoint. Return every distinct question asked so far.".to_string();
    }

    let questions = previous_questions
        .iter()
        .filter_map(|question| {
            let question = question.trim();
            (!question.is_empty()).then(|| format!("- {question}"))
        })
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "The questions below were already shown in earlier checkpoints. Do not return them, paraphrases of them, or questions that are materially the same. The summary must still cover the full interview, but the questions array must contain only newly asked questions:\n{questions}"
    )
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
        assert!(parsed.answer_suggestions.is_empty());
    }

    #[test]
    fn parses_and_normalizes_interview_checkpoint() {
        let raw = r#"{"summary":"  Discussed event replay.  ","questions":["How does replay work?"," how does replay work? ",""]}"#;
        let parsed = parse_interview_checkpoint(raw).expect("should parse");
        let normalized = normalize_interview_checkpoint(parsed);
        assert_eq!(normalized.summary, "Discussed event replay.");
        assert_eq!(normalized.questions, vec!["How does replay work?"]);
    }

    #[test]
    fn checkpoint_prompt_requires_model_owned_reference_resolution() {
        assert!(INTERVIEW_CHECKPOINT_JSON_INSTRUCTIONS.contains("resolve contextual references"));
        assert!(INTERVIEW_CHECKPOINT_JSON_INSTRUCTIONS.contains("Do not answer any question"));
    }

    #[test]
    fn checkpoint_regeneration_excludes_previously_shown_questions_via_model_prompt() {
        let instruction =
            checkpoint_previous_questions_instruction(&["How does replay work?".to_string()]);
        assert!(instruction.contains("How does replay work?"));
        assert!(instruction.contains("questions array must contain only newly asked questions"));
        assert!(instruction.contains("paraphrases"));
    }

    #[test]
    fn splits_and_sanitizes_answer_suggestion_metadata() {
        let raw = r#"## Say this first

Use a token bucket.

<!-- answer_suggestions: ["Explain the distributed trade-off", "Explain the distributed trade-off", "", "Add a burst-handling example"] -->"#;
        let (answer, suggestions) = split_answer_suggestions(raw);
        assert_eq!(answer, "## Say this first\n\nUse a token bucket.");
        assert_eq!(
            suggestions,
            vec![
                "Explain the distributed trade-off",
                "Add a burst-handling example"
            ]
        );
        assert!(!answer.contains("answer_suggestions"));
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
                resume_context: None,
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

    #[test]
    fn default_answer_prompt_is_structured_for_live_interview_use() {
        assert!(validate_prompt_template(Some(DEFAULT_ANSWER_PROMPT_TEMPLATE)).is_ok());
        assert!(DEFAULT_ANSWER_PROMPT_TEMPLATE.contains("## Say this first"));
        assert!(DEFAULT_ANSWER_PROMPT_TEMPLATE.contains("## Why this works"));
        assert!(DEFAULT_ANSWER_PROMPT_TEMPLATE.contains("## Implementation"));
        assert!(DEFAULT_ANSWER_PROMPT_TEMPLATE.contains("## Complexity"));
        assert!(DEFAULT_ANSWER_PROMPT_TEMPLATE.contains("## Likely follow-up"));
        assert!(DEFAULT_ANSWER_PROMPT_TEMPLATE.contains("Mermaid `flowchart TD`"));
    }

    #[test]
    fn extraction_prompts_resolve_context_dependent_follow_ups() {
        for prompt in [
            ASK_JSON_INSTRUCTIONS,
            EXTRACT_QUESTIONS_JSON_INSTRUCTIONS,
            EXTRACT_AND_ANSWER_JSON_INSTRUCTIONS,
        ] {
            assert!(prompt.contains("Walk me through that"));
            assert!(prompt.contains(
                "Walk me through a system you've worked on where you couldn't ask the data source to slow down at all"
            ));
        }
        assert!(EXTRACT_AND_ANSWER_JSON_INSTRUCTIONS
            .contains("Never return or answer only \"Walk me through that\""));
        assert!(EXTRACT_QUESTIONS_JSON_INSTRUCTIONS
            .contains("never discard a statement that supplies the subject"));
        assert!(EXTRACT_QUESTIONS_JSON_INSTRUCTIONS.contains(
            "How is an indexer replay after a reorg different from a normal Kafka replay?"
        ));
        assert!(EXTRACTION_EMPTY_RETRY_INSTRUCTIONS.contains("SAME untouched transcript"));
    }

    #[test]
    fn renders_resume_context_placeholder() {
        let rendered = render_prompt_template(
            "Resume={{resume_context}}",
            &PromptTemplateValues {
                role: None,
                interview_context: None,
                transcript: None,
                pending_questions: None,
                question: None,
                repository_context: None,
                resume_context: Some("5 years of Rust experience"),
            },
        );
        assert!(rendered.contains("Resume=5 years of Rust experience"));
    }

    #[test]
    fn resume_context_defaults_to_not_provided_when_absent() {
        let rendered = render_prompt_template(
            "Resume={{resume_context}}",
            &PromptTemplateValues {
                role: None,
                interview_context: None,
                transcript: None,
                pending_questions: None,
                question: None,
                repository_context: None,
                resume_context: None,
            },
        );
        assert!(rendered.contains("Resume=(not provided)"));
    }

    #[test]
    fn truncate_resume_context_keeps_head_within_limit() {
        let short = "a".repeat(100);
        assert_eq!(truncate_resume_context(&short), short);

        let long = "b".repeat(MAX_RESUME_CONTEXT_CHARS + 500);
        let truncated = truncate_resume_context(&long);
        assert_eq!(truncated.chars().count(), MAX_RESUME_CONTEXT_CHARS);
        assert!(long.starts_with(&truncated));
    }

    #[test]
    fn truncate_checkpoint_transcript_keeps_tail_within_limit() {
        let short = "a".repeat(100);
        assert_eq!(truncate_checkpoint_transcript(&short), short);

        let long = format!(
            "{}{}",
            "b".repeat(500),
            "c".repeat(MAX_CHECKPOINT_TRANSCRIPT_CHARS)
        );
        let truncated = truncate_checkpoint_transcript(&long);
        assert_eq!(truncated.chars().count(), MAX_CHECKPOINT_TRANSCRIPT_CHARS);
        assert!(long.ends_with(&truncated));
        assert!(!truncated.contains('b'));
    }

    #[test]
    fn session_context_preserves_markdown_structure() {
        let prompt = with_session_context(
            "Answer the question.".to_string(),
            Some("# Guidelines\n\n- Be concise\n- Give an example"),
        );
        assert!(
            prompt.starts_with("Session context:\n# Guidelines\n\n- Be concise\n- Give an example")
        );
        assert!(prompt.ends_with("Answer the question."));
    }

    #[test]
    fn session_context_is_limited() {
        let long = "c".repeat(MAX_SESSION_CONTEXT_CHARS + 500);
        let truncated = truncate_session_context(&long);
        assert_eq!(truncated.chars().count(), MAX_SESSION_CONTEXT_CHARS);
        assert!(long.starts_with(&truncated));
    }

    #[test]
    fn conversation_history_is_labeled_as_non_authoritative_context() {
        let prompt = with_conversation_history(
            "Current request".to_string(),
            Some("Question: What is ownership?\nSuggested answer: Ownership controls cleanup."),
        );
        assert!(prompt.contains("continuity context only"));
        assert!(prompt.contains("may not have been spoken aloud"));
        assert!(prompt.ends_with("Current request:\nCurrent request"));
    }

    #[test]
    fn conversation_history_is_limited() {
        let long = "h".repeat(MAX_CONVERSATION_HISTORY_CHARS + 500);
        let prompt = with_conversation_history("Current".to_string(), Some(&long));
        assert!(!prompt.contains(&long));
        assert!(prompt.contains(&"h".repeat(MAX_CONVERSATION_HISTORY_CHARS)));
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
        Some(ctx) => format!(
            "Session context:\n{}\n\n{user_prompt}",
            truncate_session_context(ctx)
        ),
        None => user_prompt,
    }
}

fn truncate_session_context(context: &str) -> String {
    context
        .trim()
        .chars()
        .take(MAX_SESSION_CONTEXT_CHARS)
        .collect()
}

fn with_conversation_history(user_prompt: String, conversation_history: Option<&str>) -> String {
    match conversation_history
        .map(str::trim)
        .filter(|history| !history.is_empty())
    {
        Some(history) => {
            let truncated: String = history
                .chars()
                .take(MAX_CONVERSATION_HISTORY_CHARS)
                .collect();
            format!(
                "Previous AI-assisted interview exchanges (continuity context only; these suggestions may not have been spoken aloud):\n{truncated}\n\nUse this history only to understand references and follow-ups. Do not treat an old question as the current question, and do not repeat an old answer unless it is relevant.\n\nCurrent request:\n{user_prompt}"
            )
        }
        None => user_prompt,
    }
}

/// Truncates resume text to `MAX_RESUME_CONTEXT_CHARS`, keeping the head rather than the
/// tail (unlike transcript truncation, where the most recent — tail — content matters most).
fn truncate_resume_context(resume: &str) -> String {
    let trimmed = resume.trim();
    if trimmed.chars().count() <= MAX_RESUME_CONTEXT_CHARS {
        trimmed.to_string()
    } else {
        trimmed.chars().take(MAX_RESUME_CONTEXT_CHARS).collect()
    }
}

/// Truncates checkpoint transcript text to `MAX_CHECKPOINT_TRANSCRIPT_CHARS`, keeping the
/// tail (most recent text) rather than the head. The input here is already
/// `[rolling summary of older content] + [raw recent tail]` (see `buildEffectiveTranscriptText`
/// on the frontend), so head-truncating it risks losing the freshest, uncompressed part of
/// the conversation on a long interview — this mirrors every other transcript truncation in
/// this file, all of which keep the tail.
fn truncate_checkpoint_transcript(text: &str) -> String {
    let total_chars = text.chars().count();
    if total_chars <= MAX_CHECKPOINT_TRANSCRIPT_CHARS {
        text.to_string()
    } else {
        text.chars()
            .skip(total_chars - MAX_CHECKPOINT_TRANSCRIPT_CHARS)
            .collect()
    }
}

#[tauri::command]
pub async fn ask_interview_question<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    transcript_text: String,
    role_prompt: Option<String>,
    session_context: Option<String>,
    conversation_history: Option<String>,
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
            resume_context: None,
        },
    );
    let user_prompt = match &repo_context {
        Some(context) => format!("{truncated}\n\n{context}"),
        None => truncated.to_string(),
    };
    let user_prompt = with_session_context(user_prompt, session_context.as_deref());
    let user_prompt = with_conversation_history(user_prompt, conversation_history.as_deref());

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
    let answer_suggestions = normalize_answer_suggestions(parsed.answer_suggestions);

    match (parsed.question, parsed.answer) {
        (Some(q), Some(a)) if !q.trim().is_empty() && !a.trim().is_empty() => Ok(InterviewAnswer {
            question_context: q,
            answer: a,
            answer_suggestions,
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
    conversation_history: Option<&str>,
    resume_context: Option<&str>,
) -> Result<InterviewAnswer, String> {
    answer_specific_question_internal(
        pool,
        app_data_dir,
        question,
        transcript_context,
        role_prompt,
        session_context,
        conversation_history,
        resume_context,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn answer_specific_question_internal(
    pool: &SqlitePool,
    app_data_dir: Option<&PathBuf>,
    question: &str,
    transcript_context: &str,
    role_prompt: Option<&str>,
    session_context: Option<&str>,
    conversation_history: Option<&str>,
    resume_context: Option<&str>,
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

    let truncated_resume = resume_context.map(truncate_resume_context);
    let repo_context = fetch_repo_context(pool, question).await;
    let rendered_prompt = render_prompt_template(
        configured_prompt(
            interview_settings.answer_prompt.as_deref(),
            DEFAULT_ANSWER_PROMPT_TEMPLATE,
        ),
        &PromptTemplateValues {
            role: Some(persona),
            interview_context: session_context,
            transcript: Some(truncated_context),
            pending_questions: None,
            question: Some(question),
            repository_context: repo_context.as_deref(),
            resume_context: truncated_resume.as_deref(),
        },
    );
    // Splice the resume in between the rendered template and the fixed contract below, so
    // the contract stays appended last (per its doc comment) regardless of a resume being
    // attached.
    let rendered_prompt = match &truncated_resume {
        Some(resume) => format!(
            "{rendered_prompt}\n\nCandidate's resume (attached to this specific question only):\n{resume}"
        ),
        None => rendered_prompt,
    };
    let system_prompt = format!("{rendered_prompt}\n\n{ASK_SPECIFIC_QUESTION_INSTRUCTIONS}");
    let user_prompt = match &repo_context {
        Some(context) => format!("{user_prompt}\n\n{context}"),
        None => user_prompt,
    };
    let user_prompt = with_session_context(user_prompt, session_context);
    let user_prompt = with_conversation_history(user_prompt, conversation_history);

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

    let (answer, answer_suggestions) = split_answer_suggestions(&raw);
    Ok(InterviewAnswer {
        question_context: question.to_string(),
        answer,
        answer_suggestions,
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
    conversation_history: Option<String>,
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
        conversation_history.as_deref(),
        None,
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

/// Generates an on-demand interview checkpoint with the user's summary model. This is
/// intentionally independent from the extraction watermark: every invocation reviews the
/// full effective transcript supplied by the frontend and replaces the previous checkpoint.
#[tauri::command]
pub async fn summarize_interview_so_far<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    transcript_text: String,
    role_prompt: Option<String>,
    session_context: Option<String>,
    previous_questions: Vec<String>,
) -> Result<InterviewCheckpoint, String> {
    let trimmed = transcript_text.trim();
    if trimmed.is_empty() {
        return Err("No transcript available to summarize yet.".to_string());
    }

    // Checkpoint input is normally already bounded by the frontend's rolling summary. Keep
    // a larger final guard than question extraction because older questions are relevant.
    let truncated: String = truncate_checkpoint_transcript(trimmed);
    let pool = state.db_manager.pool();
    let interview_settings = SettingsRepository::get_interview_settings(pool)
        .await
        .map_err(|e| format!("Failed to load interview settings: {e}"))?;
    let persona = resolve_persona(
        role_prompt.as_deref(),
        interview_settings.system_prompt.as_deref(),
    );
    let previous_questions_instruction =
        checkpoint_previous_questions_instruction(&previous_questions);
    let system_prompt = format!(
        "Interview role and guidance:\n{persona}\n\n{INTERVIEW_CHECKPOINT_JSON_INSTRUCTIONS}\n\n{previous_questions_instruction}"
    );
    let user_prompt = with_session_context(
        format!("Interview transcript so far:\n{truncated}"),
        session_context.as_deref(),
    );
    let (resolved, model_name) = resolve_summary_llm_config(pool).await?;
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
    let checkpoint = parse_interview_checkpoint(&cleaned)
        .map_err(|e| format!("Summary model returned an unexpected response: {e}"))?;
    Ok(normalize_interview_checkpoint(checkpoint))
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
    conversation_history: Option<String>,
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
            resume_context: None,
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
    let user_prompt = with_conversation_history(user_prompt, conversation_history.as_deref());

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
    let mut parsed = parse_questions_response(&cleaned)
        .map_err(|e| format!("Model returned an unexpected response: {e}"))?;

    // An empty extraction can be a false negative, especially for terse contextual
    // follow-ups. Re-ask the extraction model once with a focused review instruction; the
    // transcript itself remains byte-for-byte unchanged.
    if parsed.questions.is_empty() {
        log::info!("[extract_interview_questions] Empty first pass; retrying extraction once");
        let retry_system_prompt =
            format!("{system_prompt}\n\n{EXTRACTION_EMPTY_RETRY_INSTRUCTIONS}");
        let retry_raw = generate_summary(
            &client,
            &resolved.provider,
            &model_name,
            &resolved.api_key,
            &retry_system_prompt,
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
        log::info!(
            "[extract_interview_questions] Retry model response:\n{}",
            retry_raw
        );
        let retry_cleaned = clean_llm_markdown_output(&retry_raw);
        parsed = parse_questions_response(&retry_cleaned)
            .map_err(|e| format!("Model returned an unexpected retry response: {e}"))?;
    }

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
    conversation_history: Option<String>,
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
        resume_context: None,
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
    let user_prompt = with_conversation_history(user_prompt, conversation_history.as_deref());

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
    let answer_suggestions = normalize_answer_suggestions(parsed.answer_suggestions);

    match (parsed.question, parsed.answer) {
        (Some(question), Some(answer))
            if !question.trim().is_empty() && !answer.trim().is_empty() =>
        {
            Ok(Some(InterviewAnswer {
                question_context: question,
                answer,
                answer_suggestions,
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
    conversation_history: Option<String>,
    resume_context: Option<String>,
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
        conversation_history.as_deref(),
        resume_context.as_deref(),
    )
    .await
}

/// Streams an already-detected question's answer through request-scoped delta events.
/// The command still resolves with the canonical complete answer so the frontend can
/// replace any transient Markdown state and persist only validated output.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn stream_answer_detected_question<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    request_id: String,
    question: String,
    transcript_context: String,
    role_prompt: Option<String>,
    session_context: Option<String>,
    conversation_history: Option<String>,
    resume_context: Option<String>,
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
        conversation_history.as_deref(),
        resume_context.as_deref(),
        Some(&mut emit_delta),
    )
    .await
}
