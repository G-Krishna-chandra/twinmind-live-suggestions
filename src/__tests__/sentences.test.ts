import { describe, it, expect } from 'vitest';
import { splitIntoSentences } from '../sentences';

describe('splitIntoSentences', () => {
  it('returns empty array for empty input', () => {
    expect(splitIntoSentences('')).toEqual([]);
    expect(splitIntoSentences('   ')).toEqual([]);
  });

  it('splits on period', () => {
    expect(splitIntoSentences('Hello. World.')).toEqual(['Hello.', 'World.']);
  });

  it('splits on question marks and exclamation marks', () => {
    expect(splitIntoSentences('Hi! How are you? Fine.')).toEqual([
      'Hi!',
      'How are you?',
      'Fine.',
    ]);
  });

  it('captures trailing incomplete sentence', () => {
    expect(splitIntoSentences('Hello. World')).toEqual(['Hello.', 'World']);
  });

  it('returns single chunk when no terminator found', () => {
    expect(splitIntoSentences('no terminator here')).toEqual([
      'no terminator here',
    ]);
  });

  it('handles multiple consecutive terminators (ellipsis-like)', () => {
    expect(splitIntoSentences('What?! Seriously.')).toEqual([
      'What?!',
      'Seriously.',
    ]);
  });

  it('trims whitespace from each sentence', () => {
    expect(splitIntoSentences('  First.   Second.  ')).toEqual([
      'First.',
      'Second.',
    ]);
  });

  it('handles a realistic transcript blob', () => {
    const input =
      "My name is Gianna. My name is Amy Gola. I'm a listener. So our first topic is beauty standards.";
    expect(splitIntoSentences(input)).toEqual([
      'My name is Gianna.',
      'My name is Amy Gola.',
      "I'm a listener.",
      'So our first topic is beauty standards.',
    ]);
  });
});
