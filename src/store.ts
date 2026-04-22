import { create } from 'zustand';
import type {
  ChatMessage,
  MeetingPhase,
  Settings,
  SuggestionBatch,
  TranscriptChunk,
} from './types';
import {
  DEFAULT_LIVE_SUGGESTION_PROMPT,
  DEFAULT_DETAIL_ANSWER_PROMPT,
  DEFAULT_CHAT_PROMPT,
} from './prompts';
import { splitIntoSentences } from './sentences';

// ---------------------------------------------------------------------------
// Default settings
// ---------------------------------------------------------------------------

const DEFAULT_SETTINGS: Settings = {
  groqApiKey: '',
  transcriptionModel: 'whisper-large-v3',
  suggestionModel: 'openai/gpt-oss-120b',
  liveSuggestionPrompt: DEFAULT_LIVE_SUGGESTION_PROMPT,
  detailAnswerPrompt: DEFAULT_DETAIL_ANSWER_PROMPT,
  chatPrompt: DEFAULT_CHAT_PROMPT,
  // Bigger context windows in tokens-of-chunks (chunks are now sentence-sized).
  suggestionContextWindow: 30,
  detailContextWindow: 80,
  // Audio chunk cadence in seconds. Matches the assignment brief's ~30s spec.
  refreshInterval: 30,
  // OpenRouter fallback — leave blank to use Groq for LLM calls as well.
  openrouterApiKey: '',
  openrouterModel: 'openai/gpt-oss-120b',
};

// Legacy model IDs that were valid briefly but have since been renamed on Groq.
// Users with stale settings in localStorage would otherwise hit 404s silently.
const LEGACY_MODEL_MIGRATIONS: Record<string, string> = {
  'gpt-oss-120b': 'openai/gpt-oss-120b',
  'gpt-oss-20b': 'openai/gpt-oss-20b',
  'llama-3.1-8b-instant': 'llama-3.1-8b-instant', // still valid, no-op
};

// Sentinel string that only appears in the current suggestion prompt. If it's
// missing, the user has a stale prompt persisted from an older version and we
// need to replace it — otherwise the LLM won't include `source_lines` (silent
// failure) or won't know to focus on NEW lines only (stale suggestions).
// Bump this whenever the default prompt meaningfully changes.
const CURRENT_PROMPT_MARKER = 'NEW lines since your last batch';

// Legacy refresh cadence. An earlier version of the app defaulted to 8s for
// low-latency feedback; the assignment brief specifies ~30s, so existing
// users with the stale default get migrated up. Persists after first
// migration, so this branch is a no-op on subsequent loads.
const LEGACY_REFRESH_INTERVAL = 8;

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem('twinmind-settings');
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const merged = { ...DEFAULT_SETTINGS, ...parsed };
    let migrated = false;

    // Migrate stale model IDs so existing users don't get 404s.
    if (merged.suggestionModel && LEGACY_MODEL_MIGRATIONS[merged.suggestionModel]) {
      merged.suggestionModel = LEGACY_MODEL_MIGRATIONS[merged.suggestionModel];
      migrated = true;
    }

    // If the stored prompt pre-dates the citation feature, upgrade it to the
    // current default. This clobbers user edits, which is the acceptable
    // trade-off for an early-stage project where prompts are schema-coupled.
    if (!merged.liveSuggestionPrompt.includes(CURRENT_PROMPT_MARKER)) {
      merged.liveSuggestionPrompt = DEFAULT_LIVE_SUGGESTION_PROMPT;
      migrated = true;
    }

    // Refresh interval moved from 8s to 30s to match the brief.
    if (merged.refreshInterval === LEGACY_REFRESH_INTERVAL) {
      merged.refreshInterval = DEFAULT_SETTINGS.refreshInterval;
      migrated = true;
    }

    // Persist the migration so we only do it once.
    if (migrated) {
      localStorage.setItem('twinmind-settings', JSON.stringify(merged));
    }
    return merged;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

interface AppState {
  // Recording
  isRecording: boolean;
  setRecording: (v: boolean) => void;

  // Transcript
  transcript: TranscriptChunk[];
  /** Adds a transcribed audio chunk, split into sentence-level entries. */
  addTranscriptText: (text: string) => void;
  getFullTranscript: () => string;
  getRecentTranscript: (n?: number) => string;

  // Meeting phase
  phase: MeetingPhase;
  setPhase: (p: MeetingPhase) => void;

  // Rolling summary
  rollingSummary: string;
  setRollingSummary: (s: string) => void;

  // Suggestions
  suggestionBatches: SuggestionBatch[];
  addSuggestionBatch: (batch: SuggestionBatch) => void;
  getAllPreviousPreviews: () => string[];
  isGenerating: boolean;
  setGenerating: (v: boolean) => void;
  lastError: string | null;
  setLastError: (err: string | null) => void;
  /** Chunk IDs the user is hovering a suggestion or batch for — null means nothing highlighted. */
  highlightedChunkIds: string[] | null;
  setHighlightedChunkIds: (ids: string[] | null) => void;
  /**
   * Transcript index up to which we've already generated suggestions — i.e.,
   * "batch N covered lines [lastGeneratedUpToIndex..transcript.length)". The
   * next pipeline run sends only NEW lines after this index, so batches cover
   * disjoint transcript windows and don't keep re-suggesting stale content.
   */
  lastGeneratedUpToIndex: number;
  setLastGeneratedUpToIndex: (i: number) => void;

  // Chat
  chatMessages: ChatMessage[];
  addChatMessage: (msg: ChatMessage) => void;
  updateChatMessage: (id: string, content: string) => void;
  finishStreaming: (id: string) => void;

  // Settings
  settings: Settings;
  updateSettings: (partial: Partial<Settings>) => void;
  showSettings: boolean;
  setShowSettings: (v: boolean) => void;

  // Export
  exportSession: () => string;
}

export const useStore = create<AppState>((set, get) => ({
  // -- Recording --
  isRecording: false,
  setRecording: (v) => set({ isRecording: v }),

  // -- Transcript --
  transcript: [],
  addTranscriptText: (text) =>
    set((s) => {
      const sentences = splitIntoSentences(text);
      if (sentences.length === 0) return {};
      const timestamp = Date.now();
      const newEntries: TranscriptChunk[] = sentences.map((sentence) => ({
        id: crypto.randomUUID(),
        text: sentence,
        timestamp,
      }));
      return { transcript: [...s.transcript, ...newEntries] };
    }),
  getFullTranscript: () =>
    get()
      .transcript.map((c) => c.text)
      .join('\n\n'),
  getRecentTranscript: (n) => {
    const { transcript, settings } = get();
    const count = n ?? settings.suggestionContextWindow;
    return transcript
      .slice(-count)
      .map((c) => c.text)
      .join('\n\n');
  },

  // -- Phase --
  phase: 'opening',
  setPhase: (p) => set({ phase: p }),

  // -- Rolling summary --
  rollingSummary: '',
  setRollingSummary: (s) => set({ rollingSummary: s }),

  // -- Suggestions --
  suggestionBatches: [],
  addSuggestionBatch: (batch) =>
    set((s) => ({ suggestionBatches: [batch, ...s.suggestionBatches] })),
  getAllPreviousPreviews: () =>
    get()
      .suggestionBatches.flatMap((b) => b.suggestions.map((s) => s.preview))
      .slice(0, 9), // last 3 batches worth
  isGenerating: false,
  setGenerating: (v) => set({ isGenerating: v }),
  lastError: null,
  setLastError: (err) => set({ lastError: err }),
  highlightedChunkIds: null,
  setHighlightedChunkIds: (ids) => set({ highlightedChunkIds: ids }),
  lastGeneratedUpToIndex: 0,
  setLastGeneratedUpToIndex: (i) => set({ lastGeneratedUpToIndex: i }),

  // -- Chat --
  chatMessages: [],
  addChatMessage: (msg) =>
    set((s) => ({ chatMessages: [...s.chatMessages, msg] })),
  updateChatMessage: (id, content) =>
    set((s) => ({
      chatMessages: s.chatMessages.map((m) =>
        m.id === id ? { ...m, content } : m,
      ),
    })),
  finishStreaming: (id) =>
    set((s) => ({
      chatMessages: s.chatMessages.map((m) =>
        m.id === id ? { ...m, isStreaming: false } : m,
      ),
    })),

  // -- Settings --
  settings: loadSettings(),
  updateSettings: (partial) =>
    set((s) => {
      const updated = { ...s.settings, ...partial };
      localStorage.setItem('twinmind-settings', JSON.stringify(updated));
      return { settings: updated };
    }),
  showSettings: false,
  setShowSettings: (v) => set({ showSettings: v }),

  // -- Export --
  exportSession: () => {
    const { transcript, suggestionBatches, chatMessages } = get();
    const session = {
      exportedAt: new Date().toISOString(),
      transcript: transcript.map((c) => ({
        text: c.text,
        time: new Date(c.timestamp).toISOString(),
      })),
      suggestions: suggestionBatches.map((b) => ({
        time: new Date(b.timestamp).toISOString(),
        suggestions: b.suggestions.map((s) => ({
          category: s.category,
          preview: s.preview,
        })),
      })),
      chat: chatMessages.map((m) => ({
        role: m.role,
        content: m.content,
        time: new Date(m.timestamp).toISOString(),
      })),
    };
    return JSON.stringify(session, null, 2);
  },
}));
