// The colours of code in the review's diff: each line coloured by its kind of file, with the grammars of
// components/code-grammar.ts and the roles of shared/syntax-theme.ts (--syn-*). Each side of a hunk is read as one
// text, so that what spans lines (a comment, a string) keeps its colour: the lines as they are (added and kept)
// together, and the lines as they were (removed and kept) together.

import { classHighlighter, highlightCode } from '@lezer/highlight';
import { languageOf } from '../../shared/languages.ts';
import type { DiffRow } from '../../shared/diff-view.ts';
import { grammarOf } from './code-grammar.ts';

/** Past this many lines a diff is shown without colours: reading it whole would hold the page up. */
const COLOURED_ROWS_MAX = 6000;

/**
 * The code of each row without its mark (+, -, space), coloured; null for a row that is not code (a hunk's head) or where
 * the file's kind has no grammar.
 */
export function colourRows(path: string, rows: readonly DiffRow[]): Array<DocumentFragment | null> {
  const out: Array<DocumentFragment | null> = rows.map(() => null);
  const firstLine = rows.find((row) => row.kind === 'add' || row.kind === 'same')?.text.slice(1) ?? '';
  const grammar = grammarOf(languageOf(path, firstLine));
  if (!grammar || rows.length > COLOURED_ROWS_MAX) return out;
  const code = (row: DiffRow): boolean => (row.kind === 'add' || row.kind === 'del' || row.kind === 'same') && !row.text.startsWith('\\');
  // The rows of each hunk, then each side of it.
  const hunks: number[][] = [];
  rows.forEach((row, index) => {
    if (row.kind === 'hunk' || hunks.length === 0) hunks.push([]);
    if (code(row)) hunks[hunks.length - 1]!.push(index);
  });
  for (const hunk of hunks) {
    const now = hunk.filter((index) => rows[index]!.kind !== 'del');
    const was = hunk.filter((index) => rows[index]!.kind !== 'add');
    paint(now, (index) => rows[index]!.kind !== 'del');
    // The lines that were kept are coloured from the side as it is; the removed ones from the side as it was.
    paint(was, (index) => rows[index]!.kind === 'del');
  }
  return out;

  function paint(indexes: number[], keep: (index: number) => boolean): void {
    if (indexes.length === 0) return;
    const text = indexes.map((index) => rows[index]!.text.slice(1)).join('\n');
    const tree = grammar!.language.parser.parse(text);
    const parts: DocumentFragment[] = [document.createDocumentFragment()];
    highlightCode(
      text,
      tree,
      classHighlighter,
      (words, classes) => {
        const into = parts[parts.length - 1]!;
        if (classes === '') into.append(words);
        else {
          const span = document.createElement('span');
          span.className = classes;
          span.textContent = words;
          into.append(span);
        }
      },
      () => parts.push(document.createDocumentFragment()),
    );
    indexes.forEach((index, at) => {
      if (keep(index)) out[index] = parts[at] ?? null;
    });
  }
}
