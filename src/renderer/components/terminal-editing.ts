// The line at a shell's prompt, edited as a Mac text field is:
// a click on it moves the cursor there, ⌥← / ⌥→ go by words and ⌘← / ⌘→ to the ends, ⌥⌫ / ⌘⌫ / ⌥⌦ delete, a
// selection on it (a drag, ⇧ with an arrow) is deleted by ⌫ and replaced by what is typed, and ⌘↑ / ⌘↓ go to the command
// before or after. The arithmetic is lib/term-editing.ts; this file reads the terminal and sends the keys.
//
// What is the shell's: outside tmux, the normal screen (a program on the alternate screen, or one that reads the mouse
// for clicks, keeps every key and click as xterm.js gives them). Inside tmux the terminal is always on tmux's alternate
// screen and tmux reads the mouse, so the pane's own state is what counts (main asks tmux: `info.pane`, and once more
// before a click moves anything). A click moves the cursor only while the shell itself holds the terminal (no program in
// its foreground, asked of main at the click).

import type { IMarker, Terminal } from '@xterm/xterm';
import type { PtySessionInfo, TmuxPaneState } from '../../shared/ipc.ts';
import { arrows, backspaces, cellsOf, editAction, editBytes, editKeys, indexAt, inputLine, inputStart, lineRows, onLine, PROMPT_ENDS, selectedRange, wordFrom, type CellLike, type InputLine, type Place, type RowLike } from '../lib/term-editing.ts';

/** A press that ends within this distance and time is a click, not a drag. */
const CLICK_PX = 4;
const CLICK_MS = 600;
/** Marks of commands kept for ⌘↑ / ⌘↓ (the oldest go first). */
const MARKS_MAX = 1000;
/** Prompts seen inside tmux, searched for when tmux knows of no prompt marks. */
const PROMPTS_MAX = 30;

export interface LineEditingDeps {
  /** The session as main last told it (inside tmux: `tmux` and `pane`). */
  session: () => PtySessionInfo | undefined;
  /** Bytes for the program, in order with what the terminal itself sends. */
  send: (data: string) => void;
  /** Whether the shell holds the terminal now, and the tmux pane's state, asked anew (`term:edit-state`). */
  editState: () => Promise<{ prompt: boolean | null; pane: TmuxPaneState | null }>;
  /** ⌘↑ / ⌘↓ inside tmux (`term:prompt-jump`). */
  jumpInTmux: (back: boolean, prompts: string[]) => Promise<unknown>;
}

export interface LineEditing {
  /** The terminal's key handler (after the input method's guard): false keeps the key from xterm.js. */
  key: (event: KeyboardEvent) => boolean;
  /** What the user sent to the program (keys, a paste), before it goes: where the input began, and Enter. */
  typed: (data: string) => void;
  dispose: () => void;
}

/** A place on a row kept by a marker, so that it follows the row when the scrollback moves. */
interface Kept {
  marker: IMarker;
  x: number;
  buffer: 'normal' | 'alternate';
}

export function lineEditing(term: Terminal, el: HTMLElement, deps: LineEditingDeps): LineEditing {
  /** Where the first key on the current line was typed: the input's start. */
  let typedAt: Kept | null = null;
  /** Where the shell said its input begins (OSC 133;B). */
  let shellStart: Kept | null = null;
  /** The ends of prompts seen here (the two cells before an input's start), tried before the usual ones. */
  const ends: string[] = [];
  /** Rows of commands (Enter at the prompt) and prompts the shell marked (OSC 133;A): where ⌘↑ / ⌘↓ go. */
  const commandMarks: IMarker[] = [];
  const promptMarks: IMarker[] = [];
  /** The text of prompts seen inside tmux. */
  const prompts: string[] = [];
  /** A selection made with ⇧ and an arrow: characters of the input, the fixed end and the moving one. */
  let keySelection: { anchor: number; head: number; shown: string } | null = null;
  /** The command ⌘↑ / ⌘↓ went to last, and the viewport's top then (scrolled since: start again from the bottom). */
  let jumped: { line: number; top: number } | null = null;
  let press: { x: number; y: number; at: number; tmux: boolean } | null = null;

  const bufferKind = (): 'normal' | 'alternate' => term.buffer.active.type;
  const tmuxPane = (): { tmux: boolean; pane: TmuxPaneState | null } => {
    const info = deps.session();
    return { tmux: Boolean(info?.tmux), pane: info?.pane ?? null };
  };

  /** The screen is the shell's: keys (and, with `click`, presses) are the line's, not a program's. */
  const shellScreen = (click: boolean, pane = tmuxPane()): boolean => {
    if (pane.tmux) return pane.pane !== null && !pane.pane.alternate && !pane.pane.mode && !(click && pane.pane.mouse);
    if (bufferKind() !== 'normal') return false;
    return !(click && term.modes.mouseTrackingMode !== 'none');
  };

  const row = (y: number): RowLike | undefined => {
    const line = term.buffer.active.getLine(y);
    if (!line) return undefined;
    const cells: CellLike[] = [];
    const scratch = term.buffer.active.getNullCell();
    for (let x = 0; x < term.cols; x += 1) {
      const cell = line.getCell(x, scratch);
      if (!cell) break;
      const grey = cell.isFgPalette() && (cell.getFgColor() === 8 || (cell.getFgColor() >= 240 && cell.getFgColor() <= 246));
      cells.push({ chars: cell.getChars(), width: cell.getWidth(), faint: cell.isDim() !== 0 || grey });
    }
    return { wrapped: line.isWrapped, cells };
  };

  const cursor = (): Place => {
    const buffer = term.buffer.active;
    return { x: buffer.cursorX, y: buffer.baseY + buffer.cursorY };
  };

  const placeOf = (kept: Kept | null): Place | null => (kept && !kept.marker.isDisposed && kept.marker.line >= 0 && kept.buffer === bufferKind() ? { x: kept.x, y: kept.marker.line } : null);

  const keep = (place: Place): Kept => ({ marker: term.registerMarker(place.y - cursor().y), x: place.x, buffer: bufferKind() });

  /** The input on the cursor's line, and whether its start is known (else it begins at the cursor). */
  const input = (): { line: InputLine; known: boolean } => {
    const at = cursor();
    const known = [placeOf(shellStart), placeOf(typedAt)].filter((p): p is Place => p !== null);
    const start = inputStart(row, term.cols, at, known, [...ends, ...PROMPT_ENDS]);
    return { line: inputLine(row, term.cols, at, start ?? at), known: start !== null };
  };

  const learnEnd = (start: Place): void => {
    if (start.x < 2) return;
    const cells = row(start.y)?.cells ?? [];
    const end = `${cells[start.x - 2]?.chars ?? ''}${cells[start.x - 1]?.chars || ' '}`;
    if (end.trim() === '' || end.length !== 2 || ends.includes(end)) return;
    ends.unshift(end);
    ends.length = Math.min(ends.length, 4);
  };

  const clearKeySelection = (): void => {
    if (keySelection && term.getSelection() === keySelection.shown) term.clearSelection();
    keySelection = null;
  };

  // ----- a selection on the input ---------------------------------------------------------------------------------

  /** The characters a selection covers when it lies wholly on the input. */
  const selection = (line: InputLine): { from: number; to: number } | null => {
    if (!term.hasSelection()) return null;
    const range = term.getSelectionPosition();
    if (!range) return null;
    return selectedRange(line, { x: range.start.x, y: range.start.y }, { x: range.end.x, y: range.end.y });
  };

  /** The cursor goes to the end of the selection, and back over it with ⌫: the selected characters are gone. */
  const deleteRange = (line: InputLine, range: { from: number; to: number }): void => {
    send(arrows(line.cursor, range.to, term.modes.applicationCursorKeysMode) + backspaces(range.to - range.from));
    keySelection = null;
    term.clearSelection();
  };

  const select = (line: InputLine, unit: 'char' | 'word' | 'line', dir: -1 | 1): void => {
    const current = keySelection && term.getSelection() === keySelection.shown ? keySelection : null;
    const mouse = current ? null : selection(line);
    let anchor = current?.anchor ?? (mouse ? (dir < 0 ? mouse.to : mouse.from) : line.cursor);
    let head = current?.head ?? (mouse ? (dir < 0 ? mouse.from : mouse.to) : line.cursor);
    if (mouse && current === null && dir < 0 && head === mouse.from) [anchor, head] = [mouse.to, mouse.from];
    head = unit === 'char' ? head + dir : unit === 'word' ? wordFrom(line, head, dir) : dir < 0 ? 0 : line.chars.length;
    head = Math.max(0, Math.min(line.chars.length, head));
    const cells = cellsOf(line, anchor, head);
    if (!cells) {
      clearKeySelection();
      term.clearSelection();
      return;
    }
    term.select(cells.x, cells.y, cells.length);
    keySelection = { anchor, head, shown: term.getSelection() };
  };

  // ----- ⌘↑ / ⌘↓ ----------------------------------------------------------------------------------------------------

  const jump = (dir: -1 | 1): void => {
    const pane = tmuxPane();
    if (pane.tmux) {
      void deps.jumpInTmux(dir < 0, [...prompts]);
      return;
    }
    const marks = (promptMarks.length > 0 ? promptMarks : commandMarks).filter((mark) => !mark.isDisposed && mark.line >= 0);
    const lines = [...new Set(marks.map((mark) => mark.line))].sort((a, b) => a - b);
    const buffer = term.buffer.active;
    const here = lineRows(row, cursor().y).top;
    // From the command gone to last while the view stays there; else from the line being typed.
    const from = jumped && jumped.top === buffer.viewportY ? jumped.line : promptMarks.length > 0 ? Math.max(...lines.filter((line) => line <= here), -1) : here;
    const target = dir < 0 ? [...lines].reverse().find((line) => line < from) : lines.find((line) => line > from && line < here);
    if (target === undefined) {
      if (dir > 0) {
        jumped = null;
        term.clearSelection();
        term.scrollToBottom();
      }
      return;
    }
    term.scrollToLine(target);
    // The command is selected: it shows where the jump went when the view could not scroll it to the top, and ⌘C copies it.
    term.selectLines(target, lineRows(row, target).bottom);
    jumped = { line: target, top: buffer.viewportY };
  };

  // ----- keys -------------------------------------------------------------------------------------------------------

  const key = (event: KeyboardEvent): boolean => {
    if (event.type !== 'keydown') return true;
    const pane = tmuxPane();
    // ⌘↑ / ⌘↓ go on from tmux's copy mode, which the first of them opened.
    if (pane.tmux && pane.pane?.mode === true && !pane.pane.alternate && event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      jump(event.key === 'ArrowUp' ? -1 : 1);
      return false;
    }
    const lineIsShells = shellScreen(false, pane);
    const found = lineIsShells ? input() : null;
    const range = found ? selection(found.line) : null;
    const action = editAction(event, { line: lineIsShells, selection: range !== null });
    if (action === null) {
      if (!['Shift', 'Meta', 'Alt', 'Control', 'CapsLock'].includes(event.key)) keySelection = null;
      return true;
    }
    // The key's own text still comes when it replaces a selection (xterm.js sends a character from what follows the key).
    if (action.kind !== 'replace') event.preventDefault();
    const line = found!.line;
    switch (action.kind) {
      case 'move':
      case 'delete':
        clearKeySelection();
        // The line editor's own bindings: they act on its state, not on a screen that may not show the last keys yet.
        // ⌘⌫ alone has none that is the same everywhere (zsh's ^U takes the whole line): ⌫ as many times as the screen
        // shows characters before the cursor, where the input's start is known.
        send(action.kind === 'delete' && action.to === 'end' && action.dir < 0 && found!.known ? editKeys(line, action, term.modes.applicationCursorKeysMode) : editBytes(action));
        return false;
      case 'select':
        select(line, action.unit, action.dir);
        return false;
      case 'jump':
        jump(action.dir);
        return false;
      case 'delete-selection':
        deleteRange(line, range!);
        return false;
      case 'collapse':
        send(arrows(line.cursor, action.dir < 0 ? range!.from : range!.to, term.modes.applicationCursorKeysMode));
        keySelection = null;
        term.clearSelection();
        return false;
      case 'replace':
        // The selection goes first; the character (or the input method's word) follows it as the terminal sends it.
        deleteRange(line, range!);
        return true;
    }
  };

  const typed = (data: string): void => {
    // Mouse reports, focus reports and the terminal's answers are not typing.
    // eslint-disable-next-line no-control-regex
    if (/^\u001b\[(?:<|M|I$|O$|\?|\d+;\d+R)/.test(data)) return;
    if (!shellScreen(false)) return;
    const at = cursor();
    const { top, bottom } = lineRows(row, at.y);
    const startNow = placeOf(typedAt);
    if (!startNow || startNow.y < top || startNow.y > bottom) {
      // The first key on this line: the input starts where the shell said, else after a prompt's usual end, else here
      // (a prompt of the user's own: its last two cells are learned, to be found on the next lines).
      const known = placeOf(shellStart);
      const found = inputStart(row, term.cols, at, known ? [known] : [], [...ends, ...PROMPT_ENDS]);
      typedAt?.marker.dispose();
      typedAt = keep(found ?? at);
      if (!found) learnEnd(at);
    }
    if (data.includes('\r')) {
      const start = placeOf(shellStart) ?? placeOf(typedAt) ?? at;
      if (tmuxPane().tmux) {
        // The prompt's text before the input, as tmux will find it in its history.
        const text = (term.buffer.active.getLine(start.y)?.translateToString(false, 0, start.x) ?? '').replace(/\s+$/, '');
        if (text.length >= 1 && !prompts.includes(text)) {
          prompts.unshift(text);
          prompts.length = Math.min(prompts.length, PROMPTS_MAX);
        }
      } else if (bufferKind() === 'normal') {
        const mark = term.registerMarker(top - at.y);
        if (!commandMarks.some((one) => !one.isDisposed && one.line === mark.line)) commandMarks.push(mark);
        else mark.dispose();
        while (commandMarks.length > MARKS_MAX) commandMarks.shift()?.dispose();
      }
      jumped = null;
    }
    if (data.includes('\r') || data.includes('\u0003')) {
      typedAt?.marker.dispose();
      typedAt = null;
      shellStart?.marker.dispose();
      shellStart = null;
    }
  };

  /** What this file sends goes as typing does: it may be the first key on a line. */
  const send = (data: string): void => {
    typed(data);
    deps.send(data);
  };

  // ----- the shell's own marks (OSC 133)---------------------------------------------------------------------------

  const osc133 = term.parser.registerOscHandler(133, (data) => {
    const kind = data.split(';')[0];
    if (kind === 'A' && bufferKind() === 'normal') {
      const mark = term.registerMarker(0);
      promptMarks.push(mark);
      while (promptMarks.length > MARKS_MAX) promptMarks.shift()?.dispose();
    } else if (kind === 'B') {
      shellStart?.marker.dispose();
      shellStart = keep(cursor());
      learnEnd(cursor());
    }
    return true;
  });

  // ----- a click on the line ----------------------------------------------------------------------------------------

  const screenEl = (): HTMLElement | null => el.querySelector<HTMLElement>('.xterm-screen');

  /** The cell under the pointer, in buffer rows. */
  const cellAt = (event: MouseEvent): Place | null => {
    const screen = screenEl();
    if (!screen) return null;
    const box = screen.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return null;
    const x = Math.floor(((event.clientX - box.left) / box.width) * term.cols);
    const y = Math.floor(((event.clientY - box.top) / box.height) * term.rows);
    if (x < 0 || y < 0 || x >= term.cols || y >= term.rows) return null;
    return { x, y: term.buffer.active.viewportY + y };
  };

  const plain = (event: MouseEvent): boolean => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey;

  // Inside tmux at a shell, a press is the terminal's own (a selection to delete or copy, a click to move), not tmux's:
  // tmux reads the mouse for the whole session, so xterm.js would only report the press. The press goes on as an Option
  // press, which xterm.js selects with even while the mouse is read (`macOptionClickForcesSelection`). What such a drag
  // selects also goes on the clipboard when the button comes up, as tmux's own selection did.
  let forwarding = false;
  const onDown = (event: MouseEvent): void => {
    // A picture of the terminal on the Wall (`.mini`) is pressed to be opened, not edited.
    if (forwarding || !plain(event) || el.classList.contains('mini')) return;
    press = { x: event.clientX, y: event.clientY, at: performance.now(), tmux: false };
    const pane = tmuxPane();
    if (!pane.tmux || event.altKey || !shellScreen(true, pane) || !(event.target instanceof Element)) return;
    press.tmux = true;
    event.stopImmediatePropagation();
    event.preventDefault();
    forwarding = true;
    try {
      event.target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, view: window, detail: event.detail, screenX: event.screenX, screenY: event.screenY, clientX: event.clientX, clientY: event.clientY, button: 0, buttons: event.buttons, altKey: true }));
    } finally {
      forwarding = false;
    }
    // The terminal still takes the keyboard, as the press itself would have given it.
    term.focus();
  };

  const onUp = (event: MouseEvent): void => {
    const was = press;
    press = null;
    if (!was || event.button !== 0) return;
    if (was.tmux) {
      // After xterm.js has taken the button's coming up: the selection as it ends.
      window.setTimeout(() => {
        if (term.hasSelection()) void navigator.clipboard.writeText(term.getSelection()).catch(() => undefined);
      }, 0);
    }
    if (!plain(event) || term.hasSelection()) return;
    if (Math.hypot(event.clientX - was.x, event.clientY - was.y) > CLICK_PX || performance.now() - was.at > CLICK_MS) return;
    const place = cellAt(event);
    if (!place || !shellScreen(true)) return;
    void deps
      .editState()
      .then(({ prompt, pane }) => {
        if (prompt !== true) return;
        if (tmuxPane().tmux && (!pane || pane.alternate || pane.mouse || pane.mode)) return;
        if (term.hasSelection()) return;
        // The line as it is now: the cursor may have moved since the click.
        const { line } = input();
        if (!onLine(line, place)) return;
        const to = Math.min(indexAt(line, place), line.chars.length);
        if (to !== line.cursor) send(arrows(line.cursor, to, term.modes.applicationCursorKeysMode));
      })
      .catch(() => undefined);
  };

  el.addEventListener('mousedown', onDown, true);
  window.addEventListener('mouseup', onUp, true);

  return {
    key,
    typed,
    dispose: () => {
      osc133.dispose();
      el.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mouseup', onUp, true);
      for (const mark of [...commandMarks, ...promptMarks]) mark.dispose();
      typedAt?.marker.dispose();
      shellStart?.marker.dispose();
    },
  };
}
