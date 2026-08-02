#!/usr/bin/env python3
"""
Mock Interview Player (macOS `say`)

Speaks a scripted sequence of interviewer questions through the default
output device, with configurable pauses between lines, so Meetily's Ask /
Live Question Detection can be tested repeatably against a scenario file
instead of ad hoc manual testing. Meetily's system-audio capture taps
whatever the system is currently outputting, so no virtual audio device
(e.g. BlackHole) is needed - just start a Meetily recording, run this
script, and speak (or don't - the interviewer's side is enough on its own).

macOS only (uses the built-in `say` command).

Voice: uses your Mac's configured System Voice by default (no -v flag passed
to `say`), so it sounds like whatever you've already set in System Settings
-> Accessibility -> Spoken Content -> System Voice. Pass --voice, or a
per-scenario/per-line `voice:`, to override it for a specific run or line.

Usage:
    python mock_interview.py mock_interviews/rust-backend.yaml
    python mock_interview.py mock_interviews/rust-backend.yaml --voice "Ava (Premium)" --rate 190
    python mock_interview.py mock_interviews/rust-backend.yaml --dry-run
    python mock_interview.py mock_interviews/rust-backend.yaml --start-at 3
    python mock_interview.py mock_interviews/rust-backend.yaml --interactive
    python mock_interview.py mock_interviews/rust-backend.yaml --json
    python mock_interview.py --list-voices

--json prints the resolved lines (text/voice/rate/pause_after) as a JSON array
and exits without speaking - lets other tools (e.g. integration tests) treat
a scenario file as the source of truth instead of duplicating its content.

Interactive mode (--interactive / -i): after each line, instead of sleeping
for its pause_after, waits for you to press a key so you control pacing by
hand - Enter/n = next, b = back, r = repeat current line, a number = jump to
that line, q = quit.

Scenario file format (YAML):
    rate: 180                  # default words-per-minute
    pause_between: 3.0         # default seconds of silence after each line
    # voice: Ava (Premium)     # optional - overrides the System Voice default for the whole scenario

    lines:
      - text: "Can you tell me about your experience with async Rust?"
      - text: >
          A long question can be hard-wrapped with a folded block scalar (>)
          for readability in the source file - line breaks become spaces in
          the text that actually gets spoken.
        pause_after: 6.0        # per-line override of pause_between
        # voice: Tom (Enhanced) # optional per-line override of voice

    A pause needed *mid-question* (interviewer says an intro sentence, pauses,
    then asks the real question) is modeled as two separate `lines` entries
    with a short `pause_after` between them, not crammed into one `text`.

Dependencies:
    pip install pyyaml
"""

import argparse
import json
import subprocess
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Optional

import yaml

DEFAULT_RATE = 180
DEFAULT_PAUSE_AFTER = 3.0


@dataclass
class ScenarioLine:
    text: str
    voice: Optional[str]  # None = use the Mac's configured System Voice (no -v flag)
    rate: int
    pause_after: float


def load_scenario(path: Path, voice_override: Optional[str], rate_override: Optional[int]) -> list[ScenarioLine]:
    """Parse a scenario YAML file into a flat list of lines with defaults resolved."""
    with open(path, "r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}

    raw_lines = data.get("lines") or []
    if not raw_lines:
        raise ValueError(f"Scenario file has no 'lines': {path}")

    default_voice = voice_override or data.get("voice")  # None = System Voice default
    default_rate = rate_override or data.get("rate", DEFAULT_RATE)
    default_pause = data.get("pause_between", DEFAULT_PAUSE_AFTER)

    lines = []
    for i, raw in enumerate(raw_lines):
        if isinstance(raw, str):
            raw = {"text": raw}
        text = raw.get("text", "").strip()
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
    return f"[{index}/{total}] ({voice_label}, pause={line.pause_after}s) {line.text}"


def prompt_next_action(current: int, total: int):
    """Read one navigation command in interactive mode. Returns 'next', 'prev',
    'repeat', 'quit', or an int line number to jump to."""
    raw = input(f"  [{current}/{total}] Enter=next  b=back  r=repeat  <N>=jump  q=quit > ").strip().lower()

    if raw in ("", "n"):
        return "next"
    if raw == "b":
        return "prev"
    if raw == "r":
        return "repeat"
    if raw == "q":
        return "quit"
    if raw.isdigit():
        return int(raw)

    print(f"  Unrecognized input {raw!r} - treating as next")
    return "next"


def run_scenario(lines: list[ScenarioLine], start_at: int, dry_run: bool, interactive: bool) -> None:
    total = len(lines)
    index = max(start_at - 1, 0)  # 0-indexed cursor, so prev/repeat/jump can move it around

    while 0 <= index < total:
        line = lines[index]
        print(format_line(index + 1, total, line))

        if not dry_run:
            speak(line.text, line.voice, line.rate)

        if interactive:
            action = prompt_next_action(index + 1, total)
            if action == "quit":
                return
            elif action == "prev":
                index = max(index - 1, 0)
            elif action == "repeat":
                pass  # stay on the same line
            elif isinstance(action, int):
                index = max(0, min(action - 1, total - 1))
            else:  # "next"
                index += 1
        else:
            if not dry_run:
                time.sleep(line.pause_after)
            index += 1


def list_voices() -> None:
    subprocess.run(["say", "-v", "?"], check=True)


def print_json(lines: list[ScenarioLine]) -> None:
    print(json.dumps([asdict(line) for line in lines], indent=2))


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Speak a scripted mock-interview scenario through the default output device.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument("scenario", nargs="?", type=Path, help="Path to a scenario YAML file")
    parser.add_argument("--voice", help="Override the voice for every line (default: your Mac's System Voice)")
    parser.add_argument("--rate", type=int, help="Override the speech rate (words per minute) for every line")
    parser.add_argument("--dry-run", action="store_true", help="Print the scenario without speaking it")
    parser.add_argument("--start-at", type=int, default=1, help="Skip to this line number (1-indexed)")
    parser.add_argument(
        "--interactive", "-i", action="store_true",
        help="Manually step next/back/repeat/jump between lines instead of auto-timed pauses",
    )
    parser.add_argument("--list-voices", action="store_true", help="List installed `say` voices and exit")
    parser.add_argument("--json", action="store_true", help="Print resolved lines as JSON and exit, without speaking")
    args = parser.parse_args()

    if args.list_voices:
        list_voices()
        return 0

    if not args.scenario:
        parser.error("scenario file is required unless --list-voices is given")

    if not args.scenario.exists():
        print(f"Scenario file not found: {args.scenario}", file=sys.stderr)
        return 1

    lines = load_scenario(args.scenario, args.voice, args.rate)

    if args.json:
        print_json(lines)
        return 0

    run_scenario(lines, args.start_at, args.dry_run, args.interactive)
    return 0


if __name__ == "__main__":
    sys.exit(main())
