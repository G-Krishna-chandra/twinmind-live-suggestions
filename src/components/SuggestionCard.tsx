import type { Suggestion, SuggestionCategory } from '../types';
import { CATEGORY_LABELS } from '../prompts';

const CATEGORY_COLORS: Record<SuggestionCategory, string> = {
  question: 'bg-blue-500/15 text-blue-400 ring-blue-500/30',
  talking_point: 'bg-purple-500/15 text-purple-400 ring-purple-500/30',
  answer: 'bg-green-500/15 text-green-400 ring-green-500/30',
  fact_check: 'bg-amber-500/15 text-amber-400 ring-amber-500/30',
  clarification: 'bg-cyan-500/15 text-cyan-400 ring-cyan-500/30',
};

const CATEGORY_ICONS: Record<SuggestionCategory, string> = {
  question: '?',
  talking_point: '💬',
  answer: '→',
  fact_check: '✓',
  clarification: '💡',
};

interface SuggestionCardProps {
  suggestion: Suggestion;
  onClick: (suggestion: Suggestion) => void;
  onHoverChange?: (ids: string[] | null) => void;
  /** Called when the user clicks the "X lines cited" footer to jump the transcript panel to the first cited line. */
  onJumpToSource?: (ids: string[]) => void;
}

export default function SuggestionCard({
  suggestion,
  onClick,
  onHoverChange,
  onJumpToSource,
}: SuggestionCardProps) {
  const colorClass = CATEGORY_COLORS[suggestion.category];
  const hasSources = suggestion.sourceChunkIds.length > 0;

  // The outer element is a div (not a button) because the "X lines cited"
  // footer is itself a button — nesting interactive elements breaks a11y
  // and produces invalid HTML. We wire keyboard activation manually below
  // so the outer element still behaves like a button for Enter/Space.
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onClick(suggestion)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick(suggestion);
        }
      }}
      onMouseEnter={() => hasSources && onHoverChange?.(suggestion.sourceChunkIds)}
      onMouseLeave={() => hasSources && onHoverChange?.(null)}
      className="w-full text-left p-3 rounded-xl bg-surface-raised hover:bg-surface-overlay
                 ring-1 ring-border hover:ring-accent/30 transition-all duration-150
                 group cursor-pointer animate-slide-up
                 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <div className="flex items-start gap-2">
        <span
          className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded-full ring-1 font-medium ${colorClass}`}
        >
          {CATEGORY_ICONS[suggestion.category]} {CATEGORY_LABELS[suggestion.category]}
        </span>
      </div>
      <p className="text-sm text-gray-200 mt-2 leading-relaxed group-hover:text-white transition-colors">
        {suggestion.preview}
      </p>
      <div className="flex items-center justify-between mt-1.5">
        <p className="text-[10px] text-gray-600 group-hover:text-gray-400 transition-colors">
          Click for details →
        </p>
        {hasSources && (
          <button
            type="button"
            onClick={(e) => {
              // Stop the outer card's click — we want to jump the transcript,
              // not open the detail answer.
              e.stopPropagation();
              onJumpToSource?.(suggestion.sourceChunkIds);
            }}
            onMouseEnter={(e) => {
              // Keep the hover highlight sticky while the pointer is on
              // the footer — it sits inside the card so the card's own
              // onMouseEnter already fired, but re-asserting is safe and
              // makes intent obvious.
              e.stopPropagation();
              onHoverChange?.(suggestion.sourceChunkIds);
            }}
            title="Jump to cited lines in transcript"
            className="text-[10px] text-gray-700 group-hover:text-accent-light hover:!text-accent
                       transition-colors inline-flex items-center gap-1 cursor-pointer
                       focus:outline-none focus-visible:text-accent"
          >
            {suggestion.sourceChunkIds.length === 1
              ? '1 line cited'
              : `${suggestion.sourceChunkIds.length} lines cited`}
            <span aria-hidden="true">↑</span>
          </button>
        )}
      </div>
    </div>
  );
}
