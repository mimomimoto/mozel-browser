// A project archived: the one action on a project's head. It leaves the right sidebar's list for the Archived at its
// bottom, in Mozel alone: nothing is closed, moved or deleted, and its host is told nothing. Also the trays of a project's
// tabs, the folders kept out of sight, and the Archived area the page draws.

import path from 'node:path';
import type { ArchiveArea, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import type { KeptThreads } from '../agent/kept-threads.ts';
import type { AgentThread } from '../../shared/agent.ts';
import { readFileSync } from 'node:fs';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import type { KeptList } from '../kept-list.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import type { AgentHostId } from '../../shared/agent-hosts.ts';
import type { ProjectSection } from '../../shared/project-sections.ts';
import { trayRootOf, trayKeepOf, trayOverflow } from '../../shared/trays.ts';

/** What the archive needs from bootstrap. */
interface ProjectArchiveDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly hostFacts: (threadId: string) => AgentThread | undefined;
  readonly kept: KeptList;
  readonly dropProject: (hostId: AgentHostId, root: string) => void;
  readonly agents: KeptThreads;
  readonly t3Changed: () => void;
  archiveAreaSoon: () => void;
}

/**
 * Archiving and bringing back projects, the trays they keep, and the Archived area sent to the pages.
 */
export function createProjectArchive(deps: ProjectArchiveDeps) {
  const { userData, settings, state, send, hosts, hostFacts, kept, dropProject, agents, t3Changed } = deps;
  const nameOfProject = (root: string): string => state.listSpaces().flatMap((space) => space.groups).find((group) => group.root === root)?.name ?? state.listArchivedProjects().find((one) => one.root === root)?.name ?? (hosts.projectOfRoot(root)?.project.title.trim().slice(0, 80) || path.basename(root));
  /**
   * The project a conversation belongs to (its root folder): as its host lists it, else the project's folder its row
   * stands in, else the project of its folder; null for none. A quick chat's is the quick chats' root.
   */
  const projectRootOfThread = (threadId: string): string | null => {
    const host = hosts.of(threadId);
    const tab = state.findAgentItem(threadId);
    const folder = tab ? state.folderOf(tab.id) : null;
    const cwd = (agents.thread(threadId) ?? hostFacts(threadId))?.cwd ?? '';
    return trayRootOf({
      hostProject: host?.projectOfThread(threadId)?.root ?? null,
      rowFolder: (folder ? state.listSpaces().flatMap((space) => space.groups).find((one) => one.id === folder)?.root : null) ?? null,
      cwdProject: cwd ? (host?.projectOfRoot(cwd)?.root ?? null) : null,
    });
  };
  /**
   * What a project's agent made, opened as a tab (Open in Mozel, a page of its folder): always into that project's tray
   * on the left, in the space the tab stands in. A conversation of no project leaves it a loose tab.
   */
  const intoTray = (tabId: string, threadId: string): void => {
    const root = projectRootOfThread(threadId);
    if (root !== null) intoTrayOf(tabId, root);
  };
  /** Into a project's tray, in the space the tab stands in; what the project keeps holds there at once. */
  const intoTrayOf = (tabId: string, root: string): void => {
    const spaceId = state.spaceOfItem(tabId)?.id;
    if (!spaceId) return;
    state.addToGroup(tabId, state.trayFor(root, nameOfProject(root), spaceId).id);
    keepTrays(root);
  };
  /**
   * What a project's trays keep (its newest days or its newest pages): the pages past that go to History › Archived,
   * never deleted (a page's file stays where it is, and History brings the tab back); boards, terminals and splits
   * stay. Run when a page lands in a tray, when the keep changes, and with the sweep (a new day). `root`: one project's
   * trays only. Says how many went; returns it.
   */
  const keepTrays = (root?: string): number => {
    const kept = settings.get().trayKeep;
    if (kept.length === 0) return 0;
    const now = Date.now();
    let moved = 0;
    const names = new Set<string>();
    for (const space of state.listSpaces()) {
      if (space.private) continue;
      for (const group of [...space.groups]) {
        if (group.tray === undefined || (root !== undefined && group.tray !== root)) continue;
        const keep = trayKeepOf(kept, group.tray);
        if (!keep) continue;
        const gone = state.archivePages(trayOverflow(state.trayPages(group.id), keep, now), now).length;
        if (gone > 0) names.add(group.name);
        moved += gone;
      }
    }
    if (moved > 0) send('toast', { message: `${moved} older page${moved === 1 ? '' : 's'} of ${[...names].map((name) => `“${name}”`).join(', ')} went to History › Archived` });
    return moved;
  };
  /** Archived in one section of the right sidebar, by Mozel's own mark for that section. */
  const archiveProject = (root: string, section: ProjectSection): void => {
    const name = nameOfProject(root);
    state.archiveProject(root, name, Date.now(), section);
    sendArchiveArea();
    send('toast', { message: `“${name}” is archived: nothing was closed or deleted. Archived, at the bottom of the projects, brings it back`, undo: { unarchive: root, hostId: section } });
  };
  /** Back in one section's list; `all`: an older mark without a section, which holds in every section. */
  const unarchiveProject = (root: string, section: ProjectSection, all = false): void => {
    const name = nameOfProject(root);
    state.unarchiveProject(root, all ? undefined : section);
    // A project whose folder was taken out gets one again: in the space that holds it, else the one in front.
    if (!state.hasProjectFolder(root)) state.sharedProjectGroup(root, name);
    sendArchiveArea();
    t3Changed();
  };
  /**
   * An archived project taken out of Mozel, with its rows and what was archived of it: a host's project stays in its host
   * with all its conversations, to be taken in again. Its folder on disk is never touched, so nothing is asked.
   */
  const removeArchivedProject = (root: string, section: ProjectSection, all = false): void => {
    const name = nameOfProject(root);
    if (section !== null && !all) dropProject(section, root);
    else {
      state.unarchiveProject(root, all ? undefined : section);
      if (kept.hostsOf(root).length === 0) for (const space of state.listSpaces()) for (const group of space.groups.filter((one) => one.root === root)) state.ungroup(group.id);
    }
    sendArchiveArea();
    t3Changed();
    const keeper = section !== null ? hosts.get(section)?.name : undefined;
    send('toast', { message: keeper ? `“${name}” is out of Mozel. ${keeper} keeps it with its conversations` : `“${name}” is out of Mozel. Its folder is as it was` });
  };
  /**
   * Folders of no host that the profile keeps off the left sidebar (`retired-folders.json`; nothing of them is deleted).
   * Read at every start, so that removing the file brings them back.
   */
  const retiredFolders: string[] = (() => {
    try {
      const raw = JSON.parse(readFileSync(path.join(userData, 'retired-folders.json'), 'utf8')) as { folders?: unknown };
      return Array.isArray(raw.folders) ? raw.folders.flatMap((one: unknown) => (typeof one === 'object' && one !== null && typeof (one as { root?: unknown }).root === 'string' ? [(one as { root: string }).root] : [])).slice(0, 2000) : [];
    } catch {
      return [];
    }
  })();
  /** What the right sidebar's Archived holds: the projects and the projects' conversations archived in Mozel, the newest first. */
  const archiveArea = (): ArchiveArea => ({
    projects: state.listArchivedProjects().map((one) => ({ root: one.root, name: one.name, hostId: one.hostId ?? null, at: one.archivedAt, ...(one.hostId === undefined ? { all: true } : {}) })),
    threads: kept.archived().flatMap((one) => (one.root === null ? [] : [{ threadId: one.threadId, title: one.title, root: one.root, at: one.at, hostId: one.hostId }])),
    retired: retiredFolders,
  });
  let archiveSaid = '';
  /** The Archived area again, to every window, when it changed. */
  const sendArchiveArea = (): void => {
    const area = archiveArea();
    const said = JSON.stringify(area);
    if (said === archiveSaid) return;
    archiveSaid = said;
    send('archive:area', area);
  };
  let archiveAreaTimer: NodeJS.Timeout | null = null;
  // Told at most four times a second.
  deps.archiveAreaSoon = () => {
    if (archiveAreaTimer) return;
    archiveAreaTimer = setTimeout(() => {
      archiveAreaTimer = null;
      sendArchiveArea();
    }, 250);
  };
  state.on('change', () => deps.archiveAreaSoon());

  return {
    nameOfProject, projectRootOfThread, intoTray, intoTrayOf, keepTrays, archiveProject, unarchiveProject, removeArchivedProject,
    archiveArea, sendArchiveArea,
  };
}
