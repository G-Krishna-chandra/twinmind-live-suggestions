import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { useStore, loadSettings } from '../store';
import { DEFAULT_LIVE_SUGGESTION_PROMPT } from '../prompts';

describe('useStore', () => {
  beforeEach(() => {
    // Reset store to initial state
    useStore.setState({
      isRecording: false,
      transcript: [],
      phase: 'opening',
      rollingSummary: '',
      suggestionBatches: [],
      isGenerating: false,
      chatMessages: [],
    });
  });

  describe('transcript', () => {
    it('adds a sentence-level entry with id and timestamp', () => {
      useStore.getState().addTranscriptText('Hello world');
      const chunks = useStore.getState().transcript;
      expect(chunks).toHaveLength(1);
      expect(chunks[0].text).toBe('Hello world');
      expect(chunks[0].id).toBeTruthy();
      expect(chunks[0].timestamp).toBeGreaterThan(0);
    });

    it('splits a multi-sentence blob into separate entries', () => {
      useStore.getState().addTranscriptText('First sentence. Second sentence! Third?');
      const chunks = useStore.getState().transcript;
      expect(chunks).toHaveLength(3);
      expect(chunks.map((c) => c.text)).toEqual([
        'First sentence.',
        'Second sentence!',
        'Third?',
      ]);
    });

    it('gives all sentences from one call the same timestamp', () => {
      useStore.getState().addTranscriptText('One. Two. Three.');
      const chunks = useStore.getState().transcript;
      expect(chunks[0].timestamp).toBe(chunks[1].timestamp);
      expect(chunks[1].timestamp).toBe(chunks[2].timestamp);
    });

    it('getFullTranscript joins all entries', () => {
      useStore.getState().addTranscriptText('First.');
      useStore.getState().addTranscriptText('Second.');
      expect(useStore.getState().getFullTranscript()).toBe('First.\n\nSecond.');
    });

    it('getRecentTranscript respects window size', () => {
      for (let i = 0; i < 15; i++) {
        useStore.getState().addTranscriptText(`Chunk ${i} here.`);
      }
      const recent = useStore.getState().getRecentTranscript(10);
      const entries = recent.split('\n\n');
      expect(entries.length).toBe(10);
      // Last 10 of 15 entries = chunks 5..14
      expect(entries[0]).toBe('Chunk 5 here.');
      expect(entries[9]).toBe('Chunk 14 here.');
    });
  });

  describe('suggestions', () => {
    it('adds batches in reverse chronological order (newest first)', () => {
      useStore.getState().addSuggestionBatch({
        id: 'batch-1',
        suggestions: [],
        timestamp: 1000,
      });
      useStore.getState().addSuggestionBatch({
        id: 'batch-2',
        suggestions: [],
        timestamp: 2000,
      });
      const batches = useStore.getState().suggestionBatches;
      expect(batches[0].id).toBe('batch-2');
      expect(batches[1].id).toBe('batch-1');
    });

    it('getAllPreviousPreviews returns flattened preview strings', () => {
      useStore.getState().addSuggestionBatch({
        id: 'b1',
        suggestions: [
          { id: 's1', category: 'question', preview: 'Preview 1', detail: '', timestamp: 0, sourceChunkIds: [] },
          { id: 's2', category: 'answer', preview: 'Preview 2', detail: '', timestamp: 0, sourceChunkIds: [] },
        ],
        timestamp: 1000,
      });
      const previews = useStore.getState().getAllPreviousPreviews();
      expect(previews).toEqual(['Preview 1', 'Preview 2']);
    });
  });

  describe('chat', () => {
    it('adds and updates messages', () => {
      useStore.getState().addChatMessage({
        id: 'msg-1',
        role: 'assistant',
        content: 'Loading...',
        timestamp: Date.now(),
        isStreaming: true,
      });

      useStore.getState().updateChatMessage('msg-1', 'Full response');
      useStore.getState().finishStreaming('msg-1');

      const msg = useStore.getState().chatMessages[0];
      expect(msg.content).toBe('Full response');
      expect(msg.isStreaming).toBe(false);
    });
  });

  describe('settings migrations', () => {
    const storage = new Map<string, string>();

    beforeEach(() => {
      storage.clear();
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => void storage.set(k, v),
        removeItem: (k: string) => void storage.delete(k),
        clear: () => storage.clear(),
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('rewrites a stored refreshInterval of 8 to 30', () => {
      storage.set(
        'twinmind-settings',
        JSON.stringify({
          refreshInterval: 8,
          liveSuggestionPrompt: DEFAULT_LIVE_SUGGESTION_PROMPT,
        }),
      );

      const settings = loadSettings();
      expect(settings.refreshInterval).toBe(30);

      const persisted = JSON.parse(storage.get('twinmind-settings')!);
      expect(persisted.refreshInterval).toBe(30);
    });

    it('does not re-migrate after the value has already been rewritten', () => {
      storage.set(
        'twinmind-settings',
        JSON.stringify({
          refreshInterval: 30,
          liveSuggestionPrompt: DEFAULT_LIVE_SUGGESTION_PROMPT,
        }),
      );
      const before = storage.get('twinmind-settings');

      loadSettings();
      expect(storage.get('twinmind-settings')).toBe(before);
    });

    it('leaves other non-legacy refreshInterval values untouched', () => {
      storage.set(
        'twinmind-settings',
        JSON.stringify({
          refreshInterval: 15,
          liveSuggestionPrompt: DEFAULT_LIVE_SUGGESTION_PROMPT,
        }),
      );

      const settings = loadSettings();
      expect(settings.refreshInterval).toBe(15);
    });
  });

  describe('export', () => {
    it('produces valid JSON with all sections', () => {
      useStore.getState().addTranscriptText('Test transcript.');
      useStore.getState().addSuggestionBatch({
        id: 'b1',
        suggestions: [
          { id: 's1', category: 'question', preview: 'A suggestion', detail: '', timestamp: 0, sourceChunkIds: [] },
        ],
        timestamp: 1000,
      });
      useStore.getState().addChatMessage({
        id: 'c1',
        role: 'user',
        content: 'A question',
        timestamp: 1000,
      });

      const exported = JSON.parse(useStore.getState().exportSession());
      expect(exported.transcript).toHaveLength(1);
      expect(exported.suggestions).toHaveLength(1);
      expect(exported.chat).toHaveLength(1);
      expect(exported.exportedAt).toBeTruthy();
    });
  });
});
