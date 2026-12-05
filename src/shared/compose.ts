// Markdown as one writes it in a conversation's field (T3 Code's composer: "Lines starting with `- `, `1. `, `- [ ] `,
// `> ` ... become lists, task lists, quotes ...; ``` followed by Enter opens a code block"), in Mozel's way: the field
// stays a plain field (so typing, selecting and composing stay the system's, Japanese input among them) and the words
// stay exactly as written; only these keys write for the user:
// - Shift and Return in a list or a quote goes on with it (the next number, an empty box); on an empty item it goes out
//   one level, then out of the list.
// - Tab nests a list item under the one above, Shift and Tab moves it back out.
// - Return after ``` (a fence alone on its line) opens a block, closing it below; inside a block Return starts a new
//   line at the line's indentation, and Tab or Shift and Tab indent the lines chosen. Return on the closing fence sends.
// Pure: the edit is worked out here and the field applies it (main/renderer: `insertText`, so undo keeps it).

export interface MarkdownEdit {
  /** The span replaced, and what replaces it. */
  from: number;
  to: number;
  insert: string;
  /** What is chosen afterwards (a caret when they are equal). */
  selectFrom: number;
  selectTo: number;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const OPENER = /^ {0,3}(`{3,}|~{3,})[\w+#.-]*\s*$/;
const ITEM = /^(\s*)([-*+]|(\d{1,9})([.)]))(\s+)(\[[ xX]\]\s+)?/;
const QUOTE = /^(\s*)((?:>\s?)+)/;

export function markdownKey(text: string, start: number, end: number, key: 'Enter' | 'Tab', shift: boolean): MarkdownEdit | null {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const breakAt = text.indexOf('\n', start);
  const lineEnd = breakAt === -1 ? text.length : breakAt;
  const line = text.slice(lineStart, lineEnd);
  // Inside a fenced block: an odd number of fences above this line.
  const fencesAbove = lineStart === 0 ? 0 : text.slice(0, lineStart - 1).split('\n').filter((above) => FENCE.test(above)).length;
  const inside = fencesAbove % 2 === 1;
  const isFence = FENCE.test(line);
  const caret = (at: number, insert: string, from = at, to = at): MarkdownEdit => ({ from, to, insert, selectFrom: from + insert.length, selectTo: from + insert.length });

  if (key === 'Enter' && !shift) {
    if (start !== end) return null;
    // In a block: a new line where this one's words begin.
    if (inside && !isFence) return caret(start, `\n${/^[ \t]*/.exec(line)![0]}`);
    // ``` alone on its line, the caret at its end: the block opens, closed below, the caret inside.
    if (!inside && start === lineEnd && OPENER.test(line)) {
      const marks = FENCE.exec(line)![1]!;
      const insert = `\n\n${marks}`;
      return { from: start, to: start, insert, selectFrom: start + 1, selectTo: start + 1 };
    }
    return null;
  }

  if (key === 'Enter' && shift) {
    if (start !== end || inside) return null;
    const item = ITEM.exec(line);
    if (item) {
      const [whole, indent = '', marker = '', number, dot = '.', space = ' ', box] = item;
      // An empty item: out one level, then out of the list.
      if (line.slice(whole.length).trim() === '' && start === lineEnd) {
        if (indent.length >= 2) return { from: lineStart, to: lineStart + 2, insert: '', selectFrom: start - 2, selectTo: start - 2 };
        return { from: lineStart, to: lineEnd, insert: '', selectFrom: lineStart, selectTo: lineStart };
      }
      const next = number !== undefined ? `${Number(number) + 1}${dot}` : marker;
      return caret(start, `\n${indent}${next}${space.includes('\t') ? ' ' : space}${box ? '[ ] ' : ''}`);
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      const sign = quote[0].endsWith(' ') ? quote[0] : `${quote[0]} `;
      if (line.slice(quote[0].length).trim() === '' && start === lineEnd) return { from: lineStart, to: lineEnd, insert: '', selectFrom: lineStart, selectTo: lineStart };
      return caret(start, `\n${sign}`);
    }
    return null;
  }

  // Tab: the lines chosen in a block, or a list item, in by two spaces; with Shift, out by up to two.
  const lastBreak = text.indexOf('\n', end > start && text[end - 1] === '\n' ? end - 1 : end);
  const blockEnd = lastBreak === -1 ? text.length : lastBreak;
  const lines = text.slice(lineStart, blockEnd).split('\n');
  const inBlock = inside && !isFence;
  const listItem = ITEM.test(line);
  if (!inBlock && !(listItem && lines.length === 1)) return null;
  let movedFirst = 0;
  let moved = 0;
  const changed = lines.map((one, n) => {
    if (!shift) {
      if (n === 0) movedFirst = 2;
      moved += 2;
      return `  ${one}`;
    }
    const out = /^( {1,2}|\t)/.exec(one)?.[0].length ?? 0;
    if (n === 0) movedFirst = -out;
    moved -= out;
    return one.slice(out);
  });
  if (moved === 0) return null;
  const insert = changed.join('\n');
  // Lines chosen from a line's start stay chosen whole (a second Tab moves the same lines); a caret moves with its words.
  const selectFrom = start === lineStart && start !== end ? lineStart : Math.max(lineStart, start + movedFirst);
  const selectTo = start === end ? selectFrom : Math.max(selectFrom, end + moved);
  return { from: lineStart, to: blockEnd, insert, selectFrom, selectTo };
}
