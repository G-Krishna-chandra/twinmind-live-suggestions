/** A single transcript chunk captured from the mic. */
export interface TranscriptChunk {
  id: string;
  text: string;
  timestamp: number;
}

/** Category of a live suggestion — drives prompt variety. */
export type SuggestionCategory =
  | 'question'      // question to ask
  | 'talking_point' // what to say next
  | 'answer'        // answer to a question just asked
  | 'fact_check'    // fact-checking a claim
  | 'clarification'; // clarifying info

/** A single suggestion card. */
export interface Suggestion {
  id: string;
  category: SuggestionCategory;
  preview: string;   // short text shown on the card (value even without clicking)
  detail: string;    // expanded answer shown in chat when clicked
  timestamp: number;
  /** IDs of the transcript chunks the LLM cited as grounding for this suggestion. */
  sourceChunkIds: string[];
}

/** A batch of 3 suggestions from one refresh cycle. */
export interface SuggestionBatch {
  id: string;
  suggestions: Suggestion[];
  timestamp: number;
}

/** A single chat message (user question or AI answer). */
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  isStreaming?: boolean;
}

/** Editable settings persisted in localStorage. */
export interface Settings {
  groqApiKey: string;
  transcriptionModel: string;
  suggestionModel: string;
  liveSuggestionPrompt: string;
  detailAnswerPrompt: string;
  chatPrompt: string;
  suggestionContextWindow: number; // how many recent chunks to include
  detailContextWindow: number;     // how many chunks for expanded answers
  refreshInterval: number;         // seconds between auto-refresh

  // Optional OpenRouter override for chat/completion calls. If set, all
  // suggestion/phase/summary/chat calls route through OpenRouter and
  // `openrouterModel` is used instead of `suggestionModel`. Transcription
  // always stays on Groq (OpenRouter doesn't offer Whisper).
  openrouterApiKey: string;
  openrouterModel: string;
}

/** Phase of the meeting detected from transcript flow. */
export type MeetingPhase =
  | 'opening'
  | 'discussion'
  | 'decision'
  | 'wrap_up';
