# Clipboard Image Assistant Plan

Status: Proposed

## Goal

While an interview is active, detect newly copied clipboard images and let the
interviewee either analyze the image immediately or attach it to the next answer.
Detection must be opt-in, quiet, and local until the interviewee chooses an AI
action.

## Interaction

When a new, non-duplicate image is detected, show a compact strip above the live
transcription subtitle. It must not open a modal, take focus, or appear in the AI
answer overlay.

The strip contains a thumbnail and three actions:

- **Analyze & fix**: create the newest question card and analyze the image now.
- **Attach to next answer**: retain the image in session memory with no model call.
- **Dismiss**: ignore this exact image until the clipboard changes.

Clicking the thumbnail opens a larger preview. After about 15 seconds, an untouched
strip collapses into an image badge instead of losing the image.

When attached, the badge remains visible until the next Answer or Extract & Answer
operation. The attachment is cleared only after a successful response; it remains
available after a failed request and can be previewed or removed manually.

## AI request policy

Use one multimodal request per answer action:

- **Analyze & fix** sends the image immediately.
- **Attach to next answer** makes no request at attachment time. The next answer
  sends the image and transcript/question together in one request.

The structured response should contain:

- A concise display question.
- The detected language and relevant source code.
- A corrected, self-contained version intended to compile under stated assumptions.
- An explanation of the approach and algorithm.
- CPU and memory complexity, trade-offs, edge cases, and missing context.
- An interview-ready Markdown answer with syntax-highlighted code fences.

Do not execute arbitrary clipboard code automatically. Sandboxed compilation for
selected languages can be considered separately.

## Architecture

1. Add an independent `clipboard_image_watch_enabled` interview setting, default
   off. Do not reuse the GitHub repository clipboard setting.
2. Add image-read permission for the existing Tauri clipboard-manager plugin.
3. Add a clipboard image detector that runs only during an active interview,
   hashes images to suppress duplicates, and creates a small local preview.
4. Store at most one pending image in interview session memory for the first
   version. Avoid persisting the original image in the meeting database.
5. Add a unified multimodal interview command and reuse it for clipboard images
   and the existing screenshot capture flow.
6. Allow pending images to participate in detected-question answering, Extract &
   Answer, and explicit Ask Again actions.
7. Stream the answer when the selected multimodal provider supports it, with a
   clear non-streaming loading state as the fallback.

## Privacy and reliability

- Clipboard image monitoring is explicit and opt-in.
- Nothing is uploaded when an image is merely detected or attached.
- Upload only after Analyze & fix or an answer action that visibly has an image
  attached.
- Keep the original image in memory and out of persistent storage by default.
- Do not surface clipboard prompts or thumbnails in the external answer overlay.
- Deduplicate by image hash and retain an attachment after request failures.

## Suggested delivery

1. Detection, prompt strip, preview, dismissal, and session attachment state.
2. Unified one-call multimodal answering for clipboard and screenshot inputs.
3. Multimodal streaming and optional provider-specific fallbacks.
4. Optional sandboxed compile verification for explicitly supported languages.
