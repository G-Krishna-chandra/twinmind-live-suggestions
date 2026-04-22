import { useCallback, useEffect, useRef } from 'react';
import { useStore } from './store';
import { AudioCapture } from './audio';
import {
  transcribeAudio,
  detectPhase,
  generateSuggestions,
  updateRollingSummary,
  isStreamingInFlight,
} from './groq';
import Header from './components/Header';
import TranscriptPanel from './components/TranscriptPanel';
import SuggestionsPanel from './components/SuggestionsPanel';
import ChatPanel from './components/ChatPanel';
import SettingsModal from './components/SettingsModal';
import type { SuggestionBatch } from './types';

/** Minimum number of new transcript chunks required before generating a batch. */
const MIN_NEW_CHUNKS_FOR_BATCH = 2;

/**
 * Single-flight guard: a new chunk arrives every ~8s, and a pipeline call can
 * take up to ~25s on a slow LLM. Without this, calls overlap and the later
 * one's `finally` prematurely clears `isGenerating` even though the earlier
 * one is still running, leaving the UI stuck. This guard makes overlapping
 * pipeline invocations no-op.
 */
let pipelineInFlight = false;

/**
 * Runs the post-transcription pipeline: phase detection + suggestion generation
 * in parallel for minimum latency. Rolling summary fires in the background.
 *
 * Scoping: only sends transcript lines added SINCE the last successful batch
 * (`lastGeneratedUpToIndex`). This ensures each batch covers a disjoint
 * window of the conversation, so suggestions always focus on what was just
 * said rather than rehashing lines from 30 seconds ago. Prior context is
 * available via the rolling summary.
 *
 * If `opts.fromIndex` is provided (e.g. manual refresh), it overrides the
 * tracked cutoff — letting the user deliberately regenerate over recent context.
 *
 * @returns 'generated' | 'waiting' | 'empty' so the caller can distinguish
 * "no new speech yet" from "LLM returned nothing" from "success".
 */
async function runSuggestionPipeline(
  opts: { fromIndex?: number } = {},
): Promise<'generated' | 'waiting' | 'empty'> {
  if (pipelineInFlight) return 'waiting';
  pipelineInFlight = true;

  try {
    const state = useStore.getState();
    const {
      settings,
      phase: lastPhase,
      rollingSummary,
      setPhase,
      setRollingSummary,
      addSuggestionBatch,
      getAllPreviousPreviews,
      transcript,
      lastGeneratedUpToIndex,
      setLastGeneratedUpToIndex,
    } = state;

    if (!settings.groqApiKey) return 'waiting';

    const startIndex = opts.fromIndex ?? lastGeneratedUpToIndex;
    const endIndex = transcript.length;
    const newChunks = transcript.slice(startIndex, endIndex);

    // Not enough fresh content to justify a new batch — wait for more speech.
    if (newChunks.length < MIN_NEW_CHUNKS_FOR_BATCH) return 'waiting';

    // Cap at the configured window size in case the user paused for a long
    // time and then hit manual refresh; beyond that, rolling summary carries
    // the older context.
    const citableChunks = newChunks.slice(-settings.suggestionContextWindow);
    const recentTranscript = citableChunks.map((c) => c.text).join('\n\n');

    // Fire phase detection + suggestion generation in parallel.
    // Suggestions use the previous phase — one cycle stale, but phase changes
    // rarely enough that this is imperceptible and saves ~200ms of sequential RTT.
    // Each suggestion comes back with its own sourceChunkIds citing exactly
    // which transcript lines the LLM used to ground it.
    const [phase, suggestions] = await Promise.all([
      detectPhase(recentTranscript),
      generateSuggestions(citableChunks, lastPhase, getAllPreviousPreviews(), rollingSummary),
    ]);

    setPhase(phase);

    // Advance the cutoff regardless of outcome — if the LLM returned empty,
    // retrying on the same content just produces another empty. The rolling
    // summary preserves context for future batches.
    setLastGeneratedUpToIndex(endIndex);

    if (suggestions.length > 0) {
      const batch: SuggestionBatch = {
        id: crypto.randomUUID(),
        suggestions,
        timestamp: Date.now(),
      };
      addSuggestionBatch(batch);
    }

    // Rolling summary: fire-and-forget, non-blocking. Refresh every ~8
    // sentences — but skip entirely while a streaming call (detail answer /
    // chat) is in flight. Those streams already consume the LLM's TPM budget;
    // firing a summary call in parallel is what causes suggestion cadence to
    // stutter when the user clicks a card. The summary will catch up on the
    // next pipeline tick after the stream finishes.
    if (endIndex > 0 && endIndex % 8 === 0 && !isStreamingInFlight()) {
      updateRollingSummary(rollingSummary, recentTranscript)
        .then((s) => setRollingSummary(s))
        .catch(() => {
          /* best-effort */
        });
    }

    return suggestions.length > 0 ? 'generated' : 'empty';
  } finally {
    pipelineInFlight = false;
  }
}

export default function App() {
  const audioRef = useRef<AudioCapture | null>(null);
  const {
    isRecording,
    setRecording,
    settings,
    showSettings,
    addTranscriptText,
    getRecentTranscript,
    isGenerating,
    setGenerating,
  } = useStore();

  // Process an audio chunk: transcribe → split into sentences → pipeline.
  // Audio chunks arrive faster than the LLM round-trip, so multiple
  // transcribeAudio() calls can be in flight concurrently. That's fine —
  // they all just append sentences. But we serialize the suggestion pipeline
  // via the module-level pipelineInFlight guard so `isGenerating` can't
  // ping-pong.
  const processAudioChunk = useCallback(
    async (blob: Blob) => {
      const state = useStore.getState();
      if (!state.settings.groqApiKey) return;

      try {
        const text = await transcribeAudio(blob);
        if (!text || text.length < 3) return;

        addTranscriptText(text);
        state.setLastError(null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('Transcription error:', err);
        state.setLastError(msg);
        return;
      }

      // Watchdog on the pipeline itself — not transcription. Inner fetches
      // already have timeouts; this is a belt-and-suspenders guard.
      const watchdog = setTimeout(() => {
        console.warn('[app] pipeline watchdog fired, clearing isGenerating');
        setGenerating(false);
      }, 45_000);

      setGenerating(true);
      try {
        const result = await runSuggestionPipeline();
        if (result === 'empty') {
          console.debug('[app] LLM returned no suggestions for this batch');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('Pipeline error:', err);
        state.setLastError(msg);
      } finally {
        clearTimeout(watchdog);
        setGenerating(false);
      }
    },
    [addTranscriptText, setGenerating],
  );

  // Manual refresh: flush audio if recording, else regenerate on existing transcript.
  // Refresh is the user's explicit "try again" — we ignore the cutoff and
  // force the pipeline to consider the last N chunks, even if they were
  // already covered by a prior batch.
  const handleRefresh = useCallback(async () => {
    if (isGenerating) return;

    if (audioRef.current && isRecording) {
      audioRef.current.flush();
      return;
    }

    const state = useStore.getState();
    if (state.transcript.length === 0) return;

    const fromIndex = Math.max(
      0,
      state.transcript.length - state.settings.suggestionContextWindow,
    );

    setGenerating(true);
    try {
      state.setLastError(null);
      await runSuggestionPipeline({ fromIndex });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Refresh error:', err);
      useStore.getState().setLastError(msg);
    } finally {
      setGenerating(false);
    }
  }, [isGenerating, isRecording, setGenerating]);

  const toggleRecording = useCallback(async () => {
    if (isRecording) {
      audioRef.current?.stop();
      audioRef.current = null;
      setRecording(false);
    } else {
      if (!settings.groqApiKey) {
        useStore.getState().setShowSettings(true);
        return;
      }
      const capture = new AudioCapture(processAudioChunk, settings.refreshInterval);
      audioRef.current = capture;
      await capture.start();
      setRecording(true);
    }
  }, [isRecording, settings.groqApiKey, settings.refreshInterval, processAudioChunk, setRecording]);

  useEffect(() => {
    audioRef.current?.setInterval(settings.refreshInterval);
  }, [settings.refreshInterval]);

  return (
    <div className="flex flex-col h-screen bg-surface text-gray-100">
      <Header
        isRecording={isRecording}
        onToggleRecording={toggleRecording}
        onRefresh={handleRefresh}
        isGenerating={isGenerating}
      />

      <main className="flex flex-1 overflow-hidden">
        <div className="w-1/3 border-r border-border flex flex-col">
          <TranscriptPanel />
        </div>
        <div className="w-1/3 border-r border-border flex flex-col">
          <SuggestionsPanel />
        </div>
        <div className="w-1/3 flex flex-col">
          <ChatPanel />
        </div>
      </main>

      {showSettings && <SettingsModal />}
    </div>
  );
}
