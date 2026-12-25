// Asker: every question Mozel puts to the user goes through here (shared/ask.ts). It keeps the waiting questions, picks
// the one each window shows, has the chrome page report where its cause stands, has the ask page measure its card, and
// places the ask view.
//
// One question is on screen per window. One that holds the window (something would be lost) comes before a page's
// request; a page's request shows only while that page is in view. A tab in a window of its own is asked about in that
// window, in its middle. Nothing here knows Electron: views and windows come in through `AskerDeps`.

import { firstFocus, holds, placeCard, viewRect, type About, type Answer, type AskPlace, type AskShow, type Geometry, type Question, type Rect, type Shape, type Size } from '../shared/ask.ts';

/** What the Asker needs of a view that draws questions (main/ask-view.ts). */
export interface AskSurface {
  readonly webContentsId: number;
  send(channel: 'ask:show', payload: AskShow): void;
  send(channel: 'ask:place', payload: AskPlace): void;
  send(channel: 'ask:clear', payload: { id: string | null }): void;
  send(channel: 'ask:focus', payload: { id: string }): void;
  place(bounds: Rect): void;
  raise(): void;
  hide(): void;
  focus(): void;
  isFocused(): boolean;
}

/** Another window that shows a tab's page (a little window, a tab in a window of its own). */
interface OtherWindow {
  view: AskSurface;
  /** Its content size in the chrome's CSS pixels. */
  size: () => { width: number; height: number };
  focused: () => boolean;
  /** Gives the keyboard back to the page in it. */
  focusBack: () => void;
}

interface AskerDeps<W extends object> {
  main: AskSurface;
  /** Asks the chrome page where `about` stands; it answers through `located`, again whenever that moves. */
  locate: (id: string, about: About) => void;
  /** The chrome page may stop following it. */
  release: (id: string) => void;
  /** The main window's content size in the chrome's CSS pixels (before the chrome page has said it). */
  mainSize: () => { width: number; height: number };
  /** CSS pixels of the chrome to device-independent pixels of the window (the UI scale). */
  scale: () => number;
  mainFocused: () => boolean;
  /** The tab's page is in view in the main window. */
  inView: (itemId: string) => boolean;
  /** The window that shows the tab's page when that is not the main one. */
  windowOf: (itemId: string) => W | null;
  /** A view for that window, made when the first question there is asked. */
  open: (win: W) => OtherWindow;
  /** Gives the keyboard back in the main window: to the chrome page or to the page in view. */
  focusBack: (to: 'chrome' | 'page') => void;
  /** Keeps the main window's view above the tabs made since (and under the palette). */
  raise: () => void;
  /** A question holds the main window from now on, or no longer does (the palette gives way to it). */
  held?: (holding: boolean) => void;
  /** The tabs with a question that is not on screen changed (a page behind another asks): their rows are marked. */
  waiting?: (itemIds: string[]) => void;
}

interface Entry {
  id: string;
  question: Question;
  about: About;
  still: boolean;
  /** Asked by the chrome page: nobody waits for its answer once that page is gone. */
  fromChrome: boolean;
  /** It has been on screen: it comes back without moving. */
  seen: boolean;
  onShown: (() => void) | null;
  resolve: (answer: Answer | null) => void;
}

interface Surface<W> {
  win: W | null;
  view: AskSurface;
  other: OtherWindow | null;
  current: Entry | null;
  phase: 'idle' | 'locating' | 'measuring' | 'up';
  geometry: Geometry | null;
  size: Size | null;
  shape: Shape;
  modal: boolean;
  hideTimer: ReturnType<typeof setTimeout> | null;
  locateTimer: ReturnType<typeof setTimeout> | null;
  locateTries: number;
}

/** How long the card takes to leave (ask.css); the view stays for it. */
const LEAVE_MS = 180;
/** A chrome page that does not say where something is (it is still loading) is asked again. */
const LOCATE_RETRY_MS = 400;
const LOCATE_TRIES = 5;
/** A key press counts as what asked for this long. */
const KEY_MS = 1000;

const itemOf = (about: About): string | null => ('itemId' in about ? about.itemId : null);

export class Asker<W extends object> {
  private readonly deps: AskerDeps<W>;
  private readonly pending = new Map<string, Entry>();
  private readonly mainSurface: Surface<W>;
  private readonly others = new Map<W, Surface<W>>();
  private counter = 0;
  private lastKeyAt = 0;
  private lastPointerAt = 0;
  private keyboardWas: 'chrome' | 'page' = 'page';
  private wasHolding = false;
  private waitingKey = '';

  constructor(deps: AskerDeps<W>) {
    this.deps = deps;
    this.mainSurface = this.surface(null, deps.main, null);
  }

  // ----- asking ---------------------------------------------------------------------------

  /**
   * Puts a question and resolves with the answer; null when it went away unanswered (its tab
   * closed, its time ran out, the page that asked is gone). `id`: a name of the caller's, to
   * `cancel` it by. `still`: whether the keyboard asked (no motion); by default, whether a key
   * was the last thing pressed. `onShown`: called when it is on screen for the first time (a
   * page's request waits unseen while another tab is in front).
   */
  ask(question: Question, about: About, options: { id?: string; still?: boolean; fromChrome?: boolean; onShown?: () => void } = {}): Promise<Answer | null> {
    const id = options.id ?? `q${(this.counter += 1)}`;
    this.cancel(id);
    return new Promise((resolve) => {
      this.pending.set(id, { id, question, about, still: options.still ?? this.keyDriven(), fromChrome: options.fromChrome ?? false, seen: false, onShown: options.onShown ?? null, resolve });
      this.refresh();
    });
  }

  cancel(id: string): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    entry.resolve(null);
    this.refresh();
  }

  cancelForItem(itemId: string): void {
    for (const entry of [...this.pending.values()]) if (itemOf(entry.about) === itemId) this.cancel(entry.id);
  }

  /** The chrome page started anew: what it asked has nobody waiting, and what it was following is located again. */
  chromeRestarted(): void {
    for (const entry of [...this.pending.values()]) if (entry.fromChrome) this.cancel(entry.id);
    const surface = this.mainSurface;
    if (surface.current && surface.current.about.at !== 'window') this.begin(surface);
  }

  /** Another window closed. What was asked there waits on: a tab that comes back to the main window is asked about there. */
  windowClosed(win: W): void {
    const surface = this.others.get(win);
    if (!surface) return;
    this.others.delete(win);
    this.clearTimers(surface);
    surface.current = null;
    this.refresh();
  }

  /** The main window closed: nobody answers what was asked there, up or waiting, and whoever asked hears so. */
  closed(): void {
    const left = [...this.pending.values()];
    this.pending.clear();
    this.clearTimers(this.mainSurface);
    this.mainSurface.current = null;
    for (const surface of this.others.values()) this.switchTo(surface, null);
    for (const entry of left) entry.resolve(null);
  }

  /** The keyboard goes to the question that is up in the main window (one that did not take it by itself). */
  goTo(): boolean {
    const surface = this.mainSurface;
    if (!surface.current || surface.phase !== 'up') return false;
    surface.view.focus();
    surface.view.send('ask:focus', { id: surface.current.id });
    return true;
  }

  /**
   * The main window has the user again (the app came forward): a question that holds it has
   * the keyboard, as it would have had when it arrived. (One that leaves the page in use does
   * not take it back from wherever the user put it.)
   */
  windowFocused(): void {
    const surface = this.mainSurface;
    const entry = surface.current;
    if (!entry || surface.phase !== 'up' || !surface.modal || surface.view.isFocused()) return;
    if (firstFocus(entry.question, surface.modal) === null) return;
    surface.view.focus();
    surface.view.send('ask:focus', { id: entry.id });
  }

  /** True while a question that holds the main window is up there, or on its way up. */
  holding(): boolean {
    const surface = this.mainSurface;
    return surface.current !== null && surface.modal && (surface.phase === 'measuring' || surface.phase === 'up');
  }

  /** Says which tabs have a question that is not up anywhere, when that changed. */
  private noteWaiting(): void {
    const up = new Set<Entry>();
    for (const surface of [this.mainSurface, ...this.others.values()]) if (surface.current) up.add(surface.current);
    const ids = new Set<string>();
    for (const entry of this.pending.values()) {
      const itemId = itemOf(entry.about);
      if (itemId !== null && !up.has(entry)) ids.add(itemId);
    }
    const list = [...ids].sort();
    const key = list.join(' ');
    if (key === this.waitingKey) return;
    this.waitingKey = key;
    this.deps.waiting?.(list);
  }

  private noteHold(): void {
    const now = this.holding();
    if (now === this.wasHolding) return;
    this.wasHolding = now;
    this.deps.held?.(now);
  }

  // ----- what the pages say ------------------------------------------------------------------

  /** The chrome page: `about` stands here (said again whenever it moves). */
  located(id: string, geometry: Geometry): void {
    const surface = this.mainSurface;
    if (surface.current?.id !== id) return;
    if (surface.locateTimer) clearTimeout(surface.locateTimer);
    surface.locateTimer = null;
    const hadAnchor = surface.geometry?.anchor != null;
    surface.geometry = geometry;
    if (surface.phase === 'locating') this.show(surface);
    else if (surface.phase === 'up') {
      // Its cause came into sight or went out of it: the card changes its shape, without moving in again.
      if (hadAnchor !== (geometry.anchor !== null)) this.show(surface);
      else this.place(surface, false);
    }
  }

  /** An ask page: its script runs again (the page was loaded anew): what was up there is drawn again. */
  ready(webContentsId: number): void {
    const surface = this.surfaceOfSender(webContentsId);
    if (surface?.current && surface.phase !== 'locating') this.show(surface);
  }

  /** An ask page: the card came out this large. */
  measured(webContentsId: number, id: string, size: Size): void {
    const surface = this.surfaceOfSender(webContentsId);
    if (!surface || surface.current?.id !== id || surface.phase !== 'measuring') return;
    surface.size = size;
    surface.phase = 'up';
    this.place(surface, true);
  }

  /** An ask page: this was answered. Only the question that is up there, and only with an answer it has. */
  answered(webContentsId: number, id: string, action: string, remember: boolean, byKey: boolean, value?: string): void {
    const surface = this.surfaceOfSender(webContentsId);
    const entry = surface?.current;
    if (!surface || !entry || entry.id !== id || surface.phase !== 'up') return;
    if (!entry.question.actions.some((a) => a.id === action) && !entry.question.choices?.some((c) => c.id === action)) return;
    this.noteInput(byKey ? 'key' : 'pointer');
    this.pending.delete(id);
    this.leave(surface, byKey ? 0 : LEAVE_MS);
    // A field's words go with its go action only, within its bounds; nothing here keeps them.
    const field = entry.question.field;
    const go = entry.question.actions.find((a) => a.role === 'go');
    const typed = field && go?.id === action && value !== undefined && value.length >= field.minLength && value.length <= field.maxLength ? value : undefined;
    entry.resolve({ action, remember: remember && entry.question.remember !== null, ...(typed !== undefined ? { value: typed } : {}) });
    this.refresh();
  }

  /** A key or the pointer was pressed somewhere in the app (what asks by key does not move). */
  noteInput(kind: 'key' | 'pointer'): void {
    if (kind === 'key') this.lastKeyAt = Date.now();
    else this.lastPointerAt = Date.now();
  }

  /** Who has the keyboard in the main window, so that it can go back there. */
  noteFocus(where: 'chrome' | 'page'): void {
    this.keyboardWas = where;
  }

  /** Something changed (a tab came into view, a window opened): each window shows what it should. */
  refresh(): void {
    for (const surface of [this.mainSurface, ...this.others.values()]) {
      const next = this.pick(surface);
      if (next !== surface.current) this.switchTo(surface, next);
      else if (surface.current && surface.win === null) this.deps.raise();
    }
    this.noteHold();
    // A question for a window that has no view yet.
    for (const entry of this.pending.values()) {
      const win = this.windowFor(entry);
      if (!win || this.others.has(win)) continue;
      const other = this.deps.open(win);
      const surface = this.surface(win, other.view, other);
      this.others.set(win, surface);
      this.switchTo(surface, this.pick(surface));
    }
    this.noteWaiting();
  }

  /** A window changed its size: a question that holds it covers it again. */
  resized(win: W | null): void {
    const surface = win === null ? this.mainSurface : this.others.get(win);
    if (!surface?.current || surface.phase !== 'up') return;
    if (surface.other) surface.geometry = { window: surface.other.size(), anchor: null, beside: null, over: false };
    else if (surface.geometry) surface.geometry = { ...surface.geometry, window: this.deps.mainSize() };
    this.place(surface, false);
  }

  // ----- internals ---------------------------------------------------------------------------

  private surface(win: W | null, view: AskSurface, other: OtherWindow | null): Surface<W> {
    return { win, view, other, current: null, phase: 'idle', geometry: null, size: null, shape: 'mid', modal: true, hideTimer: null, locateTimer: null, locateTries: 0 };
  }

  /** The last input in this window was a key, within the last second: what follows from it does not move. */
  keyDriven(): boolean {
    return this.lastKeyAt > this.lastPointerAt && Date.now() - this.lastKeyAt < KEY_MS;
  }

  private surfaceOfSender(webContentsId: number): Surface<W> | null {
    if (this.mainSurface.view.webContentsId === webContentsId) return this.mainSurface;
    for (const surface of this.others.values()) if (surface.view.webContentsId === webContentsId) return surface;
    return null;
  }

  private windowFor(entry: Entry): W | null {
    const itemId = itemOf(entry.about);
    return itemId ? this.deps.windowOf(itemId) : null;
  }

  /** The question this window shows: one that holds the window first, then a page's, while that page is in view. */
  private pick(surface: Surface<W>): Entry | null {
    let waiting: Entry | null = null;
    for (const entry of this.pending.values()) {
      if (this.windowFor(entry) !== surface.win) continue;
      if (surface.win !== null) return entry;
      if (holds(entry.question, entry.about)) return entry;
      const itemId = itemOf(entry.about);
      if (!waiting && (itemId === null || this.deps.inView(itemId))) waiting = entry;
    }
    return waiting;
  }

  private clearTimers(surface: Surface<W>): void {
    if (surface.hideTimer) clearTimeout(surface.hideTimer);
    if (surface.locateTimer) clearTimeout(surface.locateTimer);
    surface.hideTimer = null;
    surface.locateTimer = null;
  }

  /** The question that was up is no longer: the keyboard goes back, the view goes once the card has left. */
  private leave(surface: Surface<W>, after: number): void {
    const entry = surface.current;
    if (!entry) return;
    this.clearTimers(surface);
    if (surface.win === null) this.deps.release(entry.id);
    surface.current = null;
    surface.phase = 'idle';
    if (surface.view.isFocused()) {
      if (surface.other) surface.other.focusBack();
      else this.deps.focusBack(this.keyboardWas);
    }
    // Never at once: the next question, if one waits, takes the view over before it would blink.
    surface.hideTimer = setTimeout(() => {
      surface.hideTimer = null;
      if (surface.current) return;
      surface.view.hide();
      surface.view.send('ask:clear', { id: entry.id });
    }, after);
  }

  private switchTo(surface: Surface<W>, next: Entry | null): void {
    // What was up and is still waiting (a page's request under a question that holds the window, a tab out of view) simply goes.
    if (surface.current) this.leave(surface, 0);
    if (!next) return;
    this.clearTimers(surface);
    surface.current = next;
    this.begin(surface);
  }

  /** Finds out where the question stands, then shows it. */
  private begin(surface: Surface<W>): void {
    const entry = surface.current;
    if (!entry) return;
    surface.size = null;
    if (surface.other) {
      // A window of its own has no address to stand beside: the middle.
      surface.geometry = { window: surface.other.size(), anchor: null, beside: null, over: false };
      this.show(surface);
      return;
    }
    if (entry.about.at === 'window') {
      surface.geometry = { window: this.deps.mainSize(), anchor: null, beside: null, over: false };
      this.show(surface);
      return;
    }
    surface.geometry = null;
    surface.phase = 'locating';
    surface.locateTries = 0;
    this.locate(surface, entry);
  }

  private locate(surface: Surface<W>, entry: Entry): void {
    this.deps.locate(entry.id, entry.about);
    surface.locateTries += 1;
    surface.locateTimer = setTimeout(() => {
      surface.locateTimer = null;
      if (surface.current !== entry || surface.phase !== 'locating') return;
      if (surface.locateTries < LOCATE_TRIES) this.locate(surface, entry);
      else {
        // Nobody says where it is: it is asked in the middle rather than not at all.
        surface.geometry = { window: this.deps.mainSize(), anchor: null, beside: null, over: false };
        this.show(surface);
      }
    }, LOCATE_RETRY_MS);
  }

  private show(surface: Surface<W>): void {
    const entry = surface.current;
    const geometry = surface.geometry;
    if (!entry || !geometry) return;
    surface.shape = geometry.anchor ? 'at' : 'mid';
    // What has no place holds the window, whatever it is: a card in the middle with the page live around it would be neither.
    surface.modal = surface.shape === 'mid' || holds(entry.question, entry.about);
    surface.phase = 'measuring';
    if (surface.win === null) this.noteHold();
    surface.view.send('ask:show', {
      id: entry.id,
      question: entry.question,
      shape: surface.shape,
      modal: surface.modal,
      light: surface.modal && surface.shape === 'at',
      // No motion where the keyboard asked, where the card was up before, and where a key answered the one before it.
      still: entry.still || entry.seen || this.keyDriven(),
      focus: firstFocus(entry.question, surface.modal),
    });
  }

  private place(surface: Surface<W>, arrive: boolean): void {
    const entry = surface.current;
    const { geometry, size } = surface;
    if (!entry || !geometry || !size) return;
    const placement = placeCard(geometry, size);
    if (placement.kind === 'mid' && surface.shape === 'at') {
      // No room beside its cause: the middle, with the card measured again in that shape.
      surface.geometry = { ...geometry, anchor: null, beside: null };
      this.show(surface);
      return;
    }
    const rect = viewRect(placement, size, geometry.window, surface.modal);
    const k = this.deps.scale();
    const left = Math.round(rect.x * k);
    const top = Math.round(rect.y * k);
    surface.view.place({ x: left, y: top, width: Math.round((rect.x + rect.width) * k) - left, height: Math.round((rect.y + rect.height) * k) - top });
    if (surface.win === null) this.deps.raise();
    else surface.view.raise();
    surface.view.send(
      'ask:place',
      placement.kind === 'mid'
        ? { id: entry.id, mid: true, x: 0, y: 0, notch: null, origin: { x: 0, y: 0 }, width: rect.width, height: rect.height, arrive }
        : { id: entry.id, mid: false, x: placement.x - rect.x, y: placement.y - rect.y, notch: placement.notch, origin: placement.origin, width: rect.width, height: rect.height, arrive },
    );
    if (!arrive) return;
    if (!entry.seen) entry.onShown?.();
    entry.seen = true;
    const focused = surface.other ? surface.other.focused() : this.deps.mainFocused();
    if (firstFocus(entry.question, surface.modal) !== null && focused) surface.view.focus();
  }
}
