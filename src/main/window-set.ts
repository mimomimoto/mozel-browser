// WindowSet: the chrome windows. Each shows one space (main/state.ts keeps which; a space is shown in one window at
// most) and has its own chrome page, palette, ask view, list under a field and extension popup. App-wide parts
// (history, bookmarks, settings, extensions, the door, agents, downloads) stay in app.ts.
//
// The window "in use" is the one whose page's IPC call is being handled, else the one last in front. AppState's
// active space is that window's space (`state.useWindow`), so code that reads "the active space" acts on it.
//
// Event routing: data every page shows goes to every window; the state goes to each window as it sees it; events about
// a tab or a terminal go to the window that shows it; what happens in a conversation goes to its own page alone
// (main/conversation-views.ts); anything else (a toast, a menu command) goes to the window in use.

import type { BrowserWindow, WebContents } from 'electron';
import type { AppStateSnapshot, EventChannel, EventPayloads, PaletteMode } from '../shared/ipc.ts';
import { OF_ONE_CONVERSATION } from '../shared/conversation-pane.ts';
import { changedState, copyData, stateChange } from '../shared/state-patch.ts';
import type { ConversationViews } from './conversation-views.ts';
import type { SideKind } from './conversation-window.ts';
import type { AppState } from './state.ts';
import type { MainWindow } from './window.ts';

/** The side windows' view of the state: the one of the window in use (a window's own view goes by its key). */
const BESIDE = 'beside';

/** The events a side window (main/conversation-window.ts) receives, by what it shows. */
const MIRRORED: Record<SideKind, ReadonlySet<EventChannel>> = {
  conversation: new Set<EventChannel>(['state:update', 'agent:event', 'tasks:update', 'agents:update', 'settings:changed', 'agent:kept-unread', 'agent:drafted', 'agent:kept-sign-ins', 'recording:update']),
  review: new Set<EventChannel>(['state:update', 'tasks:update', 'agents:update', 'settings:changed', 'term:sessions', 'guide:update', 'review:update']),
  // A menu's action goes to the window that holds the terminal; it is not mirrored.
  terminal: new Set<EventChannel>(['state:update', 'settings:changed', 'term:data', 'term:exit', 'term:sessions']),
};

/**
 * Events for one window: the one that shows the tab, conversation or terminal they name, else the window in use.
 * Every other event goes to every window. State, scheme and focus are sent per window by their own code.
 */
const TO_ONE_WINDOW: ReadonlySet<EventChannel> = new Set<EventChannel>([
  'status:url',
  'shell:edge',
  'ui:command',
  'ui:settings',
  'find:result',
  'find:show',
  'palette:open',
  'ui:space-colour',
  'ui:space-icon',
  'ui:project-icon',
  'ui:folder-colour',
  'ui:bookmark-folder-gone',
  'ui:order-move',
  'term:paste',
  'dev:snapshot',
  'toast',
  'term:menu-action',
  'task:show',
  'conversation:handed',
  'review:handed',
  'ui:labels',
  'page:converse',
  'task:draft',
  'agent:quote-from',
  'ui:rename',
]);

/** A chrome window and its parts. The parts made after the window (`finish` in app.ts) are set once there. */
export class ChromeWindow<Parts extends object = object> {
  readonly key: string;
  readonly main: MainWindow;
  readonly private: boolean;
  parts: Parts | null = null;
  /** Its close was decided. */
  closing = false;
  /** Its page has loaded once; a second load is a reload after its renderer went. */
  loaded = false;
  /** Tabs with a question that is not on screen, said again to a page that started anew. */
  waitingItems: string[] = [];
  /** The palette was open, or asked for, while a question held the window. */
  paletteWaits: { mode: PaletteMode; query?: string } | null = null;
  /** The item in front at the last state change; the palette and the list under a field close when it changes. */
  lastActiveId: string | null = null;
  announced = '';
  /** Resolves with how many boards this window's page could not write (`boards:keep`). */
  kept: ((left: number) => void) | null = null;

  constructor(key: string, main: MainWindow, isPrivate: boolean) {
    this.key = key;
    this.main = main;
    this.private = isPrivate;
  }

  get win(): BrowserWindow {
    return this.main.win;
  }
}

export class WindowSet<Parts extends object = object> {
  private readonly state: AppState;
  private readonly byKey = new Map<string, ChromeWindow<Parts>>();
  /** webContents id to the key of its window (chrome page, palette, ask views, list under a field). */
  private readonly owner = new Map<number, string>();
  /** Every webContents that may call main (chrome pages, palettes, ask views, side windows): identity, not liveness. */
  readonly trusted = new Set<number>();
  private readonly mirrors = new Map<WebContents, SideKind>();
  /** The conversations on the windows' stages, pages of their own: told what concerns them (set once they can be). */
  conversations: Pick<ConversationViews, 'hear' | 'hearState'> | null = null;
  /** What the pages of a view were last told of the state, by number: what differs from it is told next (`sendState`). */
  private readonly told = new Map<string, { rev: number; state: AppStateSnapshot }>();
  private front: string | null = null;
  private counter = 0;

  constructor(state: AppState) {
    this.state = state;
  }

  nextKey(): string {
    this.counter += 1;
    while (this.byKey.has(`w${this.counter}`)) this.counter += 1;
    return `w${this.counter}`;
  }

  add(window: ChromeWindow<Parts>): void {
    this.byKey.set(window.key, window);
    this.claim(window.key, window.main.win.webContents.id);
  }

  /** The window is gone: its parts are released and another window becomes the one in use. */
  remove(key: string): void {
    this.byKey.delete(key);
    this.told.delete(key);
    for (const [id, owner] of [...this.owner]) if (owner === key) this.owner.delete(id);
    if (this.front === key) this.front = this.all().at(-1)?.key ?? null;
    if (this.state.windowHere() === key && this.front) this.state.useWindow(this.front);
  }

  /** A view of this window (palette, ask view, list under a field): trusted, and its calls count as this window's. */
  claim(key: string, webContentsId: number): void {
    this.owner.set(webContentsId, key);
    this.trusted.add(webContentsId);
  }

  trust(webContentsId: number): void {
    this.trusted.add(webContentsId);
  }

  /** A view that was let go: it calls main no more. */
  disclaim(webContentsId: number): void {
    this.owner.delete(webContentsId);
    this.trusted.delete(webContentsId);
  }

  isTrusted(contents: { id: number }): boolean {
    return this.trusted.has(contents.id);
  }

  get(key: string): ChromeWindow<Parts> | undefined {
    return this.byKey.get(key);
  }

  all(): Array<ChromeWindow<Parts>> {
    return [...this.byKey.values()].filter((window) => !window.main.win.isDestroyed());
  }

  /** The window this page or view belongs to, or null (a tab's page, a side window, an unknown sender). */
  ofContents(contents: { id: number }): ChromeWindow<Parts> | null {
    const key = this.owner.get(contents.id);
    const window = key ? this.byKey.get(key) : undefined;
    return window && !window.main.win.isDestroyed() ? window : null;
  }

  ofSpace(spaceId: string | null | undefined): ChromeWindow<Parts> | null {
    const key = spaceId ? this.state.windowShowing(spaceId) : null;
    const window = key ? this.byKey.get(key) : undefined;
    return window && !window.main.win.isDestroyed() ? window : null;
  }

  ofItem(itemId: string | null | undefined): ChromeWindow<Parts> | null {
    return itemId ? this.ofSpace(this.state.spaceOfItem(itemId)?.id) : null;
  }

  /** The window in use: whose page is being answered, else the one last in front, else the last opened; null if none. */
  current(): ChromeWindow<Parts> | null {
    const here = this.byKey.get(this.state.windowHere());
    if (here && !here.main.win.isDestroyed()) return here;
    const front = this.front ? this.byKey.get(this.front) : undefined;
    if (front && !front.main.win.isDestroyed()) return front;
    return this.all().at(-1) ?? null;
  }

  /** A window came to the front: it is the one in use from now on. */
  noteFront(key: string): void {
    if (!this.byKey.has(key)) return;
    this.front = key;
    this.state.useWindow(key);
  }

  /**
   * Runs `run` as window `key`: "the active space" is its space meanwhile. Afterwards the window in front is the one in
   * use again, unless `run` brought another window forward.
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

  forItem<T>(itemId: string | null | undefined, run: () => T): T {
    return this.within(this.ofItem(itemId)?.key, run);
  }

  /** A side window's page (a conversation, a review or a terminal in its own window) receives the events of its kind. */
  mirror(contents: WebContents, kind: SideKind): void {
    this.mirrors.set(contents, kind);
    contents.once('destroyed', () => {
      this.mirrors.delete(contents);
      if (this.mirrors.size === 0) this.told.delete(BESIDE);
    });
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
    if (channel === 'state:update') throw new Error('The state goes to each window as it sees it: sendState');
    if (TO_ONE_WINDOW.has(channel)) (this.targetOf(payload) ?? this.current())?.main.send(channel, payload);
    else if (!OF_ONE_CONVERSATION.has(channel)) for (const window of this.all()) window.main.send(channel, payload);
    this.toMirrors(channel, payload);
    this.conversations?.hear(channel, payload);
  }

  /**
   * The state changed: every window hears what changed in it as that window sees it, and the side windows what changed
   * for the window in use. A page that has not asked for the state yet (`stateFor`) hears nothing: it asks as it starts.
   */
  sendState(): void {
    for (const window of this.all()) this.tell(window.key, this.seenFrom(window.key));
    if (this.mirrors.size > 0) this.tell(BESIDE, this.seenFrom(BESIDE));
  }

  /** The whole state, for a page that starts or missed a change, numbered so that the next change goes on top of it. */
  stateFor(page: WebContents): AppStateSnapshot {
    const view = this.mirrors.has(page) ? BESIDE : (this.ofContents(page)?.key ?? this.current()?.key ?? BESIDE);
    const now = this.seenFrom(view);
    // One number stands for one state: the view's other pages hear first of what is new in this answer.
    this.tell(view, now);
    const told = this.told.get(view) ?? { rev: 1, state: copyData(now) };
    this.told.set(view, told);
    return { ...told.state, rev: told.rev };
  }

  private seenFrom(view: string): AppStateSnapshot {
    const key = view === BESIDE ? this.current()?.key : view;
    return key === undefined ? this.state.snapshot() : this.state.snapshotFor(key);
  }

  /** Tells a view's pages what differs from what they were last told. */
  private tell(view: string, now: AppStateSnapshot): void {
    const told = this.told.get(view);
    const differs = told ? stateChange(told.state, now) : null;
    if (!told || !differs) return;
    // A copy: main changes its state in place, and the next comparison is with what was told, not with what became of it.
    const change = copyData(differs);
    const rev = told.rev + 1;
    this.told.set(view, { rev, state: changedState(told.state, change) });
    const patch = { ...change, on: told.rev, rev };
    if (view === BESIDE) return this.toMirrors('state:update', patch);
    this.byKey.get(view)?.main.send('state:update', patch);
    this.conversations?.hearState(view, patch);
  }

  private toMirrors<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    for (const [contents, kind] of this.mirrors) if (MIRRORED[kind].has(channel) && !contents.isDestroyed()) contents.send(channel, payload);
  }
}
