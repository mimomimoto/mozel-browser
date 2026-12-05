// TerminalHost: one xterm.js instance per terminal shown (a terminal tab's own, and each pane of a split terminal
// tab), kept under its slot's key (components/term-panes.ts `slotKey`). Instances are mounted into whichever pane or
// cell shows them, parked while hidden, and never recreated by a re-render.
// Extras: ⌘-click on URLs opens a tab, ⌘-click on file paths opens the file in the system's app for it, OSC 7 reports
// the shell's working directory to main, and "Paste into terminal" arrives as `term:paste`.

import { Terminal, type ILink } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { DEFAULT_TERMINAL_SETTINGS, TERMINAL_FIXED, type PtySessionInfo, type TerminalMenuAction, type TerminalSettings } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { clear, h } from '../lib/dom.ts';
import { stableTitle } from '../../shared/ai-cli.ts';
import { printsText } from '../../shared/ansi.ts';
import { onSchemeChange } from '../lib/scheme.ts';
import { terminalLook } from '../lib/term-look.ts';
import { clipboardWrite } from '../lib/term-clipboard.ts';
import { keyboardElsewhere } from '../lib/input.ts';
import { guardInputMethod } from './terminal-ime.ts';
import { lineEditing } from './terminal-editing.ts';
import { withMod } from '../lib/platform.ts';
import type { TermSlot } from './term-panes.ts';

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

/** Smaller than this in either direction, a pane is not laid out yet: nothing is fitted to it. */
const MIN_BOX = 40;
/** How long a pane chosen with the pointer outweighs a tab's state that does not say so yet (`chosen`). */
const CHOSEN_MS = 2_000;
/**
 * A shell has settled once it has been quiet this long after its first output (banner, prompt, a tmux redraw):
 * output from then on is news to a strip that does not show it; output before it is not.
 */
const SETTLE_MS = 1_500;
/** What a program prints this soon after it was told a new size is its redraw for that size, not news. */
const REDRAW_MS = 600;
/**
 * What a program prints this soon after the terminal wrote to it is its echo or its answer, not news: inside tmux the echo
 * of a line typed just before its shell was left comes a little later than from a shell of its own.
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
  search: { text: string; hits: Array<{ row: number; col: number }>; index: number } | null;
  /** Its program has been quiet a while after its first output (`SETTLE_MS`), and the timer that waits for that. */
  settled: boolean;
  settleTimer: number;
  /** When its program was last told a new size (performance.now()). */
  resizedAt: number;
  /** When the terminal last wrote to its program (a key, a paste, an answer). */
  wroteAt: number;
}

export interface TerminalHostDeps {
  parking: HTMLElement;
  /** "Session ended" › Close: the tab, or the pane of a split tab (`paneId`). */
  onClose: (itemId: string, paneId: string) => void;
  /** A program named its terminal: told for a tab's own terminal only (a pane does not rename its tab). */
  onTitle: (itemId: string, title: string) => void;
  onError: (message: string) => void;
  onFind: (itemId: string) => void;
  /** BEL from a session: attention + (main) a notification when out of view. */
  onBell: (sessionId: string) => void;
  /** A pane of a split tab took the keyboard (a press, a click in it): its tab is told, so that it stays there. */
  onFocusPane?: (itemId: string, paneId: string) => void;
  /**
   * A program printed something after it had settled, and not as its redraw for a new size: a shell its tab does not show
   * gets a dot in the strip (components/term-panes.ts).
   */
  onNews?: (sessionId: string) => void;
  /** A program in a pane (not the tab's own terminal) named its terminal: its shell takes the name, not the tab. */
  onPaneTitle?: (sessionId: string, title: string) => void;
  /** A session as main last told it: inside tmux, the pane's state that the line editing goes by. */
  session?: (sessionId: string) => PtySessionInfo | undefined;
}

export class TerminalHost {
  private instances = new Map<string, Instance>();
  /** The key of the terminal with the keyboard (the tab in front's pane that has it). */
  private focusId: string | null = null;
  /** Each tab's pane with the keyboard, by the tab: what Find, zoom and the menus act on. */
  private focusOf = new Map<string, string>();
  private settings: TerminalSettings = { ...DEFAULT_TERMINAL_SETTINGS };
  private zoomDeltas = new Map<string, number>(); // per terminal key: session-only font size offset from ⌘+ / ⌘-
  /** Terminals that keep their size while a divider of their tab is dragged: fitted once when it is let go. */
  private frozen = new Set<Instance>();
  /**
   * A pane the user put the keyboard in, by its tab, until the tab's state says so too: a redraw from a state of a moment
   * before must not take the keyboard back to the pane that had it.
   */
  private chosen = new Map<string, { key: string; at: number }>();
  private readonly deps: TerminalHostDeps;
  private readonly observer: ResizeObserver;
  /** While held (see `hold`): each terminal's pane width when the hold began. */
  private held: Map<Instance, number> | null = null;
  /**
   * The Wall shows every terminal as a picture of itself: mounted where the Wall says and scaled
   * down to fit, never fitted. No program is resized (and redraws, or prints a prompt again)
   * because someone looked at all of them at once.
   */
  private miniature = false;
  private rescale = 0;

  constructor(deps: TerminalHostDeps) {
    this.deps = deps;
    this.observer = new ResizeObserver(() => this.fitVisible());
    darkQuery.addEventListener('change', () => this.restyle());
    onSchemeChange(() => this.restyle());
  }

  /** Applies user settings (Settings panel) to every terminal, live. */
  setSettings(settings: TerminalSettings): void {
    this.settings = { ...settings };
    this.restyle();
  }

  /**
   * The colours again: at once, and once more when the page has drawn. The terminal reads what the
   * glass is from the page, and whoever changed that (the share let through, the appearance, a
   * space's colour) may be told of the change after this.
   */
  restyle(): void {
    this.applySettings();
    cancelAnimationFrame(this.restyleFrame);
    this.restyleFrame = requestAnimationFrame(() => this.applySettings());
  }
  private restyleFrame = 0;

  /** The terminal of a tab a command acts on: the pane named, else its pane with the keyboard, else its own. */
  private of(itemId: string, paneId?: string): Instance | undefined {
    if (paneId !== undefined) for (const inst of this.instances.values()) if (inst.itemId === itemId && inst.paneId === paneId) return inst;
    const focused = this.focusOf.get(itemId);
    const inst = focused !== undefined ? this.instances.get(focused) : undefined;
    if (inst) return inst;
    for (const one of this.instances.values()) if (one.itemId === itemId && one.paneId === itemId) return one;
    return undefined;
  }

  /** Native context menu result. Copy/paste go through the clipboard API of the chrome page. */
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
        inst.term.clear();
        break;
      case 'find':
        this.deps.onFind(itemId);
        break;
      case 'ask-command':
        this.askCommand(inst);
        break;
    }
  }

  /** The terminal in front gets the field that asks for a command (Edit › Ask for a Command). */
  askCommandActive(): boolean {
    const inst = this.focusId ? this.instances.get(this.focusId) : undefined;
    if (!inst) return false;
    this.askCommand(inst);
    return true;
  }

  /**
   * Ask for a command in words: a field over the foot of the terminal. Return asks an agent's lightest model
   * (main/app.ts `term:suggest`) with the terminal's last lines and shows the proposed line with what it does.
   * Return again, or Type It, types it at the prompt and runs nothing; Escape leaves. The field lies beside the
   * terminal's own element so that the terminal does not take the keyboard back.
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
        const answer = await api.invoke('term:suggest', { itemId: inst.itemId, words, lines: this.lastLines(inst, 40) });
        // A newer question, or the field gone: this answer is for nobody.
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
        said.append(h('span', { class: 'term-ask-note term-ask-failed' }, (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
      }
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        // The same words again: the line proposed is taken; other words ask anew.
        if (proposal && proposal.words === field.value.trim()) type();
        else void ask();
      }
    });
    inst.el.append(box);
    field.focus();
  }

  /** The terminal's last lines as text (what the words may be about), the newest at the end. */
  private lastLines(inst: Instance, count: number): string {
    const buffer = inst.term.buffer.active;
    const end = buffer.baseY + buffer.cursorY;
    const out: string[] = [];
    for (let row = Math.max(0, end - count + 1); row <= end; row += 1) out.push(buffer.getLine(row)?.translateToString(true) ?? '');
    return out.join('\n').slice(-20_000);
  }

  /**
   * Scrollback search without an addon: scans the buffer for the text (case-insensitive), selects
   * the current hit and scrolls it into view. Returns the hit count and the 1-based position.
   */
  search(itemId: string, text: string, forward: boolean, next: boolean): { matches: number; index: number } {
    const inst = this.of(itemId);
    if (!inst) return { matches: 0, index: 0 };
    const needle = text.toLowerCase();
    if (needle === '') {
      inst.search = null;
      inst.term.clearSelection();
      return { matches: 0, index: 0 };
    }
    if (!inst.search || inst.search.text !== needle) {
      const buffer = inst.term.buffer.active;
      const hits: Array<{ row: number; col: number }> = [];
      for (let row = 0; row < buffer.length && hits.length < 5000; row += 1) {
        const line = buffer.getLine(row)?.translateToString(true).toLowerCase() ?? '';
        let col = line.indexOf(needle);
        while (col !== -1) {
          hits.push({ row, col });
          col = line.indexOf(needle, col + Math.max(1, needle.length));
        }
      }
      // Start from the first hit at or below the top of the viewport, else the last one.
      const top = buffer.viewportY;
      let index = hits.findIndex((hit) => hit.row >= top);
      if (index === -1) index = hits.length - 1;
      inst.search = { text: needle, hits, index };
    } else if (next && inst.search.hits.length > 0) {
      const n = inst.search.hits.length;
      inst.search.index = (inst.search.index + (forward ? 1 : -1) + n) % n;
    }
    const hit = inst.search.hits[inst.search.index];
    if (!hit) {
      inst.term.clearSelection();
      return { matches: 0, index: 0 };
    }
    inst.term.select(hit.col, hit.row, text.length);
    inst.term.scrollToLine(Math.max(0, hit.row - Math.floor(inst.term.rows / 2)));
    return { matches: inst.search.hits.length, index: inst.search.index + 1 };
  }

  /** What is selected in a terminal, as text; '' when nothing is. */
  selectionOf(itemId: string): string {
    const inst = this.of(itemId);
    return inst?.term.hasSelection() ? inst.term.getSelection() : '';
  }

  clearSearch(itemId: string): void {
    const inst = this.of(itemId);
    if (!inst) return;
    inst.search = null;
    inst.term.clearSelection();
  }

  /** ⌘+ / ⌘- / ⌘0 while a terminal is active: a temporary size change, not persisted. */
  /** Zoom applies to the focused terminal only; each pane keeps its own offset. */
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
   * Mounts every placed terminal into its pane or cell, parks the rest, focuses `focusId` (a slot's key). With
   * `miniature` the places are the Wall's tiles: the terminals are shown scaled, not fitted. A tab that was given another
   * session (a task's agent started again in its tab) gets a terminal of that one: its slot's key is another.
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
    // The tab in front's pane with the keyboard: the one just chosen in it, while its state has not caught up.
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
        if (target !== this.deps.parking) this.observer.observe(target);
      }
    }
    requestAnimationFrame(() => {
      this.fitVisible();
      // The keyboard goes to the terminal that should have it, unless it is there already or somewhere it must not be
      // taken from.
      const want = this.focusId ? this.instances.get(this.focusId) : undefined;
      if (want && !this.miniature && !keyboardElsewhere('.xterm') && !want.el.contains(document.activeElement)) want.term.focus();
    });
    // A terminal that was never on screen measures its cells only once it is: look again shortly after.
    if (miniature) for (const delay of [120, 400]) window.setTimeout(() => this.miniature && this.fitVisible(), delay);
  }

  onData(sessionId: string, data: string): void {
    let shown = false;
    let news = false;
    for (const inst of this.instances.values())
      if (inst.sessionId === sessionId) {
        inst.term.write(data);
        shown = true;
        if (this.heard(inst, data)) news = true;
      }
    if (news) this.deps.onNews?.(sessionId);
    // A paste that came before the terminal was drawn goes in once its program has said something (its prompt).
    const waiting = this.pastes.get(sessionId);
    if (shown && waiting !== undefined) {
      this.pastes.delete(sessionId);
      window.setTimeout(() => this.paste(sessionId, waiting.text, waiting.run), 120);
    }
    // On the Wall a picture follows its cursor: looked at again shortly after new output, not on every chunk.
    if (this.miniature && this.rescale === 0) {
      this.rescale = window.setTimeout(() => {
        this.rescale = 0;
        if (this.miniature) this.fitVisible();
      }, 150);
    }
  }

  /**
   * Output reached a terminal: news once its program has settled (quiet for `SETTLE_MS` after its first output) and when it
   * is neither the redraw that follows a new size, nor the echo of what was just typed, nor only escape sequences (tmux
   * sends the cursor's state again while a command runs). Until it has settled, each output starts the wait again.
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

  /** Pastes for terminals not drawn yet (one just opened), kept until their program has said something. */
  private readonly pastes = new Map<string, { text: string; run: boolean }>();

  /** `run`: Return goes in after the paste, through the terminal's own input, so that it follows the pasted text. */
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
   * The last `max` rows of a session as text, top to bottom, down to the bottom of its screen: what has
   * scrolled away as well as what is on it. `wrapped[i]` says that the terminal itself broke row
   * i off the row above (a line longer than the screen is wide). Null when no terminal holds
   * the session.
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
    if (!this.focusId) return;
    const inst = this.instances.get(this.focusId);
    inst?.term.clear();
    inst?.term.focus();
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
      void api.invoke('term:paste-paths', { sessionId: inst.sessionId, paths: quoted }).catch((err: unknown) => this.deps.onError(String(err)));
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
      // Option and a drag select text even while the program reads the mouse (tmux, vim, an agent's screen).
      macOptionClickForcesSelection: true,
      // A click moves the cursor on the shell's line (components/terminal-editing.ts), with or without Option: xterm.js's
      // own Option-click counts cells, not characters, and inside tmux it would send ↑ and ↓ (history) as well.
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

    const inst: Instance = { key: slot.key, itemId: slot.itemId, paneId: slot.paneId, sessionId: slot.sessionId, el, term, fit, ended: null, disposers: [], mountedIn: null, search: null, settled: false, settleTimer: 0, resizedAt: 0, wroteAt: 0 };
    this.instances.set(slot.key, inst);
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      // What is selected goes along: a quote is taken from the terminal that was pressed, in whichever window.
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

    // The line at the prompt is edited as a text field is (components/terminal-editing.ts).
    const editing = lineEditing(term, el, {
      session: () => this.deps.session?.(inst.sessionId),
      send: (data) => {
        inst.wroteAt = performance.now();
        void api.invoke('term:write', { sessionId: inst.sessionId, data }).catch((err: unknown) => this.deps.onError(String(err)));
      },
      editState: () => api.invoke('term:edit-state', { sessionId: inst.sessionId }),
      jumpInTmux: (back, prompts) => api.invoke('term:prompt-jump', { sessionId: inst.sessionId, back, prompts }),
    });
    // What an input method puts in reaches the shell once (components/terminal-ime.ts); its guard asks the line editing next.
    const inputMethod = guardInputMethod(term, editing.key);
    /**
     * While the screen kept in main is written into a new terminal (`term:attach`), what the terminal answers is for
     * nobody: the program asked long ago (tmux queries a new terminal's attributes and modes), and answers sent now
     * would land at its prompt as typed text. Only what begins with an escape is dropped (every answer does); a key
     * typed meanwhile still reaches the program.
     */
    let replaying = false;
    const onData = term.onData((data) => {
      if ((replaying && data.startsWith('\u001b')) || data === '' || !inputMethod.passes(data)) return;
      editing.typed(data);
      inst.wroteAt = performance.now();
      void api.invoke('term:write', { sessionId: inst.sessionId, data }).catch((err: unknown) => this.deps.onError(String(err)));
    });
    const onResize = term.onResize(({ cols, rows }) => {
      inst.resizedAt = performance.now();
      void api.invoke('term:resize', { sessionId: inst.sessionId, cols, rows }).catch(() => undefined);
    });
    // Programs animate their title (a spinner glyph, a blinking mark): the item is renamed only
    // when the words change, so its row does not flicker and is not saved several times a second.
    let lastTitle = '';
    const onTitle = term.onTitleChange((title) => {
      const stable = stableTitle(title);
      if (stable === '' || stable === lastTitle) return;
      lastTitle = stable;
      if (inst.paneId === inst.itemId) this.deps.onTitle(inst.itemId, stable);
      else this.deps.onPaneTitle?.(inst.sessionId, stable);
    });
    const bell = term.onBell(() => this.deps.onBell(inst.sessionId));
    // Selecting text copies nothing by itself (TERMINAL_FIXED.copyOnSelect): ⌘C copies.
    inst.disposers.push(() => bell.dispose());
    const osc7 = term.parser.registerOscHandler(7, (data) => {
      try {
        const url = new URL(data);
        if (url.protocol === 'file:') void api.invoke('term:cwd', { sessionId: inst.sessionId, cwd: decodeURIComponent(url.pathname) }).catch(() => undefined);
      } catch {
        /* not a file URL */
      }
      return true;
    });
    // A program sets the clipboard with OSC 52: tmux when a drag over its pane ends (it reads the mouse, so the terminal
    // itself selects nothing), editors and agents' copy commands. Only the terminal with the keyboard, in the window in
    // front, may write; a read is never answered (lib/term-clipboard.ts).
    const osc52 = term.parser.registerOscHandler(52, (data) => {
      const text = clipboardWrite(data);
      if (text !== null && document.hasFocus() && el.contains(document.activeElement)) void navigator.clipboard.writeText(text).catch(() => undefined);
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
      .then(({ scrollback, info }) => {
        // A terminal that is not in a pane yet takes the size its program draws for, so that what
        // it drew replays in place (the pane fits it once it is shown).
        if (inst.mountedIn === null || inst.mountedIn === this.deps.parking) term.resize(info.cols, info.rows);
        if (scrollback) {
          replaying = true;
          term.write(scrollback, () => {
            replaying = false;
          });
        }
        if (info.status === 'exited') this.showEnded(inst, info.exitCode);
        this.fitVisible();
      })
      .catch((err: unknown) => {
        term.write(`\r\n[Mozel] could not attach: ${String(err)}\r\n`);
      });
  }

  /** File paths in a buffer line become ⌘-clickable links that open the file in the app the system has for it (main: `term:open-path`). */
  private pathLinks(inst: Instance, lineNumber: number): ILink[] | undefined {
    const line = inst.term.buffer.active.getLine(lineNumber - 1);
    if (!line) return undefined;
    const text = line.translateToString(true);
    const links: ILink[] = [];
    for (const match of text.matchAll(PATH_RE)) {
      const full = match[0];
      const pathText = match[1]!;
      const start = match.index + full.indexOf(pathText);
      // The line after the path (`file.ts:42`) is part of the link, though the system's open has no place for it.
      const end = start + pathText.length + (match[2] ? match[2].length + 1 : 0);
      if (/^https?:/i.test(pathText) || pathText.length < 3) continue;
      links.push({
        range: { start: { x: start + 1, y: lineNumber }, end: { x: end, y: lineNumber } },
        text: pathText,
        activate: (event) => {
          if (!withMod(event)) return;
          void api
            .invoke('term:open-path', { sessionId: inst.sessionId, path: pathText })
            .catch((err: unknown) => this.deps.onError(String(err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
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
      h('button', { class: 'btn sm', on: { click: () => this.deps.onClose(inst.itemId, inst.paneId) } }, 'Close'),
    );
    inst.el.appendChild(inst.ended);
  }

  /**
   * Something transient is about to take room from the stage (the reply strip). Terminals keep the
   * size they have, anchored to the bottom of their pane, so no shell is resized twice within
   * seconds and no prompt is covered; the pane clips their top rows meanwhile.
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
      // A pane made in this very frame has no size yet (the stage lays it out on the next one), and this is also called
      // when any other pane changes size. Fitting to nothing would resize the program to 2 × 1 and then again: the pane's
      // own resize brings us back.
      const box = inst.mountedIn;
      if (!box || box.clientWidth < MIN_BOX || box.clientHeight < MIN_BOX) continue;
      // A pane gliding to a new size (a split, a drawer opened with the pointer) passes through many sizes; fitting at each
      // would make the shell redraw its prompt each time. While its pane is on the way (not yet the size it was given) the
      // terminal keeps its size and is fitted once the pane has arrived (`refit`, from the stage). A pane shown again at the
      // size it had is fitted at once. A pane whose content is held at its final width (a sidebar's glide, a new
      // arrangement) is fitted at once when its height is not changing too, so lines rewrap as the motion starts.
      const pane = box.closest<HTMLElement>('.panes.animate .pane');
      if (pane?.classList.contains('frozen')) {
        if (Math.abs(pane.getBoundingClientRect().height - parseFloat(pane.style.height)) > 0.5) continue;
      } else if (pane) {
        const live = pane.getBoundingClientRect();
        if (Math.abs(live.width - parseFloat(pane.style.width)) > 0.5 || Math.abs(live.height - parseFloat(pane.style.height)) > 0.5) continue;
      }
      try {
        inst.fit.fit();
      } catch {
        /* container not laid out yet */
      }
    }
  }

  /** The stage's panes have arrived after a glide: terminals take the size of their pane, once. */
  refit(): void {
    this.fitVisible();
  }

  /**
   * A divider of a split terminal tab is being dragged (components/term-panes.ts): these terminals keep the size they
   * have, at the top left of their cells, which cover or uncover them; none is fitted until `thaw`. A program is told
   * one size, when the divider is let go, not one at every frame of the drag.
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

  /** The divider was let go: each terminal takes its cell's size, once. */
  thaw(): void {
    for (const inst of this.frozen) {
      inst.el.style.width = '';
      inst.el.style.height = '';
    }
    this.frozen.clear();
    this.fitVisible();
  }

  /**
   * A picture of the terminal at the size its program draws for, scaled down to the width of
   * its tile (never up). When the whole screen is too tall for the tile the picture is cut at
   * the top and keeps the rows around the cursor: that is where things happen.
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
    const visible = box.clientHeight / scale; // how much of the terminal's height the tile shows, in the terminal's own pixels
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

/** POSIX shell quoting: plain words pass through, anything else goes in single quotes. */
export function shellQuote(p: string): string {
  if (/^[A-Za-z0-9_./~:@%+=,-]+$/.test(p)) return p;
  return `'${p.replace(/'/g, `'\\''`)}'`;
}
