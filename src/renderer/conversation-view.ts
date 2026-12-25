// One conversation on a window's stage: a page of its own, in a process of its own, that main lays over its pane
// (main/conversation-views.ts). It draws with the component a conversation's own window uses (components/conversation.ts).
// Main says which conversation it is, whether it is on screen and what is asked of it (shared/conversation-pane.ts);
// what it wants of the window around it (a review, Find, a toast) goes back the same way.

import './styles/app.css';
// First: keys of an open composition belong to the input method, before any field sees them.
import './lib/composing.ts';
import type { PictureType } from '../shared/agent.ts';
import type { ConversationAct, ConversationActs, FromConversation } from '../shared/conversation-pane.ts';
import type { Settings } from '../shared/ipc.ts';
import { StateFeed } from '../shared/state-patch.ts';
import type { ConversationMemo } from './components/conversation-instance.ts';
import { ConversationHost } from './components/conversation.ts';
import { api, errorWords } from './lib/api.ts';
import { setCodePalette } from './lib/code-colours.ts';
import { h } from './lib/dom.ts';
import { MaterialSurface } from './lib/material.ts';
import { IS_MAC, markPlatform } from './lib/platform.ts';
import { followScheme } from './lib/scheme.ts';
import { Threads } from './lib/threads.ts';
import { Store } from './store.ts';

markPlatform();
followScheme();

/** How long an act waits for what it is to show: the conversation comes on screen and is read meanwhile. */
const SHOW_TRIES = 40;
const SHOW_EVERY_MS = 50;
/** How often a conversation out of sight that holds something unsent says whether it still does. */
const BUSY_MS = 5_000;

const store = new Store();
const material = new MaterialSurface();
// The window's page draws the ground under this one; in here stands the pane's body, for its size and its colours.
const body = h('div', { class: 'pane-body' });
const pane = h('div', { class: 'pane', dataset: { kind: 'agent' } }, body);
document.body.append(pane);

const hand = (what: FromConversation): void => void api.invoke('conversation:hand', what).catch(() => undefined);
const report = (error: unknown): void => hand({ what: 'said', words: errorWords(error) });

const conversations = new ConversationHost({
  threads: new Threads(),
  store,
  report,
  openLink: (url) => void api.invoke('item:create', { kind: 'web', url }).catch(report),
  reviewTurn: (itemId, threadId, turnId) => hand({ what: 'review', itemId, threadId, turnId }),
  find: () => hand({ what: 'find' }),
  ...(IS_MAC ? { simulator: () => hand({ what: 'simulator' }) } : {}),
  saved: (name, id) => hand({ what: 'saved', name, id }),
});

// ----- what it is drawn from besides its own words -----------------------------------------------

const feed = new StateFeed(() => api.invoke('state:get'), (snapshot) => store.update({ snapshot }));
api.on('state:update', (change) => feed.take(change));
api.on('tasks:update', (tasks) => store.update({ tasks }));
api.on('agents:update', (threads) => store.update({ threads }));
api.on('agent:kept-sign-ins', (keptSignIns) => store.update({ keptSignIns }));
api.on('hosts:update', (hosts) => store.update({ hosts }));
api.on('orca-bots:update', (orcaBots) => store.update({ orcaBots }));

function looks(settings: Settings): void {
  conversations.setSendKey(settings.agentSendKey);
  material.set(settings.material);
  setCodePalette(settings.terminal.palette);
}
api.on('settings:changed', looks);

/** Reads all of it: when the page is given a conversation, and as it comes on screen again (out of sight it hears nothing). */
function catchUp(): void {
  const take = <T>(asked: Promise<T>, then: (value: T) => void): void => void asked.then(then, () => undefined);
  take(feed.start(), (snapshot) => store.update({ snapshot }));
  take(api.invoke('settings:get'), looks);
  take(api.invoke('task:list'), (tasks) => store.update({ tasks }));
  take(api.invoke('agent:list'), (threads) => store.update({ threads }));
  take(api.invoke('agent:kept-sign-ins'), (keptSignIns) => store.update({ keptSignIns }));
  take(api.invoke('hosts:state'), (hosts) => store.update({ hosts }));
  take(api.invoke('orca-bots:view'), (orcaBots) => store.update({ orcaBots }));
  if (store.state.info === null) take(api.invoke('app:info'), (info) => store.update({ info }));
}

// ----- which conversation, and whether it is on screen -------------------------------------------

let shown = false;
conversations.onScreen(false);
/** Fulfilled once the conversation given last is read: what is put into its field waits for the words kept for it. */
let read: Promise<void> = Promise.resolve();
let given = '';
let busyTimer = 0;

api.on('conversation:pane', ({ pane: next, memo, from }) => {
  pane.dataset['kind'] = next.page === null ? 'agent' : next.page.board ? 'board' : 'web';
  const first = given === '';
  conversations.show(next, body, memo as ConversationMemo | null, from);
  if (given !== next.threadId) {
    given = next.threadId;
    read = conversations.read();
  }
  if (first) catchUp();
});

/**
 * What the conversation would leave if its page were let go now, and whether it holds something that would be lost with
 * it. Told as it goes out of sight, after what was done to it there, and while it holds something.
 */
function keep(): void {
  window.clearTimeout(busyTimer);
  const memo = conversations.memo();
  if (!memo) return;
  const busy = conversations.busy();
  void api.invoke('conversation:keep', { memo, busy }).catch(() => undefined);
  if (busy) busyTimer = window.setTimeout(() => !shown && keep(), BUSY_MS);
}

const inUse = (focused: boolean): void => void document.documentElement.classList.toggle('window-away', !focused);
api.on('window:focus', ({ focused }) => inUse(focused));

api.on('conversation:shown', ({ on, focused }) => {
  inUse(focused);
  if (on === shown) return;
  shown = on;
  conversations.onScreen(on);
  if (on) {
    if (given !== '') catchUp();
    return;
  }
  void conversations.tellDraft();
  keep();
});
api.on('conversation:still', ({ width }) => conversations.still(width));
api.on('conversation:keyboard', () => conversations.takeKeyboard());

// ----- its own events ----------------------------------------------------------------------------

api.on('agent:attach', (handed) => conversations.attached(handed));
api.on('agent:drafted', ({ threadId, text }) => conversations.drafted(threadId, text));
api.on('recording:update', ({ threadId, turnId, steps }) => conversations.filmsAre(threadId, turnId, steps));

// ----- what is asked of it -----------------------------------------------------------------------

/** Asks again until it is done, or for some 2 s: the conversation is on its way to the screen, or being read. */
async function until(done: () => boolean): Promise<boolean> {
  for (let left = SHOW_TRIES; left > 0; left -= 1) {
    if (done()) return true;
    await new Promise((resolve) => setTimeout(resolve, SHOW_EVERY_MS));
  }
  return false;
}

const acts: { [K in ConversationAct]: (...args: Parameters<ConversationActs[K]>) => ReturnType<ConversationActs[K]> | Promise<ReturnType<ConversationActs[K]>> } = {
  insert: (text, focus) => conversations.insert(text, focus),
  attach: (mediaType, data) => conversations.attachTo(mediaType as PictureType, data),
  clip: (one) => conversations.clipTo(one),
  mark: (mark) => conversations.mark(mark),
  unmark: (n) => conversations.unmark(n),
  showTurn: (turnId) => until(() => conversations.showTurn(turnId)),
  showHelper: (title) => until(() => conversations.showHelper(title)),
  reveal: (entryId) => until(() => conversations.reveal(entryId)),
  find: (text, forward, next) => conversations.search(text, forward, next),
  endFind: () => conversations.clearSearch(),
  key: (what) => conversations.keyCommand(what),
  snooze: () => conversations.snoozeCustom(),
  starting: (words) => conversations.quickStarting(words),
  keepDraft: () => conversations.tellDraft(),
};
/** Done at once: they are about what is drawn, or main waits for them as it quits. */
const AT_ONCE: ReadonlySet<ConversationAct> = new Set(['find', 'endFind', 'key', 'starting', 'keepDraft']);

api.on('conversation:act', ({ call, act, args }) => {
  const run = (): unknown => (acts[act] as (...given: unknown[]) => unknown)(...args);
  void (AT_ONCE.has(act) ? Promise.resolve() : read)
    .then(run)
    .catch((error: unknown) => report(error))
    .then((value) => api.invoke('conversation:answer', { call, value }))
    .catch(() => undefined)
    .finally(() => !shown && keep());
});

void api.invoke('conversation:ready').catch(() => undefined);
