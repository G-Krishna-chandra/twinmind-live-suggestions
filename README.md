# TwinMind Live Suggestions

**Live app:** https://twinmind-live-suggestions-git-main-g-krishna-chandras-projects.vercel.app/

**Repo:** https://github.com/G-Krishna-chandra/twinmind-live-suggestions

A web app that captures live mic audio, transcribes it with Groq Whisper Large V3, and surfaces 3 context-aware suggestions every 30 seconds via Groq GPT-OSS 120B. Click any suggestion for a detailed answer grounded in the transcript. Free-form chat is supported in the same panel.

Three columns as specified in the assignment brief: transcript on the left, live suggestions in the middle, chat on the right.

## What it looks like working

![First batch of the session](docs/screenshot-1.png)

*First batch, fresh into the session (8:24:35).* Three categories all distinct: a specific question about export feature ownership and completion date, a talking point proposing a concrete 30-minute slot later in the meeting, and a fact check that restates the exact claim being verified ("product demo is scheduled for next Friday, April 24, 2026") rather than saying "verify this claim" generically. Category variety rule and fact-check restate rule both visibly firing.

![Detail answer streaming into chat](docs/screenshot-2.png)

*Two detail answers streamed into chat.* Both follow the enforced structure: one opening sentence that directly answers, three to five bullets of transcript-grounded context (not generic knowledge), and a "You could say:" closer with a ready-to-use phrasing. Both stay under the 150-word ceiling. The structure is consistent across two calls triggered by different suggestions, which is what you want from a prompt that has to land the same shape every time during a live meeting.

![Late-session batches with citation](docs/screenshot-3.png)

*Three consecutive batches later in the session.* Each batch cites a disjoint window of the transcript (no overlap between batches), enforced by `lastGeneratedUpToIndex` in the suggestion pipeline. Despite the transcript being much longer by this point, suggestions stay anchored in recent content rather than drifting backward. Categories vary within each batch and across batches.

## Stats

- **Chat send to first token: 64.30ms** (measured via DevTools TTFB on the deployed URL, shown in image below). Groq's prompt-cache hit on the shared static prefix keeps this near the floor of what's achievable.
- **Suggestion generation total time: typically 135ms to 1.3s per batch** (visible in the `completions` rows of the Network tab; the longer values correspond to richer batches with more reasoning tokens).
- **Transcription total time: 250ms to 700ms per 30s audio cycle** (Whisper Large V3 via Groq).
- **Total response time on long detail answers scales with answer length**, from a couple of seconds for short answers up to about 60s for fully reasoned long responses. Perceived latency is still the first token, which is sub-100ms; the rest streams as the user reads.
- **Reload to first suggestion batch: bounded by the 30s audio cycle** (one cycle must complete before there is transcript to ground in). Generation itself adds under 1.5s after cycle end based on the measurements above.
- **51 tests passing across 4 test files**, `tsc --noEmit` clean, `npm run build` clean.
- **Stack:** Vite 6, React 19, TypeScript 5.7 strict, Tailwind 3, Zustand 5, Vitest. Deployed on Vercel with GitHub auto-deploy on push to main.

## Setup
1. Get a Groq API key at console.groq.com
2. Open the live URL above
3. Click the settings gear, paste your key, save
4. Click the mic, start speaking

Local dev: `npm install` then `npm run dev` (Vite on port 5173).

## Notes on using TwinMind, and what I'd build next

I used TwinMind's live suggestions feature in real meetings before building this. A few observations shaped specific decisions in this submission and others I would tackle next.

**1. When a meeting is detected, TwinMind opens a separate tab for the full transcript and produces notes post-meeting.** The live suggestions sidebar and the full transcript view live on different surfaces. That split is fine for passive capture, but it means the rich context the transcript tab carries (full history, searchable, annotated) never feeds back into the suggestions sidebar while the meeting is happening. I would keep the separate transcript tab for post-meeting review but wire the suggestion surface directly into TwinMind's primary sidebar, so the user never has to switch surfaces to see what the AI is noticing. This submission models that: transcript, suggestions, and chat live in one view, and suggestions are grounded in specific transcript lines the user can click back to.

**2. A fixed 30-second batch cadence is a compromise, not an ideal.** Shorter cadence means more responsive suggestions but more noise and more generic output, because the model has less new content to ground in. Longer cadence means better suggestions but a feature that feels slow. The right answer is adaptive cadence based on conversation phase, which this app already detects (opening, discussion, decision, wrap_up) via a lightweight classifier running in parallel with generation. Opening and wrap_up phases are short and meaty; discussion phases are long and conversational; decision phases benefit from near-immediate response. I would use the phase signal to vary batch cadence: faster during decisions, normal during discussion, slower during pure context-building. The brief specified ~30s so I kept that as the default, but the infrastructure to run adaptive cadence is already in the pipeline.

**3. Graceful silence is underrated.** Empty batches are dropped rather than rendered as filler. When the transcript since the last batch does not contain enough new content to say something useful, the app stays silent instead of generating generic suggestions. Parsed batches that come back with fewer than 3 valid suggestions are also dropped entirely rather than rendered as partial. Design principle: a copilot that knows when not to speak is more trustworthy than one that always has something to say.

**4. Citation is what makes suggestions feel trustworthy.** Every suggestion cites the specific transcript lines that triggered it. Hover a card and those lines highlight in the transcript column; click the "N lines cited" footer and the transcript jumps to them. This makes it easy to verify why a suggestion appeared, which matters a lot for trust in a live conversation. Most meeting copilots surface suggestions as a black box; citing the source lines changes the feel from "oracle" to "research assistant."

**5. Things I would build next with more time.**
- Adaptive batch cadence, tied to the already-detected phase signal described in point 2.
- Confidence-scored suggestions with a subtle visual signal so low-confidence generic suggestions filter before rendering. Infrastructure is there (extensible JSON schema, parser already filters invalid entries); I did not ship without first evaluating the impact on feel.
- Cross-session memory. The current app has no persistence beyond localStorage for settings. A vector store of past meetings would enable suggestions like "this came up last Tuesday, here is what was decided."
- Category-specific temperature. Fact-check suggestions benefit from lower temperature (precision); talking-point suggestions benefit from higher (variety). Currently one temperature for all.
- Session replay for prompt tuning. Every batch could log its inputs (phase, transcript window, previous previews, rolling summary) and its resulting suggestions to IndexedDB. A prompt change could then be re-run against historical batches with a replaySession() utility and diffed, so prompt iteration stops being "change it, run a fresh meeting, hope it's better."

## Prompt strategy

Three prompts, all editable in Settings.

### Live suggestions (`DEFAULT_LIVE_SUGGESTION_PROMPT`)
- Context passed in: meeting phase strategy (from `PHASE_STRATEGIES`), a formatted list of the last 9 suggestion previews to suppress repetition, and the NEW transcript lines since the last batch, each prefixed with a 1-based line number. If a rolling summary exists, it's prepended as "context only, not citable" above the numbered lines.
- Schema returned: `{ suggestions: [{ category, preview, source_lines }] }` with exactly 3 items. `response_format: { type: 'json_object' }` forces JSON on Groq; the parser is also tolerant of bare arrays, markdown fences, and leading prose for robustness.
- Key rules: three suggestions MUST span at least two different categories; suggestions must be specific to the conversation rather than generic meeting advice; if any NEW transcript line contains a direct question not yet answered in the transcript, at least one suggestion MUST be `category=answer` with the preview answering directly in one or two sentences; previews must be complete useful thoughts by themselves, not teasers that require a click; `fact_check` previews MUST restate the specific claim being checked, and numeric or factual claims in the transcript SHOULD trigger a fact_check following that restate rule; suggestions are grounded in the most recent transcript lines so they reflect what was just said, not what was said five minutes ago.
- Temperature 0.7 keeps previews varied without drifting off-topic. Max tokens 2000, raised from an initial 600 after hitting Groq's json_validate_failed on the deployed URL during the final smoke test: GPT-OSS 120B's reasoning traces can burn several hundred tokens before the final channel starts emitting, and truncating mid-reasoning returns an empty failed_generation that surfaces as a generic 400. 2000 gives comfortable headroom without paying for tokens that are not generated.

**Citation mechanism (`source_lines`).** The point that makes the column feel trustworthy. Each suggestion cites the specific transcript line numbers it was grounded in. The prompt instructs the LLM to cite only the lines it used (not whole-transcript padding), minimum one per suggestion. The parser accepts `source_lines`, `sourceLines`, `sources`, `lines`, or `line_numbers` (models stringify and rename inconsistently), maps the 1-based indices back to chunk UUIDs via `mapSourceLines`, and drops any out-of-range indices. The UI highlights cited chunks in the transcript column on hover, and clicking the "N lines cited" footer scrolls the transcript to the first cited line so the user isn't hunting for a highlighted sentence that has scrolled off-screen.

**Category variety enforcement.** The prompt requires at least two categories across the three suggestions. This defends against batches that collapse into "three questions" on a Q-heavy passage or "three fact_checks" on a statistics-heavy one. The parser doesn't re-enforce it; it trusts the model, which is acceptable because the failure mode is rare and the consequence is low-severity (one less-varied batch).

**Question-answering rule.** If a new transcript line contains a direct question the transcript hasn't yet answered, the prompt requires at least one suggestion to be `category=answer` with a preview that answers directly and specifically in one or two sentences. Triggered on NEW lines only, not the rolling summary, so a question answered five minutes ago doesn't re-fire an answer card now.

**Preview-standalone rule.** Each preview must be a complete useful thought on its own: a full answer, a specific question phrased ready to ask, a specific claim with the actual claim restated, or a specific talking point with enough substance to use. Never a teaser. This is the rule that makes the suggestion column readable at a glance, versus needing to click every card.

### Detail answer (`DEFAULT_DETAIL_ANSWER_PROMPT`)
- Context passed in: last `detailContextWindow` transcript chunks joined, plus the clicked suggestion's preview as the trigger.
- Schema returned: free-form markdown, streamed via SSE. Rendered with `react-markdown` + `remark-gfm`.
- Structure enforced in the prompt: one sentence that directly answers the question (what the user reads first), three to five bullet points of supporting context grounded in the transcript (not generic knowledge), one final line starting with `You could say:` giving an actual phrasing ready to use. Hard ceiling of 150 words.
- Temperature 0.5, a notch lower than live suggestions because this text is read in full during a meeting and benefits from tighter phrasing. Max tokens 800 so the stream has room to finish.
- Why this shape: the user is half-listening to the model and half-listening to the conversation. The one-sentence opener satisfies the "I just want the answer" read. The bullets support it for the user who scrolls. The `You could say:` line closes the loop back into the conversation so the user isn't left translating the answer into something they can say out loud.

### Chat (`DEFAULT_CHAT_PROMPT`)
- Context passed in: last `detailContextWindow` transcript chunks joined, last 10 non-streaming chat turns formatted as a User/Assistant transcript, user's current question.
- Schema returned: free-form markdown, streamed via SSE, same renderer as detail.
- Rule: ground specific claims in transcript lines by referencing when they came up (for example: "when the speaker mentioned the Q3 numbers"). Say so explicitly when the transcript doesn't cover something the user is asking about, rather than guessing.
- Temperature 0.5, max tokens 800. Same reasoning as detail.

## Architecture

### Audio capture
- Runs on `MediaRecorder` with a sequential stop/start cycle at the configured refresh interval (default 30s). Each cycle stops the current recorder, waits for its `stop` event, and starts a fresh one on the same `MediaStream`.
- Sequential rather than timeslice: `recorder.start(interval)` on a long-lived recorder emits only the first blob with a WebM container header, leaving subsequent flushes headerless and unplayable. Whisper rejects those. Stop-and-restart guarantees each blob is a complete, standalone WebM file.
- Also avoids a Chromium race where two live recorders sharing one MediaStream stall the second recorder's `dataavailable` event indefinitely (seen during early development as "transcription works for the first chunk, then silence forever").
- Client-side VAD taps the same MediaStream via an `AnalyserNode`, sampling RMS at ~30Hz. Peak RMS below `SILENCE_THRESHOLD` (0.012, roughly -40dBFS) causes the cycle's blob to be dropped before hitting Whisper. Blobs under 4KB are also dropped since Whisper rejects tiny inputs.
- Server-side: a `WHISPER_HALLUCINATIONS` set catches the phrases Whisper emits on near-silent audio ("Thank you.", "Hello.", "Bye.") that slipped past VAD. A three-or-more repeat of the same sentence within one transcription is also treated as a hallucination loop and dropped.
- Why two layers: Whisper's priors are heavy on YouTube closing pleasantries. Without gating, the transcript fills with phantom goodbyes during pauses, and those phantom lines become the grounding for the next suggestion batch. One layer drops too aggressively or too conservatively on its own; two layers together stay out of the way of real speech.

### Transcript chunking
- `splitIntoSentences` (in `src/sentences.ts`) walks the transcribed text with a regex that captures sentence-terminator runs, then appends any trailing partial sentence as its own entry.
- Each sentence becomes a `TranscriptChunk` with a UUID and shared wall-clock timestamp (all sentences from one Whisper result share the same timestamp).
- The UUID is the load-bearing piece. The suggestion prompt hands the LLM numbered transcript lines; the LLM returns 1-based indices in `source_lines`; `mapSourceLines` translates those indices back to chunk UUIDs. Hover-highlighting in the transcript column and click-to-jump are both keyed on these UUIDs.
- Trailing partial sentences are preserved because Whisper regularly cuts mid-thought at the cycle boundary. Forcing a terminator would lose the last clause; keeping it as a partial chunk means it can be cited in its own right and flowed into the next cycle's opening fragment during display.

### Suggestion pipeline
- `lastGeneratedUpToIndex` in the store tracks how far into the transcript the last batch covered. Each pipeline run slices `transcript.slice(lastGeneratedUpToIndex, transcript.length)`, so batches cover disjoint windows of the conversation and never re-suggest on lines a prior batch already saw. The cutoff advances even when the LLM returns empty, so a stale window cannot spin the pipeline.
- `pipelineInFlight` (module-level flag in `App.tsx`) is the single-flight guard. Audio chunks arrive every 30s but an LLM round-trip can run 20-25s on a slow model, so overlapping invocations are possible. Overlap would cause the later call's `finally` to prematurely clear `isGenerating` while the earlier call is still running. The guard makes subsequent invocations no-op and return `'waiting'`.
- `MIN_NEW_CHUNKS_FOR_BATCH = 2` prevents the pipeline from firing on a single half-sentence. Anything shorter waits for more speech.
- `detectPhase` and `generateSuggestions` run in parallel via `Promise.all`, saving one RTT of latency per batch. The suggestion call uses the previous cycle's phase, which is one cycle stale but imperceptible in practice since phase rarely changes within a 30s window.
- Rolling summary is fire-and-forget, invoked every ~8 sentences, and guarded by `!isStreamingInFlight()`. When the user is reading a detail answer that's still streaming, the summary skips its tick and catches up later. This keeps user-visible streams from competing with background work for the provider's TPM budget.
- A 45s watchdog in `processAudioChunk` is the outer guard if all the inner fetch timeouts fail together.
- Manual refresh passes `opts.fromIndex` so the user can deliberately regenerate over recent context, bypassing the cutoff.

### Chat
- User types in the right-hand panel or clicks a suggestion card; either path ends up in the chat stream.
- Requests stream via SSE from Groq, or from OpenRouter if an override key is set. Tokens render token-by-token as they arrive.
- Clicks on a new suggestion abort the previous in-flight detail stream via an `AbortController`, which chains into `fetchWithTimeout`'s internal controller and into `streamResponse`'s `reader.cancel()`. Stacking streams against the TPM budget is what made cadence stutter on rapid clicks during development.
- Context sent: last `detailContextWindow` transcript chunks joined by blank lines, plus the last 10 non-streaming chat turns, plus the user's question.
- Assistant messages render through `react-markdown` + `remark-gfm`. User messages stay plain text to avoid an XSS vector from a hypothetical attacker-controlled meeting participant.

## Settings and migrations
- All user-configurable state lives in `localStorage` under `twinmind-settings`: Groq API key, transcription model, suggestion model, OpenRouter override key + model, suggestion / detail context window sizes, refresh interval, and the three editable prompts (live suggestions, detail answer, chat).
- `LEGACY_MODEL_MIGRATIONS` rewrites stale Groq model IDs on load so users returning from an older version don't hit 404s silently.
- `CURRENT_PROMPT_MARKER` is a sentinel phrase ("NEW lines since your last batch") that only appears in the current default live-suggestion prompt. If the stored prompt doesn't contain it, the migration replaces the stored prompt with the current default. This clobbers user edits, which is the right trade-off here since the prompt shape is schema-coupled to the parser (removing the citation rule, for instance, would silently break hover-highlighting with no error).
- `refreshInterval` migrates the legacy 8s default to 30s to match the brief. Keyed on the literal value 8, so users who deliberately set something else (15, 20, 45) keep their setting.
- All migrations are idempotent. After the first migrated load persists the rewrite, subsequent loads are no-ops.
