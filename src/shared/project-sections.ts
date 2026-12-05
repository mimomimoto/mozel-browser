// A project's place in the right sidebar is a host's section, not a folder. One folder that is a
// project of T3 Code and of Orca stands twice, once under each host's mark, and what is done to one of them (archived,
// brought back, taken out of Mozel's Archived, folded, started in) is done to that one alone. Mozel's own section, the
// projects no host knows, is the section `null`.
//
// What truly belongs to the folder stays the folder's: its tabs on the left (its tray), the icon the user gave it, the
// settings page of its files (skills, MCP servers, scripts).

import type { AgentHostId } from './agent-hosts.ts';

/** The section a project stands in: a host's (its id), or Mozel's own projects (null). */
export type ProjectSection = AgentHostId | null;

/**
 * A mark that takes a project out of a section's list: `hostId` names the section; absent, the mark is one from before
 * the sections had marks of their own, and it holds in every section (as it did when it was made).
 */
export interface SectionMark {
  root: string;
  hostId?: string | null;
}

/** The key of a project in one section: the section, then the folder. */
export function sectionKey(root: string, section: ProjectSection): string {
  return `${section ?? '-'}|${root}`;
}

/** The section and folder a key names (`sectionKey`'s inverse); null for a key that is not one. */
export function parseSectionKey(key: string, hosts: readonly string[]): { root: string; section: ProjectSection } | null {
  const bar = key.indexOf('|');
  if (bar <= 0) return null;
  const head = key.slice(0, bar);
  const root = key.slice(bar + 1);
  if (root === '') return null;
  if (head === '-') return { root, section: null };
  return hosts.includes(head) ? { root, section: head as AgentHostId } : null;
}

/** Whether a mark takes the project out of this section. */
export function markedIn(marks: readonly SectionMark[], root: string, section: ProjectSection): boolean {
  return marks.some((mark) => mark.root === root && (mark.hostId === undefined || (mark.hostId ?? null) === section));
}

/**
 * The sections a project stands in: each host that knows it, unless that host's section has a mark for it; a project no
 * host knows stands in Mozel's own section, unless it has a mark there. Hosts keep the order they were given in.
 */
export function shownSections(root: string, knownBy: readonly AgentHostId[], marks: readonly SectionMark[]): ProjectSection[] {
  if (knownBy.length === 0) return markedIn(marks, root, null) ? [] : [null];
  return [...new Set(knownBy)].filter((host) => !markedIn(marks, root, host));
}

/** Whether a project's folder is folded in a host's section: its own fold there, else the folder's. */
export function foldedUnder(group: { collapsed: boolean; hostFolds?: Partial<Record<AgentHostId, boolean>> }, section: ProjectSection): boolean {
  return section === null ? group.collapsed : (group.hostFolds?.[section] ?? group.collapsed);
}

/** A host as the sections see it: whether it is on, the roots of its projects, their names. */
export interface SectionHost {
  hostId: AgentHostId;
  enabled: boolean;
  roots: readonly string[];
  titles?: Readonly<Record<string, string>>;
}

/**
 * The projects a list offers to begin in (the desk's shelf and its All projects…): a folder that is a project of
 * two hosts is two choices, each its host's with the host's name for it, in the hosts' order; a folder no host knows is
 * one choice of Mozel's own (null).
 */
export function projectsByHost<T extends { root: string; name: string }>(projects: readonly T[], hosts: readonly SectionHost[]): Array<T & { hostId: ProjectSection }> {
  const out: Array<T & { hostId: ProjectSection }> = [];
  for (const project of projects) {
    const own = hosts.filter((host) => host.enabled && host.roots.includes(project.root));
    if (own.length === 0) out.push({ ...project, hostId: null });
    for (const host of own) out.push({ ...project, name: host.titles?.[project.root] ?? project.name, hostId: host.hostId });
  }
  return out;
}

/** The section a choice of this folder stands in: the one wanted where the folder is a project there, else its first. */
export function sectionFor(choices: ReadonlyArray<{ root: string; hostId: ProjectSection }>, root: string, wanted: ProjectSection | undefined): ProjectSection {
  const of = choices.filter((one) => one.root === root);
  if (wanted !== undefined && of.some((one) => one.hostId === wanted)) return wanted;
  return of[0]?.hostId ?? null;
}

/**
 * Whether the desk may choose this folder by itself, when nothing in front names a project (a page, a terminal at
 * home): not a scratch folder (Mozel's own, for the tasks without a project), not a folder of the system's /tmp (wiped
 * at every start, and where the T3 stand-in of the suites keeps its project, `/tmp/t3-fixture/proj`), not one in T3's
 * own home (its "No project" folders and its worktrees). Such a folder can still be chosen by a press.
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
