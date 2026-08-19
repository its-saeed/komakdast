//! Clone + index a clipboard-detected GitHub repo via `git` and the external
//! `codebase-memory-mcp` CLI. Komakdast stores no code or index data itself.

use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};
use tokio::process::Command;

use crate::database::repositories::repo_index::RepoIndexRepository;
use crate::repo_index::{check_cbm_installed, CBM_PROJECT_NAME};
use crate::state::AppState;

#[derive(Debug, Serialize)]
pub struct RepoIndexSummary {
    pub repo_url: String,
    pub nodes: i64,
    pub edges: i64,
}

fn repos_dir(app_data_dir: &std::path::Path) -> PathBuf {
    app_data_dir.join("interview_repos")
}

#[tauri::command]
pub async fn clone_and_index_repo<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    repo_url: String,
) -> Result<RepoIndexSummary, String> {
    if !check_cbm_installed().await {
        return Err(
            "codebase-memory-mcp is not installed. Install it from github.com/DeusData/codebase-memory-mcp and try again.".to_string(),
        );
    }

    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;
    let repos_dir = repos_dir(&app_data_dir);
    let active_dir = repos_dir.join("active");

    tokio::fs::create_dir_all(&repos_dir)
        .await
        .map_err(|e| format!("Failed to create repo directory: {e}"))?;

    // Discard any previous clone - only one active repo at a time.
    let _ = tokio::fs::remove_dir_all(&active_dir).await;

    let clone_output = Command::new("git")
        .args(["clone", "--depth", "1", &repo_url])
        .arg(&active_dir)
        .output()
        .await
        .map_err(|e| format!("Failed to run git (is it installed?): {e}"))?;

    if !clone_output.status.success() {
        let stderr = String::from_utf8_lossy(&clone_output.stderr);
        return Err(format!("git clone failed: {}", stderr.trim()));
    }

    // Best-effort: drop the previous graph entry before re-indexing under the same
    // fixed project name. Ignore errors - if there was no previous project, this just fails.
    let _ = Command::new("codebase-memory-mcp")
        .args(["cli", "delete_project", "--project", CBM_PROJECT_NAME])
        .output()
        .await;

    let index_output = Command::new("codebase-memory-mcp")
        .args([
            "cli",
            "index_repository",
            "--repo-path",
            active_dir.to_string_lossy().as_ref(),
            "--name",
            CBM_PROJECT_NAME,
            "--mode",
            "fast",
        ])
        .env("CBM_ALLOWED_ROOT", &repos_dir)
        .output()
        .await
        .map_err(|e| format!("Failed to run codebase-memory-mcp: {e}"))?;

    if !index_output.status.success() {
        let stderr = String::from_utf8_lossy(&index_output.stderr);
        return Err(format!("Indexing failed: {}", stderr.trim()));
    }

    let parsed: serde_json::Value = serde_json::from_slice(&index_output.stdout)
        .map_err(|e| format!("Failed to parse indexing output: {e}"))?;

    let nodes = parsed.get("nodes").and_then(|v| v.as_i64()).unwrap_or(0);
    let edges = parsed.get("edges").and_then(|v| v.as_i64()).unwrap_or(0);

    RepoIndexRepository::replace_active_repo(
        state.db_manager.pool(),
        &repo_url,
        CBM_PROJECT_NAME,
        &active_dir.to_string_lossy(),
        nodes,
        edges,
    )
    .await
    .map_err(|e| format!("Failed to save repo index status: {e}"))?;

    Ok(RepoIndexSummary {
        repo_url,
        nodes,
        edges,
    })
}
