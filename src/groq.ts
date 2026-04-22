import type { MeetingPhase, Suggestion, SuggestionCategory, TranscriptChunk } from './types';
import {
  PHASE_DETECTION_PROMPT,
  ROLLING_SUMMARY_PROMPT,
  fillTemplate,
  formatPreviousSuggestions,
  getPhaseStrategy,
} from './prompts';
import { useStore } from './store';

const GROQ_API = 'https://api.groq.com/openai/v1';
const OPENROUTER_API = 'https://openrouter.ai/api/v1';

/**
 * fetch() wrapper that aborts after `timeoutMs`. Prevents a stuck Groq/
 * OpenRouter request from hanging the whole pipeline (which otherwise leaves
 * `isGenerating` stuck at true and the UI showing "Generating..." forever).
 *
 * Default 20s covers normal LLM latency with plenty of headroom. Streaming
 * endpoints pass a longer timeout because token streams can legitimately run
 * for tens of seconds.
 */
function fetchWithTimeout(
  input: string,
  init?: RequestInit & { timeoutMs?: number; externalSignal?: AbortSignal },
): Promise<Response> {
  const { timeoutMs = 20_000, externalSignal, signal: _ignored, ...rest } = init ?? {};
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException('Request timed out', 'TimeoutError')),
    timeoutMs,
  );
  // If the caller wants to abort (e.g. user clicked a different suggestion
  // before the current one finished streaming), propagate that into the
  // internal controller so the in-flight request is actually cancelled.
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  return fetch(input, { ...rest, signal: controller.signal }).finally(() => {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  });
}

/**
 * Module-level flag set while a streaming detail-answer / chat call is in
 * flight. The suggestion pipeline checks this to skip non-critical work (like
 * the rolling summary) to conserve the LLM provider's tokens-per-minute
 * budget, which is the real bottleneck that makes suggestion cadence stutter
 * when the user clicks a card for long-form explanation.
 */
let streamingInFlight = 0;
export function isStreamingInFlight(): boolean {
  return streamingInFlight > 0;
}

/**
 * Pick the LLM provider based on settings. If an OpenRouter key is set, route
 * all chat/completion calls through OpenRouter (useful when Groq is rate-
 * limited). Transcription always stays on Groq — OpenRouter doesn't offer
 * Whisper.
 */
function getLlmConfig(): {
  url: string;
  headers: HeadersInit;
  model: string;
  provider: 'groq' | 'openrouter';
} {
  const { settings } = useStore.getState();

  if (settings.openrouterApiKey) {
    return {
      url: `${OPENROUTER_API}/chat/completions`,
      headers: {
        Authorization: `Bearer ${settings.openrouterApiKey}`,
        'Content-Type': 'application/json',
        // OpenRouter requests these two headers for app attribution — both are
        // optional but recommended; without them some apps get deprioritized.
        'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://twinmind.local',
        'X-Title': 'TwinMind Live',
      },
      model: settings.openrouterModel || 'openai/gpt-oss-120b',
      provider: 'openrouter',
    };
  }

  return {
    url: `${GROQ_API}/chat/completions`,
    headers: {
      Authorization: `Bearer ${settings.groqApiKey}`,
      'Content-Type': 'application/json',
    },
    model: settings.suggestionModel,
    provider: 'groq',
  };
}

// ---------------------------------------------------------------------------
// Transcription — Whisper Large V3 via Groq
// ---------------------------------------------------------------------------

/**
 * Common Whisper hallucinations on silent / low-information audio. The model
 * was trained on a lot of YouTube-style content, so during silence it tends to
 * emit its priors: closing pleasantries, "thanks for watching," etc. We strip
 * these to stop garbage from polluting the transcript.
 */
const WHISPER_HALLUCINATIONS = new Set([
  '.',
  '..',
  '...',
  'you',
  'you.',
  'thank you.',
  'thank you',
  'thanks.',
  'thanks',
  'thank you for watching.',
  'thank you for watching!',
  'thanks for watching.',
  'thanks for watching!',
  'thanks for watching',
  "thanks for watching, everyone.",
  'bye.',
  'bye',
  'hello.',
  'hello',
  'hello, everyone.',
  'okay.',
  'okay',
  'ok.',
  'ok',
  'so,',
  'so',
  'yeah.',
  'yeah',
  'uh.',
  'um.',
  'mhm.',
  'hmm.',
]);

function isLikelyHallucination(text: string): boolean {
  const norm = text.trim().toLowerCase();
  if (!norm) return true;
  if (WHISPER_HALLUCINATIONS.has(norm)) return true;
  // Repeated single words ("Thank you. Thank you. Thank you.") are a dead
  // giveaway of Whisper looping on silence.
  const sentences = norm.split(/[.!?]+/).map((s) => s.trim()).filter(Boolean);
  if (sentences.length >= 3 && new Set(sentences).size === 1) return true;
  return false;
}

export async function transcribeAudio(audioBlob: Blob): Promise<string> {
  const { settings } = useStore.getState();
  const formData = new FormData();
  formData.append('file', audioBlob, 'audio.webm');
  formData.append('model', settings.transcriptionModel);
  formData.append('response_format', 'text');
  formData.append('language', 'en');

  const res = await fetchWithTimeout(`${GROQ_API}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${settings.groqApiKey}` },
    body: formData,
    timeoutMs: 25_000,
  });

  if (!res.ok) {
    const err = await res.text();
    console.error('[groq] transcription API error:', res.status, err);
    throw new Error(`Transcription ${res.status}: ${err.slice(0, 200)}`);
  }

  const text = (await res.text()).trim();
  if (isLikelyHallucination(text)) {
    console.debug('[groq] filtered Whisper hallucination:', JSON.stringify(text));
    return '';
  }
  return text;
}

// ---------------------------------------------------------------------------
// Phase detection — fast 8b call
// ---------------------------------------------------------------------------

export async function detectPhase(recentTranscript: string): Promise<MeetingPhase> {
  const llm = getLlmConfig();
  let res: Response;
  try {
    res = await fetchWithTimeout(llm.url, {
      method: 'POST',
      headers: llm.headers,
      timeoutMs: 10_000, // phase detection is short and not critical
      body: JSON.stringify({
        model: llm.model,
        messages: [
          { role: 'system', content: PHASE_DETECTION_PROMPT },
          { role: 'user', content: recentTranscript.slice(-1500) },
        ],
        temperature: 0,
        max_tokens: 10,
      }),
    });
  } catch {
    return 'discussion'; // timeout or network blip — safe fallback
  }

  if (!res.ok) return 'discussion'; // safe fallback

  const data = await res.json();
  const phase = data.choices?.[0]?.message?.content?.trim().toLowerCase();
  const valid: MeetingPhase[] = ['opening', 'discussion', 'decision', 'wrap_up'];
  return valid.includes(phase as MeetingPhase) ? (phase as MeetingPhase) : 'discussion';
}

// ---------------------------------------------------------------------------
// Rolling summary — condense older transcript
// ---------------------------------------------------------------------------

export async function updateRollingSummary(
  previousSummary: string,
  newSegment: string,
): Promise<string> {
  const prompt = fillTemplate(ROLLING_SUMMARY_PROMPT, {
    PREVIOUS_SUMMARY: previousSummary || '(start of meeting)',
    NEW_SEGMENT: newSegment,
  });

  const llm = getLlmConfig();
  const res = await fetchWithTimeout(llm.url, {
    method: 'POST',
    headers: llm.headers,
    timeoutMs: 25_000,
    body: JSON.stringify({
      model: llm.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.2,
      max_tokens: 400,
    }),
  });

  if (!res.ok) return previousSummary;
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() ?? previousSummary;
}

// ---------------------------------------------------------------------------
// Live suggestions — the core call
// ---------------------------------------------------------------------------

export async function generateSuggestions(
  transcriptChunks: TranscriptChunk[],
  phase: MeetingPhase,
  previousPreviews: string[],
  rollingSummary: string,
): Promise<Suggestion[]> {
  const { settings } = useStore.getState();

  // Number each chunk so the LLM can cite which ones it's grounding each
  // suggestion in. The LLM returns 1-based indices into this list.
  const numberedTranscript = transcriptChunks
    .map((c, i) => `[${i + 1}] ${c.text}`)
    .join('\n');

  const transcriptBlock = rollingSummary
    ? `## Meeting summary so far (context only, not citable)\n${rollingSummary}\n\n## Recent transcript lines (citable)\n${numberedTranscript}`
    : numberedTranscript;

  const prompt = fillTemplate(settings.liveSuggestionPrompt, {
    PHASE_STRATEGY: getPhaseStrategy(phase),
    PREVIOUS_SUGGESTIONS: formatPreviousSuggestions(previousPreviews),
    TRANSCRIPT: transcriptBlock,
  });

  const llm = getLlmConfig();
  const res = await fetchWithTimeout(llm.url, {
    method: 'POST',
    headers: llm.headers,
    timeoutMs: 25_000,
    body: JSON.stringify({
      model: llm.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.7,
      max_tokens: 2000,
      response_format: { type: 'json_object' },
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    console.error(`[${llm.provider}] suggestion API error:`, res.status, err);
    throw new Error(`${llm.provider} ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = await res.json();
  const raw = data.choices?.[0]?.message?.content ?? '';

  const suggestions = parseSuggestions(raw, transcriptChunks);
  if (suggestions.length === 0) {
    console.warn('[groq] got 0 suggestions from response:', raw);
  }
  return suggestions;
}

/**
 * Robustly extract suggestions from an LLM response.
 * Handles: bare arrays, {suggestions:[]} wrappers, markdown fences, leading prose.
 *
 * If `sourceChunks` is provided, the parser maps any `source_lines` array the
 * LLM returned (1-based indices into the numbered transcript we sent) back to
 * chunk IDs. Out-of-range indices are dropped. Missing/invalid arrays → [].
 */
export function parseSuggestions(
  raw: string,
  sourceChunks?: TranscriptChunk[],
): Suggestion[] {
  const validCategories: SuggestionCategory[] = [
    'question', 'talking_point', 'answer', 'fact_check', 'clarification',
  ];

  // Strip markdown code fences if present
  let cleaned = raw.trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Fallback: extract first {...} or [...] substring
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    const arrMatch = cleaned.match(/\[[\s\S]*\]/);
    const candidate = objMatch?.[0] ?? arrMatch?.[0];
    if (!candidate) return [];
    try {
      parsed = JSON.parse(candidate);
    } catch {
      return [];
    }
  }

  // Unwrap {suggestions: [...]} shape
  let items: unknown[];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { suggestions?: unknown }).suggestions)
  ) {
    items = (parsed as { suggestions: unknown[] }).suggestions;
  } else {
    return [];
  }

  const suggestions = items
    .filter(
      (s): s is Record<string, unknown> =>
        typeof s === 'object' &&
        s !== null &&
        'preview' in s &&
        typeof (s as { preview: unknown }).preview === 'string' &&
        ((s as { preview: string }).preview).trim().length > 0,
    )
    .slice(0, 3)
    .map((s) => {
      // Models vary in how they name the citation field — accept any of these.
      const rawLines = s.source_lines ?? s.sourceLines ?? s.sources ?? s.lines ?? s.line_numbers;
      const sourceChunkIds = mapSourceLines(rawLines, sourceChunks);
      return {
        id: crypto.randomUUID(),
        category: validCategories.includes(s.category as SuggestionCategory)
          ? (s.category as SuggestionCategory)
          : 'talking_point',
        preview: (s.preview as string).trim(),
        detail: '',
        timestamp: Date.now(),
        sourceChunkIds,
      };
    });

  // Drop underfilled batches so the UI never renders 1 or 2 cards. Empty
  // batches already follow this path upstream; this just extends it to
  // partial batches so cadence failures are silent rather than half-shown.
  if (suggestions.length < 3) return [];
  return suggestions;
}

/**
 * Map LLM-returned 1-based line numbers to transcript chunk IDs, dropping
 * invalid ones. Accepts numbers or numeric strings (some models stringify).
 */
function mapSourceLines(
  sourceLines: unknown,
  sourceChunks: TranscriptChunk[] | undefined,
): string[] {
  if (!sourceChunks || !Array.isArray(sourceLines)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of sourceLines) {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
    if (!Number.isInteger(n)) continue;
    const chunk = sourceChunks[n - 1]; // 1-based
    if (!chunk || seen.has(chunk.id)) continue;
    seen.add(chunk.id);
    ids.push(chunk.id);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Detail answer — when a suggestion is clicked
// ---------------------------------------------------------------------------

export async function getDetailAnswer(
  suggestionPreview: string,
  transcript: string,
  onChunk: (text: string) => void,
  externalSignal?: AbortSignal,
): Promise<string> {
  const { settings } = useStore.getState();

  const prompt = fillTemplate(settings.detailAnswerPrompt, {
    TRANSCRIPT: transcript,
    SUGGESTION: suggestionPreview,
  });

  const llm = getLlmConfig();
  streamingInFlight++;
  try {
    const res = await fetchWithTimeout(llm.url, {
      method: 'POST',
      headers: llm.headers,
      timeoutMs: 60_000, // streaming can legitimately run tens of seconds
      externalSignal,
      body: JSON.stringify({
        model: llm.model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.5,
        max_tokens: 800,
        stream: true,
      }),
    });

    if (!res.ok) throw new Error('Detail answer failed');
    return await streamResponse(res, onChunk, externalSignal);
  } finally {
    streamingInFlight--;
  }
}

// ---------------------------------------------------------------------------
// Chat — free-form questions
// ---------------------------------------------------------------------------

export async function sendChatMessage(
  question: string,
  transcript: string,
  chatHistory: { role: string; content: string }[],
  onChunk: (text: string) => void,
  externalSignal?: AbortSignal,
): Promise<string> {
  const { settings } = useStore.getState();

  const historyStr = chatHistory
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
    .join('\n');

  const prompt = fillTemplate(settings.chatPrompt, {
    TRANSCRIPT: transcript,
    CHAT_HISTORY: historyStr || '(no previous messages)',
    QUESTION: question,
  });

  const llm = getLlmConfig();
  streamingInFlight++;
  try {
    const res = await fetchWithTimeout(llm.url, {
      method: 'POST',
      headers: llm.headers,
      timeoutMs: 60_000,
      externalSignal,
      body: JSON.stringify({
        model: llm.model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.5,
        max_tokens: 800,
        stream: true,
      }),
    });

    if (!res.ok) throw new Error('Chat failed');
    return await streamResponse(res, onChunk, externalSignal);
  } finally {
    streamingInFlight--;
  }
}

// ---------------------------------------------------------------------------
// SSE stream reader
// ---------------------------------------------------------------------------

async function streamResponse(
  res: Response,
  onChunk: (accumulated: string) => void,
  externalSignal?: AbortSignal,
): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('No response body');

  // If the caller aborts mid-stream, release the reader so the underlying
  // TCP connection closes immediately — otherwise we keep consuming the
  // response even though the UI has moved on.
  const cancelOnAbort = () => reader.cancel().catch(() => {});
  if (externalSignal) {
    if (externalSignal.aborted) cancelOnAbort();
    else externalSignal.addEventListener('abort', cancelOnAbort, { once: true });
  }

  const decoder = new TextDecoder();
  let accumulated = '';
  let buffer = '';

  while (true) {
    if (externalSignal?.aborted) break;
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (payload === '[DONE]') break;

      try {
        const json = JSON.parse(payload);
        const delta = json.choices?.[0]?.delta?.content;
        if (delta) {
          accumulated += delta;
          onChunk(accumulated);
        }
      } catch {
        // skip malformed chunks
      }
    }
  }

  return accumulated;
}
