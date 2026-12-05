// Stage: the content area. Lays out one to four panes from the space's layout, reports the
// pane rectangles for web items to main (which positions the native views), hosts DOM items
// (terminal, board) through placements, draws the per-item states that the chrome owns
// (new tab, load error, crash), offers pane actions on hover (swap, expand, close), and
// accepts sidebar items dropped onto a pane. In development it can paint captured web views
// into the panes so a single screenshot shows the whole window.
//
// The bar in the window's top row speaks for the pane with the keyboard: its own back and forward, its own
// address, the chips that describe it (zoom, sound, a saved login) and, for a terminal, what its session does.
// A page's bar ends in the same three buttons, in the same order: Agent, Share (macOS), Copy link.

import { countWords } from '../lib/count.ts';
import type { DropZone as EdgeZone, Item, LayoutKind, ReaderArticle, Space, WebItem } from '../../shared/ipc.ts';
import { MAX_PANES, layoutRects, leaf, type DividerPlacement, type Tree } from '../../shared/layout.ts';
import { itemTitle } from '../../shared/items.ts';
import { driveWords } from '../../shared/agent-cursor.ts';
import { focusedPane, terminalsOf } from '../../shared/term-panes.ts';
import { sessionStatus } from '../../shared/session-status.ts';
import { displayHost, hasSavedLogin } from '../../shared/url.ts';
import { canChatAbout, chatWidth, PAGE_CHAT_WIDTH } from '../../shared/page-chat.ts';
import { clear, h, icon, shortenPath } from '../lib/dom.ts';
import { itemIcon, kindTile, tileKindOf } from '../lib/kind-icon.ts';
import { fitRun, sessionDot } from '../lib/dots.ts';
import { providerMark, providerMarkKey } from '../lib/provider-mark.ts';
import { storeChip, storeChipKey } from '../lib/store-chip.ts';
import { keyboardDriven, pointerDriven } from '../lib/input.ts';
import { EASE_OUT, enter, prefersReducedMotion } from '../lib/motion.ts';
import { IS_MAC } from '../lib/platform.ts';
import { api } from '../lib/api.ts';
import { covers, taskOfItem, taskStateIn, type Store, type UiState } from '../store.ts';
import { botNow, botOfChat, ORCA_BOT_ACCESS_WORDS } from '../../shared/orca-bots.ts';
import { botFace, botRunsOn, facesOf, type BotTarget } from './orca-bots.ts';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StageDeps {
  /** Puts a page's address on the clipboard and says so (the bar's link chip). */
  copyLink: (url: string) => Promise<void>;
  onBounds: (rect: Rect) => void;
  onPanes: (panes: Array<{ itemId: string } & Rect>) => void;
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
  /** Any drag that targets panes (item, pane header): main hides web views meanwhile. */
  onDragMode: (active: boolean) => void;
  /** The panes have arrived after a glide (a new arrangement, a drawer, the reply strip): what follows a pane's size can follow it now, once. */
  onSettled: () => void;
  /**
   * A glide of the stage: pictures of its pages as they stand (main captures them), the pages hidden once their
   * pictures are drawn in their panes, and shown again at their last places when the glide has ended.
   */
  pictures: (options: { itemIds?: string[]; peek?: boolean }) => Promise<StagePicture[]>;
  /** `hold`: for a peek's sheet, which lasts until the page brings them back, not a glide's time. */
  hidePictures: (itemIds: string[], hold: boolean) => Promise<void>;
  showPictures: () => Promise<void>;
  toggleFocus: () => void;
  /** Back or forward in the history of the page in that pane. */
  navigate: (itemId: string, direction: 'back' | 'forward' | 'reload' | 'stop') => void;
  /** The pages a tab can go back or forward to, as a menu under its button. */
  historyMenu: (itemId: string, direction: 'back' | 'forward', x: number, y: number) => void;
  /** The pane's address was asked for: the pane takes the keyboard and the palette opens on its page. */
  openAddress: (itemId: string) => void;
  /** The site button at the start of a page's address: what is known about the site, as a menu under it. */
  siteMenu: (itemId: string, x: number, y: number) => void;
  resetZoom: (itemId: string) => void;
  toggleMute: (itemId: string, muted: boolean) => void;
  /** The page's video into a window of its own, or back. */
  togglePip: (itemId: string) => void;
  /**
   * The Agent button of a page's bar: the send picker (main/send-picker.ts), what of this page goes to which
   * conversation of its space; under the button, its right edge at the button's (`x`, `y`), `keys` by a key.
   */
  agentMenu: (itemId: string, x: number, y: number, keys: boolean) => void;
  /** The system's share menu for this page's address, under the button (macOS). */
  share: (itemId: string, x: number, y: number) => void;
  /** A saved login of this page's site: fill it, save one, make one; under the key. */
  passwordMenu: (itemId: string, x: number, y: number) => void;
  /** An extension of the Chrome Web Store, whose page this is: fetched, shown, added on a yes. */
  addFromStore: (id: string, itemId: string) => Promise<void>;
  /** The task's Git panel, on one of its tabs (none: as it was); pressed again on what is shown, it closes. */
  reviewTask: (itemId: string, tab?: 'changes' | 'history') => void;
  /** One of Orca's bots' page (from its chat's head: its Needs you, its Memory, the page). */
  openBot: (target: BotTarget) => void;
  /** A terminal in a conversation's folder, as a pane beside it. */
  terminalBeside: (itemId: string) => void;
  /** What a conversation's commands serve on this machine, as a page beside it. */
  servedBeside: (itemId: string) => void;
  /** Its project's dev server: started, or its page opened again beside the conversation. */
  preview: (threadId: string) => void;
  previewStop: (threadId: string) => void;
  paneMenu: (itemId: string, pane: number, x: number, y: number) => void;
  openUrl: (url: string) => void;
  exitReader: () => void;
  popin: (itemId: string) => void;
  report: (err: unknown) => void;
  /** A page's conversation panel: put away by its ×; its width, once a drag or a key has set it. */
  closeChat: (itemId: string) => void;
  chatWidth: (width: number) => void;
  /** An agent's name by its preset, for the panel's head. */
  agentName: (presetId: string) => string;
  /** A board's own conversation: its panel opened (`open`, the conversation made the first time) or put away. */
  boardChat: (itemId: string, keys: boolean, open: boolean) => void;
  /** The ✦ of a board's bar: the send picker with the board, under the button (`x`, `y` its right edge and bottom). */
  boardMenu: (itemId: string, x: number, y: number, keys: boolean) => void;
}

/** A box over the stage, in the chrome page's coordinates: where a peeking sidebar's sheet lies. */
export interface PeekBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A page's picture for a glide: its size in the chrome page's points, how it stands in a pane of another width, its edges' colours. */
export interface StagePicture {
  itemId: string;
  image: string;
  width: number;
  height: number;
  anchor: 'left' | 'center';
  left: string;
  right: string;
}

/** What an element's `width` leaves out of its drawn width: its padding and borders, unless it is sized by its border box. */
function horizontalExtra(el: HTMLElement): number {
  const style = getComputedStyle(el);
  if (style.boxSizing === 'border-box') return 0;
  return ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, prop) => sum + (parseFloat(style[prop as 'paddingLeft']) || 0), 0);
}

/** The conversation item a page's panel shows, by its tab: the chrome page draws it like a conversation tab's (it is none). */
export function chatItemId(webItemId: string): string {
  return `pchat-${webItemId}`;
}

/** A page's conversation panel inside its pane: a grip on its left edge, a head with its sign and ×, the conversation. */
interface ChatPanel {
  el: HTMLElement;
  host: HTMLElement;
  who: HTMLElement;
  grip: HTMLElement;
}

/**
 * The bar in the window's top row: one, for the pane with the keyboard. Its parts: navigation, the address, the
 * chips that come and go, a page's buttons that stay, the find bar's place, Focus and Remove; what it was last drawn
 * from (`key`) and for which item.
 */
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
  key: string;
  itemId: string | null;
}

interface Pane {
  el: HTMLElement;
  body: HTMLElement;
  /** In a split, the strip at the pane's top: its grip, which moves the pane, and its × (out of the layout). */
  lip: HTMLElement;
  grip: HTMLButtonElement;
  close: HTMLButtonElement;
  snap: HTMLImageElement;
  dropHint: HTMLElement;
  itemId: string | null;
  kind: string;
  rect: Rect;
  /** The page's conversation panel, made the first time it opens in this pane; whether it stands there now, and how wide. */
  chat: ChatPanel | null;
  chatOpen: boolean;
  chatW: number;
  /** While a glide changes the pane's width: the width its content is laid out at (the one it arrives at), else null. */
  freezeW: number | null;
}

type DropZone = 'center' | 'left' | 'right' | 'top' | 'bottom';

const GAP = 6;
/** How long panes take to a new place, unless a glide brings its own timing (the same figure stands in the stylesheet). */
const GLIDE_MS = 240;
const INSET = 1; // keeps the pane ring visible around native views
/**
 * How long a page may take before the stage says where it is going: a page that draws sooner goes from the page
 * before to the glass to itself, and nothing comes and goes in between.
 */
const PAGE_WAIT_MS = 250;
/** In a split, a pane's lip: the page begins this far under the pane's top (the stylesheet's `.pane.gripped`). */
const LIP = 18;
/** The drag of a pane (its grip, its cell of the map): a terminal under it offers nothing of its own. */
const PANE_DRAG = 'application/x-mozel-pane';

export class Stage {
  readonly el: HTMLElement;
  /** The window's top row over the stage: the map of the split and the bar of the pane with the keyboard. */
  private readonly topEl: HTMLElement;
  private readonly mapEl: HTMLElement;
  private readonly bar: Bar;
  /** The pane the bar is drawn for (the one with the keyboard), while the bar is out. */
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
  /** Each pane's wait for its page to draw (fillPlaceholder), and what Mozel knows of addresses it was asked about. */
  private readonly waits = new Map<Pane, { itemId: string; timer: number; keyed: boolean }>();
  private readonly known = new Map<string, { title: string; icon: string | null } | null>();
  private root: Tree<string> | null = null;
  private liveRoot: Tree<string> | null = null; // during a divider drag: the tree with the ratio being dragged
  private structureKey = '';
  private animateUntil = 0;
  private animating = 0;
  /** A panel beside the stage is being dragged wider or narrower: what the panes hold keeps its width until it ends. */
  private holding = false;
  private lastBounds = '';
  private lastPanes = '';
  private placements = new Map<string, HTMLElement>();
  private frame = 0;
  private focused = false;
  private draggingItem: string | null = null;
  private draggingPane: number | null = null;
  /** A pane moved by the keys: which, to which pane, and where on it ('center' swaps); null while none is. */
  private carry: { from: number; to: number; zone: DropZone } | null = null;
  /** Says where a pane moved by the keys would go, to a screen reader (the drop mark says it on screen). */
  private readonly carrySays: HTMLElement = h('div', { class: 'sr-only pane-carry-says', attrs: { role: 'status', 'aria-live': 'polite' } });
  /** How wide a page's conversation panel is asked to be (Settings keep it: `shell.pageChatWidth`). */
  private chatWant: number = PAGE_CHAT_WIDTH.default;
  /** While the sidebar travels, web views are sent a frame ahead (`lead`), from the places of the frame before. */
  private leading = false;
  private readonly lastLive = new Map<string, Rect & { step: number; stepRight: number }>();
  private readonly lastSent = new Map<string, number>();
  private readonly lastSentRight = new Map<string, number>();
  /** A panel the user just opened, until it stands: whether a key opened it (then it simply is there). */
  private chatOpening: { itemId: string; keys: boolean } | null = null;
  /** Pages stood in for by their pictures while the stage glides, by item: the picture in its pane. */
  private readonly pictured = new Map<string, HTMLImageElement>();
  /** The last frame sent on to each picture (`framePicture`): an older one decoded late does not take its place. */
  private readonly frameSeq = new WeakMap<HTMLImageElement, number>();
  private picturing: Promise<void> | null = null;
  /** A peeking sheet lies over the stage: no picture goes back meanwhile. */
  private veiled = false;
  /** Main has stepped pages out of the window for pictures and not yet been asked for them back. */
  private mainHolds = false;
  private showing: Promise<void> | null = null;
  /** A page that covers the stage (Settings, the dashboard) travelling with it: its own way, and the children held at their width. */
  private layerHeld: { layer: HTMLElement; children: HTMLElement[] } | null = null;
  /**
   * What a glide holds at a width of its own (`freeze`), wherever it is now: a terminal taken out of its pane mid-glide
   * (Settings took the stage) must not keep the frozen width when it comes back.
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
    this.mapEl = h('div', { class: 'split-map', hidden: true, attrs: { role: 'toolbar', 'aria-label': 'Panes' } });
    this.mapEl.addEventListener('keydown', (event) => this.mapKeys(event));
    this.topEl = h('div', { class: 'stage-bar' }, this.mapEl, this.bar.el);
    this.el = h('div', { class: 'stage' }, this.topEl, this.panesEl, this.dividerLayer, this.overlaySnap, this.parking, this.carrySays);
    new ResizeObserver(() => this.scheduleLayout()).observe(this.el);
  }

  /**
   * Something transient is about to take or give back room under the stage (the reply strip):
   * the panes glide to their new size instead of snapping, like any other change of arrangement.
   * What travels beside them may bring its own timing, so that their edges stay together.
   */
  glide(timing?: { duration: number; easing: string }): void {
    this.setGlide(timing?.duration ?? GLIDE_MS, timing?.easing ?? null);
  }

  /** The panes travel from now on, for so long and on that curve (null: the stylesheet's own). */
  private setGlide(duration: number, easing: string | null): void {
    this.animateUntil = performance.now() + duration + 20;
    if (duration === GLIDE_MS) this.el.style.removeProperty('--glide-ms');
    else this.el.style.setProperty('--glide-ms', `${duration}ms`);
    if (easing === null) this.el.style.removeProperty('--glide-ease');
    else this.el.style.setProperty('--glide-ease', easing);
  }

  /**
   * The stage's own box changes with the sidebar's shape: it travels from where it stood (`before`, as it was drawn)
   * to its new box, in one motion with the sidebar, while its panes change size on the way (the right and bottom edges
   * stay where they are). Web views follow frame by frame; terminals keep their size and are fitted once, when the
   * panes have arrived. Called again in the middle, it sets off from where it is.
   */
  glideFrom(before: DOMRect, timing: { duration: number; easing: string }): void {
    const el = this.el;
    // The new box, without the travel it may still be on.
    const drawn = el.getBoundingClientRect();
    const [tx, ty] = translateOf(el);
    const dx = before.left - (drawn.left - tx);
    const dy = before.top - (drawn.top - ty);
    el.style.transition = 'none';
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    // The start is taken as it is (no transition to it), then the way to nothing travels.
    void getComputedStyle(el).transform;
    el.style.transition = `transform ${timing.duration}ms ${timing.easing}`;
    el.style.transform = '';
    this.glideLayer(before.width, drawn.width, timing);
    this.leading = true;
    this.setGlide(timing.duration, timing.easing);
    this.layoutNow();
  }

  /**
   * A page that covers the stage (Settings, the dashboard, the Wall, a bot's page) has the stage's new box at once,
   * while the stage travels to it, so its far edge would stand short of the stage's fixed edge or run past it. Instead
   * its far edge goes from where it was to where it arrives on the stage's curve (`right`), and its content keeps the
   * width it arrives at, so that nothing in it is laid out again on the way: it is uncovered or covered at that edge.
   */
  private glideLayer(fromWidth: number, toWidth: number, timing: { duration: number; easing: string }): void {
    const layer = this.el.querySelector<HTMLElement>(':scope > .panel-layer:not([hidden])');
    if (!layer) return;
    // Where its far edge is drawn now, a travel of its own included (a glide turned round in the middle).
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

  /**
   * The pages on the stage that are not pictures yet and whose pane meets one of these boxes (chrome page coordinates):
   * what would stand over a peeking sidebar's sheet, a native view being drawn over the chrome page.
   */
  private webPanesUnder(boxes: readonly PeekBox[]): Pane[] {
    if (this.el.querySelector(':scope > .panel-layer:not([hidden])')) return [];
    return this.panes.filter((pane) => {
      if (pane.kind !== 'web' || pane.itemId === null || this.pictured.has(pane.itemId)) return false;
      const r = pane.el.getBoundingClientRect();
      return boxes.some((box) => r.left < box.x + box.width && box.x < r.right && r.top < box.y + box.height && box.y < r.bottom);
    });
  }

  /** Whether some page would stand over a peeking sidebar's sheet in these boxes, not being a picture yet. */
  wantsPicturesUnder(boxes: readonly PeekBox[]): boolean {
    return this.webPanesUnder(boxes).length > 0;
  }

  /** Whether a glide would stand pages in for pictures: a page stands on the stage, not yet a picture, and nothing covers it. */
  wantsPictures(): boolean {
    if (this.el.querySelector(':scope > .panel-layer:not([hidden])')) return false;
    return this.panes.some((pane) => pane.kind === 'web' && pane.itemId !== null && !this.pictured.has(pane.itemId));
  }

  /**
   * The pages on the stage become pictures for a glide. A page resized at every frame lags the chrome page by a frame,
   * and a heavy one cannot keep up at all; a picture is drawn by the chrome page in the frame the pane moves in. Main
   * captures each page; the picture goes into its pane, held as the page stands (by its left edge, or by its middle when
   * its margins are even), the pane's ground the colour of the page's edge; once it is drawn the page steps aside.
   * Resolves then: the caller sets the glide off (a few frames after the press, so that the first frame of the motion is
   * already right).
   */
  picture(options: { under?: readonly PeekBox[] } = {}): Promise<void> {
    if (this.picturing) return this.picturing;
    const run = async (): Promise<void> => {
      if (this.showing) await this.showing;
      // A peek pictures only the pages its sheet lies over, and holds them until it has gone.
      const under = options.under ? this.webPanesUnder(options.under).map((pane) => pane.itemId!) : null;
      if (under && under.length === 0) return;
      const pictures = await this.deps.pictures(under ? { itemIds: under, peek: true } : {});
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
      // Drawn under the pages before they step aside: no frame shows neither.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      this.mainHolds = true;
      await this.deps.hidePictures(placed, under !== null);
    };
    this.picturing = run()
      .catch((err: unknown) => this.deps.report(err))
      .finally(() => {
        this.picturing = null;
      });
    return this.picturing;
  }

  /**
   * A newer frame of a page that stays a picture under a peek's sheet while its video plays (main's `pumpFrames`): it
   * takes the picture's place once it is decoded, unless a later one already has.
   */
  framePicture(itemId: string, image: string): void {
    const img = this.pictured.get(itemId);
    if (!img) return;
    const seq = (this.frameSeq.get(img) ?? 0) + 1;
    this.frameSeq.set(img, seq);
    const next = new Image();
    next.src = image;
    void next.decode().then(
      () => {
        if (this.pictured.get(itemId) === img && this.frameSeq.get(img) === seq) img.src = image;
      },
      () => undefined,
    );
  }

  /** The glide is over (or never set off): the pages come back where they stand, and their pictures go once they are drawn. */
  private thaw(): void {
    // A peeking sheet lies over the stage: its pictures stay until it has gone (a glide that ends under it, the left
    // sidebar put away just before a peek, keeps them too); `settleIfStill` brings them back then.
    // Main may still keep pages out of the window whose pictures went here (another item took their pane): it is asked
    // for them back all the same.
    if ((this.pictured.size === 0 && !this.mainHolds) || this.showing || this.veiled) return;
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

  /** A peeking sheet lies over the stage, or none any longer: pictures stay while one does. */
  setVeiled(on: boolean): void {
    this.veiled = on;
  }

  /** Pictures were asked for but no glide followed (the pointer came back before they were in): the pages come back now. */
  settleIfStill(): void {
    if (!this.animating && performance.now() >= this.animateUntil) this.thaw();
  }

  /**
   * Something around the stage slides it as a whole for `ms` (a peek moves the content aside): nothing changes size,
   * and the web views follow its place frame by frame.
   */
  follow(ms: number): void {
    this.animateUntil = Math.max(this.animateUntil, performance.now() + ms + 20);
    this.leading = true;
    this.followAnimation();
  }

  /**
   * The stage's box has just been given another size by its neighbour (the reply strip): the
   * panes are laid out for it now, not a frame later, so that they set off together with what
   * moves beside them.
   */
  layoutNow(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.layout();
  }

  /** The panel's width as kept (from Settings, at start). */
  setChatWidth(width: number): void {
    if (!Number.isFinite(width) || width === this.chatWant) return;
    this.chatWant = width;
    this.scheduleLayout();
  }

  /** A page's panel was opened by the user (main said so): it comes in, or (by a key) is simply there. */
  openingChat(itemId: string, keys: boolean): void {
    this.chatOpening = { itemId, keys };
  }

  /** Element that keeps DOM instances alive while their item is not shown. */
  get parkingEl(): HTMLElement {
    return this.parking;
  }

  /** The sidebar tells the stage which item is being dragged so panes can accept it. */
  setDraggingItem(itemId: string | null): void {
    this.draggingItem = itemId;
    this.syncDragMode();
  }

  /** Ends every kind of drag (called from the app on dragend/drop/blur/mouseup). */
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

  /** Development: paint captured web views and the overlay into the chrome page. */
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
    // A changed arrangement (not a dragged divider) animates panes to their new places.
    const structureKey = nextRoot ? JSON.stringify(nextRoot, (key, value: unknown) => (key === 'ratio' ? undefined : value)) : '';
    if (this.structureKey && structureKey !== this.structureKey) this.setGlide(GLIDE_MS, null);
    this.structureKey = structureKey;
    this.root = nextRoot;
    this.liveRoot = null;

    this.matchPanes(itemIds);

    this.placements = new Map();
    itemIds.forEach((itemId, index) => {
      const pane = this.panes[index]!;
      const item = snap?.items[itemId] ?? null;
      const kind = item?.kind ?? 'empty';
      const changed = pane.itemId !== itemId || pane.kind !== kind;
      // A picture stands for the page that was here, not for what comes in its place.
      if (changed) this.dropPicture(pane);
      pane.itemId = itemId;
      pane.kind = kind;
      pane.el.dataset['kind'] = kind;
      pane.el.dataset['pane'] = String(index);
      pane.el.dataset['item'] = itemId;
      pane.el.classList.toggle('active', space?.activeItemId === itemId);
      pane.el.classList.toggle('multi', itemIds.length > 1);
      pane.el.classList.toggle('focus', this.focused);
      // In a split each pane has its lip: the page begins under it; a pane alone, or the one focused, has none.
      const gripped = itemIds.length > 1 && !this.focused;
      pane.el.classList.toggle('gripped', gripped);
      pane.lip.hidden = !gripped;
      pane.grip.draggable = gripped;
      const named = item ? itemTitle(item) : 'Empty pane';
      if (pane.grip.getAttribute('aria-label') !== `Move ${named}`) {
        pane.grip.setAttribute('aria-label', `Move ${named}`);
        pane.close.setAttribute('aria-label', `Remove ${named} from the layout`);
      }
      // An agent drives the page (main/driving.ts): the pane wears a rim in the agent's team hue, the bar (the top row's,
      // while the pane has the keyboard) says who and offers Take Over and Stop; once the user takes over, the rim stays,
      // quieter.
      const drivenHere = item?.kind === 'web' && item.agent?.lent === true ? state.driving.find((one) => one.itemId === item.id) : undefined;
      pane.el.classList.toggle('driven', drivenHere !== undefined);
      pane.el.classList.toggle('taken', drivenHere?.paused === true);
      if (drivenHere && typeof drivenHere.tone === 'number') pane.el.style.setProperty('--drive-hue', `var(--team-${drivenHere.tone})`);
      else pane.el.style.removeProperty('--drive-hue');
      if (changed || item?.kind === 'web') this.renderPaneState(pane, item);
      this.renderChat(pane, item, state);
      if (item && item.kind !== 'web') this.placements.set(itemId, pane.body);
    });
    this.renderTop(space, shown, itemIds, state);
    this.scheduleLayout();
    return this.placements;
  }

  /**
   * The window's top row: the bar of the pane with the keyboard, its own navigation, address and tools, or a terminal's
   * and a board's words, and in a split the map of the split at its head. Back, forward and reload are the page's own,
   * alone and in a split. A pane with nothing in it has none. Another pane taking the keyboard changes what the bar
   * says, never where it stands: with no motion when a key did it, and when a press in the chrome did, its words come
   * in softly (opacity only, 140 ms).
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
      // A chat of one of Orca's bots is named by the chat alone: the bot stands before it in the bar.
      const ofBot = item?.kind === 'agent' ? botOfChat(state.orcaBots, item.threadId) : null;
      bar.title.textContent = ofBot ? ofBot.chat : item ? itemTitle(item) : '';
      this.renderBar(front, item, state);
      if (before !== null && before !== bar.itemId && pointerDriven()) bar.el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 140, easing: 'ease' });
    }
    this.renderMap(space, shown, state);
  }

  /**
   * The map of the split at the bar's head: each pane of the split a cell in its place, drawn as the stage lays it out
   * (`layoutRects`, as lib/layout-glyph.ts draws a split small), the one with the keyboard filled with the accent. Its
   * page's icon, or its kind's sign, stands in a cell large enough for it. While one pane is focused, the map keeps the
   * whole split: a press on another cell brings that pane to the front. The cells are made here and placed by `placeMap`
   * from the size `layout` measures: a measurement here would lay out the whole chrome at every change of state.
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
      // Dragged onto the stage, the cell moves its pane; onto another cell, the two change places.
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
   * The map's size and its cells' places: 28 pt high and as wide as the stage is for its height, within reason (a cell
   * stays wide enough to press); a cell too small for its sign shows none. From the stage's size as `layout` last measured
   * it; done again only when that width changes.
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

  /** The map's keys: the arrows go from cell to cell (in the order the split is read), Home and End to the first and last. */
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
   * Each item keeps the pane it stood in. Handing panes out by position would give the item after a newly inserted pane
   * (⌘D, a page opened from the palette into a new pane) a fresh pane that glides in from the stage's left edge, its
   * page over the panes beside it for the whole glide. Instead a pane that held an item no longer shown takes the next
   * new item where it stands; only what is left over is made new, and the panes stand in the document in the order they
   * are shown (the keyboard's order).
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

  /** The pane an item is shown in, and the address in the bar while the bar is that pane's (the one with the keyboard). */
  paneOf(itemId: string): { el: HTMLElement; address: HTMLElement | null } | null {
    const pane = this.panes.find((p) => p.itemId === itemId);
    // A page that stands alone has its address in the bar too: the sidebar has none.
    return pane ? { el: pane.el, address: this.barPane === pane ? this.bar.address : null } : null;
  }

  /** The pane the bar is out for, whichever item is asked about: there is one bar. */
  private paneFor(_itemId: string | null): Pane | null {
    return this.barPane;
  }

  /** The address in the bar (a question about the page hangs from it while the sidebar is away). */
  barAddress(itemId: string | null): HTMLElement | null {
    return this.paneFor(itemId) ? this.bar.address : null;
  }

  /** Where the find bar stands: the end of the bar, while it is out. */
  findSlot(itemId: string | null): HTMLElement | null {
    return this.paneFor(itemId) ? this.bar.find : null;
  }

  /**
   * With the sidebar away the bar of the item's pane says what the sidebar would: a toast, in the toast's colours,
   * or the address of the link under the pointer, quietly, for as long as it lasts; the page's own line steps aside
   * meanwhile. null: nobody speaks.
   */
  speak(itemId: string | null, words: { toast: string | null; hoverUrl: string } | null): void {
    const message = words ? (words.toast ?? (words.hoverUrl || null)) : null;
    const on = message !== null && this.paneFor(itemId) !== null;
    const { address, says } = this.bar;
    address.classList.toggle('speaking', on);
    address.classList.toggle('link', on && words?.toast === null);
    if (!on) {
      says.hidden = true;
      says.textContent = '';
      return;
    }
    if (says.textContent !== message) {
      says.textContent = message;
      // A toast that answers a key press is simply there; one that arrives by itself rises a little.
      if (words?.toast !== null && !keyboardDriven()) enter(says, 0, 4);
    }
    says.hidden = false;
  }

  private visibleIds(space: Space): string[] {
    if (space.layout) return [...space.layout.itemIds];
    return space.activeItemId ? [space.activeItemId] : [];
  }

  /**
   * The bar: made once, in the window's top row, and drawn for the pane with the keyboard. Its address is not a
   * <button>: a press on it opens the palette on the page (a terminal's and a board's simply give their pane the
   * keyboard). What it does is done to the pane it is out for (`onBar`).
   */
  private createBar(): Bar {
    const title = h('span', { class: 'pane-title' });
    const focusBtn = h('button', { class: 'iconbtn sm', title: 'Focus on this pane', on: { click: (e) => this.onBar(e, (i) => { const id = this.panes[i]?.itemId; if (id && !this.focused) this.deps.activate(id); this.deps.toggleFocus(); }) } }, icon('expand', 14));
    const paneItem = (e: Event, fn: (itemId: string) => void): void => this.onBar(e, (i) => { const id = this.panes[i]?.itemId; if (id) fn(id); });
    const back = h('button', { class: 'iconbtn sm', title: 'Back', on: { click: (e) => paneItem(e, (id) => this.deps.navigate(id, 'back')) } }, icon('back', 14));
    const forward = h('button', { class: 'iconbtn sm nav-forward', title: 'Forward', on: { click: (e) => paneItem(e, (id) => this.deps.navigate(id, 'forward')) } }, icon('forward', 14));
    const reload = h('button', { class: 'iconbtn sm', title: 'Reload', on: { click: (e) => paneItem(e, (id) => this.deps.navigate(id, reload.dataset['does'] === 'stop' ? 'stop' : 'reload')) } }, icon('reload', 14));
    // Held, or with the other button: the pages this tab can go to, as a menu.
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
    // A page's address opens the palette on it; any other bar simply gives its pane the keyboard.
    const openOrFocus = (e: Event): void => this.onBar(e, (i) => {
      const target = this.panes[i];
      if (!target?.itemId) return;
      if (target.kind === 'web') this.deps.openAddress(target.itemId);
      else this.deps.activate(target.itemId);
    });
    // What the chrome says while the sidebar is away (a toast, the link under the pointer: `speak`) stands in the address.
    const says = h('span', { class: 'says', hidden: true, attrs: { 'aria-hidden': 'true' } });
    // While the page loads, a run of five lit cells steps along a row of cells at the foot of its address, a cell at a
    // time: its steps are fitted to the bar's width when it begins (once laid out: a pane made for the page has no width
    // yet when it is told to load) and again at each pass.
    const run = h('i');
    const loading = h('div', { class: 'loading-bar', attrs: { 'aria-hidden': 'true' } }, run);
    run.addEventListener('animationstart', () => fitRun(loading));
    run.addEventListener('animationiteration', () => fitRun(loading));
    const address = h('div', { class: 'pane-address', on: { click: openOrFocus } }, lead, host, title, note, says, loading);
    // A page's site button stands over the start of its address, where its icon is (a button of its own beside the
    // address, not inside it: the address is a button too). Pressed: what is known about the site, as a menu under it.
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
    // Where the find bar stands (`findSlot`): at the bar's end.
    const find = h('div', { class: 'pane-find' });
    const el = h(
      'div',
      { class: 'pane-header', hidden: true },
      nav,
      site,
      address,
      chips,
      tools,
      find,
      focusBtn,
      h('button', { class: 'iconbtn sm not-focus', title: 'Remove pane from layout (right-click for more)', on: { click: (e) => this.onBar(e, (i) => this.deps.removePane(i)) } }, icon('x', 14)),
    );
    // The pane's menu, as the bar of each pane had it: on the bar's own parts (its empty parts move the window).
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const pane = this.barPane;
      const index = pane ? this.panes.indexOf(pane) : -1;
      if (pane?.itemId && index !== -1) this.deps.paneMenu(pane.itemId, index, event.clientX, event.clientY);
    });
    return { el, nav, back, forward, reload, site, address, lead, host, title, note, says, loading, chips, tools, find, focusBtn, key: '', itemId: null };
  }

  private createPane(): Pane {
    const body = h('div', { class: 'pane-body' });
    const snap = h('img', { class: 'snap', hidden: true, attrs: { alt: '' } });
    const dropHint = h('div', { class: 'drop-hint', hidden: true });
    // The lip: the grip, pressed and dragged as the map's cell is (onto a pane's middle the two change places, onto its
    // edge it moves there), or picked up by the keys; and the pane's own ×.
    const grip: HTMLButtonElement = h('button', { class: 'pane-grip', type: 'button', title: 'Move this pane' }, icon('gripv', 14));
    const close: HTMLButtonElement = h('button', { class: 'pane-close', type: 'button', title: 'Remove pane from layout' }, icon('x', 11));
    const lip = h('div', { class: 'pane-lip', hidden: true }, grip, close);
    const el = h('div', { class: 'pane' }, body, snap, dropHint, lip);
    const pane: Pane = { el, body, lip, grip, close, snap, dropHint, itemId: null, kind: 'empty', rect: { x: 0, y: 0, width: 0, height: 0 }, chat: null, chatOpen: false, chatW: 0, freezeW: null };
    // The lip is the chrome's, not the pane's content: a press on it does not give the pane the keyboard (a drag begins there).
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
      // Web views step aside a frame later (pictures in their places), so that the panes under the pointer hear the drag.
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
   * The bar, for the pane with the keyboard, drawn again only when what it shows changed. A page: back and
   * forward, its host and title (a click opens the palette on its address), and the chips that
   * describe it. A terminal: its title, what its session does, its folder. A board: its folder.
   */
  private renderBar(pane: Pane, item: Item | null, state: UiState): void {
    const bar = this.bar;
    const title = bar.title;
    const web = item?.kind === 'web' ? item : null;
    // A terminal tab may hold several shells: the bar speaks for the one with the keyboard, its name, what it does,
    // its folder. The map is of the stage's panes; a tab's own shells are its own grid inside its pane.
    const shell = item?.kind === 'terminal' ? (terminalsOf(item).find((one) => one.id === focusedPane(item)) ?? null) : null;
    const session = shell ? (state.sessions.find((s) => s.id === shell.sessionId) ?? null) : null;
    const shellName = item?.kind === 'terminal' && item.panes && session?.title ? session.title : null;
    const waiting = session !== null && state.attention.includes(session.id);
    const status = session ? sessionStatus(session, waiting) : null;
    const home = state.info?.homeDir;
    const task = taskOfItem(state.tasks, item);
    // A conversation says where it stands in its task's words; what the task changed is counted on its chip.
    const standing = task && item?.kind === 'agent' ? taskStateIn(state, task) : null;
    const changes = task ? (state.taskChanges[task.id] ?? null) : null;
    const changed = changes?.files.length ?? 0;
    // A conversation's lead is the mark of the agent it runs (Claude's, Codex's), not a generic conversation tile.
    const summary = item?.kind === 'agent' ? (state.threads.find((thread) => thread.id === item.threadId) ?? null) : null;
    const runs = summary ? (summary.runsOn?.agent ?? summary.driver) : null;
    // What a conversation's commands serve on this machine: a chip of the bar opens it beside.
    const served = item?.kind === 'agent' ? (state.threads.find((thread) => thread.id === item.threadId)?.served ?? []) : [];
    // Its project's dev server (Preview): started, followed and stopped from the bar.
    const preview = item?.kind === 'agent' ? (state.previews[item.threadId] ?? null) : null;
    // The pointer over this page for a conversation, while there is one: the Agent button says so, and counts the marks.
    const marks = web !== null && state.marks?.itemId === web.id ? state.marks : null;
    const picking = web !== null && state.pickerFor === web.id;
    const login = web !== null && web.url !== '' && hasSavedLogin(web.url, state.passwordHosts);
    const driven = web?.agent?.lent ? (state.driving.find((one) => one.itemId === web.id) ?? null) : null;
    // A chat of one of Orca's bots: the bar is the bot's own head: its face, its name and the chat's,
    // what it runs on and may do, and on the right Needs you (while something waits), Memory and its page.
    const ofBot = item?.kind === 'agent' ? botOfChat(state.orcaBots, item.threadId) : null;
    const botHead = ofBot
      ? (() => {
          const bot = ofBot.bot;
          const face = facesOf(state.orcaBots.bots).get(bot.id) ?? null;
          const runs = [botRunsOn(bot), bot.access ? ORCA_BOT_ACCESS_WORDS[bot.access] : null].filter(Boolean).join(' · ');
          return { bot, face, chat: ofBot.chat, runs, waits: botNow(bot, [...(state.orcaBots.lines ?? []), ...state.threads]).waits };
        })()
      : null;
    const key = JSON.stringify([botHead ? [botHead.bot.id, botHead.bot.name, botHead.face, botHead.chat, botHead.runs, botHead.waits, botHead.bot.avatar] : null, driven ? [driven.threadId, driven.title, driven.agent ?? '', driven.tone ?? null, driven.paused === true, state.keptSignIns.includes(driven.threadId)] : null, runs ? providerMarkKey(runs) : '', task?.branch ?? '', changes ? [changes.added, changes.removed, changes.ahead] : null, marks, picking, login, served, preview, item?.id, item?.kind, item ? itemTitle(item) : '', web ? [web.url, web.favicon, web.canGoBack, web.canGoForward, web.loading, web.error !== null, web.zoom, web.audible, web.muted, web.video, web.pip, storeChipKey(web, state)] : null, status, shell ? [shell.id, shell.cwd, shellName] : item?.kind === 'agent' ? item.cwd : item?.kind === 'board' ? [item.path, item.boardChat?.open === true] : null, home, task?.id, task ? state.panel === 'review' : null, standing, changed]);
    // A shell's name stands in the place of the tab's (`renderTop` writes the tab's at every render, even when nothing
    // else of the bar changed, so it is set again here).
    if (shellName !== null && title.textContent !== shellName) title.textContent = shellName;
    if (key === bar.key) return;
    bar.key = key;

    bar.nav.hidden = web === null;
    bar.back.disabled = !web?.canGoBack;
    bar.forward.disabled = !web?.canGoForward;
    // While a page loads the same button stops it.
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
    } else if (status) bar.lead.appendChild(sessionDot(status.tone));
    else if (item?.kind === 'agent' && runs) bar.lead.appendChild(providerMark(runs, 14));
    else bar.lead.appendChild(!item ? icon('plus', 13) : item.kind === 'web' ? icon('globe', 13) : kindTile(task && item.kind === 'terminal' ? 'task' : tileKindOf(item), 14));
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
      } else bar.site.replaceChildren(icon(web.url.startsWith('https://') ? 'lock' : 'globe', 13));
    }

    // The host as the address field shows it; the title follows in the second tier.
    const host = web?.url ? displayHost(web.url) : botHead ? botHead.bot.name : '';
    bar.host.textContent = host;
    bar.host.hidden = host === '';
    // A title that only says the host again (a page that could not be reached is named by its address) is not said twice.
    // A conversation on a branch says nothing but its branch: its name and its agent's mark are in the sidebar's row.
    const bare = item?.kind === 'agent' && task !== null && task !== undefined && botHead === null;
    if (shellName !== null) title.textContent = shellName;
    title.hidden = bare || (host !== '' && item !== null && itemTitle(item) === host);
    bar.lead.hidden = bare;
    // A terminal says what its session does and where it runs; a board, the folder its file is in. A task on a branch of
    // its own says the branch: its folder is Mozel's and tells nothing.
    const where = item?.kind === 'agent' ? (task || item.quick === true ? '' : shortenPath(item.cwd, home)) : item?.kind === 'terminal' ? shortenPath(shell?.cwd ?? item.cwd, home) : '';
    // At work a conversation's note says nothing of the call it is in: its turn shows it in words, and the sidebar's
    // row does not either.
    const says = standing && standing.status.kind !== 'idle' && standing.status.kind !== 'review' && standing.status.kind !== 'working' && standing.status.kind !== 'preparing' ? standing.status.text : '';
    bar.note.textContent = botHead ? botHead.runs : [status && status.tone !== 'idle' ? status.text : '', says, where].filter(Boolean).join(' · ');
    bar.note.hidden = bare || bar.note.textContent === '';
    bar.note.classList.toggle('attention', status?.tone === 'attention' || standing?.bead === 'waits');

    const address = bar.address;
    if (web) {
      address.setAttribute('role', 'button');
      address.tabIndex = 0;
      address.title = `${web.url || 'New tab'}\nSearch or enter address · drag the bar to swap panes`;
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
      // (Its page is its Settings, also reached from its row's ⚙: the chip says so.)
      if (botHead.waits > 0) bar.chips.appendChild(pill('obt-pill-needs', 'Needs you', `${botHead.waits} ${botHead.waits === 1 ? 'thing waits' : 'things wait'} for you: on ${botHead.bot.name}’s Settings page`, () => this.deps.openBot({ kind: 'bot', id }), h('span', { class: 'obt-pill-n count-n', attrs: { 'aria-hidden': 'true' } }, countWords(botHead.waits))));
      bar.chips.appendChild(pill('obt-pill-memory', 'Memory', `What ${botHead.bot.name} remembers, on its Settings page`, () => this.deps.openBot({ kind: 'bot', id, at: 'memory' })));
      bar.chips.appendChild(pill('obt-pill-page', 'Settings', `Settings of ${botHead.bot.name}: its skills, tools, memory, items and schedules`, () => this.deps.openBot({ kind: 'bot', id }), icon('forward', 11)));
    }
    // A board: the panel to brainstorm in, and the ✦ that sends the board to a conversation of its space.
    if (item?.kind === 'board') {
      const id = item.id;
      const open = item.boardChat?.open === true && item.boardChat.path === item.path;
      const talk = h(
        'button',
        { class: `chip pane-tool board-talk-tool${open ? ' on' : ''}`, title: open ? 'Close the brainstorm panel' : 'Brainstorm with the AI about this board, in a panel beside it', attrs: { 'aria-pressed': String(open) }, on: { click: (e) => { e.stopPropagation(); this.deps.boardChat(id, keyboardDriven(), !open); } } },
        // The same sign as a page's Ask: a conversation beside what is shown.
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
    // The tab of a task's agent: what the task changed is one press away, beside the agent itself.
    // Its branch, read as words: the branch's name and how much was changed on it (lines added and taken out); a press
    // opens the branch at the right: each file changed with its diff, the commits, the pull request.
    if (task && item) {
      const itemId = item.id;
      const on = state.panel === 'review';
      const files = changed === 0 ? 'nothing changed yet' : `${changed} ${changed === 1 ? 'file' : 'files'} changed (+${changes?.added ?? 0} −${changes?.removed ?? 0})`;
      const ahead = changes && changes.ahead > 0 ? `, ${changes.ahead} ${changes.ahead === 1 ? 'commit' : 'commits'} ahead` : '';
      const says = on ? 'Close the branch' : `${task.branch ? `Branch ${task.branch}: ` : ''}${files}${ahead}. Show the branch: its changes with their diffs, commits and pull request`;
      // Two targets in one chip: the branch's name opens its History (the commits), the lines it changed open its Changes.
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
    // A conversation's bar has no sign for a terminal, a dev server or a page its commands served: an address a command
    // printed opens from the command's output.
    if (web) {
      const id = web.id;
      /** Where a button's menu opens: under it, in the window's points. */
      const under = (button: HTMLElement): [number, number] => {
        const box = button.getBoundingClientRect();
        return [box.left, box.bottom + 4];
      };
      const chip = (label: string, content: Node | string, onClick: (button: HTMLButtonElement) => void, on = false): HTMLButtonElement => {
        const button: HTMLButtonElement = h('button', { class: `chip${on ? ' on' : ''}`, title: label, on: { click: (e) => { e.stopPropagation(); onClick(button); } } }, content);
        return button;
      };
      // An agent at work in the page, first: whose ("Claude is using this page", a press shows its conversation),
      // Take Over (the page is the user's for a while, the agent waits) or Hand Back, and Stop (the tab is the user's again).
      if (driven) {
        const threadId = driven.threadId;
        const paused = driven.paused === true;
        const conversation = Object.values(state.snapshot?.items ?? {}).find((one) => one.kind === 'agent' && one.threadId === threadId)?.id ?? null;
        const words = driveWords(driven.agent ?? '', paused);
        // The conversation keeps its sign-ins on this Mac: a mark beside the dot, said in the button's words.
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
              // The agent's name stays in a narrow bar; the rest of the words go (app.css, the pane-bar container).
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
      // What comes and goes with the page, left of the three that stay: the store's offer, a saved login, the zoom when it
      // is not 100 %, sound, a video that can go into a window of its own.
      const fromStore = storeChip(web, state, this.deps.addFromStore);
      if (fromStore) bar.chips.appendChild(fromStore);
      if (login) bar.chips.appendChild(chip('Saved password: click to fill', icon('key', 14), (button) => this.deps.passwordMenu(id, ...under(button))));
      if (web.zoom !== 100) bar.chips.appendChild(chip('Reset zoom', `${web.zoom}%`, () => this.deps.resetZoom(id)));
      // A page that plays sound has no mark for it; a muted one keeps its sign, to unmute it.
      if (web.muted) bar.chips.appendChild(chip(web.muted ? 'Unmute' : 'Mute', icon(web.muted ? 'mute' : 'volume', 14), () => this.deps.toggleMute(id, !web.muted)));
      if (web.video || web.pip) bar.chips.appendChild(chip(web.pip ? 'Back into the page' : 'Picture in picture', icon('pip', 14), () => this.deps.togglePip(id), web.pip));
      // The three that stay at the bar's end, always in this order, for a page with an address. Reader View is under
      // View and in the palette.
      if (web.url) {
        // Agent: what of the page goes to which conversation of its space (the send picker under it, main/send-picker.ts).
        // While the pointer marks parts of the page it wears the pointer's sign and the filled look of what is on, and it
        // counts the marks.
        const count = marks?.count ?? 0;
        const pointing = marks?.pointing === true;
        const says = pointing
          ? `Pointing at parts of this page for “${marks.title}”: each press on the page marks one${count > 0 ? ` · ${count} marked` : ''}. The menu here ends it`
          : marks
            ? `${count} marked for “${marks.title}”: they go with its next message. The menu here points at more`
            : 'Send this page to an agent: its address, a picture of it, parts of it or what is selected';
        // Ask about the page in its own panel beside it (a button of its own here; the picker under Agent does not offer it).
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
        // Copy link. For a moment after the press it shows a tick and says "Copied" (the toast says it too, for whoever
        // looks elsewhere); no motion.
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
  }

  // ----- a page's own conversation ---------------------------------------

  /**
   * The panel of a page's conversation, at the right of its pane while its tab says it is open, on a page that can be
   * asked about (not a tab shown in a window of its own). The conversation itself is drawn into its host as a tab's is.
   */
  private renderChat(pane: Pane, item: Item | null, state: UiState): void {
    const web = item?.kind === 'web' ? item : null;
    // A board's own conversation stands in the same panel, beside the board.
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
    this.placements.set(chatItemId(owner.id), panel.host);
    const opening = this.chatOpening?.itemId === owner.id ? this.chatOpening : null;
    if (opening) this.chatOpening = null;
    if (!was) {
      this.scheduleLayout();
      // Opened by the pointer its content comes in (the page steps aside at once); by a key, or shown again with its
      // tab, it is simply there.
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
    const host = h('div', { class: 'pchat-host' });
    // The grip on its left edge: dragged (or moved by the arrow keys) it makes the panel wider or narrower; kept in Settings.
    const grip = h('div', { class: 'pchat-grip', tabIndex: 0, title: 'Drag to resize the panel', attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Width of the panel', 'aria-valuemin': String(PAGE_CHAT_WIDTH.min), 'aria-valuemax': String(PAGE_CHAT_WIDTH.max) } });
    const el = h('aside', { class: 'pchat', attrs: { 'aria-label': 'Questions about this page' } }, grip, head, host);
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
    return { el, host, who, grip };
  }

  /** The send picker of a page's bar is done (something went, or Escape): its Agent button has the keyboard again. */
  focusAgentTool(itemId: string): void {
    if (this.bar.itemId === itemId) this.bar.tools.querySelector<HTMLButtonElement>('.agent-tool')?.focus({ preventScroll: true });
  }

  /** What a part of the bar does, done to the pane the bar is out for. */
  private onBar(event: Event, fn: (pane: number) => void): void {
    event.stopPropagation();
    const index = this.barPane ? this.panes.indexOf(this.barPane) : -1;
    if (index !== -1) fn(index);
  }

  // ----- reader view ------------------------------------------------------------------

  /** Article data from main, rendered into DOM by hand (never HTML from the page). */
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

  /** Edges add a pane next to this one (while fewer than four); the centre replaces or swaps. */
  private zoneFor(pane: Pane, event: DragEvent): DropZone {
    // A pane carried onto another: its middle swaps them, an edge moves it there; an item from the list adds a pane.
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
   * A pane moved by the keys, from its grip: Return or Space picks it up (the next pane is the target, its middle
   * marked), the arrows go to the nearest pane that way, Shift and an arrow to that edge of the target (again: its
   * middle), Return or Space puts it there, Escape (or the keyboard leaving the grip) puts it back. The marks are the
   * drag's, with no motion; the pages step aside meanwhile, as for a drag.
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

  /** The pane nearest to pane `at` on that side (by their middles), leaving out `skip`; null when there is none. */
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
      pane.body.appendChild(this.readerView(reader.article, key));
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
      // What lies under the page's native view: the glass, and the page's name on it. Seen while the page has not drawn
      // (after PAGE_WAIT_MS) and while views step aside; otherwise the view covers it. The address field says the same
      // words, so it is not read out a second time.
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
        // No wordmark (it would flash up while panes change). What can be started here, as three quiet buttons: a page,
        // a terminal, a board.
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
          h('h3', {}, 'This page crashed'),
          h('p', {}, 'The renderer process for this tab stopped. Nothing else is affected.'),
          h('div', { class: 'actions' }, h('button', { class: 'btn primary', on: { click: () => this.deps.retry(item.id) } }, 'Reload')),
        ),
      );
    } else if (item.error) {
      state.appendChild(
        h(
          'div',
          { class: 'card' },
          h('h3', {}, `Can’t reach ${displayHost(item.error.url)}`),
          h('p', {}, describeError(item.error.code, item.error.description)),
          h('p', {}, h('code', {}, item.error.description)),
          h(
            'div',
            { class: 'actions' },
            h('button', { class: 'btn primary', on: { click: () => this.deps.retry(item.id) } }, 'Retry'),
            h('button', { class: 'btn', on: { click: () => this.deps.openPalette() } }, 'Open something else'),
          ),
        ),
      );
    }
    pane.body.appendChild(state);
    enter(state, 0, 8);
  }

  /**
   * The page's name on the glass under its view: its host, and its title and icon where Mozel knows them (the tab's
   * own, a bookmark's, history's), drawn again whenever the tab changes (the placeholder outlives the item it was made
   * for: a pane takes the next tab in place). While the page is on its way, the name fades in after PAGE_WAIT_MS; a
   * page that draws sooner never shows it, and one opened by a key shows it without a fade.
   */
  private fillPlaceholder(pane: Pane, placeholder: HTMLElement, item: WebItem): void {
    const host = displayHost(item.url);
    const waiting = item.loading && !item.asleep && !item.crashed && item.error === null;
    // A new wait asks again what was not known before: the address may have been visited since.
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
    // The icon stands beside the title, or beside the host when no title is known.
    const line = placeholder.querySelector<HTMLElement>('.ph-line')!;
    if (title === '' && hostEl.parentElement !== line) line.append(hostEl);
    else if (title !== '' && hostEl.parentElement === line) line.after(hostEl);

    // While the page is on its way the pane's body lets the glass through (app.css, `.waiting`); once it is there, solid.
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
    // A key in a page, or in the palette, is not seen here: main knows the last input of the window.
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

  /** What Mozel knows of an address (main/history.ts, a bookmark, the site's icon); asked once, then drawn where it stands. */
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

  /** A pane's picture goes (another item came into the pane); its page is shown again when the glide ends. */
  private dropPicture(pane: Pane): void {
    for (const img of pane.body.querySelectorAll<HTMLImageElement>(':scope > .glide-pic')) {
      for (const [itemId, one] of this.pictured) if (one === img) this.pictured.delete(itemId);
      img.remove();
    }
    pane.body.style.removeProperty('background');
  }

  /**
   * A glide changes the pane's width: what is in it is laid out once, at the width it arrives at, and the pane's edges
   * travel over it. Laid out at every frame, a conversation's lines would wrap anew and its last turn bob up and down,
   * and a terminal fitted only on arrival would rewrap every line in one frame after the motion. So the content's width
   * is the new one from the first frame: held at the pane's left edge, uncovered or covered at its other edge, on the
   * pane's own ground. A conversation's column (in the middle of its pane) is carried from where it stood to where it
   * arrives, on the glide's curve (a transform), so it never jumps. A page's conversation panel keeps its own width.
   */
  private freeze(pane: Pane, rect: Rect): void {
    const to = Math.max(0, rect.width - INSET * 2);
    const from = pane.freezeW ?? pane.body.clientWidth;
    const grow = to - from;
    const left = pane.el.getBoundingClientRect().left;
    const col = pane.body.querySelector<HTMLElement>(':scope > .cv .cv-col');
    const cv = col?.closest<HTMLElement>('.cv') ?? null;
    const before = col ? col.getBoundingClientRect().left - left : 0;
    for (const child of pane.body.children) {
      if (!(child instanceof HTMLElement) || child.matches('.pchat, .glide-pic, .ended')) continue;
      if (pane.freezeW === null && child.style.width !== '') continue;
      // In the element's own sizing: a terminal's fit reads its box's computed width.
      const width = pane.freezeW === null ? child.offsetWidth - horizontalExtra(child) : parseFloat(child.style.width);
      if (!Number.isFinite(width)) continue;
      child.style.width = `${Math.max(0, width + grow)}px`;
      child.style.right = 'auto';
      child.dataset['held'] = '';
      this.heldEls.add(child);
    }
    pane.freezeW = to;
    pane.el.classList.add('frozen');
    if (!col || !cv) return;
    cv.style.transition = 'none';
    cv.style.transform = 'none';
    const shift = before - (col.getBoundingClientRect().left - left);
    if (Math.abs(shift) < 0.5) {
      cv.style.removeProperty('transform');
      cv.style.removeProperty('transition');
      return;
    }
    cv.style.transform = `translateX(${shift}px)`;
    void cv.offsetWidth;
    cv.style.transition = 'transform var(--glide-ms, 240ms) var(--glide-ease, var(--ease-out))';
    cv.style.transform = 'translateX(0px)';
  }

  /** The glide has ended: the content follows its pane again (it already has its width: nothing is laid out anew). */
  private unfreeze(): void {
    for (const pane of this.panes) {
      if (pane.freezeW === null) continue;
      pane.freezeW = null;
      pane.el.classList.remove('frozen');
      for (const child of pane.body.querySelectorAll<HTMLElement>(':scope > [data-held]')) {
        delete child.dataset['held'];
        for (const prop of ['width', 'right']) child.style.removeProperty(prop);
      }
      const cv = pane.body.querySelector<HTMLElement>(':scope > .cv');
      cv?.style.removeProperty('transform');
      cv?.style.removeProperty('transition');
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
    this.panesEl.classList.toggle('animate', animate);
    // The top row's bar is as wide as the stage, and gets there as the panes do: when the stage glides with a sidebar,
    // its right end stays where it is while its left travels with the sidebar's edge.
    this.topEl.classList.toggle('animate', animate);
    this.topEl.style.width = `${w}px`;
    this.stageSize = { w, h: hgt };
    this.placeMap();
    // It stands at the content's top, the window's top row, whatever lies between that and the stage (a project's score,
    // score.ts): measured in the layout's own terms, which a glide's transform leaves alone.
    if (this.el.offsetParent) this.topEl.style.top = `${-this.el.offsetTop}px`;
    placed.panes.forEach(({ rect }, index) => {
      const pane = this.panes[index];
      if (!pane) return;
      if (animate && pane.kind !== 'web' && pane.rect.width > 0 && Math.abs(rect.width - pane.rect.width) > 0.5) this.freeze(pane, rect);
      // A pane laid out for the first time stands where it belongs at once: gliding, it would come from the stage's corner
      // (its place before any), with its page over the panes beside it.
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
      // A page's conversation panel takes its width at the pane's right; the page keeps the rest.
      pane.chatW = pane.chatOpen ? chatWidth(this.chatWant, rect.width - INSET * 2) : 0;
      pane.el.style.setProperty('--pchat-w', `${pane.chatW}px`);
      pane.chat?.grip.setAttribute('aria-valuenow', String(pane.chatW));
    });
    this.syncDividers(placed.dividers, animate);

    this.reportBounds(stage);
    if (animate) this.followAnimation();
    else if (!this.animating) {
      this.reportPanes(stage, false);
      if (!this.holding) this.unfreeze();
    }
  }

  /**
   * While a panel's edge is dragged (the Git panel's), what each pane holds that is not a page keeps the width it had:
   * the pane's edge covers or uncovers it, and nothing is laid out anew until the drag ends (a long conversation would
   * rewrap every line at every frame, a terminal refit its rows). Pages are native views and follow the pane as before.
   * At the end it takes the pane's width once.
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
      }
      return;
    }
    this.unfreeze();
    this.scheduleLayout();
  }

  /** The stage's box as drawn (a travel of its own or of the content around it included), when it changed. */
  private reportBounds(stage: DOMRect): void {
    const bounds = { x: stage.left, y: stage.top, width: stage.width, height: stage.height };
    const boundsKey = JSON.stringify(bounds);
    if (boundsKey === this.lastBounds) return;
    this.lastBounds = boundsKey;
    this.deps.onBounds(bounds);
  }

  /**
   * Web views are native: while the DOM panes animate, send their live rectangles every frame.
   * The clock (`animateUntil`) only says when to start watching: a pane's own transition may
   * begin after it (another change of size arrives while the clock of an earlier one still
   * runs), so the panes are followed until every one has arrived, and the last word to main is
   * always where they are meant to be; otherwise a view could be left at a size it only passed
   * through.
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
        // The top row's bar has arrived too: it moves the window again (app.css, `.stage-bar.animate`).
        this.topEl.classList.remove('animate');
        // A travel of the stage's own has ended: nothing is left that would make it a box for fixed parts.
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
    const panes = this.panes
      .filter((p) => p.itemId && p.kind === 'web')
      .map((p) => {
        // A page that is a picture for the glide is hidden: it is given the place it arrives at, once.
        const still = live && this.pictured.has(p.itemId!);
        const rect = live && !still ? this.liveRect(p, stage) : p.rect;
        // No pane has a bar of its own: the page keeps clear of the pane's ring on every side, and in a split of its lip,
        // where the grip and the × stand: never over the page.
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
    const panesKey = JSON.stringify(panes);
    if (panesKey !== this.lastPanes) {
      this.lastPanes = panesKey;
      this.deps.onPanes(panes);
    }
  }

  /**
   * Where a page's left edge is sent while the sidebar travels. A view placed by main shows up to a frame later than
   * the chrome page draws the same place. Behind the sidebar's edge it would cover the sidebar; past it, it leaves a
   * strip of the window's ground, which reads as the sidebar's. So an edge that moves right is sent a frame ahead (from
   * the places of the last two frames) and one that moves left as it is: a late page is then never over the sidebar.
   * A pane whose right edge holds still keeps it there. The last word is always the place itself.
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
      // The next step is guessed from this one: as long when the motion gathers speed, shorter in the same ratio when it
      // slows down (an ease-out's tail), so that the view never runs past where the chrome page will be; and a place sent
      // is never taken back on the way.
      const slowing = before.step > 0 && dx < before.step ? dx / before.step : 1;
      x = Math.max(box.x + dx * slowing, sent ?? -Infinity);
      this.lastSent.set(box.itemId, x);
    } else this.lastSent.delete(box.itemId);
    const sentRight = this.lastSentRight.get(box.itemId);
    if (before && Math.abs(dr) >= 0.25 && Math.abs(dr - dx) >= 1.5) {
      // The right edge is sent a frame ahead both ways: coming in (moving left), a late page would lie over the right
      // sidebar; going (moving right), it would leave a strip of the pane's own white between the page and the sidebar
      // sliding out, where a page a frame early only covers the edge of a sidebar on its way out.
      const slowing = Math.sign(before.stepRight) === Math.sign(dr) && Math.abs(dr) < Math.abs(before.stepRight) ? dr / before.stepRight : 1;
      const ahead = right + dr * slowing;
      toRight = dr < 0 ? Math.min(ahead, sentRight ?? Infinity) : Math.max(ahead, sentRight ?? -Infinity);
      this.lastSentRight.set(box.itemId, toRight);
    } else this.lastSentRight.delete(box.itemId);
    // A box that travels as a whole (both edges by one step) keeps its width ahead too.
    if (before && dx >= 0.25 && Math.abs(dr - dx) < 1.5) toRight = x + box.width;
    if (x === box.x && toRight === right) return box;
    return { ...box, x, width: Math.max(0, toRight - x) };
  }

  private liveRect(pane: Pane, stage: DOMRect): Rect {
    const r = pane.el.getBoundingClientRect();
    return { x: r.left - stage.left, y: r.top - stage.top, width: r.width, height: r.height };
  }

  /** One handle per split; handles are keyed by split id so they survive re-layouts. */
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
      let ratio = 0.5;
      let closing: 'a' | 'b' | null = null;
      const leafIds = (side: 'a' | 'b'): string | null => {
        const node = findNode(this.root!, splitId);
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
        ratio = Math.min(0.88, Math.max(0.12, raw));
        this.liveRoot = setRatioLocal(this.root!, splitId, ratio);
        this.layout();
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        el.classList.remove('active');
        this.panesEl.classList.remove('resizing');
        const toClose = closing;
        setClosing(null);
        this.liveRoot = null;
        if (toClose) {
          const id = leafIds(toClose);
          const index = this.panes.findIndex((p) => p.itemId === id);
          if (index !== -1) {
            this.deps.removePane(index);
            return;
          }
        }
        this.deps.onRatio(splitId, ratio);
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


function describeError(code: number, description: string): string {
  if (description.includes('NAME_NOT_RESOLVED')) return 'The address could not be found. Check the spelling, or try again when you are online.';
  if (description.includes('CONNECTION_REFUSED')) return 'The server refused the connection. If this is a local server, make sure it is running.';
  if (description.includes('INTERNET_DISCONNECTED')) return 'You appear to be offline.';
  if (description.includes('CERT')) return 'The connection is not secure: the site’s certificate could not be verified.';
  if (description.includes('UNSAFE_PORT')) return 'That port is reserved and cannot be browsed.';
  if (description.includes('TIMED_OUT')) return 'The server took too long to respond.';
  return `The page could not be loaded (error ${code}).`;
}

/** The translation a transform holds now (a transition included), in px. */
function translateOf(el: HTMLElement): [number, number] {
  const value = getComputedStyle(el).transform;
  if (!value || value === 'none') return [0, 0];
  const matrix = new DOMMatrixReadOnly(value);
  return [matrix.m41, matrix.m42];
}
