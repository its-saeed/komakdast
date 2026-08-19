<div align="center">
    <img src="docs/Komakdast-6.png" width="80" style="border-radius: 10px;" />
    <h1>Komakdast</h1>
    <p><strong>A local-first AI interview copilot.</strong><br>Transcribes your interview on-device, and helps you answer.</p>
    <a href="LICENSE.md"><img src="https://img.shields.io/badge/License-MIT-blue" alt="License"></a>
    <img src="https://img.shields.io/badge/Rust-1.77+-orange" alt="Rust 1.77+">
    <img src="https://img.shields.io/badge/Tauri-2.x-24C8DB" alt="Tauri 2">
    <img src="https://img.shields.io/badge/OS-macOS%20%7C%20Windows%20%7C%20Linux-white" alt="Supported OS">
</div>

---

Komakdast (کمک‌دست, "helping hand") is a Tauri desktop app that sits with you during a live interview. It captures both sides of the conversation — your microphone and the interviewer's system audio — and transcribes it in real time, entirely on-device, using local Whisper or Parakeet models.

When you need help answering, it can:

- **Ask** — find and answer the interviewer's most recent question, searching the whole transcript so far.
- **Live Question Detection** (opt-in) — surface distinct questions as they're asked, so you can click one for a direct answer instead of waiting.
- **Screenshot Q&A** — capture a shared code editor or slide and answer the question shown in it.
- **Repo-aware answers** (optional) — detects a repo URL on your clipboard, indexes it locally, and uses that code as context for take-home and live-coding questions.

**On privacy:** audio and transcripts never leave your machine — capture, VAD, and transcription are all local. Only the specific text needed to generate an answer is sent out, and only to whichever LLM provider you configure. Point it at Ollama or the bundled `llama-helper` sidecar and nothing leaves the device at all.

## How it works

```
  mic ─┐                    ┌─→ mixing (RMS ducking) ──→ recording_saver ──→ .wav
       ├─→ AudioPipeline ───┤
system ┘   (48kHz, ring     └─→ VAD filter ──→ Whisper / Parakeet ──→ transcript
            buffer)                                                        │
                                                                           ▼
                          answer ◄── LLM provider ◄── prompt + role + rolling summary
```

Two parallel paths share one capture: a **pre-mixed** path for the saved recording, and a **VAD-filtered** path that sends only speech to the STT engine (cutting transcription load ~70%). Long sessions get folded into a rolling summary so answer context stays bounded instead of being blindly truncated.

Everything runs through the Rust/Tauri core — there is no separate server to run. Frontend talks to Rust via Tauri commands; Rust pushes transcripts back via Tauri events.

## Quick start

> No binaries are published yet — build from source.

### Prerequisites

| | |
|---|---|
| **All platforms** | [Rust](https://rustup.rs) 1.77+, Node.js, `pnpm`, `cmake`, `git` |
| **macOS** | Xcode Command Line Tools · `brew install cmake node pnpm` |
| **Windows** | Visual Studio Build Tools with the C++ workload |
| **Linux** | `build-essential cmake git` (see [building_in_linux.md](docs/building_in_linux.md) for GPU extras) |

### Build and run

```bash
git clone https://github.com/its-saeed/komakdast
cd komakdast/frontend
pnpm install
./dev-gpu.sh
```

`dev-gpu.sh` auto-detects your GPU (CUDA → ROCm → Vulkan → CPU), builds the `llama-helper` sidecar, and launches the app with hot reload. Swap in `./build-gpu.sh` for a production build.

On macOS you can also use the thinner wrappers, which skip GPU auto-detection since Metal is on by default:

```bash
./clean_run.sh          # clean build + run, info logging
./clean_run.sh debug    # same, with debug logging
./clean_build.sh        # production build
```

## Development

### The dev loop

```bash
pnpm run tauri:dev      # full app, auto-detected GPU backend
pnpm run dev            # Next.js only, port 3118 (no Rust, no audio)
pnpm run lint           # next lint
```

To pin a specific acceleration backend, every `tauri:dev` / `tauri:build` script has suffixed variants:

```bash
pnpm run tauri:dev:metal     # macOS Metal          pnpm run tauri:dev:cuda      # NVIDIA
pnpm run tauri:dev:coreml    # macOS CoreML         pnpm run tauri:dev:vulkan    # AMD/Intel
pnpm run tauri:dev:cpu       # no GPU               pnpm run tauri:dev:hipblas   # AMD ROCm
```

### Rust side

The repo root is a Cargo workspace with two members: `frontend/src-tauri` (the app, crate `komakdast`, lib target `app_lib`) and `llama-helper` (a standalone llama.cpp sidecar for local inference). Run from the repo root:

```bash
cargo check -p komakdast                       # fast type-check — do this before a full rebuild
cargo test -p komakdast                        # ~41 test modules across audio/, whisper_engine/, etc.
cargo test -p komakdast <module>::<test_name>  # single test
```

`cargo check` is dramatically faster than waiting on a Tauri rebuild. Use it for anything that isn't a UI change.

### Testing without a real interviewer

You don't need a live interview to exercise Ask, Live Question Detection, or the rolling summary. `scripts/mock_interview.py` plays a scripted interview through your speakers — the app picks it up as system audio exactly like a real call:

```bash
python scripts/mock_interview.py scripts/mock_interviews/rust-backend.yaml
```

Stdlib only, no dependencies — but **macOS-only**, since it speaks through the system `say` voice. Useful flags: `--interactive` to step question-by-question, `--start-at` to jump into the middle of a scenario, `--dry-run` to print without speaking, `--list-voices` to pick a different speaker.

Four scenarios ship in [`scripts/mock_interviews/`](scripts/mock_interviews/README.md) — Rust backend, Kafka deep-dive, system design, event-streaming follow-up — and the YAML format is simple enough to write your own.

### Repo layout

```
frontend/
  src/                      Next.js UI (React + TypeScript)
    contexts/               TranscriptContext.tsx is the hub — transcript
                            buffering, rolling summary, Ask/detection/screenshot
    components/             AiResponsePanel, DetectedQuestionsList, NewInterviewDialog
  src-tauri/src/            Rust core
    audio/                  capture → pipeline (mix + VAD) → recording
      devices/platform/     per-OS device enumeration
      transcription/        provider trait over Whisper + Parakeet
    whisper_engine/         whisper-rs wrapper, GPU detection, model management
    parakeet_engine/        NeMo Parakeet ONNX engine
    summary/                LLM orchestration
      interview_commands.rs Ask, question extraction, screenshot Q&A, rolling summary
    screenshot/  repo_index/  database/  notifications/
llama-helper/               local llama.cpp inference sidecar
scripts/                    mock interview player + scenarios
docs/                       BUILDING, GPU_ACCELERATION, architecture
```

**Two things that will waste your time if you don't know them:**

- `backend/` is an **archived** Python/FastAPI service from before the Tauri migration. It is unsupported and not part of the build. Don't add to it.
- Several files are dead but still on disk: `audio/core-old.rs`, `audio/recording_saver_old.rs`, `audio/recording_commands.rs.backup`, `src-tauri/src/lib_old_complex.rs`, and all of `src-tauri/src/audio_v2/`. None are declared as `mod`, so edits there compile fine and change nothing. The live equivalent is almost always what you want.

### Adding a Tauri command

Define it, register it in the `invoke_handler!` in [`lib.rs`](frontend/src-tauri/src/lib.rs), call it from the frontend:

```rust
#[tauri::command]
async fn my_command(arg: String) -> Result<String, String> { /* ... */ }
```
```typescript
const result = await invoke<string>('my_command', { arg: 'value' });
```

For a new LLM-answer command, follow the existing shape in [`summary/interview_commands.rs`](frontend/src-tauri/src/summary/interview_commands.rs) — resolve config via `resolve_interview_llm_config`, build the prompt with `resolve_persona`, call `generate_summary`, then `clean_llm_markdown_output`. Wire the frontend state into `TranscriptContext.tsx` rather than a new context.

## Configuration

**Models** are downloaded from the app on first use and cached at `~/Library/Application Support/com.komakdast.ai/models` (macOS) or `%APPDATA%\com.komakdast.ai\models` (Windows). During development they also resolve from `frontend/models/`. Use `base`/`small` for fast iteration; `medium`/`large-v3` for quality. Models are cached once loaded — switching requires an unload or restart.

**LLM provider** is set in Settings → Interview: Ollama, the bundled `llama-helper`, Claude, Groq, OpenRouter, or any OpenAI-compatible endpoint.

**Repo-aware answers** need the external `cbm` CLI on your `PATH` — it does the cloning and indexing that `clone_and_index_repo` drives. The feature is gated behind `check_cbm_installed` and hidden in the UI when it's missing, rather than failing at runtime, so the app works fine without it.

## Platform notes

### macOS

System audio is captured with **Core Audio process taps** — the app builds a private aggregate device with a global tap. **No virtual audio device (BlackHole, Loopback) is required.** This needs macOS 14.4+.

Three *separate* TCC permissions are required, and granting one does not grant the others:

| Permission | Needed for |
|---|---|
| Microphone | your own voice |
| Screen Recording | screenshot Q&A |
| Audio Recording | the interviewer's system audio |

> **The gotcha that costs people an afternoon:** dev builds are ad-hoc signed (`signingIdentity: "-"`), so every rebuild produces a new binary signature, and macOS TCC treats it as a brand-new app. Permissions granted to the previous build **do not carry over**. If system audio silently goes quiet after a rebuild, re-grant Audio Recording for the fresh binary and fully restart the app before hunting for a code regression.

### Windows
WASAPI for capture (loopback for system audio). CUDA or Vulkan via Cargo features. Exclusive mode can conflict with other audio apps.

### Linux
ALSA/PulseAudio. Needs `cmake`, `llvm`, `libomp`. See [building_in_linux.md](docs/building_in_linux.md).

## Known constraints

- **No speaker diarization.** Transcripts aren't attributed to a speaker, so "the interviewer's question" is inferred from phrasing alone. There is no data-level way to tell the interviewer apart from you.
- **Live Question Detection costs one LLM call per pause in speech** while armed. It's debounced ~2.5s and guarded against overlapping calls, but it is a recurring cost — hence opt-in and off by default.
- **Auto-updater is disabled** in this fork pending a signing key.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the branch/PR workflow — feature branches cut from `devtest`, PRs target `devtest`, not `main`. [docs/architecture.md](docs/architecture.md) covers the design; [CLAUDE.md](CLAUDE.md) is a deeper architecture and conventions reference written for AI coding agents, and is worth reading even if you aren't using one.

## License

MIT — see [LICENSE.md](LICENSE.md).

Komakdast is a fork of [Meetily](https://github.com/Zackriya-Solutions/meeting-minutes) by Zackriya Solutions, used and redistributed under the MIT License. The original copyright notice is retained in [LICENSE.md](LICENSE.md). This project is not affiliated with or endorsed by Zackriya Solutions.
