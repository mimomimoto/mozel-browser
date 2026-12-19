// IPC handlers around a page and what goes from it to a conversation: dictation, a conversation settled or handed
// over, a page's marks and the send picker, a page's and a board's own conversation, sharing a page; and the door's
// state.

import path from 'node:path';
import { ShareMenu, type BaseWindow, type MenuItemConstructorOptions } from 'electron';
import type { PickerAction } from '../../shared/ipc.ts';
import { PAGE_ELEMENT_WORLD } from '../../shared/page-element.ts';
import type { SendPicker } from '../send-picker.ts';
import type { PageMarks } from '../page-marks.ts';
import { Dictation } from '../dictation.ts';
import type { IpcRouter } from '../ipc.ts';
import type { About } from '../../shared/ask.ts';
import type { PageChats } from '../page-chat.ts';
import type { BoardChats } from '../board-chat.ts';
import type { TaskManager } from '../tasks.ts';
import type { Door } from '../door.ts';
import { figureOf } from '../../shared/tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { findProgram, agentEnvironment } from '../agent/shell-env.ts';
import { summaryOf, driverOf } from '../../shared/agent.ts';
import type { SideWindows } from '../conversation-window.ts';
import { mayUseDevice } from '../system-access.ts';
import type { SystemKind } from '../../shared/system-access.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { WindowSet } from '../window-set.ts';
import type { ProjectSection } from '../../shared/project-sections.ts';
import type { MozelAi } from '../mozel-ai.ts';
import type { WindowParts } from './types.ts';

/** What these handlers need from bootstrap. */
export interface PageHandlerDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly uiScale: () => number;
  readonly state: AppState;
  readonly windows: WindowSet<WindowParts>;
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
  readonly sideWindows: SideWindows;
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly door: Door;
  readonly settleItem: (itemId: string) => boolean;
  readonly settledOf: (root: string, section?: ProjectSection) => Array<{ threadId: string; taskId: string; title: string; at: number }>;
  readonly bringBack: (threadId: string, groupId?: string) => Promise<string | null>;
  readonly settledMenu: (root: string, groupId?: string, section?: ProjectSection) => MenuItemConstructorOptions[];
  readonly router: IpcRouter;
  readonly popupAt: (template: MenuItemConstructorOptions[], x: number, y: number, closed?: () => void) => void;
  mayListen: (contents: Electron.WebContents | null) => boolean;
  readonly pageChats: PageChats | null;
  readonly boardChats: BoardChats | null;
}

/**
 * Makes the dictation and registers these handlers.
 */
export function registerPageHandlers(deps: PageHandlerDeps) {
  const {
    userData, settings, uiScale, state, windows, mozelAi, inWindow, systemRefused, agentTarget, pageMarks, chromeTones, rightRows, sendPicker,
    openPicker, openBoardPicker, tabs, sideWindows, agents, tasks, door, settleItem, settledOf, bringBack, settledMenu, router, popupAt,
  } = deps;
  // Dictation: what the user says is written down by a program of theirs, on this machine (shared/voice.ts).
  const dictation = new Dictation({ command: () => settings.get().dictation, dir: path.join(userData, 'dictation'), find: findProgram, environment: agentEnvironment });
  /** The page that began the dictation (a window's own page, or a conversation in a window of its own): only it may listen. */
  let dictationPage: number | null = null;
  deps.mayListen = (contents) => dictation.listening && contents !== null && contents.id === dictationPage;
  void dictation.tidy();
  router.handle('voice:begin', async (_request, { sender }) => {
    // Only a conversation's field begins one: the main window's page, or a conversation in a window of its own.
    const own = windows.ofContents(sender)?.win.webContents === sender || sideWindows.windowOf(sender) !== null;
    if (!own) throw new Error('Rejected: not a conversation’s page');
    const leave = await dictation.begin();
    if (!leave.ok) return leave;
    // macOS's own leave for the microphone, asked the first time and waited for: a recording begun before it would be silent.
    if (!(await mayUseDevice('microphone'))) {
      dictation.end();
      systemRefused('microphone', { at: 'window' });
      return { ok: false, message: '' };
    }
    dictationPage = sender.id;
    return leave;
  });
  router.handle('voice:end', () => dictation.end());
  // A page of Mozel's heard that macOS keeps something from it (the windows of other apps): the card that says where to allow it.
  router.handle('system:refused', ({ kind }) => systemRefused(kind, { at: 'window' }));
  router.handle('voice:write', async ({ wav }) => ({ text: await dictation.write(Buffer.from(wav, 'base64')) }));
  router.handle('agent:settle', ({ itemId }) => ({ ok: settleItem(itemId) }));
  router.handle('agent:unsettle', ({ threadId, groupId }) => void bringBack(threadId, groupId));
  // Quick chats archived as pages are (History › Archived lists them with the pages; a press brings one back).
  router.handle('archive:chats', () =>
    tasks.list().flatMap((task) => {
      const thread = task.threadId ? agents.thread(task.threadId) : undefined;
      if (!thread || thread.settled === null || !tasks.isQuick(task)) return [];
      return [{ threadId: thread.id, taskId: task.id, title: thread.title, lastSaid: summaryOf(thread).lastSaid.replace(/\s+/g, ' ').slice(0, 160), team: figureOf(task, tasks.list()).team, archivedAt: thread.settled }];
    }),
  );
  // Mozel's own engine has no host's providers to move to (its other agents are `agent:others`, a hand-over).
  router.handle('agent:providers', () => ({ offered: [], why: null }));
  router.handle('agent:others', async ({ threadId }) => {
    const own = agents.thread(threadId)?.presetId;
    // Only an agent whose program is on this machine: one handed a conversation must be able to answer it.
    const candidates = settings.presets().filter((preset) => preset.kind === 'agent' && preset.id !== own && driverOf(preset) !== null);
    const found = await Promise.all(candidates.map(async (preset) => ((await findProgram(preset.command)) ? preset : null)));
    return found.filter((preset): preset is NonNullable<typeof preset> => preset !== null).map((preset) => ({ presetId: preset.id, name: preset.name }));
  });
  router.handle('agent:hand-over', ({ threadId, presetId }) => {
    agents.handOver(threadId, presetId);
    state.setAgentPreset(threadId, presetId);
    const task = tasks.ofThread(threadId);
    if (task) tasks.setPreset(task.id, presetId);
  });
  router.handle('agent:goal', ({ threadId, text, what }) => {
    if (text !== undefined) agents.setGoal(threadId, text);
    else if (what !== undefined) agents.goal(threadId, what);
  });
  router.handle('group:settled-menu', ({ groupId, x, y }) => {
    const group = state.getActiveSpace().groups.find((candidate) => candidate.id === groupId);
    if (group?.root != null && settledOf(group.root).length > 0) popupAt(settledMenu(group.root, groupId), x, y);
  });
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
  // Who answers: Mozel's own AI for page questions: the provider as its host names it, the model's id and name.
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
