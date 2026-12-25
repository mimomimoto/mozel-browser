// The projects and conversations of T3 Code and Orca as they stand in Mozel: the user's own list (main/kept-list.ts, and
// the state's rows). A host says what a conversation is called, which project it is in and what it does now, never
// whether it stands here: a conversation begun in the host's own window comes only when the user takes it in, and one put
// away here stays in the host as it was. No command in this file changes anything at a host.

import path from 'node:path';
import type { AgentItem, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { hostOfConversation, type AgentHost, type AgentHostId, type HostLine } from '../../shared/agent-hosts.ts';
import type { HostOffer, HostTake, OfferedChat } from '../../shared/host-offer.ts';
import { sectionKey } from '../../shared/project-sections.ts';
import type { OrcaBotsView } from '../../shared/orca-bots.ts';
import type { AppState } from '../state.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { BotKey, KeptList } from '../kept-list.ts';
import { isHelperThread } from '../mozel-ai.ts';

/** What the list needs from bootstrap. */
interface HostListDeps {
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly kept: KeptList;
  /** What an earlier build had given a folder, by the host's own ids, and what it kept out of its Archived (section keys). */
  readonly before: () => { placed: ReadonlySet<string>; hidden: ReadonlySet<string> };
  readonly closeItem: (itemId: string) => void;
  /** Orca's bots as they were last read, whichever stand here. */
  readonly botsNow: () => OrcaBotsView | null;
  /** The list changed: what the windows draw of it is told again. */
  readonly changed: () => void;
}

/** A page's or a board's own conversation, by the tag Mozel gave it: it stands beside its page, in no list. */
const PANEL_TAGS = ['mozel:page', 'mozel:board'];
/** How often a host is asked whether it still has a conversation it does not list. */
const ASK_AGAIN_MS = 10 * 60_000;
/** A new conversation is in its host's list a moment after it is begun. */
const LISTED_TRIES = 100;
const LISTED_WAIT_MS = 50;

const nameOf = (title: string | undefined, root: string): string => (title ?? '').trim().slice(0, 80) || path.basename(root) || root;

/** The conversations that stand in Mozel: every row, and those beside a page or a board. */
export function standingIn(state: AppState): Set<string> {
  const out = new Set<string>();
  for (const item of state.listItems()) {
    if (item.kind === 'agent') out.add(item.threadId);
    else if (item.kind === 'web' && item.pageChat) out.add(item.pageChat.threadId);
    else if (item.kind === 'board' && item.boardChat) out.add(item.boardChat.threadId);
  }
  return out;
}

/**
 * The user's list of the hosts' projects, conversations and bots: read in step with the hosts, changed by the user alone.
 */
export function createHostList(deps: HostListDeps) {
  const { state, send, hosts, kept } = deps;

  const rows = (): AgentItem[] => state.listItems().filter((item): item is AgentItem => item.kind === 'agent' && hosts.isHosted(item.threadId));
  const foldersOf = (root: string): string[] => state.listSpaces().flatMap((space) => space.groups.flatMap((group) => (group.root === root ? [group.id] : [])));
  /** The folder of the project a row stands in; null for one in none. */
  const rootOfRow = (item: AgentItem): string | null => {
    const folder = state.folderOf(item.id);
    if (folder === null) return null;
    for (const space of state.listSpaces()) for (const group of space.groups) if (group.id === folder) return group.root;
    return null;
  };
  /** Its project at the host; null for a quick chat (the host's "no project") and for one the host does not list. */
  const projectAt = (host: AgentHost, threadId: string): { root: string; title: string } | null => {
    const project = host.projectOfThread(threadId);
    return project && project.id !== host.scratchProject()?.id ? project : null;
  };
  const standing = (): Set<string> => standingIn(state);

  // ----- projects ----------------------------------------------------------------------------------

  /** A project stands in a host's section from now on, with a folder, whatever was archived of it before. */
  const bringProject = (hostId: AgentHostId, root: string, title?: string): void => {
    kept.addProject(hostId, root);
    state.unarchiveProject(root, hostId);
    state.unarchiveProject(root);
    if (!state.hasProjectFolder(root)) state.sharedProjectGroup(root, nameOf(title ?? hosts.get(hostId)?.projectOfRoot(root)?.title, root));
  };

  /** A project leaves a host's section with its rows. Its folder goes when it stands in no other host's; its host and its files keep everything. */
  const dropProject = (hostId: AgentHostId, root: string): void => {
    for (const item of rows()) if (hostOfConversation(item.threadId)?.hostId === hostId && rootOfRow(item) === root) deps.closeItem(item.id);
    kept.dropProject(hostId, root);
    state.unarchiveProject(root, hostId);
    if (kept.hostsOf(root).length === 0) for (const groupId of foldersOf(root)) state.ungroup(groupId);
  };

  // ----- rows --------------------------------------------------------------------------------------

  /** The space a new row stands in when it is in no project's folder: the one in front, never a private one. */
  const openSpace = (): string | null => {
    const active = state.getActiveSpace();
    return (active.private ? state.listSpaces().find((space) => !space.private) : active)?.id ?? null;
  };

  /**
   * A conversation's row, made where it belongs: beside its lead for a sub-agent, in its project's folder (which stands
   * here again if it was archived), or among the left's tabs for a quick chat.
   */
  const makeRow = (threadId: string, lead?: AgentItem): AgentItem | null => {
    const had = state.findAgentItem(threadId);
    if (had) return had;
    const host = hosts.of(threadId);
    const line = host?.line(threadId) ?? null;
    const was = kept.archivedRow(threadId);
    if (!host || (!line && !was)) return null;
    if (lead) {
      const spaceId = state.spaceOfItem(lead.id)?.id;
      if (!spaceId) return null;
      const item = state.createAgentItem({ threadId, title: line?.title ?? was!.title, presetId: host.id, cwd: line?.worktreePath ?? lead.cwd, ...(lead.quick === true ? { quick: true } : {}) }, { background: true, spaceId });
      const folder = state.folderOf(lead.id);
      if (folder) state.addToGroup(item.id, folder);
      return item;
    }
    const project = projectAt(host, threadId);
    const root = project?.root ?? (line && host.isScratch(threadId) ? null : (was?.root ?? null));
    const facts = { threadId, title: line?.title ?? was!.title, presetId: host.id, cwd: line?.worktreePath ?? root ?? '' };
    if (root === null) {
      const spaceId = openSpace();
      if (spaceId === null) return null;
      const item = state.createAgentItem({ ...facts, quick: true }, { background: true, spaceId });
      kept.forget(threadId);
      return item;
    }
    bringProject(host.id, root, project?.title);
    const place = state.sharedProjectGroup(root, nameOf(project?.title, root));
    if (!place) return null;
    const item = state.createAgentItem(facts, { background: true, spaceId: place.spaceId });
    state.addToGroup(item.id, place.group.id);
    kept.forget(threadId);
    return item;
  };

  /** A conversation just begun from Mozel, or chosen by the user: its row, once its host lists it; in front if asked. */
  const takeIn = async (threadId: string, front: boolean): Promise<string | null> => {
    const host = hosts.of(threadId);
    for (let tries = 0; host && !host.line(threadId) && tries < LISTED_TRIES; tries += 1) await new Promise((resolve) => setTimeout(resolve, LISTED_WAIT_MS));
    const item = makeRow(threadId);
    if (item && front) state.activateItem(item.id);
    return item?.id ?? null;
  };

  /**
   * A row put away: into Mozel's own archive, which brings it back. Its host is told nothing: the conversation goes on
   * there, and so does what it is doing. (A bot's chat stands under its bot: only its tab goes.)
   */
  const putAway = (itemId: string): boolean => {
    const item = state.getItem(itemId);
    const host = item?.kind === 'agent' ? hosts.of(item.threadId) : null;
    if (item?.kind !== 'agent' || !host) return false;
    if (!host.holdsElsewhere?.(item.threadId)) {
      const root = item.quick === true ? null : (rootOfRow(item) ?? projectAt(host, item.threadId)?.root ?? null);
      kept.archive({ threadId: item.threadId, hostId: host.id, title: item.title, root, lastSaid: host.line(item.threadId)?.lastSaid ?? '', at: Date.now() });
      send('toast', { message: `“${item.title}” is archived. ${host.name} keeps it`, undo: { threadId: item.threadId } });
    }
    deps.closeItem(itemId);
    return true;
  };

  /** A conversation archived in Mozel stands in its place again, in front. Null when its host has it no more. */
  const bringBack = async (threadId: string): Promise<string | null> => {
    const host = hosts.of(threadId);
    const lost = host?.on === true && host.state().kind === 'connected' && host.line(threadId) === null && (await host.has?.(threadId)) === false;
    const item = lost ? null : makeRow(threadId);
    if (!item) {
      kept.forget(threadId);
      send('toast', { message: `${host?.name ?? 'Its host'} does not have that conversation any more` });
      return null;
    }
    state.activateItem(item.id);
    return item.id;
  };

  /** Deleted at the host itself: nothing is left to show or to bring back. */
  const gone = (threadId: string): void => {
    const item = state.findAgentItem(threadId);
    if (item) deps.closeItem(item.id);
    kept.forget(threadId);
  };

  // ----- in step with what the hosts say -----------------------------------------------------------

  /** When a host was last asked about a conversation it does not list. */
  const asked = new Map<string, number>();
  const askWhether = (host: AgentHost, threadId: string): void => {
    if (!host.has || Date.now() - (asked.get(threadId) ?? -ASK_AGAIN_MS) < ASK_AGAIN_MS) return;
    asked.set(threadId, Date.now());
    void host.has(threadId).then((there) => (there === false ? gone(threadId) : undefined), () => undefined);
  };

  /** The conversation at the head of a team; its own id for one that is nobody's sub-agent. */
  const headOf = (host: AgentHost, line: HostLine): string => {
    let head = line;
    for (let step = 0; head.subagentOf && step < 8; step += 1) {
      const up = host.line(head.subagentOf);
      if (!up) return head.subagentOf;
      head = up;
    }
    return head.threadId;
  };

  /**
   * The first time a host is read by a build that keeps a list of its own: what stands in Mozel is what was taken in.
   * A project archived at the host that has a folder here stands in Mozel's own Archived from then on.
   */
  const beginWith = (host: AgentHost): void => {
    if (kept.begun(host.id)) return;
    const { placed, hidden } = deps.before();
    const scratch = host.scratchProject()?.id;
    const out = (root: string): boolean => hidden.has(root) || hidden.has(sectionKey(root, host.id));
    // Taken out of an earlier build's Archived: it stands here no more (its folder may be another host's too).
    const leave = (root: string): void => {
      for (const item of rows()) if (hosts.of(item.threadId) === host && rootOfRow(item) === root) deps.closeItem(item.id);
      state.unarchiveProject(root, host.id);
    };
    for (const project of host.projectList()) {
      if (project.id === scratch) continue;
      if (out(project.root)) leave(project.root);
      else if (placed.has(host.id === 't3' ? project.id : `${host.id}:${project.id}`) && state.hasProjectFolder(project.root)) kept.addProject(host.id, project.root);
    }
    for (const project of host.archivedProjects?.() ?? []) {
      if (out(project.root)) leave(project.root);
      else if (state.hasProjectFolder(project.root)) {
        kept.addProject(host.id, project.root);
        state.archiveProject(project.root, nameOf(project.title, project.root), project.updatedAt, host.id);
      }
    }
    for (const item of rows()) {
      const root = hosts.of(item.threadId) === host ? projectAt(host, item.threadId)?.root : undefined;
      if (root !== undefined) kept.addProject(host.id, root);
    }
    kept.begin(host.id);
  };

  /** A folder that has its host's name for the project takes the host's new one; one the user named keeps it. */
  const followNames = (host: AgentHost): void => {
    for (const root of kept.rootsOf(host.id)) {
      const project = host.projectOfRoot(root);
      if (!project) continue;
      const name = nameOf(project.title, root);
      const before = kept.projectTitle(host.id, root);
      if (before === name) continue;
      kept.heardTitle(host.id, root, name);
      // (Of a folder two hosts have, the first of them gives the name.)
      if (before === null || kept.hostsOf(root)[0] !== host.id) continue;
      for (const space of state.listSpaces()) for (const group of space.groups) if (group.root === root && group.name === before) state.renameGroup(group.id, name);
    }
  };

  /**
   * The rows of a host in step with what it says of them: their names, the project each is in, and the sub-agents of
   * what stands here (they come and go with their work). A host that is off or away changes nothing.
   */
  const syncHost = (host: AgentHost): void => {
    if (!host.on || host.state().kind !== 'connected') return;
    beginWith(host);
    followNames(host);
    for (const item of rows()) {
      if (hosts.of(item.threadId) !== host) continue;
      if (host.endedElsewhere?.(item.threadId)) {
        deps.closeItem(item.id);
        continue;
      }
      if (host.holdsElsewhere?.(item.threadId)) continue;
      const line = host.line(item.threadId);
      if (!line) {
        askWhether(host, item.threadId);
        continue;
      }
      if (line.deleted) {
        gone(item.threadId);
        continue;
      }
      if (line.subagentOf && (line.settled !== null || line.archived || !state.findAgentItem(headOf(host, line)))) {
        deps.closeItem(item.id);
        continue;
      }
      if (line.title.trim() !== '' && item.title !== line.title) state.updateItem<AgentItem>(item.id, { title: line.title });
      if (host.isScratch(item.threadId)) {
        if (item.quick !== true) state.updateItem<AgentItem>(item.id, { quick: true });
        // (A folder of the user's own keeps it; a project's does not.)
        if (rootOfRow(item) !== null) state.removeFromGroup(item.id);
        continue;
      }
      const project = projectAt(host, item.threadId);
      if (!project || rootOfRow(item) === project.root) continue;
      // Made a project at the host, or moved to another: it stands in that one's folder here.
      if (item.quick === true) state.updateItem<AgentItem>(item.id, { quick: false });
      if (!kept.hasProject(host.id, project.root)) bringProject(host.id, project.root, project.title);
      state.homeConversation(item.id, project.root, nameOf(project.title, project.root));
    }
    for (const line of host.threads()) {
      if (!line.subagentOf || line.settled !== null || isHelperThread(line, line.title) || kept.archivedRow(line.threadId) || state.findAgentItem(line.threadId)) continue;
      const lead = state.findAgentItem(headOf(host, line));
      if (lead) makeRow(line.threadId, lead);
    }
  };
  const sync = (): void => {
    for (const host of hosts.all()) syncHost(host);
  };

  // ----- what else there is ------------------------------------------------------------------------

  /** Whether a conversation can be chosen: the user's own, not one of Mozel's asks, a page's, a bot's or a sub-agent. */
  const offered = (host: AgentHost, line: HostLine): boolean => !line.subagentOf && !isHelperThread(line, line.title) && !line.tags.some((tag) => PANEL_TAGS.includes(tag)) && !host.holdsElsewhere?.(line.threadId);

  /** Everything a host holds that may stand here, with what does. */
  const offer = (hostId: AgentHostId): HostOffer => {
    const host = hosts.get(hostId);
    const name = host?.name ?? hostId;
    const why = !host ? `${name} is not linked yet` : host.whyNot();
    if (!host || why !== null) return { hostId, name, why, projects: [], loose: [], bots: [] };
    const here = standing();
    const scratch = host.scratchProject()?.id;
    const chats = new Map<string, OfferedChat[]>();
    for (const line of host.threads().sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (!offered(host, line)) continue;
      const list = chats.get(line.projectId) ?? [];
      if (list.length === 0) chats.set(line.projectId, list);
      if (list.length < 200) list.push({ threadId: line.threadId, title: line.title, at: line.updatedAt, here: here.has(line.threadId), open: line.settled === null });
    }
    const newest = (id: string): number => chats.get(id)?.[0]?.at ?? 0;
    const bots = hostId === 'orca' ? deps.botsNow() : null;
    return {
      hostId,
      name,
      why: null,
      projects: host
        .projectList()
        .filter((project) => project.id !== scratch && !project.archived)
        .sort((a, b) => newest(b.id) - newest(a.id))
        .map((project) => ({ root: project.root, name: nameOf(project.title, project.root), here: kept.hasProject(hostId, project.root) && !state.isProjectArchived(project.root, hostId), chats: chats.get(project.id) ?? [] })),
      loose: scratch ? (chats.get(scratch) ?? []) : [],
      bots: bots?.on ? [...bots.groups.map((group) => ({ id: group.id, name: group.name, kind: 'group' as const, here: kept.hasBot(`group:${group.id}`) })), ...bots.bots.map((bot) => ({ id: bot.id, name: bot.name, kind: 'bot' as const, here: kept.hasBot(`bot:${bot.id}`) }))] : [],
    };
  };

  /** The newest conversations of a host that do not stand here, for a menu (of one project, where one is named). */
  const newestElsewhere = (hostId: AgentHostId, root: string | null, count: number): OfferedChat[] => {
    const all = offer(hostId);
    const chats = root !== null ? (all.projects.find((project) => project.root === root)?.chats ?? []) : [...all.projects.flatMap((project) => project.chats), ...all.loose];
    return chats.filter((chat) => chat.open && !chat.here).sort((a, b) => b.at - a.at).slice(0, count);
  };

  /** Takes one thing in, or out. A project brings the conversations that are open in it, and goes with those that stand here. */
  const take = (choice: HostTake): void => {
    const { hostId, on } = choice;
    if ('threadId' in choice) {
      if (hosts.of(choice.threadId)?.id !== hostId) throw new Error('That conversation is not one of this host’s');
      if (on) {
        if (!makeRow(choice.threadId)) throw new Error(`${hosts.get(hostId)?.name ?? 'Its host'} does not list that conversation`);
      } else {
        const item = state.findAgentItem(choice.threadId);
        if (item) deps.closeItem(item.id);
        kept.forget(choice.threadId);
      }
    } else if ('root' in choice) {
      if (!on) dropProject(hostId, choice.root);
      else {
        const project = offer(hostId).projects.find((one) => one.root === choice.root);
        if (!project) throw new Error(`${hosts.get(hostId)?.name ?? 'Its host'} does not list that project`);
        bringProject(hostId, project.root, project.name);
        // The oldest first: one begun later stands after them, here too.
        for (const chat of [...project.chats].reverse()) if (chat.open) makeRow(chat.threadId);
      }
    } else {
      const key: BotKey = `${choice.kind}:${choice.bot}`;
      if (on) kept.addBot(key);
      else kept.dropBot(key);
    }
    deps.changed();
  };

  return { sync, standing, bringProject, dropProject, takeIn, putAway, bringBack, gone, offer, newestElsewhere, take };
}
