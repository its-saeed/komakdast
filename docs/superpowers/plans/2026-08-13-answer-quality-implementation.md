# Interview Answer Quality Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix two real correctness bugs in the interview checkpoint command, and rewrite the interview-answer prompt templates so multi-part questions are never dropped, the answer's tone reads as a senior engineer rather than casual/textbook-rigid, and code samples appear for any question type where they clarify faster than prose.

**Architecture:** No new commands, no new data flow — this is entirely edits to constant prompt strings and one small truncation-direction bug in `frontend/src-tauri/src/summary/interview_commands.rs`, plus a one-line cap fix in `frontend/src/contexts/TranscriptContext.tsx`. `DEFAULT_ANSWER_PROMPT_TEMPLATE` is shared by `ask_interview_question`, `answer_specific_question_internal` (detected-question answers), and `extract_and_answer_interview_question`'s `answer_guidance` render — editing it once propagates the tone/structure/code-sample/multi-part changes to all three answer paths.

**Tech Stack:** Rust (the prompt-template constants and one truncation helper), TypeScript/React (one array-cap fix in `TranscriptContext.tsx`).

## Global Constraints

- Follow the spec at [docs/superpowers/specs/2026-08-13-answer-quality-redesign-design.md](../specs/2026-08-13-answer-quality-redesign-design.md) — Sections A (bug fixes), B (multi-part hardening), and C (tone/structure/code samples) are all in scope; caching/efficiency (Bucket 3) is explicitly out of scope.
- `MAX_CHECKPOINT_TRANSCRIPT_CHARS = 24_000` (`interview_commands.rs:29`) stays the same value — only the truncation *direction* changes (tail-take instead of head-take).
- `MAX_QUESTION_HISTORY = 12` (`TranscriptContext.tsx:73`) is the existing constant to reuse for the checkpoint question-history cap — do not introduce a new constant.
- No automated test suite exists for prompt *content* quality in this codebase — only the two truncation-direction/cap bug fixes get unit tests. The template-wording changes are verified by `cargo check`/existing test suite passing (nothing broke) plus manual verification in Task 4.
- `DEFAULT_ANSWER_PROMPT_TEMPLATE` (`interview_commands.rs:89-150`) is confirmed unchanged from the design spec's quoted text as of this plan's writing — verify this is still true before editing (re-read the file; if it has drifted, treat the live file as authoritative and adapt the edits, not this plan).

---

## Task 1: Bug fixes — checkpoint truncation direction and question-history cap

**Files:**
- Modify: `frontend/src-tauri/src/summary/interview_commands.rs:987-1399` (add a new helper near `truncate_resume_context`, use it in `summarize_interview_so_far`, add a test)
- Modify: `frontend/src/contexts/TranscriptContext.tsx:1118-1125`

**Interfaces:**
- Produces: `fn truncate_checkpoint_transcript(text: &str) -> String` — pure helper, tail-truncates to `MAX_CHECKPOINT_TRANSCRIPT_CHARS` chars, char-boundary-safe by construction (built on `.chars()`).

- [ ] **Step 1: Write the failing test**

In `frontend/src-tauri/src/summary/interview_commands.rs`, find the existing test (in the `#[cfg(test)] mod parse_questions_response_tests` module):

```rust
    #[test]
    fn truncate_resume_context_keeps_head_within_limit() {
        let short = "a".repeat(100);
        assert_eq!(truncate_resume_context(&short), short);

        let long = "b".repeat(MAX_RESUME_CONTEXT_CHARS + 500);
        let truncated = truncate_resume_context(&long);
        assert_eq!(truncated.chars().count(), MAX_RESUME_CONTEXT_CHARS);
        assert!(long.starts_with(&truncated));
    }
```

Immediately after it, add a new test:

```rust
    #[test]
    fn truncate_resume_context_keeps_head_within_limit() {
        let short = "a".repeat(100);
        assert_eq!(truncate_resume_context(&short), short);

        let long = "b".repeat(MAX_RESUME_CONTEXT_CHARS + 500);
        let truncated = truncate_resume_context(&long);
        assert_eq!(truncated.chars().count(), MAX_RESUME_CONTEXT_CHARS);
        assert!(long.starts_with(&truncated));
    }

    #[test]
    fn truncate_checkpoint_transcript_keeps_tail_within_limit() {
        let short = "a".repeat(100);
        assert_eq!(truncate_checkpoint_transcript(&short), short);

        let long = format!(
            "{}{}",
            "b".repeat(500),
            "c".repeat(MAX_CHECKPOINT_TRANSCRIPT_CHARS)
        );
        let truncated = truncate_checkpoint_transcript(&long);
        assert_eq!(truncated.chars().count(), MAX_CHECKPOINT_TRANSCRIPT_CHARS);
        assert!(long.ends_with(&truncated));
        assert!(!truncated.contains('b'));
    }
```

The new test builds a string whose first 500 chars are the "old" part (`'b'`) and whose last `MAX_CHECKPOINT_TRANSCRIPT_CHARS` chars are the "recent" part (`'c'`). A correct tail-truncation keeps only the `'c'` suffix; the buggy head-truncation would keep the `'b'` prefix instead, which `assert!(!truncated.contains('b'))` catches directly.

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd frontend/src-tauri && cargo test -p komakdast truncate_checkpoint_transcript`
Expected: FAIL to compile — `truncate_checkpoint_transcript` doesn't exist yet.

- [ ] **Step 3: Add the helper function**

In the same file, find:

```rust
fn truncate_resume_context(resume: &str) -> String {
    let trimmed = resume.trim();
    if trimmed.chars().count() <= MAX_RESUME_CONTEXT_CHARS {
        trimmed.to_string()
    } else {
        trimmed.chars().take(MAX_RESUME_CONTEXT_CHARS).collect()
    }
}
```

Immediately after it, add:

```rust
fn truncate_resume_context(resume: &str) -> String {
    let trimmed = resume.trim();
    if trimmed.chars().count() <= MAX_RESUME_CONTEXT_CHARS {
        trimmed.to_string()
    } else {
        trimmed.chars().take(MAX_RESUME_CONTEXT_CHARS).collect()
    }
}

/// Truncates checkpoint transcript text to `MAX_CHECKPOINT_TRANSCRIPT_CHARS`, keeping the
/// tail (most recent text) rather than the head. The input here is already
/// `[rolling summary of older content] + [raw recent tail]` (see `buildEffectiveTranscriptText`
/// on the frontend), so head-truncating it risks losing the freshest, uncompressed part of
/// the conversation on a long interview — this mirrors every other transcript truncation in
/// this file, all of which keep the tail.
fn truncate_checkpoint_transcript(text: &str) -> String {
    let total_chars = text.chars().count();
    if total_chars <= MAX_CHECKPOINT_TRANSCRIPT_CHARS {
        text.to_string()
    } else {
        text.chars()
            .skip(total_chars - MAX_CHECKPOINT_TRANSCRIPT_CHARS)
            .collect()
    }
}
```

- [ ] **Step 4: Use the helper in `summarize_interview_so_far`**

Find:

```rust
    // Checkpoint input is normally already bounded by the frontend's rolling summary. Keep
    // a larger final guard than question extraction because older questions are relevant.
    let truncated: String = trimmed
        .chars()
        .take(MAX_CHECKPOINT_TRANSCRIPT_CHARS)
        .collect();
```

Replace with:

```rust
    // Checkpoint input is normally already bounded by the frontend's rolling summary. Keep
    // a larger final guard than question extraction because older questions are relevant.
    let truncated: String = truncate_checkpoint_transcript(trimmed);
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd frontend/src-tauri && cargo test -p komakdast truncate_checkpoint_transcript`
Expected: PASS.

- [ ] **Step 6: Fix the frontend question-history cap**

In `frontend/src/contexts/TranscriptContext.tsx`, find:

```tsx
      checkpointQuestionHistoryRef.current = [
        ...checkpointQuestionHistoryRef.current,
        ...result.questions.filter(question => (
          !checkpointQuestionHistoryRef.current.some(previous => (
            previous.localeCompare(question, undefined, { sensitivity: 'accent' }) === 0
          ))
        )),
      ];
```

Replace with:

```tsx
      checkpointQuestionHistoryRef.current = [
        ...checkpointQuestionHistoryRef.current,
        ...result.questions.filter(question => (
          !checkpointQuestionHistoryRef.current.some(previous => (
            previous.localeCompare(question, undefined, { sensitivity: 'accent' }) === 0
          ))
        )),
      ].slice(-MAX_QUESTION_HISTORY);
```

`MAX_QUESTION_HISTORY` (`TranscriptContext.tsx:73`) is already in scope in this file (used elsewhere for detected-question history) — no new import needed.

- [ ] **Step 7: Verify the whole crate compiles and the full test suite passes**

Run: `cd frontend/src-tauri && cargo test -p komakdast interview_commands`
Expected: all tests pass, including the new one, output pristine (no warnings).

Run: `cd frontend && npx tsc --noEmit` (this repo's `pnpm run lint` is not configured — `tsc` is the established substitute, confirmed in a prior task this session)
Expected: zero new errors in `TranscriptContext.tsx` (ignore any pre-existing unrelated `bun:test` errors in test files, if present).

- [ ] **Step 8: Commit**

```bash
git add frontend/src-tauri/src/summary/interview_commands.rs frontend/src/contexts/TranscriptContext.tsx
git commit -m "Fix checkpoint truncation direction and cap question-history growth"
```

---

## Task 2: Multi-part question grouping — extraction self-check

**Files:**
- Modify: `frontend/src-tauri/src/summary/interview_commands.rs:73,79` (the `EXTRACT_QUESTIONS_JSON_INSTRUCTIONS` and `EXTRACT_AND_ANSWER_JSON_INSTRUCTIONS` constants)

**Interfaces:**
- Consumes: nothing new.
- Produces: nothing consumed by later tasks — this task and Task 3 both edit string constants in the same file but in non-overlapping regions (this task: lines ~73/79; Task 3: lines ~89-150), so they can be done in either order.

Both constants already have detailed, working timestamp-based grouping logic (added in a prior change alongside contextual-reference resolution) — this task does not rewrite that logic, it only adds a final completeness self-check sentence to each.

- [ ] **Step 1: Add the self-check to `EXTRACT_QUESTIONS_JSON_INSTRUCTIONS`**

In `frontend/src-tauri/src/summary/interview_commands.rs`, this constant is one long string. Find this exact substring within it (it appears once, right before the PENDING-questions caveat):

```
but never discard a statement that supplies the subject of a following request. You may also be given a list of PENDING questions
```

Replace with:

```
but never discard a statement that supplies the subject of a following request. Before finalizing, re-read the transcript window once more end-to-end and confirm every distinct question the interviewer actually asked is accounted for by some item — including a follow-up that arrives a beat after what looked like a completed question. You may also be given a list of PENDING questions
```

- [ ] **Step 2: Add the self-check to `EXTRACT_AND_ANSWER_JSON_INSTRUCTIONS`**

Find this exact substring (it appears once, right before the PENDING-questions caveat in this *other* constant — the continuation text differs from Step 1's, so this substring is unique in the file):

```
but never discard a statement that supplies the subject of a following request. PENDING questions may be supplied as context;
```

Replace with:

```
but never discard a statement that supplies the subject of a following request. Before finalizing, re-read the transcript window once more end-to-end and confirm every distinct question the interviewer actually asked is accounted for by some item — including a follow-up that arrives a beat after what looked like a completed question. PENDING questions may be supplied as context;
```

- [ ] **Step 3: Verify it compiles and existing tests still pass**

Run: `cd frontend/src-tauri && cargo check -p komakdast`
Expected: no errors.

Run: `cd frontend/src-tauri && cargo test -p komakdast interview_commands`
Expected: all existing tests still pass (these are string literals — no test asserts their exact content, but confirm nothing else broke).

- [ ] **Step 4: Commit**

```bash
git add frontend/src-tauri/src/summary/interview_commands.rs
git commit -m "Add completeness self-check to multi-part question grouping"
```

---

## Task 3: Answer template redesign — multi-part completeness, tone, adaptive structure, code samples

**Files:**
- Modify: `frontend/src-tauri/src/summary/interview_commands.rs:89-150` (`DEFAULT_ANSWER_PROMPT_TEMPLATE`)

**Interfaces:**
- Consumes: nothing new — this is the shared template already rendered by `ask_interview_question`, `answer_specific_question_internal`, and `extract_and_answer_interview_question`.
- Produces: nothing consumed by later tasks.

Before starting, re-read `interview_commands.rs:89-150` and confirm it still matches the "Find" blocks below exactly (this plan was written from a fresh read, but if any other work has landed on this file since, treat the live file as authoritative and adapt).

- [ ] **Step 1: Tone rewrite**

Find:

```
- Write like a strong engineer speaking at a whiteboard: first person, plain words, short sentences, and natural contractions.
```

Replace with:

```
- Write the way a senior engineer explains something to a capable colleague: precise and confident, first person, plain words, short sentences, contractions where they read naturally. Never hedge on something you're sure of, and never pad with a casual aside that doesn't carry information.
```

- [ ] **Step 2: Multi-part completeness directive + adaptive structure directive**

Find:

```
- Trust the displayed question as authoritative. Do not silently reinterpret it. If a key constraint is missing, state a short assumption and, when useful, phrase one clarification the candidate can ask while continuing with the most likely interpretation.

For coding questions, always open with this exact Markdown heading:
```

Replace with:

```
- Trust the displayed question as authoritative. Do not silently reinterpret it. If a key constraint is missing, state a short assumption and, when useful, phrase one clarification the candidate can ask while continuing with the most likely interpretation.

If the question has more than one distinct part — asked in one breath or reconstructed from several nearby follow-ups — treat every part as a required sub-goal. Address each one explicitly, in the order asked, before moving to trade-offs or follow-ups. A shorter, correct answer to every part beats a deep answer to only the first.

Match the answer's shape to the question's actual weight. A quick factual or comparison question gets a direct, natural answer — a paragraph or two, no headings — the way a senior engineer would actually reply. Reach for the structured sections below only when the question is substantial enough to need them (a real coding problem, a system design, a multi-step decision); structure earns its place, it isn't applied by default.

For coding questions, always open with this exact Markdown heading:
```

- [ ] **Step 3: Trivial-question exception in the coding branch**

Find:

```
For a straightforward coding problem, `Say this first`, `Why this works`, `Implementation`, and `Complexity` are the complete answer. Stop there.

For non-coding questions:
```

Replace with:

```
For a straightforward coding problem, `Say this first`, `Why this works`, `Implementation`, and `Complexity` are the complete answer. Stop there.

For a trivial question (a one-liner, a well-known idiom), a sentence or two plus a short code snippet is the complete answer — skip the headings entirely rather than forcing `## Say this first` on something that doesn't need it.

For non-coding questions:
```

- [ ] **Step 4: Code samples unlocked for non-coding questions**

Find:

```
For non-coding questions:
- Open with `## Say this first` and give the direct first-person answer in 2-3 speakable sentences.
- Then use short descriptive headings appropriate to the question.
- For behavioral questions, organize the body around the situation, the candidate's actions, and the outcome without naming a framework.
- Never invent the candidate's biography, metrics, employers, or incidents. Use compact `[your example: ...]` placeholders when personal facts are required.
- Name the important trade-off accepted and why.
```

Replace with:

```
For non-coding questions:
- Open with `## Say this first` and give the direct first-person answer in 2-3 speakable sentences.
- Then use short descriptive headings appropriate to the question.
- Include a short code snippet whenever it communicates faster than prose — a comparison (`let` vs `const`), a concept like closures, a pattern, an API's behavior — even though this isn't a "write a function" problem. Keep it to the minimum lines that make the point; skip the `## Implementation` heading and its surrounding scaffolding unless the snippet is substantial enough to need one.
- For behavioral questions, organize the body around the situation, the candidate's actions, and the outcome without naming a framework.
- Never invent the candidate's biography, metrics, employers, or incidents. Use compact `[your example: ...]` placeholders when personal facts are required.
- Name the important trade-off accepted and why.
```

Note: this bullet applies to the non-coding branch only. Behavioral and open-ended questions are unaffected — the code-sample bullet is additive guidance ("whenever it communicates faster than prose"), not a requirement, and the existing behavioral-question bullet immediately below it is untouched.

- [ ] **Step 5: Verify the existing template-structure test still passes**

The existing test `default_answer_prompt_is_structured_for_live_interview_use` asserts `DEFAULT_ANSWER_PROMPT_TEMPLATE` contains specific headings (`## Say this first`, `## Why this works`, `## Implementation`, `## Complexity`, `## Likely follow-up`, `` Mermaid `flowchart TD` ``) and passes `validate_prompt_template`. None of Steps 1-4 remove any of those headings — confirm this test still passes:

Run: `cd frontend/src-tauri && cargo test -p komakdast interview_commands`
Expected: all tests pass, including `default_answer_prompt_is_structured_for_live_interview_use`, output pristine.

Run: `cd frontend/src-tauri && cargo check -p komakdast`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add frontend/src-tauri/src/summary/interview_commands.rs
git commit -m "Redesign answer template: senior tone, adaptive structure, code samples for any question type"
```

---

## Task 4: Manual end-to-end verification

**Files:** none (verification only).

**Interfaces:** none.

No automated test suite covers LLM answer *quality* in this codebase — this task is manual, using the existing `scripts/mock_interview.py` scenarios.

- [ ] **Step 1: Build and launch the app**

```bash
cd frontend && ./clean_run.sh
```

- [ ] **Step 2: Run the multi-part and non-coding scenarios**

```bash
python3 scripts/mock_interview.py scripts/mock_interviews/rust-backend.yaml --interactive
```

This scenario has three multi-part clusters and one non-coding question (see the file's own header comments for exactly which lines). For each multi-part cluster, confirm the answer addresses every part asked, not just the first. For the non-coding question (production incident), confirm the answer stays concise and doesn't force unwanted headings.

```bash
python3 scripts/mock_interview.py scripts/mock_interviews/event-streaming-followup.yaml --interactive
```

This scenario has three multi-part clusters (ordering+partitioning+replay, concurrency, backpressure) plus a deliberate non-merge case (the standalone consistency question) and a closing judgment/trade-off question. Confirm:
- Every part of each multi-part cluster gets addressed.
- The standalone consistency question is answered as its own thing, not folded into the concurrency cluster before it.
- The closing trade-off question gets a natural, concise answer — not forced into coding-question headings.

- [ ] **Step 3: Verify code samples appear for conceptual questions**

Using the "Ask" flow (or a screenshot/detected question), ask a conceptual/comparison question that is not a literal "write a function" request — e.g. "what's the difference between `let` and `const`" or "explain closures in JavaScript." Confirm the answer includes a short code snippet illustrating the point, without forcing the full `## Implementation` heading structure.

- [ ] **Step 4: Verify tone**

Spot-check 2-3 answers from the runs above for tone: do they read as a senior engineer explaining something precisely and confidently, rather than either casual/chatty or padded with rigid boilerplate sections that don't fit the question? This is a judgment call, not a pass/fail assertion — note anything that reads off so the template can be tuned further if needed.

- [ ] **Step 5: Verify the checkpoint fix**

Trigger "Summarize so far" (the checkpoint action) partway through one of the scenario runs, after enough transcript has accumulated to matter. Confirm the checkpoint's summary and question list reflect the most recently discussed topics, not just the earliest ones — this is the direct behavioral confirmation that the truncation-direction fix (Task 1) is working.

No commit for this task — it's verification only. If any step fails, return to the relevant task, fix, and re-run this task's steps from the top.
