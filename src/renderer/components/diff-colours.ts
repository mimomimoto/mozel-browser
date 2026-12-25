// Syntax colours for the review's diff, using components/code-grammar.ts and the --syn-* roles. Each side of a hunk
// is parsed as one text so that what spans lines (a comment, a string) keeps its colour: added and kept lines together,
// removed and kept lines together.

import { classHighlighter, highlightCode } from '@lezer/highlight';
import { languageOf } from '../../shared/languages.ts';
import type { DiffRow } from '../../shared/diff-view.ts';
import { grammarOf } from './code-grammar.ts';

/** Past this many lines a diff is shown without colours: parsing it would block the page. */
const COLOURED_ROWS_MAX = 6000;

/** Each row's code without its +/-/space mark, coloured; null for a hunk header or a file kind without a grammar. */
export function colourRows(path: string, rows: readonly DiffRow[]): Array<DocumentFragment | null> {
  const out: Array<DocumentFragment | null> = rows.map(() => null);
  const firstLine = rows.find((row) => row.kind === 'add' || row.kind === 'same')?.text.slice(1) ?? '';
  const grammar = grammarOf(languageOf(path, firstLine));
  if (!grammar || rows.length > COLOURED_ROWS_MAX) return out;
  const code = (row: DiffRow): boolean => (row.kind === 'add' || row.kind === 'del' || row.kind === 'same') && !row.text.startsWith('\\');
  const hunks: number[][] = [];
  rows.forEach((row, index) => {
    if (row.kind === 'hunk' || hunks.length === 0) hunks.push([]);
    if (code(row)) hunks[hunks.length - 1]!.push(index);
  });
  for (const hunk of hunks) {
    const now = hunk.filter((index) => rows[index]!.kind !== 'del');
    const was = hunk.filter((index) => rows[index]!.kind !== 'add');
    paint(now, (index) => rows[index]!.kind !== 'del');
    // Kept lines take their colours from the new side, removed lines from the old side.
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
