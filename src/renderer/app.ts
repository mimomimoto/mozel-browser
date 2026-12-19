// Chrome UI entry point: builds the layout, subscribes to main-process events, and routes
// menu commands. Everything visible in the window except web pages is rendered here.

import { hostOfConversation } from '../shared/agent-hosts.ts';
import './styles/app.css';
// Imported first: during an input-method composition, keys belong to the input method before any field sees them.
import './lib/composing.ts';
import { AGENT_PRESETS, DEFAULT_NOTIFICATIONS, REVIEW_STAGE_KEEP, REVIEW_WIDTH, type AgentItem, type BoardItem, type Item, type NotificationSettings, type ProjectItem, type TerminalItem, type PtySessionInfo, type Settings, type ShellLayout, type WebItem } from '../shared/ipc.ts';
import { MAX_PANES } from '../shared/layout.ts';
import { projectOf } from '../shared/lens.ts';
import { answered, finishedWork, wentQuiet } from '../shared/session-status.ts';
import { AgentsPanel } from './components/agents.ts';
import { Wall } from './components/wall.ts';
import { PaneHistory } from './lib/pane-history.ts';
import { TaskComposer, TaskReview } from './components/tasks.ts';
import { HarnessPanel } from './components/harness.ts';
import { SimulatorPanel } from './components/simulator.ts';
import { ConversationHost } from './components/conversation.ts';
import { ProjectPages } from './components/project.ts';
import { Threads } from './lib/threads.ts';
import { BoardPanes } from './components/board-pane.ts';
import { setCodePalette } from './lib/code-colours.ts';
import { BoardAi } from './components/board-ai.ts';
import { BookmarksPanel } from './components/bookmarks.ts';
import { HistoryPanel } from './components/history.ts';
import { Rail } from './components/rail.ts';
import { ReplyBar, type NoticeKind } from './components/replybar.ts';
import { ThreadStrip } from './components/threadstrip.ts';
import { Score } from './components/score.ts';
import { SettingsPanel } from './components/settings.ts';
import { FirstRunSheet } from './components/first-run.ts';
import { Sidebar, type SidebarActions } from './components/sidebar.ts';
import { chatItemId, Stage } from './components/stage.ts';
import { canChatAbout } from '../shared/page-chat.ts';
import { TerminalHost } from './components/terminal.ts';
import { slotsOf, TermPanes, type TermSlot } from './components/term-panes.ts';
import { focusedPane, shownSessionsOf } from '../shared/term-panes.ts';
import { TerminalAway } from './components/terminal-away.ts';
import { api } from './lib/api.ts';
import { tonesByThread } from './lib/team-hue.ts';
import { windowTextBlock } from '../shared/windows.ts';
import { clip, linesWords } from '../shared/context-clip.ts';
import { initAsk } from './lib/ask.ts';
import { h, icon } from './lib/dom.ts';
import { widthGrip } from './lib/width-grip.ts';
import { DURATION, EASE_OUT, pop, prefersReducedMotion } from './lib/motion.ts';
import { PEEK_IN_MS, PEEK_OUT_MS, SIDEBAR_EASE, sidebarMotion, sidebarShape, type SidebarShape } from '../shared/sidebar-motion.ts';
import { followScheme } from './lib/scheme.ts';
import { MaterialSurface } from './lib/material.ts';
import { attributesOf, SHEET_CALL_KEY, SHEET_ROOT_KEY, SHEET_WAITING_KEY, storePatch, type SheetCall, type SheetCallName, type SheetRoot } from '../shared/sheet-mirror.ts';
import { covers, isDrawer, Store, taskOfItem, type Panel, type ToastUndo, type UiState } from './store.ts';
import { IS_MAC, markPlatform } from './lib/platform.ts';
import { keyboardDriven } from './lib/input.ts';
import { startKeyHid } from './lib/key-hid.ts';
import type { AgentHostCard, AgentHostId } from '../shared/agent-hosts.ts';
import { OrcaBotsPage, type BotTarget } from './components/orca-bots.ts';
import type { OrcaBotsView } from '../shared/orca-bots.ts';

markPlatform();

// Apply main's colour scheme before anything is drawn.
followScheme();
// Mozel's own path to a security key that needs its PIN: this page carries the key's reports for main (main/key-link.ts).
startKeyHid();

const store = new Store();
/**
 * The first-run sheet, over the window on a profile's first start (main decides) and from Settings › About. While it
 * is up every web view is hidden.
 */
const setup = new FirstRunSheet({
  space: () => {
    const snapshot = store.state.snapshot;
    const space = snapshot?.spaces.find((candidate) => candidate.id === snapshot.activeSpaceId);
    return space ? { id: space.id, colour: space.colour } : null;
  },
  openUrl: (url) => run(api.invoke('item:open-url', { input: url, background: true })),
  report: (err) => report(err),
  say: (words) => toast(words),
  shown: (on) => run(api.invoke('layout:panel', { panel: on ? 'setup' : covers(store.state.panel) ? store.state.panel : null })),
});
document.body.appendChild(setup.el);
let toastTimer: number | null = null;
let homeDir: string | undefined;
let lastSessions: PtySessionInfo[] = [];

/** How long an undo toast stays: as long as main waits before acting on a settle (`UNDO_MS`). */
const UNDO_MS = 6000;

function toast(message: string, undo: ToastUndo | null = null): void {
  store.update({ toast: message, toastUndo: undo });
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => store.update({ toast: null, toastUndo: null }), undo ? UNDO_MS : 3500);
}

function report(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  toast(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
}

function run(promise: Promise<unknown>): void {
  promise.catch(report);
}

/** Adds a Chrome Web Store extension: main fetches, verifies and asks first. Errors are reported. */
function addFromStore(id: string, itemId: string): Promise<void> {
  return api
    .invoke('ext:store-install', { id, itemId })
    .then(() => undefined)
    .catch(report);
}

/** Counts opened pages, so a page opened after a bot's chat was requested is not replaced by it. */
let panelsOpened = 0;
/**
 * A bot's Home Chat requested from its row and not yet seen in front: `panelsOpened` at the request, and its
 * conversation once main names it (main's answer arrives before the state that shows it in front). Dropped a few
 * seconds after main answered.
 */
let botChatAsked: { seq: number; opened: number; threadId: string | null; until: number } | null = null;
let botChatSeq = 0;

/**
 * Opens a drawer (Sessions, History, Bookmarks: beside the stage, which narrows) or a page that covers the stage
 * (Settings, the Wall), or closes whatever is open.
 */
function setPanel(panel: Panel, instant = keyboardDriven()): void {
  const before = store.state.panel;
  if (panel === before) return;
  if (panel !== null) panelsOpened += 1;
  if (before === 'settings') settingsPanel.leave();
  // Pointer-driven: the panes glide to their new width and the drawer slides in. A key or a menu command gets no motion.
  const drawerMoves = isDrawer(panel) !== isDrawer(before);
  const animate = drawerMoves && !instant;
  if (animate) stage.glide();
  drawerEl.classList.toggle('instant', !animate);
  store.update({ panel });
  // Main hides the web views only under a page that covers them.
  run(api.invoke('layout:panel', { panel: setup.isOpen ? 'setup' : covers(panel) ? panel : null }));
  // The Sessions drawer and the Wall show live terminal tails.
  run(api.invoke('term:tail-watch', { on: panel === 'agents' || panel === 'wall' }));
  // A new task is for the project whose folder asked, else for the current one.
  if (panel === 'tasks') {
    taskComposer.opened(taskFolder, taskHost);
    taskFolder = undefined;
    taskHost = undefined;
  }
  // The review reads its task's changes only while open.
  if (panel === 'review') taskReview.opened();
  else if (before === 'review') taskReview.closed();
  if (panel === 'harness') harnessPanel.opened(store.state);
  // The simulator's screen is requested only while its drawer is open.
  if (panel === 'simulator') simulatorPanel.opened();
  else if (before === 'simulator') simulatorPanel.closed();
}

/** The project the next new-task card is for (the "+" of its folder in the sidebar). */
let taskFolder: string | undefined;
/** The host whose section opened the desk. */
let taskHost: AgentHostId | undefined;
function newTask(folder?: string, hostId?: AgentHostId): void {
  taskFolder = folder;
  taskHost = hostId;
  if (store.state.panel === 'tasks') {
    taskComposer.opened(taskFolder, taskHost);
    taskFolder = undefined;
    taskHost = undefined;
  } else setPanel('tasks');
  requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.focus()));
}

function togglePanel(panel: Exclude<Panel, null>, instant = keyboardDriven()): void {
  const next = store.state.panel === panel ? null : panel;
  setPanel(next, instant);
  if (next === 'history') {
    void history.refresh();
    requestAnimationFrame(() => history.focus());
  }
  if (next === 'bookmarks') requestAnimationFrame(() => bookmarks.focus());
  if (next === 'settings') void settingsPanel.refresh();
  if (next === 'agents') {
    // Its cards are drawn on the next frame; then they take focus (↑ ↓ ↩, Escape closes the drawer).
    requestAnimationFrame(() => requestAnimationFrame(() => agents.focus()));
  }
  // The store draws on the next frame; then the waiting tile (or the first) takes focus.
  if (next === 'wall') requestAnimationFrame(() => requestAnimationFrame(() => wall.focus()));
  if (next === 'tasks') requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.focus()));
  // Pages opened from the keyboard appear at once; a mouse click gets the short settle.
  if (covers(next) && !instant) requestAnimationFrame(() => pop(panelLayer));
}

/** An item was requested: a page that covers the stage closes. Drawers stay. */
// ----- focus mode ------------------------------------------------------------------
// The window's top row (the stage's bar with the address) goes and the stage rises to the window's top. Main reads the
// pointer and brings the row back while it is at the window's top edge, the stage moving down under it (nothing is
// resized: the pages only move), and takes it away when the pointer leaves (main/top-reveal.ts).
let focusMode = api.boot?.shell?.focusMode === true;
/** The reasons the chrome page last asked main to hold the row out for. */
const topHolds = new Set<string>();
function applyFocusMode(): void {
  appEl.classList.toggle('focus-mode', focusMode);
  if (!focusMode) appEl.classList.remove('top-out');
  stage.setFocusMode(focusMode);
}
/** Focus mode on or off: the stage's top moves by the row's height, gliding from a press, at once for a key or less motion. */
function toggleFocusMode(instant = keyboardDriven()): void {
  const before = stage.el.getBoundingClientRect();
  focusMode = !focusMode;
  topHolds.clear();
  applyFocusMode();
  void api.invoke('shell:set', { focusMode }).then(() => holdTop('find', focusMode && sidebar.findShown())).catch(() => undefined);
  if (instant || prefersReducedMotion()) stage.layoutNow();
  else stage.glideFrom(before, { duration: DURATION.base, easing: EASE_OUT });
}
/** Holds the row out for `reason` while focus mode is on (main brings it if it is away), or lets it go. */
function holdTop(reason: string, on: boolean): void {
  if (on === topHolds.has(reason)) return;
  if (on) topHolds.add(reason);
  else topHolds.delete(reason);
  void api.invoke('shell:top-hold', { reason, on }).catch(() => undefined);
}
api.on('shell:top', ({ out }) => {
  if (!focusMode) return;
  const ms = prefersReducedMotion() ? 0 : out ? PEEK_IN_MS : PEEK_OUT_MS;
  appEl.style.setProperty('--top-ms', `${ms}ms`);
  appEl.classList.toggle('top-out', out);
  stage.follow(ms);
});

function showStage(): void {
  if (covers(store.state.panel)) setPanel(null);
}

// ----- layout ---------------------------------------------------------------------

const stage = new Stage(store, {
  onBounds: (rect) => run(api.invoke('layout:bounds', rect)),
  onPanes: (panes, alone) => {
    run(api.invoke('layout:panes', { panes, alone }));
  },
  onRatio: (splitId, ratio) => run(api.invoke('layout:ratio', { splitId, ratio })),
  dividerMenu: (splitId, x, y) => run(api.invoke('layout:divider-menu', { splitId, x, y })),
  activate: (itemId) => run(api.invoke('item:activate', { itemId })),
  retry: (itemId) => run(api.invoke('nav:reload', { itemId })),
  openPalette: () => run(api.invoke('palette:show', { mode: 'current' })),
  newTerminal: () => run(api.invoke('item:create', { kind: 'terminal' })),
  newBoard: () => run(api.invoke('board:new')),
  paneMenu: (itemId, pane, x, y) => run(api.invoke('pane:context-menu', { itemId, pane, x, y })),
  removePane: (pane) => run(api.invoke('layout:remove-pane', { pane })),
  swapPanes: (pane, withPane) => run(api.invoke('layout:swap', { pane, withPane })),
  movePane: (pane, toPane, zone) => run(api.invoke('layout:move-pane', { pane, toPane, zone })),
  assignPane: (pane, itemId) => {
    endDrag();
    run(api.invoke('layout:assign', { pane, itemId }));
  },
  insertPane: (pane, itemId, zone) => {
    endDrag();
    run(api.invoke('layout:insert', { pane, itemId, zone }));
  },
  setLayout: (kind, itemIds) => {
    endDrag();
    run(api.invoke('layout:set', { kind, itemIds }));
  },
  onDragMode: (active) => run(api.invoke('layout:drag', { active })),
  // Terminals wait for a glide to end and are fitted once, to the pane's final size.
  onSettled: () => terminals.refit(),
  pictures: (options) => api.invoke('layout:pictures', options).then(({ pictures }) => pictures),
  hidePictures: (itemIds) => api.invoke('layout:picture-hide', { itemIds }),
  showPictures: () => api.invoke('layout:picture-show'),
  toggleFocus: () => store.update((s) => ({ focus: !s.focus })),
  toggleFocusMode: () => toggleFocusMode(),
  navigate: (itemId, direction) => run(api.invoke(`nav:${direction}`, { itemId })),
  historyMenu: (itemId, direction, x, y) => run(api.invoke('nav:history-menu', { itemId, direction, x, y })),
  // The palette edits the active item's address: the pane takes focus first.
  openAddress: (itemId) => run(api.invoke('item:activate', { itemId }).then(() => api.invoke('palette:show', { mode: 'current' }))),
  siteMenu: (itemId, x, y) => run(api.invoke('site:menu', { itemId, x, y })),
  resetZoom: (itemId) => run(api.invoke('nav:zoom', { itemId, action: 'reset' })),
  copyLink: (url) =>
    navigator.clipboard.writeText(url).then(
      () => toast('Link copied'),
      (err: unknown) => {
        report(err);
        throw err;
      },
    ),
  toggleMute: (itemId, muted) => run(api.invoke('item:mute', { itemId, muted })),
  togglePip: (itemId) => run(api.invoke('nav:pip', { itemId })),
  agentMenu: (itemId, x, y, keys) => run(api.invoke('page:agent-menu', { itemId, x, y, keys })),
  share: (itemId, x, y) => run(api.invoke('page:share', { itemId, x, y })),
  passwordMenu: (itemId, x, y) => run(api.invoke('pw:menu', { itemId, x, y })),
  addFromStore,
  reviewTask,
  openBot: (target) => openBotPage(target),
  openUrl: (url) => run(api.invoke('item:open-url', { input: url, background: true })),
  exitReader: () => {
    const current = store.state.reader;
    if (current) void toggleReader(current.itemId);
  },
  popin: (itemId) => run(api.invoke('item:popin', { itemId })),
  report,
  // Closes a page's or a board's own conversation panel; its width is kept for next time.
  closeChat: (itemId) => {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind === 'board') run(api.invoke('boardchat:close', { itemId }));
    else run(api.invoke('pagechat:close', { itemId }));
  },
  // Opens (creating the conversation the first time) or closes a board's own conversation panel.
  boardChat: (itemId, keys, open) => {
    if (open) run(api.invoke('boardchat:open', { itemId, keys }));
    else run(api.invoke('boardchat:close', { itemId }));
  },
  boardMenu: (itemId, x, y, keys) => run(api.invoke('board:send-menu', { itemId, x, y, keys })),
  chatWidth: (width) => void api.invoke('shell:set', { pageChatWidth: width }).catch(() => undefined),
  agentName: (presetId) => presetNames.get(presetId) ?? '',
});

/** Reader view: extract while the page is visible, then hide the native view under the article. */
async function toggleReader(itemId: string): Promise<void> {
  const current = store.state.reader;
  if (current?.itemId === itemId) {
    store.update({ reader: null });
    run(api.invoke('reader:set', { itemId, on: false }));
    return;
  }
  if (current) run(api.invoke('reader:set', { itemId: current.itemId, on: false }));
  store.update({ reader: { itemId, article: null, loading: true } });
  try {
    const article = await api.invoke('reader:extract', { itemId });
    if (store.state.reader?.itemId !== itemId) return;
    if (!article) {
      store.update({ reader: null });
      toast('No article found on this page');
      return;
    }
    store.update({ reader: { itemId, article, loading: false } });
    run(api.invoke('reader:set', { itemId, on: true }));
  } catch (err) {
    store.update({ reader: null });
    report(err);
  }
}
const agentsEl = h('div', { class: 'agents', hidden: true });
const historyEl = h('div', { class: 'history', hidden: true });
const bookmarksEl = h('div', { class: 'bookmarks', hidden: true });
const settingsEl = h('div', { class: 'settings', hidden: true });
const wallEl = h('div', { class: 'wall', hidden: true });
const tasksEl = h('div', { hidden: true });
const reviewEl = h('div', { hidden: true });
const harnessEl = h('div', { hidden: true });
const simulatorEl = h('div', { hidden: true });
// A page of one of Orca's bots, over the stage like Settings.
const botsEl = h('div', { hidden: true });
// Settings, the Wall and the new-task card cover the stage.
const panelLayer = h('div', { class: 'panel-layer', hidden: true }, settingsEl, wallEl, tasksEl, botsEl);
stage.el.appendChild(panelLayer);
// Sessions, History, Bookmarks and a task's review open as a drawer beside the stage, which narrows and stays usable.
const drawerEl = h(
  'aside',
  { class: 'drawer', hidden: true },
  agentsEl,
  historyEl,
  bookmarksEl,
  reviewEl,
  harnessEl,
  simulatorEl,
  h('button', { class: 'iconbtn sm drawer-close', title: 'Close', on: { click: () => setPanel(null) } }, icon('x', 12)),
);
const stageRow = h('div', { class: 'stage-row' }, stage.el, drawerEl);
/**
 * The Git panel's width, set by dragging its left edge or by arrow keys and kept by main in the shell settings (the
 * chrome page's own storage is cleared at quit). Null until set. The window narrows it further so the stage keeps
 * REVIEW_STAGE_KEEP.
 */
let reviewWidth: number | null = null;
const reviewMax = (): number => Math.max(REVIEW_WIDTH.min, Math.min(REVIEW_WIDTH.max, stageRow.clientWidth - REVIEW_STAGE_KEEP));
function placeReviewWidth(): void {
  if (store.state.panel !== 'review' || reviewWidth === null) content.style.removeProperty('--drawer-w');
  else content.style.setProperty('--drawer-w', `${Math.min(reviewMax(), Math.max(REVIEW_WIDTH.min, reviewWidth))}px`);
  if (store.state.panel === 'review') reviewGrip.refresh();
}
const reviewGrip = widthGrip({
  className: 'gp-grip',
  label: 'Width of the Git panel',
  min: () => REVIEW_WIDTH.min,
  max: reviewMax,
  width: () => drawerEl.getBoundingClientRect().width,
  set: (width) => {
    reviewWidth = width;
    placeReviewWidth();
  },
  done: (width) => {
    reviewWidth = width;
    placeReviewWidth();
    run(api.invoke('shell:set', { reviewWidth: width }));
  },
  reset: () => {
    reviewWidth = null;
    placeReviewWidth();
    run(api.invoke('shell:set', { reviewWidth: null }));
  },
  // The stage's content keeps its width while the edge is dragged and is laid out once at the end.
  dragging: (on) => stage.hold(on),
});
reviewGrip.el.hidden = true;
drawerEl.prepend(reviewGrip.el);
window.addEventListener('resize', () => placeReviewWidth());
// Windows and Linux draw their window controls over the top-right corner: keep a draggable strip free there.
const content = h('main', { class: 'content' }, IS_MAC ? null : h('div', { class: 'winbar' }), stageRow);

// Orca's bots: a bot's page, a group's room, the sheets for new ones. A chat opened from them goes to the stage.
const botsPage = new OrcaBotsPage(botsEl, { report, close: () => setPanel(null), open: (target) => openBotPage(target), home: () => store.state.info?.homeDir });
function openBotPage(target: BotTarget, instant = keyboardDriven()): void {
  store.update({ botPage: target });
  if (store.state.panel !== 'bot') {
    setPanel('bot', instant);
    if (!instant) requestAnimationFrame(() => pop(panelLayer));
  }
  botsEl.hidden = false;
  botsPage.show(target);
  if (target?.kind === 'new-bot' || target?.kind === 'new-group') botsPage.focus();
}
const botsAre = (view: OrcaBotsView): void => {
  store.update({ orcaBots: view });
  botsPage.setView(view);
};
api.on('orca-bots:update', botsAre);
api.on('orca-bots:changed', ({ botId }) => {
  if (store.state.panel === 'bot') botsPage.changed(botId);
});
void api
  .invoke('orca-bots:view')
  .then(botsAre)
  .catch(() => undefined);

const sidebarActions: SidebarActions = {
  openBot: (target) => openBotPage(target),
  // A bot's row pressed: its Home Chat on the stage, as a conversation's row shows its conversation.
  openBotChat: (botId) => {
    showStage();
    // Orca may take a moment (it creates the Home Chat on first use): a page opened meanwhile stays over it.
    const seq = ++botChatSeq;
    botChatAsked = { seq, opened: panelsOpened, threadId: null, until: Number.POSITIVE_INFINITY };
    api
      .invoke('orca-bots:chat', { botId, which: 'home' })
      .then(({ threadId }) => {
        if (botChatAsked?.seq === seq) botChatAsked = { ...botChatAsked, threadId, until: performance.now() + 3_000 };
      })
      .catch((error: unknown) => {
        if (botChatAsked?.seq === seq) botChatAsked = null;
        report(error);
      });
  },
  // A saved draft: the new-task card in its project, with its words and agent.
  openDraft: (draft) => {
    newTask(draft.folder);
    requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.fromDraft(draft)));
  },
  review: (taskId) => {
    if (store.state.panel !== 'review') setPanel('review');
    taskReview.show(taskId);
  },
  hold: holdSidebar,
  release: releaseSidebar,
  openUrl: (input, itemId) => run(api.invoke('item:open-url', itemId ? { input, itemId } : { input })),
  activateItem: (itemId) => {
    showStage(); // also when it is already the active item: the row was clicked to see it
    run(api.invoke('item:activate', { itemId }));
  },
  closeItem: (itemId) => closeItem(itemId),
  undoSettle: (threadId) => {
    store.update({ toast: null, toastUndo: null });
    run(api.invoke('agent:unsettle', { threadId }));
  },
  // Tabs the filter closed together: Undo reopens as many as went, last closed first.
  closedTogether: (count) => toast(`Closed ${count} ${count === 1 ? 'tab' : 'tabs'}`, { reopen: count }),
  // The broom above the list: main keeps where the pages stood, and Undo puts them all back.
  closedPages: (closeId, count) => toast(`Closed ${count} ${count === 1 ? 'page' : 'pages'}`, { pages: closeId }),
  bringPagesBack: (closeId) => {
    store.update({ toast: null, toastUndo: null });
    run(api.invoke('pages:bring-back', { closeId }));
  },
  undoClose: (count) => {
    store.update({ toast: null, toastUndo: null });
    void (async () => {
      for (let left = count; left > 0; left -= 1) await api.invoke('item:reopen-closed');
    })().catch(report);
  },
  moveItem: (itemId, toIndex) => run(api.invoke('item:move', { itemId, toIndex })),
  moveItemToSpace: (itemId, spaceId) => run(api.invoke('item:move-to-space', { itemId, spaceId })),
  newTab: () => run(api.invoke('palette:show', { mode: 'new' })),
  newTerminal: () => run(api.invoke('item:create', { kind: 'terminal' })),
  newBoard: () => run(api.invoke('board:new')),
  newTask,
  togglePanel,
  toggleSidebar,
  toggleProjects,
  // A project's tab pressed in the right sidebar: shown here, whichever space held it (main moves it into this space).
  showProjectItem: (itemId) => {
    showStage();
    run(api.invoke('project:show', { itemId }));
  },
  showHelper: (leadItemId, title) => {
    showStage();
    run(api.invoke('project:show', { itemId: leadItemId }));
    // Once the lead's conversation is in front, open its helper's call and scroll it into view.
    const show = (tries: number): void => {
      if (store.activeItem()?.id === leadItemId && conversations.showHelper(leadItemId, title)) return;
      if (tries > 0) window.setTimeout(() => show(tries - 1), 50);
    };
    show(40);
  },
  blurToContent: () => {
    const active = store.activeItem();
    if (active) run(api.invoke('item:activate', { itemId: active.id }));
  },
  openFavorite: (id, background) => run(api.invoke('favorite:open', { id, background })),
  addFavorite: (url) => run(api.invoke('favorite:add', { url })),
  moveFavorite: (id, toIndex) => run(api.invoke('favorite:move', { id, toIndex })),
  toggleMute: (itemId, muted) => run(api.invoke('item:mute', { itemId, muted })),
  addFromStore,
  zoom: (itemId, action) => run(api.invoke('nav:zoom', { itemId, action })),
  dragItem: (itemId) => {
    if (itemId === null) endDrag();
    else stage.setDraggingItem(itemId);
  },
  splitWith: (itemId, otherId) => {
    const space = store.activeSpace();
    const panes = space?.layout?.itemIds ?? [];
    const pane = panes.indexOf(itemId);
    if (pane !== -1 && panes.length < MAX_PANES && !panes.includes(otherId)) run(api.invoke('layout:insert', { pane, itemId: otherId, zone: 'right' }));
    else run(api.invoke('layout:set', { kind: 'columns', itemIds: [itemId, otherId] }));
  },
  swapPanes: (pane, withPane) => run(api.invoke('layout:swap', { pane, withPane })),
  insertPane: (pane, itemId, zone) => run(api.invoke('layout:insert', { pane, itemId, zone })),
  assignPane: (pane, itemId) => run(api.invoke('layout:assign', { pane, itemId })),
  toggleFocus: () => store.update((s) => ({ focus: !s.focus })),
  // Find in page for a terminal's lines or a conversation's words.
  terminalFind: (itemId, text, forward, next) => (store.state.snapshot?.items[itemId]?.kind === 'agent' ? conversations.search(itemId, text, forward, next) : terminals.search(itemId, text, forward, next)),
  terminalFindClear: (itemId) => (store.state.snapshot?.items[itemId]?.kind === 'agent' ? conversations.clearSearch(itemId) : terminals.clearSearch(itemId)),
  report,
};
/** What needs the user, from the right sidebar: its count (the Dock badge) and its conversations (the spaces' marks). */
let lastWaitCount = -1;
let waitingConversations: ReadonlySet<string> | null = null;
sidebarActions.waitingConversations = () => waitingConversations;
const sidebar = new Sidebar(store, sidebarActions);
// The right sidebar, with the projects. Its count of what needs the user is the Dock badge: what waits on an action and is listed on the
// right (main keeps one per window and shows the highest).
const projectsActions: SidebarActions = {
  ...sidebarActions,
  hold: holdProjects,
  release: releaseProjects,
  waiting: (count, conversations) => {
    if (count !== lastWaitCount) {
      lastWaitCount = count;
      run(api.invoke('attention:set', { count: Math.min(count, 999) }));
    }
    waitingConversations = conversations;
    sidebar.waitsChanged();
  },
};
const projects = new Sidebar(store, projectsActions, 'right');
// The waiting filter belongs to the window: turned on in the left's search row, it dims what does not wait on both
// sides, and ends on both however it ended (its button, Escape, nothing left waiting).

const terminals = new TerminalHost({
  parking: stage.parkingEl,
  // "Session ended" › Close: the tab, or only that pane of a split tab.
  onClose: (itemId, paneId) => {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind === 'terminal' && item.panes) run(api.invoke('term:pane-close', { itemId, paneId }));
    else closeItem(itemId);
  },
  onFocusPane: (itemId, paneId) => run(api.invoke('term:pane-focus', { itemId, paneId })),
  // A shell its tab does not show printed something: a dot on its name in the strip.
  onNews: (sessionId) => termPanes.news(sessionId),
  onPaneTitle: (sessionId, title) => run(api.invoke('term:pane-title', { sessionId, title })),
  session: (sessionId) => store.state.sessions.find((one) => one.id === sessionId),
  onTitle: (itemId, title) => {
    const item = store.state.snapshot?.items[itemId];
    // A terminal in its own window still reports here (its copy is parked), so it is renamed from here, once.
    // A task agent's tab keeps the task's name: program titles would make all such tabs read alike.
    if (!item || (item.kind === 'terminal' && store.state.tasks.some((task) => task.sessionId === item.sessionId))) return;
    run(api.invoke('item:rename', { itemId, title }));
  },
  onError: toast,
  onFind: () => sidebar.showFind(),
  onBell: (sessionId) => {
    run(api.invoke('term:bell', { sessionId }));
    termPanes.news(sessionId);
    if (visibleSessionIds().has(sessionId)) return;
    store.update((s) => ({ attention: [...new Set([...s.attention, sessionId])] }));
    replyBar.notify(sessionId, 'bell');
  },
});
const terminalAway = new TerminalAway();
// A terminal tab's own panes (components/term-panes.ts).
const termPanes = new TermPanes({
  onRatio: (itemId, splitId, ratio) => run(api.invoke('term:pane-ratio', { itemId, splitId, ratio })),
  freeze: (keys) => terminals.freeze(keys),
  thaw: () => terminals.thaw(),
  onPress: (itemId, paneId) => run(api.invoke('term:pane-focus', { itemId, paneId })),
  // The strip of a tab's shells: a name pressed shows its shell with focus, + adds one, × closes one (asking first while
  // a program runs), its menu, a drag.
  onShow: (itemId, paneId) => {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind !== 'terminal') return;
    if (focusedPane(termPanes.asShown(item)) === paneId && store.activeItem()?.id === itemId) return terminals.focusActive();
    // Redraw at once with the same snapshot, and tell main.
    termPanes.choose(itemId, paneId);
    store.update((state) => ({ snapshot: state.snapshot }));
    run(api.invoke('term:pane-focus', { itemId, paneId }));
  },
  onNewShell: (itemId) => run(api.invoke('term:new-shell', { itemId })),
  onCloseShell: (itemId, paneId) => run(api.invoke('term:pane-close', { itemId, paneId })),
  onStripMenu: (itemId, paneId) => run(api.invoke('term:shells-menu', { itemId, ...(paneId ? { paneId } : {}) })),
  onMoveShell: (itemId, paneId, index) => run(api.invoke('term:shell-move', { itemId, paneId, index })),
});
// Boards (components/board-pane.ts): one pane each, the file written as it changes.
const boards = new BoardPanes({ parking: stage.parkingEl, onError: toast });
// Applies the AI's drawings to boards (components/board-ai.ts) for the page's lifetime.
const boardAi = new BoardAi({ store, boards, report: toast });
void boardAi;
// Conversations with agents, drawn by Mozel (components/conversation.ts).
const threads = new Threads();
/** Opens the review drawer at what one turn of a conversation changed. */
const reviewTurnOf = (itemId: string, threadId: string, turnId: string): void => {
  const task = taskOfItem(store.state.tasks, store.state.snapshot?.items[itemId]);
  if (store.state.panel !== 'review') setPanel('review');
  taskReview.showTurn(task?.id ?? null, threadId, turnId);
};
/** What the conversation's task changed; for a conversation without a task, what its last turn changed. */
const reviewOf = (itemId: string, threadId: string, turnId: string | null): void => {
  const task = taskOfItem(store.state.tasks, store.state.snapshot?.items[itemId]);
  if (task === undefined && turnId === null) return toast('Nothing has been changed here yet');
  if (store.state.panel !== 'review') setPanel('review');
  if (task !== undefined) taskReview.show(task.id);
  else if (turnId !== null) taskReview.showTurn(null, threadId, turnId);
};
/** This agent's setup page in the project's folder (the harness drawer when it has no project). */
const agentSetupOf = (itemId: string): void => {
  const space = store.activeSpace();
  const item = store.state.snapshot?.items[itemId];
  const groupId = item && space ? projectOf(item, space) : null;
  if (item?.kind === 'agent' && groupId !== null) run(api.invoke('project:page', { groupId, page: 'setup', threadId: item.threadId }));
  else togglePanel('harness');
};
// The score is created after the conversations; their thread events reach it through this handle.
let scoreLink = null as Score | null;
const conversations = new ConversationHost({
  parking: stage.parkingEl,
  threads,
  store,
  report,
  openLink: (url) => run(api.invoke('item:create', { kind: 'web', url })),
  reviewTurn: reviewTurnOf,
  // The harness button of the conversation in front toggles the drawer.
  harness: () => togglePanel('harness'),
  review: reviewOf,
  find: () => sidebar.showFind(),
  agentSetup: agentSetupOf,
  ...(IS_MAC ? { simulator: () => togglePanel('simulator') } : {}),
  // A part of a conversation saved as a file: a toast with Show in Finder.
  saved: (name, id) => toast(`Saved ${name}`, { reveal: id }),
});
// A conversation or review in its own window hands its review, harness or agent page to this window; main has already
// brought this window forward with the conversation's tab in front.
api.on('review:handed', ({ what, itemId, text }) => {
  if (what === 'new-task') newTask();
  else if (what === 'comment' && itemId !== undefined && text !== undefined) requestAnimationFrame(() => requestAnimationFrame(() => conversations.insert(itemId, text, true)));
});
// A terminal moved to its own window, or back: its pane here says so, or shows it again.
api.on('terminal:out', ({ itemIds }) => store.update({ terminalsOut: itemIds }));
api.on('conversation:handed', ({ itemId, what, threadId, turnId }) => {
  const item = store.state.snapshot?.items[itemId];
  if (item?.kind !== 'agent') return;
  if (what === 'turn' && turnId) reviewTurnOf(itemId, threadId ?? item.threadId, turnId);
  else if (what === 'review') reviewOf(itemId, threadId ?? item.threadId, turnId ?? null);
  else if (what === 'harness') {
    if (store.state.panel !== 'harness') togglePanel('harness');
  } else if (what === 'setup') agentSetupOf(itemId);
});
const agents = new AgentsPanel(agentsEl, store, { onError: toast, homeDir: () => homeDir, openWall: () => togglePanel('wall') });
// Screen-reader text of a session: inside Mozel's tmux the terminal holds only the screen, so the scrollback is asked
// of tmux once the session is quiet (lib/pane-history.ts), and the readers look again when it arrives.
const paneHistory = new PaneHistory({
  session: (sessionId) => store.session(sessionId),
  local: (sessionId, max) => terminals.transcript(sessionId, max),
  ask: (sessionId, rows) => api.invoke('term:history', { sessionId, rows }),
  arrived: (sessionId) => {
    replyBar.render(store.state);
    if (store.state.panel === 'wall') {
      const session = store.session(sessionId);
      if (session) wall.reread(session);
    }
  },
});
// Every live session at once. Answering from a tile is answering from the strip.
const wall = new Wall(wallEl, {
  open: (sessionId) => {
    setPanel(null);
    run(api.invoke('item:create', { kind: 'terminal', sessionId }));
  },
  reply: (sessionId, text) => run(api.invoke('term:reply', { sessionId, text, ai: true })),
  write: (sessionId, data) => run(api.invoke('term:write', { sessionId, data })),
  // Includes the scrollback: a long answer's marker has scrolled away by the time it ends.
  screen: (sessionId) => paneHistory.transcript(sessionId, 240),
  handled: (sessionId) => store.update((s) => ({ attention: s.attention.filter((id) => id !== sessionId) })),
  openSessions: () => togglePanel('agents'),
  close: () => setPanel(null),
});
/** Reports a task surface's message: an Error as every error is reported, a plain sentence as a toast. */
const sayOfTask = (message: unknown): void => {
  if (message instanceof Error) report(message);
  else if (typeof message === 'string' && message !== '') toast(message);
};
const taskComposer = new TaskComposer(tasksEl, {
  report: sayOfTask,
  glide: (from) => conversations.glideFrom(from),
  homeDir: () => homeDir,
  // New Project from the desk's All projects…: its card in the right sidebar; once made, the desk's project.
  newProject: (hostId, made) => projects.showNewProject(hostId, null, made),
  // The new task's tab coming to the front usually has closed the card already; a created task shows its own tab.
  close: () => {
    if (store.state.panel === 'tasks') setPanel(null);
  },
  save: (patch) => run(api.invoke('settings:set', patch)),
});
// A project's pages (components/project.ts): its overview and feature pages, as tabs in its folder.
const projectPages = new ProjectPages({
  parking: stage.parkingEl,
  store,
  report: (error) => toast(error instanceof Error ? error.message : String(error)),
  newTask: (folder) => newTask(folder),
  openDraft: (draft) => {
    newTask(draft.folder);
    requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.fromDraft(draft)));
  },
  // Open the card for the project, then fill it from the issue (as a prompt link's draft does).
  taskFromIssue: (folder, issue) => {
    newTask(folder);
    requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.fromIssue(issue)));
  },
  showReview: (taskId) => {
    if (store.state.panel !== 'review') setPanel('review');
    taskReview.show(taskId);
  },
  home: () => homeDir,
  // A mouse press: scroll the heading into view as the menu bar's items do (no motion either way).
  openSettings: (section, heading) => {
    settingsPanel.showSection(section);
    setPanel('settings');
    void settingsPanel.refresh().then(() => {
      if (heading) settingsPanel.reveal(heading);
    });
  },
  // A host's conversation the right sidebar does not list (a helper ask, a quick chat, a settled one) is not on the
  // overview either; Mozel's own are all the project's.
  listed: (threadId) => projects.shown === null || hostOfConversation(threadId) === null || projects.shown.has(threadId),
});
const harnessPanel = new HarnessPanel(harnessEl, { report: (error) => toast(error instanceof Error ? error.message : String(error)) });
const simulatorPanel = new SimulatorPanel(simulatorEl, {
  report,
  // The screenshot goes to the conversation in front, beside its field.
  attach: (mediaType, data) => {
    const active = store.activeItem();
    if (active?.kind !== 'agent') return false;
    conversations.attachTo(active.id, mediaType, data);
    return true;
  },
});
const taskReview = new TaskReview(reviewEl, {
  report: sayOfTask,
  homeDir: () => homeDir,
  activate: (itemId) => run(api.invoke('item:activate', { itemId })),
  // Bring the conversation to the front, then put the words in its field.
  comment: (itemId, text) => {
    run(api.invoke('item:activate', { itemId }));
    requestAnimationFrame(() => requestAnimationFrame(() => conversations.insert(itemId, text, true)));
  },
  newTask: () => newTask(),
  close: () => {
    if (store.state.panel === 'review') setPanel(null);
  },
  // The review of this task in its own window (for a second monitor); the drawer closes.
  popOut: (taskId) => {
    run(api.invoke('review:window', { taskId }));
    if (store.state.panel === 'review') setPanel(null);
  },
  // The History tab and the score show one commit together; a commit of the conversation in front scrolls to its turn.
  history: {
    chose: (pick, animate) => {
      scoreLink?.showCommit(pick, animate);
      const turnId = pick?.turnId;
      if (!turnId || !pick.threadId) return;
      const active = store.activeItem();
      if (active?.kind === 'agent' && active.threadId === pick.threadId) conversations.showTurn(active.id, turnId);
    },
    peek: (pick) => scoreLink?.peekCommit(pick),
  },
});
/** The chip on a task's pane: opens or closes that task's review. */
function reviewTask(itemId: string, tab?: 'changes' | 'history'): void {
  const task = taskOfItem(store.state.tasks, store.state.snapshot?.items[itemId]);
  if (!task) return;
  const open = store.state.panel === 'review' && store.activeItem()?.id === itemId;
  // Pressed on the tab it shows, it closes; on the other part of the chip, it switches to that tab.
  if (open && (tab === undefined || taskReview.shownTab() === tab)) return setPanel(null);
  if (store.state.panel !== 'review') setPanel('review');
  taskReview.show(task.id);
  if (tab) taskReview.showTab(tab);
}
const history = new HistoryPanel(historyEl, { onError: toast });

/**
 * ⌘S, ⇧⌘S, ⌃⌘S, the View menu and the sidebar's button: a peeked sidebar stays; a pinned one hides completely (the left
 * edge brings it out again); a hidden one comes back. A press animates; a key or menu command (`instant`) does not.
 */
function toggleSidebar(instant = keyboardDriven()): void {
  holds.clear(); // the user decides from here on
  sideInstant = instant;
  store.update((s) => (s.sidebarPeek ? { sidebarVisible: true, sidebarPeek: false } : s.sidebarVisible ? { sidebarVisible: false, sidebarPeek: false, sidebarFold: 'hidden' as const } : { sidebarVisible: true, sidebarPeek: false }));
}
/**
 * The pointer touched the left edge, or something is dragged there: the sidebar comes out as its sheet until the pointer
 * leaves it. Main decides that, from the system's pointer (main/sheet-window.ts): this page's pointer events disagree
 * with where the pointer is once the sheet's window lies over it.
 */
function peekSidebar(): void {
  if (store.state.sidebarVisible) return;
  sideInstant = false;
  store.update({ sidebarVisible: true, sidebarPeek: true });
}

// ----- a peek's sheet over the stage -----------------------------------
// A peek lays nothing out again and changes nothing on the stage: the sidebar comes out in a window of its own over it
// (main/sheet-window.ts), with macOS's glass behind it, so the pages under it go on drawing and show through. The chrome
// page keeps its hidden layout. The sheet's page is the sidebar's own component (renderer/sheet.ts): it draws this page's
// store, sent while a sheet is out, and hands its actions back here.

type Side = 'left' | 'right';
/** A side's width setting in points (the sheet's window takes it). */
function sidebarWidth(side: Side): number {
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(side === 'left' ? '--sidebar-w' : '--sidebar-r-w'));
  return Number.isFinite(value) && value > 0 ? value : 280;
}
/** A side's sheet is out, or coming. */
const sheetOut: Record<Side, boolean> = { left: false, right: false };
/** The store as last sent to the sheets, by key: only what changed goes next time. */
const sheetSent = new Map<string, unknown>();
let sheetRootSent = '';
let sheetWaitingSent: ReadonlySet<string> | null | undefined;
/**
 * Sends the sheets what changed in the store (and on the root, and what waits) since the last time; everything when
 * `full` (a sheet's page asked, having just loaded). Only while a sheet is out: one coming out first gets what it missed.
 */
function mirrorToSheets(full: boolean): void {
  if (!full && !sheetOut.left && !sheetOut.right) return;
  const patch = storePatch(sheetSent, store.state as unknown as Record<string, unknown>, full);
  const root: SheetRoot = { html: attributesOf(document.documentElement), body: attributesOf(document.body) };
  const rootJson = JSON.stringify(root);
  if (full || rootJson !== sheetRootSent) {
    patch[SHEET_ROOT_KEY] = root;
    sheetRootSent = rootJson;
  }
  const waits = sidebarActions.waitingConversations?.() ?? null;
  if (full || waits !== sheetWaitingSent) {
    patch[SHEET_WAITING_KEY] = waits ? [...waits] : null;
    sheetWaitingSent = waits;
  }
  if (!full && Object.keys(patch).length === 0) return;
  void api.invoke('sheet:mirror', { json: JSON.stringify(patch), full }).catch(() => undefined);
}
store.subscribe(() => mirrorToSheets(false));
const rootWatch = new MutationObserver(() => mirrorToSheets(false));
rootWatch.observe(document.documentElement, { attributes: true });
rootWatch.observe(document.body, { attributes: true });
api.on('sheet:wanted', () => {
  sheetSent.clear();
  mirrorToSheets(true);
});
/** Brings a side's sheet out: first what it missed, then its window (instant for a key or less motion). */
function showSheet(side: Side, instant: boolean): void {
  sheetOut[side] = true;
  mirrorToSheets(false);
  void api.invoke('sheet:show', { side, width: sidebarWidth(side), instant: instant || prefersReducedMotion() }).catch(() => undefined);
}
function hideSheet(side: Side, instant: boolean): void {
  sheetOut[side] = false;
  void api.invoke('sheet:hide', { side, instant: instant || prefersReducedMotion() }).catch(() => undefined);
}
/** A sidebar's own method, from a row's menu or a command: in the sheet while that side's sheet is out, else here. */
function onSide(side: Side, name: SheetCallName, args: unknown[], here: () => void): void {
  if (!sheetOut[side]) return here();
  const call: SheetCall = { side, name, args };
  void api.invoke('sheet:mirror', { json: JSON.stringify({ [SHEET_CALL_KEY]: call }), full: false }).catch(() => undefined);
}
// The pointer left a sheet (main reads it from the system's pointer): it folds.
api.on('sheet:away', ({ side }) => (side === 'left' ? unpeekSidebar() : unpeekProjects()));
/** Actions a sheet may not hand over: what it keeps itself (holding itself out, the waiting set, the count). */
const SHEET_OWN = new Set(['hold', 'release', 'waiting', 'waitingConversations', 'terminalFind']);
// An action taken in a sheet: as if this page's sidebar on that side had taken it.
api.on('sheet:act', ({ side, name, args }) => {
  const target = (side === 'left' ? sidebarActions : projectsActions) as unknown as Record<string, unknown>;
  const action = Object.prototype.hasOwnProperty.call(target, name) ? target[name] : undefined;
  if (SHEET_OWN.has(name) || typeof action !== 'function') return;
  let list: unknown;
  try {
    list = JSON.parse(args);
  } catch {
    return;
  }
  if (!Array.isArray(list)) return;
  const given: unknown[] = list;
  try {
    const out = (action as (...a: unknown[]) => unknown)(...given);
    if (out instanceof Promise) out.catch(report);
  } catch (error) {
    report(error);
  }
});
function unpeekSidebar(): void {
  if (!store.state.sidebarPeek) return;
  sideInstant = false;
  store.update({ sidebarVisible: false, sidebarPeek: false });
}

// The sidebar comes back as it was left: pinned or hidden. Main keeps this (the chrome page's own storage is cleared at
// quit) and passes it with the page's first script, so the first frame has that shape. A saved rail shape comes back
// hidden: closing the sidebar hides everything and nothing opens the rail.
let foldSaved: ShellLayout['sidebar'] = api.boot?.shell?.sidebar ?? 'full';
function rememberFold(state: UiState): void {
  // A peek, and a sidebar out only to ask or show something, are not the user's choice.
  if (state.sidebarPeek || holds.size > 0) return;
  const value = state.sidebarVisible ? 'full' : 'hidden';
  if (value === foldSaved) return;
  foldSaved = value;
  void api.invoke('shell:set', { sidebar: value }).catch(() => undefined);
}
function restoreFold(): void {
  if (foldSaved !== 'full') store.update({ sidebarVisible: false, sidebarPeek: false, sidebarFold: 'hidden' });
}

/** Forces a sidebar shape change to be instant (a key, a menu command) or animated (the pointer); null: by the last input. */
let sideInstant: boolean | null = null;
/** The shape the window shows now (the store may already hold the next). The first frame uses the saved shape. */
let shapeShown: SidebarShape = foldSaved === 'full' ? 'pinned' : 'hidden';
/**
 * Before a glide starts, the pages on the stage become screenshots (`Stage.picture`, a few frames). Meanwhile shape
 * changes wait; when the screenshots are in, both sidebars take the shape the store holds then, with the motion each
 * asked for. If neither glides after all, the pages return at once.
 */
let picturing = false;
/**
 * Screenshots were just taken for this glide, so it starts with what came back. A page main leaves live (one playing a
 * video) never becomes a screenshot, and asking again would loop for ever with the sidebar never moving.
 */
let pictured = false;
let sideMovingTimer = 0;
function glideWhenPictured(left: boolean | null, right: boolean | null): void {
  picturing = true;
  void stage.picture().finally(() => {
    picturing = false;
    sideInstant = left;
    sideInstantRight = right;
    pictured = true;
    try {
      shapeSidebar(store.state);
      shapeProjects(store.state);
    } finally {
      pictured = false;
    }
    stage.settleIfStill();
  });
}
/**
 * Puts the window into the sidebar's shape, animated when asked: the sidebar slides at the left edge; a peek slides out
 * over the stage as a sheet with the pages under it as screenshots (nothing is resized); pinning and hiding glide the
 * stage from its old box to the new one while its panes resize.
 */
function shapeSidebar(state: UiState): void {
  if (picturing) return;
  const to = sidebarShape(state.sidebarVisible, state.sidebarPeek);
  const instant = sideInstant ?? keyboardDriven();
  sideInstant = null;
  if (to === shapeShown) return;
  // A peek is laid out as hidden: the sheet slides over the stage, which keeps its box. Laid out as pinned, the stage
  // would shrink and relayout every page at each peek; sliding the content aside would push it under a pinned right
  // sidebar.
  const laid = (shape: SidebarShape): SidebarShape => (shape === 'peeking' ? 'hidden' : shape);
  // A peek is its sheet's window: the chrome page stays laid out as hidden, and the window buttons stay away (the sheet
  // lies over them).
  if (to === 'peeking' || (shapeShown === 'peeking' && to === 'hidden')) {
    shapeShown = to;
    if (to === 'peeking') {
      showSheet('left', instant);
    } else hideSheet('left', instant);
    return;
  }
  // Pinned from a peek: the sidebar comes in under the sheet as from hidden, and the sheet goes when it is in place.
  const fromPeek = shapeShown === 'peeking';
  const motion = sidebarMotion(fromPeek ? 'hidden' : shapeShown, to, { instant, reduced: prefersReducedMotion() });
  if (motion.glide && !pictured && stage.wantsPictures()) {
    glideWhenPictured(instant, sideInstantRight);
    return;
  }
  shapeShown = to;
  if (fromPeek) {
    sheetOut.left = false;
    window.setTimeout(() => {
      if (!sheetOut.left) hideSheet('left', true);
    }, motion.ms);
  }
  // The stage's drawn position, before the layout changes under it.
  const before = motion.glide ? stage.el.getBoundingClientRect() : null;
  appEl.dataset['side'] = motion.side;
  appEl.dataset['slide'] = 'none';
  appEl.style.setProperty('--side-ms', `${motion.ms}ms`);
  appEl.classList.toggle('sidebar-hidden', laid(to) !== 'pinned');
  if (to !== 'hidden') sidebar.placeMark();
  // While the stage's left edge glides, its panes extend past the content's new edge, under the sidebar sliding in on the
  // same curve. Clipped there, the gap between them would show the window's background.
  window.clearTimeout(sideMovingTimer);
  appEl.classList.toggle('side-moving', motion.glide);
  if (motion.glide) sideMovingTimer = window.setTimeout(() => appEl.classList.remove('side-moving'), motion.ms + 40);
  if (before) stage.glideFrom(before, { duration: motion.ms, easing: SIDEBAR_EASE });
  else if (motion.slide !== 'none') stage.follow(motion.ms);
  windowButtons(to !== 'hidden', motion.ms);
}

/**
 * macOS: the traffic lights sit over the sidebar's top row. They hide as soon as it leaves and return once it is a third
 * of the way in (before that they would sit over the page's bar).
 */
let buttonsTimer = 0;
function windowButtons(visible: boolean, ms: number): void {
  if (!IS_MAC) return;
  window.clearTimeout(buttonsTimer);
  const send = (): void => void api.invoke('window:buttons', { visible }).catch(() => undefined);
  if (visible && ms > 0) buttonsTimer = window.setTimeout(send, Math.round(ms / 3));
  else send();
}

/**
 * Reasons a folded sidebar is out for now (a page's question, a space's colour palette). It stays whatever the pointer
 * does, and folds again when the last reason ends. A sidebar the user unfolded is not held.
 */
const holds = new Set<string>();
function holdSidebar(reason: string): void {
  const { sidebarVisible, sidebarPeek } = store.state;
  if (sidebarVisible && !sidebarPeek && holds.size === 0) return;
  holds.add(reason);
  if (!sidebarVisible || sidebarPeek) store.update({ sidebarVisible: true, sidebarPeek: false });
}
function releaseSidebar(reason: string): void {
  if (!holds.delete(reason) || holds.size > 0) return;
  store.update({ sidebarVisible: false, sidebarPeek: false });
}
restoreFold();

// ----- the right sidebar: the projects --------------------------------
// The projects, the same in every space. It opens and closes like the left one: its button, the View menu and the
// palette (no key); the right edge peeks it while the pointer is on it. Main keeps its shape and width across a quit.

/** The right sidebar's button, the View menu, the palette: toggles pinned and hidden; a peeked one stays. */
function toggleProjects(instant = keyboardDriven()): void {
  holdsRight.clear();
  sideInstantRight = instant;
  store.update((s) => (s.projectsPeek ? { projectsVisible: true, projectsPeek: false } : s.projectsVisible ? { projectsVisible: false, projectsPeek: false } : { projectsVisible: true, projectsPeek: false }));
}
/** The pointer touched the right edge, or something is dragged there: the projects slide out until the pointer leaves. */
function peekProjects(): void {
  if (store.state.projectsVisible) return;
  sideInstantRight = false;
  store.update({ projectsVisible: true, projectsPeek: true });
}
function unpeekProjects(): void {
  if (!store.state.projectsPeek) return;
  sideInstantRight = false;
  store.update({ projectsVisible: false, projectsPeek: false });
}
let projectsSaved: ShellLayout['projects'] = api.boot?.shell?.projects ?? 'full';
function rememberProjectsFold(state: UiState): void {
  if (state.projectsPeek || holdsRight.size > 0) return;
  const value = state.projectsVisible ? 'full' : 'hidden';
  if (value === projectsSaved) return;
  projectsSaved = value;
  void api.invoke('shell:set', { projects: value }).catch(() => undefined);
}
let sideInstantRight: boolean | null = null;
let shapeShownRight: SidebarShape = projectsSaved === 'full' ? 'pinned' : 'hidden';
let projectsMovingTimer = 0;
/**
 * The right sidebar's shape, mirroring the left: pinning and hiding glide the stage's right edge; a peek slides out over
 * the stage as a sheet, which keeps its box. Sliding the content left would push the page under a pinned left sidebar;
 * laying a peek out as pinned would shrink the stage at every peek.
 */
function shapeProjects(state: UiState): void {
  if (picturing) return;
  const to = sidebarShape(state.projectsVisible, state.projectsPeek);
  const instant = sideInstantRight ?? keyboardDriven();
  sideInstantRight = null;
  if (to === shapeShownRight) return;
  // A peek is laid out as hidden, as on the left.
  const laid = (shape: SidebarShape): SidebarShape => (shape === 'peeking' ? 'hidden' : shape);
  // A peek is its sheet's window, as on the left.
  if (to === 'peeking' || (shapeShownRight === 'peeking' && to === 'hidden')) {
    shapeShownRight = to;
    if (to === 'peeking') {
      showSheet('right', instant);
    } else hideSheet('right', instant);
    return;
  }
  const fromPeek = shapeShownRight === 'peeking';
  const motion = sidebarMotion(fromPeek ? 'hidden' : shapeShownRight, to, { instant, reduced: prefersReducedMotion() });
  if (motion.glide && !pictured && stage.wantsPictures()) {
    glideWhenPictured(sideInstant, instant);
    return;
  }
  shapeShownRight = to;
  if (fromPeek) {
    sheetOut.right = false;
    window.setTimeout(() => {
      if (!sheetOut.right) hideSheet('right', true);
    }, motion.ms);
  }
  const before = motion.glide ? stage.el.getBoundingClientRect() : null;
  appEl.dataset['sideR'] = motion.side;
  appEl.dataset['slideR'] = 'none';
  appEl.style.setProperty('--side-r-ms', `${motion.ms}ms`);
  appEl.classList.toggle('projects-hidden', laid(to) !== 'pinned');
  if (to !== 'hidden') projects.placeMark();
  // While the stage's right edge glides, its panes extend past the content's new edge, under the right sidebar sliding on
  // the same curve. Clipped at once to the new column, the gap would show the window's background for a few frames.
  window.clearTimeout(projectsMovingTimer);
  appEl.classList.toggle('projects-moving', motion.glide);
  if (motion.glide) projectsMovingTimer = window.setTimeout(() => appEl.classList.remove('projects-moving'), motion.ms + 40);
  if (before) stage.glideFrom(before, { duration: motion.ms, easing: SIDEBAR_EASE });
  else if (motion.slide !== 'none') stage.follow(motion.ms);
}
/** Reasons a folded right sidebar is out for now (a project's icons from its folder's menu); it folds when the last ends. */
const holdsRight = new Set<string>();
function holdProjects(reason: string): void {
  const { projectsVisible, projectsPeek } = store.state;
  if (projectsVisible && !projectsPeek && holdsRight.size === 0) return;
  holdsRight.add(reason);
  if (!projectsVisible || projectsPeek) store.update({ projectsVisible: true, projectsPeek: false });
}
function releaseProjects(reason: string): void {
  if (!holdsRight.delete(reason) || holdsRight.size > 0) return;
  store.update({ projectsVisible: false, projectsPeek: false });
}
if (projectsSaved !== 'full') store.update({ projectsVisible: false, projectsPeek: false });

const settingsPanel = new SettingsPanel(settingsEl, {
  onError: toast,
  openSpace: () => {
    const snapshot = store.state.snapshot;
    const space = snapshot?.spaces.find((candidate) => candidate.id === snapshot.activeSpaceId);
    return space ? { id: space.id, name: space.name, colour: space.colour, accent: space.accent } : null;
  },
  // Settings › About: the first-run sheet again, over the window.
  openSetup: () => {
    setPanel(null);
    setup.show();
  },
  // A page requested from Settings (the Chrome Web Store): Settings closes and the page comes to the front.
  openUrl: (url) => {
    showStage();
    run(api.invoke('item:open-url', { input: url, background: false }));
  },
});

// ----- reply strip: replying under the page to an AI that has answered ---------------------

let notificationSettings: NotificationSettings = { ...DEFAULT_NOTIFICATIONS };
/** Agent preset names by id, for the strip that rises when a conversation answers. */
const presetNames = new Map<string, string>(AGENT_PRESETS.map((preset) => [preset.id, preset.name]));
/** Timer after which terminals follow their panes again, once a strip under the stage has closed. */
let releaseTerminals: number | null = null;

/** Returns focus to what the user was looking at. */
function focusContent(): void {
  const active = store.activeItem();
  if (!active || covers(store.state.panel)) return;
  if (active.kind === 'terminal') terminals.focusActive();
  else run(api.invoke('item:activate', { itemId: active.id }));
}

// A pressed pointer may be starting a drag: the layout must not move under it.
let pointerDown = false;
window.addEventListener('pointerdown', () => (pointerDown = true), true);
for (const type of ['pointerup', 'pointercancel', 'dragend', 'drop', 'blur']) window.addEventListener(type, () => (pointerDown = false), true);

/** A strip under the stage takes `height` px or gives it back; `animate` lets the panes glide (with the strip's own `timing`, if given). */
function stripRoom(open: boolean, animate: boolean, height: number, timing?: { duration: number; easing: string }): void {
  if (releaseTerminals !== null) window.clearTimeout(releaseTerminals);
  releaseTerminals = null;
  // Terminals keep their size while the strip is up: no shell is resized for a short visitor.
  if (open) terminals.hold();
  if (animate) stage.glide(timing);
  // One row, or the card it expands into: the stage shrinks by as much, and its panes start in the same frame as the strip.
  content.style.setProperty('--reply-h', `${height}px`);
  content.classList.toggle('replying', open);
  stage.layoutNow();
  // Terminals follow their panes again once those are back at full height (the glide takes 240 ms).
  if (!open) {
    releaseTerminals = window.setTimeout(() => {
      releaseTerminals = null;
      terminals.release();
    }, animate ? 320 : 60);
  }
}

const replyBar = new ReplyBar(store, {
  settings: () => notificationSettings,
  write: (sessionId, data) => run(api.invoke('term:write', { sessionId, data })),
  // Main types the text and then Enter as a separate key, and refuses when no AI holds that terminal any more.
  reply: (sessionId, text) => run(api.invoke('term:reply', { sessionId, text, ai: true })),
  // Includes the scrollback: a long answer's marker has scrolled away by the time it ends.
  screen: (sessionId) => paneHistory.transcript(sessionId, 240),
  turn: (sessionId) => paneHistory.transcript(sessionId, 600),
  open: (sessionId) => run(api.invoke('item:create', { kind: 'terminal', sessionId })),
  mark: (sessionId) => {
    if (!store.state.attention.includes(sessionId)) store.update((s) => ({ attention: [...s.attention, sessionId] }));
  },
  handled: (sessionId) => store.update((s) => ({ attention: s.attention.filter((id) => id !== sessionId) })),
  inView: (sessionId) => visibleSessionIds().has(sessionId),
  room: stripRoom,
  space: () => content.clientHeight,
  focusContent,
  busy: () => pointerDown || dragWatch !== null || stage.el.classList.contains('dragging') || document.querySelector('.panes.resizing, .sidebar-resizer.active, .gp-grip.active') !== null,
});
content.appendChild(replyBar.el);
// The same for conversations (components/threadstrip.ts): one strip at a time, terminal sessions first.
const threadStrip = new ThreadStrip({
  settings: () => notificationSettings,
  // On the stage, whether or not this window is in use: its question shows above its own field there.
  inView: (threadId) => visibleThreadIds().has(threadId),
  listed: (threadId) => projects.listed === null || projects.listed.has(threadId),
  open: (threadId) => {
    const item = store.allItems().find((candidate) => candidate.kind === 'agent' && candidate.threadId === threadId);
    // A page's own conversation: its page in front with the panel beside it.
    const page = item ? undefined : store.allItems().find((candidate): candidate is WebItem => candidate.kind === 'web' && candidate.pageChat?.threadId === threadId);
    if (!item && !page) return;
    showStage();
    if (item) run(api.invoke('item:activate', { itemId: item.id }));
    else if (page) run(api.invoke('item:activate', { itemId: page.id }).then(() => api.invoke('pagechat:open', { itemId: page.id })));
  },
  room: stripRoom,
  agentName: (presetId) => presetNames.get(presetId) ?? '',
  taken: () => replyBar.el.classList.contains('open'),
  busy: () => pointerDown || dragWatch !== null || stage.el.classList.contains('dragging') || document.querySelector('.panes.resizing, .sidebar-resizer.active, .gp-grip.active') !== null,
  report,
});
content.appendChild(threadStrip.el);
// The score of the project in front (components/score.ts): its conversations as lines through time, in a band above the stage.
const score = new Score({
  // A commit chosen on the score opens the Git panel of the conversation in front at History, with that commit.
  pickCommit: (sha) => {
    const task = taskOfItem(store.state.tasks, store.activeItem());
    if (!task?.threadId) return;
    if (store.state.panel !== 'review') setPanel('review');
    taskReview.pickCommit(task.id, sha);
  },
  // Tell the stage at once so its panes start in the same frame as the band (a key never glides).
  room: (animate) => {
    if (animate) stage.glide();
    stage.layoutNow();
  },
  open: (threadId, turnId) => {
    const item = store.allItems().find((candidate) => candidate.kind === 'agent' && candidate.threadId === threadId);
    if (!item) return;
    showStage();
    run(api.invoke('item:activate', { itemId: item.id }));
    if (turnId === null) return;
    // Once that tab is in front, scroll the turn to the top of its view.
    const show = (tries: number): void => {
      if (store.activeItem()?.id === item.id && conversations.showTurn(item.id, turnId)) return;
      if (tries > 0) window.setTimeout(() => show(tries - 1), 50);
    };
    show(20);
  },
  bead: (item) => {
    const task = taskOfItem(store.state.tasks, item);
    return task ? store.taskState(task).bead : 'quiet';
  },
  busy: () => dragWatch !== null || stage.el.classList.contains('dragging') || document.querySelector('.panes.resizing, .sidebar-resizer.active, .gp-grip.active') !== null,
  report,
});
content.insertBefore(score.el, stageRow);
scoreLink = score;

// Nothing opens the rail of icons: folding hides the whole sidebar and the left edge peeks it. The code stays for the
// rail shape Settings can hold.
const rail = new Rail(store, {
  activateItem: (itemId) => {
    showStage(); // also when it is already the active item: the row was clicked to see it
    run(api.invoke('item:activate', { itemId }));
  },
  openFavorite: (id, background) => run(api.invoke('favorite:open', { id, background })),
  newTab: () => run(api.invoke('palette:show', { mode: 'new' })),
  newTerminal: () => run(api.invoke('item:create', { kind: 'terminal' })),
  newBoard: () => run(api.invoke('board:new')),
  togglePanel,
  showDownloads: () => store.update({ sidebarVisible: true, sidebarPeek: false, downloadsOpen: true, downloadsAuto: false }),
  unfold: () => store.update({ sidebarVisible: true, sidebarPeek: false }),
  peek: peekSidebar,
  report,
});
// Toasts are announced here while the sidebar is away (the sidebar has its own status while it is out). The pane bar
// shows them, and a live region inside it is not reliably announced.
const announcer = h('span', { class: 'sr-only', attrs: { role: 'status', 'aria-live': 'polite' } });
let announced: string | null = null;
// A press on a sidebar's fold button starts the glide on click. The screenshots the glide needs (captured, sent,
// decoded, drawn under the pages, two frames) start on pointer down, so the motion starts with the click instead of
// 60 to 120 ms after it. If no click follows, they are dropped.
let pressPictures = 0;
document.addEventListener(
  'pointerdown',
  (event) => {
    if (event.button !== 0 || !(event.target instanceof Element) || !event.target.closest('.sidebar .titlebar > .iconbtn:first-child')) return;
    if (prefersReducedMotion() || !stage.wantsPictures()) return;
    void stage.picture();
    window.clearTimeout(pressPictures);
    pressPictures = window.setTimeout(() => stage.settleIfStill(), 1500);
  },
  true,
);
const edgeZone = h('div', { class: 'edge-zone', hidden: true, attrs: { 'aria-hidden': 'true' } });
// Not with a button held: a selection dragged to the edge is not a request for the sidebar. A drag is (`dragenter`).
edgeZone.addEventListener('mouseenter', (event) => event.buttons === 0 && peekSidebar());
// Something dragged to the left edge is looking for the sidebar's targets (Favorites, Bookmarks, a space): it peeks out
// for the drop and goes after it.
edgeZone.addEventListener('dragenter', peekSidebar);
// The right edge peeks the projects the same way.
const edgeZoneRight = h('div', { class: 'edge-zone right', hidden: true, attrs: { 'aria-hidden': 'true' } });
edgeZoneRight.addEventListener('mouseenter', (event) => event.buttons === 0 && peekProjects());
edgeZoneRight.addEventListener('dragenter', peekProjects);
// Drawn in its saved shape from the first frame: no motion at start.
const appEl = h(
  'div',
  { class: `${shapeShown === 'pinned' ? 'app' : 'app sidebar-hidden'}${shapeShownRight === 'pinned' ? '' : ' projects-hidden'}`, dataset: { side: 'none', slide: 'none', sideR: 'none', slideR: 'none' } },
  sidebar.el,
  rail.el,
  content,
  projects.el,
  edgeZone,
  edgeZoneRight,
  announcer,
);
// The chrome's material (Settings › Appearance › Window): its layers lie under both sidebars.
const material = new MaterialSurface();
material.mount(sidebar.el);
material.mount(projects.el);
const bookmarks = new BookmarksPanel(bookmarksEl, store, { onError: toast, dragging: () => sidebar.dragState(), endDrag: () => endDrag() });
document.getElementById('app')!.appendChild(appEl);
applyFocusMode();
// In focus mode the find bar stands in the top row: the row comes and stays while it is open.
sidebar.watchFind((shown) => holdTop('find', focusMode && shown));

/**
 * Leaves drag mode (web views come back). Called from every way a drag can end, including when the dragged row was
 * redrawn and its own dragend never fires.
 */
function endDrag(): void {
  stage.endDrag();
  sidebar.cancelDrag();
  projects.cancelDrag();
  // A sheet that came out for the drag folds when main sees the pointer leave it (main/sheet-window.ts). Folded here, on
  // this window's blur, it went as soon as a press on the sheet gave the sheet's window the keyboard: this page's own
  // sidebar is never under the pointer while a sheet is out, and the press never reached its row.
  if (dragWatch !== null) {
    window.clearInterval(dragWatch);
    dragWatch = null;
  }
}
// Capture phase: a drop handler that stops propagation (group headers, tabs) must still end drag mode.
document.addEventListener('dragend', endDrag, true);
document.addEventListener('drop', () => setTimeout(endDrag, 0), true);
window.addEventListener('blur', endDrag);
// Watchdog: a row redrawn mid-drag (titles arrive while pages load) never fires its own dragend when the drag is
// cancelled, which left web views hidden and the sidebar in drag mode. `dragover` fires continuously during a real
// drag, even when it pauses; when it stops for a while, the drag is over. Synthetic drags fire it only on movement,
// hence the long silence.
let dragWatch: number | null = null;
let lastDragOver = 0;
document.addEventListener('dragover', () => (lastDragOver = Date.now()), true);
document.addEventListener(
  'dragstart',
  () => {
    lastDragOver = Date.now();
    if (dragWatch !== null) return;
    dragWatch = window.setInterval(() => {
      if (Date.now() - lastDragOver > 2500) endDrag();
    }, 250);
  },
  true,
);
document.addEventListener('mouseup', () => {
  if (stage.el.classList.contains('dragging')) endDrag();
});

function closeItem(itemId: string): void {
  // Write a board that changed a moment ago now, before its delayed save.
  void boards
    .keep(itemId)
    .catch(() => 1)
    .then(() => run(api.invoke('item:close', { itemId })));
}
// The window is about to close (main asks before it quits): write every board.
api.on('boards:keep', () => {
  void boards
    .keep()
    .catch(() => 0)
    .then((left) => api.invoke('boards:kept', { left }))
    .catch(() => undefined);
});

// Where the things a question can be about are on screen (lib/ask.ts). Only visible elements count: a hidden sidebar
// has no row. A page's address is its pane's bar.
const onScreen = (el: HTMLElement | null | undefined): HTMLElement | null => (el && el.getClientRects().length > 0 ? el : null);
const rowOf = (itemId: string): HTMLElement | null =>
  onScreen(sidebar.el.querySelector<HTMLElement>(`.item[data-id="${CSS.escape(itemId)}"]`)) ?? onScreen(projects.el.querySelector<HTMLElement>(`.item[data-id="${CSS.escape(itemId)}"]`)) ?? onScreen(rail.el.querySelector<HTMLElement>(`.rail-item[data-id="${CSS.escape(itemId)}"]`));
initAsk({
  address: (itemId) => {
    // A shown page's address is in its pane's bar; a page behind (a tab closed from its row) uses its row, so a question
    // never stands beside another page's address.
    const own = itemId && itemId !== store.activeItem()?.id ? (onScreen(stage.paneOf(itemId)?.address) ?? rowOf(itemId)) : null;
    return own ?? onScreen(stage.barAddress(store.activeItem()?.id ?? null));
  },
  item: (itemId) => rowOf(itemId) ?? onScreen(stage.paneOf(itemId)?.address),
  pane: (itemId) => onScreen(stage.paneOf(itemId)?.el),
  space: (spaceId) => onScreen(sidebar.el.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(spaceId)}"]`)) ?? onScreen(rail.el.querySelector<HTMLElement>(`.rail-space[data-id="${CSS.escape(spaceId)}"]`)),
  // Beside something in a sidebar that is only out for now (peeked from the rail): it stays out until the answer.
  hold: (on) => (on ? holdSidebar('ask') : releaseSidebar('ask')),
});

// ----- render -------------------------------------------------------------------------

// The marks this window's agents wear (lib/team-hue.ts), sent to main when they change: the send picker, a separate
// page, draws each conversation's ball in its lead's mark.
let tonesSaid = '';
store.subscribe((state) => {
  const tones = tonesByThread(state);
  const said = JSON.stringify(tones);
  if (said !== tonesSaid) {
    tonesSaid = said;
    void api.invoke('agent:tones', { tones: tones.slice(0, 512) }).catch(() => undefined);
  }
});
store.subscribe((state) => {
  // Nothing opens the rail (closing hides everything); its code stays for the rail shape kept in Settings.
  const railOn = !state.sidebarVisible && state.sidebarFold === 'rail';
  appEl.classList.toggle('rail-on', railOn);
  shapeSidebar(state);
  shapeProjects(state);
  edgeZone.hidden = state.sidebarVisible || railOn;
  edgeZoneRight.hidden = state.projectsVisible;
  sidebar.render(state);
  projects.render(state);
  rememberProjectsFold(state);
  if (railOn) rail.render(state);
  // A space's palette lives in the sidebar: it closes when the sidebar folds.
  if (!state.sidebarVisible) sidebar.hideSpaceColour();
  rememberFold(state);

  const active = store.activeItem();
  const all = store.allItems();
  // Settings and the Wall cover the stage; beside a drawer the items stay on screen.
  const covered = covers(state.panel);
  const drawer = isDrawer(state.panel);
  const placements = stage.render(state);
  // While the sidebar is hidden or peeking, the bar of the pane in front shows its toast and the link under the pointer.
  // A peek slides the bar aside with the content and keeps them. The find bar sits at the end of that bar in every
  // sidebar shape.
  const aside = shapeShown !== 'pinned';
  stage.speak(active?.id ?? null, aside ? { toast: state.toast, hoverUrl: state.hoverUrl } : null);
  sidebar.placeFind(stage.findSlot(active?.id ?? null));
  // In focus mode the find bar stands in the top row: the row stays out while it is open.
  holdTop('find', focusMode && sidebar.findShown());
  const said = aside ? state.toast : null;
  if (said !== announced) {
    announced = said;
    announcer.textContent = said ?? '';
  }
  // On the Wall the terminals are screenshots in its tiles: shown small, not fitted, no program resized.
  const tiles = state.panel === 'wall' ? wall.render(state) : null;
  // A terminal moved to its own window is not drawn here (its program has one size): its copy waits parked and its pane
  // says where it went. On the Wall it is a screenshot like the others.
  const away = new Set(state.terminalsOut);
  // Every shown terminal: a tab's own, and each pane of a split tab in its cell. On the Wall a tab shows its own terminal
  // as a screenshot; its other panes wait parked.
  const terminalItems = all.filter((i): i is TerminalItem => i.kind === 'terminal').map((item) => termPanes.asShown(item));
  const slots: TermSlot[] = terminalItems.flatMap((item) => slotsOf(item));
  const ownSlot = (itemId: string): TermSlot | undefined => slots.find((slot) => slot.itemId === itemId && slot.paneId === itemId);
  const places = tiles
    ? new Map([...tiles].flatMap(([itemId, tile]) => ((slot) => (slot ? [[slot.key, tile] as const] : []))(ownSlot(itemId))))
    : termPanes.place(terminalItems.filter((item) => !away.has(item.id)), placements, !covered && active?.kind === 'terminal' ? active.id : null, (sessionId) => state.sessions.find((one) => one.id === sessionId)?.title ?? '');
  const frontSlot = !covered && active?.kind === 'terminal' && !away.has(active.id) ? slots.find((slot) => slot.itemId === active.id && slot.focused) : undefined;
  terminals.sync(slots, places, frontSlot?.key ?? null, tiles !== null);
  tellInView();
  terminalAway.sync(new Map(tiles ? [] : [...placements].filter(([itemId]) => away.has(itemId))));
  boards.sync(
    all.filter((i): i is BoardItem => i.kind === 'board'),
    placements,
    !covered && active?.kind === 'board' ? active.id : null,
  );
  // Pages' own conversations, drawn in their pages' panels for the tabs of the space in front. None is listed among the
  // tabs.
  const chats = pageChatItems();
  conversations.setPages(new Map(chats.map(({ item, title, board }) => [item.id, { title, board }])));
  conversations.sync(
    [...all.filter((i): i is AgentItem => i.kind === 'agent'), ...chats.map(({ item }) => item)],
    placements,
    !covered && active?.kind === 'agent' ? active.id : null,
  );
  if (chatFocus !== null) focusChatSoon();
  projectPages.sync(
    all.filter((i): i is ProjectItem => i.kind === 'project'),
    placements,
    !covered && active?.kind === 'project' ? active.id : null,
  );
  panelLayer.hidden = !covered;
  drawerEl.hidden = !drawer;
  content.classList.toggle('drawer-open', drawer);
  // A review reads diffs: its drawer is wider than a list's, or as wide as its grip was dragged.
  content.classList.toggle('drawer-wide', state.panel === 'review');
  reviewGrip.el.hidden = state.panel !== 'review';
  placeReviewWidth();
  // Two-column diffs widen it further where the window has room (app.css).
  content.classList.toggle('drawer-split', state.panel === 'review' && reviewSplit);
  agentsEl.hidden = state.panel !== 'agents';
  if (state.panel === 'agents') agents.render();
  historyEl.hidden = state.panel !== 'history';
  bookmarksEl.hidden = state.panel !== 'bookmarks';
  settingsEl.hidden = state.panel !== 'settings';
  wallEl.hidden = state.panel !== 'wall';
  tasksEl.hidden = state.panel !== 'tasks';
  botsEl.hidden = state.panel !== 'bot';
  // Also while closed: the task it requested is created after its tab came to the front and closed the card.
  taskComposer.render(state);
  reviewEl.hidden = state.panel !== 'review';
  if (state.panel === 'review') taskReview.render(state);
  harnessEl.hidden = state.panel !== 'harness';
  simulatorEl.hidden = state.panel !== 'simulator';
  if (state.panel === 'harness') harnessPanel.render(state);
  replyBar.render(state);
  threadStrip.render(state);
  score.render(state);

  document.title = titleFor(active);
});

function titleFor(item: Item | null): string {
  if (!item) return 'Mozel';
  if (item.kind === 'web') return item.title || item.url || 'New Tab';
  return item.title;
}

// ----- attention: agents that went idle while out of view -------------------------------

function visibleSessionIds(): Set<string> {
  const space = store.activeSpace();
  // Under Settings or the Wall nothing is on stage; beside a drawer the items are. A terminal in its own window is seen
  // there, not here. A split terminal tab shows every pane's session; one showing its shells one at a time, the shown one.
  const shown = covers(store.state.panel) ? [] : (space?.layout?.itemIds ?? (space?.activeItemId ? [space.activeItemId] : []));
  const away = new Set(store.state.terminalsOut);
  const ids = new Set<string>();
  for (const itemId of shown) {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind === 'terminal' && !away.has(item.id)) for (const sessionId of shownSessionsOf(termPanes.asShown(item))) ids.add(sessionId);
  }
  return ids;
}
/** What main was last told this window shows (`term:in-view`): a command ending there is not notified. */
let toldInView = '';
function tellInView(): void {
  const ids = [...visibleSessionIds()].sort();
  const key = ids.join(' ');
  if (key === toldInView) return;
  toldInView = key;
  run(api.invoke('term:in-view', { sessionIds: ids.slice(0, 256) }));
}

function visibleThreadIds(): Set<string> {
  const space = store.activeSpace();
  const shown = covers(store.state.panel) ? [] : (space?.layout?.itemIds ?? (space?.activeItemId ? [space.activeItemId] : []));
  const ids = new Set<string>();
  for (const itemId of shown) {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind === 'agent') ids.add(item.threadId);
    // A page's own conversation is in view while its panel is open beside the page.
    if (item?.kind === 'web' && item.pageChat?.open && canChatAbout(item.url) && !item.poppedOut) ids.add(item.pageChat.threadId);
  }
  return ids;
}

/**
 * The conversations of the pages of the space in front, as items local to the chrome page (they are in no list), each
 * with its page's title for its empty state.
 */
function pageChatItems(): Array<{ item: AgentItem; title: string; board: boolean }> {
  const snap = store.state.snapshot;
  const space = store.activeSpace();
  if (!snap || !space) return [];
  const out: Array<{ item: AgentItem; title: string; board: boolean }> = [];
  for (const itemId of space.itemIds) {
    const owner = snap.items[itemId];
    // A board's own conversation is drawn the same way, beside the board, named after it.
    const chat = owner?.kind === 'web' ? owner.pageChat : owner?.kind === 'board' ? owner.boardChat : null;
    if (!owner || !chat) continue;
    const thread = store.state.threads.find((one) => one.id === chat.threadId);
    if (!thread) continue;
    const title = owner.kind === 'web' ? owner.title || owner.url : owner.title;
    out.push({ item: { kind: 'agent', id: chatItemId(owner.id), threadId: thread.id, title: thread.title, pinned: false, presetId: thread.presetId, cwd: thread.cwd }, title, board: owner.kind === 'board' });
  }
  return out;
}

/** Marked unread while in view: stays unread until it has been out of view and is opened again. */
const keptUnread = new Set<string>();
/** A conversation on the stage of the focused window counts as seen. */
let windowFocused = document.hasFocus();
function seeThreads(): void {
  if (!windowFocused) return;
  const visible = visibleThreadIds();
  for (const id of keptUnread) if (!visible.has(id)) keptUnread.delete(id);
  for (const thread of store.state.threads) if (thread.unseen && visible.has(thread.id) && !keptUnread.has(thread.id)) api.invoke('agent:seen', { threadId: thread.id }).catch(() => undefined);
}

// What each task changed, for the mark on its row and for its pane. Read when the list changes, when an agent stops
// working, and periodically while the window is in use.
let changesTimer = 0;
function readChangesSoon(delay = 400): void {
  window.clearTimeout(changesTimer);
  changesTimer = window.setTimeout(() => {
    // A settled conversation's task is at rest: nothing changes there and nothing shows its changes.
    const settled = new Set(store.state.threads.filter((thread) => thread.settled !== null).map((thread) => thread.id));
    for (const task of store.state.tasks) {
      if (task.phase !== 'ready' || !task.repository || (task.threadId !== null && settled.has(task.threadId))) continue;
      api
        .invoke('task:changes', { taskId: task.id })
        .then((changes) => {
          if (JSON.stringify(store.state.taskChanges[task.id] ?? null) !== JSON.stringify(changes)) store.update((s) => ({ taskChanges: { ...s.taskChanges, [task.id]: changes } }));
        })
        .catch(() => undefined);
    }
  }, delay);
}
window.setInterval(() => {
  if (windowFocused && store.state.tasks.length > 0) readChangesSoon(0);
}, 20_000);

function updateAttention(sessions: PtySessionInfo[]): void {
  const visible = visibleSessionIds();
  const attention = new Set(store.state.attention.filter((id) => sessions.some((s) => s.id === id && s.status !== 'exited') && !visible.has(id)));
  // An AI that has answered or asks is offered under the page, even when it already has a mark. A shell back at its
  // prompt only gets the mark: that is not an answer. An AI whose terminal merely went quiet is passed on too: the strip
  // checks whether it shows a menu.
  const news: Array<{ id: string; kind: NoticeKind }> = [];
  for (const session of sessions) {
    if (visible.has(session.id)) continue;
    const before = lastSessions.find((s) => s.id === session.id);
    if (session.agent) {
      // Hook-based state: attention exactly when the agent starts waiting for the user.
      if (session.agent.phase === 'waiting' && before?.agent?.phase !== 'waiting') attention.add(session.id);
      // While it works the mark clears, unless the strip itself found it waiting on a menu (the hook arrives seconds later).
      if (session.agent.phase !== 'waiting' && before?.agent?.phase === 'waiting') attention.delete(session.id);
    } else if (finishedWork(before, session)) attention.add(session.id);
    if (attention.has(session.id) && answered(before, session)) news.push({ id: session.id, kind: 'answer' });
    else if (wentQuiet(before, session)) news.push({ id: session.id, kind: 'quiet' });
  }
  // An agent in a terminal that has just stopped working may have changed files.
  if (sessions.some((session) => finishedWork(lastSessions.find((s) => s.id === session.id), session))) readChangesSoon();
  lastSessions = sessions;
  store.update({ sessions, attention: [...attention] });
  // Inside tmux the strip reads the scrollback from tmux, so a notice waits for it (the strip reads the session as it is then).
  for (const { id, kind } of news) {
    const ready = paneHistory.ready(id);
    if (ready) void ready.then(() => replyBar.notify(id, kind));
    else replyBar.notify(id, kind);
  }
}

// ----- events from main ---------------------------------------------------------------

const shownItems = (): readonly string[] => {
  const panes = store.activeSpace()?.layout?.itemIds ?? [];
  const front = store.activeItem()?.id;
  return panes.length > 0 ? panes : front !== undefined ? [front] : [];
};
/** The page that reported the link shown at the foot of the sidebar. */
let hoverFrom: string | null = null;

api.on('state:update', (snapshot) => {
  const layout = snapshot.spaces.find((s) => s.id === snapshot.activeSpaceId)?.layout;
  const shown = store.activeItem()?.id;
  const space = store.state.snapshot?.activeSpaceId;
  store.update((s) => ({ snapshot, focus: s.focus && !!layout && layout.itemIds.length > 1 }));
  // Another item or space was requested (a row, a key, a link): a page covering the stage steps aside. Not for a bot's
  // chat arriving now: it was requested before the page was opened.
  const asked = botChatAsked !== null && performance.now() < botChatAsked.until ? botChatAsked : null;
  const inFront = store.activeItem();
  const arrived = asked !== null && inFront?.kind === 'agent' && (asked.threadId === null || inFront.threadId === asked.threadId);
  const pageSince = arrived && panelsOpened > asked.opened;
  if (arrived && asked.threadId !== null) botChatAsked = null;
  if (space !== undefined && (store.activeItem()?.id !== shown || snapshot.activeSpaceId !== space) && !pageSince) showStage();
  // The hovered link belonged to a page that was shown: once that page is not, clear the line.
  if (store.state.hoverUrl && (hoverFrom === null || !shownItems().includes(hoverFrom))) {
    hoverFrom = null;
    store.update({ hoverUrl: '' });
  }
  // Reader view ends when its page navigates away or closes.
  const reader = store.state.reader;
  if (reader) {
    const item = snapshot.items[reader.itemId];
    const strip = (u: string) => u.replace(/#.*$/, '');
    const left = !item || item.kind !== 'web' || (reader.article && reader.article.url && strip(item.url) !== strip(reader.article.url));
    if (left) {
      store.update({ reader: null });
      run(api.invoke('reader:set', { itemId: reader.itemId, on: false }));
    }
  }
  // Looking at an agent clears its attention mark.
  const visible = visibleSessionIds();
  if (store.state.attention.some((id) => visible.has(id))) store.update((s) => ({ attention: s.attention.filter((id) => !visible.has(id)) }));
  seeThreads();
});
// A page, a board or a window handed a conversation something: one chip beside its field saying what and from where,
// never the raw text in the field. The conversation is not brought to the front.
api.on('agent:clip', ({ threadId, clip: handed, toast: said }) => {
  const itemId = conversations.itemOf(threadId);
  if (!itemId) return;
  conversations.clipTo(itemId, handed);
  if (said) toast(said);
  else if (!visibleThreadIds().has(threadId)) toast('Added to the conversation’s message');
});
// Text put into a conversation's field (a bot's draft). The conversation is not brought to the front.
api.on('agent:insert', ({ threadId, text, toast: said }) => {
  const itemId = conversations.itemOf(threadId);
  if (!itemId) return;
  conversations.insert(itemId, text, false);
  // The send picker gives its own toast (recipient and project), even while the conversation is in view.
  if (said) toast(said);
  else if (!visibleThreadIds().has(threadId)) toast('Added to the conversation’s message');
});
// The send picker of a page's bar (main/send-picker.ts): its button shows it open and gets focus back after it.
// A page's conversation panel opened by the user (main/page-chat.ts) slides in (or appears, from a key), and its field
// takes focus once the conversation is in it.
let chatFocus: string | null = null;
api.on('pagechat:focus', ({ itemId, keys }) => {
  stage.openingChat(itemId, keys);
  chatFocus = itemId;
  focusChatSoon();
});
function focusChatSoon(): void {
  const itemId = chatFocus;
  if (itemId === null) return;
  requestAnimationFrame(() => {
    if (chatFocus !== itemId) return;
    const web = store.state.snapshot?.items[itemId];
    const threadId = web?.kind === 'web' ? web.pageChat?.threadId : web?.kind === 'board' ? web.boardChat?.threadId : undefined;
    if (!threadId || !conversations.shown().includes(threadId)) return;
    chatFocus = null;
    conversations.focus(chatItemId(itemId));
  });
}
api.on('picker:state', ({ itemId, back }) => {
  store.update({ pickerFor: itemId });
  if (back) requestAnimationFrame(() => stage.focusAgentTool(back));
});
// The Agent menu of a page's bar when its space has no conversation: the New Task card with the page's name and
// address in its field (nothing starts until the user sends it).
api.on('page:converse', ({ text, clip: handed }) => {
  newTask();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (text !== '' || handed) taskComposer.withWords(text);
      if (handed) taskComposer.withClip(handed);
    }),
  );
});
// A terminal's menu sends its selection to a conversation, as printed.
api.on('agent:quote-from', ({ itemId, threadId, text: quoted }) => {
  const target = conversations.itemOf(threadId);
  // From a terminal in its own window the text comes with the request; otherwise this window's terminal has it.
  const text = (quoted ?? terminals.selectionOf(itemId)).replace(/\s+$/, '');
  if (!target || text === '') return;
  const from = store.state.snapshot?.items[itemId]?.title ?? 'a terminal';
  // A chip beside the field: the lines in a code fence, followed by their source.
  const lines = text.length > 20_000 ? `${text.slice(0, 20_000)}…` : text;
  const fence = '`'.repeat(Math.max(3, ...[...lines.matchAll(/`+/g)].map((run) => run[0].length + 1)));
  conversations.clipTo(target, clip('terminal', `Terminal · ${from} · ${linesWords(lines)}`, `${fence}\n${lines}\n${fence}\n\nFrom the terminal “${from}”.`));
  if (!visibleThreadIds().has(threadId)) toast('Added to the conversation’s message');
});
api.on('agent:attach', ({ threadId, mediaType, data, text, app, title }) => {
  const itemId = conversations.itemOf(threadId);
  if (!itemId) return;
  conversations.attachTo(itemId, mediaType, data);
  // A window's text (read through the accessibility API) goes into the field beside its screenshot.
  if (text) conversations.clipTo(itemId, clip('window', `Window · ${[app, title].filter(Boolean).join(' — ') || 'a window'}`, windowTextBlock(text, app ?? '', title ?? '')));
});
// Marks on a page: the pointer's sign in the bar above the page, and each mark beside its conversation's field.
api.on('marks:update', (marks) => store.update({ marks }));
void api.invoke('marks:state').then((marks) => store.update({ marks }), () => undefined);
api.on('agent:mark', ({ threadId, n, name, words }) => {
  const itemId = conversations.itemOf(threadId);
  if (itemId) conversations.mark(itemId, { n, name, words });
});
api.on('agent:unmark', ({ threadId, n }) => {
  const itemId = conversations.itemOf(threadId);
  if (itemId) conversations.unmark(itemId, n);
});
// Plan usage, as the agents' programs report it: every conversation's bar shows its program's.
api.on('agent:usage', (list) => conversations.usageIs(list));
void api.invoke('agent:usage').then((list) => conversations.usageIs(list), () => undefined);
// A secret an agent asks for: a card in its conversation.
api.on('agent:secret-asks', ({ threadId, asks }) => {
  const itemId = conversations.itemOf(threadId);
  if (itemId) conversations.secretAsksAre(itemId, asks);
});
// Processes an agent left running: a line in its conversation.
api.on('agent:behind', ({ threadId, processes }) => {
  const itemId = conversations.itemOf(threadId);
  if (itemId) conversations.behindIs(itemId, processes);
});
// The door: Settings shows whether it is open and lists its rules.
api.on('door:update', (door) => settingsPanel.setDoor(door));
void api.invoke('door:state').then((door) => settingsPanel.setDoor(door), () => undefined);
// A followed prompt link opens the New Task card with its draft, which starts nothing by itself.
api.on('task:draft', (draft) => {
  newTask(draft.folder ?? undefined);
  requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.draft(draft)));
});
// Saved drafts: rows in their projects' folders.
api.on('drafts:update', (drafts) => store.update({ drafts }));
void api.invoke('draft:list').then((drafts) => store.update({ drafts }), () => undefined);
api.on('archive:area', (archiveArea) => store.update({ archiveArea }));
void api.invoke('archive:area').then((archiveArea) => store.update({ archiveArea }), () => undefined);
// The hosts' keys (Settings › Agents, Keys for other services).
api.on('host-keys:update', (view) => settingsPanel.setHostKeys(view));
// Each conversation draws the workflows its agent requested.
api.on('agent:workflows', (list) => conversations.workflowsAre(list));
void api.invoke('workflow:list').then((list) => conversations.workflowsAre(list), () => undefined);
// Each conversation draws its heartbeats from the same list.
api.on('schedules:update', (list) => conversations.schedulesAre(list));
void api.invoke('schedule:list').then(
  (list) => conversations.schedulesAre(list),
  () => undefined,
);
// The hosts of conversations (shared/agent-hosts.ts): Settings › Agents shows one block per host with its link state;
// the sidebar has a section per enabled host, its projects under its mark.
const hostsAre = (cards: AgentHostCard[]): void => {
  settingsPanel.setHosts(cards);
  store.update({ hosts: cards });
};
api.on('hosts:update', hostsAre);
void api
  .invoke('hosts:state')
  .then(hostsAre)
  .catch(() => undefined);
api.on('agents:update', (list) => {
  // A conversation that has just stopped working may have changed files.
  const before = store.state.threads;
  const rested = list.some((thread) => (thread.status === 'idle' || thread.status === 'failed') && before.find((b) => b.id === thread.id)?.status === 'working');
  store.update({ threads: list });
  if (rested) readChangesSoon();
  seeThreads();
});
// A turn summary was written, or a conversation was rewound or restored: the score and its menu reread it.
api.on('project:wiki-written', ({ folder }) => projectPages.wikiWritten(folder));
api.on('evals:update', ({ folder }) => projectPages.evalsChanged(folder));
api.on('recording:update', ({ threadId, turnId, steps }) => conversations.filmsAre(threadId, turnId, steps));
api.on('team:update', ({ lead }) => {
  projectPages.teamChanged(lead);
  score.teamChanged(lead);
});
api.on('score:update', ({ threadId }) => {
  score.refresh(threadId);
  conversations.asidesChanged(threadId);
});
// Notifications from while the user looked elsewhere (the inbox at the foot of the sidebar).
api.on('inbox:update', (inbox) => store.update({ inbox }));
void api
  .invoke('inbox:list')
  .then((inbox) => store.update({ inbox }))
  .catch(() => undefined);
// Each conversation's dev server state (its bar's Preview).
api.on('previews:update', (previews) => store.update({ previews }));
void api
  .invoke('agent:previews')
  .then((previews) => store.update({ previews }))
  .catch(() => undefined);
// Conversations that existed before this page loaded (a start, a reload).
void api
  .invoke('agent:list')
  .then((list) => {
    store.update({ threads: list });
    seeThreads();
  })
  .catch(() => undefined);
api.on('term:data', ({ sessionId, data }) => terminals.onData(sessionId, data));
api.on('term:menu-action', ({ itemId, action, paneId }) => terminals.menuAction(itemId, action, paneId));
// A conversation's labels are edited on its row, in the right sidebar.
api.on('ui:labels', ({ itemId }) => onSide('right', 'startLabels', [itemId], () => projects.startLabels(itemId)));
api.on('ui:snooze-custom', ({ itemId }) => conversations.snoozeCustom(itemId));
api.on('agent:kept-unread', ({ threadId }) => keptUnread.add(threadId));
// A new quick chat's first message is under way or refused: its tab shows the words at once, or puts them back in its field.
api.on('quick:starting', ({ itemId, words }) => conversations.quickStarting(itemId, words));
api.on('ui:rename', ({ kind, id }) => {
  if ((kind === 'bookmark' || kind === 'bookmark-folder') && store.state.panel === 'bookmarks') bookmarks.startRename(kind === 'bookmark' ? 'bookmark' : 'folder', id);
  // A project's folder is renamed in the right sidebar; every other kind in the left.
  else if (kind === 'group' && store.spaceOfGroup(id)?.groups.some((group) => group.id === id && group.root !== null)) onSide('right', 'startRenameFromMenu', [kind, id], () => projects.startRenameFromMenu(kind, id));
  else onSide('left', 'startRenameFromMenu', [kind, id], () => sidebar.startRenameFromMenu(kind, id));
});
api.on('term:tail', ({ sessionId, tail }) => {
  if (store.state.panel === 'agents') agents.onTail(sessionId, tail);
});
api.on('tasks:update', (tasks) => {
  // A task that could not be created has no tab. The card that requested it (still open with the words) says why;
  // otherwise a toast does. Then it is dropped.
  for (const task of tasks) {
    if (task.phase !== 'failed') continue;
    if (store.state.panel !== 'tasks') toast(`“${task.title}” could not be made: ${task.error ?? 'no reason given'}`);
    api.invoke('task:archive', { taskId: task.id }).catch(() => undefined);
  }
  store.update({ tasks });
  readChangesSoon();
});
api.on('task:show', ({ taskId }) => {
  if (store.state.panel !== 'review') setPanel('review');
  taskReview.show(taskId);
});
// Tasks that existed before this page loaded (a start, a reload).
void api
  .invoke('task:list')
  .then((tasks) => {
    store.update({ tasks });
    readChangesSoon(0);
  })
  .catch(() => undefined);
api.on('term:exit', ({ sessionId, exitCode }) => terminals.onExit(sessionId, exitCode));
api.on('term:sessions', (sessions) => updateAttention(sessions));
api.on('term:paste', ({ sessionId, text, run }) => terminals.paste(sessionId, text, run === true));
api.on('board:changed', ({ itemId }) => boards.onDiskChange(itemId));
// A page behind another asks something: its row is marked until its question has been seen.
api.on('ask:waiting', ({ itemIds }) => store.update({ asking: itemIds }));
// An agent drives a lent tab (main/driving.ts): its row and its page show it while it does.
api.on('agent:driving', (list) => store.update({ driving: list }));
// Which conversations keep their lent tabs' sign-ins: read once, then updated on change.
api.on('agent:kept-sign-ins', (list) => store.update({ keptSignIns: list }));
void api
  .invoke('agent:kept-sign-ins')
  .then((list) => store.update({ keptSignIns: list }))
  .catch(() => undefined);
// A press on a page an agent drives: focus goes to that page's Stop, never to the page. The Stop is in the bar of the
// focused pane, so a page in another pane of a split gets focus first, and its Stop once the bar is its.
api.on('agent:drive-focus', ({ itemId }) => {
  if (store.activeItem()?.id !== itemId && stage.paneOf(itemId)) run(api.invoke('item:activate', { itemId }));
  const stop = (tries: number): void => {
    const button = document.querySelector<HTMLButtonElement>(`.stage-bar .pane-header[data-item="${CSS.escape(itemId)}"] .drive-chip .drive-stop`);
    if (button) button.focus({ preventScroll: true });
    else if (tries > 0) requestAnimationFrame(() => stop(tries - 1));
  };
  requestAnimationFrame(() => stop(30));
});
// Development: screenshots of the native views (pages, the palette, a question) are painted into this page, which is
// then captured whole.
const askSnap = h('img', { class: 'snap-ask', hidden: true, attrs: { alt: '' } });
document.body.appendChild(askSnap);
api.on('dev:snapshot', ({ panes, overlay, ask }) => {
  stage.setSnapshots(panes, overlay);
  askSnap.hidden = !ask;
  if (ask) {
    askSnap.src = ask.image;
    Object.assign(askSnap.style, { left: `${ask.x}px`, top: `${ask.y}px`, width: `${ask.width}px`, height: `${ask.height}px` });
  }
});
api.on('toast', ({ message, undo }) => toast(message, undo ?? null));
api.on('update:status', (status) => settingsPanel.onUpdateStatus(status));
store.subscribe(() => settingsPanel.spaceChanged());
api.on('pw:changed', ({ hosts }) => {
  store.update({ passwordHosts: hosts });
  settingsPanel.refreshPasswords();
});
api.on('ext:changed', (extensions) => {
  store.update({ extensions });
  settingsPanel.setExtensions(extensions);
});
api.on('window:focus', ({ focused }) => {
  replyBar.setWindowFocused(focused);
  // Agents' balls and sweeps hold still while the window is not in front (pixel-ball.css); their colour still shows who works.
  document.documentElement.classList.toggle('window-away', !focused);
  windowFocused = focused;
  if (focused) {
    seeThreads();
    readChangesSoon();
  }
});
// The palette opens next to the space's row: a folded sidebar comes out for it and folds after. The store redraws on
// the next frame; the palette is placed once the row is on screen.
api.on('ui:space-colour', ({ spaceId }) => {
  holdSidebar('colour');
  requestAnimationFrame(() => sidebar.showSpaceColour(spaceId));
});
// The icons too, from the space's menu (the strip's or the rail's).
api.on('ui:space-icon', ({ spaceId }) => {
  holdSidebar('icon');
  requestAnimationFrame(() => sidebar.showSpaceIcon(spaceId));
});
// A project's icons, from its folder's menu: under its head in the sidebar. Main sends every project's icon whenever
// one changes, and once at start.
api.on('ui:project-icon', ({ groupId }) => {
  holdProjects('project-icon');
  requestAnimationFrame(() => projects.showProjectIcon(groupId));
});
// A folder's colour, from its menu: under its head in the left sidebar, where tab folders are.
api.on('ui:folder-colour', ({ groupId }) => {
  holdSidebar('icon');
  requestAnimationFrame(() => sidebar.showFolderColour(groupId));
});
api.on('project-icons:update', (projectIcons) => store.update({ projectIcons }));
void api.invoke('project-icon:list').then((projectIcons) => store.update({ projectIcons }), () => undefined);
// The right sidebar's manual order, and Move Up / Move Down from a row's menu there.
api.on('right-order:update', (rightOrder) => store.update({ rightOrder }));
void api.invoke('right-order:list').then((rightOrder) => store.update({ rightOrder }), () => undefined);
api.on('ui:order-move', ({ token, by, keys }) => onSide('right', 'orderMove', [token, by, keys], () => projects.orderMove(token, by, keys)));
/** The review shows diffs in two columns (Settings): its drawer is wider then. */
let reviewSplit = false;
function reviewLook(settings: Pick<Settings, 'reviewSplit' | 'reviewIgnoreSpace'>): void {
  reviewSplit = settings.reviewSplit;
  taskReview.setLook({ split: settings.reviewSplit, ignoreSpace: settings.reviewIgnoreSpace });
  content.classList.toggle('drawer-split', store.state.panel === 'review' && reviewSplit);
}
api.on('settings:changed', (settings) => {
  settingsPanel.sync(settings);
  projectPages.settingsChanged(settings);
  reviewLook(settings);
  taskComposer.setSettings(settings);
  sidebar.setPresets([...AGENT_PRESETS]);
  sidebar.setTrayKeep(settings.trayKeep);
  notificationSettings = settings.notifications;
  conversations.setSendKey(settings.agentSendKey);
  conversations.setDictation(settings.dictation.trim() !== '');
  // The material first: a terminal is drawn on it (lib/term-look.ts).
  material.set(settings.material);
  terminals.setSettings(settings.terminal);
  setCodePalette(settings.terminal.palette);
});
api.on('download:update', (info) =>
  store.update((s) => {
    const downloads = s.downloads.some((d) => d.id === info.id) ? s.downloads.map((d) => (d.id === info.id ? info : d)) : [...s.downloads, info];
    // A starting download opens the list; a list a download opened closes itself once all are done (the sidebar's
    // countdown). A list opened by hand stays open.
    const opens = !s.downloadsOpen && info.state === 'progressing';
    return { downloads, downloadsOpen: s.downloadsOpen || opens, downloadsAuto: opens || s.downloadsAuto };
  }),
);
api.on('find:result', (payload) => sidebar.onFindResult(payload));
// The palette found words in a conversation: once that tab is in front, Find opens on them.
api.on('find:show', ({ itemId, text, entry }) => {
  const open = (tries: number): void => {
    if (store.activeItem()?.id === itemId && conversations.reveal(itemId, entry)) sidebar.showFind(text);
    else if (tries > 0) window.setTimeout(() => open(tries - 1), 50);
    // Not drawn there (the conversation shows only part of its history): open Find alone.
    else if (store.activeItem()?.id === itemId) sidebar.showFind(text);
  };
  open(20);
});
// The pointer over a page of this window meant one of its edges (main/tabs.ts `edgeWatch`): it rested in the band
// beside it or was flung at it. That side's sidebar peeks out, as from the edge strip, if it is hidden.
api.on('shell:edge', ({ itemId, side }) => {
  if (!shownItems().includes(itemId)) return;
  if (side === 'left' && !edgeZone.hidden) peekSidebar();
  else if (side === 'right' && !edgeZoneRight.hidden) peekProjects();
});
api.on('status:url', ({ itemId, url }) => {
  if (!shownItems().includes(itemId)) return;
  if (url === '' && hoverFrom !== null && hoverFrom !== itemId) return;
  hoverFrom = url === '' ? null : itemId;
  store.update({ hoverUrl: url });
});
// The menu bar opens Settings at a page (Check for Updates…, Manage Extensions…, Keyboard Shortcuts, …), scrolled to a heading when it names one.
api.on('ui:settings', ({ section, heading }) => {
  settingsPanel.showSection(section);
  setPanel('settings', true);
  void settingsPanel.refresh().then(() => settingsPanel.reveal(heading ?? null));
});
// ⌘T's "Ask in a new Quick Chat": the desk for no project, started with the words as the first message.
api.on('ui:ask-quick-chat', ({ words }) => {
  newTask();
  requestAnimationFrame(() => requestAnimationFrame(() => void taskComposer.ask(words)));
});
api.on('ui:command', ({ command }) => {
  switch (command) {
    // From a key or the menu the sidebars glide as from their buttons. Reduce Motion still makes them change at once.
    case 'toggle-sidebar':
      toggleSidebar(false);
      break;
    case 'toggle-focus-mode':
      toggleFocusMode(false);
      break;
    case 'toggle-projects':
      toggleProjects(false);
      break;
    // An agent's change the user allowed: the sidebar glides to the requested state, only when it is not there already (an
    // open peek is left to close by itself).
    case 'show-sidebar':
      if (!store.state.sidebarVisible || store.state.sidebarPeek) toggleSidebar(false);
      break;
    case 'hide-sidebar':
      if (store.state.sidebarVisible && !store.state.sidebarPeek) toggleSidebar(false);
      break;
    case 'show-projects':
      if (!store.state.projectsVisible || store.state.projectsPeek) toggleProjects(false);
      break;
    case 'hide-projects':
      if (store.state.projectsVisible && !store.state.projectsPeek) toggleProjects(false);
      break;
    // Commands come from keys (menu accelerators, the palette): what they open appears at once.
    case 'toggle-bookmarks':
      togglePanel('bookmarks', true);
      break;
    case 'toggle-agents':
      togglePanel('agents', true);
      break;
    case 'toggle-wall':
      togglePanel('wall', true);
      break;
    case 'toggle-score':
      if (!score.toggle()) toast('No project with a conversation is in front');
      break;
    // New Task (the menu, the Dock, the sidebar's new-item menu): the desk, with focus in its field.
    case 'toggle-tasks':
    case 'new-task':
      newTask();
      break;
    // ⌘T's Agent tile: the desk, where a project is chosen.
    case 'new-agent':
      newTask();
      break;
    case 'new-project':
      onSide('right', 'showNewProject', [null], () => projects.showNewProject(null));
      break;
    // A quick chat: an empty chat tab on the left, with focus in its field.
    case 'new-quick-chat':
      void api.invoke('quick:new').catch((error: unknown) => console.warn(error));
      break;
    case 'new-bookmark-folder':
      onSide('left', 'newBookmarkFolder', [], () => sidebar.newBookmarkFolder());
      break;
    case 'toggle-review':
      togglePanel('review', true);
      break;
    case 'reply-next':
      if (!replyBar.summon()) toast('No AI session to reply to');
      break;
    case 'reply-read':
      if (!replyBar.readWhole()) toast('No AI answer to read');
      break;
    case 'agent-allow':
    case 'agent-deny':
    case 'agent-turn-back':
    case 'agent-turn-on':
    case 'agent-model': {
      const active = store.activeItem();
      const what = command.slice('agent-'.length) as 'allow' | 'deny' | 'turn-back' | 'turn-on' | 'model';
      if (active?.kind !== 'agent') toast('That key is for a conversation with an agent');
      else if (!conversations.keyCommand(active.id, what)) {
        if (what === 'allow' || what === 'deny') toast('Nothing waits for an answer here');
      }
      break;
    }
    case 'dictate': {
      const active = store.activeItem();
      if (active?.kind === 'agent') conversations.dictateIn(active.id);
      else toast('Dictation goes into a conversation with an agent');
      break;
    }
    case 'toggle-history':
      togglePanel('history', true);
      break;
    case 'toggle-settings':
      togglePanel('settings', true);
      break;
    case 'show-stage':
      showStage();
      break;
    case 'show-downloads':
      store.update({ sidebarVisible: true, sidebarPeek: false, downloadsOpen: true, downloadsAuto: false });
      break;
    case 'ask-command':
      if (!(store.activeItem()?.kind === 'terminal' && terminals.askCommandActive())) toast('Ask for a Command works in a terminal');
      break;
    case 'clear-terminal':
      terminals.clearActive();
      break;
    case 'zoom-in':
    case 'zoom-out':
    case 'zoom-reset': {
      const delta = command === 'zoom-reset' ? null : command === 'zoom-in' ? 1 : -1;
      const active = store.activeItem();
      if (active?.kind === 'terminal') terminals.zoom(delta, active.id);
      else if (active?.kind === 'board') boards.zoom(delta, active.id);
      break;
    }
    case 'find':
      // With Settings in front, Find… searches the settings.
      if (store.state.panel === 'settings') {
        settingsPanel.focusFind();
        break;
      }
      if (store.activeItem()?.kind === 'web' || store.activeItem()?.kind === 'terminal' || store.activeItem()?.kind === 'agent') sidebar.showFind();
      else toast('Find works in web tabs, terminals and conversations');
      break;
    case 'toggle-reader': {
      const active = store.activeItem();
      if (active?.kind !== 'web' || !active.url) toast('Reader view works on a loaded web page');
      else void toggleReader(active.id);
      break;
    }
    case 'bookmark-page': {
      const active = store.activeItem();
      if (active?.kind !== 'web' || !active.url) toast('Open a page to bookmark it');
      // The saved page is shown at its bookmark from then on (shared/home.ts), unless the tab already belongs somewhere (a
      // favorite's tab stays at its tile).
      else run(api.invoke('bookmark:add', { url: active.url, ...(active.favoriteId !== null || active.bookmarkId !== null ? {} : { itemId: active.id }) }).then(() => toast('Bookmarked')));
      break;
    }
    case 'toggle-focus': {
      const layout = store.activeSpace()?.layout;
      if (!layout || layout.itemIds.length < 2) toast('Focus works in a split layout');
      else store.update((s) => ({ focus: !s.focus }));
      break;
    }
    case 'focus-content': {
      const active = store.activeItem();
      if (active?.kind === 'terminal') terminals.focusActive();
      else if (!active) toast('Open more items to use that layout');
      break;
    }
  }
});

document.addEventListener('keydown', (event) => {
  // Escape closes a page that covers the stage from anywhere in the chrome. A drawer stays while the user works beside
  // it: Escape typed into a terminal or a chrome text field (the address, a filter, a rename) belongs to that field.
  if (event.key === 'Escape' && store.state.panel) {
    const at = event.target instanceof HTMLElement ? event.target : null;
    const field = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement || at?.isContentEditable === true;
    const working = at !== null && !drawerEl.contains(at) && (field || at.closest('.xterm') !== null);
    if (covers(store.state.panel) || !working) {
      setPanel(null);
      event.preventDefault();
    }
  }
  // Pointing mode (the Agent menu of a page's bar) is ended by Escape on the page (main/page-marks.ts), and here when focus
  // is on the bar it came from or on nothing in particular (after a press on the bar it stays there).
  const marks = store.state.marks;
  if (event.key === 'Escape' && !event.defaultPrevented && marks?.pointing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    const at = event.target instanceof HTMLElement ? event.target : null;
    if (at === null || at === document.body || at.closest('.pane-header') !== null) {
      event.preventDefault();
      run(api.invoke('marks:toggle', { itemId: marks.itemId }));
    }
  }
  // `/` anywhere in the chrome (not in a text field) filters the tab list.
  const target = event.target as HTMLElement | null;
  const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable || target?.closest('.xterm');
  if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey && !store.state.panel && !setup.isOpen) {
    event.preventDefault();
    onSide('left', 'openFilter', [], () => sidebar.openFilter());
  }
});

// ----- boot ---------------------------------------------------------------------------

void Promise.all([api.invoke('state:get'), api.invoke('term:list'), api.invoke('app:info'), api.invoke('settings:get'), api.invoke('ext:list'), api.invoke('pw:list')])
  .then(([snapshot, sessions, info, settings, extensions, pw]) => {
    store.update({ passwordHosts: [...new Set(pw.entries.map((e) => e.host))] });
    lastSessions = sessions;
    // After a reload the page's start-up arguments are stale: main's saved values win.
    if (settings.shell.sidebar !== foldSaved) {
      foldSaved = settings.shell.sidebar;
      sideInstant = true;
      store.update(foldSaved === 'full' ? { sidebarVisible: true, sidebarPeek: false } : { sidebarVisible: false, sidebarPeek: false, sidebarFold: 'hidden' });
    }
    notificationSettings = settings.notifications;
    taskComposer.setSettings(settings);
  sidebar.setTrayKeep(settings.trayKeep);
    reviewLook(settings);
    conversations.setSendKey(settings.agentSendKey);
      conversations.setDictation(settings.dictation.trim() !== '');
    material.set(settings.material);
    terminals.setSettings(settings.terminal);
    setCodePalette(settings.terminal.palette);
    stage.setChatWidth(settings.shell.pageChatWidth);
    reviewWidth = settings.shell.reviewWidth;
    placeReviewWidth();
    store.update({ snapshot, sessions, info, extensions });
    homeDir = info.homeDir;
    requestAnimationFrame(() => void api.invoke('perf:mark', { name: 'first-render' }).catch(() => undefined));
    // A first start may show the setup sheet (main decides and records that it was shown); otherwise an empty window opens
    // the palette.
    const empty = Object.keys(snapshot.items).length === 0;
    void api.invoke('setup:begin').then(
      ({ show }) => {
        if (show) setup.show();
        else if (empty) run(api.invoke('palette:show', { mode: 'new' }));
      },
      (err: unknown) => {
        report(err);
        if (empty) run(api.invoke('palette:show', { mode: 'new' }));
      },
    );
  })
  .catch(report);
