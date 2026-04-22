import { describe, it, expect } from 'vitest';
import {
  fillTemplate,
  formatPreviousSuggestions,
  getPhaseStrategy,
  CATEGORY_LABELS,
  DEFAULT_LIVE_SUGGESTION_PROMPT,
} from '../prompts';
import type { MeetingPhase, SuggestionCategory } from '../types';

describe('fillTemplate', () => {
  it('replaces single placeholder', () => {
    expect(fillTemplate('Hello {NAME}', { NAME: 'World' })).toBe('Hello World');
  });

  it('replaces multiple placeholders', () => {
    const result = fillTemplate('{A} and {B}', { A: 'foo', B: 'bar' });
    expect(result).toBe('foo and bar');
  });

  it('replaces all occurrences of the same placeholder', () => {
    const result = fillTemplate('{X} then {X}', { X: 'same' });
    expect(result).toBe('same then same');
  });

  it('leaves unknown placeholders untouched', () => {
    expect(fillTemplate('{KNOWN} {UNKNOWN}', { KNOWN: 'yes' })).toBe('yes {UNKNOWN}');
  });
});

describe('formatPreviousSuggestions', () => {
  it('returns "(none yet)" for empty array', () => {
    expect(formatPreviousSuggestions([])).toBe('(none yet)');
  });

  it('formats suggestions as numbered list', () => {
    const result = formatPreviousSuggestions(['First', 'Second']);
    expect(result).toBe('1. First\n2. Second');
  });
});

describe('getPhaseStrategy', () => {
  const phases: MeetingPhase[] = ['opening', 'discussion', 'decision', 'wrap_up'];

  it('returns a non-empty string for every phase', () => {
    for (const phase of phases) {
      const strategy = getPhaseStrategy(phase);
      expect(strategy).toBeTruthy();
      expect(typeof strategy).toBe('string');
    }
  });

  it('opening strategy mentions agenda', () => {
    expect(getPhaseStrategy('opening').toLowerCase()).toContain('agenda');
  });

  it('wrap_up strategy mentions action items', () => {
    expect(getPhaseStrategy('wrap_up').toLowerCase()).toContain('action items');
  });

  it('decision strategy mentions options or consensus', () => {
    const s = getPhaseStrategy('decision').toLowerCase();
    expect(s).toMatch(/options|consensus/);
  });
});

describe('CATEGORY_LABELS', () => {
  const categories: SuggestionCategory[] = [
    'question', 'talking_point', 'answer', 'fact_check', 'clarification',
  ];

  it('has a label for every category', () => {
    for (const cat of categories) {
      expect(CATEGORY_LABELS[cat]).toBeTruthy();
    }
  });
});

describe('DEFAULT_LIVE_SUGGESTION_PROMPT', () => {
  it('contains all required template variables', () => {
    expect(DEFAULT_LIVE_SUGGESTION_PROMPT).toContain('{PHASE_STRATEGY}');
    expect(DEFAULT_LIVE_SUGGESTION_PROMPT).toContain('{PREVIOUS_SUGGESTIONS}');
    expect(DEFAULT_LIVE_SUGGESTION_PROMPT).toContain('{TRANSCRIPT}');
  });

  it('instructs for exactly 3 suggestions', () => {
    expect(DEFAULT_LIVE_SUGGESTION_PROMPT).toContain('exactly 3');
  });

  it('includes all suggestion categories', () => {
    const categories = ['question', 'talking_point', 'answer', 'fact_check', 'clarification'];
    for (const cat of categories) {
      expect(DEFAULT_LIVE_SUGGESTION_PROMPT).toContain(`"${cat}"`);
    }
  });
});
