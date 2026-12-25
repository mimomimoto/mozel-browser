// The links to the hosts of conversations: T3 Code and Orca (main/t3/link.ts, main/orca/link.ts), and Orca's bots.
// A conversation is its host's and is held in Mozel's own view; which of them stand in Mozel is the user's list
// (main/app/host-list.ts), kept here in step with what the hosts say of them.

import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeStorage, app, powerMonitor } from 'electron';
import type { AgentItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import type { Notifier } from '../notify.ts';
import { gitRoot } from '../git.ts';
import type { TaskManager } from '../tasks.ts';
import type { Task } from '../../shared/tasks.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import { driverOf, type ThreadSummary } from '../../shared/agent.ts';
import type { KeptSignIns } from '../kept-sign-ins.ts';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { KeptList } from '../kept-list.ts';
import { T3Link } from '../t3/link.ts';
import { OrcaLink } from '../orca/link.ts';
import { OrcaBots } from '../orca/bots.ts';
import { BotColours } from '../orca/bot-colours.ts';
import { withLines } from '../orca/bots-ipc.ts';
import type { OrcaBotsView } from '../../shared/orca-bots.ts';
import { OrcaCredentialStore } from '../orca/credential.ts';
import { T3Side } from '../t3/side.ts';
import type { T3Branch } from '../t3/branch.ts';
import { CredentialStore } from '../t3/auth.ts';
import { T3_THREAD_PREFIX } from '../../shared/t3-wire.ts';
import { NO_HOST_WORDS, type AgentHostRegistry } from '../agent-hosts.ts';
import { HOST_INFO } from '../../shared/agent-hosts.ts';
import { withMozelAbout } from '../../shared/host-context.ts';
import { clipsToT3, clipsOf } from '../../shared/context-clip.ts';
import { HELPER_TAG } from '../mozel-ai.ts';
import { attentionNote, type AttentionWhy } from '../../shared/notify-words.ts';
import type { T3Start } from './types.ts';
import { sealsNow } from './sealing.ts';
import type { ListTeller } from './list-teller.ts';
import type { HostDrafts } from '../host-drafts.ts';
import { createHostList } from './host-list.ts';

/** What the links need from bootstrap. */
interface HostLinkDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly lists: ListTeller;
  readonly hosts: AgentHostRegistry;
  readonly hostSummary: (threadId: string) => ThreadSummary | undefined;
  readonly refreshT3Marks: () => Promise<void>;
  /** The user's list of what stands in Mozel (main/kept-list.ts). */
  readonly kept: KeptList;
  readonly keptSignIns: KeptSignIns;
  readonly wipeSignIns: (threadId: string) => Promise<void>;
  readonly onRight: (threadId: string) => boolean;
  readonly scratchDir: string;
  readonly orcaScratchDir: string;
  readonly threadWatched: (threadId: string) => boolean;
  readonly threadShown: (threadId: string) => boolean;
  readonly hostDrafts: HostDrafts;
  readonly t3Tasks: () => Task[];
  readonly allSummaries: (list: ThreadSummary[]) => ThreadSummary[];
  readonly agents: KeptThreads;
  readonly tasks: TaskManager;
  readonly notifier: Notifier;
  /** A host's conversation came to rest (seen by the user or not). */
  readonly runEnded: (threadId: string, failed: boolean) => void;
  launchInT3: (_input: T3Start) => Promise<string>;
  t3TaskSoon: (_threadId: string) => Promise<Task>;
  readonly t3Branch: T3Branch | null;
  readonly archiveAreaSoon: () => void;
  readonly closeItem: (itemId: string) => void;
}

/** One of the lists an earlier build kept in the profile beside its rows; empty without it. */
function earlier(file: string, read: (raw: unknown) => unknown): Set<string> {
  try {
    const list = read(JSON.parse(readFileSync(file, 'utf8')) as unknown);
    return new Set(Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string') : []);
  } catch {
    return new Set();
  }
}

/** A bot another bot proposed is made at the host a moment after its card is answered. */
const BOT_MADE_MS = 30_000;
/** The rows are told a moment after a change, with what else changed meanwhile, and at the latest after this. */
const LISTS_SOON_MS = 30;
const LISTS_REST_MAX_MS = 500;

/**
 * Makes the links and the user's list of what stands here of the hosts; binds how a conversation is started in a host
 * (`launchInT3`, `t3TaskSoon`).
 */
export function createHostLinks(deps: HostLinkDeps) {
  const {
    userData, settings, state, send, lists, hosts, hostSummary, refreshT3Marks, kept, keptSignIns, wipeSignIns, onRight, scratchDir,
    orcaScratchDir, threadWatched, threadShown, hostDrafts, t3Tasks, allSummaries, agents, tasks, notifier,
  } = deps;
  let t3SyncTimer: NodeJS.Timeout | null = null;
  const list = createHostList({
    state,
    send,
    hosts,
    kept,
    before: () => ({ placed: earlier(path.join(userData, 't3-projects.json'), (raw) => (raw as { placed?: unknown } | null)?.placed), hidden: earlier(path.join(userData, 'archive-hidden.json'), (raw) => raw) }),
    closeItem: (itemId) => deps.closeItem(itemId),
    botsNow: () => orcaBots?.view() ?? null,
    changed: () => {
      t3Changed();
      if (orcaBots) sendBots(orcaBots.view(), true);
    },
  });
  /** The projects that stand under each host, as the window was last told them on the cards. */
  let hostProjectsSaid = '';
  /** When the next conversation put to sleep wakes: its line is told again then. */
  let wakeTimer: NodeJS.Timeout | null = null;
  /** The lists are not made again before this: however many agents work, it takes a twentieth of main's time at most. */
  let listsRestUntil = 0;
  const t3Changed = (): void => {
    if (t3SyncTimer) return;
    t3SyncTimer = setTimeout(() => {
      t3SyncTimer = null;
      const began = performance.now();
      list.sync();
      const projectsSaid = JSON.stringify(hosts.cards().map((card) => [card.hostId, card.roots]));
      if (projectsSaid !== hostProjectsSaid) {
        hostProjectsSaid = projectsSaid;
        send('hosts:update', hosts.cards());
      }
      deps.archiveAreaSoon();
      void refreshT3Marks().catch((error: unknown) => console.warn('[t3] a project’s picture could not be read:', error instanceof Error ? error.message : error));
      lists.threads(allSummaries(agents.list()));
      lists.tasks([...tasks.list(), ...t3Tasks()]);
      if (wakeTimer) clearTimeout(wakeTimer);
      const wakes = kept.nextWake();
      wakeTimer = wakes === null ? null : setTimeout(t3Changed, Math.min(wakes - Date.now() + 50, 2 ** 31 - 1));
      wakeTimer?.unref?.();
      const ended = performance.now();
      listsRestUntil = ended + Math.min(LISTS_REST_MAX_MS, (ended - began) * 20);
    }, Math.max(LISTS_SOON_MS, listsRestUntil - performance.now()));
  };
  // Mozel's side store beside T3's threads (main/t3/side.ts): rows keyed by T3's ids, following its shell.
  const t3Side = new T3Side(path.join(userData, 't3-side'));
  // The link to T3 Code, made once the window's state and the tabs are.
  const t3 = new T3Link({
    heard: (line, before) => {
      t3Side.heard(line, before);
      deps.t3Branch?.heard(line, before);
    },
    removed: (threadId, title) => {
      t3Side.removed(threadId, title);
      // Deleted for good in T3's own clients: its row goes, and its kept sign-ins with it.
      list.gone(`${T3_THREAD_PREFIX}${threadId}`);
      if (keptSignIns.partitionOf(`${T3_THREAD_PREFIX}${threadId}`) !== null) void wipeSignIns(`${T3_THREAD_PREFIX}${threadId}`);
    },
    projectRemoved: (projectId) => t3Side.projectRemoved(projectId),
    shown: threadShown,
    here: (threadId) => list.standing().has(threadId),
    drafts: hostDrafts,
    snapshot: (lines) => {
      t3Side.reconcile(lines);
    },
    // The user's own T3 Code (its desktop app or its server). MOZEL_T3_HOME exists for tests: it points Mozel at a
    // stand-in's home, so a suite never reads the user's own T3 record or pairs with their server.
    home: () => process.env['MOZEL_T3_HOME'] || path.join(os.homedir(), '.t3'),
    credentials: new CredentialStore(path.join(userData, 't3-link.json'), { available: () => sealsNow(), seal: (plain) => safeStorage.encryptString(plain).toString('base64'), open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')) }),
    // Node's own fetch, to 127.0.0.1 only (the link refuses any other address: shared/t3-wire.ts).
    fetch: (url, init) => fetch(url, init),
    socket: (url) => new WebSocket(url),
    label: 'Mozel',
    version: app.getVersion(),
    stateChanged: () => {
      send('hosts:update', hosts.cards());
      t3Changed();
    },
    listChanged: t3Changed,
    event: (threadId, seq, event) => send('agent:event', { threadId, seq, event }),
    attention: (threadId, title, why) => tellAttention(threadId, title, why),
  });
  hosts.add(t3);
  // The link to Orca (main/orca/link.ts): the same window, rows and intercept through the registry. Its bots
  // (main/orca/bots.ts) hear Orca's client events and the link's connection through it.
  let orcaBots: OrcaBots | null = null;
  const orca = new OrcaLink({
    // Orca's own data folder on this Mac (its runtime record says whether it runs and where its socket is).
    dataDir: () => path.join(app.getPath('appData'), 'orca'),
    credentials: new OrcaCredentialStore(path.join(userData, 'orca-link.json'), { available: () => sealsNow(), seal: (plain) => safeStorage.encryptString(plain).toString('base64'), open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')) }),
    socket: (url) => new WebSocket(url),
    label: 'Mozel',
    version: app.getVersion(),
    stateChanged: () => {
      send('hosts:update', hosts.cards());
      t3Changed();
    },
    listChanged: () => {
      t3Changed();
      // A bot's chat changed (it works, it asks): its row says so; sent when what the rows read changed.
      if (orcaBots) sendBots(orcaBots.view());
    },
    event: (threadId, seq, event) => send('agent:event', { threadId, seq, event }),
    attention: (threadId, title, why) => tellAttention(threadId, title, why),
    clientEvent: (event) => orcaBots?.notice(event),
    connection: (on) => (on ? orcaBots?.connectedNow() : orcaBots?.lost()),
    // A quick chat on Orca: its project is a folder of Mozel's profile, added to Orca once as "Mozel Quick Chats".
    scratchDir: () => orcaScratchDir,
    // A bot's card answered from Mozel: the bots are read again, and with them what became of the card.
    botsChanged: () => {
      botMadeUntil = Date.now() + BOT_MADE_MS;
      void orcaBots?.refresh();
    },
    shown: threadShown,
    titled: (threadId) => state.findAgentItem(threadId)?.title ?? null,
    drafts: hostDrafts,
  });
  /** The bots that were there at the last reading, and until when a new one is taken for one that a card of the user's made. */
  let botsKnown: Set<string> | null = null;
  let botMadeUntil = 0;
  /** Bots and teams are taken in as projects are: at first those an earlier build showed, then those made or chosen here. */
  const takeBots = (view: OrcaBotsView): void => {
    if (!view.on) return;
    if (!kept.begun('bots')) {
      if ([...earlier(path.join(userData, 't3-projects.json'), (raw) => (raw as { placed?: unknown } | null)?.placed)].some((key) => key.startsWith('orca:'))) {
        for (const bot of view.bots) kept.addBot(`bot:${bot.id}`);
        for (const group of view.groups) kept.addBot(`group:${group.id}`);
      }
      kept.begin('bots');
    }
    const known = botsKnown;
    if (known && Date.now() < botMadeUntil) for (const bot of view.bots) if (!known.has(bot.id)) kept.addBot(`bot:${bot.id}`);
    botsKnown = new Set(view.bots.map((bot) => bot.id));
  };
  /** Orca's bots as they stand here: those taken in, and beside them, marked, the others of a team that was (its faces and names). */
  const botsHere = (view: OrcaBotsView): OrcaBotsView => {
    const groups = view.groups.filter((group) => kept.hasBot(`group:${group.id}`));
    const members = new Set(groups.flatMap((group) => group.botIds));
    return { ...view, groups, bots: view.bots.flatMap((bot) => (kept.hasBot(`bot:${bot.id}`) ? [bot] : members.has(bot.id) ? [{ ...bot, guest: true as const }] : [])) };
  };
  /** The bots' view with their chats' lines, to the window: always when the bots changed, else only when a line did. */
  let botLinesSaid = '';
  function sendBots(view: OrcaBotsView, always = false): void {
    const out = withLines(botsHere(view), orca);
    const said = JSON.stringify(out.lines ?? []);
    if (!always && said === botLinesSaid) return;
    botLinesSaid = said;
    send('orca-bots:update', out);
  }
  hosts.add(orca);
  orcaBots = new OrcaBots({
    call: (method, params, timeoutMs) => orca.call(method, params, timeoutMs),
    connected: () => orca.state().kind === 'connected',
    changed: (view) => {
      orca.setBotSessions(view.on ? (orcaBots?.sessions() ?? null) : null);
      // The cards the bots left in their chats are told again as they stand now.
      orca.setBots(view.bots);
      takeBots(view);
      sendBots(view, true);
      // Which chats the bots hold changed (a Home Chat begun anew, Orca closed the one before): the rows follow.
      t3Changed();
    },
    pageChanged: (botId, kinds) => send('orca-bots:changed', { botId, kinds }),
    worktrees: () => orca.worktreeChoices(),
    projects: () => orca.projectList().filter((project) => project.id !== orca.scratchProject()?.id).map((project) => ({ id: project.id, name: project.title })),
    colours: new BotColours(path.join(userData, 'orca-bot-colours.json')),
  });
  const bots = orcaBots;
  /** The words of what T3 refused, where the user is. */
  const t3Said = (error: unknown): void => send('toast', { message: error instanceof Error ? error.message : String(error) });
  /**
   * A conversation's new name goes to its host, whose word the name is; one it did not take (it is away) is said, and the
   * row has the host's name again. False for a conversation of no host.
   */
  const renameT3 = (threadId: string, title: string): boolean => {
    const host = hosts.of(threadId);
    if (!host) return false;
    const before = host.line(threadId)?.title ?? state.findAgentItem(threadId)?.title;
    void host.rename(threadId, title).catch((error: unknown) => {
      t3Said(error);
      const tab = state.findAgentItem(threadId);
      if (tab && before !== undefined && tab.title === title) state.updateItem<AgentItem>(tab.id, { title: before });
    });
    return true;
  };
  /** T3's Mark unread: unread in T3 and here; the row calls until it is opened again (as Mozel's own does). */
  const markUnreadT3 = (threadId: string): void => {
    void hosts.of(threadId)
      ?.markUnread(threadId)
      .then(() => send('agent:kept-unread', { threadId }))
      .catch(t3Said);
  };
  /** Put to sleep until a time, or woken (null), in Mozel alone: its mark does not call, and nothing is said of it, until then. */
  const sleep = (threadId: string, until: number | null): void => {
    kept.sleep(threadId, until);
    t3Changed();
  };
  /**
   * A host's conversation needs the user, or ended: said in plain words (shared/notify-words.ts), never for one the
   * user is looking at, and never for a helper's thread of the model for small jobs (a title, a summary).
   */
  const tellAttention = (threadId: string, title: string, why: AttentionWhy): void => {
    if (why !== 'request') deps.runEnded(threadId, why === 'failed');
    if (threadWatched(threadId) || kept.sleepsUntil(threadId) !== null) return;
    if (hosts.of(threadId)?.line(threadId)?.tags.includes(HELPER_TAG)) return;
    // Only for the right sidebar's own rows: a page's or a board's conversation tells nothing.
    if (!onRight(threadId)) return;
    const line = hostSummary(threadId);
    const note = attentionNote(why, { cwd: line?.cwd ?? '', presetId: line?.presetId ?? null, driver: line?.driver ?? null, ask: line?.ask?.kind ?? null, title: line?.title ?? title });
    notifier.onThread(threadId, note.title, note.body, why === 'request' ? 'asks' : why === 'failed' ? 'failed' : 'done');
  };
  deps.t3TaskSoon = async (threadId: string): Promise<Task> => {
    for (let tries = 0; tries < 100; tries += 1) {
      const task = t3Tasks().find((one) => one.threadId === threadId);
      if (task) return task;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('The host has not listed the thread yet');
  };
  deps.launchInT3 = async (input: T3Start): Promise<string> => {
    // The host that knows the folder as a project (an Orca repository, a T3 project), else the first that is on and connected.
    const known = input.cwd ? ((hosts.projectOfRoot(input.cwd) ?? hosts.projectOfRoot((await gitRoot(input.cwd)) ?? input.cwd))?.host ?? null) : null;
    // The host the user chose on the desk's chip, where one was: never another in its place.
    const chosen = input.agent ? hosts.get(input.agent.hostId) : input.host ? hosts.get(input.host) : null;
    if (input.agent && !chosen) throw new Error(`${input.agent.hostId} is not linked yet`);
    if (input.host && !chosen) throw new Error(`${input.host} is not linked yet`);
    // A project of one host's begins in that host: never on another host's agent, which would begin it elsewhere.
    if (input.host && input.agent && input.agent.hostId !== input.host) throw new Error(`This project is ${HOST_INFO[input.host].name}’s: choose one of ${HOST_INFO[input.host].name}’s agents`);
    const link = chosen ?? known ?? hosts.launcher();
    if (!link) throw new Error(NO_HOST_WORDS);
    const why = link.whyNot();
    if (why) throw new Error(why);
    const preset = input.presetId ? settings.presets().find((one) => one.id === input.presetId) : undefined;
    const driver = preset ? driverOf(preset) : null;
    const cwd = input.cwd ?? null;
    const quick = cwd === null || cwd === scratchDir || cwd.startsWith(scratchDir + path.sep);
    // The project as T3 knows it: the folder itself, or the repository it is in.
    const root = quick ? null : (link.projectOfRoot(cwd) ?? link.projectOfRoot((await gitRoot(cwd)) ?? cwd))?.root ?? null;
    if (!quick && root === null) throw new Error(`${link.name} does not know this project: add it in ${link.name} first`);
    const onTop = input.onTop ? link.line(input.onTop) : null;
    // A host that makes no worktree for a chat (Orca) is never asked for one it would quietly not make: its chat would
    // work in the project's own checkout, where another host's agent may be at work, while the user chose a worktree.
    if (!quick && (input.isolation === 'worktree' || onTop) && !link.capabilities().worktree) throw new Error(`${link.name} makes no worktree for a chat: choose “In the project”, or begin it in ${link.name} itself`);
    const workspace = onTop?.branch ? { type: 'worktree' as const, baseRef: onTop.branch } : input.isolation === 'worktree' && !quick ? { type: 'worktree' as const, baseRef: input.from ?? 'HEAD' } : undefined;
    // What a page or a board handed the card goes to T3 as its own context records, named by links after the words
    // (shared/context-clip.ts); every other host reads the blocks in the text. With no words of the user's the thread
    // is named after the first chip, not after a link.
    const clipped = link.id === 't3' ? clipsToT3(input.prompt) : { text: input.prompt, records: [] };
    const given = (input.context as { records?: unknown[] } | undefined)?.records ?? [];
    const context = clipped.records.length > 0 ? { version: 1, records: [...given, ...clipped.records] } : input.context;
    const unnamed = clipped.records.length > 0 && clipsOf(input.prompt).words.trim() === '' ? clipped.records[0]!.label.replace(/ \(\d+\/\d+\)$/, '') : null;
    // Every conversation Mozel begins is told, beside the words, that it runs in Mozel.
    const told = withMozelAbout(link.id, clipped.text, context);
    const threadId = await link.launch({
      ...(root !== null ? { root } : {}),
      text: told.text,
      ...(input.title ? { title: input.title } : unnamed ? { title: unnamed.slice(0, 80) } : {}),
      ...(input.agent ? { instanceId: input.agent.instanceId } : driver === 'claude' ? { instanceId: 'claudeAgent' } : driver === 'codex' ? { instanceId: 'codex' } : {}),
      ...(input.agent?.model ? { model: input.agent.model } : input.start?.model ? { model: input.start.model } : {}),
      ...(input.agent?.effort ? { effort: input.agent.effort } : {}),
      ...(input.start?.access ? { access: input.start.access } : {}),
      ...(input.start?.plan ? { plan: true } : {}),
      ...(workspace ? { workspace } : {}),
      ...(input.images && input.images.length > 0 ? { images: input.images } : {}),
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
      ...(told.context ? { context: told.context } : {}),
    });
    // Begun here, it stands here (a quick chat's own tab becomes it, `ownTab`).
    if (input.ownTab !== true) void list.takeIn(threadId, input.start?.behind !== true).then(t3Changed);
    return threadId;
  };
  t3.setEnabled(settings.get().t3);
  orca.setEnabled(settings.get().orca);
  powerMonitor.on('resume', () => hosts.wake());
  app.on('will-quit', () => hosts.shutdown());

  return { list, t3Changed, t3Side, t3, orca, bots, botsHere, markUnreadT3, sleep, renameT3 };
}
