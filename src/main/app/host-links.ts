// The links to the hosts of conversations: T3 Code and Orca (main/t3/link.ts, main/orca/link.ts), and Orca's bots.
// T3's threads stand in the sidebar as conversations do, in their projects' folders; the conversation is T3's and is
// held in Mozel's own view. Its rows follow T3's list: a thread made, renamed, settled, archived or deleted in T3's
// own clients shows here at once, and closing a row here settles it there.

import os from 'node:os';
import path from 'node:path';
import { safeStorage, app, powerMonitor } from 'electron';
import type { AgentItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import type { PageChats } from '../page-chat.ts';
import type { BoardChats } from '../board-chat.ts';
import type { Notifier } from '../notify.ts';
import { gitRoot } from '../git.ts';
import type { TaskManager } from '../tasks.ts';
import type { Task } from '../../shared/tasks.ts';
import type { AgentEngine } from '../agent/engine.ts';
import { driverOf, type ThreadSummary } from '../../shared/agent.ts';
import type { KeptSignIns } from '../kept-sign-ins.ts';
import type { SettingsStore } from '../settings.ts';
import { QUICK_CHATS, type AppState } from '../state.ts';
import { writeJsonFileAtomic, readJsonFile } from '../store.ts';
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
import { type AgentHost, HOST_INFO } from '../../shared/agent-hosts.ts';
import { withMozelAbout } from '../../shared/host-context.ts';
import { clipsToT3, clipsOf } from '../../shared/context-clip.ts';
import { isHelperThread, HELPER_TAG } from '../mozel-ai.ts';
import { attentionNote } from '../../shared/notify-words.ts';
import type { T3Start } from './types.ts';
import { sealsNow } from './sealing.ts';

/** What the links need from bootstrap. */
export interface HostLinkDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly hostSummary: (threadId: string) => ThreadSummary | undefined;
  readonly refreshT3Marks: () => Promise<void>;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly keptSignIns: KeptSignIns;
  readonly wipeSignIns: (threadId: string) => Promise<void>;
  readonly onRight: (threadId: string) => boolean;
  readonly keepAwake: (working: boolean) => void;
  readonly scratchDir: string;
  readonly orcaScratchDir: string;
  readonly threadWatched: (threadId: string) => boolean;
  readonly t3Tasks: () => Task[];
  readonly allSummaries: (list: ThreadSummary[]) => ThreadSummary[];
  readonly agents: AgentEngine;
  readonly tasks: TaskManager;
  readonly notifier: Notifier;
  readonly pageChats: PageChats | null;
  readonly boardChats: BoardChats | null;
  launchInT3: (_input: T3Start) => Promise<string>;
  t3TaskSoon: (_threadId: string) => Promise<Task>;
  readonly t3Branch: T3Branch | null;
  t3Placed: Set<string> | null;
  readonly archiveAreaSoon: () => void;
  readonly closeItem: (itemId: string) => void;
}

/**
 * Makes the links and keeps the sidebar's rows in step with the hosts' lists; binds how a conversation is started in a
 * host (`launchInT3`, `t3TaskSoon`).
 */
export function createHostLinks(deps: HostLinkDeps) {
  const {
    userData, settings, state, send, hosts, hostSummary, refreshT3Marks, confirmed, keptSignIns, wipeSignIns, onRight, keepAwake, scratchDir,
    orcaScratchDir, threadWatched, t3Tasks, allSummaries, agents, tasks, notifier,
  } = deps;
  /** Threads Mozel settled a moment ago: not brought back by a list that has not heard of it yet. */
  const t3Settling = new Map<string, number>();
  /** T3's projects already given a folder in this profile (by T3's id), read before the link's first list is drawn. */
  const t3ProjectsFile = path.join(userData, 't3-projects.json');
  let t3SyncTimer: NodeJS.Timeout | null = null;
  const syncT3Items = (): void => {
    for (const host of hosts.all()) syncHostItems(host);
  };
  /**
   * New quick chats whose first message a host is beginning (their empty tabs' ids). A host lists the thread before it
   * answers the launch, so meanwhile a host's line of a new quick chat makes no tab of its own: the empty tab becomes that
   * chat's tab once the host has named its thread.
   */
  const quickBeginning = new Set<string>();
  /** A host's key in the placed set: T3's projects are written bare, another host's with its id. */
  const placedKey = (host: AgentHost, projectId: string): string => (host.id === 't3' ? projectId : `${host.id}:${projectId}`);
  const syncHostItems = (host: AgentHost): void => {
    const connected = host.state().kind === 'connected';
    const off = !host.on;
    const lines = host.threads();
    // (A helper's thread of Mozel's own AI, tagged so, is no row: it is read and archived by itself, main/mozel-ai.ts.)
    // A page's or a board's own conversation, while its page or board is there, is that page's panel on the right and
    // no tab of its own on the left; once its page or board is gone it is a quick chat again.
    const panelThreads = new Set<string>();
    for (const item of Object.values(state.snapshot().items)) {
      const chat = item.kind === 'web' ? item.pageChat : item.kind === 'board' ? item.boardChat : null;
      if (chat?.threadId) panelThreads.add(chat.threadId.replace(/^t3-/, ''));
    }
    // One whose page or board went a moment ago is still its until it has been kept or let go (a run at work is given
    // seconds to stop first): no row stands for it meanwhile, and none after, unless keeping it failed.
    const ofPanel = (line: { threadId: string }): boolean => panelThreads.has(line.threadId.replace(/^t3-/, '')) || deps.pageChats?.ending(line.threadId) === true || deps.boardChats?.ending(line.threadId) === true;
    // (By its tag, or by the title Mozel gave it where the tag is lost or the host keeps none.)
    const shown = new Map(lines.filter((line) => line.settled === null && !isHelperThread(line, line.title) && !ofPanel(line)).map((line) => [line.threadId, line]));
    // A conversation deleted in the host itself (its own clients too): its kept sign-ins go with it.
    for (const line of lines) if (line.deleted && keptSignIns.partitionOf(line.threadId) !== null) void wipeSignIns(line.threadId);
    const now = Date.now();
    // A row settled, archived or deleted here waits for T3's list to say so (then the wait ends), or for 8 s.
    for (const [threadId, at] of t3Settling) {
      const line = host.line(threadId);
      if (now - at > 8_000 || !line || line.settled !== null || line.archived || line.deleted) t3Settling.delete(threadId);
    }
    for (const item of state.listItems()) {
      if (item.kind !== 'agent' || hosts.of(item.threadId) !== host) continue;
      const line = shown.get(item.threadId);
      // Off, T3's threads are not shown; while T3 is away its rows stay as they were (they come back to life with it).
      if (off || (connected && ((!line && !host.holdsElsewhere?.(item.threadId)) || t3Settling.has(item.threadId)))) state.closeItem(item.id);
      else if (line && item.title !== line.title) state.updateItem<AgentItem>(item.id, { title: line.title });
      // Pinned in T3 (its Pin thread), pinned here; unpinned there, unpinned here: T3's list is the truth, except while a
      // pin made here waits for T3's word (`t3Pinning`): T3's list that says what was asked ends the wait; one that still
      // says the old word is left until the wait is over, then followed.
      // (A host that has no pins Mozel can set, Orca, leaves a conversation's pin to Mozel.)
      if (line && !off && connected && host.capabilities().pin) {
        const asked = t3Pinning.get(item.threadId);
        if (asked && (asked.pinned === line.pinned || now - asked.at > PIN_WAIT_MS)) t3Pinning.delete(item.threadId);
        if (!t3Pinning.has(item.threadId) && item.pinned !== line.pinned) state.pinItem(item.id, line.pinned);
      }
    }
    if (off || !connected) return;
    const scratch = host.scratchProject();
    // A project's name as T3 has it, on its folder in every space (a rename in T3 shows at once); T3's "No project" keeps
    // the Quick chats folder's name. A folder that is a project of two hosts takes the name of the first of them alone
    // (each host's section shows its own name): two hosts that name it differently do not rename it in turn.
    const namer = (root: string): AgentHost | undefined => hosts.all().find((one) => one.on && one.state().kind === 'connected' && one.projectList().some((project) => project.root === root && !project.archived && project.id !== one.scratchProject()?.id));
    for (const project of host.projectList().filter((one) => one.id !== scratch?.id && !one.archived && namer(one.root) === host))
      for (const space of state.listSpaces())
        for (const group of space.groups) if (group.root === project.root && group.name !== project.title.trim().slice(0, 80)) state.renameGroup(group.id, project.title.trim().slice(0, 80));
    // Every T3 project gets a folder, as in T3's own list, also a project without threads, so a conversation can be begun in
    // it from Mozel. A folder is given once per project: one the user took out stays away until a thread of it is shown (the
    // right sidebar's Archived lists it, and Unarchive gives the folder back). An archived project is dropped from that set,
    // so when it comes back, from Mozel or from the host's clients, it gets its folder again.
    if (deps.t3Placed) {
      let placed = false;
      for (const project of host.archivedProjects?.() ?? []) if (deps.t3Placed.delete(placedKey(host, project.id))) placed = true;
      for (const project of host.projectList()) {
        if (project.archived || deps.t3Placed.has(placedKey(host, project.id)) || project.id === scratch?.id) continue;
        deps.t3Placed.add(placedKey(host, project.id));
        placed = true;
        state.sharedProjectGroup(project.root, project.title.trim().slice(0, 80));
      }
      if (placed) void writeJsonFileAtomic(t3ProjectsFile, { placed: [...deps.t3Placed] }).catch((error: unknown) => console.warn('[t3] the projects given a folder could not be kept:', error instanceof Error ? error.message : error));
    }
    for (const line of shown.values()) {
      if (t3Settling.has(line.threadId) || !line.project) continue;
      const name = line.project.id === scratch?.id ? QUICK_CHATS : line.project.title;
      const had = state.findAgentItem(line.threadId);
      // A thread of T3's "No project" is a quick chat: a tab among the left sidebar's, in no folder, as a page is. One
      // an older build kept in a Quick chats folder leaves it.
      if (line.project.id === scratch?.id) {
        if (had) {
          if (!had.quick) state.updateItem<AgentItem>(had.id, { quick: true });
          const folder = state.folderOf(had.id);
          if (folder !== null) {
            state.removeFromGroup(had.id);
            // An older Quick chats folder, left empty, goes with its last chat.
            const group = state.listSpaces().flatMap((space) => space.groups).find((one) => one.id === folder);
            if (group?.name === QUICK_CHATS && state.groupMembers(folder).length === 0) state.ungroup(folder);
          }
          continue;
        }
        // One a new chat's empty tab is being begun as: that tab becomes it (`beginChat`), and the line is read again then.
        if (quickBeginning.size > 0) continue;
        const open = state.listSpaces().filter((space) => !space.private);
        const active = state.getActiveSpace();
        const space = active.private ? open[0] : active;
        if (!space) continue;
        const item = state.createAgentItem({ threadId: line.threadId, title: line.title, presetId: host.id, cwd: line.worktreePath ?? line.root, quick: true }, { background: true, spaceId: space.id });
        if (line.pinned) state.pinItem(item.id, true);
        continue;
      }
      // Made a project in the host: a quick chat goes into that project's folder on the right.
      if (had?.quick) {
        state.updateItem<AgentItem>(had.id, { quick: false });
        const moved = state.sharedProjectGroup(line.project.root, name);
        if (moved) state.addToGroup(had.id, moved.group.id);
        continue;
      }
      if (had) {
        // Re-homed in T3 (Make it a project): its row moves into the new project's folder.
        const folder = state.folderOf(had.id);
        const group = folder ? state.listSpaces().flatMap((space) => space.groups).find((one) => one.id === folder) : null;
        if (group && group.root !== null && group.root !== line.project.root) {
          const moved = state.sharedProjectGroup(line.project.root, name);
          if (moved) state.addToGroup(had.id, moved.group.id);
        }
        continue;
      }
      const place = state.sharedProjectGroup(line.project.root, name);
      if (!place) continue;
      const item = state.createAgentItem({ threadId: line.threadId, title: line.title, presetId: host.id, cwd: line.worktreePath ?? line.root }, { background: true, spaceId: place.spaceId });
      state.addToGroup(item.id, place.group.id);
      if (line.pinned) state.pinItem(item.id, true);
    }
  };
  /** How long a pin made in Mozel waits for T3's list to say so (the real T3 answers within a second) before T3's list is followed again. */
  const PIN_WAIT_MS = 3_000;
  /** Threads pinned or unpinned in Mozel a moment ago: what was asked of T3, and when. */
  const t3Pinning = new Map<string, { pinned: boolean; at: number }>();
  /**
   * A pin or unpin made in Mozel (the row's menu, a drop into the pinned rows, ⌘D) becomes T3's: `thread.pin` /
   * `thread.unpin`. Outside a wait the row and T3's list agree (`syncT3Items` keeps them so), so a row that differs from
   * the list was changed here. The list is read again when the wait is over, in case T3's word never came.
   */
  const t3PinsFollow = (): void => {
    const now = Date.now();
    for (const item of state.listItems()) {
      if (item.kind !== 'agent' || t3Pinning.has(item.threadId)) continue;
      const host = hosts.of(item.threadId);
      if (!host || host.state().kind !== 'connected' || !host.capabilities().pin) continue;
      const line = host.line(item.threadId);
      if (!line || line.settled !== null || line.archived || line.pinned === item.pinned) continue;
      t3Pinning.set(item.threadId, { pinned: item.pinned, at: now });
      setTimeout(t3Changed, PIN_WAIT_MS + 200).unref?.();
      void host.pin(item.threadId, item.pinned).catch((error: unknown) => {
        t3Pinning.delete(item.threadId);
        send('toast', { message: error instanceof Error ? error.message : String(error) });
        t3Changed();
      });
    }
  };
  /** The hosts' projects (roots and names) as the window was last told them on the cards. */
  let hostProjectsSaid = '';
  const t3Changed = (): void => {
    if (t3SyncTimer) return;
    t3SyncTimer = setTimeout(() => {
      t3SyncTimer = null;
      syncT3Items();
      // The cards again when a host's projects changed: which host's section a project stands in is drawn from the
      // cards' roots, so they follow the projects, not only a host's connection (else a project archived and brought
      // back in T3 would stand in Mozel's own section, with Mozel's mark instead of T3's).
      const projectsSaid = JSON.stringify(hosts.cards().map((card) => [card.hostId, card.roots, card.titles ?? {}]));
      if (projectsSaid !== hostProjectsSaid) {
        hostProjectsSaid = projectsSaid;
        send('hosts:update', hosts.cards());
      }
      deps.archiveAreaSoon();
      void refreshT3Marks().catch((error: unknown) => console.warn('[t3] a project’s picture could not be read:', error instanceof Error ? error.message : error));
      send('agents:update', allSummaries(agents.list()));
      send('tasks:update', [...tasks.list(), ...t3Tasks()]);
      keepAwake(agents.working().length > 0 || hosts.working());
    }, 30);
  };
  void readJsonFile(t3ProjectsFile).then((data) => {
    const list = (data as { placed?: unknown } | null)?.placed;
    deps.t3Placed = new Set(Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string').slice(0, 2000) : []);
    t3Changed();
  });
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
      // Deleted for good in T3 (here or in its own clients): its kept sign-ins go with it.
      void wipeSignIns(`${T3_THREAD_PREFIX}${threadId}`);
    },
    projectRemoved: (projectId) => t3Side.projectRemoved(projectId),
    snapshot: (lines) => {
      t3Side.reconcile(lines);
    },
    // The user's own T3 Code (its desktop app or its server).
    home: () => path.join(os.homedir(), '.t3'),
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
    botsChanged: () => void orcaBots?.refresh(),
  });
  /** The bots' view with their chats' lines, to the window: always when the bots changed, else only when a line did. */
  let botLinesSaid = '';
  function sendBots(view: OrcaBotsView, always = false): void {
    const out = withLines(view, orca);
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
      orca.setBotSessions(orcaBots?.sessions() ?? new Set());
      // The cards the bots left in their chats are told again as they stand now.
      orca.setBots(view.bots);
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
  /**
   * Closing a host's thread's row: settled in the host (done with, kept), which takes it out of both lists. A host that
   * settles nothing but archives (Orca, whose archive is its close: it keeps the chat) archives it instead.
   */
  const settleT3 = async (itemId: string): Promise<boolean> => {
    const item = state.getItem(itemId);
    const host = item?.kind === 'agent' ? hosts.of(item.threadId) : null;
    if (item?.kind !== 'agent' || !host) return false;
    const can = host.capabilities();
    if (!can.settle && can.archive) {
      await archiveT3(itemId);
      return state.getItem(itemId) === undefined;
    }
    try {
      await host.settle(item.threadId, true);
    } catch (error) {
      send('toast', { message: error instanceof Error ? error.message : String(error) });
      return false;
    }
    t3Settling.set(item.threadId, Date.now());
    setTimeout(t3Changed, 8_200).unref?.();
    deps.closeItem(itemId);
    send('toast', { message: `“${item.title}” is settled in ${host.name}: its project’s folder keeps it`, undo: { threadId: item.threadId } });
    return true;
  };
  /** The words of what T3 refused, where the user is. */
  const t3Said = (error: unknown): void => send('toast', { message: error instanceof Error ? error.message : String(error) });
  /** T3's Archive thread from a row: archived in T3 (its Archived list keeps it); the row goes here and in T3's list. */
  const archiveT3 = async (itemId: string): Promise<void> => {
    const item = state.getItem(itemId);
    const host = item?.kind === 'agent' ? hosts.of(item.threadId) : null;
    if (item?.kind !== 'agent' || !host) return;
    try {
      await host.archive(item.threadId);
    } catch (error) {
      return t3Said(error);
    }
    t3Settling.set(item.threadId, Date.now());
    setTimeout(t3Changed, 8_200).unref?.();
    deps.closeItem(itemId);
    // Orca's archive is its close: Orca keeps the chat and lists it in its own window, not under Mozel's Archived.
    send('toast', { message: host.id === 'orca' ? `“${item.title}” is closed in Orca, which keeps it: open it again in Orca` : `“${item.title}” is archived in ${host.name}: its project’s folder keeps it under Archived` });
  };
  /** T3's Delete, asked first in Mozel's own question: gone for good from T3, with everything said in it. */
  const deleteT3 = async (itemId: string): Promise<void> => {
    const item = state.getItem(itemId);
    const host = item?.kind === 'agent' ? hosts.of(item.threadId) : null;
    if (item?.kind !== 'agent' || !host) return;
    const yes = await confirmed(destroyQuestion({ icon: 'trash', title: `Delete “${item.title}”?`, detail: `It is removed from ${host.name} for good, with everything said in it, here and in ${host.name}.`, deed: 'Delete' }), { at: 'window' });
    if (!yes) return;
    try {
      await host.remove(item.threadId);
    } catch (error) {
      return t3Said(error);
    }
    // Deleted for good: its kept sign-ins go with it.
    void wipeSignIns(item.threadId);
    t3Settling.set(item.threadId, Date.now());
    setTimeout(t3Changed, 8_200).unref?.();
    deps.closeItem(itemId);
  };
  /** T3's Mark unread: unread in T3 and here; the row calls until it is opened again (as Mozel's own does). */
  const markUnreadT3 = (threadId: string): void => {
    void hosts.of(threadId)
      ?.markUnread(threadId)
      .then(() => send('agent:kept-unread', { threadId }))
      .catch(t3Said);
  };
  /** A settled T3 thread brought back from its project's shelf: unsettled in T3, its row again, in front. */
  const bringBackT3 = async (threadId: string): Promise<string | null> => {
    const host = hosts.of(threadId);
    if (!host) return null;
    t3Settling.delete(threadId);
    await host.settle(threadId, false).catch((error: unknown) => send('toast', { message: error instanceof Error ? error.message : String(error) }));
    // T3's list says so a moment later: the row is made then, and comes to the front.
    for (let tries = 0; tries < 120; tries += 1) {
      syncT3Items();
      const made = state.findAgentItem(threadId);
      if (made) {
        state.activateItem(made.id);
        return made.id;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  };
  /**
   * A host's conversation needs the user, or ended: said in plain words (shared/notify-words.ts), never for one the
   * user is looking at, and never for a helper's thread of Mozel's own AI (a title, a summary).
   */
  const tellAttention = (threadId: string, title: string, why: 'request' | 'failed' | 'done'): void => {
    if (threadWatched(threadId)) return;
    if (hosts.of(threadId)?.line(threadId)?.tags.includes(HELPER_TAG)) return;
    // Only for the right sidebar's own rows: a page's or a board's conversation tells nothing.
    if (!onRight(threadId)) return;
    const line = hostSummary(threadId);
    const note = attentionNote(why, { cwd: line?.cwd ?? '', presetId: line?.presetId ?? null, driver: line?.driver ?? null, ask: line?.ask?.kind ?? null, title: line?.title ?? title });
    notifier.onThread(threadId, note.title, note.body, why === 'request' ? 'asks' : why === 'failed' ? 'failed' : 'done');
  };
  /** A thread just started in T3 from Mozel: its row is made when T3's list names it, and comes forward if asked. */
  const showT3Thread = async (threadId: string, front: boolean): Promise<void> => {
    for (let tries = 0; tries < 100; tries += 1) {
      syncT3Items();
      const made = state.findAgentItem(threadId);
      if (made) {
        if (front) state.activateItem(made.id);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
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
    void showT3Thread(threadId, input.start?.behind !== true);
    return threadId;
  };
  t3.setEnabled(settings.get().t3);
  orca.setEnabled(settings.get().orca);
  powerMonitor.on('resume', () => hosts.wake());
  app.on('will-quit', () => hosts.shutdown());

  return {
    t3Settling, syncT3Items, quickBeginning, placedKey, t3PinsFollow, t3Changed, t3Side, t3, orca, bots, settleT3, t3Said, archiveT3, deleteT3,
    markUnreadT3, bringBackT3, showT3Thread,
  };
}
