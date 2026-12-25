// IPC handlers around a page and what goes from it to a conversation: a conversation settled or handed
// over, a page's marks and the send picker, a page's and a board's own conversation, sharing a page; and the door's
// state.

import { ShareMenu, type BaseWindow } from 'electron';
import type { PickerAction } from '../../shared/ipc.ts';
import { PAGE_ELEMENT_WORLD } from '../../shared/page-element.ts';
import type { SendPicker } from '../send-picker.ts';
import type { PageMarks } from '../page-marks.ts';
import type { IpcRouter } from '../ipc.ts';
import type { About } from '../../shared/ask.ts';
import type { PageChats } from '../page-chat.ts';
import type { BoardChats } from '../board-chat.ts';
import type { TaskManager } from '../tasks.ts';
import type { Door } from '../door.ts';
import { figureOf } from '../../shared/tasks.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { summaryOf } from '../../shared/agent.ts';
import type { SystemKind } from '../../shared/system-access.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { MozelAi } from '../mozel-ai.ts';
import type { KeptList } from '../kept-list.ts';

/** What these handlers need from bootstrap. */
interface PageHandlerDeps {
  readonly uiScale: () => number;
  readonly state: AppState;
  readonly mozelAi: MozelAi;
  readonly inWindow: () => { window?: BaseWindow; callback?: () => void };
  readonly systemRefused: (kind: SystemKind, about: About) => void;
  readonly agentTarget: (itemId: string) => { threadId: string; title: string } | null;
  readonly pageMarks: PageMarks;
  readonly chromeTones: Map<number, Map<string, number>>;
  readonly rightRows: Map<number, Set<string>>;
  readonly sendPicker: SendPicker;
  readonly openPicker: (itemId: string, at: { x: number; y: number; align: "start" | "end" }, how: { origin: "bar" | "page"; keys: boolean; want: PickerAction; selection: string; element: { x: number; y: number } | null }) => void;
  readonly openBoardPicker: (itemId: string, at: { x: number; y: number }, keys: boolean) => void;
  readonly tabs: TabManager;
  readonly agents: KeptThreads;
  readonly tasks: TaskManager;
  readonly kept: KeptList;
  readonly door: Door;
  readonly settleItem: (itemId: string) => boolean;
  readonly bringBack: (threadId: string, groupId?: string) => Promise<string | null>;
  readonly router: IpcRouter;
  readonly pageChats: PageChats | null;
  readonly boardChats: BoardChats | null;
}

/**
 * Registers these handlers.
 */
export function registerPageHandlers(deps: PageHandlerDeps) {
  const {
    uiScale, state, mozelAi, inWindow, systemRefused, agentTarget, pageMarks, chromeTones, rightRows, sendPicker,
    openPicker, openBoardPicker, tabs, agents, tasks, kept, door, settleItem, bringBack, router,
  } = deps;
  // A page of Mozel's heard that macOS keeps something from it (the windows of other apps): the card that says where to allow it.
  router.handle('system:refused', ({ kind }) => systemRefused(kind, { at: 'window' }));
  router.handle('agent:settle', ({ itemId }) => ({ ok: settleItem(itemId) }));
  router.handle('agent:unsettle', ({ threadId, groupId }) => void bringBack(threadId, groupId));
  // Quick chats archived as pages are (History › Archived lists them with the pages; a press brings one back).
  router.handle('archive:chats', () => [
    ...tasks.list().flatMap((task) => {
      const thread = task.threadId ? agents.thread(task.threadId) : undefined;
      if (!thread || thread.settled === null || !tasks.isQuick(task)) return [];
      return [{ threadId: thread.id, taskId: task.id, title: thread.title, lastSaid: summaryOf(thread).lastSaid.replace(/\s+/g, ' ').slice(0, 160), team: figureOf(task, tasks.list()).team, archivedAt: thread.settled }];
    }),
    // A host's, archived in Mozel, of no project.
    ...kept.archived().flatMap((row) => (row.root !== null ? [] : [{ threadId: row.threadId, taskId: row.threadId, title: row.title, lastSaid: row.lastSaid.slice(0, 160), team: 0, archivedAt: row.at, host: row.hostId }])),
  ]);
  // (A conversation of no host has no provider to move to, and goes on nowhere.)
  router.handle('agent:providers', () => ({ offered: [], why: null }));
  router.handle('marks:state', () => pageMarks.view());
  router.handle('marks:toggle', ({ itemId }) => pageMarks.toggle(itemId, agentTarget(itemId)));
  // The marks a chrome window's agents wear, for the picker it opens: the window's own, forgotten with it.
  router.handle('agent:tones', ({ tones }, { sender }) => {
    if (!chromeTones.has(sender.id)) sender.once('destroyed', () => chromeTones.delete(sender.id));
    chromeTones.set(sender.id, new Map(tones.map((one) => [one.threadId, one.tone])));
  });
  // The Agent button of a page's bar: the send picker under the button (main/send-picker.ts), its right edge at the
  // button's. What is selected is asked of the page in a world of its own, with a limit on the wait: a page that does
  // not answer leaves the picker without the selection, not without a picker.
  router.handle('page:agent-menu', async ({ itemId, x, y, keys }) => {
    const page = state.getItem(itemId);
    const contents = tabs.contentsFor(itemId);
    if (page?.kind !== 'web' || page.url === '') return;
    const asked = contents && !contents.isDestroyed()
      ? contents.executeJavaScriptInIsolatedWorld(PAGE_ELEMENT_WORLD, [{ code: 'String(globalThis.getSelection?.() ?? "")' }]).then((value: unknown) => (typeof value === 'string' ? value.trim() : ''), () => '')
      : Promise.resolve('');
    const selection = await Promise.race([asked, new Promise<string>((resolve) => setTimeout(() => resolve(''), 400))]);
    openPicker(itemId, { x: x * uiScale(), y: y * uiScale(), align: 'end' }, { origin: 'bar', keys: keys === true, want: 'address', selection, element: null });
  });
  // The send picker's own (main/send-picker.ts): only its view may say these, and only what it was offered.
  router.handle('picker:ready', (_request, { sender }) => sendPicker.markReady(sender));
  router.handle('picker:send', (request, { sender }) => sendPicker.sendFrom(sender, request));
  router.handle('picker:start', ({ id }, { sender }) => sendPicker.startFrom(sender, id));
  router.handle('picker:chat', ({ id, keys }, { sender }) => sendPicker.chatFrom(sender, id, keys === true));
  // The rows each window's right sidebar lists: the picker names those conversations and no others.
  router.handle('picker:rows', ({ threadIds }, { sender }) => void rightRows.set(sender.id, new Set(threadIds)));
  // A page's own conversation (main/page-chat.ts, made with the menus below): its panel opened (the conversation made
  // the first time) or put away, and who answers, for Settings' row.
  router.handle('pagechat:open', async ({ itemId, keys }) => {
    if (!deps.pageChats) throw new Error('Not ready yet');
    return deps.pageChats.open(itemId, keys === true);
  });
  router.handle('pagechat:close', ({ itemId }) => deps.pageChats?.close(itemId));
  // Who answers, the model for small jobs: the provider as its host names it, the model's id and name.
  router.handle('pagechat:agent', () => {
    const choice = mozelAi.choice('page');
    const words = mozelAi.words('page').split(' · ');
    return { presetId: `${choice.hostId}:${choice.instanceId}`, agent: words[0] ?? choice.instanceId, model: mozelAi.modelIdOf('page'), modelName: words[1] ?? (choice.model ?? 'its default model') };
  });
  router.handle('picker:close', ({ id }, { sender }) => sendPicker.closeFrom(sender, id));
  // A board's own conversation (main/board-chat.ts): its panel opened or put away; its send picker.
  router.handle('boardchat:open', async ({ itemId, keys }) => {
    if (!deps.boardChats) throw new Error('Not ready yet');
    return deps.boardChats.open(itemId, keys === true);
  });
  router.handle('boardchat:close', ({ itemId }) => deps.boardChats?.close(itemId));
  router.handle('boardchat:drawn', ({ itemId, turnId }) => deps.boardChats?.drawn(itemId, turnId));
  router.handle('board:send-menu', ({ itemId, x, y, keys }) => openBoardPicker(itemId, { x: x * uiScale(), y: y * uiScale() }, keys === true));
  // The system's share menu for the page's address (macOS): the address is the item's own, read here.
  router.handle('page:share', ({ itemId, x, y }) => {
    const page = state.getItem(itemId);
    const url = page?.kind === 'web' ? page.url : '';
    if (process.platform !== 'darwin' || !/^https?:\/\//i.test(url)) return { shared: null };
    new ShareMenu({ urls: [url] }).popup({ ...inWindow(), x: Math.round(x * uiScale()), y: Math.round(y * uiScale()) });
    return { shared: url };
  });
  router.handle('marks:drop', ({ threadId, n }) => pageMarks.drop(threadId, n));
  router.handle('marks:deepen', ({ threadId, n }) => pageMarks.deepen(threadId, n));
  router.handle('marks:take', ({ threadId }) => pageMarks.take(threadId));
  router.handle('marks:look', ({ threadId, n }) => pageMarks.look(threadId, n));
  router.handle('marks:design', ({ threadId, n, prop, value, text }) => {
    if (prop !== undefined) return pageMarks.design(threadId, n, { prop, value: value ?? '' });
    if (text !== undefined) return pageMarks.design(threadId, n, { text });
    throw new Error('Nothing to change');
  });
  router.handle('door:state', () => door.view());

}
