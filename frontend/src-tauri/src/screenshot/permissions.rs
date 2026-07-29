//! Screen Recording (TCC) permission handling for screenshot capture.
//!
//! Distinct from `audio::permissions`, which is actually about the macOS Core Audio
//! Process Tap permission despite its historical naming — do not confuse the two.

#[cfg(target_os = "macos")]
use std::process::Command;

/// Rewrites capture/list errors that look permission-related into a clear, actionable
/// message. `xcap` has no documented explicit "is Screen Recording permission granted?"
/// check, so likely-permission failures are detected by matching on the error text instead.
pub(crate) fn rewrite_capture_error(err: String) -> String {
    let lower = err.to_lowercase();
    if lower.contains("permission") || lower.contains("denied") || lower.contains("not authorized")
    {
        "Screen Recording permission is required. Open System Settings > Privacy & Security > Screen Recording, enable it for this app, then restart.".to_string()
    } else {
        err
    }
}

/// Opens System Settings directly to the Screen Recording privacy pane (distinct from the
/// generic Security pane `audio::permissions` opens for its own, unrelated concern).
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn request_screen_capture_permission() -> Result<(), String> {
    Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to open System Settings: {e}"))
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn request_screen_capture_permission() -> Result<(), String> {
    Ok(())
}
