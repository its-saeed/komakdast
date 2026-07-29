//! Best-effort retrieval of relevant code snippets from whichever repo is currently
//! indexed, for the interview Ask flow to use as extra context.

use serde_json::Value;
use tokio::process::Command;

use crate::database::repositories::repo_index::RepoIndexRepository;

const MAX_SNIPPETS: usize = 3;

/// Returns a labeled block of relevant code snippets for `query_text`, or `None` if no
/// repo is currently indexed, `codebase-memory-mcp` isn't available, or nothing useful was
/// found. Always fails open - callers should proceed without repo context on `None`,
/// never treat it as an error.
pub async fn fetch_repo_context(pool: &sqlx::SqlitePool, query_text: &str) -> Option<String> {
    let query_text = query_text.trim();
    if query_text.is_empty() {
        return None;
    }

    let active = RepoIndexRepository::get_active_repo(pool).await.ok().flatten()?;

    let search_output = Command::new("codebase-memory-mcp")
        .args([
            "cli",
            "search_graph",
            "--project",
            &active.project_name,
            "--query",
            query_text,
            "--limit",
            "3",
        ])
        .output()
        .await
        .ok()?;

    if !search_output.status.success() {
        return None;
    }

    let search_json: Value = serde_json::from_slice(&search_output.stdout).ok()?;
    let results = search_json.get("results")?.as_array()?;

    let mut blocks = Vec::new();
    for result in results.iter().take(MAX_SNIPPETS) {
        let Some(qualified_name) = result.get("qualified_name").and_then(|v| v.as_str()) else {
            continue;
        };

        let snippet_output = Command::new("codebase-memory-mcp")
            .args([
                "cli",
                "get_code_snippet",
                "--project",
                &active.project_name,
                "--qualified-name",
                qualified_name,
            ])
            .output()
            .await;
        let Ok(snippet_output) = snippet_output else {
            continue;
        };
        if !snippet_output.status.success() {
            continue;
        }

        let Ok(snippet_json) = serde_json::from_slice::<Value>(&snippet_output.stdout) else {
            continue;
        };
        let file_path = snippet_json
            .get("file_path")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        let source = snippet_json
            .get("source")
            .and_then(|v| v.as_str())
            .unwrap_or_default();
        if source.trim().is_empty() {
            continue;
        }

        blocks.push(format!("{file_path}:\n```\n{source}\n```"));
    }

    if blocks.is_empty() {
        return None;
    }

    Some(format!(
        "Relevant code from the indexed repository ({}):\n\n{}",
        active.repo_url,
        blocks.join("\n\n")
    ))
}
