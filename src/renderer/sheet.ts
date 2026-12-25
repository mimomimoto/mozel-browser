// A peeking sidebar's sheet (main/sheet-window.ts): the sidebar's own component in a child window of the chrome window,
// over the page, with macOS's glass behind it. It draws what the chrome page's store holds (sent whole when the sheet
// asks, then the parts that change) and hands every action back to the chrome page, which takes it as if its own
// sidebar had (app.ts). Its document's root carries what the chrome page's does (theme, material, the sidebar's width).

import './styles/app.css';
// First: keys of an open composition belong to the input method, before any field sees them.
import './lib/composing.ts';
import { Sidebar, type SidebarActions } from './components/sidebar.ts';
import { api } from './lib/api.ts';
import { MaterialSurface } from './lib/material.ts';
import { markPlatform } from './lib/platform.ts';
import { followScheme } from './lib/scheme.ts';
import { Store, type UiState } from './store.ts';
import { SHEET_CALL_KEY, SHEET_CALLS, SHEET_ROOT_KEY, SHEET_STATE_KEY, SHEET_WAITING_KEY, type SheetCall, type SheetRoot } from '../shared/sheet-mirror.ts';
import { changedState, type StateChange } from '../shared/state-patch.ts';
import { AGENT_PRESETS, type Settings } from '../shared/ipc.ts';

markPlatform();
followScheme();

const side = window.location.hash.slice(1) === 'right' ? 'right' : 'left';
const store = new Store();
const appEl = document.getElementById('sheet')!;
appEl.dataset['sheet'] = side;

/** What the chrome page last said is waiting on the user (the right sidebar's count, the spaces' marks). */
let waiting: ReadonlySet<string> | null = null;

/** An action to the chrome page; its arguments go as JSON. */
const hand = (name: string, args: unknown[]): void => {
  void api.invoke('sheet:act', { name, args: JSON.stringify(args) }).catch(() => undefined);
};
const report = (error: unknown): void => hand('report', [error instanceof Error ? error.message : String(error)]);

// Every action the sidebar takes goes to the chrome page, but for what belongs to the sheet itself: holding it out, the
// waiting set it reads, and the answers it needs at once (a find in a terminal is the chrome page's, not the sheet's).
const own: Partial<SidebarActions> = {
  hold: (reason) => void api.invoke('sheet:hold', { reason, on: true }).catch(() => undefined),
  release: (reason) => void api.invoke('sheet:hold', { reason, on: false }).catch(() => undefined),
  waitingConversations: () => waiting,
  // The right sidebar's count is the chrome page's to report (the Dock badge): the sheet's copy says nothing.
  waiting: () => undefined,
  terminalFind: () => ({ matches: 0, index: 0 }),
  report,
};
const actions = new Proxy(own as SidebarActions, {
  get(target, name) {
    if (typeof name !== 'string') return undefined;
    if (name in target) return (target as unknown as Record<string, unknown>)[name];
    return (...args: unknown[]) => hand(name, args);
  },
});

const sidebar = new Sidebar(store, actions, side);
appEl.append(sidebar.el);
// Drawn as the chrome page draws its own sidebars (app.ts): at every change of the store that the list shows.
store.subscribe((state) => sidebar.follow(state));
// The chrome's material lies under the sidebar here as in the chrome page (app.ts).
const material = new MaterialSurface();
material.mount(sidebar.el);

/** What of the settings the sidebar draws with: asked when the page starts and each time the sheet comes out. */
function looks(settings: Settings): void {
  sidebar.setPresets([...AGENT_PRESETS]);
  sidebar.setTrayKeep(settings.trayKeep);
  material.set(settings.material);
}
const askSettings = (): void => void api.invoke('settings:get').then(looks).catch(() => undefined);
askSettings();

// What the chrome page's root carries, on this page's root: classes, data attributes and custom properties.
function applyRoot(root: SheetRoot): void {
  for (const [el, attrs] of [
    [document.documentElement, root.html],
    [document.body, root.body],
  ] as const) {
    for (const name of [...el.getAttributeNames()]) if (!(name in attrs) && name !== 'lang') el.removeAttribute(name);
    for (const [name, value] of Object.entries(attrs)) if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
  document.body.classList.add('sheet-page');
}

api.on('sheet:state', ({ json, full }) => {
  const patch = JSON.parse(json) as Partial<UiState> & { [SHEET_ROOT_KEY]?: SheetRoot; [SHEET_WAITING_KEY]?: string[] | null; [SHEET_STATE_KEY]?: StateChange; [SHEET_CALL_KEY]?: SheetCall };
  const call = patch[SHEET_CALL_KEY];
  delete patch[SHEET_CALL_KEY];
  // A rename, a move or a command for this sheet's sidebar, on the next frame (the list as it stands then).
  if (call && call.side === side && (SHEET_CALLS as readonly string[]).includes(call.name)) {
    const method = (sidebar as unknown as Record<string, unknown>)[call.name];
    if (typeof method === 'function') requestAnimationFrame(() => (method as (...a: unknown[]) => unknown).apply(sidebar, call.args));
  }
  const root = patch[SHEET_ROOT_KEY];
  if (root) applyRoot(root);
  const waits = SHEET_WAITING_KEY in patch;
  if (waits) waiting = patch[SHEET_WAITING_KEY] ? new Set(patch[SHEET_WAITING_KEY]) : null;
  delete patch[SHEET_ROOT_KEY];
  delete patch[SHEET_WAITING_KEY];
  // Of the tabs and spaces, what changed; a page that has none of them yet has asked for everything.
  const change = patch[SHEET_STATE_KEY];
  delete patch[SHEET_STATE_KEY];
  if (change && store.state.snapshot) patch.snapshot = changedState(store.state.snapshot, change);
  if (full || Object.keys(patch).length > 0) store.update(patch);
  if (waits) sidebar.waitsChanged();
});
// Whether a field of the sheet (its search, a rename) has this page's focus, told to main: typing in it keeps the sheet
// out while its window has the keyboard, which main reads from macOS (main/sheet-window.ts). A press on a row does not:
// having the keyboard is not typing.
const EDITABLE = 'input, textarea, [contenteditable="true"], [contenteditable=""]';
let fieldFocused = false;
const tellField = (): void => {
  const el = document.activeElement;
  const focused = el instanceof HTMLElement && el.matches(EDITABLE);
  if (focused === fieldFocused) return;
  fieldFocused = focused;
  void api.invoke('sheet:field', { focused }).catch(() => undefined);
};
document.addEventListener('focusin', tellField);
// After the focus has moved: during `focusout` the field is still the active element.
document.addEventListener('focusout', () => setTimeout(tellField, 0));

// Out again: the mark of the row in front is placed for the list as it stands now.
api.on('sheet:shown', ({ shown }) => {
  appEl.classList.toggle('sheet-out', shown);
  if (shown) {
    sidebar.placeMark();
    askSettings();
  }
});

void api.invoke('sheet:ready').catch(() => undefined);
