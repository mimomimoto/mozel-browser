// Stage: the content area. Lays out one to four panes from the space's layout, reports the pane rectangles of web items
// and of conversations to main (which positions their native views), hosts DOM items (terminal, board) through placements, draws the states
// the chrome owns (new tab, load error, crash), and accepts sidebar items dropped onto a pane. In development it can
// paint captured web views into the panes so one screenshot shows the whole window.
//
// The bar in the window's top row is for the pane with the keyboard: its back and forward, its address, its chips
// (zoom, sound, a saved login) and, for a terminal, what its session does. A page's bar ends in the same three
// buttons, in this order: Agent, Share (macOS), Copy link.

import { countWords } from '../lib/count.ts';
import type { AgentItem, Item, ReaderArticle, Space, WebItem } from '../../shared/ipc.ts';
import { MAX_PANES, layoutRects, leaf, type DividerPlacement, type Tree, type LayoutKind, type EdgeZone } from '../../shared/layout.ts';
import { itemTitle } from '../../shared/items.ts';
import { driveWords } from '../../shared/agent-cursor.ts';
import { focusedPane, terminalsOf } from '../../shared/term-panes.ts';
import { sessionStatus } from '../../shared/session-status.ts';
import { displayHost, hasSavedLogin } from '../../shared/url.ts';
import { CRASHED_TITLE, CRASHED_WORDS, pageFailed } from '../../shared/page-failed.ts';
import { canChatAbout, chatWidth, PAGE_CHAT_WIDTH } from '../../shared/page-chat.ts';
import { chatItemId, type PlacedConversation, type StillPane } from '../../shared/conversation-pane.ts';
import { clear, h, icon, shortenPath } from '../lib/dom.ts';
import { itemIcon, kindTile, tileKindOf } from '../lib/kind-icon.ts';
import { fitRun } from '../lib/dots.ts';
import { providerMark, providerMarkKey } from '../lib/provider-mark.ts';
import { storeChip, storeChipKey } from '../lib/store-chip.ts';
import { keyboardDriven, pointerDriven } from '../lib/input.ts';
import { EASE_OUT, enter, prefersReducedMotion } from '../lib/motion.ts';
import { IS_MAC } from '../lib/platform.ts';
import { api } from '../lib/api.ts';
import { covers, taskOfItem, taskStateIn, type Store, type ToastUndo, type UiState } from '../store.ts';
import { botNow, botOfChat, ORCA_BOT_ACCESS_WORDS } from '../../shared/orca-bots.ts';
import { botFace, facesOf } from '../lib/bot-face.ts';
import { botRunsOn, type BotTarget } from './orca-bots.ts';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface StageDeps {
  copyLink: (url: string) => Promise<void>;
  onBounds: (rect: Rect) => void;
  /** Where each page stands, and where a page alone on the stage would stand (main shows the next lone page there at once). */
  onPanes: (panes: Array<{ itemId: string } & Rect>, alone: Rect) => void;
  /** Where each conversation stands (a tab's in its pane, a page's or a board's in its panel): a page of its own there. */
  onConversations: (panes: PlacedConversation[]) => void;
  /** The conversations whose panes are about to change their width, laid out once until they stand still again (null). */
  onStill: (panes: StillPane[] | null) => void;
  onRatio: (splitId: string, ratio: number) => void;
  dividerMenu: (splitId: string, x: number, y: number) => void;
  activate: (itemId: string) => void;
  retry: (itemId: string) => void;
  openPalette: () => void;
  newTerminal: () => void;
  newBoard: () => void;
  removePane: (pane: number) => void;
  swapPanes: (pane: number, withPane: number) => void;
  movePane: (pane: number, toPane: number, zone: EdgeZone) => void;
  assignPane: (pane: number, itemId: string) => void;
  insertPane: (pane: number, itemId: string, zone: EdgeZone) => void;
  setLayout: (kind: LayoutKind, itemIds: string[]) => void;
  /** Any drag that targets panes (an item, a pane's grip): main hides web views meanwhile. */
  onDragMode: (active: boolean) => void;
  /** Called once when the panes have arrived after a glide, so what follows a pane's size can follow it now. */
  onSettled: () => void;
  /**
   * Pictures of the stage's pages for a glide (main captures them). The pages are hidden once their pictures are drawn
   * in their panes, and shown again at their last places when the glide ends.
   */
  pictures: (options: { itemIds?: string[] }) => Promise<StagePicture[]>;
  hidePictures: (itemIds: string[]) => Promise<void>;
  showPictures: () => Promise<void>;
  toggleFocus: () => void;
  /** Focus mode on or off (the bar's button). */
  toggleFocusMode: () => void;
  navigate: (itemId: string, direction: 'back' | 'forward' | 'reload' | 'stop') => void;
  /** The pages a tab can go back or forward to, as a menu under its button. */
  historyMenu: (itemId: string, direction: 'back' | 'forward', x: number, y: number) => void;
  /** The pane takes the keyboard and the palette opens on its page's address. */
  openAddress: (itemId: string) => void;
  /** The site button at the start of a page's address: what is known about the site, as a menu. */
  siteMenu: (itemId: string, x: number, y: number) => void;
  resetZoom: (itemId: string) => void;
  toggleMute: (itemId: string, muted: boolean) => void;
  /** Picture in picture for the page's video, or back. */
  togglePip: (itemId: string) => void;
  /**
   * The Agent button of a page's bar opens the send picker (main/send-picker.ts). `x`, `y`: the button's right edge and
   * bottom; `keys`: opened by a key.
   */
  agentMenu: (itemId: string, x: number, y: number, keys: boolean) => void;
  /** The system's share menu for this page's address (macOS). */
  share: (itemId: string, x: number, y: number) => void;
  /** The saved-login menu of this page's site: fill, save or generate one. */
  passwordMenu: (itemId: string, x: number, y: number) => void;
  /** Adds the Chrome Web Store extension whose page this is, after the user confirms. */
  addFromStore: (id: string, itemId: string) => Promise<void>;
  /** Opens the task's Git panel on one of its tabs (none: the last one); pressed again on the shown tab, it closes. */
  reviewTask: (itemId: string, tab?: 'changes' | 'history') => void;
  /** Opens a page of one of Orca's bots (its Needs you, its Memory, its page). */
  openBot: (target: BotTarget) => void;
  paneMenu: (itemId: string, pane: number, x: number, y: number) => void;
  openUrl: (url: string) => void;
  exitReader: () => void;
  popin: (itemId: string) => void;
  report: (err: unknown) => void;
  /** A page's conversation panel: closed by its ×; its width, once a drag or a key has set it. */
  closeChat: (itemId: string) => void;
  chatWidth: (width: number) => void;
  agentName: (presetId: string) => string;
  /** Opens (`open`, creating the conversation the first time) or closes a board's own conversation panel. */
  boardChat: (itemId: string, keys: boolean, open: boolean) => void;
  /** The ✦ of a board's bar: the send picker with the board (`x`, `y`: the button's right edge and bottom). */
  boardMenu: (itemId: string, x: number, y: number, keys: boolean) => void;
}


/** A page's picture for a glide: its size in chrome page points, how it sits in a pane of another width, its edge colours. */
interface StagePicture {
  itemId: string;
  image: string;
  width: number;
  height: number;
  anchor: 'left' | 'center';
  left: string;
  right: string;
}

/** The padding and borders an element's `width` leaves out, unless it is sized by its border box. */
function horizontalExtra(el: HTMLElement): number {
  const style = getComputedStyle(el);
  if (style.boxSizing === 'border-box') return 0;
  return ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, prop) => sum + (parseFloat(style[prop as 'paddingLeft']) || 0), 0);
}

interface ChatPanel {
  el: HTMLElement;
  who: HTMLElement;
  grip: HTMLElement;
}

/** The least room kept between the bar's middle and a button beside it when it is moved to the middle (`balanceBar`). */
const BAR_ROOM = 4;

/** The one bar in the window's top row, for the pane with the keyboard. `key`: what it was last drawn from. */
interface Bar {
  el: HTMLElement;
  nav: HTMLElement;
  back: HTMLButtonElement;
  forward: HTMLButtonElement;
  reload: HTMLButtonElement;
  site: HTMLButtonElement;
  address: HTMLElement;
  lead: HTMLElement;
  host: HTMLElement;
  title: HTMLElement;
  note: HTMLElement;
  says: HTMLElement;
  loading: HTMLElement;
  chips: HTMLElement;
  tools: HTMLElement;
  find: HTMLElement;
  focusBtn: HTMLButtonElement;
  modeBtn: HTMLButtonElement;
  key: string;
  itemId: string | null;
}

interface Pane {
  el: HTMLElement;
  body: HTMLElement;
  /** In a split, the strip at the pane's top: its grip moves the pane, its × removes it from the layout. */
  lip: HTMLElement;
  grip: HTMLButtonElement;
  close: HTMLButtonElement;
  snap: HTMLImageElement;
  dropHint: HTMLElement;
  itemId: string | null;
  kind: string;
  rect: Rect;
  /** The page's conversation panel, made the first time it opens in this pane; whether it is open, and its width. */
  chat: ChatPanel | null;
  chatOpen: boolean;
  chatW: number;
  /** While a glide changes the pane's width: the width its content is laid out at (the arrival width), else null. */
  freezeW: number | null;
}

type DropZone = 'center' | EdgeZone;

const GAP = 6;
/** Pane glide duration unless a glide brings its own timing. The stylesheet uses the same figure. */
const GLIDE_MS = 240;
const INSET = 1; // keeps the pane ring visible around native views
/** How long a page may take before the stage shows where it is going: a page that draws sooner shows no placeholder. */
const PAGE_WAIT_MS = 250;
/** In a split, the page begins this far under the pane's top (the stylesheet's `.pane.gripped`). */
const LIP = 18;
/** A page's conversation panel: its head, and the grip at its left edge, beside and under which the conversation begins (page-chat.css). */
const CHAT_HEAD = 32;
const CHAT_GRIP = 6;
/** The drag type of a pane (its grip, its map cell): a terminal under it offers no drop of its own. */
const PANE_DRAG = 'application/x-mozel-pane';

export class Stage {
  readonly el: HTMLElement;
  private readonly topEl: HTMLElement;
  private readonly mapEl: HTMLElement;
  private readonly bar: Bar;
  private barPane: Pane | null = null;
  private mapKey = '';
  /** The split the map draws, the width it was last placed at, and the stage's size as `layout` last measured it. */
  private mapRoot: Tree<string> | null = null;
  private mapWidth = 0;
  private stageSize = { w: 0, h: 0 };
  private readonly panesEl: HTMLElement;
  private readonly parking: HTMLElement;
  private readonly dividerLayer: HTMLElement;
  private readonly dividers = new Map<string, HTMLElement>();
  private readonly overlaySnap: HTMLImageElement;
  private readonly deps: StageDeps;
  private readonly store: Store;
  private panes: Pane[] = [];
  /** Each pane's wait for its page to draw (fillPlaceholder), and the cached title and icon of addresses asked about. */
  private readonly waits = new Map<Pane, { itemId: string; timer: number; keyed: boolean }>();
  private readonly known = new Map<string, { title: string; icon: string | null } | null>();
  private root: Tree<string> | null = null;
  private liveRoot: Tree<string> | null = null; // during a divider drag: the tree with the ratio being dragged
  /** The divider being dragged and where it is now: a state that arrives meanwhile does not move the panes back. */
  private dragged: { splitId: string; ratio: number } | null = null;
  private structureKey = '';
  private animateUntil = 0;
  private animating = 0;
  /** A panel beside the stage is being resized: pane content keeps its width until the drag ends. */
  private holding = false;
  private lastBounds = '';
  private lastPanes = '';
  /** The conversations laid out once while their panes change their width (`onStill`). */
  private stills: StillPane[] = [];
  private placements = new Map<string, HTMLElement>();
  private frame = 0;
  private focused = false;
  private draggingItem: string | null = null;
  private draggingPane: number | null = null;
  /** A pane being moved by the keys: which, onto which pane, and where on it ('center' swaps); null when none is. */
  private carry: { from: number; to: number; zone: DropZone } | null = null;
  /** Announces to a screen reader where a pane moved by the keys would go (the drop mark shows it on screen). */
  private readonly carrySays: HTMLElement = h('div', { class: 'sr-only pane-carry-says', attrs: { role: 'status', 'aria-live': 'polite' } });
  /** The requested width of a page's conversation panel (kept in `shell.pageChatWidth`). */
  private chatWant: number = PAGE_CHAT_WIDTH.default;
  /** While the sidebar travels, web view places are sent a frame ahead (`lead`), from the places of the frame before. */
  private leading = false;
  private readonly lastLive = new Map<string, Rect & { step: number; stepRight: number }>();
  private readonly lastSent = new Map<string, number>();
  private readonly lastSentRight = new Map<string, number>();
  /** A panel the user just opened, until it is laid out; `keys`: a key opened it, so it does not animate. */
  private chatOpening: { itemId: string; keys: boolean } | null = null;
  /** Pages replaced by their pictures while the stage glides, by item. */
  private readonly pictured = new Map<string, HTMLImageElement>();
  private picturing: Promise<void> | null = null;
  /** Main has hidden pages for pictures and has not yet been asked to show them again. */
  private mainHolds = false;
  private showing: Promise<void> | null = null;
  /** A page that covers the stage (Settings, the Wall) gliding with it, and its children held at their width. */
  private layerHeld: { layer: HTMLElement; children: HTMLElement[] } | null = null;
  /**
   * Elements a glide holds at a fixed width (`freeze`), wherever they are now: a terminal taken out of its pane
   * mid-glide must not keep the frozen width when it comes back.
   */
  private readonly heldEls = new Set<HTMLElement>();

  constructor(store: Store, deps: StageDeps) {
    this.store = store;
    this.deps = deps;
    this.panesEl = h('div', { class: 'panes' });
    this.parking = h('div', { class: 'parking' });
    this.dividerLayer = h('div', { class: 'dividers' });
    this.overlaySnap = h('img', { class: 'snap-overlay', hidden: true, attrs: { alt: '' } });
    this.bar = this.createBar();
    // A name in the bar stays in its middle whatever changes size: the bar (a sidebar moving), the name itself (its
    // words), or what stands beside it.
    const balance = new ResizeObserver(() => this.balanceBar());
    for (const part of [this.bar.el, this.bar.address, this.bar.nav, this.bar.chips, this.bar.tools]) balance.observe(part);
    this.mapEl = h('div', { class: 'split-map', hidden: true, attrs: { role: 'toolbar', 'aria-label': 'Panes' } });
    this.mapEl.addEventListener('keydown', (event) => this.mapKeys(event));
    this.topEl = h('div', { class: 'stage-bar' }, this.mapEl, this.bar.el);
    this.el = h('div', { class: 'stage' }, this.topEl, this.panesEl, this.dividerLayer, this.overlaySnap, this.parking, this.carrySays);
    new ResizeObserver(() => this.scheduleLayout()).observe(this.el);
  }

  /**
   * Something transient is about to take or give back room under the stage (the reply strip): the panes glide to their
   * new size instead of snapping. A neighbour may pass its own timing so that the edges move together.
   */
  glide(timing?: { duration: number; easing: string }): void {
    this.setGlide(timing?.duration ?? GLIDE_MS, timing?.easing ?? null);
  }

  /** The panes animate from now on, for this long and on this curve (null: the stylesheet's own). */
  private setGlide(duration: number, easing: string | null): void {
    this.animateUntil = performance.now() + duration + 20;
    if (duration === GLIDE_MS) this.el.style.removeProperty('--glide-ms');
    else this.el.style.setProperty('--glide-ms', `${duration}ms`);
    if (easing === null) this.el.style.removeProperty('--glide-ease');
    else this.el.style.setProperty('--glide-ease', easing);
  }

  /**
   * The stage's box changes with the sidebar's shape: it moves from where it was drawn (`before`) to its new box in one
   * motion with the sidebar, while its panes resize on the way (the right and bottom edges stay). Web views follow
   * frame by frame; terminals keep their size and are fitted once the panes have arrived. Called mid-glide, it starts
   * from the current place.
   */
  glideFrom(before: DOMRect, timing: { duration: number; easing: string }): void {
    const el = this.el;
    // The new box, without any translation still in progress.
    const drawn = el.getBoundingClientRect();
    const [tx, ty] = translateOf(el);
    const dx = before.left - (drawn.left - tx);
    const dy = before.top - (drawn.top - ty);
    el.style.transition = 'none';
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    // Apply the start without a transition, then animate to no translation.
    void getComputedStyle(el).transform;
    el.style.transition = `transform ${timing.duration}ms ${timing.easing}`;
    el.style.transform = '';
    this.glideLayer(before.width, drawn.width, timing);
    this.leading = true;
    this.setGlide(timing.duration, timing.easing);
    this.layoutNow();
  }

  /**
   * A page that covers the stage (Settings, the Wall, the desk, a bot's page) gets the stage's new box at once while
   * the stage is still moving, so its far edge would fall short of or run past the stage's edge. Instead its far edge
   * moves on the stage's curve (`right`), and its content keeps the arrival width so nothing is laid out again on the way.
   */
  private glideLayer(fromWidth: number, toWidth: number, timing: { duration: number; easing: string }): void {
    const layer = this.el.querySelector<HTMLElement>(':scope > .panel-layer:not([hidden])');
    if (!layer) return;
    // Where its far edge is drawn now, including a glide reversed mid-way.
    const right = this.layerHeld?.layer === layer ? parseFloat(getComputedStyle(layer).right) || 0 : 0;
    const shift = toWidth - (fromWidth - right);
    if (Math.abs(shift) < 0.5) return;
    this.releaseLayer();
    layer.style.transition = 'none';
    layer.style.right = '0px';
    const children = [...layer.children].filter((child): child is HTMLElement => child instanceof HTMLElement && !child.hidden);
    for (const child of children) {
      child.style.width = `${child.offsetWidth - horizontalExtra(child)}px`;
      child.style.right = 'auto';
    }
    layer.style.right = `${shift}px`;
    void layer.offsetWidth;
    layer.style.transition = `right ${timing.duration}ms ${timing.easing}`;
    layer.style.right = '0px';
    this.layerHeld = { layer, children };
  }

  private releaseLayer(): void {
    const held = this.layerHeld;
    if (!held) return;
    this.layerHeld = null;
    for (const child of held.children) for (const prop of ['width', 'right']) child.style.removeProperty(prop);
    held.layer.style.removeProperty('transition');
    held.layer.style.removeProperty('right');
  }

  /** Whether a glide would replace pages by pictures: a page is on the stage, not yet a picture, and nothing covers it. */
  wantsPictures(): boolean {
    if (this.el.querySelector(':scope > .panel-layer:not([hidden])')) return false;
    return this.panes.some((pane) => pane.kind === 'web' && pane.itemId !== null && !this.pictured.has(pane.itemId));
  }

  /**
   * Replaces the stage's pages by pictures for a glide. A page resized at every frame lags the chrome page by a frame,
   * and a heavy one cannot keep up at all; a picture moves in the same frame as its pane. Main captures each page; the
   * picture goes into its pane, anchored as the page is laid out (left edge, or middle when its margins are even), on
   * the colour of the page's edge. Once drawn, the page is hidden. Resolves then, and the caller starts the glide a few
   * frames after the press so the first frame of the motion is already right.
   */
  picture(): Promise<void> {
    if (this.picturing) return this.picturing;
    const run = async (): Promise<void> => {
      if (this.showing) await this.showing;
      const pictures = await this.deps.pictures({});
      const placed: string[] = [];
      await Promise.all(
        pictures.map(async (picture) => {
          const pane = this.panes.find((one) => one.itemId === picture.itemId && one.kind === 'web');
          if (!pane || this.pictured.has(picture.itemId)) return;
          const img = h('img', { class: `glide-pic ${picture.anchor}`, attrs: { alt: '' } });
          img.style.width = `${picture.width}px`;
          img.style.height = `${picture.height}px`;
          img.src = picture.image;
          await img.decode().catch(() => undefined);
          if (pane.itemId !== picture.itemId) return;
          pane.body.appendChild(img);
          pane.body.style.background = picture.anchor === 'center' ? picture.left : picture.right;
          this.pictured.set(picture.itemId, img);
          placed.push(picture.itemId);
        }),
      );
      if (placed.length === 0) return;
      // Wait until the pictures are drawn before hiding the pages, so no frame shows neither.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      this.mainHolds = true;
      await this.deps.hidePictures(placed);
    };
    this.picturing = run()
      .catch((err: unknown) => this.deps.report(err))
      .finally(() => {
        this.picturing = null;
      });
    return this.picturing;
  }

  /** The glide is over (or never started): the pages are shown again, and their pictures go once the pages are drawn. */
  private thaw(): void {
    // Main may still hide pages whose pictures were dropped here (another item took their pane): ask for them anyway.
    if ((this.pictured.size === 0 && !this.mainHolds) || this.showing) return;
    this.mainHolds = false;
    const done = [...this.pictured];
    this.showing = this.deps
      .showPictures()
      .catch((err: unknown) => this.deps.report(err))
      .finally(() => {
        for (const [itemId, img] of done) {
          if (this.pictured.get(itemId) !== img) continue;
          this.pictured.delete(itemId);
          img.parentElement?.style.removeProperty('background');
          img.remove();
        }
        this.showing = null;
      });
  }

  /** Pictures were taken but no glide followed (the pointer came back first): show the pages again now. */
  settleIfStill(): void {
    if (!this.animating && performance.now() >= this.animateUntil) this.thaw();
  }

  /** The stage is moved as a whole for `ms` (a peek moves the content aside): nothing resizes, and web views follow its place frame by frame. */
  follow(ms: number): void {
    this.animateUntil = Math.max(this.animateUntil, performance.now() + ms + 20);
    this.leading = true;
    this.followAnimation();
  }

  /**
   * The stage's box was just resized by its neighbour (the reply strip): lay the panes out now, not a frame later, so
   * they start moving together with it.
   */
  layoutNow(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.layout();
  }

  /** The panel's width as saved in Settings, at start. */
  setChatWidth(width: number): void {
    if (!Number.isFinite(width) || width === this.chatWant) return;
    this.chatWant = width;
    this.scheduleLayout();
  }

  /** The user opened a page's panel: it animates in, or appears at once when a key opened it. */
  openingChat(itemId: string, keys: boolean): void {
    this.chatOpening = { itemId, keys };
  }

  /** Keeps DOM instances alive while their item is not shown. */
  get parkingEl(): HTMLElement {
    return this.parking;
  }

  /** The item being dragged from the sidebar, so panes can accept it. */
  setDraggingItem(itemId: string | null): void {
    this.draggingItem = itemId;
    this.syncDragMode();
  }

  /** Ends every kind of drag (called from the app on dragend, drop, blur and mouseup). */
  endDrag(): void {
    this.draggingItem = null;
    this.draggingPane = null;
    this.syncDragMode();
  }

  private syncDragMode(): void {
    const active = this.anyDrag;
    if (this.el.classList.contains('dragging') === active) return;
    this.el.classList.toggle('dragging', active);
    if (!active) for (const pane of this.panes) this.clearDrop(pane);
    this.deps.onDragMode(active);
  }

  private get anyDrag(): boolean {
    return this.draggingItem !== null || this.draggingPane !== null;
  }

  /** Development: paints captured web views and the overlay into the chrome page. */
  setSnapshots(panes: Array<{ itemId: string; image: string }>, overlay: string | null): void {
    for (const pane of this.panes) {
      const snap = panes.find((p) => p.itemId === pane.itemId);
      pane.snap.hidden = !snap;
      if (snap) pane.snap.src = snap.image;
    }
    this.overlaySnap.hidden = !overlay;
    if (overlay) this.overlaySnap.src = overlay;
  }

  /** Rebuilds panes from the state; returns where each shown DOM item should live. */
  render(state: UiState): Map<string, HTMLElement> {
    const space = this.store.activeSpace();
    const snap = state.snapshot;
    // Only a page that covers the stage empties it; beside a drawer the panes stay.
    const panelOpen = covers(state.panel);
    const shown = space && !panelOpen ? this.visibleIds(space) : [];
    this.focused = state.focus && shown.length > 1 && !!space?.activeItemId && shown.includes(space.activeItemId);
    const itemIds = this.focused && space?.activeItemId ? [space.activeItemId] : shown;
    const nextRoot: Tree<string> | null = panelOpen || !space ? null : this.focused && space.activeItemId ? leaf(space.activeItemId) : (space.layout?.root ?? (shown[0] ? leaf(shown[0]) : null));
    // A changed arrangement (not a dragged divider) animates panes to their new places. A lone pane is one arrangement
    // whatever it shows: another tab in it is a switch, not a move (it glided 240 ms and held the page's place).
    const structureKey = nextRoot ? (nextRoot.kind === 'leaf' ? 'leaf' : JSON.stringify(nextRoot, (key, value: unknown) => (key === 'ratio' ? undefined : value))) : '';
    if (this.structureKey && structureKey !== this.structureKey) this.setGlide(GLIDE_MS, null);
    this.structureKey = structureKey;
    this.root = nextRoot;
    this.liveRoot = this.dragged && nextRoot ? setRatioLocal(nextRoot, this.dragged.splitId, this.dragged.ratio) : null;

    this.matchPanes(itemIds);

    this.placements = new Map();
    itemIds.forEach((itemId, index) => {
      const pane = this.panes[index]!;
      const item = snap?.items[itemId] ?? null;
      const kind = item?.kind ?? 'empty';
      const changed = pane.itemId !== itemId || pane.kind !== kind;
      // A picture stands for the page that was here, not for what replaces it.
      if (changed) this.dropPicture(pane);
      pane.itemId = itemId;
      pane.kind = kind;
      pane.el.dataset['kind'] = kind;
      pane.el.dataset['pane'] = String(index);
      pane.el.dataset['item'] = itemId;
      pane.el.classList.toggle('active', space?.activeItemId === itemId);
      pane.el.classList.toggle('multi', itemIds.length > 1);
      pane.el.classList.toggle('focus', this.focused);
      // In a split each pane has its lip and the page begins under it; a pane alone, or the focused one, has none.
      const gripped = itemIds.length > 1 && !this.focused;
      pane.el.classList.toggle('gripped', gripped);
      pane.lip.hidden = !gripped;
      pane.grip.draggable = gripped;
      const named = item ? itemTitle(item) : 'Empty pane';
      if (pane.grip.getAttribute('aria-label') !== `Move ${named}`) {
        pane.grip.setAttribute('aria-label', `Move ${named}`);
        pane.close.setAttribute('aria-label', `Remove ${named} from the layout`);
      }
      // An agent drives the page (main/driving.ts): the pane gets a rim in the agent's team hue, and the bar names the
      // agent and offers Take Over and Stop. After the user takes over, the rim stays, quieter.
      const drivenHere = item?.kind === 'web' && item.agent?.lent === true ? state.driving.find((one) => one.itemId === item.id) : undefined;
      pane.el.classList.toggle('driven', drivenHere !== undefined);
      pane.el.classList.toggle('taken', drivenHere?.paused === true);
      if (drivenHere && typeof drivenHere.tone === 'number') pane.el.style.setProperty('--drive-hue', `var(--team-${drivenHere.tone})`);
      else pane.el.style.removeProperty('--drive-hue');
      if (changed || item?.kind === 'web' || item?.kind === 'agent') this.renderPaneState(pane, item);
      this.renderChat(pane, item, state);
      if (item && item.kind !== 'web') this.placements.set(itemId, pane.body);
    });
    this.renderTop(space, shown, itemIds, state);
    this.scheduleLayout();
    return this.placements;
  }

  /**
   * The window's top row: the bar of the pane with the keyboard, and in a split the map of the split at its head. A pane
   * with nothing in it has no bar. Another pane taking the keyboard changes what the bar says, never where it stands:
   * no motion when a key did it, a 140 ms opacity fade when a press did.
   */
  private renderTop(space: Space | null, shown: string[], itemIds: string[], state: UiState): void {
    const snap = state.snapshot;
    const split = itemIds.length > 1 || this.focused;
    const front = this.panes.find((pane) => pane.itemId !== null && pane.itemId === space?.activeItemId) ?? this.panes[0] ?? null;
    const item = front?.itemId ? (snap?.items[front.itemId] ?? null) : null;
    const out = front !== null && (split || item !== null);
    const bar = this.bar;
    const before = bar.itemId;
    this.barPane = out ? front : null;
    bar.itemId = out ? front.itemId : null;
    bar.el.hidden = !out;
    bar.el.dataset['kind'] = item?.kind ?? 'empty';
    if (out && front.itemId) bar.el.dataset['item'] = front.itemId;
    else delete bar.el.dataset['item'];
    bar.el.classList.toggle('multi', itemIds.length > 1);
    bar.el.classList.toggle('focus', this.focused);
    bar.focusBtn.title = this.focused ? 'Show all panes' : 'Focus on this pane';
    bar.focusBtn.setAttribute('aria-label', bar.focusBtn.title);
    bar.focusBtn.classList.toggle('on', this.focused);
    if (out) {
      // A chat of one of Orca's bots is titled by the chat alone: the bot's name precedes it in the bar.
      const ofBot = item?.kind === 'agent' ? botOfChat(state.orcaBots, item.threadId) : null;
      bar.title.textContent = ofBot ? ofBot.chat : item ? itemTitle(item) : '';
      this.renderBar(item, state);
      if (before !== null && before !== bar.itemId && pointerDriven()) bar.el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 140, easing: 'ease' });
    }
    this.renderMap(space, shown, state);
  }

  /**
   * The map of the split at the bar's head: one cell per pane in its place (`layoutRects`, like lib/layout-glyph.ts),
   * the one with the keyboard filled with the accent, with its page's icon or kind's sign when the cell is large enough.
   * While one pane is focused the map still shows the whole split, and a press on another cell brings that pane forward.
   * Cells are made here and placed by `placeMap` from the size `layout` measured: measuring here would force a layout of
   * the whole chrome at every state change.
   */
  private renderMap(space: Space | null, shown: string[], state: UiState): void {
    const root = space?.layout?.root ?? null;
    const many = root !== null && shown.length > 1;
    const active = space?.activeItemId ?? null;
    const items = state.snapshot?.items ?? {};
    const looks = shown.map((id) => {
      const item = items[id];
      return item ? [id, item.kind, itemTitle(item), item.kind === 'web' ? [item.url, item.favicon] : null] : [id];
    });
    const key = many ? JSON.stringify([root, active, looks, this.focused]) : '';
    if (key === this.mapKey) return;
    this.mapKey = key;
    this.mapEl.hidden = !many;
    clear(this.mapEl);
    this.mapRoot = many ? root : null;
    this.mapWidth = 0;
    if (!many) return;
    const home = state.info?.homeDir;
    shown.forEach((id, index) => {
      const item = items[id] ?? null;
      const on = id === active;
      const name = item ? (item.kind === 'web' && item.url ? `${itemTitle(item)} — ${displayHost(item.url)}` : item.kind === 'terminal' ? `${itemTitle(item)} — ${shortenPath(item.cwd, home)}` : itemTitle(item)) : 'Empty pane';
      const cell: HTMLButtonElement = h('button', {
        class: `map-cell${on ? ' on' : ''}`,
        type: 'button',
        title: name,
        attrs: { 'aria-label': name, 'aria-pressed': String(on), 'data-id': id, tabindex: on ? '0' : '-1', draggable: String(!this.focused) },
        on: {
          click: (event) => {
            event.stopPropagation();
            this.deps.activate(id);
          },
          contextmenu: (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.deps.paneMenu(id, index, event.clientX, event.clientY);
          },
        },
      });
      if (item) cell.appendChild(itemIcon(item, 11));
      // Dragged onto the stage, a cell moves its pane; onto another cell, the two swap.
      cell.addEventListener('dragstart', (event) => {
        if (this.focused) {
          event.preventDefault();
          return;
        }
        this.draggingPane = index;
        event.dataTransfer?.setData('text/plain', 'pane');
        event.dataTransfer?.setData(PANE_DRAG, 'pane');
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        this.panes[index]?.el.classList.add('drag-source');
        setTimeout(() => this.syncDragMode(), 0);
      });
      cell.addEventListener('dragend', () => {
        this.panes[index]?.el.classList.remove('drag-source');
        this.endDrag();
      });
      cell.addEventListener('dragover', (event) => {
        if (this.draggingPane === null || this.draggingPane === index) return;
        event.preventDefault();
        cell.classList.add('drop');
      });
      cell.addEventListener('dragleave', () => cell.classList.remove('drop'));
      cell.addEventListener('drop', (event) => {
        cell.classList.remove('drop');
        if (this.draggingPane === null || this.draggingPane === index) return;
        event.preventDefault();
        event.stopPropagation();
        this.deps.swapPanes(this.draggingPane, index);
        this.draggingPane = null;
      });
      this.mapEl.appendChild(cell);
    });
    this.placeMap();
  }

  /**
   * The map's size and cell places: 28 pt high and as wide as the stage's aspect ratio gives, within limits so a cell
   * stays pressable; a cell too small for its sign shows none. Uses the stage size `layout` last measured and runs again
   * only when that width changes.
   */
  private placeMap(): void {
    const root = this.mapRoot;
    if (!root || this.stageSize.h <= 0) return;
    const H = 28;
    const W = Math.round(Math.min(56, Math.max(36, (H * this.stageSize.w) / this.stageSize.h)));
    if (W === this.mapWidth) return;
    this.mapWidth = W;
    this.mapEl.style.width = `${W}px`;
    const cells = [...this.mapEl.querySelectorAll<HTMLElement>(':scope > .map-cell')];
    layoutRects(root, { x: 0, y: 0, width: W * 10, height: H * 10 }, 20).panes.forEach(({ rect }, index) => {
      const cell = cells[index];
      if (!cell) return;
      const w = rect.width / 10;
      const hh = rect.height / 10;
      Object.assign(cell.style, { left: `${rect.x / 10}px`, top: `${rect.y / 10}px`, width: `${w}px`, height: `${hh}px` });
      cell.classList.toggle('bare', w < 12 || hh < 11);
    });
  }

  /** The map's keys: arrows move between cells in the split's reading order, Home and End go to the first and last. */
  private mapKeys(event: KeyboardEvent): void {
    const cells = [...this.mapEl.querySelectorAll<HTMLButtonElement>('.map-cell')];
    const at = cells.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    const next = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: cells.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const to = cells[(next + cells.length) % cells.length]!;
    for (const cell of cells) cell.tabIndex = cell === to ? 0 : -1;
    to.focus();
  }

  // ----- internals --------------------------------------------------------------

  /**
   * Each item keeps the pane it stood in. Assigning panes by position would give the item after a newly inserted pane
   * (⌘D, a page opened from the palette into a new pane) a fresh pane that glides in from the stage's left edge, its page
   * over its neighbours for the whole glide. Instead a pane whose item is no longer shown takes the next new item where
   * it stands; only the rest are made new. Panes stay in document order as shown (the keyboard's order).
   */
  private matchPanes(itemIds: string[]): void {
    const kept = new Map<string, Pane>();
    for (const pane of this.panes) if (pane.itemId !== null && itemIds.includes(pane.itemId) && !kept.has(pane.itemId)) kept.set(pane.itemId, pane);
    const staying = new Set(kept.values());
    const free = this.panes.filter((pane) => !staying.has(pane));
    const next = itemIds.map((itemId) => kept.get(itemId) ?? free.shift() ?? this.createPane());
    for (const pane of free) pane.el.remove();
    let after: HTMLElement | null = null;
    for (const pane of next) {
      const shouldFollow: Element | null = after ? after.nextElementSibling : this.panesEl.querySelector(':scope > .pane');
      if (pane.el !== shouldFollow) {
        if (after) after.after(pane.el);
        else this.panesEl.prepend(pane.el);
      }
      after = pane.el;
    }
    this.panes = next;
  }

  /** The pane an item is shown in, and the bar's address while the bar belongs to that pane. */
  paneOf(itemId: string): { el: HTMLElement; address: HTMLElement | null } | null {
    const pane = this.panes.find((p) => p.itemId === itemId);
    // A page shown alone has its address in the bar too: the sidebar has none.
    return pane ? { el: pane.el, address: this.barPane === pane ? this.bar.address : null } : null;
  }

  /** There is one bar: the pane it belongs to, whichever item is asked about. */
  private paneFor(_itemId: string | null): Pane | null {
    return this.barPane;
  }

  /** The bar's focus mode button says whether focus mode is on. */
  setFocusMode(on: boolean): void {
    const button = this.bar.modeBtn;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    button.title = on ? 'Leave focus mode' : 'Focus mode';
  }

  /** The address in the bar (a question about the page is anchored to it while the sidebar is hidden). */
  barAddress(itemId: string | null): HTMLElement | null {
    return this.paneFor(itemId) ? this.bar.address : null;
  }

  /** Where the find bar goes: the end of the bar, while it is shown. */
  findSlot(itemId: string | null): HTMLElement | null {
    return this.paneFor(itemId) ? this.bar.find : null;
  }

  /**
   * With the sidebar hidden, the bar shows what the sidebar would: a toast in the toast's colours, or the address of the
   * link under the pointer, in place of the page's title (its icon and host stay). null: nothing to show. False: there is
   * something, and no bar to show it (a page covers the stage, an empty space).
   */
  speak(itemId: string | null, words: { toast: string | null; hoverUrl: string; undo: ToastUndo | null; offer: () => HTMLElement | null } | null): boolean {
    const message = words ? (words.toast ?? (words.hoverUrl || null)) : null;
    const said = JSON.stringify([message, words?.undo ?? null]);
    const on = message !== null && this.paneFor(itemId) !== null;
    const { address, says } = this.bar;
    address.classList.toggle('speaking', on);
    address.classList.toggle('link', on && words?.toast === null);
    if (!on) {
      says.hidden = true;
      says.replaceChildren();
      return message === null;
    }
    if (says.childElementCount === 0 || says.dataset['said'] !== said) {
      says.dataset['said'] = said;
      const offer = words?.toast === null ? null : words?.offer();
      says.replaceChildren(words?.toast === null ? icon('forward', 11) : '', h('span', { class: 'says-words', attrs: { 'aria-hidden': 'true' } }, message), offer ?? '');
      // A toast that answers a key press appears at once; one that arrives by itself rises a little.
      if (words?.toast !== null && !keyboardDriven()) enter(says, 0, 4);
    }
    says.hidden = false;
    return true;
  }

  private visibleIds(space: Space): string[] {
    if (space.layout) return [...space.layout.itemIds];
    return space.activeItemId ? [space.activeItemId] : [];
  }

  /**
   * Made once in the window's top row and drawn for the pane with the keyboard. The address is not a <button>: a press
   * opens the palette on the page (for a terminal or a board it focuses the pane). Actions apply to the bar's pane (`onBar`).
   */
  private createBar(): Bar {
    const title = h('span', { class: 'pane-title' });
    const focusBtn = h('button', { class: 'iconbtn sm', title: 'Focus on this pane', on: { click: (e) => this.onBar(e, (i) => { const id = this.panes[i]?.itemId; if (id && !this.focused) this.deps.activate(id); this.deps.toggleFocus(); }) } }, icon('expand', 14));
    const paneItem = (e: Event, fn: (itemId: string) => void): void => this.onBar(e, (i) => { const id = this.panes[i]?.itemId; if (id) fn(id); });
    const back = h('button', { class: 'iconbtn sm', title: 'Back', on: { click: (e) => paneItem(e, (id) => this.deps.navigate(id, 'back')) } }, icon('back', 14));
    const forward = h('button', { class: 'iconbtn sm nav-forward', title: 'Forward', on: { click: (e) => paneItem(e, (id) => this.deps.navigate(id, 'forward')) } }, icon('forward', 14));
    const reload = h('button', { class: 'iconbtn sm', title: 'Reload', on: { click: (e) => paneItem(e, (id) => this.deps.navigate(id, reload.dataset['does'] === 'stop' ? 'stop' : 'reload')) } }, icon('reload', 14));
    // A long press or a secondary click lists the pages this tab can go to.
    for (const [button, direction] of [[back, 'back'], [forward, 'forward']] as const) {
      let timer = 0;
      const show = (e: Event): void => paneItem(e, (id) => ((box) => this.deps.historyMenu(id, direction, box.left, box.bottom + 2))(button.getBoundingClientRect()));
      const cancel = (): void => window.clearTimeout(timer);
      button.addEventListener('mousedown', (event) => {
        if (event.button !== 0 || button.disabled) return;
        timer = window.setTimeout(() => show(event), 450);
      });
      button.addEventListener('mouseup', cancel);
      button.addEventListener('mouseleave', cancel);
      button.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        show(event);
      });
    }
    const nav = h('span', { class: 'pane-nav' }, back, forward, reload);
    const lead = h('span', { class: 'lead' });
    const host = h('b', { class: 'host' });
    const note = h('span', { class: 'note' });
    const openOrFocus = (e: Event): void => this.onBar(e, (i) => {
      const target = this.panes[i];
      if (!target?.itemId) return;
      if (target.kind === 'web') this.deps.openAddress(target.itemId);
      else this.deps.activate(target.itemId);
    });
    // What the chrome shows while the sidebar is hidden (`speak`) goes in the address.
    const says = h('span', { class: 'says', hidden: true });
    // While the page loads, a run of five lit cells steps along a row of cells under its address. The steps are fitted to
    // the bar's width when the run begins (once laid out: a new pane has no width yet when told to load) and at each pass.
    const run = h('i');
    const loading = h('div', { class: 'loading-bar', attrs: { 'aria-hidden': 'true' } }, run);
    run.addEventListener('animationstart', () => fitRun(loading));
    run.addEventListener('animationiteration', () => fitRun(loading));
    const address = h('div', { class: 'pane-address', on: { click: openOrFocus } }, lead, host, title, note, says, loading);
    // The site button lies over the start of the address, where the icon is. It is a sibling of the address, not inside
    // it, because the address is clickable too.
    const site: HTMLButtonElement = h('button', {
      class: 'pane-site',
      hidden: true,
      title: 'Site information',
      on: {
        click: (e) =>
          paneItem(e, (id) => {
            const box = site.getBoundingClientRect();
            this.deps.siteMenu(id, box.left, box.bottom + 4);
          }),
      },
    });
    address.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openOrFocus(event);
    });
    const chips = h('span', { class: 'pane-chips' });
    const tools = h('span', { class: 'pane-tools' });
    // Focus mode: the window's top row goes, the window's top edge brings it back (main/top-reveal.ts).
    const modeBtn: HTMLButtonElement = h('button', { class: 'iconbtn sm focus-mode-btn', title: 'Focus mode', attrs: { 'aria-pressed': 'false' }, on: { click: (e) => { e.stopPropagation(); this.deps.toggleFocusMode(); } } }, icon('topbar', 14));
    const find = h('div', { class: 'pane-find' });
    const el = h(
      'div',
      { class: 'pane-header', hidden: true },
      nav,
      site,
      address,
      chips,
      tools,
      // In a span of its own: the bar's own small buttons are for a split (hidden for a pane alone), this one is not.
      h('span', { class: 'pane-mode' }, modeBtn),
      find,
      focusBtn,
      h('button', { class: 'iconbtn sm not-focus', title: 'Remove pane from layout (right-click for more)', on: { click: (e) => this.onBar(e, (i) => this.deps.removePane(i)) } }, icon('x', 14)),
    );
    // The pane's context menu, on the bar's own parts (its empty parts move the window).
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const pane = this.barPane;
      const index = pane ? this.panes.indexOf(pane) : -1;
      if (pane?.itemId && index !== -1) this.deps.paneMenu(pane.itemId, index, event.clientX, event.clientY);
    });
    return { el, nav, back, forward, reload, site, address, lead, host, title, note, says, loading, chips, tools, find, focusBtn, modeBtn, key: '', itemId: null };
  }

  private createPane(): Pane {
    const body = h('div', { class: 'pane-body' });
    const snap = h('img', { class: 'snap', hidden: true, attrs: { alt: '' } });
    const dropHint = h('div', { class: 'drop-hint', hidden: true });
    // The lip: the grip, dragged like a map cell (onto a pane's middle the two swap, onto its edge it moves there) or
    // moved by the keys, and the pane's own ×.
    const grip: HTMLButtonElement = h('button', { class: 'pane-grip', type: 'button', title: 'Move this pane' }, icon('gripv', 14));
    const close: HTMLButtonElement = h('button', { class: 'pane-close', type: 'button', title: 'Remove pane from layout' }, icon('x', 11));
    const lip = h('div', { class: 'pane-lip', hidden: true }, grip, close);
    const el = h('div', { class: 'pane' }, body, snap, dropHint, lip);
    const pane: Pane = { el, body, lip, grip, close, snap, dropHint, itemId: null, kind: 'empty', rect: { x: 0, y: 0, width: 0, height: 0 }, chat: null, chatOpen: false, chatW: 0, freezeW: null };
    // The lip belongs to the chrome: a press on it does not focus the pane, since a drag begins there.
    lip.addEventListener('mousedown', (event) => event.stopPropagation());
    lip.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const index = this.panes.indexOf(pane);
      if (pane.itemId && index !== -1) this.deps.paneMenu(pane.itemId, index, event.clientX, event.clientY);
    });
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      const index = this.panes.indexOf(pane);
      if (index !== -1) this.deps.removePane(index);
    });
    grip.addEventListener('dragstart', (event) => {
      const index = this.panes.indexOf(pane);
      if (index === -1 || this.panes.length < 2 || this.carry) {
        event.preventDefault();
        return;
      }
      this.draggingPane = index;
      event.dataTransfer?.setData('text/plain', 'pane');
      event.dataTransfer?.setData(PANE_DRAG, 'pane');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setDragImage(grip, 12, 8);
      }
      pane.el.classList.add('drag-source');
      // Web views are hidden a frame later (pictures in their places), so that the panes under the pointer receive the drag.
      setTimeout(() => this.syncDragMode(), 0);
    });
    grip.addEventListener('dragend', () => {
      pane.el.classList.remove('drag-source');
      this.endDrag();
    });
    grip.addEventListener('keydown', (event) => this.carryKeys(pane, event));
    grip.addEventListener('blur', () => {
      if (this.carry) this.endCarry();
    });
    el.addEventListener('mousedown', () => {
      if (pane.itemId && this.store.activeSpace()?.activeItemId !== pane.itemId) this.deps.activate(pane.itemId);
    });
    el.addEventListener('dragover', (event) => {
      if (!this.anyDrag || this.draggingItem === pane.itemId) return;
      if (this.draggingPane !== null && this.draggingPane === this.panes.indexOf(pane)) return;
      event.preventDefault();
      this.showDrop(pane, this.zoneFor(pane, event));
    });
    el.addEventListener('dragleave', (event) => {
      if (!el.contains(event.relatedTarget as Node)) this.clearDrop(pane);
    });
    el.addEventListener('drop', (event) => {
      if (!this.anyDrag || this.draggingItem === pane.itemId) return;
      event.preventDefault();
      event.stopPropagation();
      this.drop(pane, this.zoneFor(pane, event));
      this.clearDrop(pane);
    });
    this.panesEl.appendChild(el);
    return pane;
  }

  /**
   * Draws the bar for the pane with the keyboard, only when what it shows changed. A page: back and forward, host and
   * title (a click opens the palette on its address), and its chips. A terminal: its title, its session's activity, its
   * folder. A board: its folder.
   */
  private renderBar(item: Item | null, state: UiState): void {
    const bar = this.bar;
    const title = bar.title;
    const web = item?.kind === 'web' ? item : null;
    // A terminal tab may hold several shells: the bar is for the one with the keyboard. The map is of the stage's panes;
    // a tab's shells are its own grid inside its pane.
    const shell = item?.kind === 'terminal' ? (terminalsOf(item).find((one) => one.id === focusedPane(item)) ?? null) : null;
    const session = shell ? (state.sessions.find((s) => s.id === shell.sessionId) ?? null) : null;
    const shellName = item?.kind === 'terminal' && item.panes && session?.title ? session.title : null;
    const waiting = session !== null && state.attention.includes(session.id);
    const status = session ? sessionStatus(session, waiting) : null;
    const home = state.info?.homeDir;
    const task = taskOfItem(state.tasks, item);
    // A conversation shows its task's status; the task's changes are counted on its chip.
    const standing = task && item?.kind === 'agent' ? taskStateIn(state, task) : null;
    const changes = task ? (state.taskChanges[task.id] ?? null) : null;
    const changed = changes?.files.length ?? 0;
    // A conversation's lead is the mark of the agent it runs (Claude, Codex), not a generic conversation tile.
    const summary = item?.kind === 'agent' ? (state.threads.find((thread) => thread.id === item.threadId) ?? null) : null;
    const runs = summary ? (summary.runsOn?.agent ?? summary.driver) : null;
    // While the pointer marks parts of this page for a conversation, the Agent button says so and counts the marks.
    const marks = web !== null && state.marks?.itemId === web.id ? state.marks : null;
    const picking = web !== null && state.pickerFor === web.id;
    const login = web !== null && web.url !== '' && hasSavedLogin(web.url, state.passwordHosts);
    const driven = web?.agent?.lent ? (state.driving.find((one) => one.itemId === web.id) ?? null) : null;
    // A chat of one of Orca's bots: the bar is the bot's head (face, its name and the chat's, what it runs on and may do),
    // with Needs you (while something waits), Memory and its page on the right.
    const ofBot = item?.kind === 'agent' ? botOfChat(state.orcaBots, item.threadId) : null;
    const botHead = ofBot
      ? (() => {
          const bot = ofBot.bot;
          const face = facesOf(state.orcaBots.bots).get(bot.id) ?? null;
          const runs = [botRunsOn(bot), bot.access ? ORCA_BOT_ACCESS_WORDS[bot.access] : null].filter(Boolean).join(' · ');
          return { bot, face, chat: ofBot.chat, runs, waits: botNow(bot, [...(state.orcaBots.lines ?? []), ...state.threads]).waits };
        })()
      : null;
    const key = JSON.stringify([botHead ? [botHead.bot.id, botHead.bot.name, botHead.face, botHead.chat, botHead.runs, botHead.waits, botHead.bot.avatar] : null, driven ? [driven.threadId, driven.title, driven.agent ?? '', driven.tone ?? null, driven.paused === true, state.keptSignIns.includes(driven.threadId)] : null, runs ? providerMarkKey(runs) : '', task?.branch ?? '', changes ? [changes.added, changes.removed, changes.ahead] : null, marks, picking, login, item?.id, item?.kind, item ? itemTitle(item) : '', web ? [web.url, web.file, web.favicon, web.canGoBack, web.canGoForward, web.loading, web.error !== null, web.zoom, web.audible, web.muted, web.video, web.pip, storeChipKey(web, state)] : null, status, shell ? [shell.id, shell.cwd, shellName] : item?.kind === 'agent' ? item.cwd : item?.kind === 'board' ? [item.path, item.boardChat?.open === true] : null, home, task?.id, task ? state.panel === 'review' : null, standing, changed]);
    // A shell's name replaces the tab's. `renderTop` writes the tab's title at every render, so it is set again here.
    if (shellName !== null && title.textContent !== shellName) title.textContent = shellName;
    if (key === bar.key) return;
    bar.key = key;

    bar.nav.hidden = web === null;
    bar.back.disabled = !web?.canGoBack;
    bar.forward.disabled = !web?.canGoForward;
    // While a page loads, the reload button stops it.
    bar.reload.disabled = !web || web.url === '';
    bar.reload.dataset['does'] = web?.loading ? 'stop' : 'reload';
    bar.reload.title = web?.loading ? 'Stop' : 'Reload';
    bar.reload.replaceChildren(icon(web?.loading ? 'x' : 'reload', 14));

    clear(bar.lead);
    bar.address.classList.toggle('bot-head', botHead !== null);
    if (botHead) bar.lead.appendChild(botFace(botHead.bot, facesOf(state.orcaBots.bots), 20));
    else if (web?.favicon) {
      const img = h('img', { attrs: { alt: '' } });
      img.src = web.favicon;
      bar.lead.appendChild(img);
    } else if (item?.kind === 'agent' && runs) bar.lead.appendChild(providerMark(runs, 14));
    else bar.lead.appendChild(!item ? icon('plus', 13) : item.kind === 'web' ? icon(item.file ? 'file' : 'globe', 13) : kindTile(task && item.kind === 'terminal' ? 'task' : tileKindOf(item), 14));
    bar.lead.classList.toggle('loading', web?.loading === true);
    bar.loading.classList.toggle('on', web?.loading === true);
    // A page with an address: its icon (or the lock, or the globe) is the site button, over the start of the address.
    const sited = web !== null && web.url !== '';
    bar.site.hidden = !sited;
    bar.address.classList.toggle('sited', sited);
    bar.site.classList.toggle('loading', web?.loading === true);
    if (sited) {
      if (web.favicon) {
        const img = h('img', { attrs: { alt: '' } });
        img.src = web.favicon;
        bar.site.replaceChildren(img);
      } else bar.site.replaceChildren(icon(web.url.startsWith('https://') ? 'lock' : web.file ? 'file' : 'globe', 13));
    }

    // The host as the address field shows it; the title follows in the second tier.
    const host = web?.url ? displayHost(web.url) : botHead ? botHead.bot.name : '';
    bar.host.textContent = host;
    bar.host.hidden = host === '';
    // A title that only repeats the host (an unreachable page is named by its address) is not shown twice.
    // A conversation on a branch shows only its branch: its name and agent mark are in the sidebar's row.
    const bare = item?.kind === 'agent' && task !== null && task !== undefined && botHead === null;
    if (shellName !== null) title.textContent = shellName;
    title.hidden = bare || (host !== '' && item !== null && itemTitle(item) === host);
    bar.lead.hidden = bare;
    // A terminal shows its session's activity and where it runs; a board, its file's folder; a file of this Mac, the
    // folder it is in. A task on its own branch shows the branch, since its folder is Mozel's and tells nothing.
    const where = item?.kind === 'agent' ? (task || item.quick === true ? '' : shortenPath(item.cwd, home)) : item?.kind === 'terminal' ? shortenPath(shell?.cwd ?? item.cwd, home) : web?.file ? shortenPath(web.file.slice(0, web.file.lastIndexOf('/')) || '/', home) : '';
    // At work, a conversation's note does not name the current tool call: its turn shows it.
    const says = standing && standing.status.kind !== 'idle' && standing.status.kind !== 'review' && standing.status.kind !== 'working' && standing.status.kind !== 'preparing' ? standing.status.text : '';
    bar.note.textContent = botHead ? botHead.runs : [status && status.tone !== 'idle' ? status.text : '', says, where].filter(Boolean).join(' · ');
    bar.note.hidden = bare || bar.note.textContent === '';
    bar.note.classList.toggle('attention', status?.tone === 'attention' || standing?.bead === 'waits');

    const address = bar.address;
    if (web) {
      address.setAttribute('role', 'button');
      address.tabIndex = 0;
      address.title = `${web.file ?? (web.url || 'New tab')}\nSearch or enter address · drag the bar to swap panes`;
      address.setAttribute('aria-label', `Address: ${host ? `${host}, ` : ''}${itemTitle(web)}. Search or enter address`);
    } else {
      address.removeAttribute('role');
      address.removeAttribute('tabindex');
      address.removeAttribute('aria-label');
      address.title = item ? `${itemTitle(item)}${item.kind === 'board' ? `\n${shortenPath(item.path, home)}` : where ? `\n${where}` : ''}\nDrag the bar to swap panes` : '';
    }

    clear(bar.chips);
    clear(bar.tools);
    if (botHead) {
      const id = botHead.bot.id;
      const pill = (cls: string, label: string, says: string, run: () => void, ...more: Array<Node | null>): HTMLButtonElement => h('button', { class: `chip obt-pill ${cls}`, type: 'button', title: says, on: { click: (e) => { e.stopPropagation(); run(); } } }, label, ...more);
      // Its page is its Settings, also reached from its row's ⚙.
      if (botHead.waits > 0) bar.chips.appendChild(pill('obt-pill-needs', 'Needs you', `${botHead.waits} ${botHead.waits === 1 ? 'thing waits' : 'things wait'} for you: on ${botHead.bot.name}’s Settings page`, () => this.deps.openBot({ kind: 'bot', id }), h('span', { class: 'obt-pill-n count-n', attrs: { 'aria-hidden': 'true' } }, countWords(botHead.waits))));
      bar.chips.appendChild(pill('obt-pill-memory', 'Memory', `What ${botHead.bot.name} remembers, on its Settings page`, () => this.deps.openBot({ kind: 'bot', id, at: 'memory' })));
      bar.chips.appendChild(pill('obt-pill-page', 'Settings', `Settings of ${botHead.bot.name}: its skills, tools, memory, items and schedules`, () => this.deps.openBot({ kind: 'bot', id }), icon('forward', 11)));
    }
    // A board: the brainstorm panel, and the ✦ that sends the board to a conversation of its space.
    if (item?.kind === 'board') {
      const id = item.id;
      const open = item.boardChat?.open === true && item.boardChat.path === item.path;
      const talk = h(
        'button',
        { class: `chip pane-tool board-talk-tool${open ? ' on' : ''}`, title: open ? 'Close the brainstorm panel' : 'Brainstorm with the AI about this board, in a panel beside it', attrs: { 'aria-pressed': String(open) }, on: { click: (e) => { e.stopPropagation(); this.deps.boardChat(id, keyboardDriven(), !open); } } },
        // The same icon as a page's Ask: a conversation beside what is shown.
        icon('bubble', 14),
      );
      bar.tools.appendChild(talk);
      const sendBoard: HTMLButtonElement = h(
        'button',
        { class: 'chip pane-tool agent-tool', title: 'Send this board to an agent: its outline, graph and JSON', attrs: { 'aria-haspopup': 'dialog', 'aria-expanded': String(picking) }, on: { click: (e) => { e.stopPropagation(); const box = sendBoard.getBoundingClientRect(); this.deps.boardMenu(id, box.right, box.bottom + 4, keyboardDriven()); } } },
        icon('spark', 14),
      );
      bar.tools.appendChild(sendBoard);
    }
    // The tab of a task's agent: a chip with the branch name and lines added and removed. A press opens the branch at the
    // right: each changed file with its diff, the commits, the pull request.
    if (task && item) {
      const itemId = item.id;
      const on = state.panel === 'review';
      const files = changed === 0 ? 'nothing changed yet' : `${changed} ${changed === 1 ? 'file' : 'files'} changed (+${changes?.added ?? 0} −${changes?.removed ?? 0})`;
      const ahead = changes && changes.ahead > 0 ? `, ${changes.ahead} ${changes.ahead === 1 ? 'commit' : 'commits'} ahead` : '';
      const says = on ? 'Close the branch' : `${task.branch ? `Branch ${task.branch}: ` : ''}${files}${ahead}. Show the branch: its changes with their diffs, commits and pull request`;
      // Two targets in one chip: the branch name opens History (the commits), the changed lines open Changes.
      const history = `History of ${task.branch ?? 'the branch'}: its commits`;
      const changesSays = `${files}${ahead}: the changes with their diffs`;
      bar.chips.appendChild(
        h(
          'span',
          { class: `chip task-chip${on ? ' on' : ''}`, title: says, attrs: { role: 'group', 'aria-label': says } },
          h('button', { class: 'task-chip-part task-chip-history', type: 'button', title: history, attrs: { 'aria-label': history }, on: { click: (e) => { e.stopPropagation(); this.deps.reviewTask(itemId, 'history'); } } }, icon('branch', 14), task.branch ? h('span', { class: 'task-chip-branch' }, task.branch) : null),
          changed > 0
            ? h('button', { class: 'task-chip-part task-chip-changes', type: 'button', title: changesSays, attrs: { 'aria-label': changesSays }, on: { click: (e) => { e.stopPropagation(); this.deps.reviewTask(itemId, 'changes'); } } }, h('span', { class: 'task-chip-delta' }, h('span', { class: 'add' }, `+${changes?.added ?? 0}`), h('span', { class: 'del' }, `−${changes?.removed ?? 0}`)))
            : null,
        ),
      );
    }
    // A conversation's bar has no button for a terminal, a dev server or a served page: an address a command printed
    // opens from the command's output.
    if (web) {
      const id = web.id;
      /** Where a button's menu opens: under it, in window points. */
      const under = (button: HTMLElement): [number, number] => {
        const box = button.getBoundingClientRect();
        return [box.left, box.bottom + 4];
      };
      const chip = (label: string, content: Node | string, onClick: (button: HTMLButtonElement) => void, on = false): HTMLButtonElement => {
        const button: HTMLButtonElement = h('button', { class: `chip${on ? ' on' : ''}`, title: label, on: { click: (e) => { e.stopPropagation(); onClick(button); } } }, content);
        return button;
      };
      // An agent at work in the page comes first: whose ("Claude is using this page", a press shows its conversation),
      // Take Over (the user has the page, the agent waits) or Hand Back, and Stop (the tab is the user's again).
      if (driven) {
        const threadId = driven.threadId;
        const paused = driven.paused === true;
        const conversation = Object.values(state.snapshot?.items ?? {}).find((one) => one.kind === 'agent' && one.threadId === threadId)?.id ?? null;
        const words = driveWords(driven.agent ?? '', paused);
        // A conversation that keeps its sign-ins on this Mac gets a mark beside the dot, also said in the button's label.
        const kept = state.keptSignIns.includes(threadId);
        const who = `${words}: “${driven.title}”.${kept ? ' It keeps its sign-ins on this Mac.' : ''}${conversation ? ' Show the conversation' : ''}`;
        const take = (on: boolean) => (e: Event): void => {
          e.stopPropagation();
          void api.invoke('agent:take-over', { itemId: id, on }).catch(() => undefined);
        };
        bar.chips.appendChild(
          h(
            'span',
            { class: `chip drive-chip${paused ? ' taken' : ''}`, attrs: { role: 'group', 'aria-label': `${words}: ${driven.title}` } },
            h(
              'button',
              { class: 'drive-chip-who', type: 'button', title: who, attrs: { 'aria-label': who }, disabled: conversation === null, on: { click: (e) => { e.stopPropagation(); if (conversation) this.deps.activate(conversation); } } },
              h('span', { class: 'drive-dot', attrs: { 'aria-hidden': 'true' } }),
              kept ? h('span', { class: 'drive-chip-kept', attrs: { 'aria-hidden': 'true' } }, icon('save', 12)) : null,
              // In a narrow bar only the agent's name stays (app.css, the pane-bar container query).
              h(
                'span',
                { class: 'drive-chip-words' },
                ...(paused ? [h('span', { class: 'drive-chip-tail' }, 'You took over from '), h('span', { class: 'drive-chip-agent' }, driven.agent || 'an agent')] : [h('span', { class: 'drive-chip-agent' }, driven.agent || 'An agent'), h('span', { class: 'drive-chip-tail' }, ' is using this page')]),
              ),
              h('span', { class: 'drive-chip-title' }, driven.title),
            ),
            paused
              ? h('button', { class: 'drive-chip-back drive-hand', type: 'button', title: 'Give the page back to the agent: it goes on, and your pointer and keyboard leave the page', on: { click: take(false) } }, 'Hand Back')
              : h('button', { class: 'drive-chip-back drive-take', type: 'button', title: 'Take over the page for a while: the agent waits, and the page takes your pointer and keyboard', on: { click: take(true) } }, 'Take Over'),
            h('button', { class: 'drive-chip-back drive-stop', type: 'button', title: 'Stop the agent here: it drives this tab no more, and the tab stays', on: { click: (e) => { e.stopPropagation(); void api.invoke('agent:take-back', { threadId, itemId: id }).catch(() => undefined); } } }, 'Stop'),
          ),
        );
      }
      // Chips that come and go, left of the three fixed buttons: the store's offer, a saved login, zoom when not 100 %,
      // sound, and picture in picture.
      const fromStore = storeChip(web, state, this.deps.addFromStore);
      if (fromStore) bar.chips.appendChild(fromStore);
      if (login) bar.chips.appendChild(chip('Saved password: click to fill', icon('key', 14), (button) => this.deps.passwordMenu(id, ...under(button))));
      if (web.zoom !== 100) bar.chips.appendChild(chip('Reset zoom', `${web.zoom}%`, () => this.deps.resetZoom(id)));
      // A page playing sound has no chip; a muted one keeps its icon, to unmute it.
      if (web.muted) bar.chips.appendChild(chip(web.muted ? 'Unmute' : 'Mute', icon(web.muted ? 'mute' : 'volume', 14), () => this.deps.toggleMute(id, !web.muted)));
      if (web.video || web.pip) bar.chips.appendChild(chip(web.pip ? 'Back into the page' : 'Picture in picture', icon('pip', 14), () => this.deps.togglePip(id), web.pip));
      // The three fixed buttons at the bar's end, always in this order, for a page with an address. Reader View is in the
      // View menu and the palette.
      if (web.url) {
        // Agent: opens the send picker (main/send-picker.ts). While the pointer marks parts of the page it shows the pointer
        // icon in its "on" style and counts the marks.
        const count = marks?.count ?? 0;
        const pointing = marks?.pointing === true;
        const says = pointing
          ? `Pointing at parts of this page for “${marks.title}”: each press on the page marks one${count > 0 ? ` · ${count} marked` : ''}. The menu here ends it`
          : marks
            ? `${count} marked for “${marks.title}”: they go with its next message. The menu here points at more`
            : 'Send this page to an agent: its address, a picture of it, parts of it or what is selected';
        // Ask about the page in a panel beside it (the picker under Agent does not offer this).
        const asking = web.pageChat?.open === true;
        const ask = chip(asking ? 'Close the questions about this page' : 'Ask about this page, in a panel beside it', icon('bubble', 14), () => {
          void (asking ? api.invoke('pagechat:close', { itemId: id }) : api.invoke('pagechat:open', { itemId: id, keys: keyboardDriven() })).catch(() => undefined);
        }, asking);
        ask.classList.add('pane-tool', 'ask-tool');
        ask.setAttribute('aria-label', asking ? 'Close the questions about this page' : 'Ask about this page');
        bar.tools.appendChild(ask);
        const agent = chip(says, icon(pointing ? 'inspect' : 'spark', 14), (button) => {
          const box = button.getBoundingClientRect();
          this.deps.agentMenu(id, box.right, box.bottom + 4, keyboardDriven());
        }, pointing);
        agent.classList.add('pane-tool', 'agent-tool');
        agent.setAttribute('aria-haspopup', 'dialog');
        agent.setAttribute('aria-expanded', String(picking));
        agent.setAttribute('aria-label', `Send this page to an agent${pointing ? ': pointing at parts' : ''}${count > 0 ? `${pointing ? ',' : ':'} ${count} marked` : ''}`);
        if (count > 0) agent.appendChild(h('span', { class: 'task-chip-count' }, String(count)));
        bar.tools.appendChild(agent);
        // Share: the system's menu for the page's address (macOS; main reads the address from the tab).
        if (IS_MAC && /^https?:\/\//i.test(web.url)) {
          const share = chip('Share', icon('share', 14), (button) => this.deps.share(id, ...under(button)));
          share.classList.add('pane-tool', 'share-tool');
          share.setAttribute('aria-haspopup', 'menu');
          bar.tools.appendChild(share);
        }
        // Copy link: shows a tick and "Copied" for a moment after the press (the toast says it too), without motion.
        const url = web.url;
        const copy = chip('Copy link', icon('link', 14), () => {
          void this.deps.copyLink(url).then(() => {
            copy.replaceChildren(icon('check', 14));
            copy.title = 'Copied';
            copy.setAttribute('aria-label', 'Link copied');
            window.setTimeout(() => {
              if (!copy.isConnected) return;
              copy.replaceChildren(icon('link', 14));
              copy.title = 'Copy link';
              copy.setAttribute('aria-label', 'Copy link');
            }, 1500);
          });
        });
        copy.classList.add('pane-tool', 'copy-link');
        copy.setAttribute('aria-label', 'Copy link');
        bar.tools.appendChild(copy);
      }
    }
    this.balanceBar();
  }

  /**
   * The name of a terminal, a board or a conversation stands in the middle of the bar, not of the room its buttons leave:
   * what stands on its two sides is not as wide, so it is moved by half the difference (`--bar-shift`, a translate), as
   * far as the room on that side allows: it never covers a button. The find bar, which stands over the bar's end while
   * it is open, counts as a button: the name keeps out from under it as far as it can. Read from the layout (offsets,
   * which the translate does not change), at every draw and whenever a part of the bar changes size. A page's address is
   * not moved: its place is the stylesheet's, and follows from the bar's width alone.
   */
  private balanceBar(): void {
    const { el, address, find } = this.bar;
    const width = el.clientWidth;
    if (el.hidden || width === 0 || el.dataset['kind'] === 'web') return;
    // A part beside the address: laid out (not hidden), and in the row or the open find bar over its end.
    const beside = (part: Element): part is HTMLElement => part instanceof HTMLElement && part.offsetParent !== null && (part === find || getComputedStyle(part).position !== 'absolute');
    const parts = [...el.children];
    const at = parts.indexOf(address);
    const start = parts.slice(0, at).filter(beside).reduce((edge, part) => Math.max(edge, part.offsetLeft + part.offsetWidth), 0);
    const end = parts.slice(at + 1).filter(beside).reduce((edge, part) => Math.min(edge, part.offsetLeft), width);
    const left = address.offsetLeft;
    const right = left + address.offsetWidth;
    const want = width / 2 - (left + address.offsetWidth / 2);
    // How far it may go each way; when the end is already over it (the find bar), it goes as far back as it can.
    const back = -Math.max(0, left - start - BAR_ROOM);
    const on = Math.max(back, end - right - BAR_ROOM);
    const shift = Math.round(Math.min(Math.max(want, back), on));
    const value = `${shift}px`;
    if (el.style.getPropertyValue('--bar-shift') !== value) el.style.setProperty('--bar-shift', value);
  }

  // ----- a page's own conversation ---------------------------------------

  /**
   * The panel of a page's conversation, at the right of its pane while its tab says it is open, on a page that can be
   * asked about (not a tab in a window of its own). The conversation's own page lies under its head, as a tab's in its pane.
   */
  private renderChat(pane: Pane, item: Item | null, state: UiState): void {
    const web = item?.kind === 'web' ? item : null;
    // A board's own conversation uses the same panel, beside the board.
    const board = item?.kind === 'board' && item.boardChat && item.path === item.boardChat.path ? item : null;
    const chat = web?.pageChat ?? board?.boardChat ?? null;
    const owner = web ?? board;
    const open = owner !== null && chat !== null && chat.open && (web === null || (canChatAbout(web.url) && !web.poppedOut));
    const was = pane.chatOpen;
    pane.chatOpen = open;
    pane.el.classList.toggle('chat-open', open);
    if (!open || !owner || !chat) {
      if (pane.chat) pane.chat.el.hidden = true;
      if (was) this.scheduleLayout();
      return;
    }
    pane.chat ??= this.createChat(pane);
    const panel = pane.chat;
    if (panel.el.parentElement !== pane.body) pane.body.appendChild(panel.el);
    panel.el.hidden = false;
    const presetId = state.threads.find((thread) => thread.id === chat.threadId)?.presetId ?? '';
    const who = this.deps.agentName(presetId) || 'Agent';
    if (panel.who.textContent !== who) panel.who.textContent = who;
    panel.el.setAttribute('aria-label', board ? 'Brainstorm on this board' : 'Questions about this page');
    panel.el.classList.toggle('pchat-board', board !== null);
    const opening = this.chatOpening?.itemId === owner.id ? this.chatOpening : null;
    if (opening) this.chatOpening = null;
    if (!was) {
      this.scheduleLayout();
      // Opened by the pointer, its content animates in (the page makes room at once). Opened by a key, or shown again with
      // its tab, it appears without motion.
      if (opening && !opening.keys) {
        if (prefersReducedMotion()) panel.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease' });
        else panel.el.animate([{ opacity: 0, transform: 'translateX(12px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: EASE_OUT });
      }
    }
  }

  private createChat(pane: Pane): ChatPanel {
    const close = h('button', { class: 'iconbtn sm pchat-close', type: 'button', title: 'Close the panel', on: { click: (event) => { event.stopPropagation(); if (pane.itemId) this.deps.closeChat(pane.itemId); } } }, icon('x', 14));
    const who = h('span', { class: 'pchat-who' });
    const head = h('div', { class: 'pchat-head' }, who, close);
    // The grip on its left edge resizes the panel by drag or arrow keys; the width is saved in Settings.
    const grip = h('div', { class: 'pchat-grip', tabIndex: 0, title: 'Drag to resize the panel', attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Width of the panel', 'aria-valuemin': String(PAGE_CHAT_WIDTH.min), 'aria-valuemax': String(PAGE_CHAT_WIDTH.max) } });
    const el = h('aside', { class: 'pchat', attrs: { 'aria-label': 'Questions about this page' } }, grip, head);
    grip.addEventListener('mousedown', (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      const startX = down.clientX;
      const startW = pane.chatW;
      grip.classList.add('active');
      this.panesEl.classList.add('resizing');
      const move = (event: MouseEvent): void => {
        this.chatWant = Math.min(PAGE_CHAT_WIDTH.max, Math.max(PAGE_CHAT_WIDTH.min, startW + (startX - event.clientX)));
        this.layout();
      };
      const up = (): void => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        grip.classList.remove('active');
        this.panesEl.classList.remove('resizing');
        this.deps.chatWidth(Math.round(this.chatWant));
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    grip.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const by = event.key === 'ArrowLeft' ? 16 : -16;
      this.chatWant = Math.min(PAGE_CHAT_WIDTH.max, Math.max(PAGE_CHAT_WIDTH.min, pane.chatW + by));
      this.layout();
      this.deps.chatWidth(Math.round(this.chatWant));
    });
    return { el, who, grip };
  }

  /** The send picker of a page's bar closed (something was sent, or Escape): focus its Agent button again. */
  focusAgentTool(itemId: string): void {
    if (this.bar.itemId === itemId) this.bar.tools.querySelector<HTMLButtonElement>('.agent-tool')?.focus({ preventScroll: true });
  }

  /** Runs a bar action on the pane the bar belongs to. */
  private onBar(event: Event, fn: (pane: number) => void): void {
    event.stopPropagation();
    const index = this.barPane ? this.panes.indexOf(this.barPane) : -1;
    if (index !== -1) fn(index);
  }

  // ----- reader view ------------------------------------------------------------------

  /** Renders article data from main into DOM by hand (never HTML from the page). */
  private readerView(article: ReaderArticle | null, key: string): HTMLElement {
    const root = h('div', { class: 'state reader', dataset: { key } });
    const bar = h(
      'div',
      { class: 'reader-bar' },
      icon('reader', 13),
      h('span', {}, 'Reader view'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn sm ghost', title: 'Back to the page', on: { click: () => this.deps.exitReader() } }, icon('x', 12), 'Close'),
    );
    root.appendChild(bar);
    if (!article) {
      root.appendChild(h('div', { class: 'reader-loading' }, 'Reading the page…'));
      return root;
    }
    const minutes = Math.max(1, Math.round(article.words / 220));
    const body = h('article', { class: 'reader-body' });
    body.appendChild(h('div', { class: 'meta' }, [article.site, article.byline, `${minutes} min read`].filter(Boolean).join(' · ')));
    if (article.title) body.appendChild(h('h1', {}, article.title));
    for (const block of article.blocks) {
      switch (block.t) {
        case 'h': {
          const tag = (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const)[Math.min(5, Math.max(1, block.level))] ?? 'h3';
          body.appendChild(h(tag, {}, block.text));
          break;
        }
        case 'p':
          body.appendChild(
            h(
              'p',
              {},
              ...block.runs.map((run) => {
                let node: Node = document.createTextNode(run.text);
                if (run.code) node = h('code', {}, node);
                if (run.b) node = h('strong', {}, node);
                if (run.i) node = h('em', {}, node);
                if (run.href) {
                  const href = run.href;
                  node = h('a', { attrs: { href: '#' }, title: href, on: { click: (e) => { e.preventDefault(); this.deps.openUrl(href); } } }, node);
                }
                return node;
              }),
            ),
          );
          break;
        case 'pre':
          body.appendChild(h('pre', {}, h('code', {}, block.text)));
          break;
        case 'quote':
          body.appendChild(h('blockquote', {}, block.text));
          break;
        case 'ul':
        case 'ol':
          body.appendChild(h(block.t, {}, ...block.items.map((text) => h('li', {}, text))));
          break;
        case 'img':
          body.appendChild(h('figure', {}, h('img', { attrs: { src: block.src, alt: block.alt, loading: 'lazy', referrerpolicy: 'no-referrer' } }), block.caption ? h('figcaption', {}, block.caption) : null));
          break;
        case 'hr':
          body.appendChild(h('hr'));
          break;
      }
    }
    root.appendChild(body);
    return root;
  }

  // ----- drop targets ---------------------------------------------------------------

  /** Edges add a pane beside this one (while there are fewer than four); the centre replaces or swaps. */
  private zoneFor(pane: Pane, event: DragEvent): DropZone {
    // A pane dropped on another: the middle swaps them, an edge moves it there. An item from the list adds a pane.
    if (this.draggingPane === null && this.panes.length >= MAX_PANES) return 'center';
    const rect = pane.el.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x < 0.25) return 'left';
    if (x > 0.75) return 'right';
    if (y < 0.25) return 'top';
    if (y > 0.75) return 'bottom';
    return 'center';
  }

  private showDrop(pane: Pane, zone: DropZone): void {
    pane.dropHint.hidden = false;
    pane.dropHint.dataset['zone'] = zone;
    let text: string;
    if (this.draggingPane !== null) text = zone === 'center' ? 'Swap panes' : 'Move here';
    else if (zone === 'center') text = this.panes.length > 1 ? 'Show here' : 'Replace';
    else text = this.panes.length === 1 ? (zone === 'left' || zone === 'right' ? 'Two columns' : 'Two rows') : 'Add a pane';
    pane.dropHint.textContent = text;
  }

  private clearDrop(pane: Pane): void {
    pane.dropHint.hidden = true;
    pane.dropHint.classList.remove('instant');
  }

  /**
   * Moving a pane by the keys, from its grip: Return or Space picks it up (the next pane's middle is the target), arrows
   * go to the nearest pane that way, Shift and an arrow to that edge of the target (again: its middle), Return or Space
   * drops it, Escape (or focus leaving the grip) cancels. The marks are the drag's, without motion; the pages are hidden
   * meanwhile, as in a drag.
   */
  private carryKeys(pane: Pane, event: KeyboardEvent): void {
    const from = this.panes.indexOf(pane);
    if (from === -1 || !pane.el.classList.contains('gripped')) return;
    if (!this.carry) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (this.panes.length < 2) return;
      this.carry = { from, to: (from + 1) % this.panes.length, zone: 'center' };
      this.draggingPane = from;
      pane.el.classList.add('drag-source');
      this.syncDragMode();
      this.showCarry();
      return;
    }
    const carry = this.carry;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.endCarry();
      this.carrySays.textContent = 'The pane stays where it was';
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.endCarry();
      if (carry.zone === 'center') this.deps.swapPanes(carry.from, carry.to);
      else this.deps.movePane(carry.from, carry.to, carry.zone);
      return;
    }
    const side = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' } as const)[event.key as 'ArrowLeft'];
    if (!side) return;
    event.preventDefault();
    if (event.shiftKey) carry.zone = carry.zone === side ? 'center' : side;
    else {
      const next = this.nearestPane(carry.to, side, carry.from);
      if (next !== null) {
        carry.to = next;
        carry.zone = 'center';
      }
    }
    this.showCarry();
  }

  /** The pane nearest to pane `at` on that side (by their centres), skipping `skip`; null when there is none. */
  private nearestPane(at: number, side: 'left' | 'right' | 'top' | 'bottom', skip: number): number | null {
    const mid = (p: Pane) => ({ x: p.rect.x + p.rect.width / 2, y: p.rect.y + p.rect.height / 2 });
    const here = this.panes[at];
    if (!here) return null;
    const c = mid(here);
    let best: number | null = null;
    let bestScore = Infinity;
    this.panes.forEach((p, index) => {
      if (index === at || index === skip) return;
      const m = mid(p);
      const dx = m.x - c.x;
      const dy = m.y - c.y;
      const ahead = side === 'left' ? -dx : side === 'right' ? dx : side === 'top' ? -dy : dy;
      if (ahead <= 1) return;
      const across = side === 'left' || side === 'right' ? Math.abs(dy) : Math.abs(dx);
      const score = ahead + across * 2;
      if (score < bestScore) {
        bestScore = score;
        best = index;
      }
    });
    return best;
  }

  private showCarry(): void {
    const carry = this.carry;
    if (!carry) return;
    for (const p of this.panes) this.clearDrop(p);
    const target = this.panes[carry.to];
    if (!target) return;
    this.showDrop(target, carry.zone);
    target.dropHint.classList.add('instant');
    const item = target.itemId ? this.store.state.snapshot?.items[target.itemId] : undefined;
    const name = item ? itemTitle(item) : 'the empty pane';
    this.carrySays.textContent = carry.zone === 'center' ? `Swap with ${name}` : `To the ${carry.zone} of ${name}`;
  }

  private endCarry(): void {
    const carry = this.carry;
    this.carry = null;
    if (carry) this.panes[carry.from]?.el.classList.remove('drag-source');
    for (const p of this.panes) this.clearDrop(p);
    this.draggingPane = null;
    this.syncDragMode();
  }

  private drop(pane: Pane, zone: DropZone): void {
    const index = this.panes.indexOf(pane);
    if (this.draggingPane !== null) {
      if (this.draggingPane !== index) {
        if (zone === 'center') this.deps.swapPanes(this.draggingPane, index);
        else this.deps.movePane(this.draggingPane, index, zone);
      }
      this.draggingPane = null;
      return;
    }
    const itemId = this.draggingItem;
    if (!itemId) return;
    const current = pane.itemId;
    if (zone === 'center') {
      if (this.panes.length > 1) this.deps.assignPane(index, itemId);
      else this.deps.activate(itemId);
      return;
    }
    if (!current) {
      this.deps.activate(itemId);
      return;
    }
    if (this.panes.length > 1) {
      this.deps.insertPane(index, itemId, zone);
      return;
    }
    switch (zone) {
      case 'left':
        this.deps.setLayout('columns', [itemId, current]);
        break;
      case 'right':
        this.deps.setLayout('columns', [current, itemId]);
        break;
      case 'top':
        this.deps.setLayout('rows', [itemId, current]);
        break;
      case 'bottom':
        this.deps.setLayout('rows', [current, itemId]);
        break;
    }
  }

  // ----- pane states --------------------------------------------------------------------

  /** Chrome-drawn content of a web pane: nothing when the page shows, otherwise a state. */
  private renderPaneState(pane: Pane, item: Item | null): void {
    if (item?.kind === 'agent') return this.renderConversationState(pane, item);
    if (!item || item.kind !== 'web') {
      for (const stale of pane.body.querySelectorAll(':scope > .state')) stale.remove();
      this.endWait(pane);
      return;
    }
    const existing = pane.body.querySelector<HTMLElement>(':scope > .state');
    const reader = this.store.state.reader;
    const readerOn = reader?.itemId === item.id;
    const key = item.crashed
      ? 'crashed'
      : item.error
        ? `error:${item.error.code}:${item.error.url}`
        : item.url === ''
          ? 'empty'
          : item.poppedOut
            ? 'popped'
            : readerOn
            ? `reader:${reader.article ? reader.article.url || 'article' : 'loading'}`
            : 'page';
    if (existing?.dataset['key'] === key) {
      if (key === 'page') this.fillPlaceholder(pane, existing, item);
      return;
    }
    existing?.remove();
    this.endWait(pane);
    if (readerOn && key.startsWith('reader:')) {
      const view = this.readerView(reader.article, key);
      pane.body.appendChild(view);
      // It stands for the page that had the keyboard: the arrows and Page Down scroll it.
      view.tabIndex = -1;
      if (document.activeElement === document.body && this.store.activeSpace()?.activeItemId === item.id) view.focus({ preventScroll: true });
      return;
    }
    if (key === 'popped') {
      pane.body.appendChild(
        h(
          'div',
          { class: 'state', dataset: { key } },
          h(
            'div',
            { class: 'card' },
            h('h3', {}, 'Shown in its own window'),
            h('p', {}, 'This tab is open in a separate window. Close that window or bring it back here.'),
            h('div', { class: 'actions' }, h('button', { class: 'btn primary', on: { click: () => this.deps.popin(item.id) } }, 'Bring back')),
          ),
        ),
      );
      return;
    }
    if (key === 'page') {
      // What lies under the page's native view: the glass and the page's name. Visible while the page has not drawn (after
      // PAGE_WAIT_MS) and while views are hidden. The address field says the same words, so it is aria-hidden.
      const placeholder = h(
        'div',
        { class: 'state placeholder', dataset: { key }, attrs: { 'aria-hidden': 'true' } },
        h('div', { class: 'ph-dest' }, h('div', { class: 'ph-line' }, h('img', { class: 'ph-icon', hidden: true, attrs: { alt: '', draggable: 'false' } }), h('span', { class: 'ph-title' })), h('span', { class: 'ph-host' })),
      );
      pane.body.appendChild(placeholder);
      this.fillPlaceholder(pane, placeholder, item);
      return;
    }
    const state = h('div', { class: 'state', dataset: { key } });
    if (key === 'empty') {
      state.append(
        // No wordmark (it would flash while panes change). Three quiet buttons: a page, a terminal, a board.
        h(
          'div',
          { class: 'starts' },
          h('button', { class: 'iconbtn', title: 'Search or enter address', on: { click: () => this.deps.openPalette() } }, icon('search', 16)),
          h('button', { class: 'iconbtn', title: 'New terminal', on: { click: () => this.deps.newTerminal() } }, icon('terminal', 16)),
          h('button', { class: 'iconbtn', title: 'New board', on: { click: () => this.deps.newBoard() } }, icon('board', 16)),
        ),
      );
      state.addEventListener('dblclick', () => this.deps.openPalette());
    } else if (item.crashed) {
      state.appendChild(
        h(
          'div',
          { class: 'card' },
          h('h3', {}, CRASHED_TITLE),
          h('p', {}, CRASHED_WORDS),
          h('div', { class: 'actions' }, h('button', { class: 'btn primary', on: { click: () => this.deps.retry(item.id) } }, 'Reload')),
        ),
      );
    } else if (item.error) {
      const failed = pageFailed(item, item.error);
      state.appendChild(
        h(
          'div',
          { class: 'card' },
          h('h3', {}, failed.title.join(displayHost(item.error.url))),
          h('p', {}, failed.words),
          failed.detail ? h('p', {}, h('code', {}, failed.detail)) : null,
          h(
            'div',
            { class: 'actions' },
            h('button', { class: 'btn primary', on: { click: () => this.deps.retry(item.id) } }, failed.again),
            h('button', { class: 'btn', on: { click: () => this.deps.openPalette() } }, 'Open something else'),
          ),
        ),
      );
    }
    pane.body.appendChild(state);
    enter(state, 0, 8);
  }

  /** What lies under a conversation's page: its name, seen while a drag has the pages step aside. */
  private renderConversationState(pane: Pane, item: AgentItem): void {
    const key = `agent:${item.threadId}:${itemTitle(item)}`;
    const had = pane.body.querySelectorAll<HTMLElement>(':scope > .state');
    if (had.length === 1 && had[0]!.dataset['key'] === key) return;
    for (const stale of had) stale.remove();
    this.endWait(pane);
    pane.body.appendChild(
      h('div', { class: 'state placeholder', dataset: { key }, attrs: { 'aria-hidden': 'true' } }, h('div', { class: 'ph-dest' }, h('div', { class: 'ph-line' }, itemIcon(item, 16), h('span', { class: 'ph-title' }, itemTitle(item))))),
    );
  }

  /**
   * The page's name under its view: its host, plus title and icon where Mozel knows them (the tab's own, a bookmark's,
   * history's). Redrawn whenever the tab changes, since a pane takes the next tab in place. While the page loads, the
   * name fades in after PAGE_WAIT_MS; a page that draws sooner never shows it, and one opened by a key shows it without a fade.
   */
  private fillPlaceholder(pane: Pane, placeholder: HTMLElement, item: WebItem): void {
    const host = displayHost(item.url);
    const waiting = item.loading && !item.asleep && !item.crashed && item.error === null;
    // A new wait asks again about an unknown address: it may have been visited since.
    const before = this.known.get(item.url);
    if (waiting && this.waits.get(pane)?.itemId !== item.id && before !== undefined && !before?.title && !before?.icon) this.known.delete(item.url);
    const known = this.knownOf(item.url);
    const own = item.customTitle || (item.title && item.title !== host && item.title !== item.url ? item.title : '');
    const title = own || known?.title || '';
    const iconUrl = item.favicon ?? known?.icon ?? null;
    placeholder.dataset['url'] = item.url;
    const titleEl = placeholder.querySelector<HTMLElement>('.ph-title')!;
    const hostEl = placeholder.querySelector<HTMLElement>('.ph-host')!;
    const img = placeholder.querySelector<HTMLImageElement>('.ph-icon')!;
    if (titleEl.textContent !== title) titleEl.textContent = title;
    titleEl.hidden = title === '';
    if (hostEl.textContent !== host) hostEl.textContent = host;
    if (iconUrl) {
      if (img.getAttribute('src') !== iconUrl) img.src = iconUrl;
      img.hidden = false;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
    }
    // The icon goes beside the title, or beside the host when no title is known.
    const line = placeholder.querySelector<HTMLElement>('.ph-line')!;
    if (title === '' && hostEl.parentElement !== line) line.append(hostEl);
    else if (title !== '' && hostEl.parentElement === line) line.after(hostEl);

    // While the page loads, the pane's body lets the glass through (app.css, `.waiting`); once it is there, it is solid.
    placeholder.classList.toggle('waiting', waiting);
    const wait = this.waits.get(pane);
    if (!waiting) {
      this.endWait(pane);
      placeholder.classList.remove('shown');
      return;
    }
    if (wait?.itemId === item.id) return;
    this.endWait(pane);
    placeholder.classList.remove('shown');
    const entry = { itemId: item.id, timer: 0, keyed: keyboardDriven() };
    // A key pressed in a page or in the palette is not seen here: main knows the window's last input.
    void api
      .invoke('input:keyed')
      .then((keyed) => {
        if (keyed) entry.keyed = true;
      })
      .catch(() => undefined);
    entry.timer = window.setTimeout(() => {
      if (this.waits.get(pane) !== entry || !placeholder.isConnected) return;
      placeholder.classList.toggle('instant', entry.keyed);
      placeholder.classList.add('shown');
    }, PAGE_WAIT_MS);
    this.waits.set(pane, entry);
  }

  private endWait(pane: Pane): void {
    const wait = this.waits.get(pane);
    if (!wait) return;
    clearTimeout(wait.timer);
    this.waits.delete(pane);
  }

  /** What Mozel knows of an address (main/history.ts, a bookmark, the site's icon); asked once, then cached. */
  private knownOf(url: string): { title: string; icon: string | null } | null {
    const known = this.known.get(url);
    if (known !== undefined) return known;
    if (this.known.size > 200) this.known.clear();
    this.known.set(url, null);
    void api
      .invoke('history:known', { url })
      .then((answer) => {
        this.known.set(url, answer);
        if (!answer.title && !answer.icon) return;
        for (const pane of this.panes) {
          const placeholder = pane.body.querySelector<HTMLElement>(':scope > .state.placeholder');
          const item = pane.itemId ? this.store.state.snapshot?.items[pane.itemId] : undefined;
          if (placeholder && item?.kind === 'web' && item.url === url) this.fillPlaceholder(pane, placeholder, item);
        }
      })
      .catch(() => undefined);
    return null;
  }

  // ----- geometry -----------------------------------------------------------------------

  private scheduleLayout(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.layout();
    });
  }

  /** Drops a pane's picture (another item came into the pane); its page is shown again when the glide ends. */
  private dropPicture(pane: Pane): void {
    for (const img of pane.body.querySelectorAll<HTMLImageElement>(':scope > .glide-pic')) {
      for (const [itemId, one] of this.pictured) if (one === img) this.pictured.delete(itemId);
      img.remove();
    }
    pane.body.style.removeProperty('background');
  }

  /**
   * A glide changes the pane's width: its content is laid out once, at the arrival width, and the pane's edges move over
   * it. Laid out at every frame, a conversation's lines would rewrap and its last turn bob up and down, and a terminal
   * fitted only on arrival would rewrap every line in one frame. So the content gets the new width from the first frame,
   * anchored at the pane's left edge. A conversation's own page does the same itself (`onStill`). A page's conversation
   * panel keeps its own width.
   */
  private freeze(pane: Pane, rect: Rect): void {
    const to = Math.max(0, rect.width - INSET * 2);
    const from = pane.freezeW ?? pane.body.clientWidth;
    const grow = to - from;
    if (pane.kind === 'agent' && pane.itemId) this.stills = [...this.stills.filter((one) => one.id !== pane.itemId), { id: pane.itemId, width: to }];
    for (const child of pane.body.children) {
      if (!(child instanceof HTMLElement) || child.matches('.pchat, .glide-pic, .ended')) continue;
      if (pane.freezeW === null && child.style.width !== '') continue;
      // In the element's own box sizing: a terminal's fit reads its box's computed width.
      const width = pane.freezeW === null ? child.offsetWidth - horizontalExtra(child) : parseFloat(child.style.width);
      if (!Number.isFinite(width)) continue;
      child.style.width = `${Math.max(0, width + grow)}px`;
      child.style.right = 'auto';
      child.dataset['held'] = '';
      this.heldEls.add(child);
    }
    pane.freezeW = to;
    pane.el.classList.add('frozen');
  }

  /** The glide ended: content follows its pane again (it already has its width, so nothing is laid out again). */
  private unfreeze(): void {
    for (const pane of this.panes) {
      if (pane.freezeW === null) continue;
      pane.freezeW = null;
      pane.el.classList.remove('frozen');
      for (const child of pane.body.querySelectorAll<HTMLElement>(':scope > [data-held]')) {
        delete child.dataset['held'];
        for (const prop of ['width', 'right']) child.style.removeProperty(prop);
      }
    }
    if (this.stills.length > 0) {
      this.stills = [];
      this.deps.onStill(null);
    }
    for (const child of this.heldEls) {
      if (child.dataset['held'] === undefined) continue;
      delete child.dataset['held'];
      for (const prop of ['width', 'right']) child.style.removeProperty(prop);
    }
    this.heldEls.clear();
    this.releaseLayer();
  }

  /** Positions panes and dividers from the tree, then reports rectangles to main. */
  private layout(): void {
    const stage = this.el.getBoundingClientRect();
    const w = stage.width;
    const hgt = stage.height;
    const root = this.liveRoot ?? this.root;
    const placed = root ? layoutRects(root, { x: 0, y: 0, width: w, height: hgt }, GAP) : { panes: [], dividers: [] as DividerPlacement[] };
    const animate = performance.now() < this.animateUntil;
    const { stills } = this;
    this.panesEl.classList.toggle('animate', animate);
    // The top row's bar is as wide as the stage and moves with the panes: when the stage glides with a sidebar, its right
    // end stays while its left end follows the sidebar's edge.
    this.topEl.classList.toggle('animate', animate);
    this.topEl.style.width = `${w}px`;
    this.stageSize = { w, h: hgt };
    this.placeMap();
    // It sits at the content's top (the window's top row), above anything between that and the stage (a project's score,
    // score.ts). Measured with offsets, which a glide's transform does not affect.
    if (this.el.offsetParent) this.topEl.style.top = `${-this.el.offsetTop}px`;
    placed.panes.forEach(({ rect }, index) => {
      const pane = this.panes[index];
      if (!pane) return;
      if (animate && pane.kind !== 'web' && pane.rect.width > 0 && Math.abs(rect.width - pane.rect.width) > 0.5) this.freeze(pane, rect);
      // A pane laid out for the first time appears in place at once: gliding, it would come from the stage's corner with
      // its page over its neighbours.
      const fresh = pane.rect.width === 0 && pane.rect.height === 0;
      if (fresh) pane.el.style.transition = 'none';
      pane.rect = rect;
      pane.el.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
      pane.el.style.width = `${rect.width}px`;
      pane.el.style.height = `${rect.height}px`;
      if (fresh) {
        void pane.el.offsetWidth;
        pane.el.style.removeProperty('transition');
      }
      // A page's conversation panel takes its width at the pane's right; the page gets the rest.
      pane.chatW = pane.chatOpen ? chatWidth(this.chatWant, rect.width - INSET * 2) : 0;
      pane.el.style.setProperty('--pchat-w', `${pane.chatW}px`);
      pane.chat?.grip.setAttribute('aria-valuenow', String(pane.chatW));
    });
    this.syncDividers(placed.dividers, animate);
    if (this.stills !== stills) this.deps.onStill(this.stills);

    this.reportBounds(stage);
    if (animate) this.followAnimation();
    else if (!this.animating) {
      this.reportPanes(stage, false);
      if (!this.holding) this.unfreeze();
    }
  }

  /**
   * While a panel's edge is dragged (the Git panel's), the non-page content of each pane keeps its width: the pane's edge
   * covers or uncovers it, and nothing is laid out again until the drag ends (a long conversation would rewrap every line
   * at every frame, a terminal would refit its rows). Pages are native views and follow the pane. At the end the content
   * takes the pane's width once.
   */
  hold(on: boolean): void {
    if (on === this.holding) return;
    this.holding = on;
    if (on) {
      for (const pane of this.panes) {
        if (pane.kind === 'web' || pane.freezeW !== null) continue;
        for (const child of pane.body.children) {
          if (!(child instanceof HTMLElement) || child.matches('.pchat, .glide-pic, .ended') || child.style.width !== '') continue;
          child.style.width = `${Math.max(0, child.offsetWidth - horizontalExtra(child))}px`;
          child.style.right = 'auto';
          child.dataset['held'] = '';
          this.heldEls.add(child);
        }
        pane.freezeW = Math.max(0, pane.body.clientWidth);
        pane.el.classList.add('frozen');
        if (pane.kind === 'agent' && pane.itemId) this.stills = [...this.stills, { id: pane.itemId, width: pane.freezeW }];
      }
      if (this.stills.length > 0) this.deps.onStill(this.stills);
      return;
    }
    this.unfreeze();
    this.scheduleLayout();
  }

  /** Reports the stage's box as drawn (including any translation of it or the content around it) when it changed. */
  private reportBounds(stage: DOMRect): void {
    const bounds = { x: stage.left, y: stage.top, width: stage.width, height: stage.height };
    const boundsKey = JSON.stringify(bounds);
    if (boundsKey === this.lastBounds) return;
    this.lastBounds = boundsKey;
    this.deps.onBounds(bounds);
  }

  /**
   * Web views are native: while the DOM panes animate, send their live rectangles every frame. `animateUntil` only says
   * when to start watching: a pane's own transition may begin later (a second resize arrives while the first one's clock
   * runs), so the panes are followed until every one has arrived, and the last message to main is always their final
   * place. Otherwise a view could be left at a size it only passed through.
   */
  private followAnimation(): void {
    if (this.animating) return;
    const step = () => {
      this.animating = 0;
      const stage = this.el.getBoundingClientRect();
      const now = performance.now();
      const moving = this.panes.some((pane) => {
        const live = this.liveRect(pane, stage);
        return Math.abs(live.x - pane.rect.x) > 0.5 || Math.abs(live.y - pane.rect.y) > 0.5 || Math.abs(live.width - pane.rect.width) > 0.5 || Math.abs(live.height - pane.rect.height) > 0.5;
      });
      if (now < this.animateUntil || (moving && now < this.animateUntil + 400)) {
        this.reportPanes(stage, true);
        this.animating = requestAnimationFrame(step);
      } else {
        this.panesEl.classList.remove('animate');
        // The top row's bar has arrived too and can move the window again (app.css, `.stage-bar.animate`).
        this.topEl.classList.remove('animate');
        // The stage's own translation has ended: clear the transition so it no longer forms a containing block for fixed parts.
        if (this.el.style.transform === '') this.el.style.removeProperty('transition');
        this.leading = false;
        this.reportPanes(stage, false);
        this.reportBounds(stage);
        this.unfreeze();
        this.thaw();
        this.deps.onSettled();
      }
    };
    this.animating = requestAnimationFrame(step);
  }

  private reportPanes(stage: DOMRect, live: boolean): void {
    this.deps.onConversations(this.conversationsNow(stage, live));
    const panes = this.panes
      .filter((p) => p.itemId && p.kind === 'web')
      .map((p) => {
        // A page replaced by a picture is hidden: it is sent its arrival place once.
        const still = live && this.pictured.has(p.itemId!);
        const rect = live && !still ? this.liveRect(p, stage) : p.rect;
        // Panes have no bar of their own: the page keeps clear of the pane's ring on every side, and in a split of its lip,
        // where the grip and the × are.
        const top = p.el.classList.contains('gripped') ? LIP : INSET;
        // Beside a page's conversation panel the page ends where the panel begins.
        const chat = p.chatOpen ? chatWidth(this.chatWant, rect.width - INSET * 2) : 0;
        const box = {
          itemId: p.itemId!,
          x: stage.left + rect.x + INSET,
          y: stage.top + rect.y + top,
          width: Math.max(0, rect.width - INSET * 2 - chat),
          height: Math.max(0, rect.height - INSET - top),
        };
        return live && this.leading && !still ? this.lead(box) : box;
      });
    if (!live) {
      this.lastLive.clear();
      this.lastSent.clear();
      this.lastSentRight.clear();
    }
    // A page alone on the stage: the whole stage, inside the pane's ring (no lip, no conversation panel).
    const alone = { x: stage.left + INSET, y: stage.top + INSET, width: Math.max(0, stage.width - INSET * 2), height: Math.max(0, stage.height - INSET * 2) };
    const panesKey = JSON.stringify([panes, alone]);
    if (panesKey !== this.lastPanes) {
      this.lastPanes = panesKey;
      this.deps.onPanes(panes, alone);
    }
  }

  /** Where the conversations stand: a tab's as a page alone in its pane would, a page's or a board's own in its panel. */
  private conversationsNow(stage: DOMRect, live: boolean): PlacedConversation[] {
    const out: PlacedConversation[] = [];
    for (const pane of this.panes) {
      if (!pane.itemId || (pane.kind !== 'agent' && !pane.chatOpen)) continue;
      const rect = live ? this.liveRect(pane, stage) : pane.rect;
      const top = pane.el.classList.contains('gripped') ? LIP : INSET;
      const box = { x: stage.left + rect.x + INSET, y: stage.top + rect.y + top, width: Math.max(0, rect.width - INSET * 2), height: Math.max(0, rect.height - INSET - top) };
      if (pane.kind === 'agent') {
        const placed = live && this.leading ? this.lead({ itemId: pane.itemId, ...box }) : { itemId: pane.itemId, ...box };
        out.push({ id: placed.itemId, x: placed.x, y: placed.y, width: placed.width, height: placed.height });
        continue;
      }
      const chat = chatWidth(this.chatWant, box.width) - CHAT_GRIP;
      out.push({ id: chatItemId(pane.itemId), x: box.x + box.width - chat, y: box.y + CHAT_HEAD, width: chat, height: Math.max(0, box.height - CHAT_HEAD) });
    }
    return out;
  }

  /**
   * Where a page's left edge is sent while the sidebar travels. A view placed by main shows up to a frame later than the
   * chrome page draws the same place: behind the sidebar's edge it would cover the sidebar, past it it leaves a strip of
   * the window's ground. So an edge moving right is sent a frame ahead (from the last two frames) and one moving left as
   * it is, so a late page never covers the sidebar. A pane whose right edge holds still keeps it. The final message is
   * always the exact place.
   */
  private lead(box: { itemId: string } & Rect): { itemId: string } & Rect {
    const before = this.lastLive.get(box.itemId);
    const sent = this.lastSent.get(box.itemId);
    const right = box.x + box.width;
    const dx = before ? box.x - before.x : 0;
    // The right edge, mirrored: the right sidebar comes in by the stage's right edge moving left.
    const dr = before ? right - (before.x + before.width) : 0;
    this.lastLive.set(box.itemId, { x: box.x, y: box.y, width: box.width, height: box.height, step: dx, stepRight: dr });
    let x = box.x;
    let toRight = right;
    if (before && dx >= 0.25) {
      // The next step is predicted from this one: the same while the motion speeds up, shorter in the same ratio while it
      // slows (an ease-out's tail), so the view never overshoots the chrome page. A sent place is never taken back.
      const slowing = before.step > 0 && dx < before.step ? dx / before.step : 1;
      x = Math.max(box.x + dx * slowing, sent ?? -Infinity);
      this.lastSent.set(box.itemId, x);
    } else this.lastSent.delete(box.itemId);
    const sentRight = this.lastSentRight.get(box.itemId);
    if (before && Math.abs(dr) >= 0.25 && Math.abs(dr - dx) >= 1.5) {
      // The right edge is sent a frame ahead both ways: moving left, a late page would cover the right sidebar; moving
      // right, it would leave a strip of the pane's white between page and sidebar. A page a frame early only covers the
      // edge of a sidebar on its way out.
      const slowing = Math.sign(before.stepRight) === Math.sign(dr) && Math.abs(dr) < Math.abs(before.stepRight) ? dr / before.stepRight : 1;
      const ahead = right + dr * slowing;
      toRight = dr < 0 ? Math.min(ahead, sentRight ?? Infinity) : Math.max(ahead, sentRight ?? -Infinity);
      this.lastSentRight.set(box.itemId, toRight);
    } else this.lastSentRight.delete(box.itemId);
    // A box that moves as a whole (both edges by one step) keeps its width ahead too.
    if (before && dx >= 0.25 && Math.abs(dr - dx) < 1.5) toRight = x + box.width;
    if (x === box.x && toRight === right) return box;
    return { ...box, x, width: Math.max(0, toRight - x) };
  }

  private liveRect(pane: Pane, stage: DOMRect): Rect {
    const r = pane.el.getBoundingClientRect();
    return { x: r.left - stage.left, y: r.top - stage.top, width: r.width, height: r.height };
  }

  /** One handle per split, keyed by split id so they survive re-layouts. */
  private syncDividers(placements: DividerPlacement[], animate: boolean): void {
    const seen = new Set<string>();
    for (const placement of placements) {
      seen.add(placement.splitId);
      let el = this.dividers.get(placement.splitId);
      if (!el) {
        el = h('div', { class: 'divider', title: 'Drag to resize · double-click to centre · right-click for options' });
        this.installDividerDrag(el, placement.splitId);
        this.dividers.set(placement.splitId, el);
        this.dividerLayer.appendChild(el);
      }
      const vertical = placement.direction === 'row';
      el.className = `divider ${vertical ? 'vertical' : 'horizontal'}${el.classList.contains('active') ? ' active' : ''}${animate ? ' animate' : ''}`;
      const r = placement.rect;
      // The handle is a little wider than the gap so it is easy to grab.
      if (vertical) {
        el.style.transform = `translate(${r.x - 2}px, ${r.y}px)`;
        el.style.width = `${r.width + 4}px`;
        el.style.height = `${r.height}px`;
      } else {
        el.style.transform = `translate(${r.x}px, ${r.y - 2}px)`;
        el.style.width = `${r.width}px`;
        el.style.height = `${r.height + 4}px`;
      }
      el.dataset['placement'] = JSON.stringify(placement);
    }
    for (const [id, el] of this.dividers) {
      if (!seen.has(id)) {
        el.remove();
        this.dividers.delete(id);
      }
    }
  }

  private installDividerDrag(el: HTMLElement, splitId: string): void {
    const placementOf = (): DividerPlacement | null => {
      try {
        return JSON.parse(el.dataset['placement'] ?? '') as DividerPlacement;
      } catch {
        return null;
      }
    };
    el.addEventListener('dblclick', () => this.deps.onRatio(splitId, 0.5));
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.deps.dividerMenu(splitId, event.clientX, event.clientY);
    });
    el.addEventListener('mousedown', (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      const placement = placementOf();
      if (!placement || !this.root) return;
      el.classList.add('active');
      this.panesEl.classList.add('resizing');
      const stage = this.el.getBoundingClientRect();
      const vertical = placement.direction === 'row';
      const box = placement.box;
      let closing: 'a' | 'b' | null = null;
      const leafIds = (side: 'a' | 'b'): string | null => {
        const node = this.root ? findNode(this.root, splitId) : null;
        if (!node || node.kind !== 'split') return null;
        const child = node[side];
        return child.kind === 'leaf' ? child.value : null;
      };
      const setClosing = (next: 'a' | 'b' | null) => {
        if (next === closing) return;
        for (const pane of this.panes) this.clearDrop(pane);
        closing = next;
        if (next) {
          const id = leafIds(next);
          const pane = this.panes.find((p) => p.itemId === id);
          if (pane) {
            pane.dropHint.hidden = false;
            pane.dropHint.dataset['zone'] = 'center';
            pane.dropHint.textContent = 'Release to close this pane';
          }
        }
      };
      const move = (event: MouseEvent) => {
        const raw = vertical ? (event.clientX - stage.left - box.x) / Math.max(1, box.width) : (event.clientY - stage.top - box.y) / Math.max(1, box.height);
        if (placement.aIsLeaf && raw < 0.06) setClosing('a');
        else if (placement.bIsLeaf && raw > 0.94) setClosing('b');
        else setClosing(null);
        this.dragged = { splitId, ratio: Math.min(0.88, Math.max(0.12, raw)) };
        this.liveRoot = this.root ? setRatioLocal(this.root, splitId, this.dragged.ratio) : null;
        this.layout();
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        el.classList.remove('active');
        this.panesEl.classList.remove('resizing');
        const toClose = closing;
        setClosing(null);
        const { dragged } = this;
        // The panes stand where they were let go until main's own state says so.
        if (this.liveRoot && !toClose) this.root = this.liveRoot;
        this.dragged = null;
        this.liveRoot = null;
        if (toClose) {
          const id = leafIds(toClose);
          const index = this.panes.findIndex((p) => p.itemId === id);
          if (index !== -1) {
            this.deps.removePane(index);
            return;
          }
        }
        // A press that never moved changes nothing (a double-click centres).
        if (dragged) this.deps.onRatio(splitId, dragged.ratio);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }
}

function findNode(node: Tree<string>, id: string): Tree<string> | null {
  if (node.kind === 'leaf') return null;
  if (node.id === id) return node;
  return findNode(node.a, id) ?? findNode(node.b, id);
}

function setRatioLocal(node: Tree<string>, id: string, ratio: number): Tree<string> {
  if (node.kind === 'leaf') return node;
  if (node.id === id) return { ...node, ratio };
  return { ...node, a: setRatioLocal(node.a, id, ratio), b: setRatioLocal(node.b, id, ratio) };
}

/** The translation a transform has now (mid-transition included), in px. */
function translateOf(el: HTMLElement): [number, number] {
  const value = getComputedStyle(el).transform;
  if (!value || value === 'none') return [0, 0];
  const matrix = new DOMMatrixReadOnly(value);
  return [matrix.m41, matrix.m42];
}
