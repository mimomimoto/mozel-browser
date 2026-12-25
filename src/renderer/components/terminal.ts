// TerminalHost: one xterm.js instance per terminal shown (a terminal tab's own, and each pane of a split terminal tab),
// kept under its slot's key (components/term-panes.ts `slotKey`). Instances are mounted into whichever pane or cell
// shows them, parked while hidden, and never recreated by a re-render.
// Extras: ⌘-click on URLs opens a tab, ⌘-click on file paths opens the file in its system app, OSC 7 reports the
// shell's working directory to main, and "Paste into terminal" arrives as `term:paste`.

import { Terminal, type ILink } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { DEFAULT_TERMINAL_SETTINGS, TERMINAL_FIXED, type PtySessionInfo, type TerminalMenuAction, type TerminalSettings } from '../../shared/ipc.ts';
import { api, errorWords } from '../lib/api.ts';
import { clear, h } from '../lib/dom.ts';
import { stableTitle } from '../../shared/ai-cli.ts';
import { printsText } from '../../shared/ansi.ts';
import { unseen } from '../../shared/ringbuffer.ts';
import { onSchemeChange } from '../lib/scheme.ts';
import { terminalLook } from '../lib/term-look.ts';
import { clipboardWrite } from '../lib/term-clipboard.ts';
import { keyboardElsewhere } from '../lib/input.ts';
import { findWords, lineAt, pickMatch, spanOf, type TextRow } from '../../shared/term-text.ts';
import { guardInputMethod } from './terminal-ime.ts';
import { lineEditing } from './terminal-editing.ts';
import { withMod } from '../lib/platform.ts';
import type { TermSlot } from './term-panes.ts';

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

/** A pane smaller than this in either direction is not laid out yet: nothing is fitted to it. */
const MIN_BOX = 40;
/** How long a pane chosen with the pointer outweighs a tab state that does not reflect it yet (`chosen`). */
const CHOSEN_MS = 2_000;
/**
 * A shell has settled once quiet this long after its first output (banner, prompt, a tmux redraw). Output after that
 * is news to a strip that does not show it; output before it is not.
 */
const SETTLE_MS = 1_500;
/** The most characters main takes at once (`term:write`). */
const WRITE_MAX = 65_536;
/** Output this soon after a resize is the program's redraw for that size, not news. */
const REDRAW_MS = 600;
/**
 * Output this soon after the terminal wrote to the program is its echo or answer, not news. Inside tmux the echo of a
 * line typed just before leaving the shell arrives a little later than from a plain shell.
 */
const ECHO_MS = 300;

// Paths with an extension, optionally with :line[:col]; must not be part of a URL.
const PATH_RE = /(?:^|[\s"'`([<])((?:~\/|\.{1,2}\/|\/)?(?:[\w@.+-]+\/)*[\w@.+-]+\.[A-Za-z0-9]{1,8})(?::(\d+))?(?::\d+)?(?=$|[\s"'`)\]>:,])/g;

interface Instance {
  key: string;
  itemId: string;
  /** The pane of its tab it stands in: the tab's id for the tab's own terminal. */
  paneId: string;
  sessionId: string;
  el: HTMLElement;
  term: Terminal;
  fit: FitAddon;
  ended: HTMLElement | null;
  disposers: Array<() => void>;
  mountedIn: HTMLElement | null;
  /** Its program has been quiet `SETTLE_MS` after its first output, and the timer that waits for that. */
  settled: boolean;
  settleTimer: number;
  /** When its program was last told a new size (performance.now()). */
  resizedAt: number;
  /** Its program has the size of the place it stands in: said again in each new place, since another window may have shown it at a size of its own. */
  sized: boolean;
  /** When the terminal last wrote to its program (a key, a paste, an answer). */
  wroteAt: number;
  /** How many of the session's characters it holds (`term:attach`); null until its snapshot has come, and what is printed meanwhile waits. */
  at: number | null;
  waiting: Array<{ data: string; at: number }>;
}

/** How many places Find has found, and which one is shown (from 1; 0 for none). */
interface TerminalMatches {
  matches: number;
  index: number;
}

interface TerminalHostDeps {
  parking: HTMLElement;
  /** "Session ended" › Close: the tab, or the pane of a split tab (`paneId`). */
  onClose: (itemId: string, paneId: string) => void;
  /** A program set its terminal's title; reported for a tab's own terminal only (a pane does not rename its tab). */
  onTitle: (itemId: string, title: string) => void;
  onError: (message: string) => void;
  onFind: (itemId: string) => void;
  /** BEL from a session: attention, and (in main) a notification when out of view. */
  onBell: (sessionId: string) => void;
  /** A pane of a split tab took the keyboard (a press, a click); its tab is told so it stays there. */
  onFocusPane?: (itemId: string, paneId: string) => void;
  /** A program printed after it settled, other than its redraw for a new size: a hidden shell gets a dot in the strip (components/term-panes.ts). */
  onNews?: (sessionId: string) => void;
  /** A program in a pane (not the tab's own terminal) set its title: its shell takes the name, not the tab. */
  onPaneTitle?: (sessionId: string, title: string) => void;
  /** A session as main last reported it; inside tmux, the pane state line editing goes by. */
  session?: (sessionId: string) => PtySessionInfo | undefined;
}

export class TerminalHost {
  private instances = new Map<string, Instance>();
  /** The key of the terminal with the keyboard (the front tab's focused pane). */
  private focusId: string | null = null;
  /** Each tab's focused pane, by tab: what Find, zoom and the menus act on. */
  private focusOf = new Map<string, string>();
  private settings: TerminalSettings = { ...DEFAULT_TERMINAL_SETTINGS };
  private zoomDeltas = new Map<string, number>(); // per terminal key: session-only font size offset from ⌘+ / ⌘-
  /** Terminals that keep their size while a divider of their tab is dragged; fitted once on release. */
  private frozen = new Set<Instance>();
  /**
   * A pane the user focused, by tab, until the tab's state reflects it, so a redraw from a slightly older state does not
   * move the keyboard back to the previous pane.
   */
  private chosen = new Map<string, { key: string; at: number }>();
  private readonly deps: TerminalHostDeps;
  private readonly observer: ResizeObserver;
  /** While held (see `hold`): each terminal's pane width when the hold began. */
  private held: Map<Instance, number> | null = null;
  /**
   * The Wall shows every terminal as a picture: mounted where the Wall says and scaled down to fit, never fitted. No
   * program is resized (and redraws or reprints its prompt) because the Wall is open.
   */
  private miniature = false;
  private rescale = 0;

  constructor(deps: TerminalHostDeps) {
    this.deps = deps;
    this.observer = new ResizeObserver(() => this.fitVisible());
    darkQuery.addEventListener('change', () => this.restyle());
    onSchemeChange(() => this.restyle());
  }

  /** Applies the user's terminal settings to every terminal, live. */
  setSettings(settings: TerminalSettings): void {
    this.settings = { ...settings };
    this.restyle();
  }

  /**
   * Reapplies the colours at once and again after the page has drawn: the terminal reads the glass from the page, and
   * whoever changed it (show-through, appearance, a space's colour) may report the change after this call.
   */
  restyle(): void {
    this.applySettings();
    cancelAnimationFrame(this.restyleFrame);
    this.restyleFrame = requestAnimationFrame(() => this.applySettings());
  }
  private restyleFrame = 0;

  /** The terminal of a tab a command acts on: the named pane, else its focused pane, else its own. */
  private of(itemId: string, paneId?: string): Instance | undefined {
    if (paneId !== undefined) for (const inst of this.instances.values()) if (inst.itemId === itemId && inst.paneId === paneId) return inst;
    const focused = this.focusOf.get(itemId);
    const inst = focused !== undefined ? this.instances.get(focused) : undefined;
    if (inst) return inst;
    for (const one of this.instances.values()) if (one.itemId === itemId && one.paneId === itemId) return one;
    return undefined;
  }

  /** A native context menu choice. Copy and paste use the chrome page's clipboard API. */
  menuAction(itemId: string, action: TerminalMenuAction, paneId?: string): void {
    const inst = this.of(itemId, paneId);
    if (!inst) return;
    switch (action) {
      case 'copy':
        if (inst.term.hasSelection()) void navigator.clipboard.writeText(inst.term.getSelection());
        break;
      case 'paste':
        void navigator.clipboard.readText().then((text) => {
          if (text) inst.term.paste(text);
        });
        break;
      case 'select-all':
        inst.term.selectAll();
        break;
      case 'clear':
        this.clear(inst);
        break;
      case 'find':
        this.deps.onFind(itemId);
        break;
      case 'ask-command':
        this.askCommand(inst);
        break;
    }
  }

  /** Opens the command-asking field on the front terminal (Edit › Ask for a Command). */
  askCommandActive(): boolean {
    const inst = this.focusId ? this.instances.get(this.focusId) : undefined;
    if (!inst) return false;
    this.askCommand(inst);
    return true;
  }

  /**
   * Ask for a command in words: a field over the foot of the terminal. Return asks an agent's lightest model
   * (main/app.ts `term:suggest`) with the terminal's last lines and shows the proposed line with what it does. Return
   * again, or Type It, types it at the prompt and runs nothing; Escape leaves. The field is a sibling of the terminal's
   * element so the terminal does not take the keyboard back.
   */
  private askCommand(inst: Instance): void {
    inst.el.querySelector('.term-ask')?.remove();
    const field = h('input', { class: 'field term-ask-field', type: 'text', placeholder: 'Describe the command', spellcheck: false, attrs: { 'aria-label': 'What the command should do', maxlength: '2000' } });
    const said = h('div', { class: 'term-ask-said', attrs: { 'aria-live': 'polite' } });
    const box = h('div', { class: 'term-ask', attrs: { role: 'dialog', 'aria-label': 'Ask for a command' } }, h('div', { class: 'term-ask-row' }, field), said);
    let proposal: { words: string; command: string } | null = null;
    let asking = 0;
    const close = (): void => {
      box.remove();
      inst.term.focus();
    };
    const type = (): void => {
      if (!proposal) return;
      // Typed, not run: a single line without a line break waits at the prompt for Return.
      inst.term.paste(proposal.command);
      close();
    };
    const ask = async (): Promise<void> => {
      const words = field.value.trim();
      if (words === '') return;
      const mine = (asking += 1);
      proposal = null;
      clear(said);
      said.append(h('span', { class: 'term-ask-note' }, 'Asking…'));
      try {
        const answer = await api.invoke('term:suggest', { itemId: inst.itemId, sessionId: inst.sessionId, words, lines: this.lastLines(inst, 40) });
        // A newer question was asked, or the field is gone: drop this answer.
        if (mine !== asking || !box.isConnected) return;
        proposal = { words, command: answer.command };
        clear(said);
        said.append(
          h('code', { class: 'term-ask-command' }, answer.command),
          h('div', { class: 'term-ask-foot' }, h('span', { class: 'term-ask-note' }, [answer.says, `by ${answer.by}`].filter(Boolean).join(' · ')), h('button', { class: 'btn sm primary term-ask-type', type: 'button', title: 'Typed at the prompt, not run: press Return in the terminal to run it', on: { click: type } }, 'Type It')),
        );
      } catch (error) {
        if (mine !== asking || !box.isConnected) return;
        clear(said);
        said.append(h('span', { class: 'term-ask-note term-ask-failed' }, errorWords(error)));
      }
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        // The same words again take the proposed line; other words ask again.
        if (proposal && proposal.words === field.value.trim()) type();
        else void ask();
      }
    });
    inst.el.append(box);
    field.focus();
  }

  /** The terminal's last lines as text, newest at the end. */
  private lastLines(inst: Instance, count: number): string {
    const buffer = inst.term.buffer.active;
    const end = buffer.baseY + buffer.cursorY;
    const out: string[] = [];
    for (let row = Math.max(0, end - count + 1); row <= end; row += 1) out.push(buffer.getLine(row)?.translateToString(true) ?? '');
    return out.join('\n').slice(-20_000);
  }

  /**
   * Scrollback search without an addon: scans the buffer case-insensitively, selects the current hit and scrolls it into
   * view. Returns the hit count and the 1-based position (a promise of them where tmux keeps the scrollback).
   */
  search(itemId: string, text: string, forward: boolean, next: boolean): TerminalMatches | Promise<TerminalMatches> {
    const inst = this.of(itemId);
    if (!inst) return { matches: 0, index: 0 };
    if (text !== '' && this.deps.session?.(inst.sessionId)?.tmux) return this.searchPane(inst, text, forward, next);
    const { term } = inst;
    const buffer = term.buffer.active;
    // Read anew each time: its program may have printed since, and the oldest rows may have gone.
    const hits = text === '' ? [] : findWords(rowsOf(term), buffer.length, term.cols, text);
    // What is selected is the match shown.
    const shown = next ? term.getSelectionPosition()?.start : undefined;
    const index = pickMatch(hits, term.cols, buffer.viewportY, shown ? { row: shown.y, col: shown.x } : null, forward);
    const hit = hits[index];
    if (!hit) {
      term.clearSelection();
      return { matches: 0, index: 0 };
    }
    term.select(hit.col, hit.row, hit.length);
    term.scrollToLine(Math.max(0, hit.row - Math.floor(term.rows / 2)));
    return { matches: hits.length, index: index + 1 };
  }

  /**
   * The same inside tmux, where this terminal holds the screen alone: main looks through the pane's history and brings the
   * match into view, and it is selected here once tmux has drawn its row.
   */
  private async searchPane(inst: Instance, text: string, forward: boolean, next: boolean): Promise<TerminalMatches> {
    const { term } = inst;
    const found = await api.invoke('term:find', { sessionId: inst.sessionId, text, forward, next });
    if (!found) {
      term.clearSelection();
      return { matches: 0, index: 0 };
    }
    // (Without its blanks: tmux gives a tab as a tab, and draws spaces.)
    const bare = (words = ''): string => words.replace(/\s+/g, '');
    const look = async (): Promise<void> => {
      for (let tries = 0; tries < 30 && this.instances.get(inst.key) === inst; tries += 1) {
        const row = rowsOf(term);
        const hit = bare(row(found.row)?.text).startsWith(bare(found.until)) ? findWords(row, term.rows, term.cols, text).filter((one) => one.row === found.row)[found.nth] : undefined;
        if (hit) return term.select(hit.col, hit.row, hit.length);
        await new Promise((resolve) => window.setTimeout(resolve, 30));
      }
      term.clearSelection();
    };
    void look();
    return { matches: found.matches, index: found.index };
  }

  /** What is selected in a terminal, as text; '' when nothing is. */
  selectionOf(itemId: string): string {
    const inst = this.of(itemId);
    return inst?.term.hasSelection() ? inst.term.getSelection() : '';
  }

  clearSearch(itemId: string): void {
    this.of(itemId)?.term.clearSelection();
  }

  /** ⌘+ / ⌘- / ⌘0: a temporary font size change for the focused terminal only (each pane keeps its own), not persisted. */
  zoom(delta: number | null, itemId?: string): void {
    const id = itemId !== undefined ? this.of(itemId)?.key : this.focusId;
    if (!id) return;
    const current = this.zoomDeltas.get(id) ?? 0;
    this.zoomDeltas.set(id, delta === null ? 0 : Math.max(-6, Math.min(12, current + delta)));
    this.applySettings();
  }

  private applySettings(): void {
    const look = terminalLook(this.settings);
    document.documentElement.style.setProperty('--term-bg', look.pane);
    for (const inst of this.instances.values()) {
      const term = inst.term;
      term.options.theme = look.theme;
      term.options.fontFamily = this.settings.fontFamily;
      term.options.fontSize = this.settings.fontSize + (this.zoomDeltas.get(inst.key) ?? 0);
    }
    this.fitVisible();
  }

  /**
   * Mounts every placed terminal into its pane or cell, parks the rest, and focuses `focusId` (a slot key). With
   * `miniature` the places are the Wall's tiles: terminals are scaled, not fitted. A tab given another session (a task's
   * agent restarted in its tab) gets a new terminal, since its slot key changes.
   */
  sync(slots: readonly TermSlot[], placements: Map<string, HTMLElement>, focusId: string | null, miniature = false): void {
    const keys = new Set(slots.map((slot) => slot.key));
    for (const [key, inst] of this.instances) if (!keys.has(key)) this.dispose(inst);
    this.focusOf.clear();
    for (const slot of slots) {
      const inst = this.instances.get(slot.key);
      if (!inst) this.create(slot);
      else inst.paneId = slot.paneId;
    }
    for (const slot of slots) {
      if (!slot.focused) continue;
      const chosen = this.chosen.get(slot.itemId);
      if (chosen && chosen.key !== slot.key && keys.has(chosen.key) && performance.now() - chosen.at < CHOSEN_MS) this.focusOf.set(slot.itemId, chosen.key);
      else {
        this.chosen.delete(slot.itemId);
        this.focusOf.set(slot.itemId, slot.key);
      }
    }
    // The front tab's focused pane: the one just chosen, while the tab's state has not caught up.
    const front = focusId ? this.instances.get(focusId)?.itemId : undefined;
    this.focusId = front !== undefined ? (this.focusOf.get(front) ?? focusId) : focusId;
    this.miniature = miniature;
    for (const [key, inst] of this.instances) {
      const target = placements.get(key) ?? this.deps.parking;
      if (inst.mountedIn !== target) {
        this.release();
        if (inst.mountedIn) this.observer.unobserve(inst.mountedIn);
        target.appendChild(inst.el);
        inst.mountedIn = target;
        inst.sized = false;
        if (target !== this.deps.parking) this.observer.observe(target);
      }
    }
    requestAnimationFrame(() => {
      this.fitVisible();
      // Focus the terminal that should have the keyboard, unless it already has it or focus is somewhere it must not be taken from.
      const want = this.focusId ? this.instances.get(this.focusId) : undefined;
      if (want && !this.miniature && !keyboardElsewhere('.xterm') && !want.el.contains(document.activeElement)) want.term.focus();
    });
    // A terminal never on screen measures its cells only once it is: look again shortly after.
    if (miniature) for (const delay of [120, 400]) window.setTimeout(() => this.miniature && this.fitVisible(), delay);
  }

  onData(sessionId: string, data: string, at: number): void {
    let shown = false;
    let news = false;
    for (const inst of this.instances.values()) {
      if (inst.sessionId !== sessionId) continue;
      if (inst.at === null) {
        inst.waiting.push({ data, at });
        continue;
      }
      const fresh = unseen(data, at, inst.at);
      if (fresh === '') continue;
      inst.at = at;
      inst.term.write(fresh);
      shown = true;
      if (this.heard(inst, fresh)) news = true;
    }
    if (news) this.deps.onNews?.(sessionId);
    if (shown) this.pasteWaiting(sessionId);
    // On the Wall a picture follows its cursor: rescaled shortly after new output, not on every chunk.
    if (this.miniature && this.rescale === 0) {
      this.rescale = window.setTimeout(() => {
        this.rescale = 0;
        if (this.miniature) this.fitVisible();
      }, 150);
    }
  }

  /**
   * Whether output is news: only once the program has settled (quiet `SETTLE_MS` after its first output), and not the
   * redraw after a resize, the echo of what was just typed, or escape sequences alone (tmux resends the cursor's state
   * while a command runs). Until it settles, each output restarts the wait.
   */
  private heard(inst: Instance, data: string): boolean {
    if (!inst.settled) {
      window.clearTimeout(inst.settleTimer);
      inst.settleTimer = window.setTimeout(() => (inst.settled = true), SETTLE_MS);
      return false;
    }
    const now = performance.now();
    return now - inst.resizedAt > REDRAW_MS && now - inst.wroteAt > ECHO_MS && printsText(data);
  }

  onExit(sessionId: string, exitCode: number | null): void {
    for (const inst of this.instances.values()) if (inst.sessionId === sessionId) this.showEnded(inst, exitCode);
  }

  /** Pastes for terminals not drawn yet (one just opened), kept until their program has printed something. */
  private readonly pastes = new Map<string, { text: string; run: boolean }>();

  /** The program has printed something (its prompt): a paste that came before the terminal was drawn goes in. */
  private pasteWaiting(sessionId: string): void {
    const waiting = this.pastes.get(sessionId);
    if (waiting === undefined) return;
    this.pastes.delete(sessionId);
    window.setTimeout(() => this.paste(sessionId, waiting.text, waiting.run), 120);
  }

  /** `run`: Return goes in after the paste through the terminal's own input, so it follows the pasted text. */
  paste(sessionId: string, text: string, run = false): void {
    let pasted = false;
    for (const inst of this.instances.values())
      if (inst.sessionId === sessionId) {
        inst.term.paste(text);
        if (run) inst.term.input('\r', false);
        pasted = true;
      }
    if (!pasted) this.pastes.set(sessionId, { text, run });
  }

  /**
   * A session's last `max` rows as text, top to bottom, down to the bottom of its screen (scrollback included).
   * `wrapped[i]` says the terminal broke row i off the row above. Null when no terminal holds the session.
   */
  transcript(sessionId: string, max = 600): { rows: string[]; cols: number; wrapped: boolean[] } | null {
    for (const inst of this.instances.values()) {
      if (inst.sessionId !== sessionId) continue;
      const buffer = inst.term.buffer.active;
      const bottom = buffer.baseY + inst.term.rows;
      const rows: string[] = [];
      const wrapped: boolean[] = [];
      for (let y = Math.max(0, bottom - max); y < bottom; y += 1) {
        const line = buffer.getLine(y);
        rows.push(line?.translateToString(true) ?? '');
        wrapped.push(line?.isWrapped === true);
      }
      return { rows, cols: inst.term.cols, wrapped };
    }
    return null;
  }

  clearActive(): void {
    const inst = this.focusId ? this.instances.get(this.focusId) : undefined;
    if (!inst) return;
    this.clear(inst);
    inst.term.focus();
  }

  /**
   * Leaves the line with the cursor, at the top. Main clears it: cleared here alone, tmux's next output would land where it
   * was, and the next page that draws the terminal would bring everything back.
   */
  private clear(inst: Instance): void {
    const { type, cursorY: row } = inst.term.buffer.active;
    // A program that has the whole screen draws it itself. (Inside tmux that is asked of tmux, which always has it.)
    if (type === 'alternate' && !this.deps.session?.(inst.sessionId)?.tmux) return;
    void api.invoke('term:clear', { sessionId: inst.sessionId, row }).catch((err: unknown) => this.deps.onError(errorWords(err)));
  }

  focusActive(): void {
    if (this.focusId) this.instances.get(this.focusId)?.term.focus();
  }

  // ----- internals --------------------------------------------------------------

  private create(slot: TermSlot): void {
    const el = h('div', { class: 'term' });
    // Files from Finder: their paths are pasted, shell-quoted.
    el.addEventListener('dragover', (event) => {
      // A pane dragged over this one is the stage's to place, not a path to paste.
      if (event.dataTransfer?.types.includes('application/x-mozel-pane')) return;
      if (event.dataTransfer?.types.includes('Files') || event.dataTransfer?.types.includes('text/plain')) {
        event.preventDefault();
        el.classList.add('drop');
      }
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop'));
    el.addEventListener('drop', (event) => {
      el.classList.remove('drop');
      const transfer = event.dataTransfer;
      if (!transfer) return;
      const paths: string[] = [];
      for (const file of transfer.files) {
        const p = api.pathForFile(file);
        if (p) paths.push(p);
      }
      if (paths.length === 0) {
        const text = transfer.getData('text/plain');
        if (text.startsWith('/')) paths.push(...text.split('\n').filter((p) => p.startsWith('/')));
      }
      if (paths.length === 0) return;
      event.preventDefault();
      const quoted = paths.map(shellQuote).join(' ') + ' ';
      void api.invoke('term:paste-paths', { sessionId: inst.sessionId, paths: quoted }).catch((err: unknown) => this.deps.onError(errorWords(err)));
      term.focus();
    });
    const term = new Terminal({
      fontFamily: this.settings.fontFamily,
      fontSize: this.settings.fontSize + (this.zoomDeltas.get(slot.key) ?? 0),
      // Fixed values, not settings.
      lineHeight: TERMINAL_FIXED.lineHeight,
      cursorBlink: TERMINAL_FIXED.cursorBlink,
      cursorStyle: TERMINAL_FIXED.cursorStyle,
      scrollback: TERMINAL_FIXED.scrollback,
      macOptionIsMeta: true,
      // Option-drag selects text even while the program reads the mouse (tmux, vim, an agent's screen).
      macOptionClickForcesSelection: true,
      // A click moves the cursor on the shell's line (components/terminal-editing.ts), with or without Option: xterm.js's
      // own Option-click counts cells, not characters, and inside tmux it would also send ↑ and ↓ (history).
      altClickMovesCursor: false,
      allowTransparency: true,
      // Program output keeps 4.5:1 against the ground (lib/term-look.ts): prompt colours are often too faint on pale glass.
      minimumContrastRatio: 4.5,
      theme: terminalLook(this.settings).theme,
    });
    document.documentElement.style.setProperty('--term-bg', terminalLook(this.settings).pane);
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        if (withMod(event)) void api.invoke('item:open-url', { input: uri, background: true }).catch(() => undefined);
      }),
    );
    term.open(el);

    const inst: Instance = { key: slot.key, itemId: slot.itemId, paneId: slot.paneId, sessionId: slot.sessionId, el, term, fit, ended: null, disposers: [], mountedIn: null, settled: false, settleTimer: 0, resizedAt: 0, sized: false, wroteAt: 0, at: null, waiting: [] };
    this.instances.set(slot.key, inst);
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      // The selection goes along, so a quote is taken from the terminal that was pressed, in whichever window.
      const hasSelection = term.hasSelection();
      void api.invoke('term:context-menu', { itemId: inst.itemId, paneId: inst.paneId, hasSelection, ...(hasSelection ? { selection: term.getSelection().slice(0, 200_000) } : {}) }).catch(() => undefined);
    });
    // The keyboard came into this terminal (a click, Tab): a pane of a split tab that did not have it tells its tab.
    el.addEventListener('focusin', () => {
      const had = this.focusOf.get(inst.itemId);
      if (had === undefined || had === inst.key) return;
      this.focusOf.set(inst.itemId, inst.key);
      this.chosen.set(inst.itemId, { key: inst.key, at: performance.now() });
      if (this.focusId === had) this.focusId = inst.key;
      this.deps.onFocusPane?.(inst.itemId, inst.paneId);
    });

    // The prompt line is edited as a text field (components/terminal-editing.ts).
    const editing = lineEditing(term, el, {
      session: () => this.deps.session?.(inst.sessionId),
      send: (data) => this.write(inst, data),
      editState: () => api.invoke('term:edit-state', { sessionId: inst.sessionId }),
      jumpInTmux: (back, prompts) => api.invoke('term:prompt-jump', { sessionId: inst.sessionId, back, prompts }),
    });
    // Input-method text reaches the shell once (components/terminal-ime.ts); its guard calls line editing next.
    const inputMethod = guardInputMethod(term, editing.key);
    /**
     * While main's saved screen is replayed into a new terminal (`term:attach`), the terminal's answers go to nobody: the
     * program asked long ago (tmux queries a new terminal's attributes and modes), and answers sent now would land at its
     * prompt as typed text. Only data starting with an escape is dropped (every answer does); keys typed meanwhile pass.
     */
    let replaying = false;
    /** What is replayed was drawn by a page before: its bells have rung, what it copied is copied, its name and folder are known. */
    let past = false;
    const onData = term.onData((data) => {
      if ((replaying && data.startsWith('\u001b')) || data === '' || !inputMethod.passes(data)) return;
      editing.typed(data);
      this.write(inst, data);
    });
    // (A terminal that waits parked takes its program's size, and has none to give it.)
    const onResize = term.onResize(() => {
      if (inst.mountedIn !== null && inst.mountedIn !== this.deps.parking) this.tellSize(inst);
    });
    // Programs animate their title (a spinner glyph, a blinking mark): the item is renamed only when the words change, so
    // its row does not flicker and is not saved several times a second.
    let lastTitle = '';
    const onTitle = term.onTitleChange((title) => {
      // (A program may set a whole command line; more than main takes of a name says no more.)
      const stable = stableTitle(title).slice(0, 200);
      if (stable === '' || stable === lastTitle) return;
      lastTitle = stable;
      if (past) return;
      if (inst.paneId === inst.itemId) this.deps.onTitle(inst.itemId, stable);
      else this.deps.onPaneTitle?.(inst.sessionId, stable);
    });
    const bell = term.onBell(() => {
      if (!past) this.deps.onBell(inst.sessionId);
    });
    // Selecting text copies nothing by itself (TERMINAL_FIXED.copyOnSelect): ⌘C copies.
    inst.disposers.push(() => bell.dispose());
    const osc7 = term.parser.registerOscHandler(7, (data) => {
      if (past) return true;
      try {
        const url = new URL(data);
        if (url.protocol === 'file:') void api.invoke('term:cwd', { sessionId: inst.sessionId, cwd: decodeURIComponent(url.pathname) }).catch(() => undefined);
      } catch {
        /* not a file URL */
      }
      return true;
    });
    // A program sets the clipboard with OSC 52: tmux when a drag over its pane ends (it reads the mouse, so the terminal
    // selects nothing), editors and agents' copy commands. Only the focused terminal in the front window may write; a
    // read is never answered (lib/term-clipboard.ts).
    const osc52 = term.parser.registerOscHandler(52, (data) => {
      const text = clipboardWrite(data);
      if (text !== null && !past && document.hasFocus() && el.contains(document.activeElement)) void navigator.clipboard.writeText(text).catch(() => undefined);
      return true;
    });
    const links = term.registerLinkProvider({
      provideLinks: (lineNumber, callback) => callback(this.pathLinks(inst, lineNumber)),
    });
    inst.disposers.push(
      () => inputMethod.dispose(),
      () => editing.dispose(),
      () => onData.dispose(),
      () => onResize.dispose(),
      () => onTitle.dispose(),
      () => osc7.dispose(),
      () => osc52.dispose(),
      () => links.dispose(),
    );

    if (slot.sessionId === '') {
      term.write('\r\n[Mozel] this terminal has no live session yet\r\n');
      return;
    }
    void api
      .invoke('term:attach', { sessionId: slot.sessionId })
      .then(({ scrollback, at, drawn, info }) => {
        // A terminal not yet in a pane takes the size its program draws for, so the replay lands in place (the pane fits it
        // once shown).
        if (inst.mountedIn === null || inst.mountedIn === this.deps.parking) term.resize(info.cols, info.rows);
        inst.at = at;
        if (scrollback) {
          replaying = true;
          past = drawn;
          term.write(scrollback, () => {
            replaying = past = false;
          });
          this.pasteWaiting(slot.sessionId);
        }
        // What was printed while the snapshot was on its way, without what the snapshot holds of it.
        for (const piece of inst.waiting.splice(0)) this.onData(slot.sessionId, piece.data, piece.at);
        if (info.status === 'exited') this.showEnded(inst, info.exitCode);
        this.fitVisible();
      })
      .catch((err: unknown) => {
        term.write(`\r\n[Mozel] could not attach: ${String(err)}\r\n`);
      });
  }

  /** What goes to the program: a long paste in pieces main takes, none of them ending inside a character. */
  private write(inst: Instance, data: string): void {
    inst.wroteAt = performance.now();
    for (let from = 0; from < data.length; ) {
      let to = Math.min(data.length, from + WRITE_MAX);
      if (to < data.length && (data.codePointAt(to - 1) ?? 0) > 0xffff) to -= 1;
      void api.invoke('term:write', { sessionId: inst.sessionId, data: data.slice(from, to) }).catch((err: unknown) => this.deps.onError(errorWords(err)));
      from = to;
    }
  }

  /** File paths in a buffer line become ⌘-clickable links that open the file in its system app (main: `term:open-path`). */
  private pathLinks(inst: Instance, lineNumber: number): ILink[] | undefined {
    const line = lineAt(rowsOf(inst.term), lineNumber - 1);
    if (!line) return undefined;
    const { cols } = inst.term;
    const links: ILink[] = [];
    for (const match of line.text.matchAll(PATH_RE)) {
      const full = match[0];
      const pathText = match[1]!;
      if (/^https?:/i.test(pathText) || pathText.length < 3) continue;
      // The `:line` after the path (`file.ts:42`) is part of the link, though the system's open ignores it.
      const span = spanOf(line, cols, match.index + full.indexOf(pathText), pathText.length + (match[2] ? match[2].length + 1 : 0));
      const last = span.row * cols + span.col + span.length - 1;
      links.push({
        range: { start: { x: span.col + 1, y: span.row + 1 }, end: { x: (last % cols) + 1, y: Math.floor(last / cols) + 1 } },
        text: pathText,
        activate: (event) => {
          if (!withMod(event)) return;
          void api
            .invoke('term:open-path', { sessionId: inst.sessionId, path: pathText })
            .catch((err: unknown) => this.deps.onError(errorWords(err)));
        },
        decorations: { underline: true, pointerCursor: true },
      });
    }
    return links.length > 0 ? links : undefined;
  }

  private showEnded(inst: Instance, exitCode: number | null): void {
    if (inst.ended) return;
    const code = exitCode === null ? '' : ` · exit ${exitCode}`;
    inst.ended = h(
      'div',
      { class: 'ended' },
      h('span', {}, h('b', {}, 'Session ended'), code),
      h('button', { class: 'btn sm', title: 'The same again, here, in the same folder', on: { click: () => void api.invoke('agent:rerun', { sessionId: inst.sessionId }).catch((err: unknown) => this.deps.onError(errorWords(err))) } }, 'Run Again'),
      h('button', { class: 'btn sm ghost', on: { click: () => this.deps.onClose(inst.itemId, inst.paneId) } }, 'Close'),
    );
    inst.el.appendChild(inst.ended);
  }

  /**
   * Something transient is about to take room from the stage (the reply strip). Terminals keep their size, anchored to
   * the bottom of their pane, so no shell is resized twice within seconds and no prompt is covered; the pane clips their
   * top rows meanwhile.
   */
  hold(): void {
    if (this.held) return;
    this.held = new Map();
    for (const inst of this.instances.values()) {
      const pane = inst.mountedIn;
      if (!pane || pane === this.deps.parking) continue;
      const height = inst.el.offsetHeight;
      if (height < 1) continue;
      this.held.set(inst, pane.clientWidth);
      inst.el.style.top = 'auto';
      inst.el.style.height = `${height}px`;
    }
  }

  /** The room is back: terminals follow their panes again. */
  release(): void {
    if (!this.held) return;
    for (const inst of this.held.keys()) {
      inst.el.style.top = '';
      inst.el.style.height = '';
    }
    this.held = null;
    this.fitVisible();
  }

  private fitVisible(): void {
    if (this.held) {
      // A pane changed width while held (a new layout, a dragged divider): that is a real resize.
      for (const [inst, width] of this.held) {
        if (inst.mountedIn?.clientWidth !== width) {
          this.release();
          return;
        }
      }
    }
    for (const inst of this.instances.values()) {
      const placed = inst.mountedIn !== null && inst.mountedIn !== this.deps.parking;
      if (this.miniature && placed) {
        this.shrink(inst);
        continue;
      }
      if (inst.el.classList.contains('mini')) {
        inst.el.classList.remove('mini');
        inst.el.style.width = '';
        inst.el.style.height = '';
        inst.el.style.transform = '';
      }
      if (!placed || this.held?.has(inst) || this.frozen.has(inst)) continue;
      // A pane made this frame has no size yet (the stage lays it out next frame), and this also runs when any other pane
      // resizes. Fitting to nothing would resize the program to 2 × 1 and then back; the pane's own resize calls this again.
      const box = inst.mountedIn;
      if (!box || box.clientWidth < MIN_BOX || box.clientHeight < MIN_BOX) continue;
      // A pane gliding to a new size passes through many sizes, and fitting at each would make the shell redraw its prompt
      // each time. While its pane is on the way the terminal keeps its size and is fitted once it arrives (`refit`, from the
      // stage). A pane shown again at its old size is fitted at once. A pane whose content is held at its final width (a
      // sidebar's glide, a new arrangement) is fitted at once when its height is not also changing, so lines rewrap as the
      // motion starts.
      const pane = box.closest<HTMLElement>('.panes.animate .pane');
      if (pane?.classList.contains('frozen')) {
        if (Math.abs(pane.getBoundingClientRect().height - parseFloat(pane.style.height)) > 0.5) continue;
      } else if (pane) {
        const live = pane.getBoundingClientRect();
        if (Math.abs(live.width - parseFloat(pane.style.width)) > 0.5 || Math.abs(live.height - parseFloat(pane.style.height)) > 0.5) continue;
      }
      try {
        inst.fit.fit();
        if (!inst.sized) this.tellSize(inst);
      } catch {
        /* container not laid out yet */
      }
    }
  }

  private tellSize(inst: Instance): void {
    inst.sized = true;
    inst.resizedAt = performance.now();
    void api.invoke('term:resize', { sessionId: inst.sessionId, cols: inst.term.cols, rows: inst.term.rows }).catch(() => undefined);
  }

  /** The stage's panes arrived after a glide: terminals take their pane's size, once. */
  refit(): void {
    this.fitVisible();
  }

  /**
   * A divider of a split terminal tab is being dragged (components/term-panes.ts): these terminals keep their size at the
   * top left of their cells until `thaw`, so a program is told one size on release, not one per frame.
   */
  freeze(keys: readonly string[]): void {
    for (const key of keys) {
      const inst = this.instances.get(key);
      if (!inst || this.frozen.has(inst) || inst.el.offsetWidth < 1) continue;
      inst.el.style.width = `${inst.el.offsetWidth}px`;
      inst.el.style.height = `${inst.el.offsetHeight}px`;
      this.frozen.add(inst);
    }
  }

  /** The divider was released: each terminal takes its cell's size, once. */
  thaw(): void {
    for (const inst of this.frozen) {
      inst.el.style.width = '';
      inst.el.style.height = '';
    }
    this.frozen.clear();
    this.fitVisible();
  }

  /**
   * A picture of the terminal at its program's size, scaled down (never up) to its tile's width. When the screen is too
   * tall for the tile the picture is cut at the top and keeps the rows around the cursor.
   */
  private shrink(inst: Instance): void {
    const box = inst.mountedIn;
    const screen = inst.el.querySelector<HTMLElement>('.xterm-screen');
    if (!box || !screen || screen.offsetWidth < 1 || screen.offsetHeight < 1 || box.clientWidth < 1) return;
    const style = getComputedStyle(inst.el);
    const top = parseFloat(style.paddingTop);
    const width = screen.offsetWidth + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const height = screen.offsetHeight + top + parseFloat(style.paddingBottom);
    const scale = Math.min(1, box.clientWidth / width);
    const visible = box.clientHeight / scale; // the terminal height the tile shows, in the terminal's own pixels
    const row = screen.offsetHeight / Math.max(1, inst.term.rows);
    const cursorBottom = top + (inst.term.buffer.active.cursorY + 2) * row;
    const cut = Math.max(0, Math.min(height - visible, cursorBottom - visible));
    inst.el.classList.add('mini');
    inst.el.style.width = `${width}px`;
    inst.el.style.height = `${height}px`;
    inst.el.style.transform = `translateY(${(-cut * scale).toFixed(1)}px) scale(${scale.toFixed(4)})`;
  }

  private dispose(inst: Instance): void {
    window.clearTimeout(inst.settleTimer);
    for (const dispose of inst.disposers) dispose();
    if (inst.mountedIn && inst.mountedIn !== this.deps.parking) this.observer.unobserve(inst.mountedIn);
    inst.term.dispose();
    inst.el.remove();
    this.frozen.delete(inst);
    this.zoomDeltas.delete(inst.key);
    this.instances.delete(inst.key);
    if (inst.sessionId) void api.invoke('term:detach', { sessionId: inst.sessionId }).catch(() => undefined);
  }
}

/** The rows of a terminal's buffer, as shared/term-text.ts reads them. */
function rowsOf(term: Terminal): (y: number) => TextRow | undefined {
  const buffer = term.buffer.active;
  const scratch = buffer.getNullCell();
  return (y) => {
    const line = buffer.getLine(y);
    if (!line) return undefined;
    return {
      text: line.translateToString(true),
      wrapped: line.isWrapped,
      cell: (x) => {
        const cell = line.getCell(x, scratch);
        return cell && { chars: cell.getChars(), width: cell.getWidth() };
      },
    };
  };
}

/** POSIX shell quoting: plain words pass through, anything else goes in single quotes. */
function shellQuote(p: string): string {
  if (/^[A-Za-z0-9_./~:@%+=,-]+$/.test(p)) return p;
  return `'${p.replace(/'/g, `'\\''`)}'`;
}
