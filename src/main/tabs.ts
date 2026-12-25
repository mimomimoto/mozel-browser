// TabManager: one WebContentsView per web item, created lazily, positioned over the chrome
// page's content area. Wires navigation events into AppState and enforces the policy.

import {
  Menu,
  MenuItem as MenuItemClass,
  net,
  WebContentsView,
  BrowserWindow,
  type BaseWindow,
  type BrowserWindowConstructorOptions,
  type ContextMenuParams,
  type HandlerDetails,
  type MenuItem,
  type NavigationEntry,
  type Rectangle,
  type Session,
  type WebContents,
  type WebFrameMain,
  webContents as webContentsOf,
} from 'electron';
import type { PickerAction, SiteInfo, Split, WebItem } from '../shared/ipc.ts';
import { layoutRects, leaves, removeLeaf, type Tree } from '../shared/layout.ts';
import { blobMaker, displayHost, fileNameOf, originOf } from '../shared/url.ts';
import { signInRefused } from '../shared/refused.ts';
import { saysWhatItIs, type EngineHints } from '../shared/own-agent.ts';
import { PAGE_SWIPE_ASK, PAGE_SWIPE_SCRIPT, PAGE_SWIPE_WORLD } from '../shared/page-swipe.ts';
import { LINK_HERE, LOCAL_LINK_SCRIPT, LOCAL_LINK_WORLD } from '../shared/local-links.ts';
import { heldBack, heldFromWeb } from '../shared/page-failed.ts';
import { PAGE_REST_SCRIPT, placeScript, readPageRest, typesWords, type PagePlace, type PageRest } from '../shared/page-rest.ts';
import { wayOf, type TabWay } from './tab-ways.ts';
import { FOCUSED_LINK_SCRIPT, keyboardOnly } from '../shared/status-link.ts';
import { httpAskOf, type HttpAsk } from '../shared/http-sign-in.ts';
import { cancelCoverScript, coverScript, edgeRows, PAINTED_SCRIPT, readEdgeRows, STAGE_PICTURE_WORLD, UNCOVER_SCRIPT, type StagePictureOut } from '../shared/stage-picture.ts';
import { pageIcon } from './favicon.ts';
import { visitedInPage } from './history.ts';
import { framesOf } from './page-frames.ts';
import { pageMenuTemplate } from './page-menu.ts';
import type { PermissionBroker } from './permissions.ts';
import { decideFrameNavigation, decideNavigation, decidePopup, isHttpOrigin, pageKeyOf } from './policy.ts';
import { requestedByForm } from './posted-page.ts';
import { type Lookup, ReconnectWatch } from './reconnect.ts';
import { secureWebPreferences } from './security.ts';
import { userAgentsOf } from './sessions.ts';
import type { AppState } from './state.ts';
import type { CueTarget, SwipeCueView } from './swipe-cue.ts';
import { SwipeRun } from './swipe-run.ts';
import { TabPips } from './tab-pips.ts';
import { nextZoom } from '../shared/zoom.ts';
import type { EdgeSide } from '../shared/edge-reach.ts';
import type { OpenStage } from './conversation-views.ts';
import { EdgeWatch } from './edge-watch.ts';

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
/** How long after its last sound a tab still counts as one that plays: between two songs, in a pause of a call. */
const QUIET_MS = 60 * 60_000;
/** How long a page may take to say what it holds before its tab sleeps. */
const REST_ANSWER_MS = 5_000;
/** The same at a quit, which waits for no page. */
const QUIT_ANSWER_MS = 400;
/** Input that counts as user intent (pointer moves and wheel do not). */
const USER_INPUT = new Set(['mouseDown', 'mouseUp', 'keyDown', 'rawKeyDown', 'char', 'touchStart', 'touchEnd', 'gestureTap', 'pointerDown', 'pointerUp']);

export interface TabManagerDeps {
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
  onPromptLink?: (url: string, itemId: string) => void;
  broker: PermissionBroker;
  searchTemplate: () => string;
  onStatusUrl: (itemId: string, url: string) => void;
  /**
   * The pointer over this page reached for the window's edge (shared/edge-reach.ts): it rested in the band beside it or
   * was flung at it. The chrome page shows that side's sidebar if hidden.
   */
  onEdge?: (itemId: string, side: EdgeSide) => void;
  /**
   * `focusActive` found no page in front to take the keyboard (or a panel covers it): what is in front may have a page of
   * its own (a conversation), else the chrome window takes it. `itemId`: null while a panel covers the stage.
   */
  keyboardToOther?: (itemId: string | null) => void;
  /** What the stages show, or what covers them, may have changed (main/conversation-views.ts). */
  onStages?: () => void;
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
  history: { visit: (url: string, title?: string) => void; setTitle: (url: string, title: string) => void };
  /** A site icon seen in a non-private tab (⌘T's rows show it). */
  siteIcon?: (url: string, icon: string) => void;
  /** `fromItemId` is the tab whose page asked (a link menu, a selection). The new tab opens in that tab's space. */
  openInNewTab: (url: string, background: boolean, fromItemId?: string) => void;
  /** Pages of this Mac (main/pages.ts), which open nothing themselves. */
  localPages?: {
    /** One (`page`) leads to a website by a press: whether it is opened; the user is asked where a script made the address. */
    leaves: (itemId: string, page: string, url: string) => Promise<boolean>;
    /** One runs with an origin of its own, as a page from a folder of no project does. */
    alone: (page: string) => boolean;
  };
  /** Open a link as a new pane next to the pane of `itemId`. */
  openLinkBeside?: (itemId: string, url: string) => void;
  /** Hosts the user asked to force dark, for this tab (a private space has choices of its own). */
  isDarkSite?: (host: string, itemId: string | null) => boolean;
  savePdf?: (itemId: string) => void;
  capturePage?: (itemId: string) => void;
  /** A server, or a proxy, asks for a name and a password itself before it answers: what the user gives it, or null. */
  askHttpSignIn?: (itemId: string, ask: HttpAsk) => Promise<{ name: string; password: string } | null>;
  /** The page that was asked about is no longer on its way: the question goes. */
  httpSignInOver?: (itemId: string) => void;
  /** The page of a tab in a window of its own failed or crashed (null: no longer): the stage's card is not there to say so. */
  onFailedApart?: (itemId: string, item: WebItem | null) => void;
  /** Another page arrived in this webContents (blocked-request counters reset, a question about the page before goes). */
  onMainNavigation?: (webContentsId: number, itemId: string) => void;
  /** A tab's media state changed (main/now-playing.ts): sound started or stopped, play, pause, new document, title. */
  onMedia?: (itemId: string, event: 'started' | 'paused' | 'audible' | 'navigated' | 'title') => void;
  /** Tracker requests blocked on the page shown by this webContents, and whether the site is exempt. */
  blocking?: (contents: WebContents, pageHost: string) => Promise<{ blocked: number; off: boolean }>;
  /** A page that asks to be kept (beforeunload) is being left: ask the user. True lets it go. */
  askLeave?: (itemId: string) => Promise<boolean>;
  /** Reload on a page a form was posted to: ask whether the form may be sent again. True sends it. */
  askResend?: (itemId: string) => Promise<boolean>;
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
  /** The frame that asks for it (another page's, when that one opened this window). */
  initiator?: WebFrameMain | null;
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

/** Whether something may open for what the user just did in a page (pressedFor), and a prompt link that was pressed. */
interface Pressed {
  /** One thing for each click or key. */
  pressedFor: () => boolean;
  /** Whether the address is Mozel's own prompt link; one that was pressed opens. */
  promptLink: (url: string) => boolean;
}

/** Counts the documents of a tab, so that what one of them asked for is not given to the next. */
interface PageRun {
  documents: number;
}

export class TabManager {
  private views = new Map<string, WebContentsView>();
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
  private lastShownAt = new Map<string, number>();
  /** The lent tabs an agent works in now (app/agent-browsing.ts). */
  driven: ReadonlySet<string> = new Set();
  /** When each tab last fell silent (`atWork`). */
  private silentAt = new Map<string, number>();
  /** What a sleeping tab is woken with: its back and forward, and the place its page stood at (`session` null: as the last quit left it). */
  private slept = new Map<string, { session: Session | null; entries: NavigationEntry[]; index: number; place: PagePlace | null }>();
  /** Tabs about to sleep, asked what their page holds (`putToSleep`). */
  private readonly drowsy = new Set<string>();
  /** Tabs in whose page words were typed since it loaded, and whether some stood in it when it was last asked (`putToSleep`). */
  private readonly typedIn = new Map<string, boolean>();
  /** Pages the pointer has moved over since they came into view (see `update-target-url`). */
  private pointerOn = new Set<string>();
  /** The status line text last reported for each tab. */
  private named = new Map<string, string>();
  /** Items shown in their own window; their view lives in that window's contentView. */
  private popped = new Map<string, BrowserWindow>();
  /** Those of them whose page failed (`tellFailures`). */
  private readonly failedApart = new Set<string>();
  /** Pages in full screen in a window of their own: whether the page put it there, and what follows the window meanwhile. */
  private readonly ownFullscreen = new Map<string, { win: BrowserWindow; entered: boolean; fit: () => void; left: () => void }>();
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
  /** Failed loads whose empty page is still the one in the tab: a retry that is stopped before it arrives leaves it there. */
  private failures = new Map<string, NonNullable<WebItem['error']>>();
  /** Tabs whose page, or failed load, came from a posted form, each with a mark of that page: loading it again sends the form again. */
  private posted = new Map<string, object>();
  /**
   * webContents id → the forced-dark stylesheet of the document it shows now: the key it is taken out by, once it is in.
   * A stylesheet goes with its document, so the next one begins without.
   */
  private darkSheets = new Map<number, { css: Promise<string | null> | null }>();
  /** Tabs' videos in picture in picture. */
  readonly pips: TabPips;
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
    this.pips = new TabPips({
      state: deps.state,
      has: (itemId) => this.views.has(itemId),
      contentsFor: (itemId) => this.contentsFor(itemId),
      pages: () => this.pages(),
      auto: () => deps.autoPip?.() === true,
      show: (itemId) => deps.showItem?.(itemId),
    });
    deps.state.atWork = (itemId) => this.atWork(itemId) || this.typedIn.get(itemId) === true;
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

  /**
   * A window's chrome page died, and what it had laid over the pages with it: a page that covers the stage, a drag, Reader
   * View, a glide's pictures. The pages show again, and the page that comes back finds them so.
   */
  chromeGone(key: string): void {
    const stage = this.stages.get(key);
    if (!stage) return;
    stage.panelOpen = false;
    stage.dragging = false;
    for (const itemId of [...this.readers]) if (this.stageOf(itemId) === stage) this.readers.delete(itemId);
    void this.showPictured(stage);
    this.syncVisibility();
  }

  /** The stage of the window in use (whose page asked, or the frontmost). */
  private stageHere(): Stage | undefined {
    const key = this.deps.state.windowHere();
    return this.stages.get(key) ?? [...this.stages.values()].at(-1);
  }

  /** What of a window's stage is open to its conversations: null while something covers it, as it covers the pages. */
  openStage(key: string): OpenStage | null {
    const stage = this.stages.get(key);
    if (!stage || stage.panelOpen || stage.dragging || stage.fullscreenItemId !== null) return null;
    const items = this.wantedIn(stage);
    const lone = this.deps.state.getSpace(this.deps.state.spaceShownIn(key) ?? '')?.layout ? undefined : items[0];
    return { items: new Set(items), alone: lone !== undefined && stage.alone && stage.rendererPanes !== null ? { itemId: lone, bounds: stage.alone } : null };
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

  itemIdFor(contents: { id: number }): string | null {
    for (const [itemId, view] of this.views) if (pageIn(view)?.id === contents.id) return itemId;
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

  /** The web pages on screen in the main window, with their view bounds. */
  shown(): Array<{ itemId: string; contents: WebContents; bounds: Rectangle }> {
    const out: Array<{ itemId: string; contents: WebContents; bounds: Rectangle }> = [];
    for (const [itemId, view] of this.views) {
      const contents = pageIn(view);
      if (this.popped.has(itemId) || !contents || !view.getVisible()) continue;
      const bounds = view.getBounds();
      if (bounds.width > 0 && bounds.height > 0) out.push({ itemId, contents, bounds });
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

  /** The tab in a window of its own (of a split that moved out together, the page with the keyboard); null for other windows. */
  itemIn(win: BaseWindow): string | null {
    const ids = [...this.popped].filter(([, own]) => own === win).map(([itemId]) => itemId);
    return ids.find((itemId) => this.contentsFor(itemId)?.isFocused()) ?? ids[0] ?? null;
  }

  /** Where the swipe cue for this tab's page goes: its window, over its view. */
  private cueTarget(itemId: string): CueTarget | null {
    const view = this.views.get(itemId);
    const win = this.popped.get(itemId) ?? this.hosts.get(itemId);
    return view && win && !win.isDestroyed() ? { win, page: view } : null;
  }

  /** The contents of every tab that has one (a sleeping tab has none). */
  allContents(): WebContents[] {
    return [...this.views.values()].flatMap((view) => pageIn(view) ?? []);
  }

  activeContents(): WebContents | null {
    const active = this.deps.state.getActiveItem();
    return active?.kind === 'web' ? this.contentsFor(active.id) : null;
  }

  private *pages(): Generator<[itemId: string, contents: WebContents]> {
    for (const [itemId, view] of this.views) yield [itemId, view.webContents];
  }

  // ----- lifecycle --------------------------------------------------------------

  private ensureView(itemId: string): WebContentsView | null {
    const item = this.deps.state.getItem(itemId);
    if (!item || item.kind !== 'web') return null;
    let view = this.views.get(itemId);
    if (!view) {
      view = new WebContentsView({ webPreferences: secureWebPreferences({ session: this.sessionFor(itemId), tab: true, quiet: true }) });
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
    // A tab that was muted before it slept, or before Mozel was quit, is muted still: these contents are new.
    if (this.deps.state.webItem(itemId)?.muted) view.webContents.setAudioMuted(true);
    view.setBackgroundColor(PAGE_BACKGROUND);
    view.setBorderRadius(CORNER_RADIUS);
    view.setVisible(false);
    this.deps.onView?.(itemId, view.webContents);
    const stage = this.stageOf(itemId) ?? this.stageHere();
    // Its pane may stand already (New Split's empty pane, a split at the start): the chrome page tells where a pane is when
    // that changes, not when a page comes into it.
    view.setBounds(stage?.paneBounds.get(itemId) ?? stage?.bounds ?? { x: 0, y: 0, width: 0, height: 0 });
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
    this.load(itemId, view.webContents, url);
    this.syncVisibility();
  }

  /** The load itself. A tab that slept at this address, in this session, is woken with its back and forward. */
  private load(itemId: string, contents: WebContents, url: string): void {
    const left = this.slept.get(itemId);
    this.slept.delete(itemId);
    if (!left || (left.session !== null && left.session !== contents.session) || left.entries[left.index]?.url !== url || contents.getURL() !== '') {
      void contents.loadURL(url).catch(() => {
        /* did-fail-load reports the failure */
      });
      return;
    }
    void contents.navigationHistory.restore({ entries: left.entries, index: left.index }).catch(() => undefined);
    // Restored, the page and what it asks for come from the cache, as they were when it was last loaded: a state of an
    // hour ago with nothing to say so. Reloaded at once, they come from the site as they are now.
    contents.reload();
    const { place } = left;
    if (!place || (place.x === 0 && place.y === 0)) return;
    let there = true;
    const put = (): void => {
      if (there && !contents.isDestroyed()) void contents.executeJavaScriptInIsolatedWorld(PAGE_SWIPE_WORLD, [{ code: placeScript(place) }]).catch(() => undefined);
    };
    contents.once('did-navigate', () => {
      contents.once('did-navigate', () => (there = false));
      contents.once('dom-ready', put);
      contents.once('did-stop-loading', () => {
        put();
        // A page that fills itself in once it has loaded is longer a moment later.
        setTimeout(put, 700);
      });
    });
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
    if (!this.deps.allowUrl?.(details.url) && (main ? decideNavigation(details.url, contents.getURL(), askersOf(contents, details.initiator)).action !== 'allow' : decideFrameNavigation(details.url) !== 'allow')) return false;
    details.preventDefault();
    const { url, frame } = details;
    this.askToLeave(itemId, (leave) => {
      if (!leave || contents.isDestroyed()) return;
      this.release(itemId);
      if (main && blobMaker(url) === null) this.navigate(itemId, url);
      else if (frame && !frame.isDestroyed()) void frame.executeJavaScript(`location.assign(${JSON.stringify(url)})`, true).catch(() => undefined);
    });
    return true;
  }

  /** A tab's page for the agent it is lent to, also out of sight: loaded where the tab sleeps or was not shown yet, and used from now for the sleep sweep. */
  wake(itemId: string): WebContents | null {
    const item = this.deps.state.webItem(itemId);
    // (Nothing to show yet: a view that never loaded anything would answer no tool, and keep it waiting.)
    const view = item?.url ? this.ensureView(itemId) : null;
    if (!item || !view) return this.contentsFor(itemId);
    this.lastShownAt.set(itemId, Date.now());
    this.loadIfEmpty(itemId, view, item.url);
    return view.webContents;
  }

  /** Loads a restored item's address into a view that has shown nothing yet (a pop-out of a never-opened tab). */
  private loadIfEmpty(itemId: string, view: WebContentsView, url: string): void {
    if (!url || view.webContents.getURL() || !this.mayLoad(url)) return;
    this.deps.state.updateItem<WebItem>(itemId, { asleep: false });
    this.load(itemId, view.webContents, url);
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
    this.slept.delete(itemId);
    this.typedIn.delete(itemId);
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
    this.posted.delete(itemId);
    this.failures.delete(itemId);
    this.pips.forget(itemId);
    this.deps.onGone?.(itemId);
    this.leaveFullscreen(itemId);
    this.unhost(itemId, view);
    // (A page that was asked and let go, requestClose, has already closed itself.)
    pageIn(view)?.close();
  }

  /** Called after every state change: lazily restores views and syncs visibility. */
  onStateChanged(): void {
    // The state took a tab away by itself (archived by the sweep, or past what a project's tray keeps): its page goes with
    // it. Unseen, it would run on (and sound) with no row to end it by.
    for (const itemId of [...this.views.keys()]) if (!this.deps.state.getItem(itemId)) this.destroy(itemId);
    // A tab moved across a private space's boundary belongs to its new space's session: its view is recreated there and
    // the page reloads, carrying no cookie or login across.
    for (const [itemId, view] of [...this.views]) {
      const contents = pageIn(view);
      if (!contents || contents.session === this.sessionFor(itemId)) continue;
      // In a split its pane stays where it is, and the chrome page has nothing new to tell of it (a page alone: `predictAlone`).
      const stage = this.stageOf(itemId);
      const pane = this.deps.state.spaceOfItem(itemId)?.layout?.itemIds.includes(itemId) ? stage?.paneBounds.get(itemId) : undefined;
      this.destroy(itemId);
      if (stage && pane) stage.paneBounds.set(itemId, pane);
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
    this.tellFailures();
  }

  /** Says once of each failed page in a window of its own that it failed, and when that is over. */
  private tellFailures(): void {
    for (const itemId of new Set([...this.popped.keys(), ...this.failedApart])) {
      const item = this.popped.has(itemId) ? this.deps.state.webItem(itemId) : undefined;
      const failed = item !== undefined && (item.crashed || item.error !== null);
      if (failed === this.failedApart.has(itemId)) continue;
      if (failed) this.failedApart.add(itemId);
      else this.failedApart.delete(itemId);
      this.deps.onFailedApart?.(itemId, failed ? item : null);
    }
  }

  /**
   * A space that shows one page (no split) and now another: the next page takes the place of a page alone on the stage
   * (the chrome page reported it with the panes) at once, without waiting for the chrome page to draw the switch, lay the
   * stage out and report the pane (two frames or more, with the old page standing meanwhile). The chrome page's next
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
    this.loadIfEmpty(itemId, view, item.url);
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
    this.loadIfEmpty(itemId, view, item.url);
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
   * (terminal and board panes live in the chrome page and stay behind). Closing the window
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
      this.loadIfEmpty(itemId, view, item.url);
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
    if (this.ownFullscreen.has(itemId)) {
      this.leaveOwnFullscreen(itemId);
      this.endPageFullscreen(itemId);
    }
    this.popped.delete(itemId);
    const view = this.views.get(itemId);
    const stage = this.stageOf(itemId) ?? this.stageHere();
    if (view && pageIn(view)) {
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
    const shown = this.viewsIn(stage).filter(([itemId, view]) => (!asked || asked.has(itemId)) && view.getVisible() && !stage.pictured.has(itemId) && pageIn(view) !== null && !playing(itemId));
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
        const contents = pageIn(view);
        if (!view || !contents) return;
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
        // To its pane as it stands now: a busy page took up to 400 ms to answer, and the window may have changed meanwhile.
        if (this.hosts.get(itemId) === stage.win && !this.popped.has(itemId) && !stage.fullscreenItemId) this.place(stage, itemId, view);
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
    if (view && pageIn(view) && this.hosts.get(itemId) === stage.win && !this.popped.has(itemId) && stage.fullscreenItemId === null) this.place(stage, itemId, view);
  }

  /**
   * Checks a page just shown again: if it is where nothing of it shows (outside the window, no size), or its first
   * frames are black while not loading, main logs what it sees to the crash log so the next dark pane has an explanation.
   * One left outside the window with nothing holding it there gets its place.
   */
  private lookAtReturn(stage: Stage, itemId: string, view: WebContentsView): void {
    const say = (why: string): void => {
      const contents = pageIn(view);
      const b = view.getBounds();
      const details = `${why}: bounds ${b.x},${b.y} ${b.width}x${b.height}, visible ${view.getVisible()}, in window ${this.hosts.get(itemId) === stage.win && stage.win.contentView.children.includes(view)}, pictured ${stage.pictured.has(itemId)}, crashed ${contents ? contents.isCrashed() : 'gone'}, pid ${contents?.getOSProcessId() ?? 0}`;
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
      const contents = pageIn(view);
      const item = this.deps.state.getItem(itemId);
      if (!contents || !view.getVisible() || item?.kind !== 'web' || item.loading || item.crashed || item.error !== null || stage.pictured.has(itemId)) return;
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
    // Something else came to stand where a page is in full screen (another tab, Settings): the window leaves it and the
    // page with it, as in other browsers. What the chrome page reports is not laid out while a page fills the window.
    for (const stage of this.stages.values()) {
      const itemId = stage.fullscreenItemId;
      if (itemId === null || (!stage.panelOpen && this.wantedIn(stage).includes(itemId))) continue;
      this.leaveFullscreen(itemId);
      this.endPageFullscreen(itemId);
      for (const [other, view] of this.viewsIn(stage)) this.place(stage, other, view);
    }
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
        const contents = pageIn(view);
        if (contents) this.deps.swipeCue?.leave(contents.id);
      }
      if (show || visible.has(itemId)) this.lastShownAt.set(itemId, now);
      else if (!this.lastShownAt.has(itemId)) this.lastShownAt.set(itemId, now);
    }
    this.pips.sightChanged(visible);
    this.deps.onStages?.();
  }

  private sessionFor(itemId: string): Session {
    return this.deps.sessionFor?.(itemId) ?? this.deps.webSession;
  }

  /**
   * Whether something goes on in a tab nobody looks at: it sounds or did a moment ago, its video is in its small window,
   * it stands in a window of its own, or an agent works in it. Such a tab is not put away by itself, nor one that shows
   * what a page made (`blob:`), which could not be loaded again.
   */
  atWork(itemId: string, now = Date.now()): boolean {
    const item = this.deps.state.webItem(itemId);
    return item !== undefined && (item.url.startsWith('blob:') || item.audible || item.pip === true || this.popped.has(itemId) || this.driven.has(itemId) || now - (this.silentAt.get(itemId) ?? -Infinity) < QUIET_MS);
  }

  /**
   * Sleep: a web tab hidden longer than `maxAgeMs` drops its renderer to free memory. The item stays in the sidebar,
   * marked asleep, and loads again when shown, with its back and forward (`load`). Tabs at work, in the current layout,
   * or active never sleep, nor one with words typed and not sent (`putToSleep`).
   */
  sleepStale(maxAgeMs: number, now = Date.now()): void {
    // What is kept of a closed tab goes.
    for (const itemId of [...this.lastShownAt.keys()]) if (!this.deps.state.getItem(itemId)) this.lastShownAt.delete(itemId);
    for (const itemId of [...this.silentAt.keys()]) if (!this.deps.state.getItem(itemId)) this.silentAt.delete(itemId);
    for (const itemId of [...this.slept.keys()]) if (!this.deps.state.getItem(itemId)) this.slept.delete(itemId);
    const visible = new Set([...this.stages.values()].flatMap((stage) => this.visibleIn(stage)));
    for (const [itemId, view] of [...this.views]) {
      const item = this.deps.state.getItem(itemId);
      if (!item || item.kind !== 'web' || visible.has(itemId) || this.atWork(itemId, now) || (pageIn(view)?.isLoading() ?? true)) continue;
      const last = this.lastShownAt.get(itemId) ?? now;
      if (now - last < maxAgeMs || this.drowsy.has(itemId)) continue;
      this.drowsy.add(itemId);
      void this.putToSleep(itemId, view).finally(() => this.drowsy.delete(itemId));
    }
  }

  /** Puts a tab to sleep after a last look at its page: words typed in it and not sent would be lost, so they keep it awake. */
  private async putToSleep(itemId: string, view: WebContentsView): Promise<void> {
    const contents = view.webContents;
    const rest = await restOf(contents, REST_ANSWER_MS);
    // Closed, shown or at work meanwhile.
    if (this.views.get(itemId) !== view || contents.isDestroyed() || this.pips.isInSight(itemId) || this.atWork(itemId)) return;
    if (this.typedIn.has(itemId)) {
      const words = rest === null || rest.words;
      this.typedIn.set(itemId, words);
      if (words) return;
    }
    const { session, navigationHistory: nav } = contents;
    // A page a form was posted to is not woken so: it would ask for the form again.
    const left = this.posted.has(itemId) ? null : { session, entries: nav.getAllEntries(), index: nav.getActiveIndex(), place: rest };
    this.destroy(itemId);
    if (left) this.slept.set(itemId, left);
    this.deps.state.updateItem<WebItem>(itemId, { asleep: true, loading: false });
  }

  /** What each tab `keep` names would be woken with, for the next start (main/tab-ways.ts). An awake page is asked how far it is scrolled. */
  async ways(keep: (itemId: string) => boolean): Promise<Record<string, TabWay>> {
    const out: Record<string, TabWay> = {};
    const put = (itemId: string, way: TabWay | null): void => {
      if (way) out[itemId] = way;
    };
    for (const [itemId, left] of this.slept) if (keep(itemId)) put(itemId, wayOf(left.entries, left.index, left.place));
    await Promise.all(
      [...this.views].map(async ([itemId, view]) => {
        const contents = pageIn(view);
        // (A page a form was posted to would ask for the form again.)
        if (!contents || !keep(itemId) || this.posted.has(itemId)) return;
        const rest = await restOf(contents, QUIT_ANSWER_MS);
        if (!contents.isDestroyed()) put(itemId, wayOf(contents.navigationHistory.getAllEntries(), contents.navigationHistory.getActiveIndex(), rest));
      }),
    );
    return out;
  }

  /** The pages in which words were typed that stand there still, not sent: they would go with the app. */
  async unsent(): Promise<string[]> {
    const typed = [...this.typedIn].flatMap(([itemId, some]) => {
      const contents = some ? pageIn(this.views.get(itemId)) : null;
      return contents ? [{ itemId, contents }] : [];
    });
    const held = await Promise.all(typed.map(async ({ itemId, contents }) => ((await restOf(contents, QUIT_ANSWER_MS))?.words ? this.deps.state.getItem(itemId) : undefined)));
    return held.flatMap((item) => (item?.kind === 'web' ? [item.customTitle || item.title || displayHost(item.url)] : []));
  }

  /** The tabs' ways as the last quit left them: each is used when its tab is loaded, at the same address. */
  giveWays(ways: ReadonlyMap<string, TabWay>): void {
    for (const [itemId, way] of ways) if (!this.slept.has(itemId)) this.slept.set(itemId, { session: null, ...way });
  }

  /** The visited pages were cleared (`url`: one of them was removed): no tab leads back to them, as in other browsers. */
  forgetWays(url?: string): void {
    const gone = (entry: { url: string } | undefined): boolean => url === undefined || entry?.url === url;
    for (const [itemId, left] of this.slept) {
      const here = left.entries[left.index];
      const entries = left.entries.filter((entry) => entry === here || !gone(entry));
      if (here) this.slept.set(itemId, { ...left, entries, index: entries.indexOf(here) });
    }
    for (const [itemId, view] of this.views) {
      const nav = pageIn(view)?.navigationHistory;
      if (!nav) continue;
      for (let i = nav.length() - 1; i >= 0; i -= 1) if (i !== nav.getActiveIndex() && gone(nav.getEntryAtIndex(i))) nav.removeEntryAtIndex(i);
      this.deps.state.updateItem<WebItem>(itemId, { canGoBack: nav.canGoBack(), canGoForward: nav.canGoForward() });
    }
  }

  isReader(itemId: string): boolean {
    return this.readers.has(itemId);
  }

  setReader(itemId: string, on: boolean): void {
    if (on) this.readers.add(itemId);
    else this.readers.delete(itemId);
    this.syncVisibility();
  }

  focusActive(): void {
    const contents = this.activeContents();
    const covered = this.stageHere()?.panelOpen === true;
    if (contents && !covered) contents.focus();
    else this.deps.keyboardToOther?.(covered ? null : (this.deps.state.getActiveItem()?.id ?? null));
  }

  /**
   * A page asked for full screen (a video's button): it fills the window, and the window goes full screen unless it was
   * already. Only Mozel moves the window (`disableHtmlFullscreenWindowResize`): Electron toggling it as well left a
   * window that was full screen already out of it at the next request. The page is fitted again whenever the window's
   * size changes: fitted once, as the window began to grow, it stayed at the window's old size in a corner of the screen.
   */
  private enterFullscreen(itemId: string): void {
    const view = this.views.get(itemId);
    const own = this.poppedWindow(itemId);
    if (view && own) return this.enterOwnFullscreen(itemId, view, own);
    const stage = this.stageOf(itemId);
    if (!view || !stage || this.popped.has(itemId) || stage.fullscreenItemId === itemId) return;
    if (stage.fullscreenItemId) this.leaveFullscreen(stage.fullscreenItemId);
    stage.fullscreenItemId = itemId;
    view.setBorderRadius(0);
    stage.win.contentView.addChildView(view); // re-adding moves it to the top
    const fit = (): void => {
      if (stage.fullscreenItemId !== itemId || stage.win.isDestroyed() || !pageIn(view)) return;
      const [width, height] = stage.win.getContentSize();
      view.setBounds({ x: 0, y: 0, width: width ?? 0, height: height ?? 0 });
    };
    // The window left full screen by the user (its green button, the View menu): the page leaves its full screen too.
    const left = (): void => {
      if (stage.fullscreenItemId !== itemId) return;
      stage.fullscreenEntered = false;
      this.endPageFullscreen(itemId);
    };
    stage.fullscreenWatch = { fit, left };
    stage.win.on('resize', fit);
    stage.win.on('enter-full-screen', fit);
    stage.win.on('leave-full-screen', left);
    fit();
    stage.fullscreenEntered = !stage.win.isFullScreen();
    if (stage.fullscreenEntered) stage.win.setFullScreen(true);
  }

  /** The same in a window of the tab's own: that window goes full screen, and the page fills all of it (over a split's other panes, and a little window's strip). */
  private enterOwnFullscreen(itemId: string, view: WebContentsView, win: BrowserWindow): void {
    if (this.ownFullscreen.has(itemId)) return;
    const fit = (): void => {
      if (win.isDestroyed() || !pageIn(view)) return;
      const [width, height] = win.getContentSize();
      view.setBounds({ x: 0, y: 0, width: width ?? 0, height: height ?? 0 });
    };
    const entered = !win.isFullScreen();
    const left = (): void => this.endPageFullscreen(itemId);
    this.ownFullscreen.set(itemId, { win, entered, fit, left });
    win.contentView.addChildView(view); // re-adding moves it to the top
    win.on('resize', fit);
    win.on('enter-full-screen', fit);
    win.on('leave-full-screen', left);
    fit();
    if (entered) win.setFullScreen(true);
  }

  private leaveOwnFullscreen(itemId: string): void {
    const own = this.ownFullscreen.get(itemId);
    if (!own) return;
    this.ownFullscreen.delete(itemId);
    const { win, entered, fit, left } = own;
    if (win.isDestroyed()) return;
    win.removeListener('resize', fit);
    win.removeListener('enter-full-screen', fit);
    win.removeListener('leave-full-screen', left);
    if (entered && win.isFullScreen()) win.setFullScreen(false);
    // The window places its pages as it does whenever its size changes.
    win.emit('resize');
  }

  /** The page's own full screen ends: its window left it, or shows something else. */
  private endPageFullscreen(itemId: string): void {
    const contents = this.views.get(itemId)?.webContents;
    if (contents && !contents.isDestroyed()) void contents.executeJavaScript('document.exitFullscreen?.()').catch(() => undefined);
  }

  private leaveFullscreen(itemId: string): void {
    this.leaveOwnFullscreen(itemId);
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

  /**
   * The button of the card over a page that failed: the load once more. For a page of this Mac that was held back from a
   * website, the website: the user goes there now, and the empty page in between is no step on the way back.
   */
  retry(itemId: string): void {
    const item = this.deps.state.webItem(itemId);
    const contents = this.contentsFor(itemId);
    if (!contents || !item?.error || !heldFromWeb(item.error)) return this.reload(itemId);
    const { url } = item.error;
    const nav = contents.navigationHistory;
    const at = nav.getActiveIndex();
    contents.once('did-navigate', () => {
      if (nav.getActiveIndex() > at && nav.getEntryAtIndex(at)?.url === url) nav.removeEntryAtIndex(at);
    });
    this.navigate(itemId, url);
  }

  reload(itemId: string, ignoreCache = false): void {
    const item = this.deps.state.getItem(itemId);
    const contents = this.contentsFor(itemId);
    if (item?.kind === 'web' && item.crashed) {
      this.navigate(itemId, item.url);
      return;
    }
    if (!contents) return;
    // Held back from where its page went by itself (`retry` goes to a website): the page itself again, a step before the
    // empty one.
    if (item?.kind === 'web' && item.error && heldBack(item.error)) {
      const nav = contents.navigationHistory;
      const before = nav.getActiveIndex() - 1;
      if (nav.getEntryAtIndex(before)?.url !== item.url) return this.navigate(itemId, item.url);
      this.patch(itemId, { error: null });
      return nav.goToIndex(before);
    }
    // Reload is the user's way out of a blank page: a page still outside the window as a picture, with no glide holding
    // it, returns to its place first.
    const stage = this.stageOf(itemId);
    if (stage && stage.pictured.has(itemId) && stage.pictureTimer === null) this.unpicture(stage, itemId);
    const page = this.posted.get(itemId);
    if (page) {
      void (this.deps.askResend?.(itemId) ?? Promise.resolve(false)).then((yes) => {
        if (yes && this.posted.get(itemId) === page) this.resend(itemId, contents);
      });
      return;
    }
    this.intend(itemId, () => this.reload(itemId, ignoreCache));
    if (ignoreCache) contents.reloadIgnoringCache();
    else contents.reload();
  }

  /**
   * Loads a page a form was posted to again, with the form. The engine's own reload asks about that first in a dialog
   * Electron does not have, and then does nothing at all; a page that reloads itself is let through.
   */
  private resend(itemId: string, contents: WebContents): void {
    if (contents.isDestroyed()) return;
    this.intend(itemId, () => this.resend(itemId, contents));
    void contents.executeJavaScriptInIsolatedWorld(PAGE_SWIPE_WORLD, [{ code: 'location.reload()' }]).catch(() => undefined);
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

  async siteInfo(itemId: string, permissions: (origin: string) => Array<{ permission: string; allowed: boolean }>): Promise<SiteInfo> {
    const item = this.deps.state.getItem(itemId);
    const url = item?.kind === 'web' ? item.url : '';
    let origin: string;
    let secure = false;
    let host = '';
    try {
      const parsed = new URL(blobMaker(url) ?? url);
      origin = parsed.origin;
      secure = parsed.protocol === 'https:';
      host = parsed.hostname;
    } catch {
      origin = url;
    }
    const contents = this.contentsFor(itemId);
    const blocking = contents && host ? await this.deps.blocking?.(contents, host) : undefined;
    const bare = host.toLowerCase().replace(/^www\./, '');
    return { origin, secure, permissions: permissions(origin), blocked: blocking?.blocked ?? 0, blockingOff: blocking?.off ?? false, dark: Boolean(bare && this.deps.isDarkSite?.(bare, itemId)) };
  }

  /** Inserts or removes the forced-dark stylesheet according to the page's host. */
  private async applyDark(contents: WebContents): Promise<void> {
    if (contents.isDestroyed()) return;
    let host = '';
    try {
      host = new URL(blobMaker(contents.getURL()) ?? contents.getURL()).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      /* about:blank and similar */
    }
    const want = Boolean(host && this.deps.isDarkSite?.(host, this.itemIdFor(contents)));
    let sheet = this.darkSheets.get(contents.id);
    if (!sheet) this.darkSheets.set(contents.id, (sheet = { css: null }));
    try {
      if (want) sheet.css ??= contents.insertCSS(FORCED_DARK_CSS, { cssOrigin: 'user' }).catch(() => null);
      else if (sheet.css) {
        const css = sheet.css;
        sheet.css = null;
        const key = await css;
        if (key !== null) await contents.removeInsertedCSS(key);
      }
    } catch {
      /* the page went away meanwhile */
    }
  }

  /** The dark-site list changed: every open page follows it. */
  refreshDark(): void {
    for (const contents of this.allContents()) void this.applyDark(contents);
  }

  /** The host of the page a webContents shows (for the blocker's first-party and allow-list checks). */
  pageHost(webContentsId: number): string | null {
    for (const contents of this.allContents()) {
      if (contents.id !== webContentsId) continue;
      try {
        return new URL(blobMaker(contents.getURL()) ?? contents.getURL()).hostname.toLowerCase();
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

  toggleDevTools(itemId: string): void {
    const contents = this.contentsFor(itemId);
    if (!contents) return;
    if (contents.isDevToolsOpened()) contents.closeDevTools();
    else contents.openDevTools({ mode: 'detach' });
  }

  // ----- wiring -----------------------------------------------------------------

  /** Everything a page tells of itself, and everything Mozel keeps it from, by concern; listeners of one event run in this order. */
  private wire(itemId: string, contents: WebContents): void {
    const run = { documents: 0 };
    const pressed = this.wireInput(itemId, contents);
    this.wireOpening(itemId, contents, pressed);
    this.wireLeaving(itemId, contents);
    this.wireLoading(itemId, contents);
    this.wireSignIn(itemId, contents);
    this.wireArrival(itemId, contents, run);
    this.wirePointer(itemId, contents);
    this.wireEnd(itemId, contents, run);
  }

  private patch(itemId: string, patch: Partial<Omit<WebItem, 'id' | 'kind'>>): void {
    this.deps.state.updateItem<WebItem>(itemId, patch);
  }

  private notePosted(itemId: string, contents: WebContents): void {
    const nav = contents.navigationHistory;
    if (requestedByForm(nav.getEntryAtIndex(nav.getActiveIndex())?.pageState)) this.posted.set(itemId, {});
    else this.posted.delete(itemId);
  }

  /** Clicks, keys and swipes in the page; what a page may open is answered from the last of them. */
  private wireInput(itemId: string, contents: WebContents): Pressed {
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
    /** Whether something may open for what the user just did in this page: one thing for each click or key. */
    const pressedFor = (): boolean => {
      if (Date.now() - lastInput >= POPUP_AFTER_INPUT_MS || openedSinceInput >= POPUPS_PER_INPUT) return false;
      openedSinceInput += 1;
      return true;
    };
    // A prompt link is Mozel's own: it opens a draft in the New Task card, never another app. Only one that was pressed: the
    // card comes to the front of the Mac with the page's words in it and the keyboard in its field.
    const promptLink = (url: string): boolean => {
      if (!url.toLowerCase().startsWith('mozel-prompt:')) return false;
      if (pressedFor()) this.deps.onPromptLink?.(url, itemId);
      return true;
    };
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
      if (typesWords(input)) this.typedIn.set(itemId, true);
      this.deps.onInput?.('key');
    });
    return { pressedFor, promptLink };
  }

  /** Where the page may go, and what it may open. */
  private wireOpening(itemId: string, contents: WebContents, { pressedFor, promptLink }: Pressed): void {
    contents.on('dom-ready', () => {
      if (pageKeyOf(contents.getURL()) !== null) void contents.executeJavaScriptInIsolatedWorld(LOCAL_LINK_WORLD, [{ code: LOCAL_LINK_SCRIPT }]).catch(() => undefined);
    });
    contents.setWindowOpenHandler((details) => {
      // A page from an agent's folder opens only pages of that folder, so the opener's address goes along.
      const decision = decidePopup(details.url, contents.getURL(), askersOf(contents));
      const origin = originOf(contents.getURL());
      const isPrivate = this.deps.isPrivate?.(itemId) ?? false;
      if (decision === 'external') {
        if (!promptLink(details.url)) void this.deps.broker.requestExternal(details.url, itemId, origin, { private: isPrivate });
        return { action: 'deny' };
      }
      if (decision === 'deny') return { action: 'deny' };
      const pressed = pressedFor();
      if (pageKeyOf(contents.getURL()) !== null) {
        const empty = details.url === '' || details.url === 'about:blank';
        if (pressed && !empty) void this.openFromLocal(itemId, contents, details);
        // An empty window it writes itself is its own, under its rules. (One that runs alone cannot write into it: asked
        // for one, Chromium ends its process.)
        if (!pressed || !empty || this.deps.localPages?.alone(contents.getURL()) !== false) return { action: 'deny' };
      } else if (!pressed && !this.deps.popups?.allowed(origin, isPrivate)) {
        this.deps.popups?.blocked(itemId, origin, details.url);
        return { action: 'deny' };
      }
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
        const decision = decideFrameNavigation(details.url);
        if (decision === 'allow') return;
        details.preventDefault();
        // Many pages call their app through a small frame, and a widget's link stands in one: asked about as in any
        // browser, but only for a press, and by the name of the site whose document asks.
        const origin = originOf(details.initiator?.origin ?? '');
        if (decision === 'external' && !/^mozel-prompt:/i.test(details.url) && isHttpOrigin(origin) && pressedFor()) void this.deps.broker.requestExternal(details.url, itemId, origin, { private: this.deps.isPrivate?.(itemId) ?? false });
        return;
      }
      // The opener's address goes along (a page from an agent's folder navigates only within that folder).
      const decision = decideNavigation(details.url, contents.getURL(), askersOf(contents, details.initiator));
      if (decision.action === 'allow') {
        if (starting) this.usedAgain(itemId, contents, details);
        return;
      }
      details.preventDefault();
      // The page asks for itself, so the answer is kept for its origin, not for every site.
      if (decision.action === 'external' && !promptLink(details.url)) void this.deps.broker.requestExternal(details.url, itemId, originOf(contents.getURL()), { private: this.deps.isPrivate?.(itemId) ?? false });
    };
    contents.on('will-navigate', (details) => guard(details, true));
    contents.on('will-redirect', (details) => guard(details));
    contents.on('will-frame-navigate', (details) => guard(details, true));
  }

  /**
   * What the user pressed in a page of this Mac, opened by Mozel: the page is kept from the network, and a window of its
   * own making would inherit that. A website once its address was looked at (`localPages.leaves`), a page beside it at once.
   */
  private async openFromLocal(itemId: string, contents: WebContents, { url, frameName, disposition }: HandlerDetails): Promise<void> {
    const page = contents.getURL();
    if (pageKeyOf(url) === null && !(await this.deps.localPages?.leaves(itemId, page, url))) return;
    // (Asked about, the tab may have gone on meanwhile.)
    if (contents.isDestroyed() || contents.getURL() !== page) return;
    if (frameName === LINK_HERE) this.navigate(itemId, url);
    else this.deps.openInNewTab(url, disposition === 'background-tab', itemId);
  }

  /**
   * A window another page opened under a name is used again: a portal's tile pressed a second time, a link with the same
   * target. A browser brings such a window to the front for a press. Electron does not say that it was asked to, so the
   * navigation tells: one that a page in view starts here, in a named window that holds a page already, right after a
   * press there.
   */
  private usedAgain(itemId: string, contents: WebContents, details: NavigationDetails): void {
    const { initiator, frame } = details;
    if (!initiator || initiator.isDestroyed() || !frame?.name || contents.getURL() === '') return;
    const from = webContentsOf.fromFrame(initiator);
    if (!from || from.id === contents.id) return;
    const asker = this.itemIdFor(from);
    if (asker === null || Date.now() - this.lastInput(asker) >= POPUP_AFTER_INPUT_MS) return;
    const inView = (id: string): boolean => this.popped.has(id) || this.shown().some((one) => one.itemId === id);
    if (inView(asker) && !inView(itemId)) this.deps.state.activateItem(itemId);
  }

  /** A page that asks to be kept before it is left. */
  private wireLeaving(itemId: string, contents: WebContents): void {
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
  }

  /** Loading, sound, zoom, and the page's picture for the lists. */
  private wireLoading(itemId: string, contents: WebContents): void {
    // "Loading" means the page itself is navigating (what Chromium shows a tab spinner for), not a subframe. Otherwise a page
    // that keeps loading frames (a sign-in frame, an embed, an ad) makes its row, address field and bar blink each time.
    contents.on('did-start-loading', () => {
      if (contents.isLoadingMainFrame()) this.patch(itemId, { loading: true, error: null });
    });
    // A main-frame navigation that starts while a subframe is still loading fires no "started loading" of its own, so its
    // navigation event reports it. (Only while something loads: "stopped loading" reports the end.)
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument && contents.isLoading()) this.patch(itemId, { loading: true, error: null });
    });
    contents.on('focus', () => this.deps.onFocus(itemId));
    contents.on('audio-state-changed', (event) => {
      if (!event.audible) this.silentAt.set(itemId, Date.now());
      this.patch(itemId, { audible: event.audible });
      this.deps.onMedia?.(itemId, 'audible');
    });
    contents.on('media-started-playing', () => {
      this.pips.mediaChanged(itemId);
      this.deps.onMedia?.(itemId, 'started');
    });
    contents.on('media-paused', () => {
      this.pips.mediaChanged(itemId);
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
      const failure = item?.kind === 'web' && item.error === null ? this.failures.get(itemId) : undefined;
      this.patch(itemId, { loading: false, ...(stale ? { url: committed } : {}), ...(failure?.url === committed ? { error: failure } : {}), ...historyFlags(contents) });
    });
  }

  /** Sign-ins: what Google's page is told of the browser, and a server that asks for a name and a password itself. */
  private wireSignIn(itemId: string, contents: WebContents): void {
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
    // Where the tab's page is from or, while it navigates, where it is going: whose sign-in the user is asked about.
    let bound = contents.getURL();
    let signingIn = false;
    contents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      bound = details.url;
      say(details.url);
    });
    contents.on('did-redirect-navigation', (details) => {
      if (!details.isMainFrame) return;
      bound = details.url;
      say(details.url);
    });
    contents.on('login', (event, request, info, callback) => {
      const ask = httpAskOf(request, info, bound);
      if (!ask || !this.deps.askHttpSignIn) return; // refused by the engine: the server's own page is shown
      event.preventDefault();
      signingIn ||= request.isRequestForNavigation;
      void this.deps.askHttpSignIn(itemId, ask).then((given) => (given ? callback(given.name, given.password) : callback()));
    });
    contents.on('did-stop-loading', () => {
      bound = contents.getURL();
      if (signingIn) this.deps.httpSignInOver?.(itemId);
      signingIn = false;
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
  }

  /** A page that arrived: its address, title and icon, the history, and what of the page before goes with it. */
  private wireArrival(itemId: string, contents: WebContents, run: PageRun): void {
    /** The page that is there: the tab's own address names the next one already while that one loads. */
    let here = { url: contents.getURL(), index: contents.navigationHistory.getActiveIndex() };
    contents.on('did-navigate', (_event, url) => {
      run.documents += 1;
      this.notePosted(itemId, contents);
      this.typedIn.delete(itemId);
      this.failures.delete(itemId);
      const from = here;
      here = { url, index: contents.navigationHistory.getActiveIndex() };
      clearTimeout(this.letGo.get(itemId));
      this.letGo.delete(itemId);
      this.deps.onMainNavigation?.(contents.id, itemId);
      this.deps.broker.dismissForItem(itemId);
      if (!this.deps.isPrivate?.(itemId)) this.deps.history.visit(url);
      // A custom tab name belongs to a site: leaving the site drops it.
      const before = this.deps.state.getItem(itemId);
      const leftSite = before?.kind === 'web' && before.customTitle !== null && hostOf(from.url) !== hostOf(url) && from.url !== '';
      // A new page: the previous page's video is gone, and its PiP window with it; so is its forced-dark stylesheet.
      this.pips.gone(itemId);
      this.darkSheets.delete(contents.id);
      this.patch(itemId, { url, favicon: null, crashed: false, video: false, pip: false, ...(leftSite ? { customTitle: null } : {}), ...historyFlags(contents) });
      this.applySiteZoom(itemId, contents, url);
      if (signInRefused(url)) this.deps.onSignInRefused?.(itemId, url);
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) {
        const nav = contents.navigationHistory;
        const from = here;
        here = { url, index: nav.getActiveIndex() };
        // The page's own title may be the last one's still: `page-title-updated` brings the new one.
        if (!this.deps.isPrivate?.(itemId) && visitedInPage(from, { ...here, under: nav.getEntryAtIndex(here.index - 1)?.url ?? null })) this.deps.history.visit(url, contents.getTitle());
        this.patch(itemId, { url, ...historyFlags(contents) });
      }
      // The sign-in page reaches its refusal without loading a new document.
      if (isMainFrame && signInRefused(url)) this.deps.onSignInRefused?.(itemId, url);
    });
    contents.on('dom-ready', () => void this.applyDark(contents));
    let titled = false;
    const takeTitle = (title: string, own: boolean): void => {
      this.popped.get(itemId)?.setTitle(this.popoutTitle(itemId, title));
      if (own && !this.deps.isPrivate?.(itemId)) this.deps.history.setTitle(contents.getURL(), title);
      this.patch(itemId, { title });
      this.deps.onMedia?.(itemId, 'title');
    };
    contents.on('page-title-updated', (_event, title) => {
      titled = true;
      takeTitle(title, true);
    });
    contents.on('did-navigate', () => (titled = false));
    // A page with no title of its own (a PDF, a text file) sets off no event, and the tab went on under the name of the page
    // before. Nor does one that is loaded again under the name it had: the page is asked which it is.
    contents.on('dom-ready', () => {
      const url = contents.getURL();
      if (titled || !/^(https?|mozel-page|blob):/i.test(url)) return;
      const page = run.documents;
      void contents.executeJavaScriptInIsolatedWorld(PAGE_SWIPE_WORLD, [{ code: 'document.title' }]).then(
        (own: unknown) => {
          if (own !== '' || titled || page !== run.documents) return;
          const file = fileNameOf(url);
          takeTitle(file ?? displayHost(url), file !== null);
        },
        () => undefined,
      );
    });
    contents.on('found-in-page', (_event, result) => {
      this.deps.onFindResult(itemId, {
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate,
      });
    });
    contents.on('page-favicon-updated', (_event, favicons) => {
      const page = run.documents;
      // Through the page's own session, so a private tab's icon is never fetched or cached by the persistent one.
      void pageIcon(contents.session, favicons).then((data) => {
        // An icon that comes when the tab has gone on, or is gone, is not the next page's.
        if (!data || page !== run.documents || contents.isDestroyed() || this.contentsFor(itemId) !== contents) return;
        this.patch(itemId, { favicon: data });
        if (!this.deps.isPrivate?.(itemId)) this.deps.siteIcon?.(contents.getURL(), data);
      });
    });
  }

  /** The link under the pointer, and the pointer at the page's edges. */
  private wirePointer(itemId: string, contents: WebContents): void {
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
    const edge = new EdgeWatch({
      where: () => {
        const win = this.hosts.get(itemId);
        const view = this.views.get(itemId);
        return win && view ? { win, box: view.getBounds() } : null;
      },
      // Not for a page in full screen (its view is the whole window), nor one whose window now shows another space.
      reached: (side) => {
        const stage = this.stageOf(itemId);
        if (stage && stage.win === this.hosts.get(itemId) && stage.fullscreenItemId === null) this.deps.onEdge?.(itemId, side);
      },
    });
    contents.on('before-mouse-event', (_event, mouse) => edge.mouse(mouse));
    contents.once('destroyed', () => edge.dispose());
    contents.on('update-target-url', (_event, url) => {
      target = url;
      settle();
    });
  }

  /** A page that failed, crashed, closed or took the whole screen, and its menu. */
  private wireEnd(itemId: string, contents: WebContents, run: PageRun): void {
    contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return;
      run.documents += 1;
      this.notePosted(itemId, contents);
      // An unreachable page has no icon. One refused before it was shown (an unsafe port) never reaches did-navigate, which
      // clears the icon, so the tab would keep the previous site's.
      const error = { code, description, url };
      this.failures.set(itemId, error);
      // (One held back from a website is still its page's tab, by its page's name.)
      this.patch(itemId, { loading: false, ...(heldBack(error) ? {} : { title: displayHost(url), favicon: null }), error });
      this.syncVisibility();
      // Failed for lack of network: it reloads by itself once the network returns (a posted form never does).
      this.reconnect.failed(itemId, code, url, this.posted.has(itemId));
    });
    const contentsId = contents.id;
    contents.once('destroyed', () => {
      this.reconnect.forget(itemId);
      this.darkSheets.delete(contentsId);
    });
    contents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return;
      this.patch(itemId, { crashed: true, loading: false, title: 'Page crashed' });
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
      : new WebContentsView({ webPreferences: secureWebPreferences({ session: this.sessionFor(item.id), tab: true, quiet: true }) });
    this.register(item.id, view);
    // Set after the view exists: an address on a tab without a view is one to load (onStateChanged), and the guest loads it
    // itself. An empty window (`window.open()`, then written by its opener) keeps no address.
    if (/^https?:\/\//i.test(url)) this.deps.state.updateItem<WebItem>(item.id, { url, loading: true });
    this.syncVisibility();
    return view.webContents;
  }

  private showContextMenu(itemId: string, contents: WebContents, params: ContextMenuParams): void {
    if (params.isEditable) this.typedIn.set(itemId, true); // what is pasted from this menu comes without a key
    const template = pageMenuTemplate({
      itemId,
      contents,
      params,
      stands: this.views.get(itemId)?.getBounds() ?? { x: 0, y: 0 },
      deps: this.deps,
      pips: this.pips,
      go: { back: () => this.back(itemId), forward: () => this.forward(itemId), reload: () => this.reload(itemId) },
    });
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

const historyFlags = (contents: WebContents): Pick<WebItem, 'canGoBack' | 'canGoForward'> => ({
  canGoBack: contents.navigationHistory.canGoBack(),
  canGoForward: contents.navigationHistory.canGoForward(),
});

/** A view's page, or null: a page that has closed leaves its view with no contents at all, not with destroyed ones. */
function pageIn(view: WebContentsView | undefined): WebContents | null {
  const contents = view?.webContents;
  return contents && !contents.isDestroyed() ? contents : null;
}

/** What a page says of itself before its tab goes to sleep, or Mozel quits; null where it says nothing in time. */
async function restOf(contents: WebContents, patienceMs: number): Promise<PageRest | null> {
  if (contents.isCrashed()) return null;
  const late = new Promise((resolve) => setTimeout(() => resolve(null), patienceMs));
  return readPageRest(await Promise.race([contents.executeJavaScriptInIsolatedWorld(PAGE_SWIPE_WORLD, [{ code: PAGE_REST_SCRIPT }]), late]).catch(() => null));
}

/** The origins of the documents that may be asking for a navigation: the frame that asks where the engine says it, else any in the page. */
function askersOf(contents: WebContents, frame?: WebFrameMain | null): string[] {
  return (frame ? [frame] : framesOf(contents)).map((one) => one.origin);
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
