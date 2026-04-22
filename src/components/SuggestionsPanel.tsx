import { useCallback, useRef } from 'react';
import { useStore } from '../store';
import { getDetailAnswer } from '../groq';
import SuggestionCard from './SuggestionCard';
import type { Suggestion } from '../types';

/** Dedup the union of sourceChunkIds across a list of suggestions, preserving order. */
function unionSources(suggestions: Suggestion[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of suggestions) {
    for (const id of s.sourceChunkIds) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

export default function SuggestionsPanel() {
  const suggestionBatches = useStore((s) => s.suggestionBatches);
  const isGenerating = useStore((s) => s.isGenerating);
  const addChatMessage = useStore((s) => s.addChatMessage);
  const updateChatMessage = useStore((s) => s.updateChatMessage);
  const finishStreaming = useStore((s) => s.finishStreaming);
  const settings = useStore((s) => s.settings);
  const lastError = useStore((s) => s.lastError);
  const setLastError = useStore((s) => s.setLastError);
  const setHighlightedChunkIds = useStore((s) => s.setHighlightedChunkIds);

  // Tracks the currently-streaming detail answer so clicking a new card
  // aborts the previous one. Without this, rapid clicks stack multiple
  // long-running streams against the LLM's token-per-minute budget and
  // cause the suggestion cadence to stall.
  const detailControllerRef = useRef<AbortController | null>(null);

  const scrollToFirstChunk = useCallback((chunkIds: string[]) => {
    if (chunkIds.length === 0) return;
    const transcript = useStore.getState().transcript;
    const first = transcript.find((c) => chunkIds.includes(c.id));
    if (!first) return;
    const el = document.querySelector<HTMLElement>(`[data-chunk-id="${first.id}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const jumpToBatchSource = useCallback(
    (batchId: string) => {
      const batch = useStore.getState().suggestionBatches.find((b) => b.id === batchId);
      if (!batch) return;
      scrollToFirstChunk(unionSources(batch.suggestions));
    },
    [scrollToFirstChunk],
  );

  const handleSuggestionClick = useCallback(
    async (suggestion: Suggestion) => {
      // Abort any previous in-flight detail stream. Without this, a user
      // tapping multiple cards quickly would stack long-running streams
      // against the LLM's TPM budget — the rolling-summary skip + this
      // abort together isolate detail-answer work from the suggestion
      // cadence so clicks never stall new batches.
      detailControllerRef.current?.abort();
      const controller = new AbortController();
      detailControllerRef.current = controller;

      // Add suggestion as user message
      addChatMessage({
        id: crypto.randomUUID(),
        role: 'user',
        content: suggestion.preview,
        timestamp: Date.now(),
      });

      // Add streaming placeholder for AI response
      const responseId = crypto.randomUUID();
      addChatMessage({
        id: responseId,
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        isStreaming: true,
      });

      try {
        const contextChunks = useStore.getState().transcript.slice(-settings.detailContextWindow);
        const transcript = contextChunks.map((c) => c.text).join('\n\n');

        await getDetailAnswer(
          suggestion.preview,
          transcript,
          (accumulated) => {
            updateChatMessage(responseId, accumulated);
          },
          controller.signal,
        );
      } catch (err) {
        // A deliberate abort from a newer click isn't a real failure —
        // leave whatever partial content was streamed so the user can
        // still read it.
        if ((err as Error)?.name !== 'AbortError') {
          updateChatMessage(responseId, 'Failed to generate detail. Please try again.');
        }
      } finally {
        finishStreaming(responseId);
        // Only clear the ref if it still points at our controller — a
        // subsequent click may have already replaced it.
        if (detailControllerRef.current === controller) {
          detailControllerRef.current = null;
        }
      }
    },
    [addChatMessage, updateChatMessage, finishStreaming, settings.detailContextWindow],
  );

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-border shrink-0 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-gray-300">Live Suggestions</h2>
        {isGenerating && (
          <span className="flex items-center gap-1.5 text-xs text-accent-light">
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse-dot" />
            Generating...
          </span>
        )}
      </div>

      {lastError && (
        <div className="mx-4 mt-3 p-2.5 rounded-lg bg-red-500/10 ring-1 ring-red-500/30 text-xs text-red-300 flex items-start gap-2 animate-fade-in">
          <span className="shrink-0">⚠</span>
          <div className="flex-1 min-w-0">
            <div className="font-medium mb-0.5">Error</div>
            <div className="text-red-300/80 break-words">{lastError}</div>
          </div>
          <button
            onClick={() => setLastError(null)}
            className="shrink-0 text-red-300/60 hover:text-red-200"
          >
            ×
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
        {suggestionBatches.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-gray-500 text-sm">
            <p className="text-2xl mb-2">✨</p>
            <p>Suggestions will appear here</p>
            <p className="text-xs mt-1 text-gray-600">
              3 fresh suggestions every {settings.refreshInterval}s
            </p>
          </div>
        ) : (
          suggestionBatches.map((batch) => {
            const batchUnion = unionSources(batch.suggestions);
            return (
              <div
                key={batch.id}
                className="space-y-2 -mx-2 px-2 py-1 rounded-lg"
              >
                <button
                  onClick={() => jumpToBatchSource(batch.id)}
                  onMouseEnter={() =>
                    batchUnion.length > 0 && setHighlightedChunkIds(batchUnion)
                  }
                  onMouseLeave={() => setHighlightedChunkIds(null)}
                  title="Hover to highlight cited lines · click to scroll transcript to them"
                  className="text-[10px] text-gray-600 hover:text-accent-light font-mono
                             inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  {new Date(batch.timestamp).toLocaleTimeString()}
                  {batchUnion.length > 0 && (
                    <span className="text-gray-700">· {batchUnion.length} lines cited ↑</span>
                  )}
                </button>
                {batch.suggestions.map((suggestion) => (
                  <SuggestionCard
                    key={suggestion.id}
                    suggestion={suggestion}
                    onClick={handleSuggestionClick}
                    onHoverChange={setHighlightedChunkIds}
                    onJumpToSource={scrollToFirstChunk}
                  />
                ))}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
