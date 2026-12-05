// A terminal moved to a window of its own (main/conversation-window.ts): the same component as the main window's
// (components/terminal.ts, TerminalHost), attached to the same session and fed the same output. Its program has one
// size, so it is drawn only here: the main window's copy waits parked, and its pane says where the terminal went. The
// terminal's name comes from the main window (which receives the same output); closing this window brings the terminal
// back there, and closing its tab closes this window.

import './styles/app.css';
// First of all: an open composition's keys belong to the input method, before any field sees them.
import './lib/composing.ts';
import type { PtySessionInfo, TerminalItem } from '../shared/ipc.ts';
import { focusedPane } from '../shared/term-panes.ts';
import { TerminalHost } from './components/terminal.ts';
import { slotsOf, TermPanes } from './components/term-panes.ts';
import { api } from './lib/api.ts';
import { h } from './lib/dom.ts';
import { markPlatform, withMod } from './lib/platform.ts';
import { followScheme } from './lib/scheme.ts';

markPlatform();
followScheme();

const itemId = decodeURIComponent(window.location.hash.slice(1));
const titleEl = h('span', { class: 'cvwin-title' });
// Find, as in the main window's bar: Return for the next match, Shift-Return for the previous, Escape to leave.
const findEl = h('input', { class: 'field tmwin-find', type: 'search', placeholder: 'Find', spellcheck: false, hidden: true, attrs: { 'aria-label': 'Find in the terminal' } });
const countEl = h('span', { class: 'tmwin-count', attrs: { 'aria-live': 'polite' } });
const head = h('header', { class: 'cvwin-head tmwin-head' }, titleEl, h('span', { class: 'tmwin-tools' }, countEl, findEl));
const body = h('div', { class: 'cvwin-body tmwin-body' });
const parking = h('div', { class: 'cvwin-parking', hidden: true });
const toastEl = h('div', { class: 'toast cvwin-toast', hidden: true, attrs: { role: 'status' } });
const root = document.getElementById('cvwin')!;
// The terminal uses the sidebar's ground, as in the main window (lib/term-look.ts reads it from here).
root.dataset['termGround'] = '';
root.append(head, body, parking, toastEl);

let toastTimer: number | null = null;
function report(message: string): void {
  toastEl.textContent = message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  toastEl.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), 3500);
}

function openFind(): void {
  findEl.hidden = false;
  findEl.focus();
  findEl.select();
}
function closeFind(): void {
  findEl.hidden = true;
  countEl.textContent = '';
  terminals.clearSearch(itemId);
  terminals.focusActive();
}
function find(forward: boolean, next: boolean): void {
  const text = findEl.value;
  if (text === '') {
    countEl.textContent = '';
    terminals.clearSearch(itemId);
    return;
  }
  const { matches, index } = terminals.search(itemId, text, forward, next);
  countEl.textContent = matches === 0 ? 'No results' : `${index + 1} of ${matches}`;
}

const terminals = new TerminalHost({
  parking,
  // The session ended and Close was pressed: the tab closes in the main window, and this window with it; in a split tab
  // only that pane closes.
  onClose: (id, paneId) => {
    const split = Boolean(shown?.panes);
    void (split ? api.invoke('term:pane-close', { itemId: id, paneId }) : api.invoke('item:close', { itemId: id })).catch((error: unknown) => report(String(error)));
  },
  onFocusPane: (id, paneId) => void api.invoke('term:pane-focus', { itemId: id, paneId }).catch(() => undefined),
  // Named by the main window, whose copy receives the same title.
  onTitle: () => undefined,
  // A hidden shell printed output: its dot in this window's strip (the main window's copy names it).
  onNews: (sessionId) => termPanes.news(sessionId),
  onError: report,
  onFind: () => openFind(),
  // The main window's copy receives it too, and rings and marks it: once is enough.
  onBell: () => undefined,
  session: (sessionId) => sessions.find((one) => one.id === sessionId),
});

// A split terminal tab shows all its panes here too, in the same cells as in the main window.
const termPanes = new TermPanes({
  onRatio: (id, splitId, ratio) => void api.invoke('term:pane-ratio', { itemId: id, splitId, ratio }).catch(() => undefined),
  freeze: (keys) => terminals.freeze(keys),
  thaw: () => terminals.thaw(),
  onPress: (id, paneId) => void api.invoke('term:pane-focus', { itemId: id, paneId }).catch(() => undefined),
  // The strip of its shells, as in the main window.
  onShow: (id, paneId) => {
    if (shown && focusedPane(termPanes.asShown(shown)) === paneId) return terminals.focusActive();
    termPanes.choose(id, paneId);
    if (shown) draw(shown);
    void api.invoke('term:pane-focus', { itemId: id, paneId }).catch(() => undefined);
  },
  onNewShell: (id) => void api.invoke('term:new-shell', { itemId: id }).catch((error: unknown) => report(String(error))),
  onCloseShell: (id, paneId) => void api.invoke('term:pane-close', { itemId: id, paneId }).catch((error: unknown) => report(String(error))),
  onStripMenu: (id, paneId) => void api.invoke('term:shells-menu', { itemId: id, ...(paneId ? { paneId } : {}) }).catch(() => undefined),
  onMoveShell: (id, paneId, index) => void api.invoke('term:shell-move', { itemId: id, paneId, index }).catch(() => undefined),
});
/** The sessions' names, for the strip (each shell is named as the main window's bar names it). */
let sessions: PtySessionInfo[] = [];

findEl.addEventListener('input', () => find(true, false));
findEl.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    find(!event.shiftKey, true);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeFind();
  }
});
window.addEventListener('keydown', (event) => {
  if (withMod(event) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    openFind();
  }
});

let drawn: { title: string; form: string } | null = null;
/** The tab as last drawn. */
let shown: TerminalItem | null = null;
function draw(given: TerminalItem | null): void {
  shown = given;
  // A shell chosen in the strip is shown at once, before main confirms.
  const item = given ? termPanes.asShown(given) : null;
  if (item === null) {
    terminals.sync([], new Map(), null);
    return;
  }
  if (drawn?.title !== item.title) {
    titleEl.textContent = item.title;
    document.title = item.title;
  }
  // Its session and panes decide which terminals are drawn; the names of its shells go in the strip every terminal tab
  // has.
  const form = JSON.stringify([item.sessionId, item.panes ?? null, sessions.map((one) => [one.id, one.title])]);
  if (drawn?.title === item.title && drawn.form === form) return;
  drawn = { title: item.title, form };
  const slots = slotsOf(item);
  terminals.sync(slots, termPanes.place([item], new Map([[itemId, body]]), itemId, (sessionId) => sessions.find((one) => one.id === sessionId)?.title ?? ''), findEl.hidden ? (slots.find((slot) => slot.focused)?.key ?? null) : null);
}

api.on('state:update', (snapshot) => {
  const item = snapshot.items[itemId];
  draw(item?.kind === 'terminal' ? item : null);
});
api.on('term:data', ({ sessionId, data }) => terminals.onData(sessionId, data));
api.on('term:exit', ({ sessionId, exitCode }) => terminals.onExit(sessionId, exitCode));
api.on('term:sessions', (list) => {
  sessions = list;
  if (shown) draw(shown);
});
api.on('term:menu-action', ({ itemId: id, action, paneId }) => terminals.menuAction(id, action, paneId));
api.on('settings:changed', (settings) => terminals.setSettings(settings.terminal));
// When the window comes to the front, focus goes back to the terminal.
window.addEventListener('focus', () => {
  if (findEl.hidden) terminals.focusActive();
});

void Promise.all([api.invoke('state:get'), api.invoke('settings:get')])
  .then(([snapshot, settings]) => {
    terminals.setSettings(settings.terminal);
    const item = snapshot.items[itemId];
    draw(item?.kind === 'terminal' ? item : null);
  })
  .catch((error: unknown) => report(String(error)));
