// A project archived: the one action on a project's head. Archived, a project leaves the right sidebar's list for its
// Archived at the bottom; nothing is closed, settled, moved or deleted. A project T3 knows is archived in T3
// (`project.update`, "Threads and files are kept"), so its own clients agree; any other is archived in Mozel's own
// mark. Also the trays of a project's tabs, the folders retired by older builds, and the Archived area the page draws.

import path from 'node:path';
import type { ArchiveArea, EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { destroyQuestion, type Question, type About } from '../../shared/ask.ts';
import type { AgentEngine } from '../agent/engine.ts';
import type { AgentThread } from '../../shared/agent.ts';
import { readFileSync } from 'node:fs';
import type { SettingsStore } from '../settings.ts';
import type { AppState } from '../state.ts';
import { writeJsonFileAtomic } from '../store.ts';
import type { AgentHostRegistry } from '../agent-hosts.ts';
import { type AgentHost, HOST_IDS } from '../../shared/agent-hosts.ts';
import { type ProjectSection, parseSectionKey, sectionKey } from '../../shared/project-sections.ts';
import { trayRootOf, trayKeepOf, trayOverflow } from '../../shared/trays.ts';
import { isHelperThread } from '../mozel-ai.ts';

/** What the archive needs from bootstrap. */
export interface ProjectArchiveDeps {
  readonly userData: string;
  readonly settings: SettingsStore;
  readonly state: AppState;
  readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  readonly hosts: AgentHostRegistry;
  readonly hostThread: (threadId: string) => AgentThread | undefined;
  readonly confirmed: (question: Question, about: About) => Promise<boolean>;
  readonly agents: AgentEngine;
  readonly placedKey: (host: AgentHost, projectId: string) => string;
  readonly t3Changed: () => void;
  readonly t3Said: (error: unknown) => void;
  readonly t3Placed: Set<string> | null;
  archiveAreaSoon: () => void;
}

/**
 * Archiving and bringing back projects, the trays they keep, and the Archived area sent to the pages.
 */
export function createProjectArchive(deps: ProjectArchiveDeps) {
  const { userData, settings, state, send, hosts, hostThread, confirmed, agents, placedKey, t3Changed, t3Said } = deps;
  /**
   * The host that archives this project itself (T3), with its project there; null when Mozel keeps the mark. Only the
   * host of the section the project was archived in: a folder that is a project of T3 and of Orca, archived under Orca,
   * is never archived in T3.
   */
  const archivingHostOf = (root: string, section: ProjectSection): { host: AgentHost; projectId: string } | null => {
    const host = section !== null ? hosts.get(section) : null;
    if (!host?.archiveProject || !host.on || host.state().kind !== 'connected') return null;
    const project = host.projectOfRoot(root) ?? host.archivedProjects?.().find((one) => one.root === root) ?? null;
    return project ? { host, projectId: project.id } : null;
  };
  const nameOfProject = (root: string): string =>
    state.listSpaces().flatMap((space) => space.groups).find((group) => group.root === root)?.name ?? hosts.all().flatMap((host) => [...host.projectList(), ...(host.archivedProjects?.() ?? [])]).find((project) => project.root === root)?.title.trim().slice(0, 80) ?? path.basename(root);
  /**
   * The project a conversation belongs to (its root folder): as its host lists it, else the project's folder its row
   * stands in, else the project of its folder; null for none. A quick chat's is the quick chats' root.
   */
  const projectRootOfThread = (threadId: string): string | null => {
    const host = hosts.of(threadId);
    const tab = state.findAgentItem(threadId);
    const folder = tab ? state.folderOf(tab.id) : null;
    const cwd = (agents.thread(threadId) ?? hostThread(threadId))?.cwd ?? '';
    return trayRootOf({
      hostProject: host?.threads().find((one) => one.threadId === threadId)?.project?.root ?? null,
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
  /** Archived in one section of the right sidebar: that host's own archive (T3), else Mozel's mark for that section. */
  const archiveProject = async (root: string, section: ProjectSection): Promise<void> => {
    const name = nameOfProject(root);
    const by = archivingHostOf(root, section);
    if (by) {
      try {
        await by.host.archiveProject!(by.projectId, true);
      } catch (error) {
        return t3Said(error);
      }
    } else state.archiveProject(root, name, Date.now(), section);
    sendArchiveArea();
    send('toast', { message: `“${name}” is archived: nothing was closed or deleted. Archived, at the bottom of the projects, brings it back`, undo: { unarchive: root, hostId: section } });
  };
  /** Back in one section's list; `all`: an older mark without a section, which holds in every section. */
  const unarchiveProject = async (root: string, section: ProjectSection, all = false): Promise<void> => {
    const by = all ? null : archivingHostOf(root, section);
    if (by && by.host.archivedProjects?.().some((one) => one.root === root)) {
      try {
        await by.host.archiveProject!(by.projectId, false);
      } catch (error) {
        return t3Said(error);
      }
    }
    const name = nameOfProject(root);
    state.unarchiveProject(root, all ? undefined : section);
    if (!all) archiveUnhide(root, section);
    // A project whose folder was taken out (dissolved, closed, or never given one) gets its folder again: in the space
    // that holds it, else the one in front.
    if (!state.hasProjectFolder(root)) state.sharedProjectGroup(root, name);
    sendArchiveArea();
    t3Changed();
  };
  /**
   * The archived projects of a host the user removed from Mozel's Archived only: kept in the profile; the host keeps
   * the project and its conversations. Kept by section: `<host>|<root>` (`sectionKey`); a bare root (an older entry
   * without a section) holds in every section.
   */
  const archiveHiddenFile = path.join(userData, 'archive-hidden.json');
  let archiveHidden = new Set<string>();
  try {
    const kept = JSON.parse(readFileSync(archiveHiddenFile, 'utf8')) as unknown;
    if (Array.isArray(kept)) archiveHidden = new Set(kept.filter((one): one is string => typeof one === 'string' && (one.startsWith('/') || parseSectionKey(one, HOST_IDS) !== null)).slice(0, 2000));
  } catch {
    /* none yet */
  }
  const isArchiveHidden = (root: string, section: ProjectSection): boolean => archiveHidden.has(root) || archiveHidden.has(sectionKey(root, section));
  /** A project brought back in a section is no longer kept out of that section's Archived. */
  const archiveUnhide = (root: string, section: ProjectSection): void => {
    if (archiveHidden.delete(sectionKey(root, section))) void writeJsonFileAtomic(archiveHiddenFile, [...archiveHidden]).catch(() => undefined);
  };
  /** Whether a host other than this section's still lists the project, unarchived and not taken out of Mozel. */
  const shownElsewhere = (root: string, section: ProjectSection): boolean =>
    hosts.all().some((host) => host.id !== section && host.on && host.state().kind === 'connected' && host.projectList().some((project) => project.root === root && !project.archived) && !state.isProjectArchived(root, host.id) && !isArchiveHidden(root, host.id));
  /**
   * An archived project deleted from the right sidebar's Archived. A host's project only leaves Mozel's Archived (the
   * host keeps it with its conversations); one Mozel alone keeps is forgotten. Its folder on disk is never touched.
   * Asked first, in Mozel's own window.
   */
  const deleteArchivedProject = async (root: string, section: ProjectSection, all = false): Promise<void> => {
    const name = nameOfProject(root);
    const by = all ? null : archivingHostOf(root, section);
    // A host's project leaves Mozel's Archived only: the host keeps it with its conversations.
    const detail = by
      ? `It leaves Mozel’s Archived. ${by.host.name} keeps it with its conversations; its folder (${root}) is not touched.`
      : `Mozel forgets it. Its folder (${root}) and its files are not touched.`;
    const yes = await confirmed(destroyQuestion({ icon: 'trash', title: by ? `Remove “${name}” from Mozel?` : `Delete “${name}”?`, detail, deed: by ? 'Remove' : 'Delete' }), { at: 'window' });
    if (!yes) return;
    // Out of this section alone: another section that still lists the project keeps it, and its folders stay. Then
    // Mozel's own mark stays too (hidden from the Archived), so that the project does not come back into this section.
    const elsewhere = !all && shownElsewhere(root, section);
    if (by || elsewhere) {
      archiveHidden.add(sectionKey(root, section));
      void writeJsonFileAtomic(archiveHiddenFile, [...archiveHidden]).catch(() => undefined);
    }
    if (!elsewhere) {
      state.unarchiveProject(root, all ? undefined : section);
      for (const space of state.listSpaces()) for (const group of space.groups.filter((one) => one.root === root)) state.ungroup(group.id);
    }
    sendArchiveArea();
    t3Changed();
    send('toast', { message: by ? `“${name}” is out of Mozel’s Archived; ${by.host.name} keeps it` : `“${name}” is deleted; its folder on disk is as it was` });
  };
  /**
   * The host-less folders retired by the tidy: not shown on the left, nothing deleted. Read at every start, so that
   * removing the file brings them back.
   */
  const retiredFile = path.join(userData, 'retired-folders.json');
  const retiredFolders: Array<{ root: string; name: string; at: number; why: string }> = (() => {
    try {
      const raw = JSON.parse(readFileSync(retiredFile, 'utf8')) as { folders?: unknown };
      return Array.isArray(raw.folders) ? raw.folders.filter((one): one is { root: string; name: string; at: number; why: string } => typeof one === 'object' && one !== null && typeof (one as { root?: unknown }).root === 'string').slice(0, 2000) : [];
    } catch {
      return [];
    }
  })();
  /** What the right sidebar's Archived holds: Mozel's marks, the hosts' archived projects, the folders taken out, the hosts' archived conversations. */
  const archiveArea = (): ArchiveArea => {
    const projects: ArchiveArea['projects'] = [];
    const seen = new Set<string>();
    const live = hosts.all().filter((host) => host.on && host.state().kind === 'connected');
    // One row per project and section: the same folder archived under T3 and under Orca is two rows, each its host's.
    const roots = new Set<string>();
    for (const one of state.listArchivedProjects()) {
      const section = (one.hostId ?? null) as ProjectSection;
      const all = one.hostId === undefined;
      const key = all ? `*|${one.root}` : sectionKey(one.root, section);
      roots.add(one.root);
      if ((all ? archiveHidden.has(one.root) : isArchiveHidden(one.root, section)) || seen.has(key)) continue;
      seen.add(key);
      projects.push({ root: one.root, name: one.name, hostId: section, at: one.archivedAt, away: false, ...(all ? { all: true } : {}) });
    }
    for (const host of live)
      for (const project of host.archivedProjects?.() ?? []) {
        roots.add(project.root);
        if (seen.has(sectionKey(project.root, host.id)) || isArchiveHidden(project.root, host.id)) continue;
        seen.add(sectionKey(project.root, host.id));
        projects.push({ root: project.root, name: project.title.trim().slice(0, 80) || path.basename(project.root), hostId: host.id, at: project.updatedAt, away: false });
      }
    // A host's project that was given its folder once and has none now: it was dissolved or closed before.
    if (deps.t3Placed)
      for (const host of live) {
        const scratch = host.scratchProject();
        for (const project of host.projectList()) {
          if (project.id === scratch?.id || seen.has(sectionKey(project.root, host.id)) || isArchiveHidden(project.root, host.id) || !deps.t3Placed.has(placedKey(host, project.id)) || state.hasProjectFolder(project.root)) continue;
          seen.add(sectionKey(project.root, host.id));
          roots.add(project.root);
          projects.push({ root: project.root, name: project.title.trim().slice(0, 80) || path.basename(project.root), hostId: host.id, at: project.updatedAt, away: true });
        }
      }
    projects.sort((a, b) => b.at - a.at);
    for (const space of state.listSpaces()) for (const group of space.groups) if (group.root !== null) roots.add(group.root);
    for (const host of live) for (const project of host.projectList()) roots.add(project.root);
    // Mozel's own helper asks (`mozelAi.ask`: a title, a summary, a suggestion) are Mozel's plumbing, archived when done:
    // never listed as the user's conversations.
    const threads = live
      .flatMap((host) => [...roots].flatMap((root) => host.archivedOf(root).filter((entry) => !isHelperThread(host.line(entry.threadId), entry.title)).map((entry) => ({ threadId: entry.threadId, title: entry.title, root, at: entry.at, hostId: host.id }))))
      .sort((a, b) => b.at - a.at)
      .slice(0, 300);
    return { projects, threads, retired: retiredFolders.map((one) => one.root) };
  };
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
  // A folder made or taken out, a host's list changed: told at most four times a second.
  deps.archiveAreaSoon = () => {
    if (archiveAreaTimer) return;
    archiveAreaTimer = setTimeout(() => {
      archiveAreaTimer = null;
      sendArchiveArea();
    }, 250);
  };
  state.on('change', () => deps.archiveAreaSoon());

  return {
    nameOfProject, projectRootOfThread, intoTray, intoTrayOf, keepTrays, archiveProject, unarchiveProject, deleteArchivedProject, retiredFile,
    retiredFolders, archiveArea, sendArchiveArea,
  };
}
