//! Manual, on-demand screenshot capture for interview mode's screenshot question
//! extraction. The user always picks a specific window/display via `list_capture_targets`
//! and previews the result before anything is sent to an LLM — capture never runs
//! periodically or automatically.

pub mod capture;
pub mod permissions;
