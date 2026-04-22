import { describe, it, expect } from 'vitest';
import { parseSuggestions } from '../groq';

// Pad a list of suggestion objects to the parser's 3-item minimum so tests
// that focus on single-item behaviors (fence stripping, source_lines mapping,
// category defaulting, etc.) don't trip the underfilled-batch drop.
function padTo3<T>(items: T[]): T[] {
  const filler = { category: 'talking_point', preview: '_filler' } as unknown as T;
  const result = [...items];
  while (result.length < 3) result.push(filler);
  return result;
}

describe('parseSuggestions', () => {
  it('parses a clean {suggestions: [...]} object', () => {
    const raw = JSON.stringify({
      suggestions: [
        { category: 'question', preview: 'Ask about timelines' },
        { category: 'fact_check', preview: 'Verify the 30% number' },
        { category: 'answer', preview: 'Yes, we shipped last week' },
      ],
    });
    const result = parseSuggestions(raw);
    expect(result).toHaveLength(3);
    expect(result[0].category).toBe('question');
    expect(result[0].preview).toBe('Ask about timelines');
    expect(result[1].category).toBe('fact_check');
  });

  it('parses a bare array', () => {
    const raw = JSON.stringify([
      { category: 'question', preview: 'Q1' },
      { category: 'answer', preview: 'A1' },
      { category: 'talking_point', preview: 'T1' },
    ]);
    const result = parseSuggestions(raw);
    expect(result).toHaveLength(3);
  });

  it('strips markdown code fences', () => {
    const raw =
      '```json\n' +
      JSON.stringify({
        suggestions: padTo3([{ category: 'question', preview: 'Hi' }]),
      }) +
      '\n```';
    const result = parseSuggestions(raw);
    expect(result).toHaveLength(3);
    expect(result[0].preview).toBe('Hi');
  });

  it('extracts JSON from leading prose', () => {
    const raw =
      'Here are the suggestions:\n' +
      JSON.stringify({
        suggestions: padTo3([{ category: 'answer', preview: 'Yes' }]),
      });
    const result = parseSuggestions(raw);
    expect(result).toHaveLength(3);
    expect(result[0].category).toBe('answer');
  });

  it('caps at 3 suggestions even if more are returned', () => {
    const raw = JSON.stringify({
      suggestions: Array.from({ length: 5 }, (_, i) => ({
        category: 'question',
        preview: `P${i}`,
      })),
    });
    expect(parseSuggestions(raw)).toHaveLength(3);
  });

  it('defaults invalid categories to talking_point', () => {
    const raw = JSON.stringify({
      suggestions: padTo3([{ category: 'unknown_category', preview: 'Hi' }]),
    });
    const result = parseSuggestions(raw);
    expect(result[0].category).toBe('talking_point');
  });

  it('filters out entries missing preview', () => {
    const raw = JSON.stringify({
      suggestions: [
        { category: 'question' }, // no preview, filtered out
        { category: 'question', preview: 'Valid' },
        { category: 'answer', preview: 'Also valid' },
        { category: 'question', preview: '' }, // empty preview, filtered out
        { category: 'fact_check', preview: 'Third valid' },
      ],
    });
    const result = parseSuggestions(raw);
    expect(result).toHaveLength(3);
    expect(result.map((r) => r.preview)).toEqual(['Valid', 'Also valid', 'Third valid']);
  });

  it('returns empty array for malformed JSON', () => {
    expect(parseSuggestions('not json at all')).toEqual([]);
    expect(parseSuggestions('')).toEqual([]);
    expect(parseSuggestions('{"broken": ')).toEqual([]);
  });

  it('returns empty array for object without suggestions field', () => {
    const raw = JSON.stringify({ other: 'thing' });
    expect(parseSuggestions(raw)).toEqual([]);
  });

  it('trims whitespace from preview', () => {
    const raw = JSON.stringify({
      suggestions: padTo3([{ category: 'question', preview: '  Trimmed?  ' }]),
    });
    expect(parseSuggestions(raw)[0].preview).toBe('Trimmed?');
  });

  it('returns empty sourceChunkIds when no chunks are provided', () => {
    const raw = JSON.stringify({
      suggestions: padTo3([{ category: 'question', preview: 'Hi', source_lines: [1, 2] }]),
    });
    expect(parseSuggestions(raw)[0].sourceChunkIds).toEqual([]);
  });

  it('maps source_lines (1-based) to chunk IDs when chunks are provided', () => {
    const chunks = [
      { id: 'a', text: 'Chunk A', timestamp: 0 },
      { id: 'b', text: 'Chunk B', timestamp: 0 },
      { id: 'c', text: 'Chunk C', timestamp: 0 },
    ];
    const raw = JSON.stringify({
      suggestions: padTo3([{ category: 'question', preview: 'Hi', source_lines: [1, 3] }]),
    });
    const result = parseSuggestions(raw, chunks);
    expect(result[0].sourceChunkIds).toEqual(['a', 'c']);
  });

  it('drops out-of-range or non-integer source_lines', () => {
    const chunks = [
      { id: 'a', text: 'Chunk A', timestamp: 0 },
      { id: 'b', text: 'Chunk B', timestamp: 0 },
    ];
    const raw = JSON.stringify({
      suggestions: padTo3([
        { category: 'question', preview: 'Hi', source_lines: [0, 1, 99, 'x', 2.5, 2] },
      ]),
    });
    const result = parseSuggestions(raw, chunks);
    // 0 is invalid (1-based), 99 out of range, 'x' wrong type, 2.5 non-integer
    expect(result[0].sourceChunkIds).toEqual(['a', 'b']);
  });

  it('dedups repeated source_lines', () => {
    const chunks = [
      { id: 'a', text: 'Chunk A', timestamp: 0 },
      { id: 'b', text: 'Chunk B', timestamp: 0 },
    ];
    const raw = JSON.stringify({
      suggestions: padTo3([{ category: 'question', preview: 'Hi', source_lines: [1, 1, 2, 1] }]),
    });
    expect(parseSuggestions(raw, chunks)[0].sourceChunkIds).toEqual(['a', 'b']);
  });

  it('returns empty sourceChunkIds when source_lines is missing or wrong type', () => {
    const chunks = [{ id: 'a', text: 'Chunk A', timestamp: 0 }];
    const raw = JSON.stringify({
      suggestions: padTo3([
        { category: 'question', preview: 'No field' },
        { category: 'answer', preview: 'Wrong type', source_lines: 'nope' },
      ]),
    });
    const result = parseSuggestions(raw, chunks);
    expect(result[0].sourceChunkIds).toEqual([]);
    expect(result[1].sourceChunkIds).toEqual([]);
  });

  it('drops underfilled batches below the 3-item minimum', () => {
    // 2 valid items after filtering should yield an empty batch, not a
    // half-shown 2-card render. Same graceful-silence path as empty batches.
    const raw = JSON.stringify({
      suggestions: [
        { category: 'question', preview: 'Only two' },
        { category: 'answer', preview: 'valid items' },
      ],
    });
    expect(parseSuggestions(raw)).toEqual([]);
  });

  it('drops batches that fall below 3 after filtering invalid entries', () => {
    // 5 raw items but only 2 survive the preview filter — should drop.
    const raw = JSON.stringify({
      suggestions: [
        { category: 'question' }, // no preview
        { category: 'question', preview: 'Valid 1' },
        { category: 'question', preview: '' }, // empty
        { category: 'answer', preview: 'Valid 2' },
        { preview: '   ' }, // whitespace-only
      ],
    });
    expect(parseSuggestions(raw)).toEqual([]);
  });
});
