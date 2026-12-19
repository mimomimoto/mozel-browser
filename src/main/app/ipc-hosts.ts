// Conversations with agents, as the hosts hold them (T3 Code, Orca): what a call about a host's conversation becomes
// (the router's intercept), the hosts' own settings and pairing, Orca's bots, and the handlers of a conversation's
// list, view, sending, answers, queue, rewind and fork.

import path from 'node:path';
import { clipboard } from 'electron';
import type { AgentItem, EventChannel, EventPayloads, WebItem } from '../../shared/ipc.ts';
import type { IpcRouter } from '../ipc.ts';
import { destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import type { PageChats } from '../page-chat.ts';
import type { BoardChats } from '../board-chat.ts';
import type { TaskManager } from '../tasks.ts';
import { sharesFolder, type AgentEngine } from '../agent/engine.ts';
import { type AgentAccess, titleFromPrompt, type ThreadSummary } from '../../shared/agent.ts';
import type { PageRoots } from '../pages.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { TabManager } from '../tabs.ts';
import type { T3Link } from '../t3/link.ts';
import type { OrcaLink } from '../orca/link.ts';
import type { OrcaBots } from '../orca/bots.ts';
import { wireOrcaBots } from '../orca/bots-ipc.ts';
import type { T3Branch } from '../t3/branch.ts';
import type { OrcaBranch } from '../orca/branch.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { type AgentHost, type AgentHostId, HOST_INFO } from '../../shared/agent-hosts.ts';
import { MOZEL_CONTEXT, withHiddenContext } from '../../shared/host-context.ts';
import { clipsToT3 } from '../../shared/context-clip.ts';
import type { AppAsker } from './window-making.ts';

/** What these handlers need from bootstrap. */
export interface HostHandlerDeps {
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly asker: AppAsker;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly pageRoots: PageRoots;
  readonly frameRoots: PageRoots;
  readonly keepFrame: (host: AgentHost, threadId: string, id: string) => Promise<string>;
  readonly openInNewTab: (url: string, background: boolean, fromItemId?: string) => WebItem | null;
  readonly tabs: TabManager;
  readonly t3: T3Link;
  readonly t3Branch: T3Branch | null;
  readonly orcaBranch: OrcaBranch | null;
  readonly allSummaries: (list: ThreadSummary[]) => ThreadSummary[];
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly orca: OrcaLink;
  readonly bots: OrcaBots;
  readonly archiveT3: (itemId: string) => Promise<void>;
  readonly deleteT3: (itemId: string) => Promise<void>;
  readonly markUnreadT3: (threadId: string) => void;
  readonly showT3Thread: (threadId: string, front: boolean) => Promise<void>;
  readonly showBeside: (anchorId: string, newId: string) => void;
  readonly intoTray: (tabId: string, threadId: string) => void;
  readonly openUrl: (input: string, itemId: string | undefined, background: boolean) => string;
  readonly router: IpcRouter;
  readonly pageChats: PageChats | null;
  readonly boardChats: BoardChats | null;
}

/**
 * Registers the hosts' handlers and the intercept that hands a host's conversation to its adapter.
 */
export function registerHostHandlers(deps: HostHandlerDeps) {
  const {
    settings, state, send, hosts, asker, confirmed, pageRoots, frameRoots, keepFrame, openInNewTab, tabs, t3, t3Branch, orcaBranch, allSummaries,
    agents, tasks, orca, bots, archiveT3, deleteT3, markUnreadT3, showT3Thread, showBeside, intoTray, openUrl, router,
  } = deps;
  // A conversation held by a host (T3 Code: main/t3/link.ts) is answered by its adapter: what Mozel's conversation does
  // that the host has a command for goes to the host; what it reads and the host has nothing of (asides, secrets, the
  // programs behind) is empty; everything else says plainly that it is the host's to do. What only needs the
  // conversation's folder (a file named with @, a file opened, an export) goes through to its own handler.
  const hostCalls: Partial<Record<string, (host: AgentHost, request: Record<string, unknown>) => unknown>> = {
    'agent:view': (host, r) => host.view(r['threadId'] as string),
    'agent:send': async (host, r) => {
      const threadId = r['threadId'] as string;
      // A page's own conversation: the page goes with the first question as T3's SnapShot, the selection with any.
      const page = deps.pageChats ? await deps.pageChats.forT3(threadId) : null;
      // A board's own conversation: the board goes before the words the first time and when it changed.
      const board = !page && deps.boardChats ? await deps.boardChats.forT3(threadId) : null;
      const images = [...((r['images'] as Array<{ mediaType: string; data: string }> | undefined) ?? []), ...(page?.images ?? [])];
      // What Mozel tells the agent beside the words is not the user's: to T3 it rides as T3's own structured context
      // (the bubble shows the words alone, T3's a chip); a host without such context gets it before the words, and its
      // bubble takes it off (shared/host-context.ts `shownWords`).
      const words = r['text'] as string;
      // What a page, a board or a window handed the field as chips: to T3 its own records too, named by links after the
      // words; to any other host the delimited blocks in the text, as the conversation wrote them.
      const clipped = host.id === 't3' ? clipsToT3(words) : { text: words, records: [] };
      const told = page ? { kind: MOZEL_CONTEXT.page, ...page } : board ? { kind: MOZEL_CONTEXT.board, ...board } : null;
      const message = !told || told.before === '' ? { text: clipped.text, context: null } : host.id === 't3' ? withHiddenContext(clipped.text, told.kind, told.label, told.before.trimEnd()) : { text: `${told.before}${words}`, context: null };
      const records = [...(message.context?.records ?? []), ...clipped.records];
      const context = records.length > 0 ? { version: 1 as const, records } : null;
      return host.send(threadId, { text: message.text, ...(context ? { context } : {}), steer: r['steer'] === true, images, ...(r['fresh'] === true ? { fresh: true } : {}) });
    },
    'agent:interrupt': (host, r) => host.interrupt(r['threadId'] as string),
    // `/clear` where the host clears the context by a command of its own (Orca's `conversationCommand`), not with the next message.
    'agent:fresh': (host, r) => (host.conversationCommand ? host.conversationCommand(r['threadId'] as string, 'clear') : Promise.reject(new Error(`This conversation is held by ${host.name}: do this in ${host.name}`))),
    // Make It Shorter where the host compacts by a command of its own (Orca's `/compact`): the agent makes it shorter.
    'agent:compact': async (host, r) => {
      if (!host.conversationCommand) throw new Error(`This conversation is held by ${host.name}: do this in ${host.name}`);
      await host.conversationCommand(r['threadId'] as string, 'compact');
      return { way: 'agent' as const };
    },
    'agent:answer': (host, r) =>
      host.answer(r['threadId'] as string, {
        requestId: r['requestId'] as string,
        ...(r['choice'] ? { choice: r['choice'] as 'allow' | 'allow-session' | 'deny' } : {}),
        ...(r['reach'] ? { reach: r['reach'] as 'once' } : {}),
        ...(r['option'] ? { option: r['option'] as string } : {}),
        ...(typeof r['text'] === 'string' ? { text: r['text'] } : {}),
        // A bot's card: the proposed bot's name as the user left it, an import's parts left out.
        ...(typeof r['name'] === 'string' ? { name: r['name'] } : {}),
        ...(Array.isArray(r['leaveOut']) ? { leaveOut: r['leaveOut'] as number[] } : {}),
        ...(Array.isArray(r['answers']) ? { answers: Object.fromEntries((r['answers'] as Array<{ question: string; labels: string[] }>).map((answer) => [answer.question, answer.labels])) } : {}),
      }),
    'agent:configure': (host, r) => host.configure(r['threadId'] as string, { ...(r['model'] !== undefined ? { model: r['model'] as string | null } : {}), ...(r['effort'] !== undefined ? { effort: r['effort'] as string | null } : {}), ...(r['access'] ? { access: r['access'] as AgentAccess } : {}), ...(r['plan'] !== undefined ? { plan: r['plan'] as boolean } : {}), ...(typeof r['instance'] === 'string' ? { instance: r['instance'] } : {}) }),
    'agent:providers': (host, r) => host.providerChoices(r['threadId'] as string),
    'agent:plan-build': (host, r) => host.answer(r['threadId'] as string, { requestId: r['requestId'] as string, choice: 'allow' }),
    'agent:draft': (host, r) => host.draft(r['threadId'] as string, r['text'] as string),
    'agent:stash': (host, r) => host.draft(r['threadId'] as string, r['text'] as string, 'stash'),
    'agent:seen': (host, r) => host.seen(r['threadId'] as string),
    'agent:snooze': (host, r) => host.snooze(r['threadId'] as string, r['until'] as number | null),
    // Mozel's Branch off is T3's fork: the new thread's row comes when T3's list names it (in front, or beside its source).
    'agent:fork': async (host, r) => {
      const threadId = r['threadId'] as string;
      const source = state.findAgentItem(threadId);
      const beside = r['beside'] === true;
      const text = typeof r['text'] === 'string' && r['text'].trim() !== '' ? r['text'].trim() : '';
      const made = await host.fork(threadId, (r['turnId'] as string | null) ?? null, text ? titleFromPrompt(text) : undefined);
      await showT3Thread(made, !beside);
      const tab = state.findAgentItem(made);
      if (tab && source) {
        const folder = state.folderOf(source.id);
        if (folder && state.folderOf(tab.id) !== folder) state.addToGroup(tab.id, folder);
        if (beside) showBeside(source.id, tab.id);
      }
      if (text) void host.send(made, { text, steer: false }).catch((err: unknown) => send('toast', { message: `The branch could not be asked: ${err instanceof Error ? err.message : String(err)}` }));
      return { itemId: tab?.id ?? '' };
    },
    'agent:queue-edit': (host, r) => host.queued(r['threadId'] as string, r['id'] as string, { text: r['text'] as string | null }),
    'agent:queue-send': (host, r) => host.queued(r['threadId'] as string, r['id'] as string, 'steer'),
    'agent:turn-files': (host, r) => host.turnFiles(r['threadId'] as string, r['turnId'] as string),
    'agent:turn-diff': async (host, r) => ({ diff: await host.turnDiff(r['threadId'] as string, r['turnId'] as string, r['path'] as string) }),
    'agent:others': () => [],
    'agent:asides': () => [],
    'agent:secret-asks': () => [],
    'agent:behind': () => [],
    'agent:usage-ask': () => false,
    'agent:image': (host, r) => (host.image ? host.image(r['threadId'] as string, r['name'] as string) : null),
    'agent:limits': (host, r) => (host.limits ? host.limits(r['threadId'] as string) : null),
    // A page the agent showed (T3's html_render): its HTML from the host, kept in a folder of this run's own and opened
    // beside the conversation as a page with no network (main/pages.ts), in the conversation's folder of the sidebar.
    'agent:open-frame': async (host, r) => {
      const threadId = r['threadId'] as string;
      const id = r['id'] as string;
      const dir = await keepFrame(host, threadId, id);
      const address = pageRoots.address(dir, `${id}.html`);
      // Open in Mozel: a tab on the left, in the project's tray (made when the space has none); a page already open in
      // the space comes to the front instead of a second one.
      const active = state.getActiveSpace();
      const open = state.listItems().find((item) => item.kind === 'web' && item.url === address && state.spaceOfItem(item.id)?.id === active.id);
      if (open) {
        state.activateItem(open.id);
        return;
      }
      const opened = openInNewTab(address, false);
      if (!opened) return;
      intoTray(opened.id, threadId);
    },
    // The same page drawn in the conversation: its address on the chrome page's session (frames' folder only).
    'agent:frame-address': async (host, r) => {
      const threadId = r['threadId'] as string;
      const id = r['id'] as string;
      return { address: frameRoots.address(await keepFrame(host, threadId, id), `${id}.html`) };
    },
  };
  // What only needs the thread's folder goes through to its own handler (the pull requests of the repository among them).
  const t3Through = new Set(['agent:find-files', 'agent:open-file', 'agent:open-page', 'agent:export', 'agent:pulls', 'agent:shell', 'agent:open-in', 'agent:picture']);
  router.setIntercept((channel, request) => {
    // The review's calls for a thread of T3's go to its branch panel first (main/t3/branch.ts).
    const branchTaken = t3Branch?.intercept(channel, request) ?? orcaBranch?.intercept(channel, request);
    if (branchTaken) return branchTaken;
    const threadId = request && typeof request === 'object' ? (request as Record<string, unknown>)['threadId'] : undefined;
    // Only a conversation's own calls: the other parts that name a conversation (the score, the commit threads, a
    // recording) answer for one they do not know as they do for any.
    if (typeof threadId !== 'string' || t3Through.has(channel) || !channel.startsWith('agent:')) return null;
    const host = hosts.of(threadId);
    if (!host) return null;
    // A tab lent to a T3 thread's or an Orca chat's agent is Mozel's to lend and take back.
    // So is whether its tabs keep their sign-ins.
    if ((host.id === 't3' || host.id === 'orca') && (channel === 'agent:lend-menu' || channel === 'agent:take-back' || channel === 'agent:keep-sign-ins')) return null;
    const call = hostCalls[channel];
    if (!call) {
      console.warn(`[hosts] ${channel} is not for a conversation of ${host.name}'s`);
      return { value: Promise.reject(new Error(`This conversation is held by ${host.name}: do this in ${host.name}`)) };
    }
    try {
      return { value: Promise.resolve(call(host, request as Record<string, unknown>)) };
    } catch (error) {
      return { value: Promise.reject(error instanceof Error ? error : new Error(String(error))) };
    }
  });
  /** A host by its id, for Settings' presses; one Mozel knows of but has no adapter for says so. */
  const hostOf = (hostId: AgentHostId): AgentHost => {
    const host = hosts.get(hostId);
    if (!host) throw new Error(`${HOST_INFO[hostId].name} is not linked yet`);
    return host;
  };
  /** The setting that holds each linked host's switch (Settings › Agents); a host without one is not linked yet. */
  const hostSetting: Partial<Record<AgentHostId, 't3' | 'orca'>> = { t3: 't3', orca: 'orca' };
  const enableHost = async (hostId: AgentHostId, on: boolean): Promise<void> => {
    const key = hostSetting[hostId];
    if (!key) throw new Error(`${HOST_INFO[hostId].name} is not linked yet`);
    if (settings.get()[key] === on) return;
    const next = await settings.update({ [key]: on });
    hosts.get(hostId)?.setEnabled(on);
    send('settings:changed', next);
    send('hosts:update', hosts.cards());
  };
  // Paired is on: the setting follows (Settings › Agents shows it on).
  const pairHost = async (host: AgentHost, link: string): Promise<void> => {
    await host.pairWith(link);
    await enableHost(host.id, true);
  };
  // The one-press pairing, on the user's press only (T3 Code's own `t3` command makes the code).
  const pairHostQuickly = async (host: AgentHost): Promise<void> => {
    if (!host.pairQuickly || !host.pairingWords().quick) throw new Error(`${host.name} cannot be paired on one press on this Mac: paste a code from it`);
    await host.pairQuickly();
    await enableHost(host.id, true);
  };
  // The host itself, for the agents' own settings: its desktop app where it is installed, else its page on this machine.
  const openHost = async (host: AgentHost): Promise<void> => {
    const opened = await host.openApp();
    const origin = host.state().origin;
    if (!opened && origin) openUrl(origin, undefined, false);
    else if (!opened) send('toast', { message: `${host.name} is not installed on this Mac` });
    host.wake();
  };
  router.handle('hosts:state', () => hosts.cards());
  router.handle('hosts:catalog', () => hosts.catalogs());
  router.handle('hosts:enable', ({ hostId, on }) => enableHost(hostId, on));
  router.handle('hosts:pair', ({ hostId, link }) => pairHost(hostOf(hostId), link));
  router.handle('hosts:pair-quick', ({ hostId }) => pairHostQuickly(hostOf(hostId)));
  router.handle('hosts:forget', ({ hostId }) => hostOf(hostId).forget());
  router.handle('hosts:retry', ({ hostId }) => hostOf(hostId).wake());
  router.handle('hosts:open', ({ hostId }) => openHost(hostOf(hostId)));
  // Orca's bots: a bot's chat is a conversation tab of its own, under its bot on the right.
  wireOrcaBots({
    router,
    bots,
    link: orca,
    showConversation: (threadId, title) => {
      const item = state.findAgentItem(threadId) ?? state.createAgentItem({ threadId, title, presetId: orca.id, cwd: '' });
      state.showHere(item.id);
      // No `show-stage` from here: the window that asked steps its page aside itself, at the press or when the chat comes.
      // Sent when Orca's answer came, it would hide a page the user opened meanwhile, such as New Bot Team.
      tabs.focusActive();
      return item.id;
    },
    insert: (threadId, text) => send('agent:insert', { threadId, text }),
    ask: async (question) => (await asker.ask(question, { at: 'window' }))?.action ?? null,
    openOrca: () => openHost(orca),
  });
  router.handle('t3:state', () => t3.state());
  router.handle('t3:pair', ({ link }) => pairHost(t3, link));
  router.handle('t3:forget', () => t3.forget());
  router.handle('t3:retry', () => t3.wake());
  router.handle('t3:snooze-times', () => t3.snoozeTimes());
  // T3's row actions from the conversation's More menu: each is the same as the row menu's.
  router.handle('t3:thread', async ({ itemId, action }) => {
    const item = state.getItem(itemId);
    const host = item?.kind === 'agent' ? hosts.of(item.threadId) : null;
    if (item?.kind !== 'agent' || !host) throw new Error('Not a conversation of a host’s');
    const line = host.line(item.threadId);
    if (!line) throw new Error(`${host.name} does not list this conversation`);
    if (action === 'archive') return archiveT3(itemId);
    if (action === 'delete') return deleteT3(itemId);
    if (action === 'mark-unread') return markUnreadT3(item.threadId);
    if (action === 'auto-settle-on' || action === 'auto-settle-off') return host.autoSettle(item.threadId, action === 'auto-settle-on');
    if (action === 'make-project') {
      // T3's own: the thread re-homed into a project of its own under T3's folder; its row follows T3's list.
      if (!host.isScratch(item.threadId)) throw new Error('It is a project’s thread already');
      const projectId = await host.createFromThread(item.threadId);
      const project = host.projectList().find((one) => one.id === projectId);
      send('toast', { message: project ? `“${item.title}” is a project of ${host.name}’s now: ${project.title}` : 'Project created' });
      return;
    }
    if (action === 'copy-path') return clipboard.writeText(line.worktreePath ?? host.projectList().find((project) => project.id === line.projectId)?.root ?? '');
    if (action === 'copy-branch') return clipboard.writeText(line.branch ?? '');
    return clipboard.writeText(line.id);
  });
  router.handle('t3:open', () => openHost(t3));
  // A secret an agent asked for through T3: from the chrome page (the router checked the sender) straight to T3's own
  // answer, for a card that waits in that conversation only (docs/SECURITY.md "Secrets an agent asks for"). Nothing is
  // kept or logged here: the request object is dropped when the call ends.
  router.handle('t3:secret-answer', ({ threadId, requestId, values }) => {
    if (!t3 || hosts.of(threadId)?.id !== 't3') throw new Error('That request is no longer open');
    return t3.answerSecret(threadId, requestId, values);
  });
  router.handle('agent:list', () => allSummaries(agents.list()));
  router.handle('agent:view', ({ threadId }) => agents.view(threadId));
  router.handle('agent:send', ({ threadId, text, images, steer, after }) => agents.send(threadId, { text, images: images ?? [], steer: steer === true, ...(after !== undefined ? { after } : {}) }));
  router.handle('agent:interrupt', ({ threadId }) => agents.interrupt(threadId));
  router.handle('agent:leave-undo', ({ leaveId }) => agents.undoLeave(leaveId));
  router.handle('approvals:forget', ({ leaveId }) => agents.undoLeave(leaveId));
  router.handle('agent:answer', async ({ threadId, requestId, choice, reach, option, text, answers, access, pictures, files }) => {
    // What came with a question's answer: kept where the agent may read it, and named in the answer's words.
    const attached = answers && ((pictures?.length ?? 0) > 0 || (files?.length ?? 0) > 0) ? await agents.keepAnswerFiles(threadId, pictures ?? [], files ?? []) : [];
    const told = attached.length === 0 ? '' : `\n\nWith this answer, files the user attached (saved where you can read them):\n${attached.map((file) => `- ${file}`).join('\n')}`;
    return agents.answer(threadId, {
      requestId,
      ...(choice ? { choice } : {}),
      ...(reach ? { reach } : {}),
      ...(option ? { option } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(answers ? { answers: Object.fromEntries(answers.map((answer) => [answer.question, answer.labels.map((label) => `${label}${told}`)])) } : {}),
      ...(access ? { access } : {}),
    });
  });
  router.handle('agent:configure', ({ threadId, model, effort, access, plan, mode }) =>
    agents.configure(threadId, { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}), ...(access ? { access } : {}), ...(plan !== undefined ? { plan } : {}), ...(mode !== undefined ? { mode } : {}) }),
  );
  router.handle('agent:queue-edit', ({ threadId, id: queuedId, text }) => agents.editQueued(threadId, queuedId, text));
  router.handle('agent:queue-send', ({ threadId, id: queuedId }) => agents.sendQueued(threadId, queuedId));
  router.handle('agent:rewind', async ({ threadId, turnId, files: withFiles }) => {
    const thread = agents.thread(threadId);
    if (!thread) return { ok: false, message: 'Unknown conversation', text: '' };
    // Putting files back undoes what anyone did there since: asked first, in the words of what is lost.
    if (withFiles) {
      const where = tasks.ofThread(threadId)?.branch ? 'this task’s worktree' : path.basename(thread.cwd);
      // Whoever else works in the folder loses what they changed since as well: they are named (a branch of this
      // conversation, another task in the same checkout), and one that is at work is stopped first.
      const beside = agents.sharing(threadId);
      const busy = beside.find((other) => other.status === 'starting' || other.status === 'working' || other.status === 'waiting');
      if (busy) return { ok: false, message: `“${busy.title}” is at work in the same folder: stop it before the files go back`, text: '' };
      const others = [
        ...beside.map((other) => other.title),
        ...tasks
          .list()
          .filter((task) => task.threadId === null && task.sessionId !== null && sharesFolder(task.folder, thread.cwd))
          .map((task) => task.title),
      ].map((title) => `“${title}”`);
      const also = others.length === 0 ? '' : ` ${others.slice(0, 3).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''} ${others.length === 1 ? 'works' : 'work'} in the same folder: what ${others.length === 1 ? 'it' : 'they'} changed since is undone as well.`;
      const yes = await confirmed(destroyQuestion({ icon: 'trash', title: 'Take the files back too?', detail: `Every file in ${where} goes back to how it was before this message. What changed since, by the agent or by you, is undone.${also}`, deed: 'Take Back' }), { at: 'window' });
      if (!yes) return { ok: false, message: '', text: '' };
    }
    const had = thread.turns.length;
    const went = await agents.rewind(threadId, turnId, withFiles);
    if (!went.ok) return went;
    // What went is put aside (the engine keeps it for a week): said where nothing else is, and the score reads it anew.
    send('score:update', { threadId });
    const gone = had - (agents.thread(threadId)?.turns.length ?? had);
    const aside = gone === 1 ? 'That turn is put aside for a week: “More” brings it back' : `${gone} turns are put aside for a week: “More” brings them back`;
    return went.message === '' && gone > 0 ? { ...went, message: aside } : went;
  });
  router.handle('agent:fork', async ({ threadId, turnId, text, beside }) => {
    const source = state.findAgentItem(threadId);
    // Named after what it is asked; a branch that is asked nothing yet says whose branch it is, first (a name is cut at its end).
    const asked = text && text.trim() !== '' ? titleFromPrompt(text) : '';
    const branch = agents.fork(threadId, turnId, asked);
    // A tab of its own where the one it came from stands: in front, or (a conversation on the side) next to it,
    // so that both are read at once. A task in the same folder, on no branch of its own.
    const tab = state.createAgentItem({ threadId: branch.id, title: branch.title, presetId: branch.presetId, cwd: branch.cwd }, beside && source ? { background: true } : {});
    // It stands under the conversation it came from.
    state.updateItem<AgentItem>(tab.id, { of: threadId });
    const folder = source ? state.folderOf(source.id) : null;
    if (folder) state.addToGroup(tab.id, folder);
    if (beside && source) showBeside(source.id, tab.id);
    await tasks.wrap({ presetId: branch.presetId, cwd: branch.cwd, title: branch.title, threadId: branch.id, tabId: tab.id });
    // What it is asked first, if anything: sent at once, as the branch's own first message.
    if (text && text.trim() !== '') void agents.send(branch.id, { text }).catch((err: unknown) => send('toast', { message: `The branch could not be asked: ${err instanceof Error ? err.message : String(err)}` }));
    return { itemId: tab.id };
  });

}
