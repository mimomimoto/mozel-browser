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
import { forgetMainFrameMethod, type Lookup, mainFrameMethod, ReconnectWatch } from './reconnect.ts';
import { secureWebPreferences } from './security.ts';
import { userAgentsOf } from './sessions.ts';
import type { AppState } from './state.ts';
import type { CueTarget, SwipeCueView } from './swipe-cue.ts';
import { SwipeRun } from './swipe-run.ts';
import { nextZoom } from '../shared/zoom.ts';
import { bandOf, cursorAtEdge, EDGE_DWELL_MS, EDGE_FLING_MS, flungAt, type EdgeMove, type EdgeSide } from '../shared/edge-reach.ts';

const PAGE_BACKGROUND = '#ffffff';
/** Delay before checking a page's frame after it returns to the screen (it has drawn by then). */
const RETURN_LOOK_MS = 700;

/** Forced dark: invert the page, then invert media back. Coarse, but works on sites without a dark theme. */
const FORCED_DARK_CSS = `
html { background: #121212 !important; filter: invert(1) hue-rotate(180deg) !important; }
img, video, picture, canvas, iframe, svg image, [style*="background-image"], [style*="background:url"] { filter: invert(1) hue-rotate(180deg) !important; }
`;
const CORNER_RADIUS = 8;
/** The longest the old pages stay on the stage after a switch while the incoming page waits for its pane. */
const STAY_MS = 200;
const ERR_ABORTED = -3;
/** A page that does not answer whether it may close (it hangs) is closed after this long. */
const CLOSE_WAIT_MS = 3_000;
/** How long an app-started load or reload is remembered. A page that asks to be kept does so within moments. */
const INTENT_MS = 3_000;
/** After "Leave", the page's next beforeunload is let through for this long (the same navigation, repeated). */
const LET_GO_MS = 5_000;
/** A page let past its beforeunload must show its navigation target within this long, or it was going nowhere. */
const HOLD_MS = 2_000;
/** Chromium's code for an address whose scheme may not be loaded. */
const ERR_DISALLOWED_URL_SCHEME = -301;
/** A page may open one new tab per click or key within this long after the input. */
const POPUP_AFTER_INPUT_MS = 5_000;
const POPUPS_PER_INPUT = 1;
/** Delay before checking a page for video after media starts or stops (several events arrive together). */
const MEDIA_LOOK_MS = 400;
/** Poll interval for whether a tab's video is still in picture in picture (the PiP window's own buttons can close it). */
const PIP_WATCH_MS = 800;
/** Pages with more frames than this are checked in their first ones only. */
const MAX_FRAMES = 40;
/** Input that counts as user intent (pointer moves and wheel do not). */
const USER_INPUT = new Set(['mouseDown', 'mouseUp', 'keyDown', 'rawKeyDown', 'char', 'touchStart', 'touchEnd', 'gestureTap', 'pointerDown', 'pointerUp']);

interface TabManagerDeps {
  /** Extra URLs tabs may show besides http(s), such as loaded extensions' pages. */
  allowUrl?: (url: string) => boolean;
  /** Zoom (percent) to apply to a host: its remembered zoom or the default. */
  zoomFor?: (host: string) => number;
  /** The user zoomed a page: remember it for the host. */
  onZoomChanged?: (host: string, percent: number) => void;
  state: AppState;
  /** The app is quitting: a view destroyed now does not close its tab. */
  leaving?: () => boolean;
  webSession: Session;
  /** The session an item's view lives in (a memory-only one for private spaces). */
  sessionFor?: (itemId: string) => Session;
  isPrivate?: (itemId: string) => boolean;
  /** A prompt link was followed in a page (shared/prompt-link.ts). It only ever opens a draft. */
  onPromptLink?: (url: string) => void;
  broker: PermissionBroker;
  searchTemplate: () => string;
  onStatusUrl: (itemId: string, url: string) => void;
  /**
   * The pointer over this page reached for the window's edge (shared/edge-reach.ts): it rested in the band beside it or
   * was flung at it. The chrome page shows that side's sidebar if hidden.
   */
  onEdge?: (itemId: string, side: EdgeSide) => void;
  /** `focusActive` found no page in front to take the keyboard (or a panel covers it): the chrome window may take it. */
  keyboardToChrome?: () => void;
  onFocus: (itemId: string) => void;
  pasteTargets: () => Array<{ sessionId: string; title: string }>;
  pasteToTerminal: (sessionId: string, text: string) => void;
  /** The conversation the page menu sends to (the one beside the page, else the last used), or null. */
  agentTarget?: (itemId: string) => { threadId: string; title: string } | null;
  /**
   * Opens the send picker at the pointer (main/send-picker.ts). `at` is in window points; `how` says which action it opens
   * on, whether a key opened the menu, the selection, and the view point the menu was opened at.
   */
  openPicker?: (itemId: string, at: { x: number; y: number }, how: { want: PickerAction; keys: boolean; selection: string; element: { x: number; y: number } | null }) => void;
  onFindResult: (itemId: string, result: { activeMatchOrdinal: number; matches: number; finalUpdate: boolean }) => void;
  history: { visit: (url: string) => void; setTitle: (url: string, title: string) => void };
  /** A site icon seen in a non-private tab (⌘T's rows show it). */
  siteIcon?: (url: string, icon: string) => void;
  /** `fromItemId` is the tab whose page asked (a link menu, a selection). The new tab opens in that tab's space. */
  openInNewTab: (url: string, background: boolean, fromItemId?: string) => void;
  /** Open a link as a new pane next to the pane of `itemId`. */
  openLinkBeside?: (itemId: string, url: string) => void;
  /** Hosts the user asked to force dark. */
  isDarkSite?: (host: string) => boolean;
  savePdf?: (itemId: string) => void;
  capturePage?: (itemId: string) => void;
  /** A main-frame navigation started in this webContents (blocked-request counters reset). */
  onMainNavigation?: (webContentsId: number) => void;
  /** A tab's media state changed (main/now-playing.ts): sound started or stopped, play, pause, new document, title. */
  onMedia?: (itemId: string, event: 'started' | 'paused' | 'audible' | 'navigated' | 'title') => void;
  /** Tracker requests blocked on the page shown by this webContents, and whether the site is exempt. */
  blocking?: (webContentsId: number, pageHost: string) => { blocked: number; off: boolean };
  /** A page that asks to be kept (beforeunload) is being left: ask the user. True lets it go. */
  askLeave?: (itemId: string) => Promise<boolean>;
  /** A key or the pointer was pressed in a page. */
  onInput?: (kind: 'key' | 'pointer') => void;
  /** The engine's brand and platform hints, once Mozel's own page has reported them (shared/own-agent.ts). */
  engineHints?: () => EngineHints | null;
  /** An item's view is gone (closed, slept, or recreated in another session). */
  onGone?: (itemId: string) => void;
  /** The page closed itself (window.close()), so its tab should close. */
  onSelfClosed?: (itemId: string) => void;
  /** A page returned to screen in a state that shows nothing (out of the window, no size, or a black frame). Details go to the crash log. */
  onBlankReturn?: (details: string) => void;
  /** The page is one where a provider refuses sign-in because of the browser (shared/refused.ts). */
  onSignInRefused?: (itemId: string, url: string) => void;
  /** New tabs a page opens with no click or key just before. */
  popups?: {
    /** This origin was allowed to. */
    allowed: (origin: string, isPrivate: boolean) => boolean;
    /** One was blocked: ask the user. */
    blocked: (itemId: string, origin: string, url: string) => void;
  };
  /** Setting: a video playing with sound goes into picture in picture when its tab is left. */
  autoPip?: () => boolean;
  /** A tab's contents were created: extensions learn of the tab (main/extension-api.ts). */
  onView?: (itemId: string, contents: WebContents) => void;
  /** What extensions add to the menu of a page (chrome.contextMenus). */
  extensionMenu?: (contents: WebContents, params: ContextMenuParams) => MenuItem[];
  /** The PiP window sent the user back to its tab: bring the tab to the front. */
  showItem?: (itemId: string) => void;
  /** Draws the page-swipe cue over the page under the fingers (main/swipe-cue.ts). */
  swipeCue?: SwipeCueView;
}

interface NavigationDetails {
  url: string;
  isMainFrame?: boolean;
  isSameDocument?: boolean;
  /** The frame to navigate. */
  frame?: WebFrameMain | null;
  preventDefault: () => void;
}

/**
 * A window's stage, where the pages of its space are shown. Each chrome window has one, and its page's reports (stage
 * box, panes, open panel, drag) apply to it alone.
 */
interface Stage {
  readonly key: string;
  readonly win: BrowserWindow;
  bounds: Rectangle;
  paneBounds: Map<string, Rectangle>;
  /** Web items the page currently gives a pane (null until its first report). */
  rendererPanes: Set<string> | null;
  panelOpen: boolean;
  dragging: boolean;
  fullscreenItemId: string | null;
  /** Where a page alone on the stage stands, as the chrome page last reported it (`predictAlone`). */
  alone: Rectangle | null;
  /** The page in full screen put the window into full screen (it was not already): leaving, the window leaves it too. */
  fullscreenEntered: boolean;
  /** While a page is in full screen: what fits it to the window, and what follows the window leaving full screen. */
  fullscreenWatch: { fit: () => void; left: () => void } | null;
  /**
   * Pages replaced by pictures while the stage glides: hidden, by item, with their place when hidden (shown again with a
   * fade only if the place changed).
   */
  pictured: Map<string, { was: Rectangle; look: StagePictureOut }>;
  /** The pictures last given to the chrome page, until it confirms which it shows (`hidePictured`). */
  looks: Map<string, StagePictureOut>;
  /** Fallback that shows pictured pages again if the chrome page does not (it should, when its glide ends). */
  pictureTimer: ReturnType<typeof setTimeout> | null;
}

export class TabManager {
  private views = new Map<string, WebContentsView>();
  /** Per page, the edge watch's pointer state (`edgeWatch`). */
  private edges = new Map<string, { moves: EdgeMove[]; held: boolean; dwell: NodeJS.Timeout | null; dwellSide: EdgeSide | null }>();
  /**
   * Views whose page has not committed yet. They stay outside the window until then, because a view that has drawn
   * nothing shows the bare desktop instead of the chrome under it (lighter than the surrounding glass).
   */
  private readonly unborn = new Set<string>();
  /**
   * When switching to a page whose pane the chrome has not reported yet (another tab, a split, a single page after a
   * split), the old pages stay until it is placed, at most `STAY_MS`. Hiding them at once would leave the stage empty for
   * a frame or two, flashing black in dark mode and white in light mode at every tab switch.
   */
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private holdUntil = 0;
  private stages = new Map<string, Stage>();
  /** The window each non-popped view is in: the one showing its space, or the last one that did. */
  private hosts = new Map<string, BrowserWindow>();
  /** Items shown in reader view: their native view stays hidden under the reader DOM. */
  private readers = new Set<string>();
  private thumbs = new Map<string, { image: string; at: number }>();
  private lastShownAt = new Map<string, number>();
  /** Pages the pointer has moved over since they came into view (see `update-target-url`). */
  private pointerOn = new Set<string>();
  /** The status line text last reported for each tab. */
  private named = new Map<string, string>();
  /** Items shown in their own window; their view lives in that window's contentView. */
  private popped = new Map<string, BrowserWindow>();
  /**
   * Tabs asked to close that wait for their page's answer. `asked`: the page answered by asking the user, so the hang
   * timeout stops. `leave`: the user lets it go (the wait restarts for the unload). `stay`: the user keeps the page.
   */
  private closing = new Map<string, { promise: Promise<boolean>; asked: () => void; leave: () => void; stay: () => void; go: () => void }>();
  /**
   * Leaving a page that asks to be kept. Chromium needs the beforeunload answer at once (`will-prevent-unload` cannot
   * wait), but Mozel asks with a card answered later. So the page stays for now, and the navigation is repeated after
   * the user picks "Leave":
   * - navigations the app started (a load, a reload, a history step, a close) are remembered here (`intents`, `closing`)
   *   and repeated;
   * - navigations the page started (a link, a script, a form) are let past beforeunload and held where they show their
   *   target (`will-frame-navigate`), then loaded from there.
   * On Electron 45.3.1 a link, location.assign, location.href, location.reload(), get and post forms, history.back() and
   * go(), window.open(…, '_self'), a timer, a frame navigating the top and a navigated frame all show up there after
   * beforeunload, and the page is intact while held. Two differences from a browser: a posted form reloads as a plain
   * GET, and a page that calls window.close() while asking to be kept is let go.
   */
  private intents = new Map<string, { again: () => void; timer: ReturnType<typeof setTimeout> }>();
  /** Tabs the user let go: their page's next beforeunload is let through. */
  private letGo = new Map<string, ReturnType<typeof setTimeout>>();
  /** When the user last clicked or typed in each tab's page, from input Chromium gives main (never synthetic page events). */
  private inputAt = new Map<string, number>();
  /** Tabs let past beforeunload so their navigation shows its target: held until this time. */
  private heldUntil = new Map<string, number>();
  /** Tabs with "Leave this page?" shown: the page stays until answered and is not asked twice. */
  private leaveAsked = new Set<string>();
  /** webContents id → key of the forced-dark stylesheet currently inserted. */
  private darkKeys = new Map<number, string>();
  /** Tabs with a video in PiP: the frame holding the video, and whether it went automatically (the tab was left). */
  private pips = new Map<string, { frame: WebFrameMain; auto: boolean }>();
  private pipTimer: ReturnType<typeof setInterval> | null = null;
  private mediaTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The tabs on screen at the last visibility pass. */
  private inSight = new Set<string>();
  /** Pages that failed for lack of network, reloaded when it returns (main/reconnect.ts). */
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
    lookup: (itemId, url) => this.lookUpHost(itemId, url),
  });

  private readonly deps: TabManagerDeps;

  constructor(deps: TabManagerDeps) {
    this.deps = deps;
  }

  // ----- stages: one per window ---------------------------------------------------

  /** A chrome window opened: its space's pages will show in it. */
  addStage(key: string, win: BrowserWindow): void {
    this.stages.set(key, { key, win, bounds: { x: 0, y: 0, width: 0, height: 0 }, paneBounds: new Map(), rendererPanes: null, panelOpen: false, dragging: false, fullscreenItemId: null, alone: null, fullscreenEntered: false, fullscreenWatch: null, pictured: new Map(), looks: new Map(), pictureTimer: null });
  }

  /** A chrome window closes: its pages leave it and live on hidden until their space is shown again or closed. */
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

  /** The stage of the window in use (whose page asked, or the frontmost). */
  private stageHere(): Stage | undefined {
    const key = this.deps.state.windowHere();
    return this.stages.get(key) ?? [...this.stages.values()].at(-1);
  }

  /**
   * Watches the pointer over a page for the window's edge: resting in the band beside an edge, or flung past the page's
   * edge, shows that side's sidebar, as the chrome page's edge strip does. Never while a button is held (dragging a
   * selection) or for a full-screen page.
   */
  private edgeWatch(itemId: string, mouse: Electron.MouseInputEvent): void {
    // Cheap per move (the host window and its bounds). The stage is looked up only when reporting.
    const win = this.hosts.get(itemId);
    const view = this.views.get(itemId);
    if (!win || !view || win.isDestroyed()) return;
    const box = view.getBounds();
    // A page outside the window (a picture fills its pane) is not under the pointer.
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
    // Not for a full-screen page (its view is the whole window), nor one whose window now shows another space.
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
    // Flung past the page: the pointer's current position (the gap beside the stage, or past a display edge) tells
    // whether it reached the edge. Rechecked while it may still be moving.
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

  /** The stage of the window showing the item's space, if any. */
  private stageOf(itemId: string): Stage | undefined {
    const space = this.deps.state.spaceOfItem(itemId);
    const key = space ? this.deps.state.windowShowing(space.id) : null;
    return key ? this.stages.get(key) : undefined;
  }

  /** Puts a view into a window, removing it from its previous one (a view is in one window at a time). */
  private host(itemId: string, view: WebContentsView, win: BrowserWindow): void {
    if (this.hosts.get(itemId) === win) return;
    const was = this.hosts.get(itemId);
    if (was && !was.isDestroyed()) was.contentView.removeChildView(view);
    win.contentView.addChildView(view);
    this.hosts.set(itemId, win);
  }

  /** Removes a view from its window. */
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
   * The window and view showing a tab's page on a stage (not popped out), which an agent's layer covers
   * (main/agent-layer.ts). Null when there is none.
   */
  pageView(itemId: string): { win: BrowserWindow; page: WebContentsView } | null {
    const page = this.views.get(itemId);
    const win = this.hosts.get(itemId);
    if (!page || !win || win.isDestroyed() || this.popped.has(itemId) || this.readers.has(itemId)) return null;
    return { win, page };
  }

  /** The web pages on screen in the main window, with their view bounds (for the sidebar's mirror, main/page-mirror.ts). */
  shown(): Array<{ itemId: string; contents: WebContents; bounds: Rectangle }> {
    const out: Array<{ itemId: string; contents: WebContents; bounds: Rectangle }> = [];
    for (const [itemId, view] of this.views) {
      if (this.popped.has(itemId) || view.webContents.isDestroyed() || !view.getVisible()) continue;
      const bounds = view.getBounds();
      if (bounds.width > 0 && bounds.height > 0) out.push({ itemId, contents: view.webContents, bounds });
    }
    return out;
  }

  /** The window showing the item's page: its own window if popped out, else its space's chrome window (or the one in use). */
  windowOf(itemId: string): BrowserWindow | null {
    const win = this.popped.get(itemId);
    if (win && !win.isDestroyed()) return win;
    return (this.stageOf(itemId) ?? this.stageHere())?.win ?? null;
  }

  /** The tab's own window (a pop-out or a little window), or null. */
  poppedWindow(itemId: string): BrowserWindow | null {
    const win = this.popped.get(itemId);
    return win && !win.isDestroyed() ? win : null;
  }

  /** Where the swipe cue for this tab's page goes: its window, over its view. */
  private cueTarget(itemId: string): CueTarget | null {
    const view = this.views.get(itemId);
    const win = this.popped.get(itemId) ?? this.hosts.get(itemId);
    return view && win && !win.isDestroyed() ? { win, page: view } : null;
  }

  /** The contents of every tab that has one (a sleeping tab has none). */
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
      view = new WebContentsView({ webPreferences: secureWebPreferences({ session: this.sessionFor(itemId), tab: true }) });
      this.register(itemId, view);
    }
    return view;
  }

  private register(itemId: string, view: WebContentsView): void {
    // Zoom is per pane. Chromium's default shares one level per origin, so ⌘+ in one pane of a split would scale every pane
    // on the same site. Site memory (applySiteZoom) still seeds each pane when it lands on a host.
    view.webContents.setZoomMode('isolated');
    // Trackpad pinch magnifies the page (visual zoom, up to 3x). Electron disables it by default. The limits belong to the
    // contents and survive cross-site navigation, reloads and renderer crashes. ⌘+ / ⌘− stay page zoom.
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
    // A page that closes itself (window.close(), which Electron allows any page) closes its tab. Its view has nothing left
    // to show, and kept, the tab would stay in the list forever with every view access failing. Not when the app removed
    // the view, asked the page to close, or is quitting.
    view.webContents.once('destroyed', () => {
      if (this.views.get(itemId) !== view || this.closing.has(itemId) || this.deps.leaving?.() === true) return;
      this.deps.onSelfClosed?.(itemId);
    });
  }

  /** What a tab may load: web addresses, an empty page, and loaded extensions' pages. */
  private mayLoad(url: string): boolean {
    return decideNavigation(url).action === 'allow' || Boolean(this.deps.allowUrl?.(url));
  }

  /**
   * Every app-started load goes through here, whoever asked (the address field, a favorite, a saved split, a tab restored
   * from the state file or an import). An address the policy refuses shows as an error and never reaches a web view.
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
   * A load an agent requests in a tab lent to it (main/agent-browser.ts), treated as app-started like the address field,
   * so a page that asks to be kept asks the user and the load repeats on "Leave". Without the intent the page would be
   * let past beforeunload (held only where its own navigation shows its target) and the user's unsaved input would be lost.
   */
  loadLent(itemId: string, url: string): Promise<void> {
    const contents = this.views.get(itemId)?.webContents;
    if (!contents) return Promise.reject(new Error('The tab is gone.'));
    this.intend(itemId, () => this.navigate(itemId, url));
    return contents.loadURL(url);
  }

  /** "Leave this page?" is shown for this tab. */
  askingToLeave(itemId: string): boolean {
    return this.leaveAsked.has(itemId);
  }

  /**
   * When the user last clicked or typed in the page of `itemId` (including a cross-site frame in it), 0 if never. Only real
   * input counts: main receives it before the page, and nothing a page script synthesizes reaches it.
   */
  lastInput(itemId: string): number {
    return this.inputAt.get(itemId) ?? 0;
  }

  /** The app is about to navigate the page of `itemId`. `again` repeats it (see `intents`). */
  private intend(itemId: string, again: () => void): void {
    clearTimeout(this.intents.get(itemId)?.timer);
    this.intents.set(itemId, { again, timer: setTimeout(() => this.intents.delete(itemId), INTENT_MS) });
  }

  /** The user picked "Leave": the page's next beforeunload is let through. */
  private release(itemId: string): void {
    clearTimeout(this.letGo.get(itemId));
    this.letGo.set(itemId, setTimeout(() => this.letGo.delete(itemId), LET_GO_MS));
  }

  /** Shows "Leave this page?" and passes on the answer. A tab closed meanwhile is left alone. */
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
   * A page that asks to be kept is navigating on its own and was let past beforeunload (see `intents`): hold it here,
   * where its target is known, and ask the user. True when held. An address the policy refuses goes nowhere and needs
   * no question.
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

  /** Loads a restored item's address into a view that has shown nothing yet (a pop-out of a never-opened tab). */
  private loadIfEmpty(view: WebContentsView, url: string): void {
    if (url && !view.webContents.getURL() && this.mayLoad(url)) void view.webContents.loadURL(url).catch(() => undefined);
  }

  /** A window of its own for web views. Its own page stays blank, never navigates and opens nothing. */
  private hostWindow(options: BrowserWindowConstructorOptions, session: Session): BrowserWindow {
    const win = new BrowserWindow({ ...options, webPreferences: secureWebPreferences({ session }) });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    void win.loadURL('about:blank'); // the view covers it
    return win;
  }

  /** A single-page window's title names its page; the page chooses only the title text. */
  private popoutTitle(itemId: string, pageTitle: string): string {
    const item = this.deps.state.getItem(itemId);
    const named = (item?.kind === 'web' && item.customTitle) || pageTitle || 'Mozel';
    const host = item?.kind === 'web' && item.url ? displayHost(this.contentsFor(itemId)?.getURL() || item.url) : '';
    return host ? `${host} · ${named}` : named;
  }

  /**
   * Asks a tab's page whether it may close (its `beforeunload`) before the user's close. Most pages say nothing and the
   * view goes at once. A page with unsaved changes makes Chromium ask (`will-prevent-unload`, below) and the user
   * answers. Resolves true when the page is gone or nothing needed asking, false when the user stays.
   */
  requestClose(itemId: string): Promise<boolean> {
    const pending = this.closing.get(itemId);
    if (pending) return pending.promise;
    const contents = this.views.get(itemId)?.webContents;
    // Nothing loaded (a sleeping or never-shown tab, a crashed page): nothing to ask.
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
      // The user lets it go: the caller that requested the close removes the view (no second question).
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
    clearTimeout(this.mediaTimers.get(itemId));
    this.mediaTimers.delete(itemId);
    this.deps.onGone?.(itemId);
    for (const stage of this.stages.values()) if (stage.fullscreenItemId === itemId) stage.fullscreenItemId = null;
    this.unhost(itemId, view);
    // A page that was asked and let go (requestClose) has already closed itself, so its view has no contents left.
    const contents = view.webContents as WebContents | undefined;
    if (contents && !contents.isDestroyed()) contents.close();
  }

  /** Called after every state change: lazily restores views and syncs visibility. */
  onStateChanged(): void {
    // A tab moved across a private space's boundary belongs to its new space's session: its view is recreated there and
    // the page reloads, carrying no cookie or login across.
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
    this.predictAlone();
    this.syncVisibility();
  }

  /**
   * A space that shows one page (no split) and now another: the next page takes the place of a page alone on the stage
   * (the chrome page reported it with the panes) at once. It used to wait for the chrome page to draw the switch, lay
   * the stage out and report the pane (two frames or more, with the old page standing meanwhile). The chrome page's next
   * report confirms the place, or corrects it.
   */
  private predictAlone(): void {
    for (const stage of this.stages.values()) {
      if (!stage.alone || stage.rendererPanes === null || stage.panelOpen || stage.dragging || stage.fullscreenItemId !== null) continue;
      const spaceId = this.deps.state.spaceShownIn(stage.key);
      const space = spaceId ? this.deps.state.getSpace(spaceId) : undefined;
      if (!space || space.layout || !space.activeItemId) continue;
      const itemId = space.activeItemId;
      if (stage.paneBounds.has(itemId)) continue;
      const item = this.deps.state.getItem(itemId);
      // A page with its conversation panel open is narrower: it waits for the chrome page's report.
      if (item?.kind !== 'web' || item.pageChat?.open) continue;
      stage.paneBounds.set(itemId, stage.alone);
      stage.rendererPanes.add(itemId);
      const view = this.views.get(itemId);
      if (view && this.hosts.get(itemId) === stage.win) this.place(stage, itemId, view);
    }
  }

  /** Items whose web view should be on screen in a window: every pane of its space's layout, or the active item. */
  private visibleIn(stage: Stage): string[] {
    const spaceId = this.deps.state.spaceShownIn(stage.key);
    const space = spaceId ? this.deps.state.getSpace(spaceId) : undefined;
    if (!space) return [];
    if (space.layout) {
      const ids = [...space.layout.itemIds];
      const reported = stage.rendererPanes;
      if (!reported) return ids;
      // Non-web items never get a pane rectangle; only web items the renderer hid are filtered.
      return ids.filter((id) => this.deps.state.getItem(id)?.kind !== 'web' || reported.has(id));
    }
    return space.activeItemId ? [space.activeItemId] : [];
  }

  /**
   * Asks the tab's own resolver whether a failed page's host resolves now, past Chromium's cache (main/reconnect.ts).
   * Never when the page goes through a proxy: the proxy resolves its names, and a lookup here would tell the local
   * resolver what the proxy keeps from it.
   */
  private async lookUpHost(itemId: string, url: string): Promise<Lookup> {
    const contents = this.views.get(itemId)?.webContents;
    if (!contents || contents.isDestroyed()) return 'skip';
    let host: string;
    try {
      host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    } catch {
      return 'skip';
    }
    if (!host) return 'skip';
    const ses = contents.session;
    if ((await ses.resolveProxy(url).catch(() => '')).trim() !== 'DIRECT') return 'skip';
    return ses.resolveHost(host, { cacheUsage: 'disallowed' }).then(
      (found) => (found.endpoints.length > 0 ? 'resolves' : 'fails'),
      () => 'fails',
    );
  }

  /** Whether the user can see a tab now: in front (or in the split) of a shown window, or in its own window. */
  private shownNow(itemId: string): boolean {
    const own = this.popped.get(itemId);
    if (own) return !own.isDestroyed() && own.isVisible() && !own.isMinimized();
    for (const stage of this.stages.values()) {
      if (stage.win.isDestroyed() || !stage.win.isVisible() || stage.win.isMinimized()) continue;
      if (this.wantedIn(stage).includes(itemId)) return true;
    }
    return false;
  }

  /** What the stage should show by state alone: the split's panes or the front item (before the chrome's report filters it). */
  private wantedIn(stage: Stage): string[] {
    const spaceId = this.deps.state.spaceShownIn(stage.key);
    const space = spaceId ? this.deps.state.getSpace(spaceId) : undefined;
    if (!space) return [];
    if (space.layout) return [...space.layout.itemIds];
    return space.activeItemId ? [space.activeItemId] : [];
  }

  /** The views on this window's stage (not popped out). */
  private viewsIn(stage: Stage): Array<[string, WebContentsView]> {
    return [...this.views].filter(([itemId]) => !this.popped.has(itemId) && this.hosts.get(itemId) === stage.win);
  }

  /**
   * Places a stage page in its pane, or over the whole stage. A pictured page stays outside the window until the glide
   * ends. A peeking sidebar changes nothing here: it is a window of its own over the page (main/sheet-window.ts).
   */
  private place(stage: Stage, itemId: string, view: WebContentsView): void {
    if (stage.pictured.has(itemId)) return;
    view.setBounds(stage.paneBounds.get(itemId) ?? stage.bounds);
  }

  // ----- layout -----------------------------------------------------------------

  /** The stage's box in the window in use (its page reported it). */
  setBounds(bounds: Rectangle): void {
    const stage = this.stageHere();
    if (!stage) return;
    stage.bounds = bounds;
    if (stage.fullscreenItemId) return;
    // A page pictured for a glide stays outside the window until the glide ends.
    for (const [itemId, view] of this.viewsIn(stage)) this.place(stage, itemId, view);
  }

  /** The stage box of the window in use, in window points, as its page last reported (null before the first report). */
  stageBox(): Rectangle | null {
    const bounds = this.stageHere()?.bounds;
    return bounds && bounds.width > 0 && bounds.height > 0 ? { ...bounds } : null;
  }

  // ----- pop-out windows -------------------------------------------------------------

  /**
   * Moves the item's view into `win`, filling it below `top` pixels (the little window's strip). The view counts as
   * popped out; closing the window or `popin` returns it.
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

  /** Moves the item's view into a plain window of its own (for a second monitor, a reference page). */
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

  /** Returns the view to its space's chrome window (and closes the pop-out unless already gone). */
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
  setPanes(panes: Array<{ itemId: string } & Rectangle>, alone: Rectangle | null = null): void {
    const stage = this.stageHere();
    if (!stage) return;
    stage.alone = alone;
    stage.paneBounds.clear();
    for (const pane of panes) stage.paneBounds.set(pane.itemId, { x: pane.x, y: pane.y, width: pane.width, height: pane.height });
    stage.rendererPanes = new Set(panes.map((p) => p.itemId));
    if (stage.fullscreenItemId) return;
    for (const [itemId, view] of this.viewsIn(stage)) this.place(stage, itemId, view);
    // In focus mode the renderer reports one pane: the others must hide, not fall back to the whole content area.
    this.onStateChanged();
  }

  setPanel(open: boolean): void {
    const stage = this.stageHere();
    if (!stage) return;
    stage.panelOpen = open;
    this.syncVisibility();
  }

  /**
   * Pictures of the pages on the stage of the window in use, shown by the chrome page in their panes while the stage
   * glides. Each has its size in points and its edge colours for a pane of another width (`readEdges`). A page already
   * pictured, out of sight, or not captured within 250 ms gets none and follows its pane as before. Nothing moves here:
   * the chrome page places the pictures first (`hidePictured`).
   */
  async pictures(options: { itemIds?: readonly string[] | undefined } = {}): Promise<StagePictureOut[]> {
    const stage = this.stageHere();
    if (!stage || stage.fullscreenItemId || stage.panelOpen || stage.dragging) return [];
    // A page playing video is not pictured: its video would freeze for the whole glide and then jump. It follows its pane
    // frame by frame instead.
    const playing = (itemId: string): boolean => {
      const item = this.deps.state.getItem(itemId);
      return item?.kind === 'web' && item.video === true;
    };
    const asked = options.itemIds ? new Set(options.itemIds) : null;
    const shown = this.viewsIn(stage).filter(([itemId, view]) => (!asked || asked.has(itemId)) && view.getVisible() && !stage.pictured.has(itemId) && !view.webContents.isDestroyed() && !playing(itemId));
    const taken = await Promise.all(
      shown.map(async ([itemId, view]) => {
        const bounds = view.getBounds();
        if (bounds.width < 2 || bounds.height < 2) return null;
        const image = await Promise.race([view.webContents.capturePage().catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), 250))]);
        if (!image || image.isEmpty()) return null;
        const size = image.getSize();
        // Copy only the rows the edges are read from: copying the whole bitmap takes about 45 ms on a 2x screen.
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
   * The chrome page now shows these pages' pictures, so their views move outside the window until `showPictured`. They
   * are moved, not hidden: a hidden page drops its frames and returns blank for two frames, while one outside the window
   * keeps drawing and stays "visible" to itself. Nothing else places them meanwhile.
   */
  hidePictured(itemIds: string[]): void {
    const stage = this.stageHere();
    if (!stage) return;
    for (const itemId of itemIds) {
      const view = this.views.get(itemId);
      const look = stage.looks.get(itemId);
      if (!view || !look || this.hosts.get(itemId) !== stage.win || this.popped.has(itemId)) continue;
      // A page already outside the window keeps the place it returns to.
      const was = stage.pictured.get(itemId)?.was ?? view.getBounds();
      stage.pictured.set(itemId, { was, look });
      view.setBounds(asideOf(was));
    }
    if (stage.pictureTimer) clearTimeout(stage.pictureTimer);
    // A glide lasts a few hundred milliseconds, so the pages return regardless of the chrome page.
    stage.pictureTimer = setTimeout(() => void this.showPictured(stage), 3000);
  }

  /**
   * The glide ended: pages return to their last places. A page whose place changed is first covered, inside its own
   * document while still outside the window, by its held picture (a closed shadow root above everything, with the page's
   * edge colour around it), so the frame it shows on return is the picture. Then it gets its place, lays out under the
   * cover, and after two drawn frames the cover fades out over 140 ms, so the old layout turns into the new one instead of
   * swapping in one frame. Where the cover cannot be placed (a page that refuses it), the page simply returns. Resolves
   * when every fade has ended.
   */
  async showPictured(of?: Stage): Promise<void> {
    const stage = of ?? this.stageHere();
    if (!stage || stage.pictured.size === 0) return;
    if (stage.pictureTimer) clearTimeout(stage.pictureTimer);
    stage.pictureTimer = null;
    const back = [...stage.pictured];
    stage.pictured.clear();
    stage.looks.clear();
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
        // Not covered in time (a busy page runs the script late): it must never cover now, and anything already up comes down.
        if (moved && !covered) {
          void contents.executeJavaScriptInIsolatedWorld(STAGE_PICTURE_WORLD, [{ code: cancelCoverScript(token) }]).catch(() => undefined);
          void contents.executeJavaScriptInIsolatedWorld(STAGE_PICTURE_WORLD, [{ code: UNCOVER_SCRIPT }]).catch(() => undefined);
        }
        if (covered) view.setBackgroundColor(look.anchor === 'center' ? look.left : look.right);
        if (this.hosts.get(itemId) === stage.win && !this.popped.has(itemId) && to) view.setBounds(to);
        if (!covered) return;
        await ask(contents, PAINTED_SCRIPT, 400);
        await ask(contents, UNCOVER_SCRIPT, 600);
        if (!contents.isDestroyed()) view.setBackgroundColor(PAGE_BACKGROUND);
      }),
    );
  }

  /** While a sidebar item is dragged, web views step aside so panes can receive the drop. */
  setDragging(active: boolean): void {
    const stage = this.stageHere();
    if (!stage || stage.dragging === active) return;
    stage.dragging = active;
    this.syncVisibility();
  }

  /** A page stops being pictured and gets its place again (without the cover a glide's end uses). */
  private unpicture(stage: Stage, itemId: string): void {
    stage.pictured.delete(itemId);
    stage.looks.delete(itemId);
    const view = this.views.get(itemId);
    if (view && !view.webContents.isDestroyed() && this.hosts.get(itemId) === stage.win && !this.popped.has(itemId) && stage.fullscreenItemId === null) this.place(stage, itemId, view);
  }

  /**
   * Checks a page just shown again: if it is where nothing of it shows (outside the window, no size), or its first
   * frames are black while not loading, main logs what it sees to the crash log so the next dark pane has an explanation.
   * One left outside the window with nothing holding it there gets its place.
   */
  private lookAtReturn(stage: Stage, itemId: string, view: WebContentsView): void {
    const say = (why: string): void => {
      const contents = view.webContents;
      const b = view.getBounds();
      const details = `${why}: bounds ${b.x},${b.y} ${b.width}x${b.height}, visible ${view.getVisible()}, in window ${this.hosts.get(itemId) === stage.win && stage.win.contentView.children.includes(view)}, pictured ${stage.pictured.has(itemId)}, crashed ${contents.isDestroyed() ? 'destroyed' : contents.isCrashed()}, pid ${contents.isDestroyed() ? 0 : contents.getOSProcessId()}`;
      console.warn(`[tabs] a page came back showing nothing (${details})`);
      this.deps.onBlankReturn?.(details);
    };
    const b = view.getBounds();
    if (b.width < 2 || b.height < 2) say('no size');
    else if (b.x + b.width <= 0 && !stage.pictured.has(itemId)) {
      say('out of the window');
      this.place(stage, itemId, view);
    }
    // A frame a moment later, all black while not loading, is worth a log line. Only the middle of the page is taken and
    // read (a black frame is black all over): the whole page, taken and shrunk at every switch, cost main a few ms each.
    setTimeout(() => {
      const contents = view.webContents;
      const item = this.deps.state.getItem(itemId);
      if (contents.isDestroyed() || !view.getVisible() || item?.kind !== 'web' || item.loading || item.crashed || item.error !== null || stage.pictured.has(itemId)) return;
      const box = view.getBounds();
      const side = Math.min(48, box.width, box.height);
      const middle = { x: Math.max(0, Math.round(box.width / 2 - side / 2)), y: Math.max(0, Math.round(box.height / 2 - side / 2)), width: side, height: side };
      void Promise.race([contents.capturePage(middle).catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), 500))]).then((image) => {
        if (!image || image.isEmpty()) return;
        const pixels = image.toBitmap();
        let dark = true;
        for (let i = 0; i + 2 < pixels.length && dark; i += 4) if (pixels[i]! > 8 || pixels[i + 1]! > 8 || pixels[i + 2]! > 8) dark = false;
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
    // A page waiting only for its pane (not still loading) keeps the old pages on that stage. Panes a split will show count
    // before the chrome reports them; `visibleIn` leaves them out until then.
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
    // A pictured page stays outside the window only while its picture fills its pane. Once the stage shows something else
    // there, the chrome page drops the picture and may never ask for the page back, so it returns to the window now
    // (hidden) and is in place when chosen again.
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
      // A page goes in the window showing its space. One whose space no window shows stays hidden where it was.
      const stage = stageOfShown.get(itemId) ?? this.stageOf(itemId);
      if (stage && this.hosts.get(itemId) !== stage.win) {
        this.host(itemId, view, stage.win);
        this.place(stage, itemId, view);
      }
      const item = this.deps.state.getItem(itemId);
      const showable = item?.kind === 'web' && item.error === null && !item.crashed && !this.readers.has(itemId);
      // A page is shown only once the renderer reported its pane. Before that it would cover the whole stage, bar included,
      // for a frame or two, and the bar would show a lighter band.
      const placed = stage !== undefined && (stage.rendererPanes === null || stage.fullscreenItemId === itemId || stage.paneBounds.has(itemId)) && !this.unborn.has(itemId);
      let show = stage !== undefined && !stage.panelOpen && !stage.dragging && visible.has(itemId) && showable && placed;
      // Switched away while the incoming page is not placed yet: it stays a moment where it was.
      if (!show && holding && stage !== undefined && waiting.has(stage) && !wanted.get(stage)?.has(itemId) && showable && view.getVisible() && this.hosts.get(itemId) === stage.win) show = true;
      const wasShown = view.getVisible();
      view.setVisible(show);
      if (show && !wasShown && stage) this.lookAtReturn(stage, itemId, view);
      // Out of view, the pointer is no longer on it whatever the page believes, the status line drops it, and its swipe cue
      // hides.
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

  /** Each frame's report about its videos. A frame that cannot be queried reports nothing. */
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

  /** Media started or stopped in a tab: shortly after, ask the page whether a video plays. */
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

  /** Moves the tab's video into picture in picture, or back. 'none' when the page has no video (or it would not go). */
  async togglePip(itemId: string): Promise<'entered' | 'left' | 'none'> {
    if (this.pips.has(itemId)) {
      await this.leavePip(itemId);
      return 'left';
    }
    // Already out through the page's own button: the same control brings it back.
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
      // `true` runs it as a user gesture, as the page's own button click would be.
      went = (await frame.executeJavaScript(at ? pipEnterAt(at.x, at.y) : pipEnter(!auto), true)) === true;
    } catch {
      went = false;
    }
    if (!went || !this.views.has(itemId)) return false;
    // There is one PiP window: the video previously in it returns to its page, and that tab stays where it is.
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
      // The frame is gone, and its PiP window with it.
    }
    if (this.views.has(itemId)) this.deps.state.updateItem<WebItem>(itemId, { pip: false });
  }

  /**
   * The PiP window has its own buttons and Mozel is not told when they are pressed, so each tab with a video out is
   * polled. If it is no longer out while still playing and its tab is off screen, that was the window's "back to tab",
   * so the tab comes to the front. (Its close button stops the video.)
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
      // Unless another page's video took the window (a page's own button can): then nobody asked to go back.
      if (look?.playing && !this.inSight.has(itemId) && !(await this.anotherIsOut(itemId))) this.deps.showItem?.(itemId);
    }
    if (this.pips.size === 0 && this.pipTimer) {
      clearInterval(this.pipTimer);
      this.pipTimer = null;
    }
  }

  /** Whether another tab's video is in PiP now. */
  private async anotherIsOut(itemId: string): Promise<boolean> {
    for (const [otherId, view] of this.views) {
      if (otherId === itemId) continue;
      if ((await this.lookForVideo(view.webContents)).some(({ look }) => look.inPip)) return true;
    }
    return false;
  }

  /**
   * The set of on-screen tabs changed. A tab left while its video plays with sound sends the video to PiP (a setting; a
   * page that opts out is respected). A tab that returns takes back a video that left that way.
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
   * Sleep: a web tab hidden longer than `maxAgeMs` drops its renderer to free memory. The item stays in the sidebar,
   * marked asleep, and reloads when shown. Tabs playing audio, in the current layout, or active never sleep.
   */
  sleepStale(maxAgeMs: number, now = Date.now()): number {
    // A closed tab's picture and time are forgotten (they were kept for as long as the app ran: a 360 px JPEG each).
    for (const itemId of [...this.thumbs.keys()]) if (!this.deps.state.getItem(itemId)) this.thumbs.delete(itemId);
    for (const itemId of [...this.lastShownAt.keys()]) if (!this.deps.state.getItem(itemId)) this.lastShownAt.delete(itemId);
    const visible = new Set([...this.stages.values()].flatMap((stage) => this.visibleIn(stage)));
    let slept = 0;
    for (const [itemId, view] of [...this.views]) {
      const item = this.deps.state.getItem(itemId);
      // Anything playing never sleeps: sound, or a video in PiP.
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

  /** The page's last thumbnail for the sidebar's hover preview (may be stale or missing). */
  thumbnail(itemId: string): string | null {
    return this.thumbs.get(itemId)?.image ?? null;
  }

  /**
   * Captures a small JPEG of a visible view. Hidden views cannot be captured (and the call can hang), so this runs only for
   * on-screen views, with a short timeout.
   */
  private captureThumb(itemId: string): void {
    const view = this.views.get(itemId);
    if (!view || !view.getVisible() || view.webContents.isDestroyed() || view.webContents.isLoading()) return;
    // Nobody sees a page in a hidden or minimised window change: its last picture stands.
    const win = this.hosts.get(itemId);
    if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return;
    const bounds = view.getBounds();
    if (bounds.width < 50 || bounds.height < 50) return;
    const capture = view.webContents.capturePage();
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 800));
    void Promise.race([capture, timeout])
      .then((image) => {
        if (!image || image.isEmpty()) return;
        const small = image.resize({ width: 360, quality: 'better' });
        this.thumbs.set(itemId, { image: `data:image/jpeg;base64,${small.toJPEG(72).toString('base64')}`, at: Date.now() });
      })
      .catch(() => undefined);
  }

  focusActive(): void {
    const contents = this.activeContents();
    if (contents && !this.stageHere()?.panelOpen) contents.focus();
    else this.deps.keyboardToChrome?.();
  }

  /**
   * A page asked for full screen (a video's button): it fills the window, and the window goes full screen unless it was
   * already. Only Mozel moves the window (`disableHtmlFullscreenWindowResize`): Electron toggling it as well left a
   * window that was full screen already out of it at the next request. The page is fitted again whenever the window's
   * size changes: fitted once, as the window began to grow, it stayed at the window's old size in a corner of the screen.
   */
  private enterFullscreen(itemId: string): void {
    const view = this.views.get(itemId);
    const stage = this.stageOf(itemId);
    if (!view || !stage || this.popped.has(itemId) || stage.fullscreenItemId === itemId) return;
    if (stage.fullscreenItemId) this.leaveFullscreen(stage.fullscreenItemId);
    stage.fullscreenItemId = itemId;
    view.setBorderRadius(0);
    stage.win.contentView.addChildView(view); // re-adding moves it to the top
    const fit = (): void => {
      if (stage.fullscreenItemId !== itemId || stage.win.isDestroyed() || view.webContents.isDestroyed()) return;
      const [width, height] = stage.win.getContentSize();
      view.setBounds({ x: 0, y: 0, width: width ?? 0, height: height ?? 0 });
    };
    // The window left full screen by the user (its green button, the View menu): the page leaves its full screen too.
    const left = (): void => {
      if (stage.fullscreenItemId !== itemId || view.webContents.isDestroyed()) return;
      stage.fullscreenEntered = false;
      void view.webContents.executeJavaScript('document.exitFullscreen?.()').catch(() => undefined);
    };
    stage.fullscreenWatch = { fit, left };
    stage.win.on('resize', fit);
    stage.win.on('enter-full-screen', fit);
    stage.win.on('leave-full-screen', left);
    fit();
    stage.fullscreenEntered = !stage.win.isFullScreen();
    if (stage.fullscreenEntered) stage.win.setFullScreen(true);
  }

  private leaveFullscreen(itemId: string): void {
    const stage = [...this.stages.values()].find((one) => one.fullscreenItemId === itemId);
    if (!stage) return;
    stage.fullscreenItemId = null;
    const watch = stage.fullscreenWatch;
    stage.fullscreenWatch = null;
    if (watch && !stage.win.isDestroyed()) {
      stage.win.removeListener('resize', watch.fit);
      stage.win.removeListener('enter-full-screen', watch.fit);
      stage.win.removeListener('leave-full-screen', watch.left);
    }
    const view = this.views.get(itemId);
    if (view) {
      view.setBorderRadius(CORNER_RADIUS);
      view.setBounds(stage.paneBounds.get(itemId) ?? stage.bounds);
    }
    // A window that was full screen before the page asked stays full screen.
    if (stage.fullscreenEntered && !stage.win.isDestroyed() && stage.win.isFullScreen()) stage.win.setFullScreen(false);
    stage.fullscreenEntered = false;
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
    // Reload is the user's way out of a blank page: a page still outside the window as a picture, with no glide holding
    // it, returns to its place first.
    const stage = this.stageOf(itemId);
    if (stage && stage.pictured.has(itemId) && stage.pictureTimer === null) this.unpicture(stage, itemId);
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
    // The next round browser zoom step (shared/zoom.ts), not half a zoom level: 90, 100, 110, never 104.
    else target.setZoomFactor(nextZoom(Math.round(target.getZoomFactor() * 100), delta > 0 ? 'in' : 'out') / 100);
    const percent = Math.round(target.getZoomFactor() * 100);
    const id = itemId ?? this.deps.state.getActiveItem()?.id;
    if (id) this.deps.state.updateItem<WebItem>(id, { zoom: percent });
    // Zoom is remembered per site, except in a private space (the host name would go to disk).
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
      /* about:blank and similar */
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
      /* the page went away midway */
    }
  }

  /** The dark-site list changed: every open page follows it. */
  refreshDark(): void {
    for (const view of this.views.values()) void this.applyDark(view.webContents);
  }

  /** The host of the page a webContents shows (for the blocker's first-party and allow-list checks). */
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

    // A new tab requires a click or key in this page just before, as in browsers. A page that opens windows on its own
    // gets one question in the sidebar instead of tabs.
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
    // A two-finger sideways swipe over the page goes back or forward, unless the page handles it itself, with a cue at the
    // page's edge meanwhile (main/swipe-run.ts, main/swipe-cue.ts). The page's script reports how far the run has gone
    // (shared/page-swipe.ts). It is asked shortly after a wheel event reaches the page, and again while the run is undecided.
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
    // `input-event` reports only input to the page's own frame. A click or key inside a cross-site frame (a sign-in
    // button, a payment widget: a separate process) is reported only by these two, and is still the user's.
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
      // A page from an agent's folder opens only pages of that folder, so the opener's address goes along.
      const decision = decidePopup(details.url, contents.getURL());
      const origin = originOf(contents.getURL());
      const isPrivate = this.deps.isPrivate?.(itemId) ?? false;
      if (decision === 'external') {
        // A prompt link is Mozel's own: it opens a draft in the New Task card, never another app.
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
      // A page that asks to be kept and navigates on its own was let past beforeunload: here its target is known.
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
      // The opener's address goes along (a page from an agent's folder navigates only within that folder).
      const decision = decideNavigation(details.url, contents.getURL());
      if (decision.action === 'allow') return;
      details.preventDefault();
      // The page asks for itself, so the answer is kept for its origin, not for every site.
      if (decision.action === 'external' && details.url.toLowerCase().startsWith('mozel-prompt:')) this.deps.onPromptLink?.(details.url);
      else if (decision.action === 'external') void this.deps.broker.requestExternal(details.url, itemId, originOf(contents.getURL()), { private: this.deps.isPrivate?.(itemId) ?? false });
    };
    contents.on('will-navigate', (details) => guard(details, true));
    contents.on('will-redirect', (details) => guard(details));
    contents.on('will-frame-navigate', (details) => guard(details, true));
    // The app's navigation is under way, or a new page arrived: nothing is left to repeat.
    contents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      clearTimeout(this.intents.get(itemId)?.timer);
      this.intents.delete(itemId);
    });
    // A page may ask to be kept ("you have unsaved changes"). The user answers in a card beside the address (see
    // `intents` for how a waiting question and a synchronous event fit together).
    contents.on('will-prevent-unload', (event) => {
      const closing = this.closing.get(itemId);
      // The page is not hanging, it asked: however long the user takes, the tab is not closed under the question.
      closing?.asked();
      const released = this.letGo.get(itemId);
      if (!this.deps.askLeave || released) {
        // Nothing to ask, or the user picked "Leave": the page goes.
        clearTimeout(released);
        this.letGo.delete(itemId);
        event.preventDefault();
        closing?.leave();
        return;
      }
      // The question is shown: the page stays until it is answered.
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
      // The page itself is navigating. Its target shows only once it is under way: let it past here and hold it there (`guard`).
      event.preventDefault();
      this.heldUntil.set(itemId, Date.now() + HOLD_MS);
    });

    // "Loading" means the page itself is navigating (what Chromium shows a tab spinner for), not a subframe. Otherwise a page
    // that keeps loading frames (a sign-in frame, an embed, an ad) makes its row, address field and bar blink each time.
    contents.on('did-start-loading', () => {
      if (contents.isLoadingMainFrame()) update({ loading: true, error: null });
    });
    // A main-frame navigation that starts while a subframe is still loading fires no "started loading" of its own, so its
    // navigation event reports it. (Only while something loads: "stopped loading" reports the end.)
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
    // A new document: whatever played in the previous one is gone (the now-playing strip drops the tab).
    contents.on('did-navigate', () => this.deps.onMedia?.(itemId, 'navigated'));
    // Control + mouse wheel requests page zoom. Electron only reports it; the app applies the zoom. Chromium never fires it
    // on macOS, where pinch is the zoom gesture.
    contents.on('zoom-changed', (_event, direction) => this.zoom(direction === 'in' ? 0.5 : -0.5, itemId));
    contents.on('did-stop-loading', () => {
      // The address names the page actually shown. A load that never arrived (stopped, refused by the page it would have
      // replaced, turned into a download) leaves the previous page.
      const item = this.deps.state.getItem(itemId);
      const committed = contents.getURL();
      const stale = item?.kind === 'web' && item.error === null && committed !== '' && committed !== item.url;
      update({ loading: false, ...(stale ? { url: committed } : {}), ...historyFlags() });
      setTimeout(() => this.captureThumb(itemId), 400);
    });
    contents.on('blur', () => this.captureThumb(itemId));
    const thumbTimer = setInterval(() => this.captureThumb(itemId), 20_000);
    contents.once('destroyed', () => clearInterval(thumbTimer));
    // On Google's sign-in a page gets Electron's own user agent, elsewhere the plain one (shared/own-agent.ts). Requests
    // carry it through the session's filter. What scripts read is set through the DevTools protocol while the tab is
    // navigating there, and removed when it leaves: changing the web contents' own user agent aborts a load in progress
    // (a page loads twice, a form submits twice), while this does not.
    let saying = false;
    /** The protocol's reply to the override, while the navigation onto the sign-in is in flight. */
    let entering: Promise<unknown> | null = null;
    const say = (url: string): void => {
      const names = userAgentsOf(contents.session);
      const own = names !== undefined && saysWhatItIs(url);
      if (own === saying || contents.isDestroyed()) return;
      try {
        if (own) {
          // The protocol is held elsewhere (the page's developer tools): the requests still carry the user agent.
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
    // The page that brings a tab onto the sign-in may have run its scripts before the override was set, so it is reloaded
    // once after the protocol answers. Then its scripts read what its request said. Later pages load once.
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
      // A custom tab name belongs to a site: leaving the site drops it.
      const before = this.deps.state.getItem(itemId);
      const leftSite = before?.kind === 'web' && before.customTitle !== null && hostOf(before.url) !== hostOf(url) && before.url !== '';
      // A new page: the previous page's video is gone, and its PiP window with it.
      this.pips.delete(itemId);
      update({ url, favicon: null, crashed: false, video: false, pip: false, ...(leftSite ? { customTitle: null } : {}), ...historyFlags() });
      this.applySiteZoom(itemId, contents, url);
      if (signInRefused(url)) this.deps.onSignInRefused?.(itemId, url);
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) update({ url, ...historyFlags() });
      // The sign-in page reaches its refusal without loading a new document.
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
      // Through the page's own session, so a private tab's icon is never fetched or cached by the persistent one.
      void fetchFaviconDataUrl(contents.session, url).then((data) => {
        if (data && this.views.has(itemId)) update({ favicon: data });
        if (data && !this.deps.isPrivate?.(itemId)) this.deps.siteIcon?.(contents.getURL(), data);
      });
    });
    // The status line at the foot of the sidebar names the link under the pointer (shared/status-link.ts). Chromium reports
    // one address without saying why, including a link that merely has keyboard focus as soon as the page is shown (a tab
    // coming to the front would leave a link named). So a link is named only while the pointer is over this page, and not
    // when the page reports it is the focused link while the pointer is elsewhere. The report is kept, since Chromium sends
    // it once, even if the pointer arrives later.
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
        // The pointer entered the page: ask at once. It moved while a link is named: it may have entered or left the focused
        // link, and Chromium reports nothing new for either, so ask again, a few times per second at most.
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
      // An unreachable page has no icon. One refused before it was shown (an unsafe port) never reaches did-navigate, which
      // clears the icon, so the tab would keep the previous site's.
      update({ loading: false, title: displayHost(url), favicon: null, error: { code, description, url } });
      this.syncVisibility();
      // Failed for lack of network: it reloads by itself once the network returns (a posted form never does).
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
   * window.open popups become tabs, keeping the opener relationship (OAuth flows work). The tab shows the requested
   * address from the start, so it does not say "New Tab" (and the stage does not offer the empty tab's buttons) until
   * the site answers.
   */
  private adoptPopup(openerId: string, options: BrowserWindowConstructorOptions, background: boolean, url: string): WebContents {
    // In the opener's space: the popup shares its session, so it shares its space (a private one stays private).
    const state = this.deps.state;
    const space = state.spaceOfItem(openerId);
    // A page in a space other than the open one does not bring its space forward, unless the user is looking at it (it is
    // in a window of its own).
    const opener = state.getItem(openerId);
    const unseen = space !== undefined && state.windowShowing(space.id) === null && !(opener?.kind === 'web' && opener.poppedOut);
    const item = state.createWebItem('', space ? { background: background || unseen, spaceId: space.id } : { background });
    state.setOpener(item.id, openerId);
    // A window opened by a lent tab's page (a sign-in with another site) belongs to the same lend: Chromium creates it in
    // the conversation's own profile beside its opener, so the tab belongs to that profile too. Otherwise the tab would be
    // the user's, its page would be recreated in the user's profile (`onStateChanged`) without its opener, and a sign-in in
    // it would land in the user's profile and never reach the lent tab.
    if (opener?.kind === 'web' && opener.agent) state.setAgentOf(item.id, { threadId: opener.agent.threadId, lent: opener.agent.lent });
    // Electron passes the guest WebContents it already created for the popup in `options`.
    const guest = (options as { webContents?: WebContents }).webContents;
    const view = guest
      ? new WebContentsView({ webContents: guest })
      : new WebContentsView({ webPreferences: secureWebPreferences({ session: this.sessionFor(item.id), tab: true }) });
    this.register(item.id, view);
    // Set after the view exists: an address on a tab without a view is one to load (onStateChanged), and the guest loads it
    // itself. An empty window (`window.open()`, then written by its opener) keeps no address.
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
    // A conversation can take what the page has: the selected text, the element under the pointer, the address, and how
    // the page looks. One entry opens the send picker at the pointer, on the action the pointer was on, listing every
    // conversation of the space with its figure and project.
    const agent = this.deps.agentTarget?.(itemId) ?? null;
    if (agent && !params.isEditable) {
      const selected = params.selectionText.trim();
      // What the pointer is on, in the page itself (a subframe is another document and is not asked).
      const onElement = !params.frame || params.frame === contents.mainFrame;
      // A right-click on a word selects that word (macOS). A multi-word selection is the user's and wins; a single word
      // defaults to the element, with the selection one click away in the picker.
      const entry = contextEntry(/\s/.test(selected), onElement);
      const box = this.views.get(itemId)?.getBounds() ?? { x: 0, y: 0 };
      const at = { x: box.x + params.x, y: box.y + params.y };
      const how = (want: PickerAction) => ({ want, keys: params.menuSourceType === 'keyboard', selection: selected, element: onElement ? { x: params.x, y: params.y } : null });
      template.push(
        { label: entry.label, click: () => this.deps.openPicker?.(itemId, at, how(entry.want)) },
        // Pointing at page parts also goes to a conversation: the picker, with pointing chosen, says which.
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
      // The system share menu for the page (macOS), also useful where a narrow pane's bar has no room for its Share button.
      ...(process.platform === 'darwin' && /^https?:\/\//i.test(params.pageURL) ? [{ role: 'shareMenu' as const, sharingItem: { urls: [params.pageURL] } }] : []),
      { label: 'Save as PDF…', click: () => this.deps.savePdf?.(itemId) },
      { label: 'Capture Page…', click: () => this.deps.capturePage?.(itemId) },
      { type: 'separator' },
      { label: 'Inspect Element', click: () => contents.inspectElement(params.x, params.y) },
    );
    const menu = Menu.buildFromTemplate(template);
    // Extension entries, after Mozel's own and separated from them.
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

/** The same size, outside the window: a page there keeps drawing (and can be pictured) and is never laid out again. */
function asideOf(to: Rectangle): Rectangle {
  return { ...to, x: -(to.width + 4000) };
}
