# Resume/CV "Answer with Resume" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user upload a single plain-text `.md` resume in Settings, then attach it on demand to one specific Live-Question-Detection card via a new "Answer with Resume" action, so that one answer (and only that one) gets the resume as extra LLM context.

**Architecture:** The resume is stored as two new nullable columns (`interviewResumeFileName`, `interviewResumeContent`) on the existing singleton `settings` row, following the exact pattern already used for `interviewAnswerPrompt`/`interviewExtractionPrompt`. A new Tauri command opens a native file dialog and reads the selected `.md` file as UTF-8 text, mirroring the existing `select_and_validate_audio_command` pattern. `answer_detected_question`/`stream_answer_detected_question` gain an optional `resume_context` parameter that the frontend only populates when the user explicitly clicks "Answer with Resume"; it flows into the shared `answer_specific_question`/`answer_specific_question_internal` helper and is spliced into the prompt via a new `{{resume_context}}` template placeholder, following the same pattern as the existing `{{repository_context}}` placeholder. No other command, and no other UI surface (Ask, Screenshot Q&A, New Interview dialog), is touched.

**Tech Stack:** Rust/Tauri 2.x backend (sqlx/SQLite, `tauri-plugin-dialog`), Next.js/React/TypeScript frontend (shadcn/ui `DropdownMenu`, `@tauri-apps/api/core` `invoke`).

## Global Constraints

- Resume upload accepts only `.md` files, read as plain UTF-8 text — no PDF/DOCX parsing, no new Cargo/npm dependency.
- Exactly one resume at a time, stored globally (singleton `settings` row) — no per-role or per-session resume storage.
- Resume text is capped at 8,000 characters before injection into any prompt (`MAX_RESUME_CONTEXT_CHARS`).
- Uploaded file is capped at 200KB before being read (`MAX_RESUME_FILE_BYTES`).
- Only `answer_detected_question` and `stream_answer_detected_question` ever receive `resume_context`; `ask_interview_question`, `extract_interview_questions`, `extract_and_answer_interview_question`, and `extract_and_answer_screenshot_question` are unchanged in behavior (always pass/resolve `None`).
- Follow the spec at [docs/superpowers/specs/2026-08-10-resume-attachment-design.md](../specs/2026-08-10-resume-attachment-design.md) (the "this revision" section is authoritative; the initial always-on design was superseded).

---

## Task 1: Database schema & repository — resume columns

**Files:**
- Create: `frontend/src-tauri/migrations/20260810000000_add_interview_resume.sql`
- Modify: `frontend/src-tauri/src/database/repositories/setting.rs:352-495`

**Interfaces:**
- Produces: `InterviewSettings.resume_file_name: Option<String>`, `InterviewSettings.resume_content: Option<String>` (both `#[serde(default)]`), and two new trailing parameters on `SettingsRepository::save_interview_settings`: `resume_file_name: Option<&str>, resume_content: Option<&str>` (added after the existing `answer_prompt: Option<&str>` parameter, so callers must pass two more positional args).

- [ ] **Step 1: Create the migration**

```sql
ALTER TABLE settings ADD COLUMN interviewResumeFileName TEXT;
ALTER TABLE settings ADD COLUMN interviewResumeContent TEXT;
```

Save as `frontend/src-tauri/migrations/20260810000000_add_interview_resume.sql`.

- [ ] **Step 2: Extend the `InterviewSettings` struct and its `Default` impl**

In `frontend/src-tauri/src/database/repositories/setting.rs`, find:

```rust
    #[serde(default)]
    pub extraction_prompt: Option<String>,
    #[serde(default)]
    pub answer_prompt: Option<String>,
}
```

Replace with:

```rust
    #[serde(default)]
    pub extraction_prompt: Option<String>,
    #[serde(default)]
    pub answer_prompt: Option<String>,
    #[serde(default)]
    pub resume_file_name: Option<String>,
    #[serde(default)]
    pub resume_content: Option<String>,
}
```

Then find, in the `Default` impl:

```rust
            extraction_prompt: None,
            answer_prompt: None,
        }
    }
}
```

Replace with:

```rust
            extraction_prompt: None,
            answer_prompt: None,
            resume_file_name: None,
            resume_content: None,
        }
    }
}
```

- [ ] **Step 3: Extend `get_interview_settings`**

Find:

```rust
        let row = sqlx::query(
            r#"
            SELECT interviewSystemPrompt, interviewUseSummaryModel, interviewProvider, interviewModel,
                   interviewVisionUseInterviewModel, interviewVisionProvider, interviewVisionModel,
                   interviewExtractionUseInterviewModel, interviewExtractionProvider, interviewExtractionModel,
                   interviewClipboardWatchEnabled, interviewExtractionPrompt, interviewAnswerPrompt
            FROM settings
            WHERE id = '1'
            LIMIT 1
            "#,
        )
        .fetch_optional(pool)
        .await?;

        match row {
            Some(record) => Ok(InterviewSettings {
                system_prompt: record.get("interviewSystemPrompt"),
                use_summary_model: record.get("interviewUseSummaryModel"),
                provider: record.get("interviewProvider"),
                model: record.get("interviewModel"),
                vision_use_interview_model: record.get("interviewVisionUseInterviewModel"),
                vision_provider: record.get("interviewVisionProvider"),
                vision_model: record.get("interviewVisionModel"),
                extraction_use_interview_model: record.get("interviewExtractionUseInterviewModel"),
                extraction_provider: record.get("interviewExtractionProvider"),
                extraction_model: record.get("interviewExtractionModel"),
                clipboard_watch_enabled: record.get("interviewClipboardWatchEnabled"),
                extraction_prompt: record.get("interviewExtractionPrompt"),
                answer_prompt: record.get("interviewAnswerPrompt"),
            }),
            None => Ok(InterviewSettings::default()),
        }
```

Replace with:

```rust
        let row = sqlx::query(
            r#"
            SELECT interviewSystemPrompt, interviewUseSummaryModel, interviewProvider, interviewModel,
                   interviewVisionUseInterviewModel, interviewVisionProvider, interviewVisionModel,
                   interviewExtractionUseInterviewModel, interviewExtractionProvider, interviewExtractionModel,
                   interviewClipboardWatchEnabled, interviewExtractionPrompt, interviewAnswerPrompt,
                   interviewResumeFileName, interviewResumeContent
            FROM settings
            WHERE id = '1'
            LIMIT 1
            "#,
        )
        .fetch_optional(pool)
        .await?;

        match row {
            Some(record) => Ok(InterviewSettings {
                system_prompt: record.get("interviewSystemPrompt"),
                use_summary_model: record.get("interviewUseSummaryModel"),
                provider: record.get("interviewProvider"),
                model: record.get("interviewModel"),
                vision_use_interview_model: record.get("interviewVisionUseInterviewModel"),
                vision_provider: record.get("interviewVisionProvider"),
                vision_model: record.get("interviewVisionModel"),
                extraction_use_interview_model: record.get("interviewExtractionUseInterviewModel"),
                extraction_provider: record.get("interviewExtractionProvider"),
                extraction_model: record.get("interviewExtractionModel"),
                clipboard_watch_enabled: record.get("interviewClipboardWatchEnabled"),
                extraction_prompt: record.get("interviewExtractionPrompt"),
                answer_prompt: record.get("interviewAnswerPrompt"),
                resume_file_name: record.get("interviewResumeFileName"),
                resume_content: record.get("interviewResumeContent"),
            }),
            None => Ok(InterviewSettings::default()),
        }
```

- [ ] **Step 4: Extend `save_interview_settings`**

Find the function signature:

```rust
    pub async fn save_interview_settings(
        pool: &SqlitePool,
        system_prompt: Option<&str>,
        use_summary_model: bool,
        provider: Option<&str>,
        model: Option<&str>,
        vision_use_interview_model: bool,
        vision_provider: Option<&str>,
        vision_model: Option<&str>,
        extraction_use_interview_model: bool,
        extraction_provider: Option<&str>,
        extraction_model: Option<&str>,
        clipboard_watch_enabled: bool,
        extraction_prompt: Option<&str>,
        answer_prompt: Option<&str>,
    ) -> std::result::Result<(), sqlx::Error> {
```

Replace with:

```rust
    pub async fn save_interview_settings(
        pool: &SqlitePool,
        system_prompt: Option<&str>,
        use_summary_model: bool,
        provider: Option<&str>,
        model: Option<&str>,
        vision_use_interview_model: bool,
        vision_provider: Option<&str>,
        vision_model: Option<&str>,
        extraction_use_interview_model: bool,
        extraction_provider: Option<&str>,
        extraction_model: Option<&str>,
        clipboard_watch_enabled: bool,
        extraction_prompt: Option<&str>,
        answer_prompt: Option<&str>,
        resume_file_name: Option<&str>,
        resume_content: Option<&str>,
    ) -> std::result::Result<(), sqlx::Error> {
```

Then find the query body:

```rust
        sqlx::query(
            r#"
            INSERT INTO settings (id, provider, model, whisperModel, interviewSystemPrompt, interviewUseSummaryModel, interviewProvider, interviewModel, interviewVisionUseInterviewModel, interviewVisionProvider, interviewVisionModel, interviewExtractionUseInterviewModel, interviewExtractionProvider, interviewExtractionModel, interviewClipboardWatchEnabled, interviewExtractionPrompt, interviewAnswerPrompt)
            VALUES ('1', 'openai', 'gpt-4o', 'large-v3', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            ON CONFLICT(id) DO UPDATE SET
                interviewSystemPrompt = excluded.interviewSystemPrompt,
                interviewUseSummaryModel = excluded.interviewUseSummaryModel,
                interviewProvider = excluded.interviewProvider,
                interviewModel = excluded.interviewModel,
                interviewVisionUseInterviewModel = excluded.interviewVisionUseInterviewModel,
                interviewVisionProvider = excluded.interviewVisionProvider,
                interviewVisionModel = excluded.interviewVisionModel,
                interviewExtractionUseInterviewModel = excluded.interviewExtractionUseInterviewModel,
                interviewExtractionProvider = excluded.interviewExtractionProvider,
                interviewExtractionModel = excluded.interviewExtractionModel,
                interviewClipboardWatchEnabled = excluded.interviewClipboardWatchEnabled,
                interviewExtractionPrompt = excluded.interviewExtractionPrompt,
                interviewAnswerPrompt = excluded.interviewAnswerPrompt
            "#,
        )
        .bind(system_prompt)
        .bind(use_summary_model)
        .bind(provider)
        .bind(model)
        .bind(vision_use_interview_model)
        .bind(vision_provider)
        .bind(vision_model)
        .bind(extraction_use_interview_model)
        .bind(extraction_provider)
        .bind(extraction_model)
        .bind(clipboard_watch_enabled)
        .bind(extraction_prompt)
        .bind(answer_prompt)
        .execute(pool)
        .await?;

        Ok(())
    }
}
```

Replace with:

```rust
        sqlx::query(
            r#"
            INSERT INTO settings (id, provider, model, whisperModel, interviewSystemPrompt, interviewUseSummaryModel, interviewProvider, interviewModel, interviewVisionUseInterviewModel, interviewVisionProvider, interviewVisionModel, interviewExtractionUseInterviewModel, interviewExtractionProvider, interviewExtractionModel, interviewClipboardWatchEnabled, interviewExtractionPrompt, interviewAnswerPrompt, interviewResumeFileName, interviewResumeContent)
            VALUES ('1', 'openai', 'gpt-4o', 'large-v3', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            ON CONFLICT(id) DO UPDATE SET
                interviewSystemPrompt = excluded.interviewSystemPrompt,
                interviewUseSummaryModel = excluded.interviewUseSummaryModel,
                interviewProvider = excluded.interviewProvider,
                interviewModel = excluded.interviewModel,
                interviewVisionUseInterviewModel = excluded.interviewVisionUseInterviewModel,
                interviewVisionProvider = excluded.interviewVisionProvider,
                interviewVisionModel = excluded.interviewVisionModel,
                interviewExtractionUseInterviewModel = excluded.interviewExtractionUseInterviewModel,
                interviewExtractionProvider = excluded.interviewExtractionProvider,
                interviewExtractionModel = excluded.interviewExtractionModel,
                interviewClipboardWatchEnabled = excluded.interviewClipboardWatchEnabled,
                interviewExtractionPrompt = excluded.interviewExtractionPrompt,
                interviewAnswerPrompt = excluded.interviewAnswerPrompt,
                interviewResumeFileName = excluded.interviewResumeFileName,
                interviewResumeContent = excluded.interviewResumeContent
            "#,
        )
        .bind(system_prompt)
        .bind(use_summary_model)
        .bind(provider)
        .bind(model)
        .bind(vision_use_interview_model)
        .bind(vision_provider)
        .bind(vision_model)
        .bind(extraction_use_interview_model)
        .bind(extraction_provider)
        .bind(extraction_model)
        .bind(clipboard_watch_enabled)
        .bind(extraction_prompt)
        .bind(answer_prompt)
        .bind(resume_file_name)
        .bind(resume_content)
        .execute(pool)
        .await?;

        Ok(())
    }
}
```

- [ ] **Step 5: Verify it compiles**

This step only compiles the repository in isolation — `api.rs` still calls the old 14-arg signature until Task 2, so a whole-workspace `cargo check` will fail until Task 2 is done too. Run a syntax-only check instead:

```bash
cd frontend/src-tauri && cargo check -p komakdast --message-format=short 2>&1 | grep -A3 "setting.rs"
```

Expected: errors only about `save_interview_settings` call-site argument count in `api.rs` (expected — fixed in Task 2), no errors inside `setting.rs` itself (no syntax/type errors in the struct, `Default` impl, or `get_interview_settings`).

- [ ] **Step 6: Commit**

```bash
git add frontend/src-tauri/migrations/20260810000000_add_interview_resume.sql frontend/src-tauri/src/database/repositories/setting.rs
git commit -m "Add resume columns to interview settings"
```

---

## Task 2: Tauri commands — save resume settings & file-read command

**Files:**
- Modify: `frontend/src-tauri/src/api/api.rs:590-633`
- Modify: `frontend/src-tauri/src/lib.rs:667-668`

**Interfaces:**
- Consumes: `SettingsRepository::save_interview_settings(pool, ..., resume_file_name: Option<&str>, resume_content: Option<&str>)` from Task 1.
- Produces: `api_save_interview_settings` accepts two new trailing params `resume_file_name: Option<String>, resume_content: Option<String>`. New command `select_and_read_resume_file() -> Result<Option<ResumeFileInfo>, String>` where `ResumeFileInfo { file_name: String, content: String }`.

- [ ] **Step 1: Extend `api_save_interview_settings`**

In `frontend/src-tauri/src/api/api.rs`, find:

```rust
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn api_save_interview_settings<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    system_prompt: Option<String>,
    use_summary_model: bool,
    provider: Option<String>,
    model: Option<String>,
    vision_use_interview_model: bool,
    vision_provider: Option<String>,
    vision_model: Option<String>,
    extraction_use_interview_model: bool,
    extraction_provider: Option<String>,
    extraction_model: Option<String>,
    clipboard_watch_enabled: bool,
    extraction_prompt: Option<String>,
    answer_prompt: Option<String>,
) -> Result<serde_json::Value, String> {
    crate::summary::interview_commands::validate_prompt_template(extraction_prompt.as_deref())?;
    crate::summary::interview_commands::validate_prompt_template(answer_prompt.as_deref())?;

    SettingsRepository::save_interview_settings(
        state.db_manager.pool(),
        system_prompt.as_deref(),
        use_summary_model,
        provider.as_deref(),
        model.as_deref(),
        vision_use_interview_model,
        vision_provider.as_deref(),
        vision_model.as_deref(),
        extraction_use_interview_model,
        extraction_provider.as_deref(),
        extraction_model.as_deref(),
        clipboard_watch_enabled,
        extraction_prompt.as_deref(),
        answer_prompt.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())?;

    Ok(serde_json::json!({ "status": "success" }))
}
```

Replace with:

```rust
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn api_save_interview_settings<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    system_prompt: Option<String>,
    use_summary_model: bool,
    provider: Option<String>,
    model: Option<String>,
    vision_use_interview_model: bool,
    vision_provider: Option<String>,
    vision_model: Option<String>,
    extraction_use_interview_model: bool,
    extraction_provider: Option<String>,
    extraction_model: Option<String>,
    clipboard_watch_enabled: bool,
    extraction_prompt: Option<String>,
    answer_prompt: Option<String>,
    resume_file_name: Option<String>,
    resume_content: Option<String>,
) -> Result<serde_json::Value, String> {
    crate::summary::interview_commands::validate_prompt_template(extraction_prompt.as_deref())?;
    crate::summary::interview_commands::validate_prompt_template(answer_prompt.as_deref())?;

    SettingsRepository::save_interview_settings(
        state.db_manager.pool(),
        system_prompt.as_deref(),
        use_summary_model,
        provider.as_deref(),
        model.as_deref(),
        vision_use_interview_model,
        vision_provider.as_deref(),
        vision_model.as_deref(),
        extraction_use_interview_model,
        extraction_provider.as_deref(),
        extraction_model.as_deref(),
        clipboard_watch_enabled,
        extraction_prompt.as_deref(),
        answer_prompt.as_deref(),
        resume_file_name.as_deref(),
        resume_content.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())?;

    Ok(serde_json::json!({ "status": "success" }))
}
```

- [ ] **Step 2: Add the file-read command**

Directly below the `api_save_interview_settings` function (still in `frontend/src-tauri/src/api/api.rs`), add:

```rust
/// Resume file read by `select_and_read_resume_file`, returned to the frontend without
/// being persisted - the Settings UI decides whether to save it.
#[derive(Debug, Clone, Serialize)]
pub struct ResumeFileInfo {
    pub file_name: String,
    pub content: String,
}

const MAX_RESUME_FILE_BYTES: u64 = 200 * 1024;

/// Opens a native file dialog filtered to Markdown files and reads the selection as plain
/// UTF-8 text. Mirrors `select_and_validate_audio_command` in `audio/import.rs`. Returns
/// `Ok(None)` if the user cancels the dialog.
#[tauri::command]
pub async fn select_and_read_resume_file<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<ResumeFileInfo>, String> {
    use tauri_plugin_dialog::DialogExt;

    let app_clone = app.clone();
    let file_path = tokio::task::spawn_blocking(move || {
        app_clone
            .dialog()
            .file()
            .add_filter("Markdown Files", &["md"])
            .blocking_pick_file()
    })
    .await
    .map_err(|e| format!("File dialog task failed: {}", e))?;

    let Some(path) = file_path else {
        return Ok(None);
    };

    let path_str = path.to_string();
    let path = std::path::Path::new(&path_str);

    let metadata = std::fs::metadata(path).map_err(|e| format!("Failed to read file: {}", e))?;
    if metadata.len() > MAX_RESUME_FILE_BYTES {
        return Err(format!(
            "Resume file is too large ({} KB). Maximum size is {} KB.",
            metadata.len() / 1024,
            MAX_RESUME_FILE_BYTES / 1024
        ));
    }

    let content = std::fs::read_to_string(path).map_err(|_| {
        "Couldn't read file as text. Please select a plain-text Markdown (.md) file.".to_string()
    })?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("resume.md")
        .to_string();

    Ok(Some(ResumeFileInfo { file_name, content }))
}
```

- [ ] **Step 3: Register the new command in `lib.rs`**

In `frontend/src-tauri/src/lib.rs`, find:

```rust
            api::api_get_interview_settings,
            api::api_save_interview_settings,
```

Replace with:

```rust
            api::api_get_interview_settings,
            api::api_save_interview_settings,
            api::select_and_read_resume_file,
```

- [ ] **Step 4: Verify it compiles**

```bash
cd frontend/src-tauri && cargo check -p komakdast
```

Expected: no errors (Task 1's `setting.rs` call-site mismatch is now resolved).

- [ ] **Step 5: Commit**

```bash
git add frontend/src-tauri/src/api/api.rs frontend/src-tauri/src/lib.rs
git commit -m "Add resume file-read command and extend interview settings save"
```

---

## Task 3: Prompt injection — `{{resume_context}}` placeholder, truncation, threading

**Files:**
- Modify: `frontend/src-tauri/src/summary/interview_commands.rs`

**Interfaces:**
- Consumes: nothing new from other tasks (this task only touches `interview_commands.rs`).
- Produces: `fn truncate_resume_context(resume: &str) -> String`. `PromptTemplateValues` gains `resume_context: Option<&'a str>`. `answer_specific_question(..., resume_context: Option<&str>)`, `answer_specific_question_internal(..., resume_context: Option<&str>, on_delta: ...)` (resume_context inserted before `on_delta`). `answer_detected_question(..., resume_context: Option<String>)` and `stream_answer_detected_question(..., resume_context: Option<String>)` (both trailing tauri-command params, after `session_context`).

- [ ] **Step 1: Write the failing tests**

In `frontend/src-tauri/src/summary/interview_commands.rs`, find the end of the existing test module:

```rust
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
}
```

Replace with (adds three new tests, and adds `resume_context: None,` to the existing `renders_supported_prompt_placeholders` test so it keeps compiling once the struct gains the field in Step 3):

```rust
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
}
```

Also find, in the same test module, the existing test's struct literal:

```rust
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
```

Replace with:

```rust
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
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd frontend/src-tauri && cargo test -p komakdast resume_context 2>&1 | tail -30
```

Expected: FAIL to compile — `PromptTemplateValues` has no field `resume_context` yet, and `truncate_resume_context`/`MAX_RESUME_CONTEXT_CHARS` don't exist yet.

- [ ] **Step 3: Add the truncation constant and helper**

In `frontend/src-tauri/src/summary/interview_commands.rs`, find:

```rust
const MAX_TRANSCRIPT_CHARS: usize = 12_000;
```

Replace with:

```rust
const MAX_TRANSCRIPT_CHARS: usize = 12_000;

/// Resume text longer than this is truncated (keeping the head, where name/summary/most
/// recent experience conventionally sit) before being spliced into a prompt, so a single
/// "Answer with Resume" call's token budget stays bounded regardless of source file size.
const MAX_RESUME_CONTEXT_CHARS: usize = 8_000;
```

Then find:

```rust
/// Splices the session's optional extra context (e.g. company/job description from the
/// New Interview setup flow) in as a labeled paragraph ahead of the rest of the prompt.
fn with_session_context(user_prompt: String, session_context: Option<&str>) -> String {
    match session_context.map(str::trim).filter(|s| !s.is_empty()) {
        Some(ctx) => format!("Session context: {ctx}\n\n{user_prompt}"),
        None => user_prompt,
    }
}
```

Replace with:

```rust
/// Splices the session's optional extra context (e.g. company/job description from the
/// New Interview setup flow) in as a labeled paragraph ahead of the rest of the prompt.
fn with_session_context(user_prompt: String, session_context: Option<&str>) -> String {
    match session_context.map(str::trim).filter(|s| !s.is_empty()) {
        Some(ctx) => format!("Session context: {ctx}\n\n{user_prompt}"),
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
```

- [ ] **Step 4: Add the placeholder to `PROMPT_PLACEHOLDERS`, `PromptTemplateValues`, and `render_prompt_template`**

Find:

```rust
pub const PROMPT_PLACEHOLDERS: &[&str] = &[
    "{{role}}",
    "{{interview_context}}",
    "{{transcript}}",
    "{{pending_questions}}",
    "{{question}}",
    "{{repository_context}}",
];
```

Replace with:

```rust
pub const PROMPT_PLACEHOLDERS: &[&str] = &[
    "{{role}}",
    "{{interview_context}}",
    "{{transcript}}",
    "{{pending_questions}}",
    "{{question}}",
    "{{repository_context}}",
    "{{resume_context}}",
];
```

Find:

```rust
struct PromptTemplateValues<'a> {
    role: Option<&'a str>,
    interview_context: Option<&'a str>,
    transcript: Option<&'a str>,
    pending_questions: Option<&'a str>,
    question: Option<&'a str>,
    repository_context: Option<&'a str>,
}
```

Replace with:

```rust
struct PromptTemplateValues<'a> {
    role: Option<&'a str>,
    interview_context: Option<&'a str>,
    transcript: Option<&'a str>,
    pending_questions: Option<&'a str>,
    question: Option<&'a str>,
    repository_context: Option<&'a str>,
    resume_context: Option<&'a str>,
}
```

Find:

```rust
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
```

Replace with:

```rust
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
```

- [ ] **Step 5: Run tests to verify the new ones pass**

```bash
cd frontend/src-tauri && cargo test -p komakdast resume_context 2>&1 | tail -30
```

Expected: still FAIL to compile — the four other `PromptTemplateValues` struct literals in this file (in `ask_interview_question`, `answer_specific_question_internal`, `extract_interview_questions`, `extract_and_answer_interview_question`) are now missing the mandatory `resume_context` field. This is expected; fixed in the next step.

- [ ] **Step 6: Fix the remaining `PromptTemplateValues` struct literals**

In `ask_interview_question`, find:

```rust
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
```

Replace with:

```rust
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
```

In `extract_interview_questions`, find:

```rust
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
```

Replace with:

```rust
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
```

In `extract_and_answer_interview_question`, find:

```rust
    let template_values = PromptTemplateValues {
        role: Some(persona),
        interview_context: session_context.as_deref(),
        transcript: Some(truncated),
        pending_questions: Some(&pending_list),
        question: Some("the newest complete question extracted from the transcript"),
        repository_context: repo_context.as_deref(),
    };
```

Replace with:

```rust
    let template_values = PromptTemplateValues {
        role: Some(persona),
        interview_context: session_context.as_deref(),
        transcript: Some(truncated),
        pending_questions: Some(&pending_list),
        question: Some("the newest complete question extracted from the transcript"),
        repository_context: repo_context.as_deref(),
        resume_context: None,
    };
```

`answer_specific_question_internal`'s struct literal is handled in Step 7 below (it needs the real value, not `None`).

- [ ] **Step 7: Thread `resume_context` through `answer_specific_question` / `answer_specific_question_internal`**

Find:

```rust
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
```

Replace with:

```rust
async fn answer_specific_question(
    pool: &SqlitePool,
    app_data_dir: Option<&PathBuf>,
    question: &str,
    transcript_context: &str,
    role_prompt: Option<&str>,
    session_context: Option<&str>,
    resume_context: Option<&str>,
) -> Result<InterviewAnswer, String> {
    answer_specific_question_internal(
        pool,
        app_data_dir,
        question,
        transcript_context,
        role_prompt,
        session_context,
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
    resume_context: Option<&str>,
    mut on_delta: Option<&mut (dyn FnMut(&str) + Send)>,
) -> Result<InterviewAnswer, String> {
```

Then, within `answer_specific_question_internal`, find:

```rust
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
```

Replace with:

```rust
    let truncated_resume = resume_context.map(truncate_resume_context);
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
            resume_context: truncated_resume.as_deref(),
        },
    );
```

- [ ] **Step 8: Update the `answer_specific_question` call site in `extract_and_answer_screenshot_question`**

Find:

```rust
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
```

Replace with:

```rust
    let app_data_dir = app.path().app_data_dir().ok();
    answer_specific_question(
        pool,
        app_data_dir.as_ref(),
        trimmed_question,
        &transcript_context,
        role_prompt.as_deref(),
        session_context.as_deref(),
        None,
    )
    .await
}
```

(Screenshot Q&A never receives a resume — passing `None` explicitly keeps it out of scope for this feature, per the spec.)

- [ ] **Step 9: Add `resume_context` to `answer_detected_question` and `stream_answer_detected_question`**

Find:

```rust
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
```

Replace with:

```rust
#[tauri::command]
pub async fn answer_detected_question<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    question: String,
    transcript_context: String,
    role_prompt: Option<String>,
    session_context: Option<String>,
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
        resume_context.as_deref(),
    )
    .await
}
```

Find:

```rust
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
```

Replace with:

```rust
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
        resume_context.as_deref(),
        Some(&mut emit_delta),
    )
    .await
}
```

- [ ] **Step 10: Wire `{{resume_context}}` into the default answer prompt template**

Find, in `DEFAULT_ANSWER_PROMPT_TEMPLATE`:

```
Interview context:
{{interview_context}}

You are a live interview copilot sitting beside a candidate during a technical interview.
```

Replace with:

```
Interview context:
{{interview_context}}

Candidate's resume (only included when the user explicitly attached it to this question — if this section is "(not provided)", answer without assuming any specific background):
{{resume_context}}

You are a live interview copilot sitting beside a candidate during a technical interview.
```

- [ ] **Step 11: Run the full test suite for this file**

```bash
cd frontend/src-tauri && cargo test -p komakdast interview_commands
```

Expected: PASS, including the three new tests from Step 1.

- [ ] **Step 12: Verify the whole crate compiles**

```bash
cd frontend/src-tauri && cargo check -p komakdast
```

Expected: no errors.

- [ ] **Step 13: Commit**

```bash
git add frontend/src-tauri/src/summary/interview_commands.rs
git commit -m "Thread optional resume context into detected-question answers"
```

---

## Task 4: Settings UI — Resume management

**Files:**
- Modify: `frontend/src/components/InterviewSettings.tsx`

**Interfaces:**
- Consumes: `select_and_read_resume_file() -> { file_name: string; content: string } | null` and extended `api_get_interview_settings`/`api_save_interview_settings` (both accepting/returning `resume_file_name`/`resume_content`) from Task 2.
- Produces: nothing consumed by later tasks (Task 5 fetches resume state itself, independently, per the spec's per-component-fetch approach already used elsewhere in this codebase).

- [ ] **Step 1: Extend the settings DTO**

Find:

```tsx
interface InterviewSettingsDto {
  system_prompt: string | null;
  use_summary_model: boolean;
  provider: string | null;
  model: string | null;
  vision_use_interview_model: boolean;
  vision_provider: string | null;
  vision_model: string | null;
  extraction_use_interview_model: boolean;
  extraction_provider: string | null;
  extraction_model: string | null;
  clipboard_watch_enabled: boolean;
  extraction_prompt: string | null;
  answer_prompt: string | null;
}
```

Replace with:

```tsx
interface InterviewSettingsDto {
  system_prompt: string | null;
  use_summary_model: boolean;
  provider: string | null;
  model: string | null;
  vision_use_interview_model: boolean;
  vision_provider: string | null;
  vision_model: string | null;
  extraction_use_interview_model: boolean;
  extraction_provider: string | null;
  extraction_model: string | null;
  clipboard_watch_enabled: boolean;
  extraction_prompt: string | null;
  answer_prompt: string | null;
  resume_file_name: string | null;
  resume_content: string | null;
}
```

- [ ] **Step 2: Add local state**

Find:

```tsx
  const [fetchedSummaryModelConfig, setFetchedSummaryModelConfig] = useState<ModelConfig | null>(null);
```

Replace with:

```tsx
  const [fetchedSummaryModelConfig, setFetchedSummaryModelConfig] = useState<ModelConfig | null>(null);
  const [resumeFileName, setResumeFileName] = useState<string | null>(null);
  const [resumeContent, setResumeContent] = useState<string | null>(null);
  const [resumeUploading, setResumeUploading] = useState(false);
```

- [ ] **Step 3: Load the saved resume**

Find:

```tsx
        setPromptDefaults(defaults);
        setClipboardWatchEnabled(settings.clipboard_watch_enabled);
      } catch (error) {
        console.error('Failed to load interview settings:', error);
```

Replace with:

```tsx
        setPromptDefaults(defaults);
        setClipboardWatchEnabled(settings.clipboard_watch_enabled);
        setResumeFileName(settings.resume_file_name ?? null);
        setResumeContent(settings.resume_content ?? null);
      } catch (error) {
        console.error('Failed to load interview settings:', error);
```

- [ ] **Step 4: Extract a shared payload builder and use it in `handleSave`**

Find:

```tsx
  const handleSave = async () => {
```

Insert immediately before it:

```tsx
  const buildInterviewSettingsArgs = (overrides: { resumeFileName?: string | null; resumeContent?: string | null } = {}) => ({
    systemPrompt: systemPrompt.trim() || null,
    useSummaryModel,
    provider: useSummaryModel ? null : provider,
    model: useSummaryModel ? null : (model.trim() || null),
    visionUseInterviewModel,
    visionProvider: visionUseInterviewModel ? null : visionProvider,
    visionModel: visionUseInterviewModel ? null : (visionModel.trim() || null),
    extractionUseInterviewModel,
    extractionProvider: extractionUseInterviewModel ? null : extractionProvider,
    extractionModel: extractionUseInterviewModel ? null : (extractionModel.trim() || null),
    clipboardWatchEnabled: clipboardWatchEnabled && cbmInstalled === true,
    extractionPrompt: extractionPrompt?.trim() || null,
    answerPrompt: answerPrompt?.trim() || null,
    resumeFileName: overrides.resumeFileName !== undefined ? overrides.resumeFileName : resumeFileName,
    resumeContent: overrides.resumeContent !== undefined ? overrides.resumeContent : resumeContent,
  });

  const handleResumeUpload = async () => {
    setResumeUploading(true);
    try {
      const result = await invoke<{ file_name: string; content: string } | null>('select_and_read_resume_file');
      if (!result) return;
      await invoke('api_save_interview_settings', buildInterviewSettingsArgs({
        resumeFileName: result.file_name,
        resumeContent: result.content,
      }));
      setResumeFileName(result.file_name);
      setResumeContent(result.content);
      toast.success(`Resume "${result.file_name}" saved`);
    } catch (error) {
      console.error('Failed to upload resume:', error);
      toast.error('Failed to upload resume', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setResumeUploading(false);
    }
  };

  const handleResumeRemove = async () => {
    setResumeUploading(true);
    try {
      await invoke('api_save_interview_settings', buildInterviewSettingsArgs({
        resumeFileName: null,
        resumeContent: null,
      }));
      setResumeFileName(null);
      setResumeContent(null);
      toast.success('Resume removed');
    } catch (error) {
      console.error('Failed to remove resume:', error);
      toast.error('Failed to remove resume', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setResumeUploading(false);
    }
  };

```

Then, still inside `handleSave`, find:

```tsx
      await invoke('api_save_interview_settings', {
        systemPrompt: systemPrompt.trim() || null,
        useSummaryModel,
        provider: useSummaryModel ? null : provider,
        model: useSummaryModel ? null : (model.trim() || null),
        visionUseInterviewModel,
        visionProvider: visionUseInterviewModel ? null : visionProvider,
        visionModel: visionUseInterviewModel ? null : (visionModel.trim() || null),
        extractionUseInterviewModel,
        extractionProvider: extractionUseInterviewModel ? null : extractionProvider,
        extractionModel: extractionUseInterviewModel ? null : (extractionModel.trim() || null),
        clipboardWatchEnabled: effectiveClipboardWatchEnabled,
        extractionPrompt: extractionPrompt?.trim() || null,
        answerPrompt: answerPrompt?.trim() || null,
      });
```

Replace with:

```tsx
      await invoke('api_save_interview_settings', buildInterviewSettingsArgs());
```

- [ ] **Step 5: Add the Resume subsection to the JSX**

Find:

```tsx
      )}
      </div>}

      {showAiSettings ? (
```

Replace with:

```tsx
      )}
      </div>}

      {showCopilotSettings && <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex-1">
        <div className="font-medium">Resume / CV</div>
        <div className="text-sm text-gray-600">
          Attach a plain-text Markdown (.md) resume. It&apos;s never sent automatically — attach it to
          a specific detected question with &quot;Answer with Resume&quot; during a live session.
        </div>
      </div>
      {resumeFileName ? (
        <div className="flex items-center justify-between rounded-lg border bg-slate-50 p-4">
          <div className="flex-1 min-w-0">
            <div className="font-medium truncate">{resumeFileName}</div>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" onClick={handleResumeUpload} disabled={resumeUploading}>
              {resumeUploading ? 'Uploading...' : 'Replace'}
            </Button>
            <Button variant="outline" onClick={handleResumeRemove} disabled={resumeUploading}>
              Remove
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="outline" onClick={handleResumeUpload} disabled={resumeUploading}>
          {resumeUploading ? 'Uploading...' : 'Upload Resume (.md)'}
        </Button>
      )}
      </div>}

      {showAiSettings ? (
```

Note: this new block is guarded by `showCopilotSettings` (same gate as the clipboard-watch card immediately above it), so it renders wherever that card does.

- [ ] **Step 6: Typecheck**

```bash
cd frontend && pnpm run lint
```

Expected: no new errors in `InterviewSettings.tsx`.

- [ ] **Step 7: Commit**

```bash
git add frontend/src/components/InterviewSettings.tsx
git commit -m "Add Resume management to Interview settings"
```

---

## Task 5: Live Question Detection — "Answer with Resume"

**Files:**
- Modify: `frontend/src/contexts/TranscriptContext.tsx`
- Modify: `frontend/src/components/DetectedQuestionsList.tsx`

**Interfaces:**
- Consumes: `stream_answer_detected_question(..., resumeContext?: string | null)` (Task 3, camelCase auto-mapped by Tauri), `api_get_interview_settings` returning `resume_content: string | null` (Task 1/2).
- Produces: `answerDetectedQuestion: (id: string, resumeContext?: string) => Promise<void>` on the `TranscriptContext` value (extends the existing single-arg signature backward-compatibly).

- [ ] **Step 1: Extend the context type and function signature**

In `frontend/src/contexts/TranscriptContext.tsx`, find:

```tsx
  answerDetectedQuestion: (id: string) => Promise<void>;
```

Replace with:

```tsx
  answerDetectedQuestion: (id: string, resumeContext?: string) => Promise<void>;
```

Find:

```tsx
  const answerDetectedQuestion = useCallback(async (id: string) => {
    const target = detectedQuestionsRef.current.find(q => q.id === id);
    if (!target) return;

    const requestId = `answer-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    answerStreamTargetsRef.current.set(requestId, id);
    setDetectedQuestions(prev => prev.map(q => (
      q.id === id ? { ...q, status: 'answering', answer: '' } : q
    )));

    try {
      const result = await invoke<InterviewAnswerResult>('stream_answer_detected_question', {
        requestId,
        question: target.text,
        transcriptContext: buildEffectiveTranscriptText(),
        rolePrompt,
        sessionContext,
      });
```

Replace with:

```tsx
  const answerDetectedQuestion = useCallback(async (id: string, resumeContext?: string) => {
    const target = detectedQuestionsRef.current.find(q => q.id === id);
    if (!target) return;

    const requestId = `answer-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    answerStreamTargetsRef.current.set(requestId, id);
    setDetectedQuestions(prev => prev.map(q => (
      q.id === id ? { ...q, status: 'answering', answer: '' } : q
    )));

    try {
      const result = await invoke<InterviewAnswerResult>('stream_answer_detected_question', {
        requestId,
        question: target.text,
        transcriptContext: buildEffectiveTranscriptText(),
        rolePrompt,
        sessionContext,
        resumeContext: resumeContext ?? null,
      });
```

The `useCallback` dependency array (`[appendAiAnswerEntry, buildEffectiveTranscriptText, rolePrompt, sessionContext]`) is unchanged — `resumeContext` is a per-call argument, not a captured value.

- [ ] **Step 2: Add imports to `DetectedQuestionsList.tsx`**

Find:

```tsx
import { ChevronDown, ChevronUp, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { AiAnswerCard, AiAnswerOverlayButton } from '@/components/AiAnswerCard';
import type { DetectedQuestion } from '@/types';
```

Replace with:

```tsx
import { ChevronDown, ChevronUp, Loader2, Paperclip, RefreshCw, Sparkles, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { AiAnswerCard, AiAnswerOverlayButton } from '@/components/AiAnswerCard';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { DetectedQuestion } from '@/types';
```

- [ ] **Step 3: Load the saved resume**

Find:

```tsx
  const { detectedQuestions, answerDetectedQuestion, dismissDetectedQuestion } = useTranscripts();
  const visibleQuestions = questions ?? detectedQuestions;
```

Replace with:

```tsx
  const { detectedQuestions, answerDetectedQuestion, dismissDetectedQuestion } = useTranscripts();
  const [resumeContent, setResumeContent] = useState<string | null>(null);

  useEffect(() => {
    invoke<{ resume_content: string | null }>('api_get_interview_settings')
      .then((settings) => setResumeContent(settings.resume_content ?? null))
      .catch((error) => console.error('Failed to load resume setting:', error));
  }, []);

  const visibleQuestions = questions ?? detectedQuestions;
```

- [ ] **Step 4: Replace the "Answer" button with a split button**

Find:

```tsx
                    <button
                      type="button"
                      onClick={() => void answerDetectedQuestion(question.id)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                      aria-label={`Ask AI to answer: ${question.text}`}
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      Answer
                    </button>
                    <button
                      type="button"
                      onClick={() => dismissDetectedQuestion(question.id)}
```

Replace with:

```tsx
                    <div className="inline-flex h-9 overflow-hidden rounded-md">
                      <button
                        type="button"
                        onClick={() => void answerDetectedQuestion(question.id)}
                        className="inline-flex h-9 items-center gap-1.5 bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                        aria-label={`Ask AI to answer: ${question.text}`}
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        Answer
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            className="inline-flex h-9 items-center border-l border-blue-500 bg-blue-600 px-1.5 text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                            aria-label="More answer options"
                          >
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            disabled={!resumeContent}
                            onClick={() => void answerDetectedQuestion(question.id, resumeContent ?? undefined)}
                          >
                            <Paperclip className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                            Answer with Resume
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <button
                      type="button"
                      onClick={() => dismissDetectedQuestion(question.id)}
```

- [ ] **Step 5: Typecheck**

```bash
cd frontend && pnpm run lint
```

Expected: no new errors in `TranscriptContext.tsx` or `DetectedQuestionsList.tsx`.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/contexts/TranscriptContext.tsx frontend/src/components/DetectedQuestionsList.tsx
git commit -m "Add per-question \"Answer with Resume\" action to Live Question Detection"
```

---

## Task 6: Manual end-to-end verification

**Files:** none (verification only).

**Interfaces:** none.

- [ ] **Step 1: Build and launch the app**

```bash
cd frontend && ./clean_run.sh
```

- [ ] **Step 2: Verify Settings upload/replace/remove**

In Settings > Interview, confirm a "Resume / CV" card appears with an "Upload Resume (.md)" button. Create a small test file at `/tmp/test_resume.md` containing a distinctive, made-up fact (e.g. "I led the migration of our payment service to a custom Rust-based event bus called Zephyr."). Click Upload, select that file, and confirm: a success toast appears, the card now shows the filename, and "Replace"/"Remove" buttons appear. Reopen Settings (e.g. switch tabs and back) and confirm the filename persists (proves the DB write worked). Click Remove and confirm the card reverts to the "Upload Resume (.md)" empty state.

- [ ] **Step 3: Verify per-question resume works and plain Answer doesn't**

Re-upload the same test resume. Start an interview session with Live Question Detection enabled, and get a question detected (use `mock_interview.py` per the repo's existing manual-testing convention if live audio isn't convenient). On the detected question card, click the chevron next to "Answer" and confirm a dropdown appears with one enabled item, "Answer with Resume". Click it, and confirm the resulting answer references the distinctive fact from the test resume (e.g. mentions "Zephyr"). Then click "Ask again" (the plain "Answer"/"Ask again" button, not the dropdown item) on a different detected question and confirm that answer does **not** reference the resume fact.

- [ ] **Step 4: Verify the disabled state**

With no resume saved (after Remove from Step 2, or on a fresh profile), confirm the "Answer with Resume" dropdown item is disabled (not clickable) on a detected question card.

- [ ] **Step 5: Verify Ask and Screenshot Q&A are unaffected**

With a resume saved, use the regular "Ask" action (not Live Question Detection) and confirm the answer does not reference the resume fact (Ask never receives `resume_context`, per scope).

- [ ] **Step 6: Clean up**

```bash
rm -f /tmp/test_resume.md
```

No commit for this task — it's verification only. If any step fails, return to the relevant task, fix, and re-run this task's steps from the top.
