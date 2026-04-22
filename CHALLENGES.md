# Engineering Challenges

A running log of non-obvious problems hit while building this submission and
how each was resolved. Framed around the evaluation dimensions TwinMind
called out: real-time UX, engineering rigor, cost/latency awareness, and
user control.

---

## 1. MediaRecorder "stops after the first chunk" race

**Symptom.** First audio chunk transcribed fine. Every subsequent chunk
arrived empty or never fired `ondataavailable` at all.

**Cause.** We were calling `recorder.start(interval)` with a timeslice, then
on each `dataavailable` tick we also called `recorder.stop(); recorder.start()`
to force WebM containers to finalize. Those two patterns fight each other —
the timeslice emits a partial chunk, and the stop-during-emit puts the
recorder into a state where the next start is silently a no-op.

**Fix.** Drop the timeslice entirely. Run a single `setInterval` that does
`recorder.stop()` → `onstop` creates a fresh `MediaRecorder` from the same
stream → `recorder.start()`. Strictly sequential cycle, one emission per
interval, each blob is a complete playable WebM file that Whisper accepts
without complaint.

**Why it matters for TwinMind.** Live transcription is the product's heart-
beat. A recorder that silently dies after 8 seconds isn't a bug — it's the
whole app broken.

---

## 2. Whisper hallucinations on silence

**Symptom.** During pauses the transcript filled with "Thank you.",
"Hello.", "okay.", "Bye." — phantom sentences Whisper invents from
near-silent audio. These polluted the suggestion pipeline and caused
useless "answer the goodbye" cards.

**Fix — two-layer defense.**
1. **Client-side VAD before upload.** An `AnalyserNode` on the mic stream
   computes per-buffer RMS amplitude. Blobs whose peak RMS is below
   `SILENCE_THRESHOLD = 0.012` are dropped before hitting Whisper. No
   upload, no token, no hallucination.
2. **Server-side blacklist after transcription.** A small
   `WHISPER_HALLUCINATIONS` set catches anything that slipped past VAD
   (e.g. a stray cough registered as loud enough to pass). Strings in the
   set are filtered from the transcribed text.

**Why it matters.** Hallucinated content doesn't just look sloppy — it
poisons the LLM's grounding and wastes the TPM budget. Filtering at two
layers keeps the transcript clean without overcorrecting real speech.

---

## 3. Pipeline stuck in "Generating…" after ~4 batches

**Symptom.** Early batches flowed fine. Then the UI stuck on
"Generating…" for minutes and no new suggestions appeared.

**Root cause.** The pipeline always sent `transcript.slice(-30)` to the
LLM along with a "DO NOT repeat prior suggestions" instruction. Once the
conversation plateaued, the last 30 lines barely changed between calls,
so the LLM — correctly — returned empty arrays: "everything I could say
about these lines, I've already said." The UI treated empty as success,
didn't surface it, and the user saw silence.

**Fix — disjoint batch windows.** Added `lastGeneratedUpToIndex` to the
store. Each pipeline run slices
`transcript.slice(lastGeneratedUpToIndex, transcript.length)` — i.e. only
lines the user has added since the last batch. Cutoff is advanced even
when the LLM returns empty, so we never resend the same window.

**Follow-ups.**
- `MIN_NEW_CHUNKS_FOR_BATCH = 2` so we don't fire the LLM on a single
  half-sentence.
- Manual refresh passes `opts.fromIndex` to override the cutoff — that's
  the user's explicit "try again on the recent stuff" escape hatch.
- Rolling summary carries older context, so dropping stale lines from
  each batch's window doesn't lose conversational memory.

**Why it matters.** "The LLM stopped responding" is the single failure
mode most likely to make a demo feel broken. The real bug wasn't the
LLM — it was us asking the same question twice. Debugging required
logging what went *in* to each call, not just what came out.

---

## 4. Single-flight pipeline + state ping-pong

**Symptom.** `isGenerating` flickered on/off even when the pipeline was
mid-call; occasionally the spinner turned off while the LLM was still
streaming.

**Cause.** Audio chunks arrive every 8s. LLM round-trip can take 20–25s.
So two `processAudioChunk` invocations legitimately overlap. Both set
`isGenerating = true` on entry and `false` on exit, and the earlier
call's cleanup cleared the flag while the later call was still running.

**Fix.** Module-level `pipelineInFlight` boolean. First caller wins;
subsequent callers no-op and return `'waiting'`. The UI's isGenerating
flag is set/cleared by a single call path, not racing copies. Paired
with a 45s watchdog so a truly stuck call can't leave the UI hung.

**Why it matters.** Demonstrates awareness that async UI state is a
concurrency problem, not just a rendering one.

---

## 5. Stale prompts in localStorage broke silently

**Symptom.** After shipping the "source_lines citation" feature, hover-
highlighting on suggestions stopped working — for some users only. On a
fresh browser it worked fine.

**Cause.** The suggestion prompt lives in `localStorage` (user-editable
in Settings). Users with a persisted older prompt never saw the new
"include source_lines" instruction, so the LLM returned suggestions
without citations and the highlight code had nothing to light up. Zero
errors — just silently missing behavior.

**Fix.** A `CURRENT_PROMPT_MARKER` sentinel string that only appears in
the current default prompt ("NEW lines since your last batch"). On load,
if the stored prompt doesn't contain the marker, replace it with the
current default and persist. This clobbers user customizations, which
is the right trade-off for an early-stage project where prompt shape is
schema-coupled to the parser.

**Why it matters.** Schema-coupled config drift is a class of bug that
only shows up for returning users. Catching it required thinking about
what state persists across deploys, not just what's in memory.

---

## 6. Detail-answer streams stalling suggestion cadence

**Symptom.** Tapping a suggestion card for a long-form explanation
caused the next batch of suggestions to arrive late — sometimes not at
all until the detail finished streaming.

**Cause.** Two LLM calls competing for the same tokens-per-minute
budget on Groq's free tier:
- Detail-answer stream (long, user-visible, spans 10-30s)
- Rolling-summary fire-and-forget (short, background, not user-visible)

Both were in-flight when the next pipeline tick wanted to run. The
detail stream is user-critical; everything else is noise.

**Fix — priority isolation.**
1. `streamingInFlight` refcount around every streaming call. Exported
   as `isStreamingInFlight()`.
2. Rolling summary call in the pipeline is now guarded
   `&& !isStreamingInFlight()` — it skips its tick and catches up on
   the next one. The summary is best-effort background work; the user
   never sees the skip.
3. `getDetailAnswer` now accepts an `externalSignal`. Clicking a second
   card aborts the previous one via a ref'd `AbortController` instead
   of stacking streams.
4. `fetchWithTimeout` chains the external signal into its internal
   timeout AbortController, and `streamResponse` cancels the reader
   promptly on abort.

**Why it matters.** Real-time UX is the product promise. A tapped card
shouldn't degrade the live feed — and cancelling a stale stream the
user no longer cares about is free throughput.

---

## 7. OpenRouter fallback for rate-limit survival

**Context.** Groq's free tier rate-limits hard, and their paid tier had
a billing outage during development. One rate-limit response is a dead
demo.

**Fix.** Added `openrouterApiKey` + `openrouterModel` to Settings. A
`getLlmConfig()` helper routes all chat-completion calls (suggestions,
detail, chat, rolling summary) to OpenRouter when a key is set, Groq
otherwise. Whisper stays on Groq because OpenRouter doesn't offer an
equivalent. No other code paths changed — the provider is a setting,
not a code path.

**Why it matters.** Showed we could decouple "which API" from "what we
do with it" without a refactor. Also a practical hedge for a graded
demo running on somebody else's Wi-Fi.

---

## 8. Markdown rendering in long-form chat

**Symptom.** Detail answers came back with `**bold**`, `- bullets`,
`# headers` rendered as literal asterisks and hashes. Looked amateur.

**Fix.** Swapped plain `<p>` for `<ReactMarkdown remarkPlugins={[remarkGfm]}>`
on assistant messages only (user messages stay plain). Added a
`.markdown-body` class in `index.css` with dark-theme tuning for
headers, lists, tables, code, blockquotes. User content is still
rendered as plain text to avoid XSS vectors from a hypothetical
attacker-controlled meeting participant.

**Why it matters.** GPT-OSS returns markdown by default. Rendering it
is one line of code; not rendering it undermines every answer the model
gives.

---

## 9. Per-suggestion transcript grounding ("X lines cited")

**Not a problem, a design move.** The first version of the suggestion
output had batch-level `sourceChunkIds` — every suggestion in a batch
shared the same set. That's technically wrong: three different
suggestions often ground in three different lines. So the output
schema became per-suggestion:

```json
{ "category": "...", "preview": "...", "source_lines": [12, 13] }
```

The prompt hands the LLM numbered transcript lines; the response uses
1-based indices; the parser maps indices back to chunk IDs. A single
fact-check suggestion might cite just line 14; a talking-point that
connects two claims cites both lines it's bridging.

**UX payoff.** Hovering a card highlights exactly its cited lines in
the transcript. Clicking the "X lines cited" footer jumps the
transcript panel to the first cited line — so when the cited lines
scrolled off-screen the user isn't stuck hunting for a highlighted
sentence.

**Why it matters.** Grounding is the difference between "the LLM made
something up" and "here's the moment the LLM was reacting to." It's the
single cheapest way to make suggestions feel trustworthy.

---

## 10. Fetch timeouts everywhere

**Symptom.** One stalled request could hang the whole pipeline
indefinitely. No timeout on any fetch.

**Fix.** `fetchWithTimeout(input, init, timeoutMs, externalSignal?)`
wraps every API call. Internal `AbortController` fires on timeout;
external signal (if passed) chains in via `addEventListener('abort')`.
Timeouts tuned per endpoint: 10s for phase detect, 25s for suggestion
generation, 60s for streaming calls. A 45s pipeline-level watchdog in
`processAudioChunk` is the belt-and-suspenders outer guard.

**Why it matters.** A hang is worse than an error — an error you can
retry, a hang just rots. Fetch-level timeouts are table stakes for any
real-time system talking to a flaky upstream.

---

## What these have in common

Most of these were *silent* failures — no stack trace, no error toast,
just "the thing stopped working." That's the failure mode a live
copilot is most prone to: the UI stays up, tokens are still flowing,
but the content is wrong or missing. The fixes mostly come down to
adding observable state (refcounts, sentinels, cutoffs) and being
explicit about who owns which invariant.
