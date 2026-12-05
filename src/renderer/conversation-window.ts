// A conversation in a window of its own (main/conversation-window.ts). The same component as the main window's
// (components/conversation.ts), fed with the same events: the conversation of one tab, drawn over the whole window.
// What it hands elsewhere (its review, its harness, its agent's page) opens in the main window, which comes to the
// front; a link opens as a tab there. Its title follows the tab's; when the tab is closed, main closes this window.

import './styles/app.css';
// First of all: the keys of an open composition are the input method's, before any field hears of them.
import './lib/composing.ts';
import type { Settings } from '../shared/ipc.ts';
import { ConversationHost } from './components/conversation.ts';
import { api } from './lib/api.ts';
import { h } from './lib/dom.ts';
import { markPlatform } from './lib/platform.ts';
import { followScheme } from './lib/scheme.ts';
import { Threads } from './lib/threads.ts';
import { Store } from './store.ts';

markPlatform();
followScheme();

const itemId = decodeURIComponent(window.location.hash.slice(1));
const store = new Store();
const titleEl = h('span', { class: 'cvwin-title' });
const head = h('header', { class: 'cvwin-head' }, titleEl);
const body = h('div', { class: 'cvwin-body' });
const parking = h('div', { class: 'cvwin-parking', hidden: true });
const toastEl = h('div', { class: 'toast cvwin-toast', hidden: true, attrs: { role: 'status' } });
document.getElementById('cvwin')!.append(head, body, parking, toastEl);

let toastTimer: number | null = null;
function report(error: unknown): void {
  const message = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  toastEl.textContent = message;
  toastEl.hidden = false;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toastEl.hidden = true), 3500);
}
const run = (promise: Promise<unknown>): void => void promise.catch(report);

const conversations = new ConversationHost({
  parking,
  threads: new Threads(),
  store,
  report,
  solo: true,
  openLink: (url) => run(api.invoke('item:create', { kind: 'web', url })),
  reviewTurn: (id, threadId, turnId) => run(api.invoke('conversation:in-main', { itemId: id, what: 'turn', threadId, turnId })),
  harness: (id) => run(api.invoke('conversation:in-main', { itemId: id, what: 'harness' })),
  review: (id, threadId, turnId) => run(api.invoke('conversation:in-main', { itemId: id, what: 'review', threadId, turnId })),
  // Find stands over the conversation in its window: the field's own find (⌘F) is the page's; nothing of the main window's.
  find: () => undefined,
  agentSetup: (id) => run(api.invoke('conversation:in-main', { itemId: id, what: 'setup' })),
});

function looks(settings: Settings): void {
  conversations.setSendKey(settings.agentSendKey);
  conversations.setDictation(settings.dictation.trim() !== '');
}

let drawnTitle = '';
function draw(): void {
  const item = store.state.snapshot?.items[itemId];
  const agent = item?.kind === 'agent' ? item : null;
  if (agent === null) {
    conversations.sync([], new Map(), null);
    return;
  }
  if (agent.title !== drawnTitle) {
    drawnTitle = agent.title;
    titleEl.textContent = agent.title;
    document.title = agent.title;
  }
  conversations.sync([agent], new Map([[itemId, body]]), itemId);
}
store.subscribe(draw);

api.on('state:update', (snapshot) => store.update({ snapshot }));
api.on('tasks:update', (tasks) => store.update({ tasks }));
api.on('agents:update', (threads) => store.update({ threads }));
api.on('settings:changed', looks);
api.on('agent:usage', (list) => conversations.usageIs(list));
api.on('recording:update', ({ threadId, turnId, steps }) => conversations.filmsAre(threadId, turnId, steps));
api.on('agent:workflows', (list) => conversations.workflowsAre(list));
api.on('agent:secret-asks', ({ threadId, asks }) => {
  const id = conversations.itemOf(threadId);
  if (id) conversations.secretAsksAre(id, asks);
});
api.on('agent:behind', ({ threadId, processes }) => {
  const id = conversations.itemOf(threadId);
  if (id) conversations.behindIs(id, processes);
});

void Promise.all([api.invoke('state:get'), api.invoke('app:info'), api.invoke('settings:get'), api.invoke('task:list'), api.invoke('agent:list')])
  .then(([snapshot, info, settings, tasks, threads]) => {
    looks(settings);
    store.update({ snapshot, info, tasks, threads });
  })
  .catch(report);
void api.invoke('agent:usage').then((list) => conversations.usageIs(list), () => undefined);
void api.invoke('workflow:list').then((list) => conversations.workflowsAre(list), () => undefined);
