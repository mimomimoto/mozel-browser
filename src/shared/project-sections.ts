// A project's place in the right sidebar is a host's section, not a folder. A folder that is a
// project of both T3 Code and Orca appears twice, once under each host, and archiving, restoring,
// folding or starting in one affects only that one. Projects no host knows are in Mozel's own
// section, `null`.
//
// What belongs to the folder stays shared: its tabs on the left (its tray), its icon, its files'
// settings page (skills, MCP servers, scripts).

import type { AgentHostId } from './agent-hosts.ts';

/** A project's section: a host's id, or null for Mozel's own projects. */
export type ProjectSection = AgentHostId | null;

/** A mark that hides a project from a section's list. `hostId` names the section; an older mark without it applies to every section. */
export interface SectionMark {
  root: string;
  hostId?: string | null;
}

/** A project's key in one section: the section, then the folder. */
export function sectionKey(root: string, section: ProjectSection): string {
  return `${section ?? '-'}|${root}`;
}

/** The section and folder of a key (inverse of `sectionKey`); null for an invalid key. */
export function parseSectionKey(key: string, hosts: readonly string[]): { root: string; section: ProjectSection } | null {
  const bar = key.indexOf('|');
  if (bar <= 0) return null;
  const head = key.slice(0, bar);
  const root = key.slice(bar + 1);
  if (root === '') return null;
  if (head === '-') return { root, section: null };
  return hosts.includes(head) ? { root, section: head as AgentHostId } : null;
}

export function markedIn(marks: readonly SectionMark[], root: string, section: ProjectSection): boolean {
  return marks.some((mark) => mark.root === root && (mark.hostId === undefined || (mark.hostId ?? null) === section));
}

/** A project's sections: each host that knows it, unless that section hides it; a project no host knows is in Mozel's own section unless hidden there. Hosts keep their given order. */
export function shownSections(root: string, knownBy: readonly AgentHostId[], marks: readonly SectionMark[]): ProjectSection[] {
  if (knownBy.length === 0) return markedIn(marks, root, null) ? [] : [null];
  return [...new Set(knownBy)].filter((host) => !markedIn(marks, root, host));
}

/** Whether a project's folder is folded in a host's section: its own fold there, else the folder's. */
export function foldedUnder(group: { collapsed: boolean; hostFolds?: Partial<Record<AgentHostId, boolean>> }, section: ProjectSection): boolean {
  return section === null ? group.collapsed : (group.hostFolds?.[section] ?? group.collapsed);
}

/** A host as the sections need it: on or off, its projects' roots and names. */
interface SectionHost {
  hostId: AgentHostId;
  enabled: boolean;
  roots: readonly string[];
  titles?: Readonly<Record<string, string>>;
}

/** Projects offered to start in (the desk's shelf and All projects…): a folder known to two hosts is two choices, each with that host's name for it, in host order; a folder no host knows is one choice in Mozel's section (null). */
export function projectsByHost<T extends { root: string; name: string }>(projects: readonly T[], hosts: readonly SectionHost[]): Array<T & { hostId: ProjectSection }> {
  const out: Array<T & { hostId: ProjectSection }> = [];
  for (const project of projects) {
    const own = hosts.filter((host) => host.enabled && host.roots.includes(project.root));
    if (own.length === 0) out.push({ ...project, hostId: null });
    for (const host of own) out.push({ ...project, name: host.titles?.[project.root] ?? project.name, hostId: host.hostId });
  }
  return out;
}

/** The section for a choice of this folder: the wanted one when the folder is a project there, else its first. */
export function sectionFor(choices: ReadonlyArray<{ root: string; hostId: ProjectSection }>, root: string, wanted: ProjectSection | undefined): ProjectSection {
  const of = choices.filter((one) => one.root === root);
  if (wanted !== undefined && of.some((one) => one.hostId === wanted)) return wanted;
  return of[0]?.hostId ?? null;
}

/**
 * Whether the desk may pick this folder by itself when nothing in front names a project (a page, a
 * terminal at home). Not a scratch folder (Mozel's own, for tasks without a project), not under the
 * system's /tmp (wiped at every start), not in T3's own home (its "No project" folders and worktrees).
 * Such a folder can still be chosen by a press.
 */
export function choosableByItself(root: string, scratch: string | null): boolean {
  const norm = root.replace(/\\/g, '/').replace(/\/+$/, '');
  if (scratch) {
    const own = scratch.replace(/\\/g, '/').replace(/\/+$/, '');
    if (norm === own || norm.startsWith(`${own}/`)) return false;
  }
  if (/^(\/private)?\/tmp(\/|$)/.test(norm)) return false;
  if (/\/\.t3(\/|$)/.test(norm)) return false;
  return true;
}
