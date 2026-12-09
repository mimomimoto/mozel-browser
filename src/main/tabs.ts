// TabManager: one WebContentsView per web item, created lazily, positioned over the chrome
// page's content area. Wires navigation events into AppState and enforces the policy.

import {
  clipboard,
  Menu,
  MenuItem as MenuItemClass,
  net,
  screen,
  WebContentsView,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type MenuItem,
  type MenuItemConstructorOptions,
  type Rectangle,
  type Session,
  type WebContents,
  type WebFrameMain,
} from 'electron';
import type { PickerAction, SiteInfo, Split, WebItem } from '../shared/ipc.ts';
import { layoutRects, leaves, removeLeaf, type Tree } from '../shared/layout.ts';
import { displayHost, originOf, searchUrl } from '../shared/url.ts';
import { signInRefused } from '../shared/refused.ts';
import { saysWhatItIs, type EngineHints } from '../shared/own-agent.ts';
import { PAGE_SWIPE_ASK, PAGE_SWIPE_SCRIPT, PAGE_SWIPE_WORLD } from '../shared/page-swipe.ts';
import { FOCUSED_LINK_SCRIPT, keyboardOnly } from '../shared/status-link.ts';
import { cancelCoverScript, coverScript, edgeRows, PAINTED_SCRIPT, readEdgeRows, STAGE_PICTURE_WORLD, UNCOVER_SCRIPT, type StagePictureOut } from '../shared/stage-picture.ts';
import { fetchFaviconDataUrl } from './favicon.ts';
import { contextEntry } from './page-agent.ts';
import { bestFrame, hasPlayingVideo, PIP_LEAVE, PIP_LOOK, pipEnter, pipEnterAt, readLook, type FrameLook } from './pip.ts';
import type { PermissionBroker } from './permissions.ts';
import { decideFrameNavigation, decideNavigation, decidePopup } from './policy.ts';
import { forgetMainFrameMethod, mainFrameMethod, ReconnectWatch } from './reconnect.ts';
import { secureWebPreferences } from './security.ts';
import { userAgentsOf } from './sessions.ts';
import type { AppState } from './state.ts';
import type { CueTarget, SwipeCueView } from './swipe-cue.ts';
import { SwipeRun } from './swipe-run.ts';
import { nextZoom } from '../shared/zoom.ts';
import { bandOf, cursorAtEdge, EDGE_DWELL_MS, EDGE_FLING_MS, flungAt, type EdgeMove, type EdgeSide } from '../shared/edge-reach.ts';

const PAGE_BACKGROUND = '#ffffff';
/** How long after a page comes back its frame is looked at (it has drawn by then). */
const RETURN_LOOK_MS = 700;

/** Forced dark: invert the page, then invert media back. Coarse, but works on sites without a dark theme. */
const FORCED_DARK_CSS = `
html { background: #121212 !important; filter: invert(1) hue-rotate(180deg) !important; }
img, video, picture, canvas, iframe, svg image, [style*="background-image"], [style*="background:url"] { filter: invert(1) hue-rotate(180deg) !important; }
`;
const CORNER_RADIUS = 8;
/** The longest the pages on the stage stay after a switch while the page that comes waits for its pane. */
const STAY_MS = 200;
const ERR_ABORTED = -3;
/** A page that gives no answer when asked whether it may be closed (it hangs) is closed after this long. */
const CLOSE_WAIT_MS = 3_000;
/** What the app asked of a page (a load, a reload) is remembered this long: a page that asks to be kept says so within moments. */
const INTENT_MS = 3_000;
/** After "Leave" the page's next "may I stay?" is let past for this long (the same leaving, done again). */
const LET_GO_MS = 5_000;
/** A page that was let past its own question shows where it is going within this long, or it was going nowhere. */
const HOLD_MS = 2_000;
/** Chromium's code for an address whose scheme may not be loaded. */
const ERR_DISALLOWED_URL_SCHEME = -301;
/** A page may open a new tab for this long after someone clicked or typed in it, once per click or key. */
const POPUP_AFTER_INPUT_MS = 5_000;
const POPUPS_PER_INPUT = 1;
/** A page is looked at for a video this long after its media started or stopped (several events come at once). */
const MEDIA_LOOK_MS = 400;
/** How often a tab whose video is in its own window is asked whether it still is (the window's own buttons close it). */
const PIP_WATCH_MS = 800;
/** A playing page under a peek's sheet sends its picture at most this often (30 a second)... */
const FRAME_MS = 33;
/** ...and spends at most a third of main's time on it: the next frame waits this many times what the last one took. */
const FRAME_COST_SHARE = 3;
/** A page with more frames than this is looked at in its first ones only. */
const MAX_FRAMES = 40;
/** Input that counts as "someone asked" (moving the pointer or the wheel does not). */
const USER_INPUT = new Set(['mouseDown', 'mouseUp', 'keyDown', 'rawKeyDown', 'char', 'touchStart', 'touchEnd', 'gestureTap', 'pointerDown', 'pointerUp']);

export interface TabManagerDeps {
  /** Extra URLs tabs may show besides http(s), such as loaded extensions' pages. */
  allowUrl?: (url: string) => boolean;
  /** Zoom (percent) to apply to a host: its remembered zoom or the default. */
  zoomFor?: (host: string) => number;
  /** The user zoomed a page: remember it for the host. */
  onZoomChanged?: (host: string, percent: number) => void;
  state: AppState;
  /** The app is on its way out: a page's view that goes now takes no tab with it. */
  leaving?: () => boolean;
  webSession: Session;
  /** The session an item's view lives in (a memory-only one for private spaces). */
  sessionFor?: (itemId: string) => Session;
  isPrivate?: (itemId: string) => boolean;
  /** A prompt link was followed in a page (shared/prompt-link.ts): it opens a draft, never anything else. */
  onPromptLink?: (url: string) => void;
  broker: PermissionBroker;
  searchTemplate: () => string;
  onStatusUrl: (itemId: string, url: string) => void;
  /**
   * The pointer over this page meant the window's edge (shared/edge-reach.ts): rested in the band
   * beside it, or flung at it. The chrome page brings that side's sidebar out if it is away.
   */
  onEdge?: (itemId: string, side: EdgeSide) => void;
  /** A newer picture of a page that plays a video under a peek's sheet (`pumpFrames`), for the chrome page of its window. */
  onPictureFrame?: (itemId: string, image: string) => void;
  onFocus: (itemId: string) => void;
  pasteTargets: () => Array<{ sessionId: string; title: string }>;
  pasteToTerminal: (sessionId: string, text: string) => void;
  /** The conversation a page's menu offers to send things to (the one beside the page, else the one last in use); null when there is none. */
  agentTarget?: (itemId: string) => { threadId: string; title: string } | null;
  /**
   * The send picker at the pointer (main/send-picker.ts): `at` in the window's points, the act it
   * opens on, whether the menu came by a key, what was selected, and the point of the view the menu was opened at.
   */
  openPicker?: (itemId: string, at: { x: number; y: number }, how: { want: PickerAction; keys: boolean; selection: string; element: { x: number; y: number } | null }) => void;
  onFindResult: (itemId: string, result: { activeMatchOrdinal: number; matches: number; finalUpdate: boolean }) => void;
  history: { visit: (url: string) => void; setTitle: (url: string, title: string) => void };
  /** A site's icon, seen in a tab that is not private (⌘T's rows wear it). */
  siteIcon?: (url: string, icon: string) => void;
  /** `fromItemId`: the tab whose page asked (a link's menu, a selection). The new tab opens in that tab's space. */
  openInNewTab: (url: string, background: boolean, fromItemId?: string) => void;
  /** Open a link as a new pane next to the pane of `itemId`. */
  openLinkBeside?: (itemId: string, url: string) => void;
  /** Hosts the user asked to force dark. */
  isDarkSite?: (host: string) => boolean;
  savePdf?: (itemId: string) => void;
  capturePage?: (itemId: string) => void;
  /** A main-frame navigation started in this webContents (blocked-request counters reset). */
  onMainNavigation?: (webContentsId: number) => void;
  /** Something about a tab's media changed (main/now-playing.ts): it began or stopped sound, played, paused, went to another document. */
  onMedia?: (itemId: string, event: 'started' | 'paused' | 'audible' | 'navigated' | 'title') => void;
  /** Tracker requests blocked on the page shown by this webContents, and whether the site is exempt. */
  blocking?: (webContentsId: number, pageHost: string) => { blocked: number; off: boolean };
  /** A page asks to be kept (beforeunload) while it is being left: the user is asked; true lets it go. */
  askLeave?: (itemId: string) => Promise<boolean>;
  /** A key or the pointer was pressed in a page. */
  onInput?: (kind: 'key' | 'pointer') => void;
  /** What the engine says of its brand and platform, once Mozel's own page has told (shared/own-agent.ts). */
  engineHints?: () => EngineHints | null;
  /** An item's view is gone (closed, put to sleep, made again in another session). */
  onGone?: (itemId: string) => void;
  /** The page closed itself (window.close()): its tab is to go. */
  onSelfClosed?: (itemId: string) => void;
  /** A page came back on screen in a state that shows nothing (out of the window, no size, or a frame of black): what main saw, for the crash log. */
  onBlankReturn?: (details: string) => void;
  /** The page is one on which a provider refuses to sign the user in because of the browser (shared/refused.ts). */
  onSignInRefused?: (itemId: string, url: string) => void;
  /** New tabs a page opens by itself, with no click or key just before. */
  popups?: {
    /** This origin was told it may. */
    allowed: (origin: string, isPrivate: boolean) => boolean;
    /** One was held back: the user is asked. */
    blocked: (itemId: string, origin: string, url: string) => void;
  };
  /** Settings: a video that plays with sound goes into its own window when its tab is left. */
  autoPip?: () => boolean;
  /** A tab's contents were made: extensions are told that there is a tab (main/extension-api.ts). */
  onView?: (itemId: string, contents: WebContents) => void;
  /** What extensions add to the menu of a page (chrome.contextMenus). */
  extensionMenu?: (contents: WebContents, params: ContextMenuParams) => MenuItem[];
  /** The video's window sent the user back to its tab: the tab comes to the front. */
  showItem?: (itemId: string) => void;
  /** Draws the cue of a page swipe over the page the fingers are on (main/swipe-cue.ts). */
  swipeCue?: SwipeCueView;
}

interface NavigationDetails {
  url: string;
  isMainFrame?: boolean;
  isSameDocument?: boolean;
  /** The frame that is to be navigated. */
  frame?: WebFrameMain | null;
  preventDefault: () => void;
}

/**
 * A window's stage: where the pages of the space it shows stand. Each chrome window has one; what
 * its page reports (the stage's box, the panes, an open panel, a drag) is its own.
 */
interface Stage {
  readonly key: string;
  readonly win: BrowserWindow;
  bounds: Rectangle;
  paneBounds: Map<string, Rectangle>;
  /** Web items its page currently gives a pane to (null until its first report). */
  rendererPanes: Set<string> | null;
  panelOpen: boolean;
  dragging: boolean;
  fullscreenItemId: string | null;
  /**
   * Pages stood in for by their pictures while the stage glides: hidden, by item, with the place
   * they had when they were hidden (shown again under a fade only when their place changed).
   */
  pictured: Map<string, { was: Rectangle; look: StagePictureOut }>;
  /** The pictures last handed to the chrome page, until it says which it shows (`hidePictured`). */
  looks: Map<string, StagePictureOut>;
  /** Shows the pictured pages again if the chrome page never does (it always should, when its glide ends). */
  pictureTimer: ReturnType<typeof setTimeout> | null;
  /**
   * Where a peeking sidebar lies over the stage, in window points, or null. A page is a native view
   * drawn over the chrome page, so none may stand there while the sheet is out: one that is not a picture yet (a tab
   * chosen from the sheet, one that could not be captured) waits out of the window, at its own size, for its picture.
   */
  peekHold: Rectangle[];
}

export class TabManager {
  private views = new Map<string, WebContentsView>();
  /** Pages that play a video under a peek's sheet: their frames go on to their pictures (`pumpFrames`). */
  private pumps = new Map<string, { contents: WebContents; next: number }>();
  /** Per page, what the edge watch knows of the pointer over it (`edgeWatch`). */
  private edges = new Map<string, { moves: EdgeMove[]; held: boolean; dwell: NodeJS.Timeout | null; dwellSide: EdgeSide | null }>();
  /**
   * Views made for a page that has not arrived yet (no document of their own): they stay out of the window until the page
   * commits. A view that has drawn nothing does not show the chrome under it as the chrome draws it (the bare desktop
   * shows there, lighter or paler than the glass around it); out of the window, the stage's own glass stands there until
   * the page comes.
   */
  private readonly unborn = new Set<string>();
  /**
   * A switch to a page whose pane the chrome has not reported yet (another tab, a split, a single page after a split): the
   * pages that stood on the stage stay until it is placed, at most `STAY_MS`. Hidden at once, nothing would stand there
   * for one or two frames, and the stage's solid ground would show: a black frame by night, a white one by day, at every
   * switch of tabs.
   */
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private holdUntil = 0;
  private stages = new Map<string, Stage>();
  /** The window each view stands in (one not popped out): the one that shows its space, or the last one that did. */
  private hosts = new Map<string, BrowserWindow>();
  /** Items shown in reader view: their native view stays hidden under the reader DOM. */
  private readers = new Set<string>();
  private thumbs = new Map<string, { image: string; at: number }>();
  private lastShownAt = new Map<string, number>();
  /** Pages the pointer has moved over since they came into view (what a status line may name; see `update-target-url`). */
  private pointerOn = new Set<string>();
  /** What the line at the foot of the sidebar says for a tab, as the app was last told. */
  private named = new Map<string, string>();
  /** Items shown in their own window; their view lives in that window's contentView. */
  private popped = new Map<string, BrowserWindow>();
  /**
   * Tabs that were asked to close and wait for their page's answer. `asked`: the page did
   * answer, by putting the question to the user, so the wait for a page that hangs is over.
   * `leave`: the user lets it go (the wait begins again, for the unload). `stay`: the user
   * keeps the page.
   */
  private closing = new Map<string, { promise: Promise<boolean>; asked: () => void; leave: () => void; stay: () => void; go: () => void }>();
  /**
   * Leaving a page that asks to be kept. Chromium wants the answer to "may this page go?" at
   * once (`will-prevent-unload` cannot wait), and Mozel's question is a card that is answered
   * later. So the page stays for now, and the leaving is done again once the user says "Leave":
   * - what the app itself started (a load, a reload, a step in the history, a close) is kept
   *   here (`intents`, `closing`) and repeated;
   * - what the page started (a link, a script, a form) is let past the page's question and held
   *   where the navigation shows itself (`will-frame-navigate`, which names where it goes), and
   *   is loaded from there.
   * On Electron 45.3.1, a link, location.assign, location.href, location.reload(), a
   * form (get and post), history.back() and go(), window.open(…, '_self'), a timer, a frame
   * that navigates the top and a frame that is navigated all show themselves there after the
   * page's question, and the page is whole when they are held. Two things differ from a
   * browser: a form that posts is loaded again as a plain visit, and a page that closes itself
   * (window.close()) while it asks to be kept is let go.
   */
  private intents = new Map<string, { again: () => void; timer: ReturnType<typeof setTimeout> }>();
  /** Tabs the user let go: their page's next "may I stay?" is let past. */
  private letGo = new Map<string, ReturnType<typeof setTimeout>>();
  /** When the user last clicked or typed in each tab's page, from the input Chromium hands main (none a page makes up). */
  private inputAt = new Map<string, number>();
  /** Tabs whose page was let past its question so that its navigation shows itself: until when it is held there. */
  private heldUntil = new Map<string, number>();
  /** Tabs with "Leave this page?" up: the page stays until it is answered, and is not asked about twice. */
  private leaveAsked = new Set<string>();
  /** webContents id → key of the forced-dark stylesheet currently inserted. */
  private darkKeys = new Map<number, string>();
  /** Tabs whose video is in its own window: the frame the video lives in, and whether it went there by itself (the tab was left). */
  private pips = new Map<string, { frame: WebFrameMain; auto: boolean }>();
  private pipTimer: ReturnType<typeof setInterval> | null = null;
  private mediaTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The tabs that were on screen when visibility was last worked out. */
  private inSight = new Set<string>();
  /** Pages that failed for want of a network: loaded again once it is back (main/reconnect.ts). */
  private readonly reconnect = new ReconnectWatch({
    isOnline: () => net.isOnline(),
    standing: (itemId, url) => {
      const item = this.deps.state.getItem(itemId);
      if (item?.kind !== 'web' || !this.views.has(itemId)) return 'past';
      if (item.loading) return 'loading';
      return item.error?.url === url ? 'failed' : 'past';
    },
    isShown: (itemId) => this.shownNow(itemId),
    retry: (itemId) => this.reload(itemId),
  });

  private readonly deps: TabManagerDeps;

  constructor(deps: TabManagerDeps) {
    this.deps = deps;
  }

  // ----- stages: one a window ---------------------------------------------------

  /** A chrome window opened: the pages of the space it shows will stand in it. */
  addStage(key: string, win: BrowserWindow): void {
    this.stages.set(key, { key, win, bounds: { x: 0, y: 0, width: 0, height: 0 }, paneBounds: new Map(), rendererPanes: null, panelOpen: false, dragging: false, fullscreenItemId: null, pictured: new Map(), looks: new Map(), pictureTimer: null, peekHold: [] });
  }

  /** A chrome window closes: its pages leave it (they live on, out of sight, until their space is shown again or goes). */
  removeStage(key: string): void {
    const stage = this.stages.get(key);
    if (!stage) return;
    this.stages.delete(key);
    for (const [itemId, view] of this.views) {
      if (this.hosts.get(itemId) !== stage.win) continue;
      this.hosts.delete(itemId);
      view.setVisible(false);
      if (!stage.win.isDestroyed()) stage.win.contentView.removeChildView(view);
      this.pointerOn.delete(itemId);
      this.named.delete(itemId);
    }
  }

  /** The stage of the window in use (whose page asked, or the one in front). */
  private stageHere(): Stage | undefined {
    const key = this.deps.state.windowHere();
    return this.stages.get(key) ?? [...this.stages.values()].at(-1);
  }

  /**
   * The pointer over a page, read for the window's edge: resting a moment in the band beside an edge,
   * or flung at it and gone past the page's edge, it brings that side's sidebar out, as the chrome page's own strip at the
   * edge does. Never while a button is held (a selection dragged to the edge), nor for a page in full screen.
   */
  private edgeWatch(itemId: string, mouse: Electron.MouseInputEvent): void {
    // Cheap at every move (the window that holds the view, its bounds); the stage is looked up only when it is said.
    const win = this.hosts.get(itemId);
    const view = this.views.get(itemId);
    if (!win || !view || win.isDestroyed()) return;
    const box = view.getBounds();
    // A page out of the window (a picture stands in its pane) is not under the pointer.
    if (box.x + box.width <= 0) return;
    let edge = this.edges.get(itemId);
    if (!edge) this.edges.set(itemId, (edge = { moves: [], held: false, dwell: null, dwellSide: null }));
    const state = edge;
    const stop = (): void => {
      if (state.dwell) clearTimeout(state.dwell);
      state.dwell = null;
      state.dwellSide = null;
    };
    const held = (mouse.modifiers ?? []).some((one) => /buttondown$/i.test(one));
    // Not for a page in full screen (its view is the whole window), nor for one whose window shows another space now.
    const say = (side: EdgeSide): void => {
      const stage = this.stageOf(itemId);
      if (stage && stage.win === win && stage.fullscreenItemId === null) this.deps.onEdge?.(itemId, side);
    };
    if (mouse.type === 'mouseDown') {
      state.held = true;
      state.moves = [];
      return stop();
    }
    if (mouse.type === 'mouseUp') {
      state.held = false;
      return;
    }
    const width = win.getContentBounds().width;
    if (mouse.type === 'mouseMove') {
      if (state.held || held) {
        state.moves = [];
        return stop();
      }
      const now = Date.now();
      state.moves.push({ t: now, x: box.x + mouse.x });
      while (state.moves.length > 2 && now - state.moves[0]!.t > EDGE_FLING_MS * 2) state.moves.shift();
      const side = bandOf(box.x + mouse.x, width);
      if (side === null) return stop();
      if (state.dwellSide === side) return;
      stop();
      state.dwellSide = side;
      state.dwell = setTimeout(() => {
        state.dwell = null;
        state.dwellSide = null;
        const last = state.moves.at(-1);
        if (!state.held && last && bandOf(last.x, width) === side && !win.isDestroyed()) say(side);
      }, EDGE_DWELL_MS);
      return;
    }
    if (mouse.type !== 'mouseLeave') return;
    stop();
    const moves = state.moves;
    state.moves = [];
    const last = moves.at(-1);
    if (state.held || !last || Date.now() - last.t > EDGE_FLING_MS) return;
    const toward = flungAt(moves, width);
    if (toward === null) return;
    // Flung at the edge and gone off the page: where the pointer is now says whether it reached it (the gap beside the
    // stage, or past an edge that is the display's own), read again while it may still be on its way.
    const look = (tries: number): void => {
      if (win.isDestroyed()) return;
      const content = win.getContentBounds();
      const display = screen.getDisplayMatching(content).bounds;
      const at = screen.getCursorScreenPoint();
      const inRows = at.y >= content.y && at.y <= content.y + content.height;
      const side = inRows ? cursorAtEdge(at.x - content.x, content.width, { left: content.x <= display.x, right: content.x + content.width >= display.x + display.width }) : null;
      if (side === toward) say(side);
      else if (tries > 0) setTimeout(() => look(tries - 1), 40);
    };
    look(2);
  }

  /** The stage of the window that shows the item's space, if one does. */
  private stageOf(itemId: string): Stage | undefined {
    const space = this.deps.state.spaceOfItem(itemId);
    const key = space ? this.deps.state.windowShowing(space.id) : null;
    return key ? this.stages.get(key) : undefined;
  }

  /** Puts a view into a window (out of the one it stood in: a view stands in one window at a time). */
  private host(itemId: string, view: WebContentsView, win: BrowserWindow): void {
    if (this.hosts.get(itemId) === win) return;
    const was = this.hosts.get(itemId);
    if (was && !was.isDestroyed()) was.contentView.removeChildView(view);
    win.contentView.addChildView(view);
    this.hosts.set(itemId, win);
  }

  /** Takes a view out of the window it stands in. */
  private unhost(itemId: string, view: WebContentsView): void {
    const was = this.hosts.get(itemId);
    this.hosts.delete(itemId);
    if (was && !was.isDestroyed()) was.contentView.removeChildView(view);
  }

  // ----- lookup -----------------------------------------------------------------

  itemIdFor(contents: WebContents): string | null {
    for (const [itemId, view] of this.views) if (view.webContents.id === contents.id) return itemId;
    return null;
  }

  contentsFor(itemId: string): WebContents | null {
    return this.views.get(itemId)?.webContents ?? null;
  }

  /**
   * The window and the view that show a tab's page in a window's stage (not one popped out into a window of its own):
   * what an agent's layer stands over (main/agent-layer.ts). Null where there is none.
   */
  pageView(itemId: string): { win: BrowserWindow; page: WebContentsView } | null {
    const page = this.views.get(itemId);
    const win = this.hosts.get(itemId);
    if (!page || !win || win.isDestroyed() || this.popped.has(itemId) || this.readers.has(itemId)) return null;
    return { win, page };
  }

  /** The web pages on screen in the main window now, each with where its view stands (for the sidebar's mirror, main/page-mirror.ts). */
  shown(): Array<{ itemId: string; contents: WebContents; bounds: Rectangle }> {
    const out: Array<{ itemId: string; contents: WebContents; bounds: Rectangle }> = [];
    for (const [itemId, view] of this.views) {
      if (this.popped.has(itemId) || view.webContents.isDestroyed() || !view.getVisible()) continue;
      const bounds = view.getBounds();
      if (bounds.width > 0 && bounds.height > 0) out.push({ itemId, contents: view.webContents, bounds });
    }
    return out;
  }

  /** The window that shows the item's page: its own when it stands in one, else the chrome window of its space (or the one in use). */
  windowOf(itemId: string): BrowserWindow | null {
    const win = this.popped.get(itemId);
    if (win && !win.isDestroyed()) return win;
    return (this.stageOf(itemId) ?? this.stageHere())?.win ?? null;
  }

  /** The window of its own a tab stands in (a pop-out, a little window), or null. */
  poppedWindow(itemId: string): BrowserWindow | null {
    const win = this.popped.get(itemId);
    return win && !win.isDestroyed() ? win : null;
  }

  /** Where the cue of a swipe over this tab's page stands: in the window that shows it, over its view. */
  private cueTarget(itemId: string): CueTarget | null {
    const view = this.views.get(itemId);
    const win = this.popped.get(itemId) ?? this.hosts.get(itemId);
    return view && win && !win.isDestroyed() ? { win, page: view } : null;
  }

  /** The contents of every tab that has any (a tab that sleeps has none). */
  allContents(): WebContents[] {
    return [...this.views.values()].map((view) => view.webContents);
  }

  activeContents(): WebContents | null {
    const active = this.deps.state.getActiveItem();
    return active?.kind === 'web' ? this.contentsFor(active.id) : null;
  }

  // ----- lifecycle --------------------------------------------------------------

  private ensureView(itemId: string): WebContentsView | null {
    const item = this.deps.state.getItem(itemId);
    if (!item || item.kind !== 'web') return null;
    let view = this.views.get(itemId);
    if (!view) {
      view = new WebContentsView({ webPreferences: secureWebPreferences({ session: this.sessionFor(itemId) }) });
      this.register(itemId, view);
    }
    return view;
  }

  private register(itemId: string, view: WebContentsView): void {
    // Zoom is per pane: Chromium's default shares one level per origin, so ⌘+ in one pane of a split would scale
    // every pane on the same site. Site memory (applySiteZoom) still seeds each pane when it lands on a host.
    view.webContents.setZoomMode('isolated');
    // A trackpad pinch magnifies the page as Chrome's does (visual zoom, up to 3x); Electron turns it off by default.
    // The limits belong to the contents: they hold through navigations to other sites, reloads and a crashed renderer.
    // ⌘+ / ⌘− stay the page zoom.
    void view.webContents.setVisualZoomLevelLimits(1, 3).catch(() => undefined);
    view.setBackgroundColor(PAGE_BACKGROUND);
    view.setBorderRadius(CORNER_RADIUS);
    view.setVisible(false);
    this.deps.onView?.(itemId, view.webContents);
    const stage = this.stageOf(itemId) ?? this.stageHere();
    view.setBounds(stage?.bounds ?? { x: 0, y: 0, width: 0, height: 0 });
    if (stage) this.host(itemId, view, stage.win);
    this.views.set(itemId, view);
    this.wire(itemId, view.webContents);
    if (view.webContents.getURL() === '') {
      this.unborn.add(itemId);
      const born = (): void => {
        if (!this.unborn.delete(itemId) || this.views.get(itemId) !== view) return;
        this.syncVisibility();
      };
      const contents = view.webContents;
      contents.once('did-navigate', born);
      contents.once('did-stop-loading', born);
      contents.once('did-fail-load', born);
      contents.once('render-process-gone', born);
      contents.once('destroyed', () => this.unborn.delete(itemId));
    }
    // A page that closes itself (window.close(), which Electron lets any page do) takes its tab
    // with it. Its view has nothing left to show: kept, the tab would stay in the list for good,
    // and every look at its view would fail. (Not when the app took the view away, asked the
    // page to go, or is on its way out itself.)
    view.webContents.once('destroyed', () => {
      if (this.views.get(itemId) !== view || this.closing.has(itemId) || this.deps.leaving?.() === true) return;
      this.deps.onSelfClosed?.(itemId);
    });
  }

  /** What a tab may be told to load: web addresses, an empty page, and the pages of loaded extensions. */
  private mayLoad(url: string): boolean {
    return decideNavigation(url).action === 'allow' || Boolean(this.deps.allowUrl?.(url));
  }

  /**
   * Every load the app itself starts comes through here, whoever asked (the address field, a
   * favorite, a saved split, a tab restored from the state file or from an imported one): an
   * address the policy refuses is shown as an error and never reaches a web view.
   */
  navigate(itemId: string, url: string): void {
    if (!this.mayLoad(url)) {
      const item = this.deps.state.getItem(itemId);
      if (item?.kind === 'web' && (item.error?.code !== ERR_DISALLOWED_URL_SCHEME || item.url !== url)) {
        this.deps.state.updateItem<WebItem>(itemId, { url, loading: false, crashed: false, asleep: false, title: item.title || displayHost(url), error: { code: ERR_DISALLOWED_URL_SCHEME, description: 'This address cannot be opened in a tab', url } });
      }
      return;
    }
    const view = this.ensureView(itemId);
    if (!view) return;
    this.deps.state.updateItem<WebItem>(itemId, { url, crashed: false, error: null, asleep: false });
    this.intend(itemId, () => this.navigate(itemId, url));
    void view.webContents.loadURL(url).catch(() => {
      /* did-fail-load reports the failure */
    });
    this.syncVisibility();
  }

  /**
   * A load an agent asks for in a tab lent to it (main/agent-browser.ts): the app's own, as a load from the address
   * field is, so that a page that asks to be kept asks the user, and the load is made again on "Leave". Without the
   * intent the page would be let past its question (it is held only where a navigation of its own shows itself), and
   * the user's unsaved words would go in silence.
   */
  loadLent(itemId: string, url: string): Promise<void> {
    const contents = this.views.get(itemId)?.webContents;
    if (!contents) return Promise.reject(new Error('The tab is gone.'));
    this.intend(itemId, () => this.navigate(itemId, url));
    return contents.loadURL(url);
  }

  /** "Leave this page?" is up for this tab. */
  askingToLeave(itemId: string): boolean {
    return this.leaveAsked.has(itemId);
  }

  /**
   * When the user last clicked or typed in the page of `itemId` (a frame of another site in it too); 0 when never.
   * Only real input counts: main hears it before the page does, and nothing a page's script makes up reaches it.
   */
  lastInput(itemId: string): number {
    return this.inputAt.get(itemId) ?? 0;
  }

  /** The app itself is about to take the page of `itemId` elsewhere; `again` does the same once more (see `intents`). */
  private intend(itemId: string, again: () => void): void {
    clearTimeout(this.intents.get(itemId)?.timer);
    this.intents.set(itemId, { again, timer: setTimeout(() => this.intents.delete(itemId), INTENT_MS) });
  }

  /** The user said "Leave": the page's next "may I stay?" is let past. */
  private release(itemId: string): void {
    clearTimeout(this.letGo.get(itemId));
    this.letGo.set(itemId, setTimeout(() => this.letGo.delete(itemId), LET_GO_MS));
  }

  /** Puts "Leave this page?" and hands the answer on; a tab that went away meanwhile stays where it is. */
  private askToLeave(itemId: string, then: (leave: boolean) => void): void {
    const ask = this.deps.askLeave;
    if (!ask) return then(true);
    this.leaveAsked.add(itemId);
    void ask(itemId).then(
      (leave) => {
        this.leaveAsked.delete(itemId);
        then(leave && this.views.has(itemId));
      },
      () => {
        this.leaveAsked.delete(itemId);
        then(false);
      },
    );
  }

  /**
   * A page that asks to be kept is on its way out by its own doing and was let past its
   * question (see `intents`): it is held here, where it says where it is going, and the user is
   * asked. True when it was held; an address the policy refuses goes nowhere and needs no question.
   */
  private holdLeaving(itemId: string, contents: WebContents, details: NavigationDetails): boolean {
    if (details.isSameDocument) return false;
    const main = details.isMainFrame !== false;
    if (!this.deps.allowUrl?.(details.url) && (main ? decideNavigation(details.url, contents.getURL()).action !== 'allow' : decideFrameNavigation(details.url) !== 'allow')) return false;
    details.preventDefault();
    const { url, frame } = details;
    this.askToLeave(itemId, (leave) => {
      if (!leave || contents.isDestroyed()) return;
      this.release(itemId);
      if (main) this.navigate(itemId, url);
      else if (frame && !frame.isDestroyed()) void frame.executeJavaScript(`location.assign(${JSON.stringify(url)})`, true).catch(() => undefined);
    });
    return true;
  }

  /** Loads a restored item's address into a view that has shown nothing yet (a pop-out of a tab that was never opened). */
  private loadIfEmpty(view: WebContentsView, url: string): void {
    if (url && !view.webContents.getURL() && this.mayLoad(url)) void view.webContents.loadURL(url).catch(() => undefined);
  }

  /** A window of its own for web views. Its own page stays empty, goes nowhere and opens nothing. */
  private hostWindow(options: BrowserWindowConstructorOptions, session: Session): BrowserWindow {
    const win = new BrowserWindow({ ...options, webPreferences: secureWebPreferences({ session }) });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    void win.loadURL('about:blank'); // the view covers it
    return win;
  }

  /** A window that holds one page says whose page it is: the title alone is the page's to choose. */
  private popoutTitle(itemId: string, pageTitle: string): string {
    const item = this.deps.state.getItem(itemId);
    const named = (item?.kind === 'web' && item.customTitle) || pageTitle || 'Mozel';
    const host = item?.kind === 'web' && item.url ? displayHost(this.contentsFor(itemId)?.getURL() || item.url) : '';
    return host ? `${host} · ${named}` : named;
  }

  /**
   * A tab is about to be closed because the user asked: its page is asked first whether it may
   * go (its `beforeunload`). Most pages say nothing and their view is gone at once. A page with
   * unsaved changes makes Chromium ask (`will-prevent-unload`, below), and the user answers.
   * Resolves true when the page is gone or there was nobody to ask, false when the user stays.
   */
  requestClose(itemId: string): Promise<boolean> {
    const pending = this.closing.get(itemId);
    if (pending) return pending.promise;
    const contents = this.views.get(itemId)?.webContents;
    // Nothing is loaded there (a tab asleep or never shown, a page that crashed): nobody to ask.
    if (!contents || contents.isDestroyed() || contents.isCrashed() || contents.getURL() === '') return Promise.resolve(true);
    let settle: (gone: boolean) => void = () => undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const promise = new Promise<boolean>((resolve) => {
      const onGone = (): void => settle(true);
      timer = setTimeout(() => settle(true), CLOSE_WAIT_MS);
      settle = (gone) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        contents.off('destroyed', onGone);
        this.closing.delete(itemId);
        resolve(gone);
      };
      contents.once('destroyed', onGone);
    });
    this.closing.set(itemId, {
      promise,
      asked: () => clearTimeout(timer),
      leave: () => {
        clearTimeout(timer);
        timer = setTimeout(() => settle(true), CLOSE_WAIT_MS);
      },
      stay: () => settle(false),
      // The user lets it go: whoever asked for the close takes the view away (no second question).
      go: () => settle(true),
    });
    contents.close({ waitForBeforeUnload: true });
    return promise;
  }

  destroy(itemId: string): void {
    const popped = this.popped.get(itemId);
    if (popped) {
      this.popped.delete(itemId);
      if (!popped.isDestroyed()) popped.close();
    }
    const view = this.views.get(itemId);
    if (!view) return;
    this.views.delete(itemId);
    this.pointerOn.delete(itemId);
    this.named.delete(itemId);
    this.inputAt.delete(itemId);
    for (const stage of this.stages.values()) stage.paneBounds.delete(itemId);
    this.deps.broker.dismissForItem(itemId);
    clearTimeout(this.intents.get(itemId)?.timer);
    clearTimeout(this.letGo.get(itemId));
    this.intents.delete(itemId);
    this.letGo.delete(itemId);
    this.heldUntil.delete(itemId);
    this.leaveAsked.delete(itemId);
    this.pips.delete(itemId);
    this.stopFrames(itemId);
    clearTimeout(this.mediaTimers.get(itemId));
    this.mediaTimers.delete(itemId);
    this.deps.onGone?.(itemId);
    for (const stage of this.stages.values()) if (stage.fullscreenItemId === itemId) stage.fullscreenItemId = null;
    this.unhost(itemId, view);
    // A page that was asked and let go (requestClose) has closed itself already: its view then has no contents left.
    const contents = view.webContents as WebContents | undefined;
    if (contents && !contents.isDestroyed()) contents.close();
  }

  /** Called after every state change: lazily restores views and syncs visibility. */
  onStateChanged(): void {
    // A tab that was moved across the edge of a private space belongs to the session of where
    // it is now: its view is made again there (the page loads anew; nothing of the other side,
    // no cookie and no login, comes along).
    for (const [itemId, view] of [...this.views]) {
      if (!this.deps.state.getItem(itemId) || view.webContents.session === this.sessionFor(itemId)) continue;
      this.destroy(itemId);
      this.deps.state.updateItem<WebItem>(itemId, { loading: false, audible: false, video: false, pip: false, canGoBack: false, canGoForward: false, poppedOut: false });
    }
    for (const stage of this.stages.values()) {
      for (const itemId of this.visibleIn(stage)) {
        const item = this.deps.state.getItem(itemId);
        if (item?.kind === 'web' && item.url !== '' && !this.views.has(item.id)) this.navigate(item.id, item.url);
      }
    }
    this.syncVisibility();
  }

  /** Items whose web view should be on screen in a window: every pane of the layout of its space, or the active item. */
  private visibleIn(stage: Stage): string[] {
    const spaceId = this.deps.state.spaceShownIn(stage.key);
    const space = spaceId ? this.deps.state.getSpace(spaceId) : undefined;
    if (!space) return [];
    if (space.layout) {
      const ids = [...space.layout.itemIds];
      const reported = stage.rendererPanes;
      if (!reported) return ids;
      // Non-web items never get a pane rectangle; only filter the web ones the renderer hid.
      return ids.filter((id) => this.deps.state.getItem(id)?.kind !== 'web' || reported.has(id));
    }
    return space.activeItemId ? [space.activeItemId] : [];
  }

  /** Whether the user can see a tab now: in front (or in the split) of a window that is shown, or in a window of its own. */
  private shownNow(itemId: string): boolean {
    const own = this.popped.get(itemId);
    if (own) return !own.isDestroyed() && own.isVisible() && !own.isMinimized();
    for (const stage of this.stages.values()) {
      if (stage.win.isDestroyed() || !stage.win.isVisible() || stage.win.isMinimized()) continue;
      if (this.wantedIn(stage).includes(itemId)) return true;
    }
    return false;
  }

  /** What the stage is to show by the state alone: the split's panes, or the item in front (not yet filtered by the chrome's report). */
  private wantedIn(stage: Stage): string[] {
    const spaceId = this.deps.state.spaceShownIn(stage.key);
    const space = spaceId ? this.deps.state.getSpace(spaceId) : undefined;
    if (!space) return [];
    if (space.layout) return [...space.layout.itemIds];
    return space.activeItemId ? [space.activeItemId] : [];
  }

  /** The views that stand in this window's stage (not those popped out). */
  private viewsIn(stage: Stage): Array<[string, WebContentsView]> {
    return [...this.views].filter(([itemId]) => !this.popped.has(itemId) && this.hosts.get(itemId) === stage.win);
  }

  /**
   * Gives a page of the stage its place: its pane's, or the stage's. A page that is a picture stays out of the window until
   * the glide or the peek has ended; one whose place lies under a peeking sidebar's sheet waits out of the window at
   * that place's size, drawing on, so that it can be pictured; never resized for it.
   */
  private place(stage: Stage, itemId: string, view: WebContentsView): void {
    if (stage.pictured.has(itemId)) return;
    const to = stage.paneBounds.get(itemId) ?? stage.bounds;
    view.setBounds(underPeek(stage, to) ? asideOf(to) : to);
  }

  /** The sheets of peeking sidebars lie over the stage here (window points), or none any longer: see `Stage.peekHold`. */
  setPeekHold(rects: Rectangle[]): void {
    const stage = this.stageHere();
    if (!stage) return;
    stage.peekHold = rects;
    if (stage.fullscreenItemId) return;
    for (const [itemId, view] of this.viewsIn(stage)) this.place(stage, itemId, view);
  }

  // ----- layout -----------------------------------------------------------------

  /** The stage's box in the window in use (its page reported it). */
  setBounds(bounds: Rectangle): void {
    const stage = this.stageHere();
    if (!stage) return;
    stage.bounds = bounds;
    if (stage.fullscreenItemId) return;
    // A page that is a picture for a glide stays out of the window until the glide has ended.
    for (const [itemId, view] of this.viewsIn(stage)) this.place(stage, itemId, view);
  }

  /** The stage's box in the window in use, in window points, as its page last reported it (null before the first report). */
  stageBox(): Rectangle | null {
    const bounds = this.stageHere()?.bounds;
    return bounds && bounds.width > 0 && bounds.height > 0 ? { ...bounds } : null;
  }

  // ----- pop-out windows -------------------------------------------------------------

  /**
   * Moves the item's view into `win`, filling it below `top` pixels (the little window's strip).
   * The view counts as popped out; closing the window or `popin` brings it back.
   */
  popoutInto(itemId: string, win: BrowserWindow, top: number): boolean {
    if (this.popped.has(itemId)) return false;
    const item = this.deps.state.getItem(itemId);
    const view = item?.kind === 'web' ? this.ensureView(itemId) : null;
    if (!view || item?.kind !== 'web') return false;
    this.loadIfEmpty(view, item.url);
    this.unhost(itemId, view);
    win.contentView.addChildView(view);
    view.setBorderRadius(0);
    const fit = () => {
      const [width, height] = win.getContentSize();
      view.setBounds({ x: 0, y: top, width: width ?? 0, height: Math.max(0, (height ?? 0) - top) });
    };
    fit();
    view.setVisible(true);
    win.on('resize', fit);
    win.on('closed', () => {
      if (this.popped.get(itemId) === win) this.popin(itemId, false);
    });
    this.popped.set(itemId, win);
    this.deps.state.updateItem<WebItem>(itemId, { poppedOut: true });
    this.syncVisibility();
    return true;
  }

  /** Moves the item's view into a plain window of its own (a second monitor, a reference page). */
  popout(itemId: string): void {
    if (this.popped.has(itemId)) {
      this.popped.get(itemId)?.focus();
      return;
    }
    const item = this.deps.state.getItem(itemId);
    const view = item?.kind === 'web' ? this.ensureView(itemId) : null;
    if (!view || item?.kind !== 'web') return;
    this.loadIfEmpty(view, item.url);
    const win = this.hostWindow({ width: 960, height: 720, minWidth: 320, minHeight: 240, title: this.popoutTitle(itemId, item.title), backgroundColor: PAGE_BACKGROUND }, this.sessionFor(itemId));
    this.unhost(itemId, view);
    win.contentView.addChildView(view);
    view.setBorderRadius(0);
    const fit = () => {
      const [width, height] = win.getContentSize();
      view.setBounds({ x: 0, y: 0, width: width ?? 0, height: height ?? 0 });
    };
    fit();
    view.setVisible(true);
    win.on('resize', fit);
    win.on('closed', () => {
      if (this.popped.get(itemId) === win) this.popin(itemId, false);
    });
    this.popped.set(itemId, win);
    this.deps.state.updateItem<WebItem>(itemId, { poppedOut: true });
    this.syncVisibility();
  }

  /**
   * Moves every web pane of a split into one window of its own, laid out by the split's tree
   * (terminal and editor panes live in the chrome page and stay behind). Closing the window
   * brings the views back. Returns how many panes moved.
   */
  popoutSplit(split: Split): number {
    let tree: Tree<string> | null = split.root;
    for (const itemId of split.itemIds) {
      const item = this.deps.state.getItem(itemId);
      if (item?.kind !== 'web' || this.popped.has(itemId)) tree = tree ? removeLeaf(tree, itemId) : null;
    }
    if (!tree) return 0;
    const ids = leaves(tree);
    const views = new Map<string, WebContentsView>();
    for (const itemId of ids) {
      const item = this.deps.state.getItem(itemId);
      if (item?.kind !== 'web') continue;
      const view = this.ensureView(itemId);
      if (!view) continue;
      this.loadIfEmpty(view, item.url);
      views.set(itemId, view);
    }
    if (views.size === 0) return 0;
    const win = this.hostWindow(
      { width: Math.min(1400, 640 * Math.min(ids.length, 2) + 40), height: 800, minWidth: 480, minHeight: 320, title: split.name || 'Mozel', backgroundColor: '#000000' },
      this.sessionFor([...views.keys()][0]!),
    );
    for (const [itemId, view] of views) {
      this.unhost(itemId, view);
      win.contentView.addChildView(view);
      view.setBorderRadius(CORNER_RADIUS);
      view.setVisible(true);
      this.popped.set(itemId, win);
      this.deps.state.updateItem<WebItem>(itemId, { poppedOut: true });
    }
    const webTree = tree;
    const fit = () => {
      const [width = 0, height = 0] = win.getContentSize();
      const gap = 8;
      const { panes } = layoutRects(webTree, { x: gap, y: gap, width: Math.max(0, width - gap * 2), height: Math.max(0, height - gap * 2) }, gap);
      for (const pane of panes) views.get(pane.value)?.setBounds({ x: Math.round(pane.rect.x), y: Math.round(pane.rect.y), width: Math.round(pane.rect.width), height: Math.round(pane.rect.height) });
    };
    fit();
    win.on('resize', fit);
    win.on('closed', () => {
      for (const itemId of ids) if (this.popped.get(itemId) === win) this.popin(itemId, false);
    });
    this.syncVisibility();
    return views.size;
  }

  /** Brings the view back into the chrome window of its space (and closes the pop-out unless it is already gone). */
  popin(itemId: string, closeWindow = true): void {
    const win = this.popped.get(itemId);
    if (!win) return;
    this.popped.delete(itemId);
    const view = this.views.get(itemId);
    const stage = this.stageOf(itemId) ?? this.stageHere();
    if (view && !view.webContents.isDestroyed()) {
      if (!win.isDestroyed()) win.contentView.removeChildView(view);
      this.hosts.delete(itemId);
      if (stage) this.host(itemId, view, stage.win);
      view.setBorderRadius(CORNER_RADIUS);
      if (stage) this.place(stage, itemId, view);
    }
    if (closeWindow && !win.isDestroyed()) win.close();
    if (this.deps.state.getItem(itemId)) this.deps.state.updateItem<WebItem>(itemId, { poppedOut: false });
    this.syncVisibility();
    if (stage && !stage.win.isDestroyed()) stage.win.focus();
  }

  isPoppedOut(itemId: string): boolean {
    return this.popped.has(itemId);
  }

  /** Per-item rectangles from the pane layout of the window in use (split view). */
  setPanes(panes: Array<{ itemId: string } & Rectangle>): void {
    const stage = this.stageHere();
    if (!stage) return;
    stage.paneBounds.clear();
    for (const pane of panes) stage.paneBounds.set(pane.itemId, { x: pane.x, y: pane.y, width: pane.width, height: pane.height });
    stage.rendererPanes = new Set(panes.map((p) => p.itemId));
    if (stage.fullscreenItemId) return;
    for (const [itemId, view] of this.viewsIn(stage)) this.place(stage, itemId, view);
    // In focus mode the renderer reports one pane of the layout: the others must hide, not fall back
    // to the whole content area.
    this.onStateChanged();
  }

  setPanel(open: boolean): void {
    const stage = this.stageHere();
    if (!stage) return;
    stage.panelOpen = open;
    this.syncVisibility();
  }

  /**
   * Pictures of the pages on the stage of the window in use, as they stand now: what the chrome page
   * shows in their panes while the stage glides. Each with its size in points and how it stands in a pane of another width
   * (`readEdges`). A page that is already a picture, out of sight or cannot be captured within 250 ms has none (it follows
   * its pane as before). Nothing moves here: the chrome page puts the pictures in first (`hidePictured`).
   */
  async pictures(options: { itemIds?: readonly string[] | undefined; peek?: boolean | undefined } = {}): Promise<StagePictureOut[]> {
    const stage = this.stageHere();
    if (!stage || stage.fullscreenItemId || stage.panelOpen || stage.dragging) return [];
    // A page that plays a video stays itself: as a picture its video would stand still for the whole glide and then
    // jump; it follows its pane frame by frame instead, playing. Not under a peek's sheet: a live page there would
    // stand over the sheet (a native view is drawn over the chrome page), so it is a picture too while the sheet is
    // out, its sound playing on.
    const playing = (itemId: string): boolean => {
      if (options.peek) return false;
      const item = this.deps.state.getItem(itemId);
      return item?.kind === 'web' && item.video === true;
    };
    const asked = options.itemIds ? new Set(options.itemIds) : null;
    // For a peek a page that is a picture already is taken again: the chrome page may have let its picture go (another tab
    // came into its pane and went), and out of the window it draws on.
    const shown = this.viewsIn(stage).filter(([itemId, view]) => (!asked || asked.has(itemId)) && view.getVisible() && (options.peek || !stage.pictured.has(itemId)) && !view.webContents.isDestroyed() && !playing(itemId));
    const taken = await Promise.all(
      shown.map(async ([itemId, view]) => {
        // Out of the window (a picture already, or waiting under a peek's sheet) it has the size of its place.
        const bounds = stage.pictured.get(itemId)?.was ?? (view.getBounds().x < -1000 ? (stage.paneBounds.get(itemId) ?? stage.bounds) : view.getBounds());
        if (bounds.width < 2 || bounds.height < 2) return null;
        const capture = (): Promise<Electron.NativeImage | null> => Promise.race([view.webContents.capturePage().catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), 250))]);
        let image = await capture();
        // A page that has never stood in the window (a tab chosen from a peeking sheet, opened behind) has drawn nothing
        // and gives an empty picture: one point of it inside the window's left edge (then it draws), for a few frames,
        // under a sheet, and out again.
        if ((!image || image.isEmpty()) && options.peek && !stage.pictured.has(itemId) && view.getBounds().x < -1000 && underPeek(stage, bounds)) {
          view.setBounds({ ...bounds, x: -(bounds.width - 1) });
          await new Promise((resolve) => setTimeout(resolve, 80));
          image = await capture();
          if (!stage.pictured.has(itemId)) view.setBounds(asideOf(bounds));
        }
        if (!image || image.isEmpty()) return null;
        const size = image.getSize();
        // Only the rows the edges are read from: a copy of the whole bitmap takes about 45 ms on a 2x screen.
        const rows = edgeRows(size.height).map((y) => image.crop({ x: 0, y, width: size.width, height: 1 }).toBitmap());
        const edges = readEdgeRows(rows, size.width, size.width / bounds.width);
        return { itemId, image: `data:image/jpeg;base64,${image.toJPEG(90).toString('base64')}`, width: bounds.width, height: bounds.height, ...edges };
      }),
    );
    const pictures = taken.filter((one): one is NonNullable<typeof one> => one !== null);
    stage.looks = new Map(pictures.map((one) => [one.itemId, one]));
    return pictures;
  }

  /**
   * The chrome page shows these pages' pictures now: their views step out of the window (not hidden: a hidden page drops
   * its frames and comes back blank for two frames; one out of the window keeps drawing and stays "visible" to
   * itself) until `showPictured`. Nothing else places them meanwhile.
   */
  hidePictured(itemIds: string[], hold = false): void {
    const stage = this.stageHere();
    if (!stage) return;
    for (const itemId of itemIds) {
      const view = this.views.get(itemId);
      const look = stage.looks.get(itemId);
      if (!view || !look || this.hosts.get(itemId) !== stage.win || this.popped.has(itemId)) continue;
      // A page out of the window already (a picture taken again, or waiting under a peek's sheet) keeps the place it is to
      // come back to.
      const was = stage.pictured.get(itemId)?.was ?? (view.getBounds().x < -1000 ? (stage.paneBounds.get(itemId) ?? stage.bounds) : view.getBounds());
      stage.pictured.set(itemId, { was, look });
      view.setBounds(asideOf(was));
      // Under a peek's sheet a page that plays a video stays a picture for as long as the pointer rests on the sheet:
      // its picture goes on moving (a still one was a video that stopped, its sound playing on).
      const item = this.deps.state.getItem(itemId);
      if (hold && item?.kind === 'web' && item.video === true) this.pumpFrames(itemId, view.webContents);
    }
    if (stage.pictureTimer) clearTimeout(stage.pictureTimer);
    stage.pictureTimer = null;
    // A glide lasts a few hundred milliseconds; whatever happens in the chrome page, the pages come back. A peek's sheet
    // (`hold`) lasts as long as the pointer rests on it: the chrome page brings them back when it
    // goes, and a chrome page that is gone takes the window with it.
    if (!hold) stage.pictureTimer = setTimeout(() => void this.showPictured(stage), 3000);
  }

  /**
   * The glide has ended: the pages come back at their last places. One whose place changed is first covered, inside its
   * own document and while it is still out of the window, by its picture held as the chrome page held it (a closed shadow
   * root above everything, the page's edge colour around it), so that the frame it shows on its way back is the picture;
   * then it is given its place, lays itself out there under the cover, and once it has drawn two frames the cover fades
   * out over 140 ms: the old layout turns into the new one instead of being swapped in one frame. Where the cover cannot be
   * put (a page that refuses its picture), the page simply comes back. Resolves when every fade has ended.
   */
  async showPictured(of?: Stage): Promise<void> {
    const stage = of ?? this.stageHere();
    if (!stage || stage.pictured.size === 0) return;
    if (stage.pictureTimer) clearTimeout(stage.pictureTimer);
    stage.pictureTimer = null;
    const back = [...stage.pictured];
    stage.pictured.clear();
    stage.looks.clear();
    for (const [itemId] of back) this.stopFrames(itemId);
    const ask = (contents: WebContents, code: string, ms: number): Promise<unknown> =>
      Promise.race([contents.executeJavaScriptInIsolatedWorld(STAGE_PICTURE_WORLD, [{ code }]), new Promise((resolve) => setTimeout(() => resolve(null), ms))]).catch(() => null);
    await Promise.all(
      back.map(async ([itemId, { was, look }]) => {
        const view = this.views.get(itemId);
        if (!view || view.webContents.isDestroyed()) return;
        const contents = view.webContents;
        const to = stage.fullscreenItemId ? null : (stage.paneBounds.get(itemId) ?? stage.bounds);
        const moved = to !== null && (to.x !== was.x || to.y !== was.y || to.width !== was.width || to.height !== was.height);
        const token = `${itemId}:${Date.now()}`;
        const covered = moved ? (await ask(contents, coverScript(look, token), 400)) === true : false;
        // Not covered in time (a busy page runs the script later): it must never cover now, and whatever went up comes down.
        if (moved && !covered) {
          void contents.executeJavaScriptInIsolatedWorld(STAGE_PICTURE_WORLD, [{ code: cancelCoverScript(token) }]).catch(() => undefined);
          void contents.executeJavaScriptInIsolatedWorld(STAGE_PICTURE_WORLD, [{ code: UNCOVER_SCRIPT }]).catch(() => undefined);
        }
        if (covered) view.setBackgroundColor(look.anchor === 'center' ? look.left : look.right);
        if (this.hosts.get(itemId) === stage.win && !this.popped.has(itemId) && to) view.setBounds(underPeek(stage, to) ? asideOf(to) : to);
        if (!covered) return;
        await ask(contents, PAINTED_SCRIPT, 400);
        await ask(contents, UNCOVER_SCRIPT, 600);
        if (!contents.isDestroyed()) view.setBackgroundColor(PAGE_BACKGROUND);
      }),
    );
  }

  /**
   * A page that plays a video waits out of the window while a peek's sheet lies over it, drawing on (it stays visible to
   * itself, and its video plays), and its picture stands in its pane: each frame it draws goes on to that picture, so
   * that the video is seen to play under and beside the sheet. (A native view is not clipped by a parent view on macOS:
   * the live page cannot stand beside the sheet with the part under it cut away.) At most `FRAME_MS` apart, and never
   * more than a share of main's time (`FRAME_COST_SHARE`). Ends when the page comes back (`stopFrames`).
   */
  private pumpFrames(itemId: string, contents: WebContents): void {
    if (this.pumps.has(itemId) || contents.isDestroyed()) return;
    const pump = { contents, next: 0 };
    this.pumps.set(itemId, pump);
    try {
      contents.beginFrameSubscription(false, (image) => {
        const now = performance.now();
        if (this.pumps.get(itemId) !== pump || now < pump.next || image.isEmpty()) return;
        const jpeg = image.toJPEG(80);
        const cost = performance.now() - now;
        pump.next = now + Math.max(FRAME_MS, cost * FRAME_COST_SHARE);
        this.deps.onPictureFrame?.(itemId, `data:image/jpeg;base64,${jpeg.toString('base64')}`);
      });
    } catch {
      this.pumps.delete(itemId);
    }
  }

  /** A page's frames no longer go to its picture (it came back, or is gone). */
  private stopFrames(itemId: string): void {
    const pump = this.pumps.get(itemId);
    if (!pump) return;
    this.pumps.delete(itemId);
    if (!pump.contents.isDestroyed()) pump.contents.endFrameSubscription();
  }

  /** While a sidebar item is dragged, web views step aside so panes can receive the drop. */
  setDragging(active: boolean): void {
    const stage = this.stageHere();
    if (!stage || stage.dragging === active) return;
    stage.dragging = active;
    this.syncVisibility();
  }

  /** A page stops being a picture: it is given its place again (without the cover a glide's end puts up). */
  private unpicture(stage: Stage, itemId: string): void {
    stage.pictured.delete(itemId);
    stage.looks.delete(itemId);
    this.stopFrames(itemId);
    const view = this.views.get(itemId);
    if (view && !view.webContents.isDestroyed() && this.hosts.get(itemId) === stage.win && !this.popped.has(itemId) && stage.fullscreenItemId === null) this.place(stage, itemId, view);
  }

  /**
   * A page has just been shown again: if it stands where nothing of it can be seen (out of the window, no size), or its
   * first frames are black while its page is not loading, what main sees of it goes to the crash log, so that the next
   * dark pane says why. One out of the window that nothing holds there is given its place.
   */
  private lookAtReturn(stage: Stage, itemId: string, view: WebContentsView): void {
    const say = (why: string): void => {
      const contents = view.webContents;
      const b = view.getBounds();
      const details = `${why}: bounds ${b.x},${b.y} ${b.width}x${b.height}, visible ${view.getVisible()}, in window ${this.hosts.get(itemId) === stage.win && stage.win.contentView.children.includes(view)}, pictured ${stage.pictured.has(itemId)}, peek ${stage.peekHold.length}, crashed ${contents.isDestroyed() ? 'destroyed' : contents.isCrashed()}, pid ${contents.isDestroyed() ? 0 : contents.getOSProcessId()}`;
      console.warn(`[tabs] a page came back showing nothing (${details})`);
      this.deps.onBlankReturn?.(details);
    };
    const b = view.getBounds();
    if (b.width < 2 || b.height < 2) say('no size');
    else if (b.x + b.width <= 0 && !stage.pictured.has(itemId) && !underPeek(stage, stage.paneBounds.get(itemId) ?? stage.bounds)) {
      say('out of the window');
      this.place(stage, itemId, view);
    }
    // A frame a moment later, shrunk to a few pixels: all of them black while the page is not loading is worth a line.
    setTimeout(() => {
      const contents = view.webContents;
      const item = this.deps.state.getItem(itemId);
      if (contents.isDestroyed() || !view.getVisible() || item?.kind !== 'web' || item.loading || item.crashed || item.error !== null || stage.pictured.has(itemId)) return;
      void Promise.race([contents.capturePage().catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), 500))]).then((image) => {
        if (!image || image.isEmpty()) return;
        const small = image.resize({ width: 8, height: 8, quality: 'good' }).toBitmap();
        let dark = true;
        for (let i = 0; i + 2 < small.length; i += 4) if (small[i]! > 8 || small[i + 1]! > 8 || small[i + 2]! > 8) dark = false;
        if (dark) say('a black frame');
      });
    }, RETURN_LOOK_MS);
  }

  private syncVisibility(): void {
    const visible = new Set<string>();
    const stageOfShown = new Map<string, Stage>();
    for (const stage of this.stages.values()) {
      for (const itemId of this.visibleIn(stage)) {
        visible.add(itemId);
        stageOfShown.set(itemId, stage);
      }
    }
    const now = Date.now();
    // A page that is to be shown and waits for its pane alone (not one on its way): what stands on that stage stays.
    // (What a split is to show counts before the chrome has reported its panes: until then `visibleIn` leaves them out.)
    const waiting = new Set<Stage>();
    const wanted = new Map<Stage, Set<string>>();
    for (const stage of this.stages.values()) {
      const ids = new Set(this.wantedIn(stage));
      wanted.set(stage, ids);
      if (stage.panelOpen || stage.dragging || stage.rendererPanes === null || stage.fullscreenItemId !== null) continue;
      for (const itemId of ids) {
        const item = this.deps.state.getItem(itemId);
        if (item?.kind !== 'web' || item.error !== null || item.crashed || this.readers.has(itemId) || this.popped.has(itemId)) continue;
        if (this.views.has(itemId) && !this.unborn.has(itemId) && !stage.paneBounds.has(itemId)) waiting.add(stage);
      }
    }
    // A page that is a picture stays out of the window only while its picture stands in its pane. Once the stage shows
    // something else in its place, the chrome page lets the picture go and may never ask for the page back: it comes back
    // into the window now (hidden), so that it is in its place when it is chosen again.
    for (const stage of this.stages.values()) {
      for (const itemId of [...stage.pictured.keys()]) {
        if (wanted.get(stage)?.has(itemId)) continue;
        this.unpicture(stage, itemId);
      }
    }
    if (waiting.size === 0) this.holdUntil = 0;
    else if (this.holdUntil === 0) this.holdUntil = now + STAY_MS;
    const holding = waiting.size > 0 && now < this.holdUntil;
    if (holding && this.holdTimer === null) {
      this.holdTimer = setTimeout(() => {
        this.holdTimer = null;
        this.syncVisibility();
      }, Math.max(0, this.holdUntil - now) + 1);
    }
    for (const [itemId, view] of this.views) {
      if (this.popped.has(itemId)) {
        view.setVisible(true);
        this.lastShownAt.set(itemId, now);
        continue;
      }
      // A page stands in the window that shows its space; one whose space no window shows stays, hidden, where it was.
      const stage = stageOfShown.get(itemId) ?? this.stageOf(itemId);
      if (stage && this.hosts.get(itemId) !== stage.win) {
        this.host(itemId, view, stage.win);
        this.place(stage, itemId, view);
      }
      const item = this.deps.state.getItem(itemId);
      const showable = item?.kind === 'web' && item.error === null && !item.crashed && !this.readers.has(itemId);
      // A page is shown once its page has a place on the stage (the renderer reported its pane): before that it would
      // stand over the whole stage, the bar included, for a frame or two, and the bar would show a lighter band.
      const placed = stage !== undefined && (stage.rendererPanes === null || stage.fullscreenItemId === itemId || stage.paneBounds.has(itemId)) && !this.unborn.has(itemId);
      let show = stage !== undefined && !stage.panelOpen && !stage.dragging && visible.has(itemId) && showable && placed;
      // Switched away from while the page that comes is not placed yet: it stays a moment, where it stood.
      if (!show && holding && stage !== undefined && waiting.has(stage) && !wanted.get(stage)?.has(itemId) && showable && view.getVisible() && this.hosts.get(itemId) === stage.win) show = true;
      const wasShown = view.getVisible();
      view.setVisible(show);
      if (show && !wasShown && stage) this.lookAtReturn(stage, itemId, view);
      // Out of view, the pointer is not on it any more, whatever the page goes on believing, and the line names nothing of it.
      // The cue of a swipe over it goes with it.
      if (!show) {
        this.pointerOn.delete(itemId);
        this.named.delete(itemId);
        if (!view.webContents.isDestroyed()) this.deps.swipeCue?.leave(view.webContents.id);
      }
      if (show || visible.has(itemId)) this.lastShownAt.set(itemId, now);
      else if (!this.lastShownAt.has(itemId)) this.lastShownAt.set(itemId, now);
    }
    this.sightChanged(visible);
  }

  // ----- picture in picture (pip.ts) ------------------------------------------------

  /** What every frame of a page says about its videos. A frame that cannot be asked says nothing. */
  private async lookForVideo(contents: WebContents): Promise<Array<{ frame: WebFrameMain; look: FrameLook }>> {
    const frames = contents.mainFrame.framesInSubtree.slice(0, MAX_FRAMES);
    const looks = await Promise.all(
      frames.map(async (frame) => {
        try {
          return { frame, look: readLook(await frame.executeJavaScript(PIP_LOOK)) };
        } catch {
          return { frame, look: null };
        }
      }),
    );
    return looks.filter((entry): entry is { frame: WebFrameMain; look: FrameLook } => entry.look !== null);
  }

  /** Media started or stopped in a tab: a moment later the page is asked whether a video plays. */
  private mediaChanged(itemId: string): void {
    clearTimeout(this.mediaTimers.get(itemId));
    this.mediaTimers.set(
      itemId,
      setTimeout(() => {
        this.mediaTimers.delete(itemId);
        const contents = this.contentsFor(itemId);
        if (!contents) return;
        void this.lookForVideo(contents).then((looks) => {
          if (this.views.has(itemId)) this.deps.state.updateItem<WebItem>(itemId, { video: hasPlayingVideo(looks) });
        });
      }, MEDIA_LOOK_MS),
    );
  }

  /**
   * The video of a tab goes into a window of its own, or comes back from it. 'none': the page
   * has no video (or it would not go).
   */
  async togglePip(itemId: string): Promise<'entered' | 'left' | 'none'> {
    if (this.pips.has(itemId)) {
      await this.leavePip(itemId);
      return 'left';
    }
    // Out already by the page's own button: the same control takes it back.
    const contents = this.contentsFor(itemId);
    const out = contents ? (await this.lookForVideo(contents)).find(({ look }) => look.inPip) : undefined;
    if (out) {
      this.pips.set(itemId, { frame: out.frame, auto: false });
      await this.leavePip(itemId);
      return 'left';
    }
    return (await this.enterPip(itemId, false)) ? 'entered' : 'none';
  }

  private async enterPip(itemId: string, auto: boolean, at?: { frame: WebFrameMain; x: number; y: number }): Promise<boolean> {
    const contents = this.contentsFor(itemId);
    if (!contents || this.pips.has(itemId)) return false;
    const frame = at?.frame ?? bestFrame(await this.lookForVideo(contents), auto);
    if (!frame) return false;
    let went: boolean;
    try {
      // "true": as if the user had clicked in the page, which is what a page's own button would have.
      went = (await frame.executeJavaScript(at ? pipEnterAt(at.x, at.y) : pipEnter(!auto), true)) === true;
    } catch {
      went = false;
    }
    if (!went || !this.views.has(itemId)) return false;
    // There is one such window: the video that was in it is back in its page, and its tab stays where it is.
    for (const other of [...this.pips.keys()]) {
      this.pips.delete(other);
      if (this.views.has(other)) this.deps.state.updateItem<WebItem>(other, { pip: false });
    }
    this.pips.set(itemId, { frame, auto });
    this.deps.state.updateItem<WebItem>(itemId, { pip: true, video: true });
    this.pipTimer ??= setInterval(() => void this.watchPips(), PIP_WATCH_MS);
    return true;
  }

  private async leavePip(itemId: string): Promise<void> {
    const pip = this.pips.get(itemId);
    if (!pip) return;
    this.pips.delete(itemId);
    try {
      await pip.frame.executeJavaScript(PIP_LEAVE, true);
    } catch {
      // The frame is gone, and its window with it.
    }
    if (this.views.has(itemId)) this.deps.state.updateItem<WebItem>(itemId, { pip: false });
  }

  /**
   * The window of a video has buttons of its own, and Mozel is not told when they are pressed:
   * each tab with a video out is asked now and then whether it still is. Gone while it goes on
   * playing and its tab is not on screen: that is the window's "back to tab", so the tab comes
   * to the front. (Its close button stops the video.)
   */
  private async watchPips(): Promise<void> {
    for (const [itemId, pip] of [...this.pips]) {
      let look: FrameLook | null;
      try {
        look = readLook(await pip.frame.executeJavaScript(PIP_LOOK));
      } catch {
        look = null;
      }
      if (this.pips.get(itemId) !== pip || look?.inPip) continue;
      this.pips.delete(itemId);
      if (this.views.has(itemId)) this.deps.state.updateItem<WebItem>(itemId, { pip: false });
      // Unless another page's video took the window (a page's own button can do that): then nobody asked to go back.
      if (look?.playing && !this.inSight.has(itemId) && !(await this.anotherIsOut(itemId))) this.deps.showItem?.(itemId);
    }
    if (this.pips.size === 0 && this.pipTimer) {
      clearInterval(this.pipTimer);
      this.pipTimer = null;
    }
  }

  /** Whether a video of some other tab is in the window now. */
  private async anotherIsOut(itemId: string): Promise<boolean> {
    for (const [otherId, view] of this.views) {
      if (otherId === itemId) continue;
      if ((await this.lookForVideo(view.webContents)).some(({ look }) => look.inPip)) return true;
    }
    return false;
  }

  /**
   * Which tabs are on screen changed. A tab that was left while its video plays with sound
   * sends the video into its own window (Settings; a page's wish that it stay is kept); a tab
   * that comes back takes back a video that left that way.
   */
  private sightChanged(visible: Set<string>): void {
    const before = this.inSight;
    this.inSight = visible;
    for (const itemId of before) {
      if (visible.has(itemId) || this.pips.has(itemId) || !this.deps.autoPip?.()) continue;
      const item = this.deps.state.getItem(itemId);
      if (item?.kind === 'web' && item.video && item.audible && !item.muted) void this.enterPip(itemId, true);
    }
    for (const itemId of visible) {
      if (!before.has(itemId) && this.pips.get(itemId)?.auto) void this.leavePip(itemId);
    }
  }

  private sessionFor(itemId: string): Session {
    return this.deps.sessionFor?.(itemId) ?? this.deps.webSession;
  }

  /**
   * Sleep: a web tab hidden for longer than `maxAgeMs` drops its renderer (memory back to the
   * system). The item stays in the sidebar, marked asleep; showing it again reloads the page.
   * Tabs that play audio, sit in the current layout, or are the active tab never sleep.
   */
  sleepStale(maxAgeMs: number, now = Date.now()): number {
    const visible = new Set([...this.stages.values()].flatMap((stage) => this.visibleIn(stage)));
    let slept = 0;
    for (const [itemId, view] of [...this.views]) {
      const item = this.deps.state.getItem(itemId);
      // What plays is not put to sleep: sound, or a video in its own window.
      if (!item || item.kind !== 'web' || visible.has(itemId) || item.audible || item.pip || view.webContents.isLoading()) continue;
      const last = this.lastShownAt.get(itemId) ?? now;
      if (now - last < maxAgeMs) continue;
      this.captureThumb(itemId);
      this.destroy(itemId);
      this.deps.state.updateItem<WebItem>(itemId, { asleep: true, loading: false });
      slept += 1;
    }
    return slept;
  }

  isReader(itemId: string): boolean {
    return this.readers.has(itemId);
  }

  setReader(itemId: string, on: boolean): void {
    if (on) this.readers.add(itemId);
    else this.readers.delete(itemId);
    this.syncVisibility();
  }

  /** Last thumbnail of the page, for the sidebar's hover preview (may be stale or missing). */
  thumbnail(itemId: string): string | null {
    return this.thumbs.get(itemId)?.image ?? null;
  }

  /**
   * Captures a small JPEG of a visible view. Hidden views cannot be captured (and the call can
   * hang), so this only runs for views that are on screen, with a short timeout.
   */
  private captureThumb(itemId: string): void {
    const view = this.views.get(itemId);
    if (!view || !view.getVisible() || view.webContents.isDestroyed() || view.webContents.isLoading()) return;
    const bounds = view.getBounds();
    if (bounds.width < 50 || bounds.height < 50) return;
    const capture = view.webContents.capturePage();
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 800));
    void Promise.race([capture, timeout])
      .then((image) => {
        if (!image || image.isEmpty()) return;
        const small = image.resize({ width: 360 });
        this.thumbs.set(itemId, { image: `data:image/jpeg;base64,${small.toJPEG(72).toString('base64')}`, at: Date.now() });
      })
      .catch(() => undefined);
  }

  focusActive(): void {
    const contents = this.activeContents();
    if (contents && !this.stageHere()?.panelOpen) contents.focus();
  }

  private enterFullscreen(itemId: string): void {
    const view = this.views.get(itemId);
    const stage = this.stageOf(itemId);
    if (!view || !stage || this.popped.has(itemId)) return;
    stage.fullscreenItemId = itemId;
    const [width, height] = stage.win.getContentSize();
    view.setBorderRadius(0);
    view.setBounds({ x: 0, y: 0, width: width ?? 0, height: height ?? 0 });
    stage.win.contentView.addChildView(view); // re-adding moves it to the top
    stage.win.setFullScreen(true);
  }

  private leaveFullscreen(itemId: string): void {
    const stage = [...this.stages.values()].find((one) => one.fullscreenItemId === itemId);
    if (!stage) return;
    stage.fullscreenItemId = null;
    const view = this.views.get(itemId);
    if (view) {
      view.setBorderRadius(CORNER_RADIUS);
      view.setBounds(stage.paneBounds.get(itemId) ?? stage.bounds);
    }
    if (!stage.win.isDestroyed() && stage.win.isFullScreen()) stage.win.setFullScreen(false);
  }

  // ----- navigation commands ------------------------------------------------------

  back(itemId: string): void {
    const contents = this.contentsFor(itemId);
    if (!contents?.navigationHistory.canGoBack()) return;
    this.intend(itemId, () => this.back(itemId));
    contents.navigationHistory.goBack();
  }

  forward(itemId: string): void {
    const contents = this.contentsFor(itemId);
    if (!contents?.navigationHistory.canGoForward()) return;
    this.intend(itemId, () => this.forward(itemId));
    contents.navigationHistory.goForward();
  }

  reload(itemId: string, ignoreCache = false): void {
    const item = this.deps.state.getItem(itemId);
    const contents = this.contentsFor(itemId);
    if (item?.kind === 'web' && item.crashed) {
      this.navigate(itemId, item.url);
      return;
    }
    if (!contents) return;
    // A reload is the user's way out of a page that shows nothing: one still kept out of the window as a picture while no
    // glide or sheet holds it comes back to its place first.
    const stage = this.stageOf(itemId);
    if (stage && stage.pictured.has(itemId) && stage.pictureTimer === null && stage.peekHold.length === 0) this.unpicture(stage, itemId);
    this.intend(itemId, () => this.reload(itemId, ignoreCache));
    if (ignoreCache) contents.reloadIgnoringCache();
    else contents.reload();
  }

  stop(itemId: string): void {
    this.contentsFor(itemId)?.stop();
  }

  zoom(delta: number | null, itemId?: string): void {
    const target = itemId ? this.contentsFor(itemId) : this.activeContents();
    if (!target) return;
    const host = hostOf(target.getURL());
    if (delta === null) target.setZoomFactor(1); // ⌘0 = actual size, and forgets the host's zoom
    // The next of the browsers' round steps (shared/zoom.ts), not half a zoom level more: 90, 100, 110, never 104.
    else target.setZoomFactor(nextZoom(Math.round(target.getZoomFactor() * 100), delta > 0 ? 'in' : 'out') / 100);
    const percent = Math.round(target.getZoomFactor() * 100);
    const id = itemId ?? this.deps.state.getActiveItem()?.id;
    if (id) this.deps.state.updateItem<WebItem>(id, { zoom: percent });
    // A zoom is remembered for the site: not for one visited in a private space (its name would go to disk).
    if (!(id && this.deps.isPrivate?.(id))) this.deps.onZoomChanged?.(host, percent);
  }

  /** Applies the remembered or default zoom when a page lands on a host. */
  private applySiteZoom(itemId: string, contents: WebContents, url: string): void {
    const percent = this.deps.zoomFor?.(hostOf(url));
    if (percent === undefined) return;
    if (Math.round(contents.getZoomFactor() * 100) !== percent) contents.setZoomFactor(percent / 100);
    this.deps.state.updateItem<WebItem>(itemId, { zoom: percent });
  }

  /** Entries for the back/forward long-press menu, nearest first. */
  historyEntries(itemId: string, direction: 'back' | 'forward'): Array<{ index: number; title: string; url: string }> {
    const contents = this.contentsFor(itemId);
    if (!contents) return [];
    const nav = contents.navigationHistory;
    const active = nav.getActiveIndex();
    const entries = nav.getAllEntries();
    const picked: Array<{ index: number; title: string; url: string }> = [];
    if (direction === 'back') for (let i = active - 1; i >= 0 && picked.length < 12; i -= 1) picked.push({ index: i, title: entries[i]?.title ?? '', url: entries[i]?.url ?? '' });
    else for (let i = active + 1; i < entries.length && picked.length < 12; i += 1) picked.push({ index: i, title: entries[i]?.title ?? '', url: entries[i]?.url ?? '' });
    return picked;
  }

  goToIndex(itemId: string, index: number): void {
    const contents = this.contentsFor(itemId);
    if (!contents) return;
    this.intend(itemId, () => this.goToIndex(itemId, index));
    contents.navigationHistory.goToIndex(index);
  }

  setMuted(itemId: string, muted: boolean): void {
    this.contentsFor(itemId)?.setAudioMuted(muted);
    this.deps.state.updateItem<WebItem>(itemId, { muted });
  }

  print(itemId: string): void {
    this.contentsFor(itemId)?.print({}, () => undefined);
  }

  siteInfo(itemId: string, permissions: (origin: string) => Array<{ permission: string; allowed: boolean }>): SiteInfo {
    const item = this.deps.state.getItem(itemId);
    const url = item?.kind === 'web' ? item.url : '';
    let origin: string;
    let secure = false;
    let host = '';
    try {
      const parsed = new URL(url);
      origin = parsed.origin;
      secure = parsed.protocol === 'https:';
      host = parsed.hostname;
    } catch {
      origin = url;
    }
    const contents = this.contentsFor(itemId);
    const blocking = contents && host ? this.deps.blocking?.(contents.id, host) : undefined;
    const bare = host.toLowerCase().replace(/^www\./, '');
    return { origin, secure, permissions: permissions(origin), blocked: blocking?.blocked ?? 0, blockingOff: blocking?.off ?? false, dark: Boolean(bare && this.deps.isDarkSite?.(bare)) };
  }

  /** Inserts or removes the forced-dark stylesheet according to the page's host. */
  private async applyDark(contents: WebContents): Promise<void> {
    if (contents.isDestroyed()) return;
    let host = '';
    try {
      host = new URL(contents.getURL()).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      /* about:blank and friends */
    }
    const want = Boolean(host && this.deps.isDarkSite?.(host));
    const key = this.darkKeys.get(contents.id);
    try {
      if (want && !key) this.darkKeys.set(contents.id, await contents.insertCSS(FORCED_DARK_CSS, { cssOrigin: 'user' }));
      else if (!want && key) {
        this.darkKeys.delete(contents.id);
        await contents.removeInsertedCSS(key);
      }
    } catch {
      /* the page went away mid-way */
    }
  }

  /** The dark-site list changed: every open page follows it. */
  refreshDark(): void {
    for (const view of this.views.values()) void this.applyDark(view.webContents);
  }

  /** Host of the page a webContents shows (for the blocker's first-party and allow-list checks). */
  pageHost(webContentsId: number): string | null {
    for (const view of this.views.values()) {
      if (view.webContents.id !== webContentsId) continue;
      try {
        return new URL(view.webContents.getURL()).hostname.toLowerCase();
      } catch {
        return null;
      }
    }
    return null;
  }

  find(itemId: string, text: string, forward: boolean, findNext: boolean): void {
    this.contentsFor(itemId)?.findInPage(text, { forward, findNext });
  }

  stopFind(itemId: string, action: 'clearSelection' | 'keepSelection' | 'activateSelection'): void {
    this.contentsFor(itemId)?.stopFindInPage(action);
  }

  toggleDevTools(): void {
    const contents = this.activeContents();
    if (!contents) return;
    if (contents.isDevToolsOpened()) contents.closeDevTools();
    else contents.openDevTools({ mode: 'detach' });
  }

  // ----- wiring -----------------------------------------------------------------

  private wire(itemId: string, contents: WebContents): void {
    const update = (patch: Partial<Omit<WebItem, 'id' | 'kind'>>) => this.deps.state.updateItem<WebItem>(itemId, patch);
    const historyFlags = () => ({
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
    });

    // A new tab is for someone who just clicked or typed in this page, as browsers have it. A
    // page that opens windows by itself gets one question in the sidebar instead of its tabs.
    let lastInput = 0;
    let openedSinceInput = 0;
    const asked = (): void => {
      lastInput = Date.now();
      openedSinceInput = 0;
      this.inputAt.set(itemId, lastInput);
    };
    contents.on('input-event', (_event, input) => {
      if (USER_INPUT.has(input.type ?? '')) asked();
    });
    // Two fingers moved sideways over the page: back, or forward, unless the swipe was the page's own business,
    // and a cue at the page's edge while it happens (main/swipe-run.ts, main/swipe-cue.ts). The page's own
    // script tells how far the run has gone (shared/page-swipe.ts); it is asked a moment after a wheel event
    // went to the page, and again while the run is undecided.
    contents.on('dom-ready', () => void contents.executeJavaScriptInIsolatedWorld(PAGE_SWIPE_WORLD, [{ code: PAGE_SWIPE_SCRIPT }]).catch(() => undefined));
    const swipe = new SwipeRun({
      ask: () => (contents.isDestroyed() ? Promise.resolve(null) : contents.executeJavaScriptInIsolatedWorld(PAGE_SWIPE_WORLD, [{ code: PAGE_SWIPE_ASK }])),
      history: () => (contents.isDestroyed() ? { back: false, forward: false } : { back: contents.navigationHistory.canGoBack(), forward: contents.navigationHistory.canGoForward() }),
      go: (way) => (way < 0 ? this.back(itemId) : this.forward(itemId)),
      cue: this.deps.swipeCue?.sinkFor(contents.id, () => this.cueTarget(itemId)) ?? null,
    });
    contents.on('input-event', (_event, input) => {
      if (input.type === 'mouseWheel') swipe.wheel();
    });
    contents.on('did-navigate', () => swipe.arrived());
    contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) swipe.arrived();
    });
    contents.once('destroyed', () => swipe.dispose());
    // `input-event` reports what goes to the page's own frame. A click or a key inside a frame
    // from another site (a sign-in button, a payment widget: a process of its own) is reported
    // by these two only, and it is the user's click all the same.
    contents.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown' || mouse.type === 'mouseUp') asked();
      if (mouse.type === 'mouseDown') this.deps.onInput?.('pointer');
    });
    contents.on('before-input-event', (_event, input) => {
      if (input.type !== 'keyDown') return;
      asked();
      this.deps.onInput?.('key');
    });
    contents.setWindowOpenHandler((details) => {
      // (A page of an agent's folder opens only pages of its own folder: the opener's address goes along.)
      const decision = decidePopup(details.url, contents.getURL());
      const origin = originOf(contents.getURL());
      const isPrivate = this.deps.isPrivate?.(itemId) ?? false;
      if (decision === 'external') {
        // A prompt link is Mozel's own: a draft in the New Task card, not another app.
        if (details.url.toLowerCase().startsWith('mozel-prompt:')) this.deps.onPromptLink?.(details.url);
        else void this.deps.broker.requestExternal(details.url, itemId, origin, { private: isPrivate });
        return { action: 'deny' };
      }
      if (decision === 'deny') return { action: 'deny' };
      const wanted = Date.now() - lastInput < POPUP_AFTER_INPUT_MS && openedSinceInput < POPUPS_PER_INPUT;
      if (!wanted && !this.deps.popups?.allowed(origin, isPrivate)) {
        this.deps.popups?.blocked(itemId, origin, details.url);
        return { action: 'deny' };
      }
      openedSinceInput += 1;
      return {
        action: 'allow',
        outlivesOpener: true,
        createWindow: (options) => this.adoptPopup(itemId, options, details.disposition === 'background-tab', details.url),
      };
    });

    const guard = (details: NavigationDetails, starting = false) => {
      // A page that asks to be kept and leaves by its own doing was let past its question: here it says where it is going.
      const held = this.heldUntil.get(itemId);
      if (starting && held !== undefined) {
        this.heldUntil.delete(itemId);
        if (Date.now() < held && this.holdLeaving(itemId, contents, details)) return;
      }
      if (this.deps.allowUrl?.(details.url)) return; // e.g. a loaded extension's options page
      if (details.isMainFrame === false) {
        if (decideFrameNavigation(details.url) !== 'allow') details.preventDefault();
        return;
      }
      // The page asks: where it stands goes along (a page of an agent's folder goes on to its own folder's pages only).
      const decision = decideNavigation(details.url, contents.getURL());
      if (decision.action === 'allow') return;
      details.preventDefault();
      // The page asks on its own behalf: the answer is kept for its origin, not for every site.
      if (decision.action === 'external' && details.url.toLowerCase().startsWith('mozel-prompt:')) this.deps.onPromptLink?.(details.url);
      else if (decision.action === 'external') void this.deps.broker.requestExternal(details.url, itemId, originOf(contents.getURL()), { private: this.deps.isPrivate?.(itemId) ?? false });
    };
    contents.on('will-navigate', (details) => guard(details, true));
    contents.on('will-redirect', (details) => guard(details));
    contents.on('will-frame-navigate', (details) => guard(details, true));
    // What the app asked for is on its way, or a new page is there: nothing is left to do again.
    contents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      clearTimeout(this.intents.get(itemId)?.timer);
      this.intents.delete(itemId);
    });
    // A page may ask to be kept ("you have unsaved changes"). The user answers in a card beside
    // the address (see `intents` for how a question that waits and an event that cannot fit together).
    contents.on('will-prevent-unload', (event) => {
      const closing = this.closing.get(itemId);
      // The page is not hanging: it asked. However long the user takes over the answer, the
      // tab is not closed under the question.
      closing?.asked();
      const released = this.letGo.get(itemId);
      if (!this.deps.askLeave || released) {
        // Nobody to ask, or the user has said "Leave": the page goes.
        clearTimeout(released);
        this.letGo.delete(itemId);
        event.preventDefault();
        closing?.leave();
        return;
      }
      // The question is up: the page stays until it is answered.
      if (this.leaveAsked.has(itemId)) return;
      if (closing) {
        this.askToLeave(itemId, (leave) => (leave ? closing.go() : closing.stay()));
        return;
      }
      const intent = this.intents.get(itemId);
      if (intent) {
        clearTimeout(intent.timer);
        this.intents.delete(itemId);
        this.askToLeave(itemId, (leave) => {
          if (!leave) return;
          this.release(itemId);
          intent.again();
        });
        return;
      }
      // The page itself is leaving. Where to shows only once it is on its way: it is let past
      // here and held there (`guard`).
      event.preventDefault();
      this.heldUntil.set(itemId, Date.now() + HOLD_MS);
    });

    // "Loading" is the page itself on its way (what Chromium shows a tab's spinner for), not a frame inside it:
    // otherwise a page that keeps loading frames (a sign-in frame, an embed, an ad) makes its row, the address field
    // and its bar blink at every one.
    contents.on('did-start-loading', () => {
      if (contents.isLoadingMainFrame()) update({ loading: true, error: null });
    });
    // A page that sets off while a frame inside it still loads brings no "started loading" of its own:
    // its navigation says it. (Only while something loads: the end is told by "stopped loading".)
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument && contents.isLoading()) update({ loading: true, error: null });
    });
    contents.on('focus', () => this.deps.onFocus(itemId));
    contents.on('audio-state-changed', (event) => {
      update({ audible: event.audible });
      this.deps.onMedia?.(itemId, 'audible');
    });
    contents.on('media-started-playing', () => {
      this.mediaChanged(itemId);
      this.deps.onMedia?.(itemId, 'started');
    });
    contents.on('media-paused', () => {
      this.mediaChanged(itemId);
      this.deps.onMedia?.(itemId, 'paused');
    });
    // Another document came: what played in the one before has gone (the strip of what plays lets go of the tab).
    contents.on('did-navigate', () => this.deps.onMedia?.(itemId, 'navigated'));
    // Control + a mouse wheel asks for the page zoom; Electron only says so, the zoom is the app's to make. Chromium
    // never asks on macOS (the pinch is the Mac's gesture for it), as in Chrome there.
    contents.on('zoom-changed', (_event, direction) => this.zoom(direction === 'in' ? 0.5 : -0.5, itemId));
    contents.on('did-stop-loading', () => {
      // The address names the page that is there. A load that never arrived (stopped, refused by
      // the page it would have replaced, turned into a download) leaves the page before it.
      const item = this.deps.state.getItem(itemId);
      const committed = contents.getURL();
      const stale = item?.kind === 'web' && item.error === null && committed !== '' && committed !== item.url;
      update({ loading: false, ...(stale ? { url: committed } : {}), ...historyFlags() });
      setTimeout(() => this.captureThumb(itemId), 400);
    });
    contents.on('blur', () => this.captureThumb(itemId));
    const thumbTimer = setInterval(() => this.captureThumb(itemId), 20_000);
    contents.once('destroyed', () => clearInterval(thumbTimer));
    // On Google's sign-in a page is told Electron's own user agent, elsewhere the plain one (shared/own-agent.ts).
    // Its requests say so by the session's filter. What its scripts read is set through the DevTools protocol
    // while the tab is on its way there, and taken back when it leaves: changing the web contents' own user
    // agent breaks off a load that is under way (a page loaded twice, a form sent twice), this does not.
    let saying = false;
    /** The protocol's answer to the name being set, while the page that brings the tab onto the sign-in is on its way. */
    let entering: Promise<unknown> | null = null;
    const say = (url: string): void => {
      const names = userAgentsOf(contents.session);
      const own = names !== undefined && saysWhatItIs(url);
      if (own === saying || contents.isDestroyed()) return;
      try {
        if (own) {
          // Someone else holds the protocol (the page's own developer tools): the requests still say it.
          if (contents.debugger.isAttached()) return;
          contents.debugger.attach('1.3');
          saying = true;
          const hints = this.deps.engineHints?.() ?? null;
          entering = contents.debugger.sendCommand('Emulation.setUserAgentOverride', { userAgent: names.own, ...(hints ? { userAgentMetadata: hints } : {}) }).catch(() => undefined);
        } else {
          saying = false;
          entering = null;
          contents.debugger.detach();
        }
      } catch {
        saying = false;
        entering = null;
      }
    };
    contents.debugger.on('detach', () => (saying = false));
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) say(details.url);
    });
    contents.on('did-redirect-navigation', (details) => {
      if (details.isMainFrame) say(details.url);
    });
    // The page that brings a tab onto the sign-in may have run its scripts before the name was set: it is loaded once
    // more when the protocol has answered, so that what its scripts read is what its request said. The pages after it
    // come once.
    contents.on('did-navigate', (_event, url) => {
      const set = entering;
      entering = null;
      if (!set || !saying || !saysWhatItIs(url)) return;
      void set.then(() => {
        if (saying && !contents.isDestroyed() && contents.getURL() === url) contents.reload();
      });
    });
    contents.on('did-navigate', (_event, url) => {
      clearTimeout(this.letGo.get(itemId));
      this.letGo.delete(itemId);
      this.deps.onMainNavigation?.(contents.id);
      this.deps.broker.dismissForItem(itemId);
      if (!this.deps.isPrivate?.(itemId)) this.deps.history.visit(url);
      // A custom name belongs to a site: leaving the site drops it.
      const before = this.deps.state.getItem(itemId);
      const leftSite = before?.kind === 'web' && before.customTitle !== null && hostOf(before.url) !== hostOf(url) && before.url !== '';
      // Another page: the video of the one before is gone, and its window with it.
      this.pips.delete(itemId);
      update({ url, favicon: null, crashed: false, video: false, pip: false, ...(leftSite ? { customTitle: null } : {}), ...historyFlags() });
      this.applySiteZoom(itemId, contents, url);
      if (signInRefused(url)) this.deps.onSignInRefused?.(itemId, url);
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) update({ url, ...historyFlags() });
      // The sign-in page goes to its refusal without loading a new document.
      if (isMainFrame && signInRefused(url)) this.deps.onSignInRefused?.(itemId, url);
    });
    contents.on('dom-ready', () => void this.applyDark(contents));
    contents.on('page-title-updated', (_event, title) => {
      this.popped.get(itemId)?.setTitle(this.popoutTitle(itemId, title));
      if (!this.deps.isPrivate?.(itemId)) this.deps.history.setTitle(contents.getURL(), title);
      update({ title });
      this.deps.onMedia?.(itemId, 'title');
    });
    contents.on('found-in-page', (_event, result) => {
      this.deps.onFindResult(itemId, {
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate,
      });
    });
    contents.on('page-favicon-updated', (_event, favicons) => {
      const url = favicons[0];
      if (!url) return;
      // Through the page's own session: a private tab's icon is not fetched (or cached) by the persistent one.
      void fetchFaviconDataUrl(contents.session, url).then((data) => {
        if (data && this.views.has(itemId)) update({ favicon: data });
        if (data && !this.deps.isPrivate?.(itemId)) this.deps.siteIcon?.(contents.getURL(), data);
      });
    });
    // The line at the foot of the sidebar names the link the pointer is on (shared/status-link.ts). The page says one
    // address and not why: also a link that merely has the keyboard, as soon as the page is shown (a tab that comes to
    // the front would leave a link named there). So a link is named only while the pointer is over this page, and not
    // when the page answers that it is the link with the keyboard and the pointer is elsewhere. What the page says is
    // kept: it says a thing once, also when the pointer comes to it later.
    let target = '';
    let asking = false;
    let again = false;
    const nameLink = (url: string): void => {
      if ((this.named.get(itemId) ?? '') === url) return;
      this.named.set(itemId, url);
      this.deps.onStatusUrl(itemId, url);
    };
    const settle = (): void => {
      if (target === '' || !this.pointerOn.has(itemId)) return nameLink('');
      if (asking) {
        again = true;
        return;
      }
      asking = true;
      const url = target;
      void contents
        .executeJavaScriptInIsolatedWorld(PAGE_SWIPE_WORLD, [{ code: FOCUSED_LINK_SCRIPT }])
        .then(
          (answer: unknown) => answer,
          () => null,
        )
        .then((answer) => {
          asking = false;
          if (contents.isDestroyed()) return;
          if (target === url && this.pointerOn.has(itemId)) nameLink(keyboardOnly(url, answer) ? '' : url);
          if (again || target !== url) {
            again = false;
            settle();
          }
        });
    };
    let moved: NodeJS.Timeout | null = null;
    const pointer = (type: string | undefined): void => {
      if (type === 'mouseMove' || type === 'mouseEnter' || type === 'mouseDown') {
        const came = !this.pointerOn.has(itemId);
        this.pointerOn.add(itemId);
        if (target === '') return;
        // It came to the page: asked at once. It moved while the page says a link: it may have come onto the link
        // that has the keyboard, or gone off it, and the page says nothing new for either. Asked again,
        // a few times a second at most.
        if (came) settle();
        else
          moved ??= setTimeout(() => {
            moved = null;
            if (!contents.isDestroyed()) settle();
          }, 80);
      } else if (type === 'mouseLeave') {
        this.pointerOn.delete(itemId);
        nameLink('');
      }
    };
    contents.on('input-event', (_event, input) => pointer(input.type));
    contents.on('before-mouse-event', (_event, mouse) => pointer(mouse.type));
    contents.on('before-mouse-event', (_event, mouse) => this.edgeWatch(itemId, mouse));
    contents.once('destroyed', () => {
      const edge = this.edges.get(itemId);
      if (edge?.dwell) clearTimeout(edge.dwell);
      this.edges.delete(itemId);
    });
    contents.on('update-target-url', (_event, url) => {
      target = url;
      settle();
    });
    contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return;
      // A page that could not be reached has no icon: one refused before it was shown (an unsafe port) never reaches
      // did-navigate, which clears the icon, and the tab kept the one of the site before it.
      update({ loading: false, title: displayHost(url), favicon: null, error: { code, description, url } });
      this.syncVisibility();
      // Failed for want of a network: it loads again by itself once the network is back (a posted form never).
      this.reconnect.failed(itemId, code, url, mainFrameMethod(contents.id));
    });
    const contentsId = contents.id;
    contents.once('destroyed', () => {
      this.reconnect.forget(itemId);
      forgetMainFrameMethod(contentsId);
    });
    contents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return;
      update({ crashed: true, loading: false, title: 'Page crashed' });
      this.syncVisibility();
    });
    contents.on('enter-html-full-screen', () => this.enterFullscreen(itemId));
    contents.on('leave-html-full-screen', () => this.leaveFullscreen(itemId));
    contents.on('context-menu', (_event, params) => this.showContextMenu(itemId, contents, params));
  }

  /**
   * window.open popups become tabs; the opener relationship is kept (OAuth flows work). The tab names the address it
   * was opened for from the start, so that it does not say "New Tab" (and the stage offer the empty tab's buttons)
   * until the site answers.
   */
  private adoptPopup(openerId: string, options: BrowserWindowConstructorOptions, background: boolean, url: string): WebContents {
    // In the opener's space: the popup shares its session, so it shares its space (a private one stays private).
    const state = this.deps.state;
    const space = state.spaceOfItem(openerId);
    // A page in a space that is not the open one does not bring its space forward, unless the
    // user is looking at it (it stands in a window of its own).
    const opener = state.getItem(openerId);
    const unseen = space !== undefined && state.windowShowing(space.id) === null && !(opener?.kind === 'web' && opener.poppedOut);
    const item = state.createWebItem('', space ? { background: background || unseen, spaceId: space.id } : { background });
    state.setOpener(item.id, openerId);
    // A window that a lent tab's page opens (a sign-in with another site) belongs to the same lend: Chromium makes it in
    // the conversation's own profile, beside its opener, and the tab is that profile's too. Otherwise the tab would be
    // the user's: its page would be made again in the user's own profile (`onStateChanged`), without its opener, and a
    // sign-in in it would go into the user's profile and never reach the lent tab.
    if (opener?.kind === 'web' && opener.agent) state.setAgentOf(item.id, { threadId: opener.agent.threadId, lent: opener.agent.lent });
    // Electron passes the guest WebContents it already created for the popup in `options`.
    const guest = (options as { webContents?: WebContents }).webContents;
    const view = guest
      ? new WebContentsView({ webContents: guest })
      : new WebContentsView({ webPreferences: secureWebPreferences({ session: this.sessionFor(item.id) }) });
    this.register(item.id, view);
    // Given after the view is there: an address on a tab without a view is one to load (onStateChanged), and the
    // guest loads it itself. An empty window (`window.open()`, then written by its opener) keeps no address.
    if (/^https?:\/\//i.test(url)) this.deps.state.updateItem<WebItem>(item.id, { url, loading: true });
    this.syncVisibility();
    return view.webContents;
  }

  private showContextMenu(itemId: string, contents: WebContents, params: ContextMenuParams): void {
    const template: MenuItemConstructorOptions[] = [];
    if (params.linkURL) {
      template.push(
        { label: 'Open Link in New Tab', click: () => this.deps.openInNewTab(params.linkURL, false, itemId) },
        { label: 'Open Link in Background', click: () => this.deps.openInNewTab(params.linkURL, true, itemId) },
        { label: 'Open Link Beside', click: () => this.deps.openLinkBeside?.(itemId, params.linkURL) },
        {
          label: 'Copy Link',
          click: () => {
            void clipboard.writeText(params.linkURL);
          },
        },
        { type: 'separator' },
      );
    }
    if (params.mediaType === 'video') {
      const frame = params.frame;
      template.push(
        {
          label: this.pips.has(itemId) ? 'Back into the Page' : 'Picture in Picture',
          click: () => void (this.pips.has(itemId) ? this.leavePip(itemId) : frame ? this.enterPip(itemId, false, { frame, x: params.x, y: params.y }) : this.enterPip(itemId, false)),
        },
        { type: 'separator' },
      );
    }
    if (params.mediaType === 'image' && params.srcURL) {
      template.push(
        { label: 'Open Image in New Tab', click: () => this.deps.openInNewTab(params.srcURL, false, itemId) },
        { label: 'Copy Image', click: () => contents.copyImageAt(params.x, params.y) },
        {
          label: 'Copy Image Address',
          click: () => {
            void clipboard.writeText(params.srcURL);
          },
        },
        { type: 'separator' },
      );
    }
    if (params.isEditable) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        template.push({ label: suggestion, click: () => contents.replaceMisspelling(suggestion) });
      }
      if (params.misspelledWord) {
        template.push({ label: 'Add to Dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
        template.push({ type: 'separator' });
      }
      template.push(
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
      );
    } else if (params.selectionText.trim()) {
      const text = params.selectionText.trim();
      const shown = text.length > 30 ? `${text.slice(0, 30)}…` : text;
      template.push(
        { role: 'copy' },
        { label: `Search for “${shown}”`, click: () => this.deps.openInNewTab(searchUrl(text, this.deps.searchTemplate()), false, itemId) },
      );
      const targets = this.deps.pasteTargets();
      if (targets.length === 1) {
        template.push({ label: `Paste into terminal “${targets[0]!.title}”`, click: () => this.deps.pasteToTerminal(targets[0]!.sessionId, text) });
      } else if (targets.length > 1) {
        template.push({
          label: 'Paste into terminal',
          submenu: targets.map((t) => ({ label: t.title, click: () => this.deps.pasteToTerminal(t.sessionId, text) })),
        });
      }
      template.push({ type: 'separator' });
    }
    // A conversation with an agent takes what the page has: the words that are selected, the element under the pointer,
    // where the page is, how it looks. One entry opens the send picker at the pointer, on the act the
    // pointer was on, where every conversation of the space is shown with its figure and its project.
    const agent = this.deps.agentTarget?.(itemId) ?? null;
    if (agent && !params.isEditable) {
      const selected = params.selectionText.trim();
      // What the pointer is on, in the page itself (a frame inside it is another document, and is not asked).
      const onElement = !params.frame || params.frame === contents.mainFrame;
      // A right press on a word selects that word (macOS): words the user selected are more than one, and win; a word
      // alone leaves the element first, the selection one press away in the picker.
      const entry = contextEntry(/\s/.test(selected), onElement);
      const box = this.views.get(itemId)?.getBounds() ?? { x: 0, y: 0 };
      const at = { x: box.x + params.x, y: box.y + params.y };
      const how = (want: PickerAction) => ({ want, keys: params.menuSourceType === 'keyboard', selection: selected, element: onElement ? { x: params.x, y: params.y } : null });
      template.push(
        { label: entry.label, click: () => this.deps.openPicker?.(itemId, at, how(entry.want)) },
        // Pointing at parts goes to a conversation too: the picker, with pointing chosen, says to which.
        { label: 'Point at Parts of the Page…', click: () => this.deps.openPicker?.(itemId, at, how('point')) },
        { type: 'separator' },
      );
    }
    template.push(
      { label: 'Back', enabled: contents.navigationHistory.canGoBack(), click: () => this.back(itemId) },
      { label: 'Forward', enabled: contents.navigationHistory.canGoForward(), click: () => this.forward(itemId) },
      { label: 'Reload', click: () => this.reload(itemId) },
      { type: 'separator' },
      {
        label: 'Copy Page Address',
        click: () => {
          void clipboard.writeText(params.pageURL);
        },
      },
      // The system's share menu for the page (macOS), as Safari has it here: also where a narrow pane's bar has no room for its Share button.
      ...(process.platform === 'darwin' && /^https?:\/\//i.test(params.pageURL) ? [{ role: 'shareMenu' as const, sharingItem: { urls: [params.pageURL] } }] : []),
      { label: 'Save as PDF…', click: () => this.deps.savePdf?.(itemId) },
      { label: 'Capture Page…', click: () => this.deps.capturePage?.(itemId) },
      { type: 'separator' },
      { label: 'Inspect Element', click: () => contents.inspectElement(params.x, params.y) },
    );
    const menu = Menu.buildFromTemplate(template);
    // What extensions put there, after Mozel's own entries and set apart from them.
    const added = this.deps.extensionMenu?.(contents, params) ?? [];
    if (added.length > 0) {
      menu.append(new MenuItemClass({ type: 'separator' }));
      for (const entry of added) menu.append(entry);
    }
    const win = this.windowOf(itemId);
    menu.popup(win ? { window: win } : {});
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** Out of the window at the same size: a page there keeps drawing (and can be pictured) and is never laid out again. */
function asideOf(to: Rectangle): Rectangle {
  return { ...to, x: -(to.width + 4000) };
}

/** Whether a place lies (in part) under the sheet of a peeking sidebar. */
function underPeek(stage: Stage, to: Rectangle): boolean {
  if (to.width <= 0 || to.height <= 0) return false;
  return stage.peekHold.some((hold) => to.x < hold.x + hold.width && hold.x < to.x + to.width && to.y < hold.y + hold.height && hold.y < to.y + to.height);
}
