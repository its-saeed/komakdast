# Resume/CV Attachment for Interview Answers — Design

Date: 2026-08-10
Status: Approved for planning

## Problem

Ask/live-detection/screenshot answers currently have no knowledge of the candidate's actual background. The user wants to attach their resume/CV so answers can be personalized (e.g. reference real experience) without doing this manually every time.

## Scope

- Plain-text `.md` resume upload only. No PDF/DOCX parsing (no parsing crate exists in the repo today; adding one is out of scope).
- Exactly one resume at a time (not a saved list of named presets like Roles).
- Resume is global by default, with a per-session, one-time override.
- Resume text is auto-injected as context into every existing interview-answer LLM call (Ask, live question detection, screenshot Q&A). No new standalone "ask about my resume" UI.

## Data & Storage

Extend the existing singleton `settings` row (the same row that already holds `interviewSystemPrompt`, `interviewAnswerPrompt`, etc.) rather than introducing a new table — consistent with the "one resume at a time" model and the codebase's existing pattern of config-as-columns-on-singleton-row.

New migration:
```sql
ALTER TABLE settings ADD COLUMN interviewResumeFileName TEXT;
ALTER TABLE settings ADD COLUMN interviewResumeContent TEXT;
```
Both nullable; no resume attached is the default state.

`InterviewSettings` (`frontend/src-tauri/src/database/repositories/setting.rs`) gains:
```rust
pub resume_file_name: Option<String>,
pub resume_content: Option<String>,
```
Read/written by the existing `get_interview_settings` / `save_interview_settings` methods — no new repository file needed.

### File read command

A new Tauri command, mirroring the existing `select_and_validate_audio_command` pattern (`audio/import.rs`):
- Opens a native file dialog via `tauri_plugin_dialog`, filtered to `.md`.
- Reads the selected file as UTF-8 text (`std::fs::read_to_string`).
- Rejects: non-UTF-8 content, files over ~200KB.
- Returns `{ file_name: String, content: String }` to the frontend.
- Does **not** persist anything itself — callers (Settings save handler, or New Interview dialog session state) decide what to do with the result.

This single command is reused by both the Settings upload button and the New Interview dialog's session-only swap.

## UI Flow

### Settings (Interview tab)

New "Resume" subsection alongside existing role/model settings:
- Shows current state: filename + short preview if attached, or an empty "No resume attached" state.
- "Upload" → file dialog → read → `api_save_interview_settings` with the new content, persisting as the global default.
- "Remove" → saves with both resume fields cleared to `null`.

### New Interview dialog

Alongside the existing Role / session-context / capture-target controls:
- On open, shows the currently saved default resume (filename) from `api_get_interview_settings`.
- "Attach different resume" uploads a `.md` for **this session only** — updates local dialog state, does not touch the saved settings row.
- A clear/"don't use a resume this session" action is available.
- On Start, the resolved resume text (session override if picked, else the saved default) is stored on `InterviewSessionContext` as new fields: `resumeText: string | null`, `resumeFileName: string | null`.

### Live session badge

Small badge near the existing `RepoStatusStrip`, e.g. "Resume: john_resume.md", with a "detach" action that clears `resumeText`/`resumeFileName` in session context for the rest of the recording. Session-scoped only (no DB write), consistent with how `defaultCaptureTargetId` is mutated independently today.

### Threading into answers

`InterviewSessionContext.resumeText` is read at the same call sites as `rolePrompt`/`sessionContext` and passed as a new `resume_context: Option<String>` param into every interview-answer command: `ask_interview_question`, `extract_interview_questions`, `answer_detected_question`, `extract_and_answer_screenshot_question`, `extract_and_answer_interview_question`, `stream_answer_detected_question`. Same call sites, one additional param — no new plumbing pattern.

## Prompt Injection

Follows the existing `fetch_repo_context` / `{{repository_context}}` pattern in `summary/interview_commands.rs`:
- Add `resume_context: String` to `PromptTemplateValues`.
- Add `{{resume_context}}` to `PROMPT_PLACEHOLDERS`.
- Wire it into the default answer prompt template, e.g. "Candidate's resume:\n{{resume_context}}".
- Backend commands accept the already-resolved `resume_context: Option<String>` from the frontend (no extra DB read on the answer hot path, mirroring how `role_prompt`/`session_context` work today).
- `None`/empty resolves the placeholder to an empty string — fail-open, never blocks an answer.

## Truncation

Resume text is capped at ~8,000 characters (~2K tokens) before injection, applied uniformly at every splice point, to bound token-budget growth across every Ask/detection/screenshot call regardless of source file length. Truncation is silent — same fail-open philosophy as repo context; no user-facing error.

## Error Handling

- Dialog cancelled → no-op, prior state untouched.
- Non-`.md` file → filtered at the OS dialog level (`add_filter`); UTF-8 read-failure guard as a backstop → toast "Couldn't read file as text."
- File over 200KB → rejected before read, toast shown, nothing saved.
- Missing/cleared resume at answer time → template placeholder resolves to empty string; no special-cased error path in the LLM call chain.

## Testing

**Rust unit tests**:
- Truncation helper boundary cases.
- `PromptTemplateValues` placeholder substitution with and without `resume_context`.
- `get_interview_settings` / `save_interview_settings` round-trip with the two new columns.

**Manual verification** (repo convention — no automated frontend test suite):
- Upload a small `.md` resume containing a distinctive fact; ask a question in a live session; confirm the answer reflects it.
- Confirm the New Interview dialog's session swap does not persist to Settings.
- Confirm Remove in Settings clears the saved default.
- Confirm the live badge appears/detaches correctly and detaching doesn't touch the DB.

## Out of Scope

- PDF/DOCX parsing.
- Multiple saved/named resumes.
- Per-Role resume association.
- Standalone "ask about my resume" Q&A UI outside the interview-answer flows.
