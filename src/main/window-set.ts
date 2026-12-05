// WindowSet: Mozel's chrome windows. Each shows one space (main/state.ts keeps which, and a space is shown in one
// window at most); each has its own chrome page, palette, ask view, list under a field and extension popup. What is
// app-wide (history, bookmarks, settings, extensions, the door, agents, downloads) stays in app.ts.
//
// The set knows which window is "in use": while an IPC call of a window's page is handled, that window; otherwise the
// one last in front. AppState's active space is the space of the window in use (`state.useWindow`), so the code that
// reads "the active space" acts on the right window without being told.
//
// It also says where an event goes: what every page shows (data) to every window; the state to each window as that
// window sees it; what is about a tab, a conversation or a terminal to the window that shows it; anything else (a
// toast, a menu's command) to the window in use.

import type { BrowserWindow, WebContents } from 'electron';
import type { EventChannel, EventPayloads, PaletteMode } from '../shared/ipc.ts';
import type { SideKind } from './conversation-window.ts';
import type { AppState } from './state.ts';
import type { MainWindow } from './window.ts';

/** What a window of its own hears of what the chrome pages hear, by what it shows (main/conversation-window.ts). */
const MIRRORED: Record<SideKind, ReadonlySet<EventChannel>> = {
  conversation: new Set<EventChannel>(['state:update', 'agent:event', 'tasks:update', 'agents:update', 'settings:changed', 'agent:usage', 'agent:workflows', 'agent:secret-asks', 'agent:behind', 'recording:update']),
  // The review of one task: the task, its tab, its conversation or terminal, and what is read again when a guide or a review changes.
  review: new Set<EventChannel>(['state:update', 'tasks:update', 'agents:update', 'settings:changed', 'term:sessions', 'guide:update', 'review:update']),
  // A terminal: what its program prints, and when it ends. (A menu's action is sent to the window that holds it, not mirrored.)
  terminal: new Set<EventChannel>(['state:update', 'settings:changed', 'term:data', 'term:exit', 'term:sessions']),
};

/**
 * Events for one window: the one that shows the tab, conversation or terminal they name, else the window in use.
 * Every other event is the app's and goes to every window. (State, scheme and focus are sent per window by their own code.)
 */
export const TO_ONE_WINDOW: ReadonlySet<EventChannel> = new Set<EventChannel>([
  'status:url',
  'shell:edge',
  'layout:picture-frame',
  'ui:command',
  'ui:settings',
  'find:result',
  'find:show',
  'palette:open',
  'ui:space-colour',
  'ui:space-icon',
  'term:paste',
  'dev:snapshot',
  'toast',
  'term:menu-action',
  'task:show',
  'conversation:handed',
  'review:handed',
  'ui:labels',
  'page:converse',
  'agent:mark',
  'agent:unmark',
  'task:draft',
  'agent:insert',
  'agent:clip',
  'agent:quote-from',
  'agent:attach',
  'ui:rename',
]);

/** A chrome window and what is its own. The parts made after the window (`finish` in app.ts) are set once there. */
export class ChromeWindow<Parts extends object = object> {
  readonly key: string;
  readonly main: MainWindow;
  readonly private: boolean;
  /** The palette, the ask view, the list under a field…: set when the window is finished. */
  parts: Parts | null = null;
  /** The window is on its way out (its close was decided). */
  closing = false;
  /** Its page has loaded once (a second load is a reload after its renderer went). */
  loaded = false;
  /** The tabs with a question that is not on screen, said again to a page that started anew. */
  waitingItems: string[] = [];
  /** The palette was open, or asked for, while a question held the window. */
  paletteWaits: { mode: PaletteMode; query?: string } | null = null;
  /** The item in front when the state last changed (the palette and the list under a field go when it changes). */
  lastActiveId: string | null = null;
  /** The colour scheme this window's pages were last told. */
  announced = '';
  /** Waits for this window's page to say how many boards could not be written (`boards:keep`). */
  kept: ((left: number) => void) | null = null;

  constructor(key: string, main: MainWindow, isPrivate: boolean) {
    this.key = key;
    this.main = main;
    this.private = isPrivate;
  }

  get win(): BrowserWindow {
    return this.main.win;
  }

  get open(): boolean {
    return !this.main.win.isDestroyed() && !this.closing;
  }
}

export class WindowSet<Parts extends object = object> {
  private readonly state: AppState;
  private readonly byKey = new Map<string, ChromeWindow<Parts>>();
  /** webContents id → the key of the window it is part of (chrome page, palette, ask views, list under a field). */
  private readonly owner = new Map<number, string>();
  /** Every webContents that may call main (chrome pages, palettes, ask views, side windows): identity, not liveness. */
  readonly trusted = new Set<number>();
  private readonly mirrors = new Map<WebContents, SideKind>();
  private front: string | null = null;
  private counter = 0;

  constructor(state: AppState) {
    this.state = state;
  }

  /** A key no window has had in this run. */
  nextKey(): string {
    this.counter += 1;
    while (this.byKey.has(`w${this.counter}`)) this.counter += 1;
    return `w${this.counter}`;
  }

  add(window: ChromeWindow<Parts>): void {
    this.byKey.set(window.key, window);
    this.claim(window.key, window.main.win.webContents.id);
  }

  /** The window is gone: its parts are no longer its, and another window is the one in use. */
  remove(key: string): void {
    this.byKey.delete(key);
    for (const [id, owner] of [...this.owner]) if (owner === key) this.owner.delete(id);
    if (this.front === key) this.front = this.all().at(-1)?.key ?? null;
    if (this.state.windowHere() === key && this.front) this.state.useWindow(this.front);
  }

  /** A view of this window's (its palette, an ask view, its list under a field): trusted, and its calls are this window's. */
  claim(key: string, webContentsId: number): void {
    this.owner.set(webContentsId, key);
    this.trusted.add(webContentsId);
  }

  trust(webContentsId: number): void {
    this.trusted.add(webContentsId);
  }

  isTrusted(contents: { id: number }): boolean {
    return this.trusted.has(contents.id);
  }

  get(key: string): ChromeWindow<Parts> | undefined {
    return this.byKey.get(key);
  }

  /** The open windows, in the order they were opened. */
  all(): Array<ChromeWindow<Parts>> {
    return [...this.byKey.values()].filter((window) => !window.main.win.isDestroyed());
  }

  /** The window this page or view is part of, or null (a tab's page, a side window, a stranger). */
  ofContents(contents: { id: number }): ChromeWindow<Parts> | null {
    const key = this.owner.get(contents.id);
    const window = key ? this.byKey.get(key) : undefined;
    return window && !window.main.win.isDestroyed() ? window : null;
  }

  ofWin(win: BrowserWindow | null | undefined): ChromeWindow<Parts> | null {
    return this.all().find((window) => window.win === win) ?? null;
  }

  /** The window that shows this space. */
  ofSpace(spaceId: string | null | undefined): ChromeWindow<Parts> | null {
    const key = spaceId ? this.state.windowShowing(spaceId) : null;
    const window = key ? this.byKey.get(key) : undefined;
    return window && !window.main.win.isDestroyed() ? window : null;
  }

  /** The window that shows this tab's space. */
  ofItem(itemId: string | null | undefined): ChromeWindow<Parts> | null {
    return itemId ? this.ofSpace(this.state.spaceOfItem(itemId)?.id) : null;
  }

  /** The window in use: whose page is being answered, else the one last in front, else the last opened; null with none open. */
  current(): ChromeWindow<Parts> | null {
    const here = this.byKey.get(this.state.windowHere());
    if (here && !here.main.win.isDestroyed()) return here;
    const front = this.front ? this.byKey.get(this.front) : undefined;
    if (front && !front.main.win.isDestroyed()) return front;
    return this.all().at(-1) ?? null;
  }

  /** The window that was last in front (focus moved to it). */
  frontKey(): string | null {
    return this.front;
  }

  /** A window came to the front: it is the one in use from now on. */
  noteFront(key: string): void {
    if (!this.byKey.has(key)) return;
    this.front = key;
    this.state.useWindow(key);
  }

  /**
   * Runs `run` as the window `key`'s: "the active space" is its space meanwhile. Afterwards the window in front is the
   * one in use again, unless what ran brought another window forward (a space or a tab another window shows).
   */
  within<T>(key: string | null | undefined, run: () => T): T {
    if (!key || !this.byKey.has(key)) return run();
    const before = this.state.windowHere();
    this.state.useWindow(key);
    try {
      return run();
    } finally {
      if (this.state.windowHere() === key) this.state.useWindow(this.front && this.byKey.has(this.front) ? this.front : before);
    }
  }

  /** Runs `run` as the window of this tab's space, when one shows it. */
  forItem<T>(itemId: string | null | undefined, run: () => T): T {
    return this.within(this.ofItem(itemId)?.key, run);
  }

  /** A side window's page (a conversation, a review, a terminal in a window of its own) hears what its kind needs. */
  mirror(contents: WebContents, kind: SideKind): void {
    this.mirrors.set(contents, kind);
    contents.once('destroyed', () => this.mirrors.delete(contents));
  }

  /** Where an event about this payload goes when it is for one window. */
  private targetOf(payload: unknown): ChromeWindow<Parts> | null {
    if (typeof payload !== 'object' || payload === null) return null;
    const named = payload as { itemId?: unknown; threadId?: unknown; sessionId?: unknown; spaceId?: unknown };
    if (typeof named.itemId === 'string') return this.ofItem(named.itemId);
    if (typeof named.threadId === 'string') return this.ofItem(this.state.findAgentItem(named.threadId)?.id);
    if (typeof named.sessionId === 'string') return this.ofItem(this.state.findTerminalOf(named.sessionId)?.id);
    if (typeof named.spaceId === 'string') return this.ofSpace(named.spaceId);
    return null;
  }

  /** Sends an event where it belongs (see the head of this file). */
  send<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    if (channel === 'state:update') {
      this.sendState();
      return;
    }
    if (TO_ONE_WINDOW.has(channel)) (this.targetOf(payload) ?? this.current())?.main.send(channel, payload);
    else for (const window of this.all()) window.main.send(channel, payload);
    this.toMirrors(channel, payload);
  }

  /** The state to every window as it sees it (its space is the active one), and to the side windows as the window in use sees it. */
  sendState(): void {
    for (const window of this.all()) window.main.send('state:update', this.state.snapshotFor(window.key));
    const here = this.current();
    if (this.mirrors.size > 0) this.toMirrors('state:update', here ? this.state.snapshotFor(here.key) : this.state.snapshot());
  }

  private toMirrors<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    for (const [contents, kind] of this.mirrors) if (MIRRORED[kind].has(channel) && !contents.isDestroyed()) contents.send(channel, payload);
  }
}
