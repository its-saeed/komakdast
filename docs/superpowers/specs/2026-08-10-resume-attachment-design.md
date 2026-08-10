# Resume/CV Attachment for Interview Answers — Design

Date: 2026-08-10
Status: Approved for planning
Revision: simplified — per-question opt-in instead of always-on session context (see "Revision History")

## Problem

Ask/live-detection/screenshot answers currently have no knowledge of the candidate's actual background. The user wants to attach their resume/CV so a specific answer can be personalized (e.g. reference real experience) on demand, without an always-on injection into every answer.

## Scope

- Plain-text `.md` resume upload only. No PDF/DOCX parsing (no parsing crate exists in the repo today; adding one is out of scope).
- Exactly one resume at a time, managed globally in Settings (not a saved list of named presets like Roles).
- Resume is **opt-in per question**: attaching it is an explicit action on a specific detected question, not automatic context on every LLM call.
- Only the Live Question Detection flow (`DetectedQuestionsList.tsx`) gets the attach action. Ask and Screenshot Q&A are untouched in this iteration.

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
- Does **not** persist anything itself — the Settings save handler decides what to do with the result.

## UI Flow

### Settings (Interview tab)

New "Resume" subsection alongside existing role/model settings:
- Shows current state: filename + short preview if attached, or an empty "No resume attached" state.
- "Upload" → file dialog → read → `api_save_interview_settings` with the new content, persisting as the global default.
- "Remove" → saves with both resume fields cleared to `null`.

This is the *only* place a resume is set or changed. There is no per-session resume selection and no New Interview dialog changes.

### Live Question Detection — per-question attach

Each pending question card in [DetectedQuestionsList.tsx](frontend/src/components/DetectedQuestionsList.tsx) currently has a single click-to-answer action (`answer_detected_question`). This gets a small split control:
- Primary click → existing "Answer" behavior, unchanged.
- Dropdown trigger (chevron/paperclip icon) → opens a menu with one item for now: **"Answer with Resume"**.

Clicking "Answer with Resume" answers *that specific question* immediately — one click does both attach and answer, matching the existing click-to-answer interaction, just with an added context source. It reads the saved global resume (`api_get_interview_settings`) at click time and passes it into the answer call for that question only. No badge, no session-level state, no persistence of "resume was used" beyond the one call.

If no resume is saved in Settings, "Answer with Resume" is disabled (or omitted from the menu) — no silent no-op.

## Prompt Injection

Follows the existing `fetch_repo_context` / `{{repository_context}}` pattern in `summary/interview_commands.rs`:
- Add `resume_context: String` to `PromptTemplateValues`.
- Add `{{resume_context}}` to `PROMPT_PLACEHOLDERS`.
- Wire it into the default answer prompt template, e.g. "Candidate's resume:\n{{resume_context}}".
- `answer_detected_question` and `stream_answer_detected_question` gain a new optional param `resume_context: Option<String>`, supplied by the frontend only when "Answer with Resume" was the trigger. All other interview-answer commands (`ask_interview_question`, `extract_interview_questions`, `extract_and_answer_screenshot_question`, `extract_and_answer_interview_question`) are unchanged and never receive this param.
- `None`/empty resolves the placeholder to an empty string — fail-open, never blocks an answer.

## Truncation

Resume text is capped at ~8,000 characters (~2K tokens) before injection. Since injection is now per-click rather than always-on, this only affects the "Answer with Resume" call path, but the cap is still applied to bound a single call's token budget regardless of source file length. Truncation is silent — no user-facing error.

## Error Handling

- Dialog cancelled (Settings upload) → no-op, prior state untouched.
- Non-`.md` file → filtered at the OS dialog level (`add_filter`); UTF-8 read-failure guard as a backstop → toast "Couldn't read file as text."
- File over 200KB → rejected before read, toast shown, nothing saved.
- "Answer with Resume" clicked with no resume saved → control is disabled/hidden rather than silently answering without resume.

## Testing

**Rust unit tests**:
- Truncation helper boundary cases.
- `PromptTemplateValues` placeholder substitution with and without `resume_context`.
- `get_interview_settings` / `save_interview_settings` round-trip with the two new columns.

**Manual verification** (repo convention — no automated frontend test suite):
- Upload a small `.md` resume containing a distinctive fact in Settings.
- In a live session with a detected question pending, click "Answer with Resume" and confirm the answer reflects the resume fact; confirm the plain "Answer" click does not.
- Confirm "Answer with Resume" is disabled/hidden when no resume is saved.
- Confirm Remove in Settings clears the saved default and disables the menu item accordingly.

## Out of Scope

- PDF/DOCX parsing.
- Multiple saved/named resumes.
- Per-Role resume association.
- Resume support in Ask or Screenshot Q&A flows.
- Any session-scoped or always-on resume context (superseded by this revision).

## Revision History

- 2026-08-10 (initial): always-on session-scoped resume, injected into every Ask/detection/screenshot call, with New Interview dialog swap and live badge.
- 2026-08-10 (this revision): simplified to a per-question, explicit "Answer with Resume" action on Live Question Detection cards only. Settings/storage design unchanged; session-level and always-on injection pieces removed.
