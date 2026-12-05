// Editing a shell's input line as a Mac text field is edited (components/terminal.ts uses it).
// Two halves, both free of xterm.js so that they can be tested on plain rows:
//
// - `editAction`: what a key does there (⌥← a word, ⌘← the start, ⌥⌫ a word back, ⇧← a selection, ⌘↑ the command
//   before). Only where the line is the shell's (`where.line`): in a full-screen program the key is xterm.js's own.
// - `inputLine` and its helpers: which cells on screen are the text being typed, how many characters lie between the
//   cursor and a place on it (a click, the end of a selection), and the arrows that walk that far.
//
// A shell moves its cursor one character per arrow, whatever the character's width: a wide character (日本) takes two
// cells and one arrow; a cell xterm.js leaves empty where a wide character did not fit at the end of a row is no
// character at all.

/** A key, as the keyboard event gives it. */
export interface KeyLike {
  readonly type: string;
  readonly key: string;
  readonly code?: string;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export type EditAction =
  /** ⌥← / ⌥→ a word, ⌘← / ⌘→ an end of the input. */
  | { kind: 'move'; to: 'word' | 'end'; dir: -1 | 1 }
  /** ⌥⌫ / ⌥⌦ a word, ⌘⌫ / ⌘⌦ to an end of the input. */
  | { kind: 'delete'; to: 'word' | 'end'; dir: -1 | 1 }
  /** ⇧ with an arrow: a selection on the input line grows or shrinks by a character, a word or to an end. */
  | { kind: 'select'; unit: 'char' | 'word' | 'line'; dir: -1 | 1 }
  /** ⌘↑ / ⌘↓: the command before or after in the scrollback. */
  | { kind: 'jump'; dir: -1 | 1 }
  /** ⌫ or ⌦ while a selection lies on the input line: it goes. */
  | { kind: 'delete-selection' }
  /** ← or → while such a selection stands: the cursor goes to that end of it, as in a text field. */
  | { kind: 'collapse'; dir: -1 | 1 }
  /** A character typed (or an input method begun) while such a selection stands: it replaces the selection. */
  | { kind: 'replace' }
  /** Nothing of ours: xterm.js handles the key as it always did. */
  | null;

/** ESC and DEL, the bytes the line editors' bindings are made of. */
const ESC = '\u001b';
const DEL = '\u007f';
/** The key code a key event carries while an input method handles it. */
const PROCESS_KEY = 229;

/**
 * What a key does on the input line. `where.line`: the screen is the shell's (the normal screen, no program that reads
 * the mouse or draws full screen); `where.selection`: a selection lies wholly on the input line.
 */
export function editAction(event: KeyLike, where: { line: boolean; selection: boolean }): EditAction {
  if (event.type !== 'keydown' || !where.line || event.isComposing === true) return null;
  const { key, altKey: alt, metaKey: meta, ctrlKey: ctrl, shiftKey: shift } = event;
  if (ctrl) return null;
  const arrow = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
  if (where.selection) {
    if (!alt && !meta && !shift && (key === 'Backspace' || key === 'Delete')) return { kind: 'delete-selection' };
    if (arrow !== 0 && !alt && !meta && !shift) return { kind: 'collapse', dir: arrow };
    if (!meta && (event.keyCode === PROCESS_KEY || [...key].length === 1)) return { kind: 'replace' };
  }
  if (arrow !== 0 && shift) {
    if (alt && meta) return null;
    return { kind: 'select', unit: meta ? 'line' : alt ? 'word' : 'char', dir: arrow };
  }
  if (shift) return null;
  if (meta && alt) return null;
  if (arrow !== 0 && (alt || meta)) return { kind: 'move', to: alt ? 'word' : 'end', dir: arrow };
  if ((key === 'ArrowUp' || key === 'ArrowDown') && meta) return { kind: 'jump', dir: key === 'ArrowUp' ? -1 : 1 };
  if ((key === 'Backspace' || key === 'Delete') && (alt || meta)) return { kind: 'delete', to: alt ? 'word' : 'end', dir: key === 'Backspace' ? -1 : 1 };
  return null;
}

/**
 * The keys for a move or a delete when the input on screen is known: arrows and ⌫, which every line editor takes alike
 * (zsh and bash, emacs and vi keymaps), and words as a Mac text field has them (zsh's own ESC f stops at the start of
 * the next word, and its ESC DEL takes "fix/this" whole). Forward deletion is arrows and then ⌫: zsh binds nothing to
 * the Delete key's own sequence by default.
 */
export function editKeys(line: Pick<InputLine, 'chars' | 'cursor'>, action: { kind: 'move' | 'delete'; to: 'word' | 'end'; dir: -1 | 1 }, applicationCursor: boolean): string {
  const target = action.to === 'word' ? wordFrom(line, line.cursor, action.dir) : action.dir < 0 ? 0 : line.chars.length;
  if (action.kind === 'move') return arrows(line.cursor, target, applicationCursor);
  if (action.dir < 0) return backspaces(line.cursor - target);
  return arrows(line.cursor, target, applicationCursor) + backspaces(target - line.cursor);
}

/**
 * The bytes for a move or a delete when the input on screen is not known (a prompt whose end is not found): the ones
 * readline (bash) and zle (zsh) bind in their default emacs keymaps, as iTerm2's "Natural Text Editing" sends them.
 * ESC b / ESC f a word, ^A / ^E an end, ESC DEL a word back, ESC d a word on, ^U / ^K to an end (zsh's ^U takes the
 * whole line).
 */
export function editBytes(action: { kind: 'move' | 'delete'; to: 'word' | 'end'; dir: -1 | 1 }): string {
  if (action.kind === 'move') return action.to === 'word' ? `${ESC}${action.dir < 0 ? 'b' : 'f'}` : action.dir < 0 ? '\u0001' : '\u0005';
  if (action.to === 'word') return action.dir < 0 ? `${ESC}${DEL}` : `${ESC}d`;
  return action.dir < 0 ? '\u0015' : '\u000b';
}

// ----- the input line on screen -------------------------------------------------------------------------------------

/** One cell as the buffer holds it. */
export interface CellLike {
  /** '' for a cell nothing was written to (xterm.js's null cell), ' ' for a written space. */
  readonly chars: string;
  /** 1, 2 for the first cell of a wide character, 0 for the cell it covers. */
  readonly width: number;
  /** Drawn dim or in the grey of a suggestion (zsh-autosuggestions draws its guess in colour 8). */
  readonly faint: boolean;
}

export interface RowLike {
  /** The row continues the one above it (the line was longer than the screen is wide). */
  readonly wrapped: boolean;
  readonly cells: readonly CellLike[];
}

export interface Place {
  /** Column, from 0. */
  readonly x: number;
  /** Row of the buffer (scrollback included), from 0. */
  readonly y: number;
}

/** A character of the input: where it starts and how many cells it takes. */
export interface LineChar extends Place {
  readonly width: number;
  readonly text: string;
}

export interface InputLine {
  readonly cols: number;
  /** Where the input begins (the cell right after the prompt). */
  readonly start: Place;
  /** The characters of the input, in reading order. */
  readonly chars: readonly LineChar[];
  /** How many of them lie before the cursor. */
  readonly cursor: number;
  /** The rows of the whole line, prompt included. */
  readonly top: number;
  readonly bottom: number;
}

/** What tells a prompt's end when nothing else does: the last mark of the usual prompts and the space after it. */
export const PROMPT_ENDS: readonly string[] = ['% ', '$ ', '# ', '> ', '❯ ', '➜ ', 'λ ', '» '];

const blank = (cell: CellLike | undefined): boolean => cell === undefined || cell.chars === '' || cell.chars === ' ';

/**
 * Whether row `y` continues the row above: the terminal wrapped it, or the row above has a character (not a space) in
 * its last cell. zsh draws a long line by moving to the next row itself, and tmux redraws by placing the cursor, so the
 * terminal's own mark is often missing. Spaces do not count: zsh fills the row before its first prompt with them
 * (PROMPT_SP). A row of output exactly as wide as the screen is taken for a wrapped one.
 */
export function continues(row: (y: number) => RowLike | undefined, y: number): boolean {
  const here = row(y);
  if (!here || y <= 0) return false;
  if (here.wrapped) return true;
  const above = row(y - 1)?.cells;
  const last = above?.[above.length - 1];
  return last !== undefined && last.width > 0 && !blank(last);
}

/** The rows a line spans: up from `y` while a row continues the one above, down while the next continues it. */
export function lineRows(row: (y: number) => RowLike | undefined, y: number): { top: number; bottom: number } {
  let top = y;
  while (continues(row, top)) top -= 1;
  let bottom = y;
  while (continues(row, bottom + 1)) bottom += 1;
  return { top, bottom };
}

/**
 * Where the input begins on the cursor's line: a place known for it (the shell's own mark, OSC 133;B, or where the first
 * key on this line was typed) when it lies on that line before the cursor; else right after the first prompt end on the
 * line before the cursor (`ends`, the ones learned first); else null (not known: the caller takes the cursor, and nothing to its left can be reached).
 */
export function inputStart(row: (y: number) => RowLike | undefined, cols: number, cursor: Place, known: readonly Place[], ends: readonly string[]): Place | null {
  const { top, bottom } = lineRows(row, cursor.y);
  const linear = (p: Place): number => p.y * cols + p.x;
  for (const place of known) if (place.y >= top && place.y <= bottom && linear(place) <= linear(cursor)) return place;
  // The text of the line up to the cursor, cell by cell, to find a prompt's end in.
  let text = '';
  const at: Place[] = [];
  for (let y = top; y <= cursor.y; y += 1) {
    const cells = row(y)?.cells ?? [];
    const last = y === cursor.y ? Math.min(cursor.x, cols) : cols;
    for (let x = 0; x < last; x += 1) {
      const cell = cells[x];
      if (cell?.width === 0) continue;
      text += cell?.chars || ' ';
      at.push({ x, y });
    }
  }
  let best = -1;
  for (const end of ends) {
    const found = text.indexOf(end);
    if (found !== -1 && (best === -1 || found < best)) best = found + end.length;
  }
  if (best === -1) return null;
  // The cell after the prompt's end: the next character's place, or the cursor when the input is empty.
  return at[best] ?? cursor;
}

/**
 * The input on the cursor's line: its characters from `start` to the end of what was typed. Left out at the end: empty
 * cells, a suggestion drawn faint after the cursor (zsh-autosuggestions: → would take it), and a right prompt (zsh's
 * RPROMPT: text at the right edge of a line that has one row, apart from the input by two blanks or more). The cursor
 * may stand past the last character (a space typed last): the input reaches it.
 */
export function inputLine(row: (y: number) => RowLike | undefined, cols: number, cursor: Place, start: Place): InputLine {
  const { top, bottom } = lineRows(row, cursor.y);
  const linear = (p: Place): number => p.y * cols + p.x;
  const cells: Array<LineChar & { faint: boolean; blank: boolean }> = [];
  for (let y = start.y; y <= bottom; y += 1) {
    const line = row(y)?.cells ?? [];
    for (let x = y === start.y ? start.x : 0; x < cols; x += 1) {
      const cell = line[x];
      if (!cell || cell.width === 0 || cell.chars === '') continue;
      cells.push({ x, y, width: Math.max(1, cell.width), text: cell.chars, faint: cell.faint, blank: blank(cell) });
    }
  }
  const after = (c: Place): boolean => linear(c) >= linear(cursor);
  const trimBlanks = (): void => {
    while (cells.length > 0 && cells[cells.length - 1]!.blank && after(cells[cells.length - 1]!)) cells.pop();
  };
  trimBlanks();
  // A right prompt: the line has one row, its last text ends at the right edge, and a gap of three cells or more (blank
  // or never written) parts it from what comes before (the input, or the prompt when nothing is typed yet).
  if (top === bottom) {
    const text = cells.filter((cell) => !cell.blank);
    const last = text[text.length - 1];
    if (last && last.x + last.width >= cols - 2) {
      for (let i = text.length - 1; i >= 0; i -= 1) {
        const previous = text[i - 1];
        const end = previous ? previous.x + previous.width : start.x;
        if (text[i]!.x - end < 3) continue;
        if (after(text[i]!)) {
          cells.length = cells.indexOf(text[i]!);
          trimBlanks();
        }
        break;
      }
    }
  }
  // A suggestion drawn faint after the cursor.
  while (cells.length > 0 && cells[cells.length - 1]!.faint && after(cells[cells.length - 1]!)) cells.pop();
  trimBlanks();
  const chars: LineChar[] = cells.map(({ x, y, width, text }) => ({ x, y, width, text }));
  return { cols, start, chars, cursor: indexAt({ cols, chars }, cursor), top, bottom };
}

/**
 * How many characters of the line lie before a place: a place on a character counts as before it (a click on a letter
 * puts the cursor in front of it, on either half of a wide one), a place past the last character counts them all.
 */
export function indexAt(line: Pick<InputLine, 'cols' | 'chars'>, place: Place): number {
  const target = place.y * line.cols + place.x;
  let count = 0;
  for (const char of line.chars) {
    const end = char.y * line.cols + char.x + char.width - 1;
    if (end < target) count += 1;
    else break;
  }
  return count;
}

/** Whether a place lies on one of the rows of the cursor's line (prompt included). */
export function onLine(line: Pick<InputLine, 'top' | 'bottom'>, place: Place): boolean {
  return place.y >= line.top && place.y <= line.bottom;
}

/** The arrows that take a shell's cursor from one character index to another (application cursor mode says ESC O). */
export function arrows(from: number, to: number, applicationCursor: boolean): string {
  const step = `\u001b${applicationCursor ? 'O' : '['}${to < from ? 'D' : 'C'}`;
  return step.repeat(Math.abs(to - from));
}

/** ⌫ that many times: what deletes characters before the cursor in every line editor. */
export function backspaces(count: number): string {
  return DEL.repeat(Math.max(0, count));
}

const WORD = /[\p{L}\p{N}_]/u;

/** The index a word move from `index` lands on, as readline's words go (letters, digits and _). */
export function wordFrom(line: Pick<InputLine, 'chars'>, index: number, dir: -1 | 1): number {
  const word = (i: number): boolean => WORD.test(line.chars[i]?.text ?? '');
  let i = index;
  if (dir < 0) {
    while (i > 0 && !word(i - 1)) i -= 1;
    while (i > 0 && word(i - 1)) i -= 1;
  } else {
    const n = line.chars.length;
    while (i < n && !word(i)) i += 1;
    while (i < n && word(i)) i += 1;
  }
  return i;
}

/** The cells to select for the characters [from, to): the first cell and how many cells, in reading order. */
export function cellsOf(line: Pick<InputLine, 'cols' | 'chars'>, from: number, to: number): { x: number; y: number; length: number } | null {
  const a = line.chars[Math.min(from, to)];
  const b = line.chars[Math.max(from, to) - 1];
  if (!a || !b || from === to) return null;
  const start = a.y * line.cols + a.x;
  const end = b.y * line.cols + b.x + b.width;
  return { x: a.x, y: a.y, length: end - start };
}

/**
 * The characters [from, to) a selection covers, when it lies on the input and covers at least one of them; null when
 * any of it lies elsewhere (the prompt, output, a row below). `end` is the place right after the selection.
 */
export function selectedRange(line: InputLine, start: Place, end: Place): { from: number; to: number } | null {
  const linear = (p: Place): number => p.y * line.cols + p.x;
  const a = linear(start);
  const b = linear(end);
  if (b <= a || line.chars.length === 0) return null;
  if (a < linear(line.start)) return null;
  const last = line.chars[line.chars.length - 1]!;
  if (b > linear(last) + last.width) return null;
  const from = indexAt(line, start);
  const to = indexAt(line, { x: (b - 1) % line.cols, y: Math.floor((b - 1) / line.cols) }) + 1;
  return to > from ? { from, to: Math.min(to, line.chars.length) } : null;
}
