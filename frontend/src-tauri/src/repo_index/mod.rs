//! Clipboard-detected GitHub repo cloning + indexing for interview mode, backed by the
//! external `codebase-memory-mcp` CLI tool (https://github.com/DeusData/codebase-memory-mcp).
//!
//! Komakdast does not download, bundle, or manage this binary in any way — it only detects
//! whether it's already on the user's PATH and gates the whole feature on that.

pub mod commands;
pub mod query;

use tokio::process::Command;

/// The fixed CBM project name Komakdast always indexes under, so a new clone naturally
/// replaces the previous one's graph entry instead of needing a separate "list projects"
/// lookup (matches the "one active repo at a time" design).
pub(crate) const CBM_PROJECT_NAME: &str = "komakdast-active-repo";

#[tauri::command]
pub async fn check_cbm_installed() -> bool {
    Command::new("codebase-memory-mcp")
        .arg("--version")
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false)
}
