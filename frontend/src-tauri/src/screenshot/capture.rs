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

use super::permissions::rewrite_capture_error;

const MAX_DIMENSION: u32 = 1568;
const JPEG_QUALITY: u8 = 85;

#[derive(Debug, Clone, Serialize)]
pub struct CaptureTarget {
    pub id: String,
    pub title: String,
    pub kind: String, // "window" | "monitor"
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

fn capture_target_base64(target_id: &str) -> Result<String, String> {
    let image = capture_target_image(target_id)?;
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
