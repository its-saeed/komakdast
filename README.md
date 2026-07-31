<div align="center">
    <h1>
        <img src="docs/Meetily-6.png" width="80" style="border-radius: 10px;" />
        <br>
        Meetily — AI Interview Copilot
    </h1>
    <a href="https://github.com/Zackriya-Solutions/meeting-minutes/releases"><img src="https://img.shields.io/badge/License-MIT-blue" alt="License"></a>
    <a href="https://github.com/Zackriya-Solutions/meeting-minutes/releases"><img src="https://img.shields.io/badge/Supported_OS-macOS,_Windows-white" alt="Supported OS"></a>
</div>

---

Meetily is a desktop app (Tauri + Rust) that sits with you during a live interview. It transcribes both sides of the conversation — your microphone and the interviewer's system audio — in real time, entirely on-device, using local Whisper or Parakeet models. No audio or transcript ever leaves your machine.

When you need help answering, it can:

- **Ask** — find and answer the interviewer's most recent question, searching the whole transcript so far.
- **Live Question Detection** (opt-in) — surface distinct questions as they're asked, so you can click one for a direct answer instead of waiting.
- **Screenshot Q&A** — capture a shared code editor or slide and get the question shown in it answered directly.
- **Repo-aware answers** (optional) — detects a repo URL on your clipboard, indexes it locally, and uses that code as context for take-home/live-coding questions.

Only the specific text needed to generate an answer is ever sent out, and only to whichever LLM provider you configure (Ollama, a bundled local model, Claude, Groq, OpenRouter, or your own OpenAI-compatible endpoint) — everything else stays local.

## Installation

- **Windows**: download `x64-setup.exe` from [Releases](https://github.com/Zackriya-Solutions/meeting-minutes/releases/latest) and run it.
- **macOS**: download the `.dmg` from [Releases](https://github.com/Zackriya-Solutions/meeting-minutes/releases/latest), then drag Meetily into Applications.
- **Linux**: build from source — see [Building on Linux](docs/building_in_linux.md) / [BUILDING.md](docs/BUILDING.md).

```bash
git clone https://github.com/Zackriya-Solutions/meeting-minutes
cd meeting-minutes/frontend
pnpm install
./build-gpu.sh
```

## Developing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the branch/PR workflow, [docs/architecture.md](docs/architecture.md) for how it's put together, and [CLAUDE.md](CLAUDE.md) for a deeper architecture/conventions reference if you're working on the codebase with an AI coding agent.

To test Ask/Live Question Detection without a real interviewer, `scripts/mock_interview.py` plays a scripted scenario (`python scripts/mock_interview.py scripts/mock_interviews/rust-backend.yaml`) through your speakers on a timer or step-by-step - see [scripts/mock_interviews/README.md](scripts/mock_interviews/README.md).

## License

MIT.
