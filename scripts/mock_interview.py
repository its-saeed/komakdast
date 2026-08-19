#!/usr/bin/env python3
"""Play a repeatable mock interview through macOS's built-in ``say`` command.

Scenario files are YAML documents with a ``lines`` list. See
``scripts/mock_interviews/README.md`` for the full format and workflow.
"""

import argparse
import json
import os
import select
import shutil
import subprocess
import sys
import termios
import textwrap
import time
import tty
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterator, Optional

import yaml

DEFAULT_RATE = 180
DEFAULT_PAUSE_AFTER = 3.0


@dataclass
class ScenarioLine:
    text: str
    voice: Optional[str]
    rate: int
    pause_after: float


def load_scenario(path: Path, voice_override: Optional[str], rate_override: Optional[int]) -> list[ScenarioLine]:
    """Parse a scenario YAML file into a flat list of lines with defaults resolved."""
    with open(path, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}

    raw_lines = data.get("lines") or []
    if not raw_lines:
        raise ValueError(f"Scenario file has no 'lines': {path}")

    default_voice = voice_override or data.get("voice")
    default_rate = rate_override or data.get("rate", DEFAULT_RATE)
    default_pause = data.get("pause_between", DEFAULT_PAUSE_AFTER)

    lines = []
    for i, raw in enumerate(raw_lines):
        if isinstance(raw, str):
            raw = {"text": raw}
        if not isinstance(raw, dict):
            raise ValueError(f"Line {i + 1} in {path} must be text or a mapping")
        text = str(raw.get("text", "")).strip()
        if not text:
            raise ValueError(f"Line {i + 1} in {path} has no text")

        lines.append(ScenarioLine(
            text=text,
            voice=voice_override or raw.get("voice", default_voice),
            rate=rate_override or raw.get("rate", default_rate),
            pause_after=raw.get("pause_after", default_pause),
        ))

    return lines


def speak(text: str, voice: Optional[str], rate: int) -> None:
    command = ["say", "-r", str(rate)]
    if voice:
        command += ["-v", voice]
    command.append(text)
    subprocess.run(command, check=True)


def format_line(index: int, total: int, line: ScenarioLine) -> str:
    voice_label = line.voice or "System Voice"
    return f"[{index}/{total}] ({voice_label}, {line.rate} wpm, pause={line.pause_after:g}s) {line.text}"


class TerminalUI:
    """Small ANSI UI with a readable fallback when stdout is redirected."""

    RESET = "\033[0m"
    BOLD = "\033[1m"
    DIM = "\033[2m"
    CYAN = "\033[38;5;44m"
    BLUE = "\033[38;5;75m"
    GREEN = "\033[38;5;114m"
    AMBER = "\033[38;5;215m"
    MUTED = "\033[38;5;244m"

    def __init__(self, scenario: Path, interactive: bool, dry_run: bool):
        self.scenario = scenario
        self.interactive = interactive
        self.dry_run = dry_run
        self.enabled = (
            sys.stdout.isatty()
            and os.environ.get("TERM") != "dumb"
            and "NO_COLOR" not in os.environ
            and (not dry_run or interactive)
        )

    @contextmanager
    def session(self) -> Iterator[None]:
        if self.enabled:
            print("\033[?25l", end="", flush=True)
        try:
            yield
        finally:
            if self.enabled:
                print(f"\033[?25h{self.RESET}", end="", flush=True)

    def render(
        self,
        lines: list[ScenarioLine],
        index: int,
        state: str,
        countdown: Optional[float] = None,
        jump_buffer: str = "",
    ) -> None:
        if not self.enabled:
            if state == "speaking":
                print(format_line(index + 1, len(lines), lines[index]), flush=True)
            return

        width = max(48, min(shutil.get_terminal_size((88, 24)).columns, 104))
        inner = width - 4
        line = lines[index]
        completed = index + 1 if state in ("ready", "waiting", "complete") else index
        progress_width = max(12, min(32, inner - 26))
        filled = round(progress_width * completed / len(lines))
        progress = f"{self.CYAN}{'━' * filled}{self.MUTED}{'─' * (progress_width - filled)}{self.RESET}"

        mode = "DRY RUN" if self.dry_run else "MANUAL" if self.interactive else "AUTO"
        state_style = {
            "speaking": (self.GREEN, "● SPEAKING"),
            "ready": (self.CYAN, "● READY"),
            "waiting": (self.AMBER, "● NEXT UP"),
            "complete": (self.GREEN, "✓ COMPLETE"),
        }.get(state, (self.MUTED, state.upper()))

        output = ["\033[2J\033[H"]
        output.append(f"  {self.BOLD}{self.CYAN}KOMAKDAST{self.RESET}  {self.MUTED}/ MOCK INTERVIEW{self.RESET}")
        output.append(f"  {self.BOLD}{self.scenario.stem.replace('-', ' ').title()}{self.RESET}")
        output.append("")
        output.append(f"  {progress}  {self.BOLD}{index + 1:02d}/{len(lines):02d}{self.RESET}   {self.DIM}{mode}{self.RESET}")
        output.append("")
        output.append(self._rule(width, f"QUESTION {index + 1:02d}"))
        output.append("")
        for wrapped in textwrap.wrap(line.text, width=inner - 2) or [""]:
            output.append(f"  {self.BOLD}{wrapped}{self.RESET}")
        output.append("")
        voice = line.voice or "System Voice"
        if width >= 72:
            output.append(
                f"  {self.MUTED}VOICE{self.RESET}  {voice}    "
                f"{self.MUTED}RATE{self.RESET}  {line.rate} wpm    "
                f"{self.MUTED}PAUSE{self.RESET}  {line.pause_after:g}s"
            )
        else:
            output.append(f"  {self.MUTED}VOICE{self.RESET}  {voice}")
            output.append(f"  {self.MUTED}RATE{self.RESET}   {line.rate} wpm   {self.MUTED}PAUSE{self.RESET}  {line.pause_after:g}s")
        output.append("")
        output.append(self._rule(width))

        color, label = state_style
        status = f"  {color}{self.BOLD}{label}{self.RESET}"
        if countdown is not None:
            status += f"  {self.MUTED}advancing in{self.RESET} {self.BOLD}{countdown:0.1f}s{self.RESET}"
        if jump_buffer:
            status += f"  {self.AMBER}jump to: {jump_buffer}…{self.RESET}"
        output.extend(["", status, ""])

        if self.interactive:
            if width >= 72:
                output.append(
                    f"  {self.BOLD}space/enter{self.RESET} next   {self.BOLD}←/b{self.RESET} back   "
                    f"{self.BOLD}r{self.RESET} replay   {self.BOLD}1–9{self.RESET} jump   {self.BOLD}q{self.RESET} quit"
                )
            else:
                output.append(f"  {self.BOLD}space{self.RESET} next  {self.BOLD}b{self.RESET} back  {self.BOLD}r{self.RESET} replay")
                output.append(f"  {self.BOLD}number{self.RESET} jump  {self.BOLD}q{self.RESET} quit")
        elif state != "complete":
            output.append(f"  {self.MUTED}Ctrl+C to stop playback{self.RESET}")

        if index + 1 < len(lines):
            preview = textwrap.shorten(lines[index + 1].text, width=max(20, inner - 12), placeholder="…")
            output.extend(["", f"  {self.MUTED}NEXT  {preview}{self.RESET}"])

        print("\n".join(output), end="", flush=True)

    def finish(self, lines: list[ScenarioLine], index: int, stopped: bool = False) -> None:
        if not self.enabled:
            return
        self.render(lines, min(index, len(lines) - 1), "complete")
        message = "Session stopped" if stopped else f"Completed {len(lines)} questions"
        print(f"\n\n  {self.GREEN}{self.BOLD}{message}.{self.RESET}\n", flush=True)

    def _rule(self, width: int, label: str = "") -> str:
        if label:
            suffix = max(1, width - len(label) - 5)
            return f"  {self.MUTED}── {label} {'─' * suffix}{self.RESET}"
        return f"  {self.MUTED}{'─' * (width - 2)}{self.RESET}"


def read_key(timeout: Optional[float] = None) -> Optional[str]:
    """Read a key immediately, including common arrow-key escape sequences."""
    fd = sys.stdin.fileno()
    old_settings = termios.tcgetattr(fd)
    try:
        tty.setraw(fd)
        readable, _, _ = select.select([fd], [], [], timeout)
        if not readable:
            return None
        key = os.read(fd, 1).decode(errors="ignore")
        if key == "\x1b":
            while select.select([fd], [], [], 0.01)[0]:
                key += os.read(fd, 1).decode(errors="ignore")
        return key
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, old_settings)


def prompt_next_action(ui: TerminalUI, lines: list[ScenarioLine], current: int):
    """Read a single-key navigation command, with multi-digit jump support."""
    if not ui.enabled or not sys.stdin.isatty():
        raw = input("Enter=next  b=back  r=repeat  <N>=jump  q=quit > ").strip().lower()
        return int(raw) if raw.isdigit() else {"": "next", "n": "next", "b": "prev", "r": "repeat", "q": "quit"}.get(raw, "next")

    digits = ""
    while True:
        ui.render(lines, current - 1, "ready", jump_buffer=digits)
        key = read_key(0.8 if digits else None)
        if key is None and digits:
            return int(digits)
        if key in ("\r", "\n", " ", "n", "\x1b[C"):
            return int(digits) if digits else "next"
        if key in ("b", "\x1b[D"):
            return "prev"
        if key == "r":
            return "repeat"
        if key in ("q", "\x03"):
            return "quit"
        if key and key.isdigit():
            digits = (digits + key)[:3]
        elif key in ("\x7f", "\b"):
            digits = digits[:-1]


def wait_with_countdown(ui: TerminalUI, lines: list[ScenarioLine], index: int, seconds: float) -> None:
    deadline = time.monotonic() + seconds
    while True:
        remaining = max(0.0, deadline - time.monotonic())
        ui.render(lines, index, "waiting", countdown=remaining)
        if remaining <= 0:
            return
        time.sleep(min(0.1, remaining))


def run_scenario(
    lines: list[ScenarioLine], start_at: int, dry_run: bool, interactive: bool, scenario: Optional[Path] = None
) -> None:
    total = len(lines)
    index = max(0, min(start_at - 1, total - 1))
    ui = TerminalUI(scenario or Path("scenario"), interactive, dry_run)
    stopped = False

    with ui.session():
        try:
            while 0 <= index < total:
                line = lines[index]
                ui.render(lines, index, "speaking")
                if not dry_run:
                    speak(line.text, line.voice, line.rate)

                if interactive:
                    action = prompt_next_action(ui, lines, index + 1)
                    if action == "quit":
                        stopped = True
                        break
                    if action == "prev":
                        index = max(index - 1, 0)
                    elif action == "repeat":
                        continue
                    elif isinstance(action, int):
                        index = max(0, min(action - 1, total - 1))
                    else:
                        index += 1
                else:
                    if not dry_run and index + 1 < total:
                        wait_with_countdown(ui, lines, index, line.pause_after)
                    index += 1
        except KeyboardInterrupt:
            stopped = True
        finally:
            ui.finish(lines, index, stopped)


def list_voices() -> None:
    subprocess.run(["say", "-v", "?"], check=True)


def print_json(lines: list[ScenarioLine]) -> None:
    print(json.dumps([asdict(line) for line in lines], indent=2))


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Play a scripted mock interview through macOS's default output device.",
    )
    parser.add_argument("scenario", nargs="?", type=Path, help="Path to a scenario YAML file")
    parser.add_argument("--voice", help="Override the voice for every line")
    parser.add_argument("--rate", type=int, help="Override the speech rate in words per minute")
    parser.add_argument("--dry-run", action="store_true", help="Preview the scenario without speaking")
    parser.add_argument("--start-at", type=int, default=1, help="Start at this line number (1-indexed)")
    parser.add_argument("--interactive", "-i", action="store_true", help="Control playback with single-key commands")
    parser.add_argument("--list-voices", action="store_true", help="List installed macOS voices and exit")
    parser.add_argument("--json", action="store_true", help="Print resolved lines as JSON and exit")
    args = parser.parse_args()

    if args.list_voices:
        list_voices()
        return 0
    if not args.scenario:
        parser.error("scenario file is required unless --list-voices is given")
    if not args.scenario.exists():
        parser.error(f"scenario file not found: {args.scenario}")
    if args.start_at < 1:
        parser.error("--start-at must be 1 or greater")
    if args.rate is not None and args.rate <= 0:
        parser.error("--rate must be greater than 0")

    try:
        lines = load_scenario(args.scenario, args.voice, args.rate)
    except (OSError, ValueError, yaml.YAMLError) as error:
        parser.error(str(error))

    if args.start_at > len(lines):
        parser.error(f"--start-at must be between 1 and {len(lines)}")
    if args.json:
        print_json(lines)
        return 0

    run_scenario(lines, args.start_at, args.dry_run, args.interactive, args.scenario)
    return 0


if __name__ == "__main__":
    sys.exit(main())
