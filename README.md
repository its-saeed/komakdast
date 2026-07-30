<div align="center" style="border-bottom: none">
    <h1>
        <img src="docs/Meetily-6.png" style="border-radius: 10px;" />
        <br>
        Privacy-First AI Interview Copilot
    </h1>
    <a href="https://trendshift.io/repositories/21958" target="_blank"><img src="https://trendshift.io/api/badge/repositories/21958" alt="Zackriya-Solutions%2Fmeetily | Trendshift" style="width: 250px; height: 55px;" width="250" height="55"/></a>
    <br>
    <br>
    <a href="https://github.com/Zackriya-Solutions/meeting-minutes/releases/"><img src="https://img.shields.io/badge/Pre_Release-Link-brightgreen" alt="Pre-Release"></a>
    <a href="https://github.com/Zackriya-Solutions/meeting-minutes/releases"><img alt="GitHub Repo stars" src="https://img.shields.io/github/stars/zackriya-solutions/meeting-minutes?style=flat">
</a>
 <a href="https://github.com/Zackriya-Solutions/meeting-minutes/releases"> <img alt="GitHub Downloads (all assets, all releases)" src="https://img.shields.io/github/downloads/zackriya-solutions/meeting-minutes/total?style=plastic"> </a>
    <a href="https://github.com/Zackriya-Solutions/meeting-minutes/releases"><img src="https://img.shields.io/badge/License-MIT-blue" alt="License"></a>
    <a href="https://github.com/Zackriya-Solutions/meeting-minutes/releases"><img src="https://img.shields.io/badge/Supported_OS-macOS,_Windows-white" alt="Supported OS"></a>
    <a href="https://github.com/Zackriya-Solutions/meeting-minutes/releases"><img alt="GitHub Tag" src="https://img.shields.io/github/v/tag/zackriya-solutions/meeting-minutes?include_prereleases&color=yellow">
</a>
    <br>
    <h3>
    <br>
    Open Source • Privacy-First • Runs Entirely On Your Machine
    </h3>
    <p align="center">
    Get latest <a href="https://www.zackriya.com/meetily-subscribe/"><b>Product updates</b></a> <br><br>
    <a href="https://meetily.ai"><b>Website</b></a> •
    <a href="https://www.linkedin.com/company/106363062/"><b>LinkedIn</b></a> •
    <a href="https://discord.gg/crRymMQBFH"><b>Meetily Discord</b></a> •
    <a href="https://discord.com/invite/vCFJvN4BwJ"><b>Privacy-First AI</b></a> •
    <a href="https://www.reddit.com/r/meetily/"><b>Reddit</b></a>
</p>
    <p align="center">

Meetily is a privacy-first AI copilot for live interviews. It listens to a conversation (your microphone plus the other side's system audio), transcribes it in real time entirely on-device, and helps you respond: get a direct answer to the interviewer's last question, watch distinct questions get detected live so you can click straight to an answer, or point it at a screenshot of a coding editor or slide to answer what's shown. Nothing but the LLM-answer request ever leaves your machine, and only to whichever provider you choose to configure.

</p>

<p align="center">
    <img src="docs/meetily_demo.gif" width="650" alt="Meetily Demo" />
    <br>
    <a href="https://youtu.be/6FnhSC_eSz8">View full Demo Video</a>
</p>

</div>

---

<details>
<summary>Table of Contents</summary>

- [Introduction](#introduction)
- [Why Meetily?](#why-meetily)
- [Features](#features)
- [Installation](#installation)
- [Key Features in Action](#key-features-in-action)
- [System Architecture](#system-architecture)
- [For Developers](#for-developers)
- [Contributing](#contributing)
- [License](#license)

</details>

## Introduction

Meetily runs entirely on your local machine as a desktop app. Start an interview session, and it transcribes both sides of the conversation in real time using local speech-to-text models — no audio or transcript ever has to touch a cloud server. When you need help responding, it can search the transcript for the interviewer's last question, proactively surface questions as they're asked so you can answer them with one click, or read a question straight off your screen via screenshot. All of this happens with full control over which (if any) external LLM provider generates the actual answers.

## Why Meetily?

- **Privacy First:** Audio capture and transcription happen entirely on-device; only the specific text needed for an answer is sent to an LLM, and only to the provider you configure (including fully local options via Ollama).
- **Built for real interviews:** Designed around how technical interviews actually go — a live back-and-forth where you need a fast, precise answer to *the question just asked*, not a generic recap after the fact.
- **Cost-Effective:** Uses open-source local transcription models instead of a per-minute cloud transcription API.
- **Flexible:** Works offline for capture and transcription; bring your own LLM provider (or none) for answers.
- **Customizable:** Self-host, configure named role/persona presets per interview type, and modify the app for your own workflow.

<details>
<summary>The Privacy Problem</summary>

Cloud-based meeting and interview tools create real privacy and compliance risk:

- **$4.4M average cost per data breach** (IBM 2024)
- **€5.88 billion in GDPR fines** issued by 2025
- **400+ unlawful recording cases** filed in California this year

Sensitive interview conversations — compensation discussions, proprietary take-home problems, confidential company context — shouldn't have to live on a server you don't control.

**Meetily solves this:** local capture and transcription, full control over whether (and to whom) any text is sent for an answer, and zero vendor lock-in.

</details>

## Features

- **Local-first capture & transcription:** Both microphone and system audio (the interviewer's side) are transcribed live using local Whisper or Parakeet models — no cloud transcription dependency.
- **Named roles / persona presets:** Define reusable interview personas (e.g. "Rust Backend Interview") with a role description, selected once per session via the New Interview setup flow, that shapes how questions get answered.
- **Ask:** On demand, re-scans the whole transcript so far and answers the interviewer's most recent question.
- **Live Question Detection (opt-in):** Continuously detects distinct questions as they're spoken and lists them as you go — click one to get a precise, direct answer to *that* question, instead of relying on whatever was said most recently. Off by default since it makes a recurring background LLM call while armed.
- **Screenshot Q&A:** Capture a window or screen (e.g. a shared code editor or slide) and get the question shown in it extracted and answered directly.
- **Repo-aware answers (optional):** Detects a repository URL copied to your clipboard, clones and indexes it locally, and can use that code context to sharpen Ask/detection answers for take-home or live-coding interviews.
- **Rolling transcript summarization:** Long interviews get folded into a background rolling summary so answer context stays bounded instead of relying on blind truncation.
- **Post-interview summary:** Generate a structured summary of the interview afterward, same as a traditional meeting-notes tool.
- **Flexible AI Provider Support:** Choose Ollama (local), Claude, Groq, OpenRouter, or your own OpenAI-compatible endpoint for answer/summary generation — independently configurable per feature.
- **GPU Acceleration:** Metal/CoreML on macOS, CUDA/Vulkan on Windows and Linux, automatic at build time.
- **Multi-Platform, Open Source:** macOS, Windows, and Linux; free and open source.

## Installation

### 🪟 **Windows**

1. Download the latest `x64-setup.exe` from [Releases](https://github.com/Zackriya-Solutions/meeting-minutes/releases/latest)
2. Run the installer

### 🍎 **macOS**

1. Download `meetily_0.4.0_aarch64.dmg` from [Releases](https://github.com/Zackriya-Solutions/meeting-minutes/releases/latest)
2. Open the downloaded `.dmg` file
3. Drag **Meetily** to your Applications folder
4. Open **Meetily** from Applications folder

### 🐧 **Linux**

Build from source following our detailed guides:

- [Building on Linux](docs/building_in_linux.md)
- [General Build Instructions](docs/BUILDING.md)

**Quick start:**

```bash
git clone https://github.com/Zackriya-Solutions/meeting-minutes
cd meeting-minutes/frontend
pnpm install
./build-gpu.sh
```

## Key Features in Action

### 🎯 Local Transcription

Transcribe both sides of an interview entirely on your device using **Whisper** or **Parakeet** models. No cloud transcription required.

<p align="center">
    <img src="docs/home.png" width="650" style="border-radius: 10px;" alt="Meetily Demo" />
</p>

### 💬 Ask, Live Question Detection & Screenshot Q&A

Get a direct answer to the interviewer's last question on demand (**Ask**), let the app surface distinct questions as they're asked so you can click straight to an answer (**Live Question Detection**, opt-in), or point a screenshot at a question shown on screen (**Screenshot Q&A**) — each answer is generated by whichever LLM provider you've configured and appears inline alongside the transcript.

### 🤖 Post-Interview Summary

Generate a structured summary once the interview wraps up, with your choice of AI provider. **Ollama** (local) is recommended, with support for Claude, Groq, OpenRouter, and OpenAI.

<p align="center">
    <img src="docs/summary.png" width="650" style="border-radius: 10px;" alt="Summary generation" />
</p>

<p align="center">
    <img src="docs/editor1.png" width="650" style="border-radius: 10px;" alt="Editor Summary generation" />
</p>

### 🔒 Privacy-First Design

All data stays on your machine. Transcription models, recordings, transcripts, and any locally-indexed repo context are stored locally.

<p align="center">
    <img src="docs/settings.png" width="650" style="border-radius: 10px;" alt="Local Transcription and storage" />
</p>

### 🌐 Custom OpenAI Endpoint Support

Use your own OpenAI-compatible endpoint for answers and summaries — independently configurable for Ask, Live Question Detection, screenshot Q&A, and post-interview summary. Perfect for organizations with custom AI infrastructure or preferred providers.

<p align="center">
    <img src="docs/custom.png" width="650" style="border-radius: 10px;" alt="Custom OpenAI Endpoint Configuration" />
</p>

### 🎙️ Professional Audio Mixing

Capture microphone and system audio simultaneously with intelligent ducking and clipping prevention.

<p align="center">
    <img src="docs/audio.png" width="650" style="border-radius: 10px;" alt="Device selection" />
</p>

### ⚡ GPU Acceleration

Built-in support for hardware acceleration across platforms:

- **macOS**: Apple Silicon (Metal) + CoreML
- **Windows/Linux**: NVIDIA (CUDA), AMD/Intel (Vulkan)

Automatically enabled at build time - no configuration needed.

## System Architecture

Meetily is a single, self-contained application built with [Tauri](https://tauri.app/). It uses a Rust-based backend to handle all the core logic, and a Next.js frontend for the user interface.

For more details, see the [Architecture documentation](docs/architecture.md).

## For Developers

If you want to contribute to Meetily or build it from source, you'll need to have Rust and Node.js installed. For detailed build instructions, please see the [Building from Source guide](docs/BUILDING.md). If you're working on the codebase with an AI coding agent, [CLAUDE.md](CLAUDE.md) documents the current architecture and conventions in depth.

## Contributing

We welcome contributions from the community! If you have any questions or suggestions, please open an issue or submit a pull request. Please follow the established project structure and guidelines. For more details, refer to the [CONTRIBUTING.md](CONTRIBUTING.md) file.

Thanks for all the contributions. Our community is what makes this project possible.

## License

MIT License - Feel free to use this project for your own purposes.

## Acknowledgments

- We borrowed some code from [Whisper.cpp](https://github.com/ggerganov/whisper.cpp).
- We borrowed some code from [Screenpipe](https://github.com/mediar-ai/screenpipe).
- We borrowed some code from [transcribe-rs](https://crates.io/crates/transcribe-rs).
- Thanks to **NVIDIA** for developing the **Parakeet** model.
- Thanks to [istupakov](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx) for providing the **ONNX conversion** of the Parakeet model.

## Star History

[![Star History Chart](https://api.star-history.com/chart?repos=Zackriya-Solutions/meetily&type=date&legend=top-left)](https://www.star-history.com/?repos=Zackriya-Solutions%2Fmeetily&type=date&legend=bottom-right)
