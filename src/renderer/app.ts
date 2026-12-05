// Chrome UI entry point: builds the layout, subscribes to main-process events, and routes
// menu commands. Everything visible in the window except web pages is rendered here.

import { hostOfConversation } from '../shared/agent-hosts.ts';
import './styles/app.css';
// First of all: the keys of an open composition are the input method's, before any field hears of them.
import './lib/composing.ts';
import { AGENT_PRESETS, DEFAULT_NOTIFICATIONS, REVIEW_STAGE_KEEP, REVIEW_WIDTH, type AgentItem, type BoardItem, type Item, type NotificationSettings, type ProjectItem, type TerminalItem, type PtySessionInfo, type Settings, type ShellLayout, type WebItem } from '../shared/ipc.ts';
import { MAX_PANES } from '../shared/layout.ts';
import { projectOf } from '../shared/lens.ts';
import { answered, finishedWork, wentQuiet } from '../shared/session-status.ts';
import { AgentsPanel } from './components/agents.ts';
import { Wall } from './components/wall.ts';
import { PaneHistory } from './lib/pane-history.ts';
import { TaskComposer, TaskReview } from './components/tasks.ts';
import { DashboardPage } from './components/dashboard.ts';
import { Launcher } from './components/launcher.ts';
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
import { chatItemId, Stage, type PeekBox } from './components/stage.ts';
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
import { pop, prefersReducedMotion } from './lib/motion.ts';
import { PEEK_IN_MS, SIDEBAR_EASE, sidebarMotion, sidebarShape, type SidebarShape } from '../shared/sidebar-motion.ts';
import { followScheme } from './lib/scheme.ts';
import { MaterialSurface } from './lib/material.ts';
import { covers, isDrawer, Store, taskOfItem, type Panel, type ToastUndo, type UiState } from './store.ts';
import { IS_MAC, markPlatform } from './lib/platform.ts';
import { keyboardDriven } from './lib/input.ts';
import type { AgentHostCard, AgentHostId } from '../shared/agent-hosts.ts';
import { OrcaBotsPage, type BotTarget } from './components/orca-bots.ts';
import type { OrcaBotsView } from '../shared/orca-bots.ts';

markPlatform();

// The colour scheme main had in force when it made this page: on before anything is drawn.
followScheme();

const store = new Store();
/**
 * The first-run sheet: over the window, on the first start of a profile (main decides) and from Settings › About. While
 * it is up every web view is hidden, whatever page is open under it.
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

/** How long a toast that offers to undo stays: as long as main waits before what follows a settle (`UNDO_MS`). */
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

/** An extension of the Chrome Web Store: main fetches and verifies it, asks, and adds it on a yes. What goes wrong is said. */
function addFromStore(id: string, itemId: string): Promise<void> {
  return api
    .invoke('ext:store-install', { id, itemId })
    .then(() => undefined)
    .catch(report);
}

/** How many pages have been opened (a bot's chat asked for before one of them does not take it away). */
let panelsOpened = 0;
/**
 * A bot's Home Chat asked for from its row whose coming to the front has not been seen yet: `panelsOpened` when it was
 * asked for, and its conversation once main named it (main's word comes before the state that shows it in front, which
 * may come a moment later). Given up a few seconds after main answered.
 */
let botChatAsked: { seq: number; opened: number; threadId: string | null; until: number } | null = null;
let botChatSeq = 0;

/**
 * Opens a drawer (Sessions, History, Bookmarks: beside the stage, which gets narrower) or a page that takes the stage
 * (Settings, the Wall), or closes whatever is open.
 */
function setPanel(panel: Panel, instant = keyboardDriven()): void {
  const before = store.state.panel;
  if (panel === before) return;
  if (panel !== null) panelsOpened += 1;
  if (before === 'settings') settingsPanel.leave();
  // The pointer asked for it: the panes glide to their new width and the drawer comes in from
  // its edge. A key (or a menu command, which is a key's other face) gets no motion at all.
  const drawerMoves = isDrawer(panel) !== isDrawer(before);
  const animate = drawerMoves && !instant;
  if (animate) stage.glide();
  drawerEl.classList.toggle('instant', !animate);
  store.update({ panel });
  // Main hides the web views only under a page that covers them.
  run(api.invoke('layout:panel', { panel: setup.isOpen ? 'setup' : covers(panel) ? panel : null }));
  // The Sessions drawer shows tails that move; the Wall shows them for sessions without a tab.
  run(api.invoke('term:tail-watch', { on: panel === 'agents' || panel === 'wall' }));
  // A new task is for the project whose folder asked, else for where the user is.
  if (panel === 'tasks') {
    taskComposer.opened(taskFolder, taskHost);
    taskFolder = undefined;
    taskHost = undefined;
  }
  // The dashboard measures Mozel's own values only while a window shows it (main is told).
  if (panel === 'dashboard' || before === 'dashboard') dashboardPage?.setShown(panel === 'dashboard');
  if (panel !== 'tasks' && panel !== 'dashboard') deskFromDashboard = false;
  // The review reads what its task changed while it is open, and not otherwise.
  if (panel === 'review') taskReview.opened();
  else if (before === 'review') taskReview.closed();
  if (panel === 'harness') harnessPanel.opened(store.state);
  // The simulator's screen is asked for only while its drawer is open.
  if (panel === 'simulator') simulatorPanel.opened();
  else if (before === 'simulator') simulatorPanel.closed();
}

/** The project the next new-task card is for (the "+" of its folder in the sidebar). */
let taskFolder: string | undefined;
/** The host whose section asked for the desk: its project of `taskFolder`. */
let taskHost: AgentHostId | undefined;
/** The desk was opened from the dashboard's Launcher (More choices): putting it away goes back there. */
let deskFromDashboard = false;

/**
 * The dashboard: to the front with the keyboard in its Launcher, so that typing and Return start a task as the home
 * field did; pressed again while it is in front, the page that was in front comes back.
 */
function openDashboard(instant = keyboardDriven(), toggle = true): void {
  if (store.state.panel === 'dashboard' && toggle) return setPanel(null, instant);
  setPanel('dashboard', instant);
  requestAnimationFrame(() => requestAnimationFrame(() => dashboardPage?.focusLauncher()));
}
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
    // Its cards are drawn on the next frame; then the keyboard is theirs (↑ ↓ ↩, and Escape closes the drawer).
    requestAnimationFrame(() => requestAnimationFrame(() => agents.focus()));
  }
  // The store draws on the next frame; the tile that waits (or the first) takes the keyboard after it.
  if (next === 'wall') requestAnimationFrame(() => requestAnimationFrame(() => wall.focus()));
  if (next === 'tasks') requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.focus()));
  // Pages opened from the keyboard (⌘, ⌃⌘A) appear at once; a mouse click gets the short settle.
  if (covers(next) && !instant) requestAnimationFrame(() => pop(panelLayer));
}

/** An item was asked for: a page that covers the stage steps aside. Drawers stay. */
function showStage(): void {
  if (covers(store.state.panel)) setPanel(null);
}

// ----- layout ---------------------------------------------------------------------

const stage = new Stage(store, {
  onBounds: (rect) => run(api.invoke('layout:bounds', rect)),
  onPanes: (panes) => {
    run(api.invoke('layout:panes', { panes }));
    // What stands in a pane under a peeking sheet changed (a tab chosen from it): it becomes a picture too.
    queueMicrotask(refreshVeil);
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
  // Terminals wait for a glide to end and are fitted once, to where their pane arrived.
  onSettled: () => terminals.refit(),
  pictures: (options) => api.invoke('layout:pictures', options).then(({ pictures }) => pictures),
  hidePictures: (itemIds, hold) => api.invoke('layout:picture-hide', { itemIds, hold }),
  showPictures: () => api.invoke('layout:picture-show'),
  toggleFocus: () => store.update((s) => ({ focus: !s.focus })),
  navigate: (itemId, direction) => run(api.invoke(`nav:${direction}`, { itemId })),
  historyMenu: (itemId, direction, x, y) => run(api.invoke('nav:history-menu', { itemId, direction, x, y })),
  // The palette edits the address of the active item: the pane takes the keyboard first.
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
  terminalBeside: (itemId) => {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind === 'agent') run(api.invoke('agent:open-terminal', { threadId: item.threadId }));
  },
  servedBeside: (itemId) => {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind === 'agent') run(api.invoke('agent:open-served', { threadId: item.threadId }));
  },
  preview: (threadId) => run(api.invoke('agent:preview', { threadId })),
  previewStop: (threadId) => run(api.invoke('agent:preview-stop', { threadId })),
  openUrl: (url) => run(api.invoke('item:open-url', { input: url, background: true })),
  exitReader: () => {
    const current = store.state.reader;
    if (current) void toggleReader(current.itemId);
  },
  popin: (itemId) => run(api.invoke('item:popin', { itemId })),
  report,
  // A page's own conversation: its panel put away, its width kept for the next start. A board's too.
  closeChat: (itemId) => {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind === 'board') run(api.invoke('boardchat:close', { itemId }));
    else run(api.invoke('pagechat:close', { itemId }));
  },
  // A board's own conversation: its panel opened (the conversation made the first time) or put away; its ✦.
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
const dashboardEl = h('div', { hidden: true });
/** Made once the Launcher is (below); the panel code above may run before it only at start, when nothing is open. */
let dashboardPage: DashboardPage | null = null;
/** The dashboard's name (Settings, given on its row): said by its row, the rail's button and the board. */
function dashboardNamed(name: string): void {
  sidebar.setDashboardName(name);
  rail.setDashboardName(name);
  dashboardPage?.setName(name);
}
const reviewEl = h('div', { hidden: true });
const harnessEl = h('div', { hidden: true });
const simulatorEl = h('div', { hidden: true });
// A page of one of Orca's bots: over the stage, as Settings is.
const botsEl = h('div', { hidden: true });
// Settings, the Wall and the card for a new task take the stage itself.
const panelLayer = h('div', { class: 'panel-layer', hidden: true }, settingsEl, wallEl, tasksEl, dashboardEl, botsEl);
stage.el.appendChild(panelLayer);
// Sessions, History, Bookmarks and a task's review open as a drawer beside the stage: the page gets narrower and stays in use.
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
 * The Git panel's width: its left edge dragged, or moved by the arrow keys, kept by main in the shell's settings (the
 * chrome page's own storage is gone at quit); null until set, and the drawer is as wide as the window gives a review.
 * The window narrows it further, so that the stage keeps REVIEW_STAGE_KEEP.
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
  // The stage's content holds its width while the edge is dragged, and is laid out once at the end.
  dragging: (on) => stage.hold(on),
});
reviewGrip.el.hidden = true;
drawerEl.prepend(reviewGrip.el);
window.addEventListener('resize', () => placeReviewWidth());
// Windows and Linux draw their window controls over the top-right corner: keep a draggable strip free there.
const content = h('main', { class: 'content' }, IS_MAC ? null : h('div', { class: 'winbar' }), stageRow);

// What both sidebars can do: the left is a space's (browsing), the right the window's (projects).
// Orca's bots: a bot's page, a group's room, the sheets for new ones; a chat opened from them goes to the stage (the
// page steps aside).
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
  // One of Orca's bots: its ⚙, its Settings page; New bot and New group, their sheets.
  openBot: (target) => openBotPage(target),
  // A bot's row pressed: its Home Chat, on the stage, as a conversation's row shows its conversation.
  openBotChat: (botId) => {
    showStage();
    // Orca may take a moment to open it (it makes the Home Chat on first use): a page opened meanwhile stays over it.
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
  // A task kept for later: the card, in its project, with its words and its agent, to start or to change first.
  openDraft: (draft) => {
    newTask(draft.folder);
    requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.fromDraft(draft)));
  },
  // The Dashboard's row: the dashboard with the keyboard in its Launcher; pressed again, away.
  openDashboard: () => openDashboard(),
  review: (taskId) => {
    if (store.state.panel !== 'review') setPanel('review');
    taskReview.show(taskId);
  },
  hold: holdSidebar,
  release: releaseSidebar,
  openUrl: (input, itemId) => run(api.invoke('item:open-url', itemId ? { input, itemId } : { input })),
  activateItem: (itemId) => {
    showStage(); // also when it already was the active item: the row was clicked to see it
    run(api.invoke('item:activate', { itemId }));
  },
  closeItem: (itemId) => closeItem(itemId),
  undoSettle: (threadId) => {
    store.update({ toast: null, toastUndo: null });
    run(api.invoke('agent:unsettle', { threadId }));
  },
  // Tabs the filter closed together: brought back one by one, the last closed first (main's reopen), as many as went.
  closedTogether: (count) => toast(`Closed ${count} ${count === 1 ? 'tab' : 'tabs'}`, { reopen: count }),
  // The broom of the row above the list: main keeps where the pages stood; Undo puts them all back there at once.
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
  // A project's tab pressed in the right sidebar: shown here, whichever space held it (main moves it into this space's folder).
  showProjectItem: (itemId) => {
    showStage();
    run(api.invoke('project:show', { itemId }));
  },
  showHelper: (leadItemId, title) => {
    showStage();
    run(api.invoke('project:show', { itemId: leadItemId }));
    // Once the lead's conversation is in front with its entries, its helper's call is opened and brought into view.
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
  // What the page looks through itself: a terminal's lines, a conversation's words.
  terminalFind: (itemId, text, forward, next) => (store.state.snapshot?.items[itemId]?.kind === 'agent' ? conversations.search(itemId, text, forward, next) : terminals.search(itemId, text, forward, next)),
  terminalFindClear: (itemId) => (store.state.snapshot?.items[itemId]?.kind === 'agent' ? conversations.clearSearch(itemId) : terminals.clearSearch(itemId)),
  report,
};
/** What the right sidebar's Inbox last held: its count (the Dock's badge) and its conversations (the spaces' marks). */
let lastWaitCount = -1;
let waitingConversations: ReadonlySet<string> | null = null;
sidebarActions.waitingConversations = () => waitingConversations;
const sidebar = new Sidebar(store, sidebarActions);
// The right sidebar, where the projects are: the same actions, held out by its own reasons.
// Its Inbox count is the Dock's badge: what waits on the user and is listed on the right, nothing else (main keeps one
// per window and shows the highest).
const projects = new Sidebar(
  store,
  {
    ...sidebarActions,
    hold: holdProjects,
    release: releaseProjects,
    waiting: (count, conversations) => {
      if (count !== lastWaitCount) {
        lastWaitCount = count;
        run(api.invoke('attention:set', { count: Math.min(count, 999) }));
      }
      waitingConversations = conversations;
      // The spaces' marks count what of this list stands in each space.
      sidebar.waitsChanged();
    },
  },
  'right',
);
// The lens of what waits belongs to the window: pressed in the left's search row, it dims what does not wait on both
// sides, and ends on both, whichever side ended it (its own press, Escape, nothing left that waits).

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
    // A terminal in a window of its own is still heard here (its copy is parked): it is named from here, once.
    // The tab of a task's agent keeps the task's name: a program's own title would make every such tab read alike.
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
// A terminal tab's own panes (components/term-panes.ts): the cells its terminals stand in.
const termPanes = new TermPanes({
  onRatio: (itemId, splitId, ratio) => run(api.invoke('term:pane-ratio', { itemId, splitId, ratio })),
  freeze: (keys) => terminals.freeze(keys),
  thaw: () => terminals.thaw(),
  onPress: (itemId, paneId) => run(api.invoke('term:pane-focus', { itemId, paneId })),
  // The strip of a tab's shells: a name pressed shows its shell with the keyboard (the one shown takes the keyboard
  // back), the + adds one, the × closes one (asking first while a program runs in it), its menu, a drag.
  onShow: (itemId, paneId) => {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind !== 'terminal') return;
    if (focusedPane(termPanes.asShown(item)) === paneId && store.activeItem()?.id === itemId) return terminals.focusActive();
    // Shown here at once (the same snapshot drawn again), and main is told.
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
// The AI's drawings landing on boards (components/board-ai.ts): kept for as long as the page lives.
const boardAi = new BoardAi({ store, boards, report: toast });
void boardAi;
// Conversations with agents, drawn by Mozel itself (components/conversation.ts).
const threads = new Threads();
/** The review drawer at what one turn of a conversation changed. */
const reviewTurnOf = (itemId: string, threadId: string, turnId: string): void => {
  const task = taskOfItem(store.state.tasks, store.state.snapshot?.items[itemId]);
  if (store.state.panel !== 'review') setPanel('review');
  taskReview.showTurn(task?.id ?? null, threadId, turnId);
};
/** What the conversation's task changed; a conversation of no task, what its last turn changed. */
const reviewOf = (itemId: string, threadId: string, turnId: string | null): void => {
  const task = taskOfItem(store.state.tasks, store.state.snapshot?.items[itemId]);
  if (task === undefined && turnId === null) return toast('Nothing has been changed here yet');
  if (store.state.panel !== 'review') setPanel('review');
  if (task !== undefined) taskReview.show(task.id);
  else if (turnId !== null) taskReview.showTurn(null, threadId, turnId);
};
/** This agent's own setup: its page in its nest in the project's folder (the harness drawer where it has no project). */
const agentSetupOf = (itemId: string): void => {
  const space = store.activeSpace();
  const item = store.state.snapshot?.items[itemId];
  const groupId = item && space ? projectOf(item, space) : null;
  if (item?.kind === 'agent' && groupId !== null) run(api.invoke('project:page', { groupId, page: 'setup', threadId: item.threadId }));
  else togglePanel('harness');
};
// The score is made after the conversations; what a conversation's threads tell it goes through this handle.
let scoreLink = null as Score | null;
const conversations = new ConversationHost({
  parking: stage.parkingEl,
  threads,
  store,
  report,
  openLink: (url) => run(api.invoke('item:create', { kind: 'web', url })),
  reviewTurn: reviewTurnOf,
  // The harness of the conversation in front: its button opens the drawer, and closes it when it is open.
  harness: () => togglePanel('harness'),
  review: reviewOf,
  find: () => sidebar.showFind(),
  agentSetup: agentSetupOf,
  // The iOS Simulator's drawer, on the Mac.
  ...(IS_MAC ? { simulator: () => togglePanel('simulator') } : {}),
  // A part of a conversation saved as a file: said, with Show in Finder.
  saved: (name, id) => toast(`Saved ${name}`, { reveal: id }),
});
// A conversation in a window of its own hands its review, its harness or its agent's page to this window: main has
// brought this window forward with the conversation's tab in front.
// A review's own window hands over what belongs to the main window: its tab is in front already.
api.on('review:handed', ({ what, itemId, text }) => {
  if (what === 'new-task') newTask();
  else if (what === 'comment' && itemId !== undefined && text !== undefined) requestAnimationFrame(() => requestAnimationFrame(() => conversations.insert(itemId, text, true)));
});
// A terminal moved to a window of its own, or back: its pane here says so, or shows it again.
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
// What the screen readers read of a session: inside Mozel's tmux the terminal holds only the screen, so what scrolled
// away is asked of tmux once the session is quiet (lib/pane-history.ts); the readers look again when it has come.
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
  // With what stands above the screen: the mark of a long answer has scrolled away by the time it ends.
  screen: (sessionId) => paneHistory.transcript(sessionId, 240),
  handled: (sessionId) => store.update((s) => ({ attention: s.attention.filter((id) => id !== sessionId) })),
  openSessions: () => togglePanel('agents'),
  close: () => setPanel(null),
});
/** What a task's surfaces have to say: an error as every error is said, a plain sentence as a toast. */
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
  // The new task's tab coming to the front has usually closed the card already. Opened from the dashboard's More choices,
  // Escape takes the desk back to the dashboard; a task that was made shows its own tab.
  close: (escape) => {
    if (store.state.panel === 'tasks') {
      const back = escape === true && deskFromDashboard;
      setPanel(back ? 'dashboard' : null);
      if (back) requestAnimationFrame(() => requestAnimationFrame(() => dashboardPage?.focusLauncher()));
    }
  },
  save: (patch) => run(api.invoke('settings:set', patch)),
});
// The dashboard's Launcher: the home field on the board; More choices opens the desk with its words.
const launcher = new Launcher(store, {
  openDesk: (words, folder) => {
    newTask(folder);
    deskFromDashboard = true;
    if (words.trim() !== '') requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.withWords(words)));
  },
  report,
});
dashboardPage = new DashboardPage(dashboardEl, {
  launcher,
  // A row's link: an address in a new tab, a tab of Mozel's to the front; the dashboard steps aside for it.
  open: (link) => {
    if (typeof link === 'string') run(api.invoke('item:open-url', { input: link }));
    else if ('tab' in link) run(api.invoke('item:activate', { itemId: link.tab }));
    else return;
    setPanel(null);
  },
  report,
});
api.on('dashboard:update', (view) => dashboardPage?.render(view));
// A project's pages (components/project.ts): its overview and the pages of its features, tabs in its folder.
const projectPages = new ProjectPages({
  parking: stage.parkingEl,
  store,
  report: (error) => toast(error instanceof Error ? error.message : String(error)),
  newTask: (folder) => newTask(folder),
  openDraft: (draft) => {
    newTask(draft.folder);
    requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.fromDraft(draft)));
  },
  // The card opens for the project, then takes the issue (as a prompt link's draft does).
  taskFromIssue: (folder, issue) => {
    newTask(folder);
    requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.fromIssue(issue)));
  },
  showReview: (taskId) => {
    if (store.state.panel !== 'review') setPanel('review');
    taskReview.show(taskId);
  },
  harness: () => {
    if (store.state.panel !== 'harness') setPanel('harness');
  },
  home: () => homeDir,
  // A press of the mouse: the heading is brought into view as the menu bar's items do (no motion either way).
  openSettings: (section, heading) => {
    settingsPanel.showSection(section);
    setPanel('settings');
    void settingsPanel.refresh().then(() => {
      if (heading) settingsPanel.reveal(heading);
    });
  },
  // What the right sidebar lists: a host's conversation it does not list (a helper ask, a quick chat, a settled one)
  // stands nowhere on the overview either; Mozel's own are all the project's.
  listed: (threadId) => projects.shown === null || hostOfConversation(threadId) === null || projects.shown.has(threadId),
});
const harnessPanel = new HarnessPanel(harnessEl, { report: (error) => toast(error instanceof Error ? error.message : String(error)) });
const simulatorPanel = new SimulatorPanel(simulatorEl, {
  report,
  // The screen goes to the conversation in front, beside its field.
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
  // The conversation comes to the front and is drawn; then the words go into its field.
  comment: (itemId, text) => {
    run(api.invoke('item:activate', { itemId }));
    requestAnimationFrame(() => requestAnimationFrame(() => conversations.insert(itemId, text, true)));
  },
  newTask: () => newTask(),
  close: () => {
    if (store.state.panel === 'review') setPanel(null);
  },
  // The review of the task shown, in a window of its own (a second monitor beside the work); the drawer closes.
  popOut: (taskId) => {
    run(api.invoke('review:window', { taskId }));
    if (store.state.panel === 'review') setPanel(null);
  },
  // The History tab and the score show one commit together; a commit of the conversation in front brings its turn up.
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
/** The chip on a task's own pane: the review of that task, opened or closed. */
function reviewTask(itemId: string, tab?: 'changes' | 'history'): void {
  const task = taskOfItem(store.state.tasks, store.state.snapshot?.items[itemId]);
  if (!task) return;
  const open = store.state.panel === 'review' && store.activeItem()?.id === itemId;
  // Pressed again on the tab it shows, it closes; on the other part of the chip, it turns to that tab.
  if (open && (tab === undefined || taskReview.shownTab() === tab)) return setPanel(null);
  if (store.state.panel !== 'review') setPanel('review');
  taskReview.show(task.id);
  if (tab) taskReview.showTab(tab);
}
const history = new HistoryPanel(historyEl, { onError: toast });

/**
 * ⌘S, ⇧⌘S, ⌃⌘S, the View menu and the sidebar's own button: a peeked sidebar stays; a pinned one goes away completely
 * (no rail: the left edge brings it out again); a hidden one comes back. Pressed, it travels; a key or a menu command
 * (`instant`) changes it at once.
 */
function toggleSidebar(instant = keyboardDriven()): void {
  holds.clear(); // from here on it is where the user put it
  sideInstant = instant;
  store.update((s) => (s.sidebarPeek ? { sidebarVisible: true, sidebarPeek: false } : s.sidebarVisible ? { sidebarVisible: false, sidebarPeek: false, sidebarFold: 'hidden' as const } : { sidebarVisible: true, sidebarPeek: false }));
}
/** The pointer touched the left edge, or something is dragged there: the sidebar slides out until the pointer leaves it. */
function peekSidebar(): void {
  if (store.state.sidebarVisible) return;
  sideInstant = false;
  // Until the sheet sets off (its pictures first) and has come out, leaving is not leaving: `shapeSidebar` moves this
  // on to the end of its way.
  arriveIn('left', PEEK_IN_MS + 400);
  store.update({ sidebarVisible: true, sidebarPeek: true });
}
/**
 * While a peek slides in, the sidebar is not yet where it will stand, and a pointer on its way in crosses its moving edge
 * (or the page's view, still on its way aside): leaving it then is not leaving. Once it has arrived, where the chrome page
 * last saw the pointer decides; from then on leaving it is leaving.
 */
let peekArrives = 0;
let peekTimer = 0;
/** Where the chrome page last saw the pointer (its x), or -1 once it left the page: onto a page's view, or out of the window. */
let pointerX = -1;
document.addEventListener(
  'pointermove',
  (event) => {
    pointerX = event.clientX;
    leaveSheets(event.clientX, event.target);
  },
  true,
);
document.documentElement.addEventListener('mouseleave', () => (pointerX = -1));
// Something dragged off a peeking sheet onto the stage is meant for the stage: the sheet goes, and what it covered can take
// the drop (no pointer events come during a drag).
document.addEventListener('dragover', (event) => leaveSheets(event.clientX, event.target), true);

/** The pointer (or a drag) is at `x`, over `target`: a peeking sheet it is not over any longer goes. */
function leaveSheets(x: number, target: EventTarget | null): void {
  const now = performance.now();
  const inside = (el: HTMLElement): boolean => target instanceof Node && el.contains(target);
  // The sheet's place, not its moving box: a pointer that crosses its edge on the way in is not leaving. Its rectangle,
  // not `mouseleave`: a sheet that came out under a pointer at rest was never entered.
  if (shapeShown === 'peeking' && store.state.sidebarPeek && now >= peekArrives && x >= sheetWidth('left') && !inside(sidebar.el)) unpeekSidebar();
  if (shapeShownRight === 'peeking' && store.state.projectsPeek && now >= peekArrivesRight && x < innerWidth - sheetWidth('right') && !inside(projects.el)) unpeekProjects();
}

/** Until when a peek is on its way in (`ms` from now), and the look once it has arrived. */
function arriveIn(side: 'left' | 'right', ms: number): void {
  if (side === 'left') {
    peekArrives = performance.now() + ms;
    window.clearTimeout(peekTimer);
    peekTimer = window.setTimeout(peekArrived, ms + 20);
  } else {
    peekArrivesRight = performance.now() + ms;
    window.clearTimeout(peekTimerRight);
    peekTimerRight = window.setTimeout(peekArrivedRight, ms + 20);
  }
}

// ----- a peek's sheet over the stage -----------------------------------
// A peek does not lay the stage out anew: the sheet comes out over it. A page is a native view drawn over the chrome
// page (and on macOS a parent view does not clip it), so each page the sheet would lie over becomes its picture first,
// its view waiting out of the window at its own size, still drawing; when the sheet has gone it comes back to the very
// place it left.

type Side = 'left' | 'right';
/** How far past its edge the sheet's shadow falls on the stage: a live page there would cut it off. */
const SHEET_SHADOW = 28;
/** The sheet stands this far in from the window's edges, its corners rounded (`--peek-inset` in app.css). */
const SHEET_INSET = 8;
/** Each side's sheet lies over the stage, is about to, or is still on its way out. */
const veil: Record<Side, boolean> = { left: false, right: false };
/** The pages a coming sheet will lie over are being pictured: it comes out once they are in. */
const veilPending: Record<Side, boolean> = { left: false, right: false };
/** The pictures are in: the next shaping brings the sheet out. */
const veilReady: Record<Side, boolean> = { left: false, right: false };
const veilTimer: Record<Side, number> = { left: 0, right: 0 };

/** How far a side's sheet reaches in from the window's edge: its inset and its width (its own setting), drawn now or not. */
function sheetWidth(side: Side): number {
  const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(side === 'left' ? '--sidebar-w' : '--sidebar-r-w'));
  return SHEET_INSET + (Number.isFinite(value) && value > 0 ? value : 280);
}
/** Where a side's sheet lies over the stage, with the reach of its shadow. */
function sheetBox(side: Side): PeekBox {
  const reach = Math.min(innerWidth, sheetWidth(side) + SHEET_SHADOW);
  return { x: side === 'left' ? 0 : innerWidth - reach, y: 0, width: reach, height: innerHeight };
}
function veilBoxes(): PeekBox[] {
  return (['left', 'right'] as const).filter((side) => veil[side]).map(sheetBox);
}
let holdSent = '[]';
/** Main keeps every page that would stand under a sheet out of the window (a tab chosen from it, one not pictured). */
function sendHold(): void {
  const rects = veilBoxes();
  const key = JSON.stringify(rects);
  if (key === holdSent) return;
  holdSent = key;
  void api.invoke('layout:peek-hold', { rects }).catch(() => undefined);
}
/** Before a side's sheet comes out: the pages it will lie over become pictures, then `then` brings it out. */
function veilFor(side: Side, then: () => void): void {
  window.clearTimeout(veilTimer[side]);
  veil[side] = true;
  stage.setVeiled(true);
  veilRounds = 0;
  if (veilPending[side]) return;
  const boxes = veilBoxes();
  const done = (): void => {
    veilPending[side] = false;
    sendHold();
    then();
  };
  if (!stage.wantsPicturesUnder(boxes)) {
    done();
    return;
  }
  veilPending[side] = true;
  void stage.picture({ under: boxes }).finally(done);
}
/**
 * A side's sheet has gone, or will have in `ms`: once no sheet is out, the pages come back where they were. Pinned from a
 * peek (`glides`), the stage's glide sets off with the pages still pictures and brings them back when it ends: brought
 * back at once, they would follow the glide frame by frame and lay themselves out at every frame.
 */
function unveil(side: Side, ms: number, glides = false): void {
  window.clearTimeout(veilTimer[side]);
  const end = (): void => {
    veil[side] = false;
    sendHold();
    if (veil.left || veil.right) return;
    stage.setVeiled(false);
    if (!glides) stage.settleIfStill();
  };
  if (ms <= 0) end();
  else veilTimer[side] = window.setTimeout(end, ms + 20);
}
/** How many times the pages under a sheet were pictured again since it came out (a page that cannot be pictured is not asked for ever). */
let veilRounds = 0;
let veilRefresh = 0;
/** What lies under a sheet changed (a tab chosen from it, the sheet made wider): those pages become pictures too. */
function refreshVeil(): void {
  if (!veil.left && !veil.right) return;
  window.clearTimeout(veilRefresh);
  veilRefresh = window.setTimeout(() => {
    // A sheet whose first pictures are still coming sends its place when they are in: sent now, a page would leave the
    // window before its picture stands in its pane.
    if (veilPending.left || veilPending.right) return;
    sendHold();
    const boxes = veilBoxes();
    if (boxes.length === 0 || veilRounds >= 8 || !stage.wantsPicturesUnder(boxes)) return;
    veilRounds += 1;
    // A page main has not placed yet gives no picture: asked again a little later, a few times.
    void stage.picture({ under: boxes }).finally(() => {
      if (stage.wantsPicturesUnder(veilBoxes())) refreshVeil();
    });
  }, 80);
}
function peekArrived(): void {
  if (!store.state.sidebarPeek || shapeShown !== 'peeking') return;
  if (pointerX < 0) return void stillThere('left');
  if (pointerX >= sheetWidth('left')) unpeekSidebar();
}
/**
 * A sheet has come out and the chrome page has not seen the pointer since it went over a page (a peek brought by the
 * pointer over a page, or the pages under the sheet stepped out of the window while the pointer rested): main says
 * where it is. Over the sheet's place, or past a window edge that is the display's own on the sheet's side (it was flung
 * on to the next display), the sheet stays until the pointer moves; anywhere else it goes.
 */
function stillThere(side: Side): void {
  void api.invoke('shell:pointer').then(
    (at) => {
      const peeking = side === 'left' ? store.state.sidebarPeek && shapeShown === 'peeking' : store.state.projectsPeek && shapeShownRight === 'peeking';
      // The chrome page saw the pointer meanwhile: its own rule has spoken.
      if (!peeking || pointerX >= 0) return;
      const rows = at !== null && at.y >= 0 && at.y <= at.height;
      const over = at !== null && rows && (side === 'left' ? (at.x >= 0 || at.screenEdge.left) && at.x < sheetWidth('left') : (at.x <= at.width || at.screenEdge.right) && at.x >= at.width - sheetWidth('right'));
      if (over) return;
      if (side === 'left') unpeekSidebar();
      else unpeekProjects();
    },
    () => (side === 'left' ? unpeekSidebar() : unpeekProjects()),
  );
}
/** The pointer left a peeked sidebar: it slides away again. */
function unpeekSidebar(): void {
  if (!store.state.sidebarPeek) return;
  sideInstant = false;
  store.update({ sidebarVisible: false, sidebarPeek: false });
}

// How the sidebar was left is how it comes back: pinned, or put away. Main keeps it (the chrome page's own storage is
// gone at quit) and hands it over with the page's first script, so the first frame is already in that shape. A rail
// shape kept by an older version comes back hidden: closing the sidebar puts everything away, and nothing reaches the
// rail.
let foldSaved: ShellLayout['sidebar'] = api.boot?.shell?.sidebar ?? 'full';
function rememberFold(state: UiState): void {
  // A peek, and a sidebar that came out only to ask or show something, are not the user's choice.
  if (state.sidebarPeek || holds.size > 0) return;
  const value = state.sidebarVisible ? 'full' : 'hidden';
  if (value === foldSaved) return;
  foldSaved = value;
  void api.invoke('shell:set', { sidebar: value }).catch(() => undefined);
}
function restoreFold(): void {
  if (foldSaved !== 'full') store.update({ sidebarVisible: false, sidebarPeek: false, sidebarFold: 'hidden' });
}

/** A change of the sidebar's shape that must not travel (a key, a menu command), or must (the pointer); null: as the last input says. */
let sideInstant: boolean | null = null;
/** The shape the window shows now (the store may already hold the next one). The first frame is in the kept shape. */
let shapeShown: SidebarShape = foldSaved === 'full' ? 'pinned' : 'hidden';
/**
 * Before a glide sets off, the pages on the stage become pictures (`Stage.picture`, a few frames). Meanwhile the shapes
 * wait; when the pictures are in, both sidebars take the shape the store holds then, with the motion each was asked
 * for, and if neither glides after all the pages come back at once.
 */
let picturing = false;
/**
 * The pictures were just asked for this glide: it sets off with what came back. A page main leaves as itself (one that
 * plays a video) is still no picture, and asking again would go round for ever: the sidebar would never move.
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
 * Puts the window into the sidebar's shape, and lets it travel there when that is how it was asked: the sidebar slides at
 * the left edge; a peek comes out over the stage as a sheet, the pages under it pictures (nothing is resized); pinning
 * and hiding move the stage from its box to the new one while its panes change size.
 */
function shapeSidebar(state: UiState): void {
  if (picturing) return;
  const to = sidebarShape(state.sidebarVisible, state.sidebarPeek);
  const instant = sideInstant ?? keyboardDriven();
  sideInstant = null;
  if (to === shapeShown) return;
  // A peek is laid out as hidden: the sheet comes out over the stage, which keeps its box. Laid out as pinned, the stage
  // would shrink and every page in it would be laid out again at each peek; sliding the content aside would push it over
  // a pinned right sidebar.
  const laid = (shape: SidebarShape): SidebarShape => (shape === 'peeking' ? 'hidden' : shape);
  // The pages the sheet will lie over are pictures before it comes out.
  if (to === 'peeking' && shapeShown === 'hidden' && !veilReady.left) {
    veilFor('left', () => {
      const now = sidebarShape(store.state.sidebarVisible, store.state.sidebarPeek);
      if (now !== 'peeking') {
        // Gone again before the pictures were in (the pointer only touched the edge), or pinned meanwhile.
        if (shapeShown !== 'peeking') unveil('left', 0);
        shapeSidebar(store.state);
        return;
      }
      veilReady.left = true;
      sideInstant = instant;
      try {
        shapeSidebar(store.state);
      } finally {
        veilReady.left = false;
      }
    });
    return;
  }
  const motion = sidebarMotion(shapeShown, to, { instant, reduced: prefersReducedMotion() });
  if (motion.glide && !pictured && stage.wantsPictures()) {
    glideWhenPictured(instant, sideInstantRight);
    return;
  }
  const from = shapeShown;
  shapeShown = to;
  if (to === 'peeking') arriveIn('left', motion.ms);
  // The sheet goes: the pages under it come back once it has gone. Pinned from a peek, the glide takes them over.
  if (from === 'peeking') unveil('left', to === 'hidden' ? motion.ms : 0, motion.glide);
  // Where the stage stands as drawn, before the layout changes under it.
  const before = motion.glide ? stage.el.getBoundingClientRect() : null;
  appEl.dataset['side'] = motion.side;
  appEl.dataset['slide'] = 'none';
  appEl.style.setProperty('--side-ms', `${motion.ms}ms`);
  appEl.classList.toggle('sidebar-hidden', laid(to) !== 'pinned');
  appEl.classList.toggle('peeking', to === 'peeking');
  if (to !== 'hidden') sidebar.placeMark();
  // While the stage's left edge glides its panes stand past the content's new edge, under the sidebar that slides in over
  // them on the same curve (as at the right edge); clipped there, the space between them would show the window's ground.
  window.clearTimeout(sideMovingTimer);
  appEl.classList.toggle('side-moving', motion.glide);
  if (motion.glide) sideMovingTimer = window.setTimeout(() => appEl.classList.remove('side-moving'), motion.ms + 40);
  if (before) stage.glideFrom(before, { duration: motion.ms, easing: SIDEBAR_EASE });
  else if (motion.slide !== 'none') stage.follow(motion.ms);
  windowButtons(to !== 'hidden', motion.ms);
}

/**
 * macOS: the window's own buttons stand over the sidebar's top row. They go the moment it leaves, and come back once it
 * has come most of the way in (a third of its travel: they would stand over the page's bar before that).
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
 * Why a folded sidebar is out for now (a question from a page, a space's colour palette). It
 * stays whatever the pointer does, and folds again when the last reason ends. A sidebar that
 * the user unfolded is not held: it simply is where they put it.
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
// Projects live in the right sidebar, the same in every space. It opens and closes as the left one does: its own
// button, the View menu and the palette (no key), the right edge brings it out over the content for as long as the
// pointer is on it; its shape and width are kept by main and come back after a quit.

/** The right sidebar's button, the View menu, the palette: pinned ↔ hidden; a peeked one stays. */
function toggleProjects(instant = keyboardDriven()): void {
  holdsRight.clear();
  sideInstantRight = instant;
  store.update((s) => (s.projectsPeek ? { projectsVisible: true, projectsPeek: false } : s.projectsVisible ? { projectsVisible: false, projectsPeek: false } : { projectsVisible: true, projectsPeek: false }));
}
/** The pointer touched the right edge, or something is dragged there: the projects slide out until the pointer leaves them. */
function peekProjects(): void {
  if (store.state.projectsVisible) return;
  sideInstantRight = false;
  arriveIn('right', PEEK_IN_MS + 400);
  store.update({ projectsVisible: true, projectsPeek: true });
}
let peekArrivesRight = 0;
let peekTimerRight = 0;
function peekArrivedRight(): void {
  if (!store.state.projectsPeek || shapeShownRight !== 'peeking') return;
  if (pointerX < 0) return void stillThere('right');
  if (pointerX < innerWidth - sheetWidth('right')) unpeekProjects();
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
 * The right sidebar's shape, the left one's mirror: pinning and hiding glide the stage's right edge; a peek comes out
 * over the stage as a sheet, which keeps its box. Sliding the content to the left would push the page under a pinned
 * left sidebar; laying a peek out as pinned would shrink the stage at every peek.
 */
function shapeProjects(state: UiState): void {
  if (picturing) return;
  const to = sidebarShape(state.projectsVisible, state.projectsPeek);
  const instant = sideInstantRight ?? keyboardDriven();
  sideInstantRight = null;
  if (to === shapeShownRight) return;
  // A peek is laid out as hidden: the sheet comes out over the stage, as the left one's does.
  const laid = (shape: SidebarShape): SidebarShape => (shape === 'peeking' ? 'hidden' : shape);
  if (to === 'peeking' && shapeShownRight === 'hidden' && !veilReady.right) {
    veilFor('right', () => {
      const now = sidebarShape(store.state.projectsVisible, store.state.projectsPeek);
      if (now !== 'peeking') {
        if (shapeShownRight !== 'peeking') unveil('right', 0);
        shapeProjects(store.state);
        return;
      }
      veilReady.right = true;
      sideInstantRight = instant;
      try {
        shapeProjects(store.state);
      } finally {
        veilReady.right = false;
      }
    });
    return;
  }
  const motion = sidebarMotion(shapeShownRight, to, { instant, reduced: prefersReducedMotion() });
  if (motion.glide && !pictured && stage.wantsPictures()) {
    glideWhenPictured(sideInstant, instant);
    return;
  }
  const from = shapeShownRight;
  shapeShownRight = to;
  if (to === 'peeking') arriveIn('right', motion.ms);
  if (from === 'peeking') unveil('right', to === 'hidden' ? motion.ms : 0, motion.glide);
  const before = motion.glide ? stage.el.getBoundingClientRect() : null;
  appEl.dataset['sideR'] = motion.side;
  appEl.dataset['slideR'] = 'none';
  appEl.style.setProperty('--side-r-ms', `${motion.ms}ms`);
  appEl.classList.toggle('projects-hidden', laid(to) !== 'pinned');
  if (to !== 'hidden') projects.placeMark();
  appEl.classList.toggle('projects-peeking', to === 'peeking');
  // While the stage's right edge glides, its panes are drawn past the content's new edge, under the right sidebar that
  // slides in (or out) over them on the same curve: clipped at once to the new column, the space between them would show
  // the window's ground for a few frames.
  window.clearTimeout(projectsMovingTimer);
  appEl.classList.toggle('projects-moving', motion.glide);
  if (motion.glide) projectsMovingTimer = window.setTimeout(() => appEl.classList.remove('projects-moving'), motion.ms + 40);
  if (before) stage.glideFrom(before, { duration: motion.ms, easing: SIDEBAR_EASE });
  else if (motion.slide !== 'none') stage.follow(motion.ms);
}
/** Why a folded right sidebar is out for now (a project's icons from its folder's menu); it folds again when the last reason ends. */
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
  storeBase: () => store.state.info?.storeBase ?? null,
  openSpace: () => {
    const snapshot = store.state.snapshot;
    const space = snapshot?.spaces.find((candidate) => candidate.id === snapshot.activeSpaceId);
    return space ? { id: space.id, name: space.name, colour: space.colour, accent: space.accent } : null;
  },
  // Settings › About: the first-run sheet again, over the window (Settings steps aside under it).
  openSetup: () => {
    setPanel(null);
    setup.show();
  },
  // A page asked for from Settings (the Chrome Web Store): Settings step aside and the page is in front.
  openUrl: (url) => {
    showStage();
    run(api.invoke('item:open-url', { input: url, background: false }));
  },
});

// ----- reply strip: an AI that has answered is replied to under the page ---------------------

let notificationSettings: NotificationSettings = { ...DEFAULT_NOTIFICATIONS };
/** The agents Mozel names, by id, for the name of the agent a conversation runs (the strip that rises when one answers). */
const presetNames = new Map<string, string>(AGENT_PRESETS.map((preset) => [preset.id, preset.name]));
/** The timer after which terminals follow their panes again, once a strip under the stage has closed. */
let releaseTerminals: number | null = null;

/** Hands the keyboard back to what the user was looking at. */
function focusContent(): void {
  const active = store.activeItem();
  if (!active || covers(store.state.panel)) return;
  if (active.kind === 'terminal') terminals.focusActive();
  else run(api.invoke('item:activate', { itemId: active.id }));
}

// A pressed pointer may be the start of a drag: the layout must not move under it.
let pointerDown = false;
window.addEventListener('pointerdown', () => (pointerDown = true), true);
for (const type of ['pointerup', 'pointercancel', 'dragend', 'drop', 'blur']) window.addEventListener(type, () => (pointerDown = false), true);

/** A strip under the stage takes `height` px there, or gives its room back; `animate` lets the panes glide (with `timing`, when the strip brings its own). */
function stripRoom(open: boolean, animate: boolean, height: number, timing?: { duration: number; easing: string }): void {
  if (releaseTerminals !== null) window.clearTimeout(releaseTerminals);
  releaseTerminals = null;
  // Terminals keep their size while the strip is up: no shell is resized for a short visitor.
  if (open) terminals.hold();
  if (animate) stage.glide(timing);
  // One row, or the card it opens into: the stage gives up as much, and its panes set off in the same frame as the
  // strip does.
  content.style.setProperty('--reply-h', `${height}px`);
  content.classList.toggle('replying', open);
  stage.layoutNow();
  // They follow their panes again once those are back at full height (the glide takes 240 ms).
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
  // Main types the text and then Enter as a key of its own, and refuses when no AI holds that terminal any more.
  reply: (sessionId, text) => run(api.invoke('term:reply', { sessionId, text, ai: true })),
  // With what stands above the screen: the mark of a long answer has scrolled away by the time it ends.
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
// The same for conversations (components/threadstrip.ts): one strip at a time, the terminal sessions' first.
const threadStrip = new ThreadStrip({
  settings: () => notificationSettings,
  // On the stage, whether or not the window is the one in use: what it asks stands above its own field there.
  inView: (threadId) => visibleThreadIds().has(threadId),
  listed: (threadId) => projects.listed === null || projects.listed.has(threadId),
  open: (threadId) => {
    const item = store.allItems().find((candidate) => candidate.kind === 'agent' && candidate.threadId === threadId);
    // A page's own conversation: its page in front, with its panel beside it.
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
  // A commit chosen on the score: the Git panel of the conversation in front opens at its History, with that commit.
  pickCommit: (sha) => {
    const task = taskOfItem(store.state.tasks, store.activeItem());
    if (!task?.threadId) return;
    if (store.state.panel !== 'review') setPanel('review');
    taskReview.pickCommit(task.id, sha);
  },
  // The stage is told at once, so that its panes set off in the same frame as the band (a key never glides).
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
    // Once that tab is in front, the turn is brought to the top of its view.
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

// The rail of icons is reached by nothing: folding puts the whole sidebar away and the left edge brings it out. Its
// code stays, for the shape Settings keep.
const rail = new Rail(store, {
  activateItem: (itemId) => {
    showStage(); // also when it already was the active item: the row was clicked to see it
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
// Toasts are read out while the sidebar is away (its own toast is a status of its own while it is out). There is no
// strip above the stage: the bar of the pane in front shows them, and a live region inside it is not reliably heard.
const announcer = h('span', { class: 'sr-only', attrs: { role: 'status', 'aria-live': 'polite' } });
let announced: string | null = null;
// A press on a sidebar's own fold button sets the glide off when it comes up (a click). The pages' pictures the glide
// needs (captured, sent, decoded, drawn under the pages, two frames) are begun when it goes down, so that the motion
// sets off with the click instead of 60 to 120 ms after it. If no click follows, they go again.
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
// Not with a button held: a selection dragged to the edge is not a call for the sidebar. A drag of something is
// (`dragenter`, below).
edgeZone.addEventListener('mouseenter', (event) => event.buttons === 0 && peekSidebar());
// Something dragged to the left edge is looking for the sidebar's targets (Favorites, Bookmarks, a space): it comes
// out for the drop, and goes after it.
edgeZone.addEventListener('dragenter', peekSidebar);
sidebar.el.addEventListener('mouseleave', () => {
  if (performance.now() >= peekArrives) unpeekSidebar();
});
// The right edge brings the projects out the same way.
const edgeZoneRight = h('div', { class: 'edge-zone right', hidden: true, attrs: { 'aria-hidden': 'true' } });
edgeZoneRight.addEventListener('mouseenter', (event) => event.buttons === 0 && peekProjects());
edgeZoneRight.addEventListener('dragenter', peekProjects);
projects.el.addEventListener('mouseleave', () => {
  if (performance.now() >= peekArrivesRight) unpeekProjects();
});
// Drawn in the shape it was left in from the first frame on: no motion at start.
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
// A peeking sheet made wider or narrower by its handle lies over another part of the stage.
const sheetSize = new ResizeObserver(() => refreshVeil());
sheetSize.observe(sidebar.el);
sheetSize.observe(projects.el);
// What the chrome is made of (Settings › Appearance › Window): its layers lie under the parts of both sidebars.
const material = new MaterialSurface();
material.mount(sidebar.el);
material.mount(projects.el);
const bookmarks = new BookmarksPanel(bookmarksEl, store, { onError: toast, dragging: () => sidebar.dragState(), endDrag: () => endDrag() });
document.getElementById('app')!.appendChild(appEl);

/**
 * Leaves drag mode (web views come back). Called from every way a drag can end, including the
 * cases where the dragged row was re-rendered and its own dragend never fires.
 */
function endDrag(): void {
  stage.endDrag();
  sidebar.cancelDrag();
  projects.cancelDrag();
  // A sidebar that unfolded for the drag folds again unless the pointer stayed on it (no mouseleave fires during a drag).
  if (store.state.sidebarPeek && !sidebar.el.matches(':hover')) unpeekSidebar();
  if (store.state.projectsPeek && !projects.el.matches(':hover')) unpeekProjects();
  if (dragWatch !== null) {
    window.clearInterval(dragWatch);
    dragWatch = null;
  }
}
// Capture phase: a drop handler that stops propagation (group headers, tabs) must still end drag mode.
document.addEventListener('dragend', endDrag, true);
document.addEventListener('drop', () => setTimeout(endDrag, 0), true);
window.addEventListener('blur', endDrag);
// Watchdog: a row re-rendered mid-drag (titles arrive while pages load) never fires its own
// dragend when the drag is cancelled, which left web views hidden and the sidebar in drag mode.
// `dragover` fires continuously while a drag is alive; when it stops for a while, the drag is
// over. The silence has to be long: a real drag that pauses still fires dragover, but synthetic
// drags (tests) only fire it on movement, and a stuck drag ending after 2.5 s is still a fix.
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
  // A board that changed a moment ago is written first: it would have been a moment later.
  void boards
    .keep(itemId)
    .catch(() => 1)
    .then(() => run(api.invoke('item:close', { itemId })));
}
// The window is about to go (main asks before it quits): the same, for every board.
api.on('boards:keep', () => {
  void boards
    .keep()
    .catch(() => 0)
    .then((left) => api.invoke('boards:kept', { left }))
    .catch(() => undefined);
});

// Where the things a question can be about stand (lib/ask.ts). Only what is on screen counts: a sidebar that is away
// has no row. A page's address is the bar of its pane.
const onScreen = (el: HTMLElement | null | undefined): HTMLElement | null => (el && el.getClientRects().length > 0 ? el : null);
/** A tab's row in either sidebar, or its icon on the rail. */
const rowOf = (itemId: string): HTMLElement | null =>
  onScreen(sidebar.el.querySelector<HTMLElement>(`.item[data-id="${CSS.escape(itemId)}"]`)) ?? onScreen(projects.el.querySelector<HTMLElement>(`.item[data-id="${CSS.escape(itemId)}"]`)) ?? onScreen(rail.el.querySelector<HTMLElement>(`.rail-item[data-id="${CSS.escape(itemId)}"]`));
initAsk({
  address: (itemId) => {
    // Each page shown has its address in the bar of its pane; a page behind (a tab closed from its row) is its row: a
    // question never stands beside the address of another page.
    const own = itemId && itemId !== store.activeItem()?.id ? (onScreen(stage.paneOf(itemId)?.address) ?? rowOf(itemId)) : null;
    return own ?? onScreen(stage.barAddress(store.activeItem()?.id ?? null));
  },
  item: (itemId) => rowOf(itemId) ?? onScreen(stage.paneOf(itemId)?.address),
  pane: (itemId) => onScreen(stage.paneOf(itemId)?.el),
  space: (spaceId) => onScreen(sidebar.el.querySelector<HTMLElement>(`.space[data-id="${CSS.escape(spaceId)}"]`)) ?? onScreen(rail.el.querySelector<HTMLElement>(`.rail-space[data-id="${CSS.escape(spaceId)}"]`)),
  // Beside something in a sidebar that is only out for now (the pointer rested on the rail): it stays out until the answer.
  hold: (on) => (on ? holdSidebar('ask') : releaseSidebar('ask')),
});

// ----- render -------------------------------------------------------------------------

// The marks this window's agents wear (lib/team-hue.ts), told to main when they change: the send picker, a page of
// its own, draws each conversation's ball in its lead's mark.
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
  // The rail is reached by nothing (closing puts everything away); its code stays for the shape kept in Settings.
  const railOn = !state.sidebarVisible && state.sidebarFold === 'rail';
  appEl.classList.toggle('rail-on', railOn);
  shapeSidebar(state);
  shapeProjects(state);
  // A tab chosen from a peeking sheet comes into a pane under it: it becomes a picture too.
  refreshVeil();
  edgeZone.hidden = state.sidebarVisible || railOn;
  edgeZoneRight.hidden = state.projectsVisible;
  sidebar.render(state);
  projects.render(state);
  rememberProjectsFold(state);
  if (railOn) rail.render(state);
  // A space's palette lives in the sidebar: it goes when the sidebar is folded under it.
  if (!state.sidebarVisible) sidebar.hideSpaceColour();
  rememberFold(state);

  const active = store.activeItem();
  const all = store.allItems();
  // Settings and the Wall take the stage; a drawer stands beside it and the items stay on screen.
  const covered = covers(state.panel);
  const drawer = isDrawer(state.panel);
  const placements = stage.render(state);
  // Hidden or peeking, the bar of the pane in front speaks for the sidebar: its toast and the link under the pointer. A
  // peek slides it aside with the rest of the content; it does not take them away. The find bar stands at the end of
  // that bar in every shape of the sidebar.
  const aside = shapeShown !== 'pinned';
  stage.speak(active?.id ?? null, aside ? { toast: state.toast, hoverUrl: state.hoverUrl } : null);
  sidebar.placeFind(stage.findSlot(active?.id ?? null));
  const said = aside ? state.toast : null;
  if (said !== announced) {
    announced = said;
    announcer.textContent = said ?? '';
  }
  // On the Wall the terminals are in its tiles, as pictures: shown in small, not fitted, no program resized.
  const tiles = state.panel === 'wall' ? wall.render(state) : null;
  // A terminal moved to a window of its own is not drawn here (its program has one size): its copy waits parked, and
  // its pane says where it went. On the Wall it is a picture like the others.
  const away = new Set(state.terminalsOut);
  // Every terminal shown: a tab's own, and each pane of a split tab, in its cell. On the Wall a tab is its own
  // terminal, as a picture; its other panes wait parked.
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
  // Pages' own conversations: drawn as conversations in their pages' panels, for the tabs of the space in front (one a
  // tab; none stands in the list of tabs).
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
  // A review reads diffs: its drawer is wider than a list's; as wide as its grip was dragged, once it was.
  content.classList.toggle('drawer-wide', state.panel === 'review');
  reviewGrip.el.hidden = state.panel !== 'review';
  placeReviewWidth();
  // Two columns of a diff need more of the window (where it has the room: app.css).
  content.classList.toggle('drawer-split', state.panel === 'review' && reviewSplit);
  agentsEl.hidden = state.panel !== 'agents';
  if (state.panel === 'agents') agents.render();
  historyEl.hidden = state.panel !== 'history';
  bookmarksEl.hidden = state.panel !== 'bookmarks';
  settingsEl.hidden = state.panel !== 'settings';
  wallEl.hidden = state.panel !== 'wall';
  tasksEl.hidden = state.panel !== 'tasks';
  dashboardEl.hidden = state.panel !== 'dashboard';
  botsEl.hidden = state.panel !== 'bot';
  launcher.render();
  // Also while it is closed: the task it asked for is made after its tab has come to the front and closed the card.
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
  // Under Settings or the Wall nothing is on stage; beside a drawer the items are. A terminal moved to a window of its
  // own is seen there, not here; a split terminal tab shows every pane's session, one that shows its shells one at a
  // time the one shown.
  const shown = covers(store.state.panel) ? [] : (space?.layout?.itemIds ?? (space?.activeItemId ? [space.activeItemId] : []));
  const away = new Set(store.state.terminalsOut);
  const ids = new Set<string>();
  for (const itemId of shown) {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind === 'terminal' && !away.has(item.id)) for (const sessionId of shownSessionsOf(termPanes.asShown(item))) ids.add(sessionId);
  }
  return ids;
}
/** What main was last told this window shows (`term:in-view`): a command's end there is not told. */
let toldInView = '';
function tellInView(): void {
  const ids = [...visibleSessionIds()].sort();
  const key = ids.join(' ');
  if (key === toldInView) return;
  toldInView = key;
  run(api.invoke('term:in-view', { sessionIds: ids.slice(0, 256) }));
}

/** The conversations on the stage. */
function visibleThreadIds(): Set<string> {
  const space = store.activeSpace();
  const shown = covers(store.state.panel) ? [] : (space?.layout?.itemIds ?? (space?.activeItemId ? [space.activeItemId] : []));
  const ids = new Set<string>();
  for (const itemId of shown) {
    const item = store.state.snapshot?.items[itemId];
    if (item?.kind === 'agent') ids.add(item.threadId);
    // A page's own conversation is in sight while its panel stands beside the page.
    if (item?.kind === 'web' && item.pageChat?.open && canChatAbout(item.url) && !item.poppedOut) ids.add(item.pageChat.threadId);
  }
  return ids;
}

/**
 * The conversations of the pages of the space in front, as the conversation component draws a tab's: an item of the
 * chrome page's own for each (it stands in no list), with its page's title for its empty state.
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

/** Marked unread while in sight: it stays unread until it has been out of sight and is opened again. */
const keptUnread = new Set<string>();
/** A conversation that is on the stage of a window the user is at has been seen. */
let windowFocused = document.hasFocus();
function seeThreads(): void {
  if (!windowFocused) return;
  const visible = visibleThreadIds();
  for (const id of keptUnread) if (!visible.has(id)) keptUnread.delete(id);
  for (const thread of store.state.threads) if (thread.unseen && visible.has(thread.id) && !keptUnread.has(thread.id)) api.invoke('agent:seen', { threadId: thread.id }).catch(() => undefined);
}

// What each task changed, for the mark on its row (a square: there is something to read) and for
// its pane. Read when the list changes and when an agent stops working, and again from time to
// time while the window is in use.
let changesTimer = 0;
function readChangesSoon(delay = 400): void {
  window.clearTimeout(changesTimer);
  changesTimer = window.setTimeout(() => {
    // A settled conversation's task rests: nothing changes there, and nothing shows its changes.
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
  // An AI that has answered or asks is offered under the page, also when it already carries a
  // mark. A shell back at its prompt only gets the mark: that is not an answer. An AI whose
  // terminal merely went quiet is passed on as well: the strip looks whether it shows a menu.
  const news: Array<{ id: string; kind: NoticeKind }> = [];
  for (const session of sessions) {
    if (visible.has(session.id)) continue;
    const before = lastSessions.find((s) => s.id === session.id);
    if (session.agent) {
      // Hook-based state: attention exactly when the agent starts waiting for the user.
      if (session.agent.phase === 'waiting' && before?.agent?.phase !== 'waiting') attention.add(session.id);
      // While it works the mark goes, unless the strip itself found it waiting on a menu (the hook follows seconds later).
      if (session.agent.phase !== 'waiting' && before?.agent?.phase === 'waiting') attention.delete(session.id);
    } else if (finishedWork(before, session)) attention.add(session.id);
    if (attention.has(session.id) && answered(before, session)) news.push({ id: session.id, kind: 'answer' });
    else if (wentQuiet(before, session)) news.push({ id: session.id, kind: 'quiet' });
  }
  // An agent in a terminal that has just stopped working may have changed something.
  if (sessions.some((session) => finishedWork(lastSessions.find((s) => s.id === session.id), session))) readChangesSoon();
  lastSessions = sessions;
  store.update({ sessions, attention: [...attention] });
  // Inside tmux the strip reads what scrolled away from tmux: a notice waits for it (the strip looks at the session as it
  // is then).
  for (const { id, kind } of news) {
    const ready = paneHistory.ready(id);
    if (ready) void ready.then(() => replyBar.notify(id, kind));
    else replyBar.notify(id, kind);
  }
}

// ----- events from main ---------------------------------------------------------------

/** The items on the stage: the panes of a split, or the one in front. */
const shownItems = (): readonly string[] => {
  const panes = store.activeSpace()?.layout?.itemIds ?? [];
  const front = store.activeItem()?.id;
  return panes.length > 0 ? panes : front !== undefined ? [front] : [];
};
/** The page that named the link at the foot of the sidebar. */
let hoverFrom: string | null = null;

api.on('state:update', (snapshot) => {
  const layout = snapshot.spaces.find((s) => s.id === snapshot.activeSpaceId)?.layout;
  const shown = store.activeItem()?.id;
  const space = store.state.snapshot?.activeSpaceId;
  store.update((s) => ({ snapshot, focus: s.focus && !!layout && layout.itemIds.length > 1 }));
  // Another item, or another space, was asked for (a row, a key, a link): it is shown, so a page that covers the stage
  // steps aside. (Not for a bot's chat that arrives now: it was asked for before the page was opened.)
  const asked = botChatAsked !== null && performance.now() < botChatAsked.until ? botChatAsked : null;
  const inFront = store.activeItem();
  const arrived = asked !== null && inFront?.kind === 'agent' && (asked.threadId === null || inFront.threadId === asked.threadId);
  const pageSince = arrived && panelsOpened > asked.opened;
  if (arrived && asked.threadId !== null) botChatAsked = null;
  if (space !== undefined && (store.activeItem()?.id !== shown || snapshot.activeSpaceId !== space) && !pageSince) showStage();
  // The link under the pointer belonged to a page that was shown: once that page is not, the line is empty.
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
// A page, a board or a window handed a conversation something: one chip beside its field that says what and from
// where, never its raw text in the field. The conversation is not brought to the front.
api.on('agent:clip', ({ threadId, clip: handed, toast: said }) => {
  const itemId = conversations.itemOf(threadId);
  if (!itemId) return;
  conversations.clipTo(itemId, handed);
  if (said) toast(said);
  else if (!visibleThreadIds().has(threadId)) toast('Added to the conversation’s message');
});
// Words put into a conversation's field (a bot's draft). The conversation is not brought to the front.
api.on('agent:insert', ({ threadId, text, toast: said }) => {
  const itemId = conversations.itemOf(threadId);
  if (!itemId) return;
  conversations.insert(itemId, text, false);
  // The send picker says to whom it went, in which project, also while the conversation is in view.
  if (said) toast(said);
  else if (!visibleThreadIds().has(threadId)) toast('Added to the conversation’s message');
});
// The send picker of a page's bar (main/send-picker.ts): its button says it is open, and has the keyboard back after it.
// A page's conversation panel was opened by the user (main/page-chat.ts): it comes in (or, by a key, simply is there) and
// its field takes the keyboard once the conversation stands in it.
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
// The Agent menu of a page's bar, where its space has no conversation: the New Task card, the page's name and address
// in its field, to go on with (nothing starts until the user sends it).
api.on('page:converse', ({ text, clip: handed }) => {
  newTask();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (text !== '' || handed) taskComposer.withWords(text);
      if (handed) taskComposer.withClip(handed);
    }),
  );
});
// A terminal's menu sends what is selected there to a conversation, as it was printed.
api.on('agent:quote-from', ({ itemId, threadId, text: quoted }) => {
  const target = conversations.itemOf(threadId);
  // Asked from a terminal in a window of its own, the words came with the question; else this window's terminal has them.
  const text = (quoted ?? terminals.selectionOf(itemId)).replace(/\s+$/, '');
  if (!target || text === '') return;
  const from = store.state.snapshot?.items[itemId]?.title ?? 'a terminal';
  // A chip beside the field, its lines in a fence, where it came from after them.
  const lines = text.length > 20_000 ? `${text.slice(0, 20_000)}…` : text;
  const fence = '`'.repeat(Math.max(3, ...[...lines.matchAll(/`+/g)].map((run) => run[0].length + 1)));
  conversations.clipTo(target, clip('terminal', `Terminal · ${from} · ${linesWords(lines)}`, `${fence}\n${lines}\n${fence}\n\nFrom the terminal “${from}”.`));
  if (!visibleThreadIds().has(threadId)) toast('Added to the conversation’s message');
});
api.on('agent:attach', ({ threadId, mediaType, data, text, app, title }) => {
  const itemId = conversations.itemOf(threadId);
  if (!itemId) return;
  conversations.attachTo(itemId, mediaType, data);
  // A window's text (read through the system's accessibility) goes into the field beside its picture.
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
// The plans' usage, as the agents' programs report it: every conversation's bar shows its program's.
api.on('agent:usage', (list) => conversations.usageIs(list));
void api.invoke('agent:usage').then((list) => conversations.usageIs(list), () => undefined);
// A secret an agent asks for: a card in its conversation, as main tells it.
api.on('agent:secret-asks', ({ threadId, asks }) => {
  const itemId = conversations.itemOf(threadId);
  if (itemId) conversations.secretAsksAre(itemId, asks);
});
// What an agent left running: a line in its conversation, as main tells it.
api.on('agent:behind', ({ threadId, processes }) => {
  const itemId = conversations.itemOf(threadId);
  if (itemId) conversations.behindIs(itemId, processes);
});
// The door: Settings shows whether it is open and lists its rules, as main tells them.
api.on('door:update', (door) => settingsPanel.setDoor(door));
void api.invoke('door:state').then((door) => settingsPanel.setDoor(door), () => undefined);
// A prompt link that was followed: the New Task card opens with its draft, which starts nothing by itself.
api.on('task:draft', (draft) => {
  newTask(draft.folder ?? undefined);
  requestAnimationFrame(() => requestAnimationFrame(() => taskComposer.draft(draft)));
});
// Tasks kept for later: the rows in their projects' folders.
api.on('drafts:update', (drafts) => store.update({ drafts }));
void api.invoke('draft:list').then((drafts) => store.update({ drafts }), () => undefined);
api.on('archive:area', (archiveArea) => store.update({ archiveArea }));
void api.invoke('archive:area').then((archiveArea) => store.update({ archiveArea }), () => undefined);
// The hosts' keys (Settings › Agents, Keys for other services), as main tells them.
api.on('host-keys:update', (view) => settingsPanel.setHostKeys(view));
// Each conversation draws the workflows its agent asked for.
api.on('agent:workflows', (list) => conversations.workflowsAre(list));
void api.invoke('workflow:list').then((list) => conversations.workflowsAre(list), () => undefined);
// Each conversation draws its heartbeats from the same list.
api.on('schedules:update', (list) => conversations.schedulesAre(list));
void api.invoke('schedule:list').then(
  (list) => conversations.schedulesAre(list),
  () => undefined,
);
// The hosts of conversations (T3 Code, docs/decisions/0014-t3-code.md; shared/agent-hosts.ts): Settings › Agents shows
// one block per host, where each link stands; the sidebar a section per host that is on (its projects under its mark).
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
  // A conversation that has just stopped working may have changed something.
  const before = store.state.threads;
  const rested = list.some((thread) => (thread.status === 'idle' || thread.status === 'failed') && before.find((b) => b.id === thread.id)?.status === 'working');
  store.update({ threads: list });
  if (rested) readChangesSoon();
  seeThreads();
});
// A summary of a turn was written, or a conversation went back or had something brought back: the score and its menu read it anew.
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
// What was told while the user looked elsewhere (the inbox at the foot of the sidebar).
api.on('inbox:update', (inbox) => store.update({ inbox }));
void api
  .invoke('inbox:list')
  .then((inbox) => store.update({ inbox }))
  .catch(() => undefined);
// What each conversation's dev server is doing (its bar's Preview).
api.on('previews:update', (previews) => store.update({ previews }));
void api
  .invoke('agent:previews')
  .then((previews) => store.update({ previews }))
  .catch(() => undefined);
// The conversations that were there before this page was (a start, a reload).
void api
  .invoke('agent:list')
  .then((list) => {
    store.update({ threads: list });
    seeThreads();
  })
  .catch(() => undefined);
api.on('term:data', ({ sessionId, data }) => terminals.onData(sessionId, data));
api.on('term:menu-action', ({ itemId, action, paneId }) => terminals.menuAction(itemId, action, paneId));
// A conversation's labels are written on its row, which is the right sidebar's.
api.on('ui:labels', ({ itemId }) => projects.startLabels(itemId));
api.on('ui:snooze-custom', ({ itemId }) => conversations.snoozeCustom(itemId));
api.on('agent:kept-unread', ({ threadId }) => keptUnread.add(threadId));
// A new quick chat's first message under way, or refused: its tab shows the words at once, or has them back in its field.
api.on('quick:starting', ({ itemId, words }) => conversations.quickStarting(itemId, words));
api.on('ui:rename', ({ kind, id }) => {
  if (kind === 'dashboard') sidebar.renameDashboard();
  else if ((kind === 'bookmark' || kind === 'bookmark-folder') && store.state.panel === 'bookmarks') bookmarks.startRename(kind === 'bookmark' ? 'bookmark' : 'folder', id);
  // A project's folder is the right sidebar's; every other kind is the left's.
  else if (kind === 'group' && store.spaceOfGroup(id)?.groups.some((group) => group.id === id && group.root !== null)) projects.startRenameFromMenu(kind, id);
  else sidebar.startRenameFromMenu(kind, id);
});
api.on('term:tail', ({ sessionId, tail }) => {
  if (store.state.panel === 'agents') agents.onTail(sessionId, tail);
});
api.on('tasks:update', (tasks) => {
  // A task that could not be made has no tab. The card that asked for it says why (it is still open, with the words);
  // anywhere else a toast does. Then it is let go.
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
// The tasks that were there before this page was (a start, a reload).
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
// An agent drives a lent tab (main/driving.ts): its row and its page say so while it does.
api.on('agent:driving', (list) => store.update({ driving: list }));
// Which conversations keep their lent tabs' sign-ins: asked once, then told whenever it changes.
api.on('agent:kept-sign-ins', (list) => store.update({ keptSignIns: list }));
void api
  .invoke('agent:kept-sign-ins')
  .then((list) => store.update({ keptSignIns: list }))
  .catch(() => undefined);
// A press on a page an agent drives: the keyboard comes here, to that page's Stop, never to the page. The Stop is in
// the bar of the top row, which is the pane with the keyboard's: a page in another pane of a split is given the
// keyboard first, and its Stop once the bar is its.
api.on('agent:drive-focus', ({ itemId }) => {
  if (store.activeItem()?.id !== itemId && stage.paneOf(itemId)) run(api.invoke('item:activate', { itemId }));
  const stop = (tries: number): void => {
    const button = document.querySelector<HTMLButtonElement>(`.stage-bar .pane-header[data-item="${CSS.escape(itemId)}"] .drive-chip .drive-stop`);
    if (button) button.focus({ preventScroll: true });
    else if (tries > 0) requestAnimationFrame(() => stop(tries - 1));
  };
  requestAnimationFrame(() => stop(30));
});
// Development: the pictures of the native views (pages, the palette, a question) are painted
// into this page, which is then photographed whole.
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
  // Agents' balls and sweeps hold still while the window is not in front (pixel-ball.css): their colour still says who works.
  document.documentElement.classList.toggle('window-away', !focused);
  windowFocused = focused;
  if (focused) {
    seeThreads();
    readChangesSoon();
  }
});
// The palette opens next to the space's row: a folded sidebar comes out for it and folds after.
// The store redraws on the next frame; the palette is placed once the row is on screen.
api.on('ui:space-colour', ({ spaceId }) => {
  holdSidebar('colour');
  requestAnimationFrame(() => sidebar.showSpaceColour(spaceId));
});
// The icons too, from the space's menu (the strip's or the rail's).
api.on('ui:space-icon', ({ spaceId }) => {
  holdSidebar('icon');
  requestAnimationFrame(() => sidebar.showSpaceIcon(spaceId));
});
// A project's icons, from its folder's menu: under its head in the sidebar. What every project wears comes from main
// whenever one changes, and once at the start.
api.on('ui:project-icon', ({ groupId }) => {
  holdProjects('project-icon');
  requestAnimationFrame(() => projects.showProjectIcon(groupId));
});
// A folder's colour, from its menu: under its head in the left sidebar, where folders of tabs stand.
api.on('ui:folder-colour', ({ groupId }) => {
  holdSidebar('icon');
  requestAnimationFrame(() => sidebar.showFolderColour(groupId));
});
api.on('project-icons:update', (projectIcons) => store.update({ projectIcons }));
void api.invoke('project-icon:list').then((projectIcons) => store.update({ projectIcons }), () => undefined);
// The right sidebar's order by hand, and Move Up / Move Down chosen in a row's menu there.
api.on('right-order:update', (rightOrder) => store.update({ rightOrder }));
void api.invoke('right-order:list').then((rightOrder) => store.update({ rightOrder }), () => undefined);
api.on('ui:order-move', ({ token, by, keys }) => projects.orderMove(token, by, keys));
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
  launcher.setPresets([...AGENT_PRESETS]);
  notificationSettings = settings.notifications;
  conversations.setSendKey(settings.agentSendKey);
  conversations.setDictation(settings.dictation.trim() !== '');
  // The glass first: a terminal stands on it (lib/term-look.ts).
  material.set(settings.material);
  terminals.setSettings(settings.terminal);
  setCodePalette(settings.terminal.palette);
  dashboardPage?.setStyle(settings.dashboardStyle);
  dashboardNamed(settings.dashboardName);
});
api.on('download:update', (info) =>
  store.update((s) => {
    const downloads = s.downloads.some((d) => d.id === info.id) ? s.downloads.map((d) => (d.id === info.id ? info : d)) : [...s.downloads, info];
    // A download that starts opens the list; a list a download opened puts itself away once all are done (the sidebar's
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
    // Not drawn there (the conversation shows less than everything): Find alone, from where it stands.
    else if (store.activeItem()?.id === itemId) sidebar.showFind(text);
  };
  open(20);
});
// The link under the pointer, said by the page the pointer is on: in a split that is any of its panes, not only the
// one in front. "Nothing" from a page takes away only what that page said: the other one may have named its link since.
// The pointer over a page of this window meant one of its edges (main/tabs.ts `edgeWatch`): rested in the band beside
// it, or flung at it. That side's sidebar comes out as it does for the strip at the edge, if it is away.
api.on('shell:edge', ({ itemId, side }) => {
  if (!shownItems().includes(itemId)) return;
  if (side === 'left' && !edgeZone.hidden) peekSidebar();
  else if (side === 'right' && !edgeZoneRight.hidden) peekProjects();
});
api.on('layout:picture-frame', ({ itemId, image }) => stage.framePicture(itemId, image));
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
    // A key or the menu: the sidebars glide as from their buttons, not snap. Reduce Motion still has them change at once.
    case 'toggle-sidebar':
      toggleSidebar(false);
      break;
    case 'toggle-projects':
      toggleProjects(false);
      break;
    // An agent's change the user allowed (docs/decisions/0018-mozel-mcp.md): the sidebar glides to where it was asked to
    // be, and only when it is not there already (a peek that is out is left to go by itself).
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
    // New Task (the menu, the Dock): the dashboard, with the keyboard in its Launcher.
    case 'toggle-tasks':
      openDashboard(true, false);
      break;
    // The sidebar's menu of new things: New Task… as the menu bar's New Task (the dashboard, the keyboard in its
    // Launcher); a quick chat on the desk, for no project.
    case 'new-task':
      openDashboard(true, false);
      break;
    // ⌘T's Agent tile: the desk, where a project is chosen.
    case 'new-agent':
      newTask();
      break;
    // New Project: its card in the right sidebar.
    case 'new-project':
      projects.showNewProject(null);
      break;
    // A quick chat: an empty chat tab on the left, the keyboard in its field.
    case 'new-quick-chat':
      void api.invoke('quick:new').catch((error: unknown) => console.warn(error));
      break;
    case 'new-bookmark-folder':
      sidebar.newBookmarkFolder();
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
      // With Settings in front, Find… looks for a setting.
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
      // The page that is saved is shown at its bookmark from then on (shared/home.ts); not a tab that belongs
      // somewhere already (a favorite's tab that is bookmarked stays at its tile).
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
  // Escape closes a page that covers the stage from anywhere in the chrome. A drawer stays
  // while the user works beside it: Escape typed into a terminal or a text field
  // of the chrome (the address, a filter, a rename) is theirs, not the drawer's.
  if (event.key === 'Escape' && store.state.panel) {
    const at = event.target instanceof HTMLElement ? event.target : null;
    const field = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement || at?.isContentEditable === true;
    const working = at !== null && !drawerEl.contains(at) && (field || at.closest('.xterm') !== null);
    if (covers(store.state.panel) || !working) {
      setPanel(null);
      event.preventDefault();
    }
  }
  // The pointer over a page (the Agent menu of its bar) is put away by Escape on the page (main/page-marks.ts), and here
  // where the keyboard is on the bar it was asked from, or on nothing in particular: after a press on the bar it stays there.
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
    sidebar.openFilter();
  }
});

// ----- boot ---------------------------------------------------------------------------

void Promise.all([api.invoke('state:get'), api.invoke('term:list'), api.invoke('app:info'), api.invoke('settings:get'), api.invoke('ext:list'), api.invoke('pw:list')])
  .then(([snapshot, sessions, info, settings, extensions, pw]) => {
    store.update({ passwordHosts: [...new Set(pw.entries.map((e) => e.host))] });
    lastSessions = sessions;
    // After a reload the page's start-up arguments are old: what main has saved is what holds.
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
    dashboardPage?.setStyle(settings.dashboardStyle);
    dashboardNamed(settings.dashboardName);
    stage.setChatWidth(settings.shell.pageChatWidth);
    reviewWidth = settings.shell.reviewWidth;
    placeReviewWidth();
    store.update({ snapshot, sessions, info, extensions });
    homeDir = info.homeDir;
    requestAnimationFrame(() => void api.invoke('perf:mark', { name: 'first-render' }).catch(() => undefined));
    // A first start may bring the setup sheet (main says, and notes that it was shown); else an empty window opens the
    // palette.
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
