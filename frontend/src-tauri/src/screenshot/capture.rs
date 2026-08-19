//! Cross-platform window/monitor enumeration and capture, via `xcap`.
//!
//! Captured images are downscaled and JPEG-encoded before ever leaving this module, both
//! to keep the IPC preview payload small and because most vision APIs tile/limit around
//! similar sizes anyway.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::DynamicImage;
use serde::Serialize;
use std::io::Cursor;
use xcap::{Monitor, Window};

#[cfg(target_os = "macos")]
use core_graphics::{
    event::CGEvent,
    event_source::{CGEventSource, CGEventSourceStateID},
};

use super::permissions::rewrite_capture_error;

const MAX_DIMENSION: u32 = 1568;
const JPEG_QUALITY: u8 = 85;

#[cfg(target_os = "macos")]
const MACOS_SYSTEM_SURFACE_APPS: &[&str] = &[
    "Dock",
    "Window Server",
    "SystemUIServer",
    "Control Center",
    "Notification Center",
    "Wallpaper",
];

#[derive(Debug, Clone, Serialize)]
pub struct CaptureTarget {
    pub id: String,
    pub title: String,
    pub kind: String, // "window" | "monitor"
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedWindow {
    pub image_base64: String,
    pub title: String,
    pub app_name: String,
    pub target_id: String,
}

#[tauri::command]
pub async fn list_capture_targets() -> Result<Vec<CaptureTarget>, String> {
    tokio::task::spawn_blocking(list_capture_targets_blocking)
        .await
        .map_err(|e| e.to_string())?
        .map_err(rewrite_capture_error)
}

fn list_capture_targets_blocking() -> Result<Vec<CaptureTarget>, String> {
    let mut targets = Vec::new();

    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    for monitor in monitors {
        let id = monitor.id();
        let name = monitor.name().to_string();
        targets.push(CaptureTarget {
            id: format!("monitor:{id}"),
            title: name,
            kind: "monitor".to_string(),
        });
    }

    let windows = Window::all().map_err(|e| e.to_string())?;
    for window in windows {
        // Skip minimized/zero-size windows - nothing meaningful to capture
        if window.is_minimized() {
            continue;
        }
        let width = window.width();
        let height = window.height();
        if width == 0 || height == 0 {
            continue;
        }
        // Some windows legitimately have no OS-level title (common for utility/single-
        // window apps) - fall back to the owning app's name instead of dropping the
        // window outright, so it still shows up in the picker.
        let raw_title = window.title().to_string();
        let title = if raw_title.trim().is_empty() {
            window.app_name().to_string()
        } else {
            raw_title
        };
        if title.trim().is_empty() {
            continue;
        }
        let id = window.id();
        targets.push(CaptureTarget {
            id: format!("window:{id}"),
            title,
            kind: "window".to_string(),
        });
    }

    Ok(targets)
}

/// Captures the given target and returns a resized, JPEG-encoded, base64 image — exposed
/// to the frontend so it can be shown in a preview before anything is sent to an LLM.
#[tauri::command]
pub async fn capture_screenshot(target_id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || capture_target_base64(&target_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(rewrite_capture_error)
}

/// Captures the topmost ordinary application window beneath the current mouse pointer.
/// Komakdast-owned windows are skipped so invoking the shortcut over the answer overlay
/// still targets the application behind it.
#[tauri::command]
pub async fn capture_window_under_cursor() -> Result<CapturedWindow, String> {
    tokio::task::spawn_blocking(capture_window_under_cursor_blocking)
        .await
        .map_err(|e| e.to_string())?
        .map_err(rewrite_capture_error)
}

#[cfg(target_os = "macos")]
fn capture_window_under_cursor_blocking() -> Result<CapturedWindow, String> {
    let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|_| "Failed to access the current pointer position".to_string())?;
    let event = CGEvent::new(source)
        .map_err(|_| "Failed to read the current pointer position".to_string())?;
    let pointer = event.location();
    let current_pid = std::process::id();

    // xcap preserves the macOS CGWindow ordering: frontmost windows are first.
    let windows = Window::all().map_err(|e| e.to_string())?;
    for window in windows {
        if !is_content_window_candidate(
            current_pid,
            window.pid(),
            window.app_name(),
            window.title(),
            window.is_minimized(),
            window.width(),
            window.height(),
        ) || !point_is_inside_window(
            pointer.x,
            pointer.y,
            window.x(),
            window.y(),
            window.width(),
            window.height(),
        ) {
            continue;
        }

        let raw_title = window.title().trim();
        let app_name = window.app_name().trim().to_string();
        let title = if raw_title.is_empty() {
            app_name.clone()
        } else {
            raw_title.to_string()
        };
        log::info!(
            "Capturing window under cursor: app={:?}, title={:?}, id={}, bounds=({}, {}, {}x{})",
            app_name,
            title,
            window.id(),
            window.x(),
            window.y(),
            window.width(),
            window.height()
        );
        let image = window.capture_image().map_err(|e| e.to_string())?;
        return Ok(CapturedWindow {
            image_base64: encode_image_base64(DynamicImage::ImageRgba8(image))?,
            title,
            app_name,
            target_id: format!("window:{}", window.id()),
        });
    }

    Err("No capturable window found under the pointer".to_string())
}

#[cfg(target_os = "macos")]
fn is_content_window_candidate(
    current_pid: u32,
    window_pid: u32,
    app_name: &str,
    title: &str,
    is_minimized: bool,
    width: u32,
    height: u32,
) -> bool {
    let app_name = app_name.trim();
    let title = title.trim();

    window_pid != current_pid
        && !is_minimized
        && width > 0
        && height > 0
        && !title.is_empty()
        && !MACOS_SYSTEM_SURFACE_APPS
            .iter()
            .any(|system_app| app_name.eq_ignore_ascii_case(system_app))
}

#[cfg(not(target_os = "macos"))]
fn capture_window_under_cursor_blocking() -> Result<CapturedWindow, String> {
    Err("Capturing the window under the pointer is currently supported only on macOS".to_string())
}

fn point_is_inside_window(
    point_x: f64,
    point_y: f64,
    window_x: i32,
    window_y: i32,
    window_width: u32,
    window_height: u32,
) -> bool {
    point_x >= f64::from(window_x)
        && point_x < f64::from(window_x) + f64::from(window_width)
        && point_y >= f64::from(window_y)
        && point_y < f64::from(window_y) + f64::from(window_height)
}

fn capture_target_base64(target_id: &str) -> Result<String, String> {
    let image = capture_target_image(target_id)?;
    encode_image_base64(image)
}

fn encode_image_base64(image: DynamicImage) -> Result<String, String> {
    let resized = resize_for_transfer(image);

    let mut buf = Cursor::new(Vec::new());
    JpegEncoder::new_with_quality(&mut buf, JPEG_QUALITY)
        .encode_image(&resized)
        .map_err(|e| format!("Failed to encode screenshot: {e}"))?;

    Ok(STANDARD.encode(buf.into_inner()))
}

fn capture_target_image(target_id: &str) -> Result<DynamicImage, String> {
    if let Some(id_str) = target_id.strip_prefix("monitor:") {
        let id: u32 = id_str
            .parse()
            .map_err(|_| "Invalid monitor id".to_string())?;
        let monitor = Monitor::all()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|m| m.id() == id)
            .ok_or_else(|| "Monitor not found - it may have been disconnected".to_string())?;
        let image = monitor.capture_image().map_err(|e| e.to_string())?;
        Ok(DynamicImage::ImageRgba8(image))
    } else if let Some(id_str) = target_id.strip_prefix("window:") {
        let id: u32 = id_str
            .parse()
            .map_err(|_| "Invalid window id".to_string())?;
        let window = Window::all()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|w| w.id() == id)
            .ok_or_else(|| "Window not found - it may have been closed".to_string())?;
        let image = window.capture_image().map_err(|e| e.to_string())?;
        Ok(DynamicImage::ImageRgba8(image))
    } else {
        Err(format!("Unrecognized capture target: {target_id}"))
    }
}

fn resize_for_transfer(image: DynamicImage) -> DynamicImage {
    let (width, height) = (image.width(), image.height());
    let longest = width.max(height);
    if longest <= MAX_DIMENSION {
        return image;
    }
    let scale = MAX_DIMENSION as f32 / longest as f32;
    let new_width = ((width as f32 * scale).round().max(1.0)) as u32;
    let new_height = ((height as f32 * scale).round().max(1.0)) as u32;
    image.resize(new_width, new_height, image::imageops::FilterType::Lanczos3)
}

#[cfg(test)]
mod tests {
    use super::point_is_inside_window;

    #[cfg(target_os = "macos")]
    use super::is_content_window_candidate;

    #[test]
    fn point_hit_test_supports_negative_multi_monitor_coordinates() {
        assert!(point_is_inside_window(-1200.0, 100.0, -1440, 0, 1440, 900));
        assert!(!point_is_inside_window(10.0, 100.0, -1440, 0, 1440, 900));
    }

    #[test]
    fn point_hit_test_uses_exclusive_bottom_and_right_edges() {
        assert!(point_is_inside_window(100.0, 200.0, 100, 200, 800, 600));
        assert!(point_is_inside_window(899.9, 799.9, 100, 200, 800, 600));
        assert!(!point_is_inside_window(900.0, 400.0, 100, 200, 800, 600));
        assert!(!point_is_inside_window(400.0, 800.0, 100, 200, 800, 600));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn content_window_filter_rejects_macos_desktop_surfaces() {
        assert!(!is_content_window_candidate(
            10,
            20,
            "Dock",
            "Desktop Picture",
            false,
            1728,
            1117
        ));
        assert!(!is_content_window_candidate(
            10,
            20,
            "Wallpaper",
            "Wallpaper",
            false,
            1728,
            1117
        ));
        assert!(!is_content_window_candidate(
            10, 20, "Finder", "", false, 1728, 1117
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn content_window_filter_accepts_titled_application_windows() {
        assert!(is_content_window_candidate(
            10,
            20,
            "Google Chrome",
            "2. Add Two Numbers - LeetCode",
            false,
            1136,
            1248
        ));
    }
}
