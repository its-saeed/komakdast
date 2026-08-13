# Interview Answer Quality — Design

Date: 2026-08-13
Status: Approved for planning

## Problem

An audit of the interview-answer context pipeline (`frontend/src-tauri/src/summary/interview_commands.rs` + the frontend context-building in `frontend/src/contexts/TranscriptContext.tsx`) surfaced two categories of real issues:

1. **Answer-instruction quality gaps**, all in the shared `DEFAULT_ANSWER_PROMPT_TEMPLATE` and the extraction prompt constants:
   - Multi-part questions can be correctly grouped by extraction and still get an incomplete answer — nothing instructs the model to address every part of a question it's already been given.
   - The current tone guidance ("speaking at a whiteboard") reads as too casual/not senior enough, while the mandatory section-heading structure for coding answers reads as too rigid/textbook — a genuine tension, not two unrelated complaints.
   - Code samples are gated entirely on whether a question is framed as "write a function" — conceptual/comparison questions (`let` vs `const`, closures, async/await) get no code even when a short snippet would communicate faster than prose.

2. **Two correctness bugs** in `summarize_interview_so_far` (the interview checkpoint command), found while auditing truncation strategy across the whole pipeline:
   - Its transcript truncation keeps the **oldest** 24,000 characters and drops everything after — the only place in the codebase that truncates by dropping the tail instead of the head, and it's operating on already-partially-compressed input (`buildEffectiveTranscriptText()` = rolling summary + raw recent tail), so this risks losing the freshest, uncompressed part of the conversation on a long interview.
   - Its `previous_questions` list grows unboundedly across a session with no cap, unlike every other question list in the codebase (detected-question history caps at 12).

## Scope

**In scope:**
- Multi-part question completeness (both the extraction/grouping self-check and a new answer-side completeness directive).
- Tone and structure rebalance (senior-engineer voice, adaptive structure instead of a fixed heading formula).
- Code samples unlocked for any question type where a snippet communicates faster than prose, not just literal "write a function" requests.
- The two `summarize_interview_so_far` bugs: truncation direction and unbounded question-history growth.

**Explicitly out of scope** (real findings from the same audit, deferred to a separate follow-up):
- Prompt caching (no `cache_control` used anywhere in the codebase today — a genuine cost/latency win, but orthogonal to answer *quality*).
- `fetch_repo_context` re-shelling out to `codebase-memory-mcp` on every call with no caching/dedup.
- Session context being duplicated (untruncated in the system prompt, truncated again in the user prompt).
- Giving the model on-demand, tool-based context retrieval instead of eager truncation — a much bigger architectural change; no tool-use mechanism exists anywhere in this app's LLM client today.

## Section A: Bug fixes in `summarize_interview_so_far`

**Truncation direction.** `MAX_CHECKPOINT_TRANSCRIPT_CHARS = 24_000` (`interview_commands.rs:29`) is currently applied via `.chars().take(N)` — a head-take that keeps the beginning of the transcript and silently drops the end. Every other transcript-truncating command in this file (`ask_interview_question`, `answer_specific_question_internal`, `extract_interview_questions`, `extract_and_answer_interview_question`) does the opposite: a char-boundary-safe tail-take that keeps the most recent text. Fix: bring the checkpoint command's truncation in line with that same tail-take pattern, so a long interview's checkpoint always reflects what was most recently said rather than losing it.

**Unbounded `previous_questions`.** The frontend's `checkpointQuestionHistoryRef` (`TranscriptContext.tsx:118-125`) accumulates every checkpoint's questions with no cap, and the Rust side joins the full list into the system prompt with no length or count limit (`interview_commands.rs:640-656`). Fix: cap it at the same 12 entries already used for detected-question history (`MAX_QUESTION_HISTORY`, `TranscriptContext.tsx:73`) — keep only the most recent 12, drop older ones as new ones arrive. Enforce the cap on the frontend, at the point `checkpointQuestionHistoryRef` is appended to — matching how `MAX_QUESTION_HISTORY` is already enforced frontend-side for detected-question history, rather than adding a second, backend-side enforcement point for the same kind of list.

## Section B: Multi-part question hardening

**Extraction/grouping self-check.** The existing grouping logic in `EXTRACT_QUESTIONS_JSON_INSTRUCTIONS` and `EXTRACT_AND_ANSWER_JSON_INSTRUCTIONS` (timestamp-based combination of nearby follow-ups into one item, with a worked example) is already solid and is not being rewritten. Add one completeness-pass sentence to each, near the end of the instruction:

> "Before finalizing, re-read the transcript window once more end-to-end and confirm every distinct question the interviewer actually asked is accounted for by some item — including a follow-up that arrives a beat after what looked like a completed question."

**Answer-side completeness directive.** Nothing today tells the model to address every part of an already-correctly-grouped multi-part question. Add a new paragraph to `DEFAULT_ANSWER_PROMPT_TEMPLATE`, immediately after the existing "trust the displayed question as authoritative" guidance (this belongs in the template/system-prompt, which shapes what the model plans to cover — not in the JSON-output-format contract appended after it, which only governs response shape):

> "If the question has more than one distinct part — asked in one breath or reconstructed from several nearby follow-ups — treat every part as a required sub-goal. Address each one explicitly, in the order asked, before moving to trade-offs or follow-ups. A shorter, correct answer to every part beats a deep answer to only the first."

## Section C: Tone, adaptive structure, and code samples

**Tone rewrite.** Replace: *"Write like a strong engineer speaking at a whiteboard: first person, plain words, short sentences, and natural contractions."* — this is the source of the "too casual" complaint. New wording:

> "Write the way a senior engineer explains something to a capable colleague: precise and confident, first person, plain words, short sentences, contractions where they read naturally. Never hedge on something you're sure of, and never pad with a casual aside that doesn't carry information."

**Structure becomes adaptive, not a fixed formula.** Add a new directive before the coding/non-coding branch split:

> "Match the answer's shape to the question's actual weight. A quick factual or comparison question gets a direct, natural answer — a paragraph or two, no headings — the way a senior engineer would actually reply. Reach for the structured sections below only when the question is substantial enough to need them (a real coding problem, a system design, a multi-step decision); structure earns its place, it isn't applied by default."

Also add one line to the coding branch: for a trivial question (a one-liner, a well-known idiom), a sentence or two plus a short snippet is the complete answer — skip the headings entirely rather than forcing `## Say this first` on something that doesn't need it.

**Code samples unlocked for any question type.** Confirmed scope after discussion: gated on "would a snippet communicate faster than prose," not on whether the question is literally framed as an implementation request — but bounded, not a blanket "always add code" rule. Add a bullet to the non-coding branch:

> "Include a short code snippet whenever it communicates faster than prose — a comparison (`let` vs `const`), a concept like closures, a pattern, an API's behavior — even though this isn't a 'write a function' problem. Keep it to the minimum lines that make the point; skip the `## Implementation` heading and its surrounding scaffolding unless the snippet is substantial enough to need one."

This does not apply to behavioral or open-ended questions, which remain prose-only under the existing non-coding guidance.

## Testing

No automated test suite covers prompt *content* quality in this codebase (the existing Rust unit tests cover placeholder substitution and truncation math, not answer quality) — this is consistent with the repo's existing convention of manual verification for prompt-tuning changes. Verification plan:
- Rust unit tests for the two bug fixes: truncation direction (tail-take keeps the most recent N chars, char-boundary-safe) and the `previous_questions` cap (keeps only the most recent 12).
- Manual verification using the existing `scripts/mock_interview.py` scenarios, particularly `scripts/mock_interviews/event-streaming-followup.yaml` (built specifically around multi-part question clusters and a deliberate non-merge case) and `scripts/mock_interviews/rust-backend.yaml` (has existing multi-part and non-coding-question coverage) — run both, and confirm:
  - Every part of each multi-part question gets addressed, not just the first.
  - Coding answers for trivial questions skip the heading scaffolding; substantial ones still use it.
  - A conceptual/comparison question (not a literal coding-problem prompt) gets a short code sample when appropriate, and a behavioral question does not.
  - Tone reads as senior-engineer-precise rather than casual or textbook-rigid, on a spot-check basis (this is a judgment call, not a pass/fail assertion).

## Out of Scope

- Prompt caching (`cache_control`) on any LLM call.
- Caching/deduping `fetch_repo_context`'s subprocess calls.
- De-duplicating session-context injection (currently sent untruncated in the system prompt and truncated again in the user prompt).
- Tool-based on-demand context retrieval (the model requesting more context mid-answer) — no tool-use mechanism exists anywhere in this app's LLM client today; a much larger architectural change than this design's scope.
