// The conversations on the windows' stages: each a page of its own in a process of its own
// (renderer/conversation-view.ts), laid over its pane like a web page. What a conversation takes to draw is taken from no
// page of the browser. The window's page says where each stands and asks things of it (shared/conversation-pane.ts).
//
// A page stays while its conversation is on screen, while it holds something unsent, and for the few shown last. The
// others are let go with a note of what they left (the words in the field, the place, what was unfolded), from which
// they are drawn again. One empty page stands ready, so that the next conversation comes at once.

import type { BrowserWindow, Rectangle, WebContents } from 'electron';
import { OF_ONE_CONVERSATION, ownerOfPane, pagesToLetGo, type ConversationAct, type ConversationActs, type ConversationPane, type StillPane } from '../shared/conversation-pane.ts';
import type { EventChannel, EventPayloads, SchemeChoice } from '../shared/ipc.ts';
import type { StatePatch } from '../shared/state-patch.ts';
import type { HelperPage } from './helper-page.ts';

/** The next empty page is made once the one just taken has had its first moments to draw. */
const SPARE_AFTER_MS = 1_500;
/** How long an answer of a conversation's page is waited for, and at a quit. */
const ANSWER_MS = 8_000;
const QUIT_ANSWER_MS = 1_000;
/** How long a page that went out of sight is waited for to say what it holds, before it may be let go of. */
const NOTE_MS = 3_000;
/** How long the keyboard waits for a conversation that is on its way to the screen. */
const WISH_MS = 5_000;
/** How long after the home's press a conversation's field still comes from there. */
const BEGUN_MS = 6_000;
/** The size of a page that was never on a stage: it lays its conversation out all the same. */
const OUT_OF_SIGHT: Rectangle = { x: 0, y: 0, width: 760, height: 800 };

/** What the conversations on screen hear beside their own events, as their window's page does. */
const HEARD: ReadonlySet<EventChannel> = new Set<EventChannel>(['tasks:update', 'agents:update', 'settings:changed', 'agent:kept-sign-ins', 'hosts:update', 'orca-bots:update']);

/** What of a window's stage is open to its conversations. */
export interface OpenStage {
  /** The tabs it shows. */
  items: ReadonlySet<string>;
  /** Its one tab, and where it stands, before the window's page has said so: a switch to it need not wait for that. */
  alone: { itemId: string; bounds: Rectangle } | null;
}

/** Where a page stands on a stage. */
export interface OnStage {
  key: string;
  /** Its tab, or the page or board it stands beside. */
  itemId: string;
  win: BrowserWindow;
  box: Rectangle;
}

/** A page a conversation is drawn on (main/helper-page.ts). */
export type ViewPage = Pick<HelperPage, 'view' | 'there' | 'owns' | 'markReady' | 'send' | 'rest' | 'destroy'>;

interface ConversationViewDeps {
  /** A new page, in no window yet. `lost`: its renderer died, and it is loaded again. */
  newPage: (lost: () => void) => ViewPage;
  scheme: (key: string) => SchemeChoice;
  /** The interface's scale: a page is drawn at it as the window's own is. */
  scale: () => number;
  windows: () => string[];
  window: (key: string) => BrowserWindow | null;
  /** The window whose space holds a conversation's tab, for one something is handed to while it is on no stage. */
  windowFor: (id: string) => string | null;
  /** Null while something covers it: a page of the chrome's own, a drag, a page in full screen. */
  stage: (key: string) => OpenStage | null;
  /** What a conversation's page draws; null for one that is no more. */
  describe: (id: string) => ConversationPane | null;
  /** Whether a thread still has a tab, a page or a board: what its page left is kept so long. */
  known: (threadId: string) => boolean;
  /** Its page's calls are this window's (its state, its menus). */
  claim: (key: string, contents: WebContents) => void;
  /** What stands above every page of a window (a question) is put on top again. */
  raise: (key: string) => void;
  /** Input reached a page: what follows the pointer and the keyboard hears of it. */
  wire: (contents: WebContents, where: () => OnStage | null) => void;
}

interface Stand {
  page: ViewPage;
  key: string;
  pane: ConversationPane;
  told: string;
  bounds: string;
  shown: boolean;
  hiddenAt: number;
  busy: boolean;
  /** It has said what it would leave since it went out of sight. */
  noted: boolean;
}

export class ConversationViews {
  private readonly deps: ConversationViewDeps;
  private readonly stands = new Map<string, Stand>();
  /** Where each window's page last said its conversations stand. */
  private readonly placed = new Map<string, Map<string, Rectangle>>();
  /** What a conversation left when its page was let go, by thread. Opaque: the page's own (components/conversation.ts). */
  private readonly left = new Map<string, unknown>();
  /** The windows that are not in use (their agents' marks hold still). */
  private readonly away = new Set<string>();
  /** The home's field, by window: a task was started from it by a press. */
  private readonly begun = new Map<string, { left: number; top: number; at: number }>();
  /** A conversation that is to have the keyboard once it is on screen. */
  private wish: { id: string; until: number } | null = null;
  private spare: ViewPage | null = null;
  private spareTimer: NodeJS.Timeout | null = null;
  private readonly asked = new Map<number, { of: ViewPage; done: (value: unknown) => void }>();
  private calls = 0;

  constructor(deps: ConversationViewDeps) {
    this.deps = deps;
  }

  // ----- the pages -------------------------------------------------------------------------------

  private newPage(): ViewPage {
    const { deps } = this;
    const page: ViewPage = deps.newPage(() => this.lost(page));
    const { view } = page;
    const contents = view.webContents;
    contents.on('did-finish-load', () => contents.setZoomFactor(deps.scale()));
    deps.wire(contents, () => {
      const found = [...this.stands].find(([, one]) => one.page === page && one.shown);
      const win = found ? deps.window(found[1].key) : null;
      return found && win ? { key: found[1].key, itemId: ownerOfPane(found[0]), win, box: view.getBounds() } : null;
    });
    return page;
  }

  /** A page's renderer died: the one that comes back is told what it stood for. */
  private lost(page: ViewPage): void {
    const stand = [...this.stands.values()].find((one) => one.page === page);
    if (!stand) return;
    stand.told = '';
    this.tell(stand, stand.pane);
    page.send('conversation:shown', { on: stand.shown, focused: !this.away.has(stand.key) });
  }

  private standOf(contents: { id: number }): Stand | undefined {
    return [...this.stands.values()].find((stand) => stand.page.there?.webContents.id === contents.id);
  }

  private spareSoon(): void {
    if (this.spare || this.spareTimer) return;
    this.spareTimer = setTimeout(() => {
      this.spareTimer = null;
      if (this.stands.size > 0) this.spare = this.newPage();
    }, SPARE_AFTER_MS);
    this.spareTimer.unref();
  }

  private make(key: string, pane: ConversationPane): Stand {
    const page = this.spare?.there ? this.spare : this.newPage();
    this.spare = null;
    this.spareSoon();
    const stand: Stand = { page, key: '', pane, told: '', bounds: '', shown: false, hiddenAt: Date.now(), busy: false, noted: true };
    this.stands.set(pane.id, stand);
    this.setBounds(stand, OUT_OF_SIGHT);
    this.enter(stand, key);
    return stand;
  }

  /** Into a window, out of the one it was in. */
  private enter(stand: Stand, key: string): void {
    if (stand.key === key) return;
    const { view } = stand.page;
    this.deps.window(stand.key)?.contentView.removeChildView(view);
    stand.key = key;
    this.deps.claim(key, view.webContents);
    stand.page.send('scheme:changed', this.deps.scheme(key));
    this.deps.window(key)?.contentView.addChildView(view);
    this.deps.raise(key);
  }

  private setBounds(stand: Stand, bounds: Rectangle): void {
    const said = JSON.stringify(bounds);
    if (said === stand.bounds) return;
    stand.bounds = said;
    stand.page.view.setBounds(bounds);
  }

  /** Which conversation its page draws, told when that changes, with what an earlier page of it left. */
  private tell(stand: Stand, pane: ConversationPane): void {
    const told = JSON.stringify(pane);
    if (told === stand.told) return;
    const fresh = stand.told === '' || stand.pane.threadId !== pane.threadId;
    stand.pane = pane;
    stand.told = told;
    const memo = fresh ? (this.left.get(pane.threadId) ?? null) : null;
    this.left.delete(pane.threadId);
    stand.page.send('conversation:pane', { pane, memo, from: fresh ? this.fromHome(stand) : null });
  }

  /** Where the home's field stood in the pane of a conversation that was just begun there. */
  private fromHome(stand: Stand): { left: number; top: number } | null {
    const home = this.begun.get(stand.key);
    this.begun.delete(stand.key);
    if (!home || Date.now() - home.at > BEGUN_MS) return null;
    const { x, y } = stand.page.view.getBounds();
    const scale = this.deps.scale();
    return { left: home.left - x / scale, top: home.top - y / scale };
  }

  private show(id: string, stand: Stand): void {
    if (stand.shown) return;
    stand.shown = true;
    stand.page.view.setVisible(true);
    stand.page.send('conversation:shown', { on: true, focused: !this.away.has(stand.key) });
    if (this.wish?.id === id && Date.now() < this.wish.until) this.focus(id, this.deps.window(stand.key)?.isFocused() === true);
  }

  private hide(stand: Stand): void {
    if (!stand.shown) return;
    stand.shown = false;
    stand.hiddenAt = Date.now();
    stand.noted = false;
    stand.page.view.setVisible(false);
    stand.page.send('conversation:shown', { on: false, focused: !this.away.has(stand.key) });
  }

  /** Pages past the few shown last go, each once it has said what it would leave (a few seconds without a word are enough). */
  private prune(): void {
    const waits = ({ noted, hiddenAt }: Stand): boolean => !noted && Date.now() - hiddenAt < NOTE_MS;
    for (const id of pagesToLetGo([...this.stands].map(([id, stand]) => ({ id, shown: stand.shown, busy: stand.busy || waits(stand), hiddenAt: stand.hiddenAt })))) this.close(id);
  }

  private close(id: string): void {
    const stand = this.stands.get(id);
    if (!stand) return;
    this.stands.delete(id);
    const view = stand.page.there;
    if (view) this.deps.window(stand.key)?.contentView.removeChildView(view);
    stand.page.destroy();
    if (this.stands.size === 0) this.spare?.rest();
  }

  // ----- where they stand ------------------------------------------------------------------------

  /** Where a window's page says its conversations stand. */
  place(key: string, panes: ReadonlyArray<{ id: string } & Rectangle>): void {
    this.placed.set(key, new Map(panes.map(({ id, x, y, width, height }) => [id, { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }])));
    this.sync(key);
  }

  /** The stages changed (another tab in front, a page over the stage, a drag): each shows its own conversations. */
  stagesChanged(): void {
    for (const key of this.deps.windows()) this.sync(key);
  }

  /** Shows the conversations a window's stage shows now, each where it stands, and no other of the window's. */
  private sync(key: string): void {
    if (!this.deps.window(key)) return;
    const stage = this.deps.stage(key);
    const now = new Map<string, Rectangle>();
    if (stage) {
      for (const [id, bounds] of this.placed.get(key) ?? []) if (stage.items.has(ownerOfPane(id))) now.set(id, bounds);
      if (stage.alone && !now.has(stage.alone.itemId)) now.set(stage.alone.itemId, stage.alone.bounds);
    }
    for (const [id, stand] of this.stands) if (stand.key === key && !now.has(id)) this.hide(stand);
    for (const [id, bounds] of now) {
      const pane = this.deps.describe(id);
      if (!pane) continue;
      const stand = this.stands.get(id) ?? this.make(key, pane);
      this.enter(stand, key);
      this.setBounds(stand, bounds);
      this.tell(stand, pane);
      this.show(id, stand);
    }
    this.prune();
  }

  /** While its pane glides a conversation is laid out once, and only moves with it. */
  still(key: string, panes: readonly StillPane[] | null): void {
    for (const [id, stand] of this.stands) {
      if (stand.key !== key || !stand.shown) continue;
      const still = panes?.find((one) => one.id === id);
      if (still || !panes) stand.page.send('conversation:still', { width: still?.width ?? null });
    }
  }

  /** A task was started from the home by a press: its conversation's field comes from where the home's stood. */
  begunAt(key: string, from: { left: number; top: number }): void {
    this.begun.set(key, { ...from, at: Date.now() });
  }

  /** Whether a conversation is on screen in a window. */
  shows(id: string): boolean {
    return this.stands.get(id)?.shown === true;
  }

  // ----- the keyboard ----------------------------------------------------------------------------

  /**
   * The keyboard goes to a conversation's field: now, or as it comes on screen in the next moments. `take`: false where
   * another window, the palette or a sheet has it; the field is ready for it then, and nothing is taken from there.
   */
  focus(id: string, take = true): void {
    const stand = this.stands.get(id);
    const contents = stand?.shown ? stand.page.there?.webContents : undefined;
    this.wish = contents ? null : { id, until: Date.now() + WISH_MS };
    if (!stand || !contents || contents.isDestroyed()) return;
    if (take && !contents.isFocused()) contents.focus();
    stand.page.send('conversation:keyboard', null);
  }

  // ----- what is asked of them -------------------------------------------------------------------

  /** Asks a conversation's page for something, made out of sight where it is on no stage. Undefined where it gave no answer. */
  async ask<K extends ConversationAct>(id: string, act: K, args: Parameters<ConversationActs[K]>, patience = ANSWER_MS): Promise<ReturnType<ConversationActs[K]> | undefined> {
    const stand = this.stands.get(id) ?? this.outOfSight(id);
    if (!stand) return undefined;
    const call = ++this.calls;
    return new Promise((resolve) => {
      const done = (value: unknown): void => {
        clearTimeout(timer);
        this.asked.delete(call);
        resolve(value as ReturnType<ConversationActs[K]> | undefined);
      };
      const timer = setTimeout(() => done(undefined), patience);
      this.asked.set(call, { of: stand.page, done });
      stand.page.send('conversation:act', { call, act, args });
    });
  }

  private outOfSight(id: string): Stand | null {
    const pane = this.deps.describe(id);
    const key = this.deps.windowFor(id) ?? this.deps.windows()[0];
    if (!pane || key === undefined) return null;
    const stand = this.make(key, pane);
    this.tell(stand, pane);
    return stand;
  }

  /** What stands in the fields and was not told to main yet is told, before a window closes or Mozel quits. */
  async keepDrafts(key?: string): Promise<void> {
    await Promise.all([...this.stands].flatMap(([id, stand]) => (key === undefined || stand.key === key ? [this.ask(id, 'keepDraft', [], QUIT_ANSWER_MS)] : [])));
  }

  // ----- what a conversation's page says ---------------------------------------------------------

  ready(contents: WebContents): void {
    if (this.spare?.owns(contents)) return this.spare.markReady();
    this.standOf(contents)?.page.markReady();
  }

  /** Only the page that was asked answers. */
  answered(contents: WebContents, call: number, value: unknown): void {
    const asked = this.asked.get(call);
    if (asked?.of.owns(contents)) asked.done(value);
  }

  /** What it would leave if it were let go now, and whether it holds something that would be lost. */
  keep(contents: WebContents, memo: unknown, busy: boolean): void {
    const stand = this.standOf(contents);
    if (!stand || stand.shown) return;
    stand.noted = true;
    stand.busy = busy;
    this.left.set(stand.pane.threadId, memo);
    this.prune();
  }

  /** Whether a page is a conversation's (the one that stands ready among them). */
  owns(contents: WebContents): boolean {
    return this.spare?.owns(contents) === true || this.standOf(contents) !== undefined;
  }

  /** The view a call came from: what it names a place by lies in that view, not in its window. */
  boundsOf(contents: { id: number }): Rectangle | null {
    return this.standOf(contents)?.page.there?.getBounds() ?? null;
  }

  // ----- what they are told ----------------------------------------------------------------------

  /** An event of main's: to the page of the conversation it is about, or to all on screen, where it concerns them. */
  hear<K extends EventChannel>(channel: K, payload: EventPayloads[K]): void {
    if (OF_ONE_CONVERSATION.has(channel)) {
      const { threadId } = payload as { threadId: string };
      for (const stand of this.stands.values()) if (stand.pane.threadId === threadId) stand.page.send(channel, payload);
    } else if (HEARD.has(channel)) for (const stand of this.stands.values()) if (stand.shown) stand.page.send(channel, payload);
  }

  /** What changed in the state as this window sees it. (A page asks for the whole as it comes on screen.) */
  hearState(key: string, patch: StatePatch): void {
    for (const stand of this.stands.values()) if (stand.shown && stand.key === key) stand.page.send('state:update', patch);
  }

  /** The state changed: a tab's conversation may be another one now, or no more. */
  follow(): void {
    for (const [id, stand] of [...this.stands]) {
      const pane = this.deps.describe(id);
      if (!pane) this.close(id);
      else this.tell(stand, pane);
    }
    for (const threadId of [...this.left.keys()]) if (!this.deps.known(threadId)) this.left.delete(threadId);
  }

  /** A window came to be the one in use, or is not any more. */
  windowFocus(key: string, focused: boolean): void {
    if (focused) this.away.delete(key);
    else this.away.add(key);
    for (const stand of this.stands.values()) if (stand.shown && stand.key === key) stand.page.send('window:focus', { focused });
  }

  colours(key: string): void {
    for (const stand of this.stands.values()) if (stand.key === key) stand.page.send('scheme:changed', this.deps.scheme(key));
  }

  rescale(): void {
    for (const stand of this.stands.values()) stand.page.there?.webContents.setZoomFactor(this.deps.scale());
  }

  /** A window closes: its conversations' pages go with it. */
  leave(key: string): void {
    for (const [id, stand] of [...this.stands]) if (stand.key === key) this.close(id);
    for (const map of [this.placed, this.begun]) map.delete(key);
    this.away.delete(key);
  }

  destroy(): void {
    if (this.spareTimer) clearTimeout(this.spareTimer);
    for (const id of [...this.stands.keys()]) this.close(id);
    this.spare?.destroy();
    this.spare = null;
  }
}
