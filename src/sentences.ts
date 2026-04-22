/**
 * Split a transcript blob into individual sentence-level chunks.
 * Keeps terminators attached to their sentence. Handles trailing
 * incomplete sentences (common when Whisper cuts mid-thought).
 */
export function splitIntoSentences(text: string): string[] {
  const t = text.trim();
  if (!t) return [];

  const sentences: string[] = [];
  // Match sequences ending in sentence terminator followed by whitespace or end.
  const regex = /[^.!?]+[.!?]+(?=\s|$)/g;
  let lastEnd = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(t)) !== null) {
    const s = match[0].trim();
    if (s) sentences.push(s);
    lastEnd = match.index + match[0].length;
  }

  // Capture trailing partial sentence (no terminator yet)
  if (lastEnd < t.length) {
    const trailing = t.slice(lastEnd).trim();
    if (trailing) sentences.push(trailing);
  }

  // Fallback: if regex found nothing, return whole text
  if (sentences.length === 0) return [t];

  return sentences;
}
