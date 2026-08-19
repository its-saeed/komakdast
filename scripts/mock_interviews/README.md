# Mock Interview Scenarios

Scenario files for `scripts/mock_interview.py`, used to test Komakdast's Ask / Live Question
Detection against a repeatable "someone asking interview questions" source, without a real
second person. Komakdast's system-audio capture taps whatever the system is currently
outputting, so no virtual audio device is needed - the script just speaks through the default
output device via macOS's built-in `say`.

## Format

```yaml
rate: 180                  # default words-per-minute
pause_between: 3.0         # default seconds of silence after each line
# voice: Ava (Premium)     # optional - overrides your Mac's System Voice for the whole scenario

lines:
  - text: "A short question can be a plain quoted string."
  - text: >
      A long question is easier to write and read as a folded block scalar -
      line breaks in the source file become spaces in the spoken text, so it
      can be hard-wrapped here but is still spoken as one continuous line.
    pause_after: 6.0        # optional, overrides pause_between for this line
    # voice: Tom (Enhanced) # optional, overrides voice for this line
```

`lines[].text` is the only required field. A pause needed *mid-question* (an intro sentence,
a pause, then the real question) is two separate `lines` entries with a short `pause_after`
between them, not one `text` field.

Voice: by default, no `voice` is passed to `say`, so it uses your Mac's configured System
Voice (System Settings -> Accessibility -> Spoken Content -> System Voice). Set `voice:` at
the scenario or line level, or pass `--voice`, to override it. List installed voices with
`python mock_interview.py --list-voices`.

## Workflow

1. Start a Komakdast recording.
2. Run `python mock_interview.py mock_interviews/<scenario>.yaml` from another terminal.
3. Once it's done (or at any point during it), click "Extract Questions" and check what got
   detected - especially whether related, closely-spaced questions were combined into one
   item rather than split apart (see `system-design-cache.yaml` for a scenario built to
   exercise that).
4. Stop the recording and review the results.

By default lines auto-advance after their `pause_after`. In a terminal, the player shows the
active question, voice and timing settings, overall progress, the next-question preview, and a
live pause countdown. Pass `--interactive`/`-i` to control pacing by hand with single-key input:
Space/Enter/Right Arrow = next, `b`/Left Arrow = back, `r` = replay, a line number = jump, and
`q` = quit. Multi-digit line numbers are accepted automatically after a short pause. The UI
falls back to plain line-by-line output when its output is redirected or `NO_COLOR` is set.

The script is standalone - it doesn't control Komakdast directly, just plays audio for it to
pick up.
