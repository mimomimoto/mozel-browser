// A page's own conversation (main/page-chat.ts) and a board's (main/board-chat.ts): made once the hosts and the tabs
// are, kept in step with the state, and what is kept of one when its tab goes.

import path from 'node:path';
import type { WebItem, BoardItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { PageChats } from '../page-chat.ts';
import { BoardChats } from '../board-chat.ts';
import type { TaskManager } from '../tasks.ts';
import { rmdir, readFile } from 'node:fs/promises';
import type { AgentEngine } from '../agent/engine.ts';
import type { AgentThread } from '../../shared/agent.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { ChromeWindow } from '../window-set.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { AgentHost } from '../../shared/agent-hosts.ts';
import type { MozelAi } from '../mozel-ai.ts';
import type { WindowParts } from './types.ts';
import type { PageMarks } from '../page-marks.ts';
import type { Door } from '../door.ts';

/** What the pages' and boards' conversations need from bootstrap. */
export interface PageChatDeps {
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly mozelAi: MozelAi;
  readonly hostThread: (threadId: string) => AgentThread | undefined;
  readonly hostFacts: (threadId: string) => AgentThread | undefined;
  readonly pageJpeg: (image: Electron.NativeImage) => string;
  readonly pageMarks: PageMarks;
  readonly tabs: TabManager;
  readonly scratchDir: string;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly door: Door;
  readonly t3Changed: () => void;
  readonly letConversationGo: (threadId: string) => void;
  pageChats: PageChats | null;
  boardChats: BoardChats | null;
  readonly keepBoards: (among?: ReadonlyArray<ChromeWindow<WindowParts>>) => Promise<number>;
}

/**
 * Makes the pages' and the boards' conversations (`deps.pageChats`, `deps.boardChats`) and starts them.
 */
export function wirePageChats(deps: PageChatDeps) {
  const {
    state, send, hosts, mozelAi, hostThread, hostFacts, pageJpeg, pageMarks, tabs, scratchDir, agents, tasks, door, t3Changed, letConversationGo,
  } = deps;
  /**
   * A page's or a board's conversation that said something, kept when its tab goes: settled in its host (T3's Settled
   * shelf); archived in a host that settles nothing (Orca's close: Orca keeps the chat). Either way it leaves the host's
   * list, so that no quick chat's row is left of it.
   */
  const keepInHost = (host: AgentHost, threadId: string): Promise<void> => (host.capabilities().settle ? host.settle(threadId, true) : host.archive(threadId));

  // ----- a page's own conversation (main/page-chat.ts) ---------------------------------------------------------------
  deps.pageChats = new PageChats({
    chats: () => state.webItems().filter((item) => item.pageChat).map((item) => ({ item, private: state.isPrivateItem(item.id) })),
    item: (itemId) => state.webItem(itemId),
    isPrivate: (itemId) => state.isPrivateItem(itemId),
    setChat: (itemId, chat) => state.updateItem<WebItem>(itemId, { pageChat: chat }),
    // A thread of T3's in its "No project", idle until the first question, on
    // the agent and model of Settings › Agents › Page questions, asking before it acts.
    make: async (title) => {
      // On Mozel's own AI for page questions (Settings › Agents): the chosen host's instance, model and effort.
      const { host: link, choice } = mozelAi.hostFor('page');
      const threadId = await link.launch({ text: '', title: title.slice(0, 80), instanceId: choice.instanceId, model: choice.model, effort: choice.effort, access: 'supervised', tags: ['mozel:page'] });
      // Until T3's list names it, the thread is nowhere to be read: waited for, so that the panel finds it at once.
      for (let tries = 0; tries < 100 && !link.line(threadId); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      return { threadId };
    },
    thread: (threadId) => (hosts.isHosted(threadId) ? (hostFacts(threadId) ?? hostThread(threadId)) : agents.thread(threadId)),
    contents: (itemId) => tabs.contentsFor(itemId) ?? null,
    picture: async (itemId) => {
      const contents = tabs.contentsFor(itemId);
      if (!contents || contents.isDestroyed()) return null;
      const image = await contents.capturePage().catch(() => null);
      return image && !image.isEmpty() ? { mediaType: 'image/jpeg', data: pageJpeg(image) } : null;
    },
    quiet: (threadId) => {
      const host = hosts.of(threadId);
      if (host) {
        void host.interrupt(threadId).catch(() => undefined);
        return;
      }
      const thread = agents.thread(threadId);
      if (!thread) return;
      for (const queued of thread.queue) agents.editQueued(threadId, queued.id, null);
      agents.interrupt(threadId);
    },
    // Gone for good: T3's Delete for a thread that asked nothing or stood in a private space.
    letGo: (threadId) => {
      const host = hosts.of(threadId);
      if (host) {
        void host.remove(threadId).catch((error: unknown) => console.warn(`[page-chat] a page conversation could not be deleted in ${host.name}:`, error instanceof Error ? error.message : error));
        return;
      }
      const folder = agents.thread(threadId)?.cwd;
      letConversationGo(threadId);
      if (folder && path.dirname(folder) === scratchDir) void rmdir(folder).catch(() => undefined);
    },
    // Settled in T3 (its Settled shelf keeps it; T3's own clients show it there) for one that asked something.
    keep: async (threadId) => {
      const host = hosts.of(threadId);
      if (host) {
        pageMarks.gone(threadId);
        await keepInHost(host, threadId).catch((error: unknown) => console.warn(`[page-chat] a page conversation could not be kept in ${host.name}:`, error instanceof Error ? error.message : error));
        return;
      }
      const thread = agents.thread(threadId);
      if (!thread) return;
      if (!tasks.ofThread(threadId)) await tasks.wrap({ presetId: thread.presetId, cwd: thread.cwd, title: thread.title, threadId, tabId: null, quick: true });
      pageMarks.gone(threadId);
      door.revoke(threadId);
      try {
        agents.settle(threadId);
      } catch (error) {
        console.warn('[page-chat] a page conversation could not be settled:', error);
      }
    },
    focus: (itemId, keys) => send('pagechat:focus', { itemId, keys }),
    report: (message) => send('toast', { message }),
    ended: () => t3Changed(),
  });
  state.on('change', () => deps.pageChats?.reconcile());
  deps.pageChats.startup();

  // ----- a board's own conversation (main/board-chat.ts) -------------------------------------------------------------
  // A thread of T3's in its "No project", as a page's, titled after the board (never untitled: T3
  // would name it with a run of its own), tagged mozel:board.
  deps.boardChats = new BoardChats({
    chats: () => state.listItems().filter((item): item is BoardItem => item.kind === 'board' && Boolean(item.boardChat)).map((item) => ({ item, private: state.isPrivateItem(item.id) })),
    item: (itemId) => {
      const item = state.getItem(itemId);
      return item?.kind === 'board' ? item : undefined;
    },
    isPrivate: (itemId) => state.isPrivateItem(itemId),
    setChat: (itemId, chat) => state.updateItem<BoardItem>(itemId, { boardChat: chat }),
    make: async (title) => {
      // On Mozel's own AI for boards (Settings › Agents): the chosen host's instance, model and effort.
      const { host: link, choice } = mozelAi.hostFor('boards');
      const threadId = await link.launch({ text: '', title: title.slice(0, 80), instanceId: choice.instanceId, model: choice.model, effort: choice.effort, access: 'supervised', tags: ['mozel:board'] });
      for (let tries = 0; tries < 100 && !link.line(threadId); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      return { threadId };
    },
    thread: (threadId) => (hosts.isHosted(threadId) ? (hostFacts(threadId) ?? hostThread(threadId)) : agents.thread(threadId)),
    hosted: (threadId) => hosts.isHosted(threadId),
    flush: () => deps.keepBoards().then(() => undefined),
    text: (item) => readFile(item.path, 'utf8').then((text) => text, () => null),
    quiet: (threadId) => {
      const host = hosts.of(threadId);
      if (host) void host.interrupt(threadId).catch(() => undefined);
      else if (agents.thread(threadId)) agents.interrupt(threadId);
    },
    letGo: (threadId) => {
      const host = hosts.of(threadId);
      if (host) void host.remove(threadId).catch((error: unknown) => console.warn(`[board-chat] a board conversation could not be deleted in ${host.name}:`, error instanceof Error ? error.message : error));
      else if (agents.thread(threadId)) letConversationGo(threadId);
    },
    keep: async (threadId) => {
      const host = hosts.of(threadId);
      if (host) await keepInHost(host, threadId).catch((error: unknown) => console.warn(`[board-chat] a board conversation could not be kept in ${host.name}:`, error instanceof Error ? error.message : error));
      else if (agents.thread(threadId)) agents.settle(threadId);
    },
    focus: (itemId, keys) => send('pagechat:focus', { itemId, keys }),
    ended: () => t3Changed(),
  });
  state.on('change', () => deps.boardChats?.reconcile());
  deps.boardChats.startup();
  /** Opens a page's conversation beside it; what stands in the way is said in a toast. */
  const openPageChat = async (itemId: string, keys: boolean): Promise<void> => {
    try {
      await deps.pageChats?.open(itemId, keys);
    } catch (error) {
      send('toast', { message: error instanceof Error ? error.message : String(error) });
    }
  };

  return { openPageChat };
}
