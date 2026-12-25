// Words on a terminal's rows, and the cells they stand in: Find, and the paths that are links (the window's terminal,
// renderer/components/terminal.ts; the history tmux keeps, main/pty.ts). A wide character (日本) takes two cells, so a
// place in a row's text is not its column; and a line longer than the screen is wide stands on several rows, so a word
// may begin on one and end on the next. Pure.

export interface TextRow {
  /** The row's text without the blank cells at its end. */
  readonly text: string;
  /** It goes on from the row above. */
  readonly wrapped: boolean;
  /** Width 2 for a wide character, 0 for the cell it covers; no characters for a cell never written. */
  cell(x: number): { readonly chars: string; readonly width: number } | undefined;
}

/** Cells in reading order: where they begin, and how many they are (over the end of a row, on to the next). */
interface Span {
  readonly row: number;
  readonly col: number;
  readonly length: number;
}

/** A line of output whole, from the row it begins on. */
interface TextLine {
  readonly top: number;
  readonly rows: readonly TextRow[];
  readonly text: string;
}

/** The line that row `y` is part of; null past the last row. */
export function lineAt(row: (y: number) => TextRow | undefined, y: number): TextLine | null {
  let top = y;
  let first = row(top);
  if (!first) return null;
  while (first.wrapped && top > 0) {
    const above = row(top - 1);
    if (!above) break;
    first = above;
    top -= 1;
  }
  const rows = [first];
  for (let next = row(top + 1); next?.wrapped; next = row(top + rows.length)) rows.push(next);
  return { top, rows, text: rows.length === 1 ? first.text : rows.map((one) => one.text).join('') };
}

/** The cells of the characters `index` to `index + length` of a line's text (at least one). */
export function spanOf(line: TextLine, cols: number, index: number, length: number): Span {
  const place = (at: number): { row: number; col: number; width: number } => {
    let start = 0;
    let k = 0;
    while (k < line.rows.length - 1 && start + line.rows[k]!.text.length <= at) {
      start += line.rows[k]!.text.length;
      k += 1;
    }
    let seen = start;
    let x = 0;
    for (let cell = line.rows[k]!.cell(0); cell !== undefined; cell = line.rows[k]!.cell(x)) {
      if (cell.width > 0) {
        seen += cell.chars.length || 1;
        if (seen > at) return { row: k, col: x, width: cell.width };
      }
      x += 1;
    }
    return { row: k, col: x, width: 1 };
  };
  const from = place(index);
  const to = place(index + length - 1);
  return { row: line.top + from.row, col: from.col, length: (to.row - from.row) * cols + to.col + to.width - from.col };
}

/** Rows known by their text alone (what tmux prints of a pane): each character counts as one cell. */
export function plainRows(rows: readonly string[], wrapped: readonly boolean[]): (y: number) => TextRow | undefined {
  return (y) => {
    const text = rows[y];
    return text === undefined ? undefined : { text, wrapped: wrapped[y] === true, cell: (x) => (x < text.length ? { chars: text[x]!, width: 1 } : undefined) };
  };
}

/**
 * The match to show: from the one shown now (`shown`) the next or the one before, round the ends; without one, the first
 * at or below row `top`, else the last. -1 when there is none.
 */
export function pickMatch(matches: readonly Span[], cols: number, top: number, shown: { row: number; col: number } | null, forward: boolean): number {
  const from = shown ? shown.row * cols + shown.col : top * cols - 1;
  const place = (one: Span): number => one.row * cols + one.col;
  const found = forward || !shown ? matches.findIndex((one) => place(one) > from) : matches.findLastIndex((one) => place(one) < from);
  return found !== -1 ? found : shown && forward ? Math.min(0, matches.length - 1) : matches.length - 1;
}

/** Lower case with every character in its place (one letter alone, İ, becomes two). */
function lower(text: string): string {
  const all = text.toLowerCase();
  return all.length === text.length ? all : [...text].map((char) => (char.toLowerCase().length === char.length ? char.toLowerCase() : char)).join('');
}

/** Every place of `words` in the first `count` rows, whatever the case, `most` at most. */
export function findWords(row: (y: number) => TextRow | undefined, count: number, cols: number, words: string, most = 5000): Span[] {
  const wanted = lower(words);
  const out: Span[] = [];
  for (let y = 0; y < count && out.length < most; ) {
    const line = lineAt(row, y);
    if (!line) break;
    const text = lower(line.text);
    for (let at = text.indexOf(wanted); at !== -1 && out.length < most; at = text.indexOf(wanted, at + wanted.length)) out.push(spanOf(line, cols, at, wanted.length));
    y = line.top + line.rows.length;
  }
  return out;
}
