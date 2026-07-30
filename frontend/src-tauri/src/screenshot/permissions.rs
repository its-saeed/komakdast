//! Screen Recording (TCC) permission handling for screenshot capture.
//!
//! Distinct from `audio::permissions`, which is actually about the macOS Core Audio
//! Process Tap permission despite its historical naming — do not confuse the two.
//!
//! IMPORTANT macOS quirk: without Screen Recording permission, `CGWindowListCopyWindowInfo`
//! (which `xcap`'s window enumeration is built on) does NOT return an error and does NOT
//! just return empty/placeholder titles - it omits the `kCGWindowName` key entirely for any
//! window the calling process doesn't own, and `xcap` silently drops those windows rather
//! than falling back to e.g. the owning app's name. The practical symptom is exactly what
//! this permission gap looks like: `list_capture_targets` "succeeds" but only returns a
//! handful of windows (typically just system UI chrome), with real app windows missing
//! with no error at all. This is why `check_screen_recording_permission` exists as a
//! separate proactive check, rather than relying only on `rewrite_capture_error` below,
//! which only helps for the rarer case where capture/enumeration outright errors.

#[cfg(target_os = "macos")]
use core_graphics::access::ScreenCaptureAccess;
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

/// Checks current Screen Recording (TCC) authorization without prompting. The frontend
/// uses this to proactively warn when the window picker is likely showing an incomplete
/// list, since (per the module docs above) missing windows produce no error to catch.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn check_screen_recording_permission() -> bool {
    ScreenCaptureAccess::default().preflight()
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn check_screen_recording_permission() -> bool {
    true
}

/// Requests Screen Recording permission: triggers the native macOS system prompt if the
/// user hasn't been asked yet (a no-op if already granted, or if previously denied - macOS
/// won't re-prompt after a denial), then also opens System Settings directly to the Screen
/// Recording pane as a fallback/manual path. Distinct from the generic Security pane
/// `audio::permissions` opens for its own, unrelated concern.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn request_screen_capture_permission() -> Result<(), String> {
    let _ = ScreenCaptureAccess::default().request();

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
