import type { AskWords } from '../../src/shared/ask.ts';

/** A question's words as one string. */
export const plain = (words: AskWords): string => words.map((part) => (typeof part === 'string' ? part : part.site)).join('');
