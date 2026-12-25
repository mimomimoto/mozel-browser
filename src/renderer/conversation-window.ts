// A conversation in its own window (main/conversation-window.ts): the main window's component (components/conversation.ts),
// fed the same events, drawn over the whole window. What it hands off (review, harness, agent page) opens in the main
// window, which comes to the front; a link opens as a tab there. Its title follows the tab's; main closes it with the tab.

import './styles/app.css';
// First: keys of an open composition belong to the input method, before any field sees them.
import './lib/composing.ts';
import type { Settings } from '../shared/ipc.ts';
import { ConversationHost } from './components/conversation.ts';
import { api } from './lib/api.ts';
import { markPlatform } from './lib/platform.ts';
import { followScheme } from './lib/scheme.ts';
import { Threads } from './lib/threads.ts';
import { ownWindow } from './own-window.ts';

markPlatform();
followScheme();

const { id: itemId, store, body, report, run, title, feed } = ownWindow();

const conversations = new ConversationHost({
  threads: new Threads(),
  store,
  report,
  solo: true,
  openLink: (url) => run(api.invoke('item:create', { kind: 'web', url })),
  reviewTurn: (id, threadId, turnId) => run(api.invoke('conversation:hand', { what: 'review', itemId: id, threadId, turnId })),
  // Find (⌘F) is this page's own; nothing of the main window's.
  find: () => undefined,
});

function looks(settings: Settings): void {
  conversations.setSendKey(settings.agentSendKey);
}

function draw(): void {
  const item = store.state.snapshot?.items[itemId];
  const agent = item?.kind === 'agent' ? item : null;
  if (agent === null) {
    conversations.show(null, body);
    return;
  }
  title(agent.title);
  conversations.show({ id: itemId, threadId: agent.threadId, presetId: agent.presetId, page: null, front: true }, body);
  if (document.activeElement === null || document.activeElement === document.body) conversations.takeKeyboard();
}
store.subscribe(draw);
document.addEventListener('visibilitychange', () => conversations.onScreen(document.visibilityState === 'visible'));

/** Marked unread here: it stays so until this window was left. */
let keptUnread = false;
/** Looked at in its own window, the conversation counts as seen, as on the main window's stage. */
function see(): void {
  const item = store.state.snapshot?.items[itemId];
  if (item?.kind !== 'agent' || keptUnread || !document.hasFocus()) return;
  if (store.state.threads.some((thread) => thread.id === item.threadId && thread.unseen)) api.invoke('agent:seen', { threadId: item.threadId }).catch(() => undefined);
}
store.subscribe(see);
window.addEventListener('focus', see);
window.addEventListener('blur', () => (keptUnread = false));
api.on('agent:kept-unread', ({ threadId }) => {
  if (conversations.drawn?.threadId === threadId) keptUnread = true;
});

api.on('settings:changed', looks);
api.on('agent:attach', (handed) => conversations.attached(handed));
api.on('agent:drafted', ({ threadId, text }) => conversations.drafted(threadId, text));
api.on('agent:kept-sign-ins', (list) => store.update({ keptSignIns: list }));
api.on('recording:update', ({ threadId, turnId, steps }) => conversations.filmsAre(threadId, turnId, steps));

// The keys of the conversation in front (the Agents menu), while this window is.
api.on('ui:command', ({ command }) => {
  const what = (['allow', 'deny', 'turn-back', 'turn-on', 'model'] as const).find((one) => command === `agent-${one}`);
  if (what && !conversations.keyCommand(what) && (what === 'allow' || what === 'deny')) report(new Error('Nothing waits for an answer here'));
});

void Promise.all([feed.start(), api.invoke('app:info'), api.invoke('settings:get'), api.invoke('task:list'), api.invoke('agent:list')])
  .then(([snapshot, info, settings, tasks, threads]) => {
    looks(settings);
    store.update({ snapshot, info, tasks, threads });
  })
  .catch(report);
void api.invoke('agent:kept-sign-ins').then((list) => store.update({ keptSignIns: list }), () => undefined);
