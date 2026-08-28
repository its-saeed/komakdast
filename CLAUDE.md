# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Komakdast** is a privacy-first, local-first AI interview copilot. It's a Tauri desktop app that listens to a live interview (candidate side, via microphone + system audio), transcribes it in real time entirely on-device, and helps the interviewee respond: on-demand answers to the interviewer's last question, live detection of distinct questions as they're asked with click-to-answer, and screenshot-based Q&A for questions shown on screen (e.g. in a shared coding editor or slide). All transcription and orchestration happens through a Rust/Tauri core; only the summary/answer-generation LLM calls leave the device, and only to whichever provider the user configures.

1. **Frontend**: Tauri-based desktop application (Rust + Next.js + TypeScript)
2. **Rust Backend**: Tauri commands, audio capture, transcription, storage, and LLM-answer orchestration
3. **Legacy Backend Archive**: the old Python/FastAPI, Docker, and standalone whisper-server backend under `backend/` is archived and unsupported

### Key Technology Stack
- **Desktop App**: Tauri 2.x (Rust) + Next.js 14 + React 18
- **Audio Processing**: Rust (cpal, whisper-rs, professional audio mixing)
- **Transcription**: Whisper.cpp / whisper-rs and Parakeet paths in the Tauri app
- **App API Surface**: Tauri commands and events, not a separate FastAPI service
- **LLM Integration**: Ollama (local), Claude, Groq, OpenRouter, or a custom OpenAI-compatible endpoint

## Essential Development Commands

### Frontend Development (Tauri Desktop App)

**Location**: `/frontend`

```bash
# macOS Development
./clean_run.sh              # Clean build and run with info logging
./clean_run.sh debug        # Run with debug logging
./clean_build.sh            # Production build

# Windows Development
clean_run_windows.bat       # Clean build and run
clean_build_windows.bat     # Production build

# Manual Commands
pnpm install                # Install dependencies
pnpm run dev                # Next.js dev server (port 3118)
pnpm run tauri:dev          # Full Tauri development mode
pnpm run tauri:build        # Production build

# GPU-Specific Builds (for testing acceleration)
pnpm run tauri:dev:metal    # macOS Metal GPU
pnpm run tauri:dev:cuda     # NVIDIA CUDA
pnpm run tauri:dev:vulkan   # AMD/Intel Vulkan
pnpm run tauri:dev:cpu      # CPU-only (no GPU)

# Lint
pnpm run lint               # next lint (no automated frontend test suite exists)
```

### Rust Workspace (Cargo)

The repo root `Cargo.toml` is a workspace with two members: `frontend/src-tauri` (the Tauri app, crate name `komakdast`, lib target `app_lib`) and `llama-helper` (a standalone llama.cpp-based sidecar binary used for local LLM inference). Run these from the repo root:

```bash
cargo check -p komakdast                       # Fast type-check of the Tauri backend
cargo test -p komakdast                        # Run Rust unit tests (#[cfg(test)] modules scattered across audio/, whisper_engine/, etc.)
cargo test -p komakdast <module>::<test_name>  # Run a single test
cargo build --release --features metal       # e.g. build with a specific GPU backend, from frontend/src-tauri
```

### Legacy Backend Archive

**Location**: `/backend`

The Python/FastAPI backend, Docker setup, and standalone whisper-server scripts are archived for historical reference and migration context only. Do not use them for current development, new installs, production deployments, or issue triage for the supported app.

The archived FastAPI service had unauthenticated, development-oriented CORS behavior. Treat that behavior as obsolete legacy context, not as a supported production API.

### Service Endpoints
- **Frontend Dev**: http://localhost:3118

## High-Level Architecture

### Tauri Desktop Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    Frontend (Tauri Desktop App)                  │
│  ┌──────────────────┐  ┌─────────────────┐  ┌────────────────┐ │
│  │   Next.js UI     │  │  Rust Backend   │  │ Whisper Engine │ │
│  │  (React/TS)      │←→│  (Audio + IPC)  │←→│  (Local STT)   │ │
│  └──────────────────┘  └─────────────────┘  └────────────────┘ │
│         ↑ Tauri Events           ↑ Audio Pipeline               │
└─────────────────────────────────────────────────────────────────┘
```

The current app does not require a separate FastAPI tier. Meeting/interview persistence, local transcription, and LLM-answer orchestration are handled through the Rust/Tauri core.

### The Interview Session Flow

1. **New Interview dialog** (`frontend/src/components/NewInterviewDialog.tsx`) — before recording starts, the user picks a **Role** (a named persona preset, e.g. "Rust Backend Interview" — CRUD'd via `api_list/create/rename/update/delete_interview_role`, backed by `frontend/src-tauri/src/database/repositories/interview_role.rs`), optionally types free-text session context (e.g. a job description), and optionally picks a capture target (screen/window) to default screenshots to. This replaced an older direct/auto-start path — every recording start now goes through this dialog.
2. **Recording** — system audio transcription is always on (there is no separate "interview mode" toggle anymore; it was removed in favor of always transcribing both mic and system audio). The main window is a split panel: transcript on the left (`frontend/src/app/_components/TranscriptPanel.tsx`), AI responses on the right (`frontend/src/components/AiResponsePanel.tsx`), plus a repo-context strip and a live capture-target preview pinned above the recording controls.
3. **Getting help mid-interview**, three ways:
   - **Ask** (`ask_interview_question`): re-searches the whole accumulated transcript for the interviewer's most recent question and answers it.
   - **Live Question Detection** (opt-in toggle in `AiResponsePanel.tsx`'s header, off by default): on a ~2.5s debounce, `extract_interview_questions` scans new transcript increments for distinct interviewer questions and surfaces them as a clickable pending list (`frontend/src/components/DetectedQuestionsList.tsx`); a later transcript segment that clarifies/completes a still-pending one updates it in place instead of duplicating it. Clicking one calls `answer_detected_question`, which answers that specific question directly rather than re-searching the transcript.
   - **Screenshot Q&A** (`ScreenshotCaptureDialog.tsx` → `extract_and_answer_screenshot_question`): captures the selected window/screen, extracts a question shown visually (e.g. in a shared code editor), and answers it. `frontend/src/hooks/useCaptureTargetPreview.ts` + `CaptureTargetPreview.tsx` keep a live thumbnail of the currently selected capture target visible so the user knows what would be captured.
   All three funnel into the same rendering path (`appendAiAnswerEntry` in `TranscriptContext.tsx`), which interleaves the answer as an inline `kind: 'ai_answer'` entry in the transcript.
4. **Repo-aware answers** (optional) — `frontend/src/hooks/useClipboardRepoDetection.ts` watches the clipboard for a repo URL, and `clone_and_index_repo` clones/indexes it locally (requires the external `cbm` CLI, gated by `check_cbm_installed`) so Ask/detected-question answers can be augmented with real repo context. `RepoStatusStrip.tsx` shows indexing status; `api_get_active_repo_status` / `api_clear_active_repo` manage it.
5. **Long interviews** — once accumulated unsummarized transcript crosses a size threshold, `summarize_transcript_chunk` folds the older portion into a rolling summary in the background (`TranscriptContext.tsx`), so Ask/screenshot/detection context stays bounded without blind truncation.
6. **Stop** — interview answers are persisted per-meeting (`interview_answers` table / `api_get_interview_answers`) and reloaded when revisiting a past meeting.

Settings for all of the above (role management, Ask/vision model overrides, repo indexing toggle) live in the **Interview** tab (`frontend/src/components/InterviewSettings.tsx`, registered in `SettingTabs.tsx`).

### Audio Processing Pipeline (Critical Understanding)

The audio system has **two parallel paths** with different purposes:

```
Raw Audio (Mic + System)
         ↓
┌────────────────────────────────────────────────────────────┐
│              Audio Pipeline Manager                         │
│  (frontend/src-tauri/src/audio/pipeline.rs)                │
└─────────────┬──────────────────────────┬───────────────────┘
              ↓                          ↓
    ┌─────────────────┐        ┌─────────────────────┐
    │ Recording Path  │        │ Transcription Path  │
    │ (Pre-mixed)     │        │ (VAD-filtered)       │
    └─────────────────┘        └─────────────────────┘
              ↓                          ↓
    RecordingSaver.save()      WhisperEngine.transcribe()
```

**Key Insight**: The pipeline performs **professional audio mixing** (RMS-based ducking, clipping prevention) for recording, while simultaneously applying **Voice Activity Detection (VAD)** to send only speech segments (from both mic and system audio — there is no longer a mode where only one side is transcribed) to Whisper/Parakeet for transcription.

### Audio Device Modularization

**Context**: The audio system was refactored from a monolithic `core.rs` file into focused modules (see structure below).

```
audio/
├── devices/                    # Device discovery and configuration
│   ├── discovery.rs           # list_audio_devices, trigger_audio_permission
│   ├── microphone.rs          # default_input_device
│   ├── speakers.rs            # default_output_device
│   ├── configuration.rs       # AudioDevice types, parsing
│   └── platform/              # Platform-specific implementations
│       ├── windows.rs         # WASAPI logic (~200 lines)
│       ├── macos.rs           # Core Audio device enumeration
│       └── linux.rs           # ALSA/PulseAudio logic
├── capture/                   # Audio stream capture
│   ├── microphone.rs          # Microphone capture stream
│   ├── system.rs              # System audio capture stream
│   └── core_audio.rs          # macOS Core Audio process tap (system audio)
├── pipeline.rs                # Audio mixing and VAD processing
├── recording_manager.rs       # High-level recording coordination
├── recording_commands.rs      # Tauri command interface
└── recording_saver.rs         # Audio file writing
```

**When working on audio features**:
- Device detection issues → `devices/discovery.rs` or `devices/platform/{windows,macos,linux}.rs`
- Microphone/speaker problems → `devices/microphone.rs` or `devices/speakers.rs`
- Audio capture issues → `capture/microphone.rs` or `capture/system.rs`
- Mixing/processing problems → `pipeline.rs`
- Recording workflow → `recording_manager.rs`

**Dead/legacy files — do not edit expecting them to take effect**: `audio/core-old.rs`, `audio/recording_saver_old.rs`, `audio/recording_commands.rs.backup`, `src-tauri/src/lib_old_complex.rs`, and the whole `src-tauri/src/audio_v2/` directory are old implementations kept for reference. None of them are declared as `mod` in `lib.rs` or `audio/mod.rs`, so they are not compiled into the app. If a task looks like it should touch one of these, the live equivalent (e.g. `audio/recording_saver.rs`, `audio/recording_commands.rs`, `lib.rs`) is almost always what's actually running.

### Speech-to-Text Engine Abstraction (Whisper + Parakeet)

The app supports two interchangeable STT backends behind a common provider abstraction in `audio/transcription/`:
- `provider.rs` — trait shared by both engines
- `whisper_provider.rs` / `parakeet_provider.rs` — adapters over each engine
- `engine.rs`, `worker.rs` — engine lifecycle and the worker pool that consumes VAD-filtered audio from the pipeline

`whisper_engine/` wraps `whisper-rs` (see below). `parakeet_engine/` (`parakeet_engine.rs`, `model.rs`) wraps an NVIDIA NeMo Parakeet ONNX model as a faster alternative with comparable accuracy; both are exposed to the frontend via their own `commands.rs`.

### Interview Answer / Summary Generation (`summary/`)

`summary/` is provider-agnostic: `llm_client.rs` and `service.rs` dispatch to whichever backend the user configured, backed by per-provider modules at the crate root — `anthropic/`, `openai/`, `groq/`, `ollama/`, `openrouter/` — plus a `CustomOpenAIConfig` (in `summary/mod.rs`) for arbitrary OpenAI-compatible endpoints. `processor.rs` handles transcript chunking/token counting, `templates/` + `template_commands.rs` handle structured meeting-summary formats (still used for the legacy full-meeting-summary flow alongside the interview-answer flow).

`summary/interview_commands.rs` is the interview-specific command surface: `ask_interview_question`, `extract_interview_questions`, `answer_detected_question`, `extract_and_answer_screenshot_question`, `summarize_transcript_chunk` (the rolling-summary command), plus shared helpers (`resolve_persona`, `resolve_interview_llm_config`, `answer_specific_question`, `clean_llm_markdown_output`) reused across all of them. `llama-helper` (workspace member, root `Cargo.toml`) is a separate sidecar binary for local llama.cpp-based inference, independent of Ollama.

Other top-level `src-tauri/src` modules worth knowing about: `api/` (misc Tauri commands, see `api/api.rs`), `screenshot/` (capture + permissions for the screenshot-Q&A flow), `repo_index/` (clipboard-detected repo cloning/indexing), `analytics/` (opt-in usage analytics via PostHog), `notifications/` (desktop notifications), `console_utils/` (in-app log console).

### Rust ↔ Frontend Communication (Tauri Architecture)

**Command Pattern** (Frontend → Rust):
```typescript
// Frontend: src/app/page.tsx
await invoke('start_recording', {
  mic_device_name: "Built-in Microphone",
  system_device_name: "MacBook Pro Speakers",
  meeting_name: "Team Standup"
});
```

```rust
// Rust: src/lib.rs
#[tauri::command]
async fn start_recording<R: Runtime>(
    app: AppHandle<R>,
    mic_device_name: Option<String>,
    system_device_name: Option<String>,
    meeting_name: Option<String>
) -> Result<(), String> {
    // Implementation delegates to audio::recording_commands
}
```

**Event Pattern** (Rust → Frontend):
```rust
// Rust: Emit transcript updates
app.emit("transcript-update", TranscriptUpdate {
    text: "Hello world".to_string(),
    timestamp: chrono::Utc::now(),
    // ...
})?;
```

```typescript
// Frontend: Listen for events
await listen<TranscriptUpdate>('transcript-update', (event) => {
  setTranscripts(prev => [...prev, event.payload]);
});
```

### Whisper Model Management

**Model Storage Locations**:
Whisper/Parakeet models resolve via Tauri's `app_data_dir()`, which is keyed on the **bundle identifier** (`com.komakdast.ai`) — not the product name:

- **Development**: `frontend/models/`
- **Production (macOS)**: `~/Library/Application Support/com.komakdast.ai/models/`
- **Production (Windows)**: `%APPDATA%\com.komakdast.ai\models\`

Note the contrast with **summary templates**, which use `dirs::data_dir()` + the product name instead (`~/Library/Application Support/Komakdast/templates/`, see `summary/templates/loader.rs`). These are two different roots; don't assume one from the other.

**Model Loading** (frontend/src-tauri/src/whisper_engine/whisper_engine.rs):
```rust
pub async fn load_model(&self, model_name: &str) -> Result<()> {
    // Automatically detects GPU capabilities (Metal/CUDA/Vulkan)
    // Falls back to CPU if GPU unavailable
}
```

**GPU Acceleration**:
- **macOS**: Metal + CoreML (automatically enabled)
- **Windows/Linux**: CUDA (NVIDIA), Vulkan (AMD/Intel), or CPU
- Configure via Cargo features: `--features cuda`, `--features vulkan`

## Critical Development Patterns

### 1. Audio Buffer Management

**Ring Buffer Mixing** (pipeline.rs):
- Mic and system audio arrive asynchronously at different rates
- Ring buffer accumulates samples until both streams have aligned windows (50ms)
- Professional mixing applies RMS-based ducking to prevent system audio from drowning out microphone
- Uses `VecDeque` for efficient windowed processing

### 2. Thread Safety and Async Boundaries

**Recording State** (recording_state.rs):
```rust
pub struct RecordingState {
    is_recording: Arc<AtomicBool>,
    audio_sender: Arc<RwLock<Option<mpsc::UnboundedSender<AudioChunk>>>>,
    // ...
}
```

**Key Pattern**: Use `Arc<RwLock<T>>` for shared state across async tasks, `Arc<AtomicBool>` for simple flags.

### 3. Error Handling and Logging

**Performance-Aware Logging** (lib.rs):
```rust
#[cfg(debug_assertions)]
macro_rules! perf_debug {
    ($($arg:tt)*) => { log::debug!($($arg)*) };
}

#[cfg(not(debug_assertions))]
macro_rules! perf_debug {
    ($($arg:tt)*) => {};  // Zero overhead in release builds
}
```

**Usage**: Use `perf_debug!()` and `perf_trace!()` for hot-path logging that should be eliminated in production.

### 4. Frontend State Management

- **`TranscriptContext.tsx`**: the largest and most central frontend context — owns transcript buffering/ordering, the rolling summary, Ask/screenshot/live-question-detection state and actions, and `appendAiAnswerEntry` (the single place an LLM answer gets rendered into the transcript).
- **`InterviewSessionContext.tsx`**: session-scoped role prompt / free-text session context / default capture target, set once via the New Interview dialog and read by the Ask/detection/screenshot flows for the rest of that recording.
- **Sidebar Context** (`components/Sidebar/SidebarProvider.tsx`): global state for meetings list, current meeting, recording status.
- Both communicate with the Rust/Tauri core through Tauri commands and events, keeping React state synchronized with native recording, meeting, transcript, and answer state.

**Pattern**: Tauri commands update Rust state → Emit events → Frontend listeners update React state → Context propagates to components

## Common Development Tasks

### Adding a New Audio Device Platform

1. Create platform file: `audio/devices/platform/{platform_name}.rs`
2. Implement device enumeration for the platform
3. Add platform-specific configuration in `audio/devices/configuration.rs`
4. Update `audio/devices/platform/mod.rs` to export new platform functions
5. Test with `cargo check` and platform-specific device tests

### Adding a New Tauri Command

1. Define command in `src/lib.rs` (or a module it re-exports, e.g. `summary/interview_commands.rs`):
   ```rust
   #[tauri::command]
   async fn my_command(arg: String) -> Result<String, String> { /* ... */ }
   ```
2. Register in `tauri::Builder`:
   ```rust
   .invoke_handler(tauri::generate_handler![
       start_recording,
       my_command,  // Add here
   ])
   ```
3. Call from frontend:
   ```typescript
   const result = await invoke<string>('my_command', { arg: 'value' });
   ```

### Modifying Audio Pipeline Behavior

**Location**: `frontend/src-tauri/src/audio/pipeline.rs`

Key components:
- `AudioMixerRingBuffer`: Manages mic + system audio synchronization
- `ProfessionalAudioMixer`: RMS-based ducking and mixing
- `AudioPipelineManager`: Orchestrates VAD, mixing, and distribution

**Testing Audio Changes**:
```bash
# Enable verbose audio logging
RUST_LOG=app_lib::audio=debug ./clean_run.sh

# Monitor audio metrics in real-time
# Check Developer Console in the app (Cmd+Shift+I on macOS)
```

### Adding a New LLM-Answer Command (Ask / Detection / Screenshot style)

Follow the existing pattern in `summary/interview_commands.rs` rather than inventing a new one: resolve config via `resolve_interview_llm_config`, build a system/user prompt (reusing `resolve_persona`/`with_session_context` for role and session context), call `generate_summary`, then `clean_llm_markdown_output` on the raw response. If the command returns structured data (not a bare string), define a small `Deserialize` response struct and parse with `serde_json::from_str` — see `ExtractQuestionsLlmResponse`/`ExtractedQuestionItem` for the shape used by question extraction. On the frontend, wire new state/actions into `TranscriptContext.tsx` next to the existing Ask/detection logic rather than a new context, unless the feature is genuinely session-setup-scoped like `InterviewSessionContext.tsx`.

### Tauri Backend Development

Current app behavior should be implemented in the Rust/Tauri core, not in the archived Python backend. Add new frontend-facing behavior through Tauri commands/events and existing Rust services under `frontend/src-tauri/src`.

Do not add new endpoints to `backend/app/main.py`; that FastAPI code is legacy archive material only.

## Testing and Debugging

### Frontend Debugging

**Enable Rust Logging**:
```bash
# macOS
RUST_LOG=debug ./clean_run.sh

# Windows (PowerShell)
$env:RUST_LOG="debug"; ./clean_run_windows.bat
```

**Developer Tools**:
- Open DevTools: `Cmd+Shift+I` (macOS) or `Ctrl+Shift+I` (Windows)
- Console Toggle: Built into app UI (console icon)
- View Rust logs: Check terminal output

### Audio Pipeline Debugging

**Key Metrics** (emitted by pipeline):
- Buffer sizes (mic/system)
- Mixing window count
- VAD detection rate
- Dropped chunk warnings

**Monitor via Developer Console**: The app includes real-time metrics display when recording.

## Platform-Specific Notes

### macOS
- **Audio Capture**: System audio uses **Core Audio process taps** via the `cidre` crate — `TapDesc::with_mono_global_tap_excluding_processes()` + `create_process_tap()`, wrapped in a private aggregate device (`audio/capture/core_audio.rs`). Requires macOS 14.4+.
- **GPU**: Metal + CoreML automatically enabled
- **Permissions**: Requires microphone + screen recording + audio-capture ("Audio Recording" in System Settings) permissions — these are separate TCC categories; granting one does not grant the others
- **System Audio**: **No virtual audio device is required or wanted.** The tap reads the real output device directly, and `devices/speakers.rs::find_builtin_output_device()` explicitly *skips* BlackHole/VB-Audio/Loopback/virtual devices in favour of built-in hardware speakers (stable sample rate for mixing). If a task suggests installing BlackHole, that's stale guidance.
- **Ad-hoc signing gotcha**: local dev builds are ad-hoc signed (`signingIdentity: "-"`), so every rebuild produces a new binary signature. macOS TCC treats each rebuild as an unrecognized app, so permissions granted to a previous build don't carry over — if system audio silently stops working after a rebuild, re-grant the audio-capture permission for the freshly-built binary and fully restart the app before assuming there's a code regression.

### Windows
- **Audio Capture**: Uses WASAPI (Windows Audio Session API)
- **GPU**: CUDA (NVIDIA) or Vulkan (AMD/Intel) via Cargo features
- **Build Tools**: Requires Visual Studio Build Tools with C++ workload
- **System Audio**: Uses WASAPI loopback for system capture

### Linux
- **Audio Capture**: ALSA/PulseAudio
- **GPU**: CUDA (NVIDIA) or Vulkan via Cargo features
- **Dependencies**: Requires cmake, llvm, libomp

## Performance Optimization Guidelines

### Audio Processing
- Use `perf_debug!()` / `perf_trace!()` for hot-path logging (zero cost in release)
- Batch audio metrics using `AudioMetricsBatcher` (pipeline.rs)
- Pre-allocate buffers with `AudioBufferPool` (buffer_pool.rs)
- VAD filtering reduces Whisper load by ~70% (only processes speech)

### Whisper Transcription
- **Model Selection**: Balance accuracy vs speed
  - Development: `base` or `small` (fast iteration)
  - Production: `medium` or `large-v3` (best quality)
- **GPU Acceleration**: 5-10x faster than CPU
- **Parallel Processing**: Available in `whisper_engine/parallel_processor.rs` for batch workloads

### Frontend Performance
- React state updates batched via Sidebar context
- Transcript rendering virtualized for large meetings
- Audio level monitoring throttled to 60fps
- Live Question Detection is debounced (~2.5s) and guarded against overlapping in-flight calls — it's an opt-in, recurring-cost feature (one LLM call per pause in speech while armed), not a per-keystroke or per-chunk trigger

## Important Constraints and Gotchas

1. **Audio Chunk Size**: Pipeline expects consistent 48kHz sample rate. Resampling happens at capture time.

2. **Platform Audio Quirks**:
   - macOS: Core Audio process taps require macOS 14.4+ and the separate "Audio Recording" TCC permission
   - Windows: WASAPI exclusive mode can conflict with other apps
   - System audio needs no virtual device on macOS (process tap); Windows uses WASAPI loopback

3. **Whisper Model Loading**: Models are loaded once and cached. Changing models requires app restart or manual unload/reload.

4. **No Separate Backend Dependency**: Meeting persistence, transcription, and LLM features are handled by the Tauri app. Do not reintroduce the archived FastAPI backend as a supported requirement.

5. **Legacy FastAPI Security Context**: The archived FastAPI/CORS behavior is unsupported legacy code and must not be treated as a supported production API.

6. **File Paths**: Use Tauri's path APIs (`downloadDir`, etc.) for cross-platform compatibility. Never hardcode paths.

7. **Audio Permissions**: Request permissions early. macOS requires microphone, screen recording, AND the separate audio-capture permission for system audio.

8. **No speaker diarization**: transcripts aren't attributed to a speaker. Features that reason about "the interviewer's question" (Ask, live detection) infer it from phrasing alone — there's no data-level way to distinguish interviewer speech from the candidate's own speech.

9. **Repo indexing requires an external tool**: `clone_and_index_repo` depends on the `cbm` CLI being installed separately; `check_cbm_installed` gates the feature in the UI rather than failing silently. Note the repo documents no install source for `cbm` anywhere — if a task depends on it, confirm with the user rather than guessing at a package.

10. **Stale ScreenCaptureKit comments in the audio code**: several doc comments in `audio/devices/speakers.rs` and `audio/devices/platform/macos.rs` still describe system capture as "ScreenCaptureKit". That is historical — the live implementation is Core Audio process taps (`audio/capture/core_audio.rs`). Trust the implementation, not those comments, and don't propagate the ScreenCaptureKit framing into new code or docs.

11. **Auto-updater is disabled**: the `updater` block was removed from `tauri.conf.json` after the fork, since the upstream endpoint and signing key belonged to Zackriya Solutions. **The `.plugin(tauri_plugin_updater::...)` registration in `lib.rs` had to be commented out along with it** — the plugin deserializes `plugins.updater` at init and panics with `invalid type: null, expected struct Config` if the config is missing, so removing only one of the two hard-crashes the app on startup. The `tauri-plugin-updater` Cargo dependency and the six frontend components that use it are still present. Note `updateService.checkForUpdates` catches and then **re-throws**, so it does not swallow failures on its own; both call sites (`About.tsx`, `useUpdateCheck.ts`) have their own try/catch — the startup check fails silently, while the manual "Check for updates" button surfaces an error toast. Re-enabling needs a fresh minisign keypair generated by the user, the config block restored, and that plugin line uncommented.

12. **This is a fork; attribution is load-bearing**: Komakdast is an MIT fork of Meetily by Zackriya Solutions. `LICENSE.md` must retain the original `Copyright (c) 2024 Zackriya Solutions` line alongside the fork's, and the README's fork/non-affiliation note must stay. The `whisper.cpp` submodule (`.gitmodules`) and the ffmpeg binaries (`src-tauri/build/ffmpeg.rs`) legitimately still point at Zackriya-owned repos — those are real dependencies, not stale branding, and rewriting them breaks the build.

13. **Migrations in `src-tauri/migrations/` are immutable once applied**: sqlx records a checksum for every applied migration and refuses to open the database if a file's contents changed — failing with `migration <id> was previously applied but has been modified`, which surfaces as a hard panic at `lib.rs`'s `.expect("Failed to initialize database")`. This applies to **comments too**: a project-wide find/replace that rewrites a word inside an already-applied `.sql` file is enough to brick startup for anyone with an existing database. Exclude `migrations/` from any bulk rewrite, and never edit an applied migration — add a new one instead.

## Repository-Specific Conventions

- **Logging Format**: Rust logs should include enough module context to diagnose app behavior
- **Error Handling**: Rust uses `anyhow::Result`, frontend uses try-catch with user-friendly messages
- **Naming**: Audio devices use "microphone" and "system" consistently (not "input"/"output")
- **Git Branches** (per CONTRIBUTING.md):
  - `main`: Production/stable releases
  - `devtest`: Development/integration branch — feature branches are cut from here, and PRs target this branch, not `main`
  - Feature branches: `feature/*`, `fix/*`, `enhance/*`, cut from `devtest`

## Key Files Reference

**Core Coordination**:
- [frontend/src-tauri/src/lib.rs](frontend/src-tauri/src/lib.rs) - Main Tauri entry point, command registration
- [frontend/src-tauri/src/audio/mod.rs](frontend/src-tauri/src/audio/mod.rs) - Audio module exports
- [frontend/src-tauri/src/database/mod.rs](frontend/src-tauri/src/database/mod.rs) - Local database module

**Audio System**:
- [frontend/src-tauri/src/audio/recording_manager.rs](frontend/src-tauri/src/audio/recording_manager.rs) - Recording orchestration
- [frontend/src-tauri/src/audio/pipeline.rs](frontend/src-tauri/src/audio/pipeline.rs) - Audio mixing and VAD
- [frontend/src-tauri/src/audio/recording_saver.rs](frontend/src-tauri/src/audio/recording_saver.rs) - Audio file writing

**Interview / LLM-Answer System**:
- [frontend/src-tauri/src/summary/interview_commands.rs](frontend/src-tauri/src/summary/interview_commands.rs) - Ask, live question detection, screenshot Q&A, rolling summary commands
- [frontend/src-tauri/src/database/repositories/interview_role.rs](frontend/src-tauri/src/database/repositories/interview_role.rs) - Named role/persona presets
- [frontend/src-tauri/src/screenshot/capture.rs](frontend/src-tauri/src/screenshot/capture.rs) - Capture-target listing and screenshot capture
- [frontend/src-tauri/src/repo_index/](frontend/src-tauri/src/repo_index/) - Clipboard-detected repo cloning/indexing (requires external `cbm` CLI)
- [frontend/src/contexts/TranscriptContext.tsx](frontend/src/contexts/TranscriptContext.tsx) - Transcript buffering, rolling summary, Ask/detection/screenshot state and actions
- [frontend/src/contexts/InterviewSessionContext.tsx](frontend/src/contexts/InterviewSessionContext.tsx) - Session-scoped role/context/default capture target
- [frontend/src/components/NewInterviewDialog.tsx](frontend/src/components/NewInterviewDialog.tsx) - Pre-recording setup flow (role, session context, capture target)
- [frontend/src/components/AiResponsePanel.tsx](frontend/src/components/AiResponsePanel.tsx) / [DetectedQuestionsList.tsx](frontend/src/components/DetectedQuestionsList.tsx) - Answer feed + live-detected pending questions
- [frontend/src/components/CaptureTargetPreview.tsx](frontend/src/components/CaptureTargetPreview.tsx) - Live thumbnail of the selected screenshot capture target

**UI Components**:
- [frontend/src/app/page.tsx](frontend/src/app/page.tsx) - Main recording interface (split transcript/answers panel)
- [frontend/src/components/Sidebar/SidebarProvider.tsx](frontend/src/components/Sidebar/SidebarProvider.tsx) - Global state management

**Whisper Integration**:
- [frontend/src-tauri/src/whisper_engine/whisper_engine.rs](frontend/src-tauri/src/whisper_engine/whisper_engine.rs) - Whisper model management and transcription

**Alternative STT**:
- [frontend/src-tauri/src/parakeet_engine/parakeet_engine.rs](frontend/src-tauri/src/parakeet_engine/parakeet_engine.rs) - Parakeet (NeMo/ONNX) STT engine
- [frontend/src-tauri/src/audio/transcription/provider.rs](frontend/src-tauri/src/audio/transcription/provider.rs) - Shared trait for Whisper/Parakeet
