// The right sidebar's Archived, under its rule at the bottom of the projects. Unfolded: each project out of the list
// (archived, or a folder taken out before) with its Unarchive, and the hosts' archived conversations by project, each
// with Unarchive and Delete… (asked first). One level, no list inside a list: a project's line, its conversations
// under it.
import type { ArchiveArea } from '../../shared/ipc.ts';
import type { ProjectIcons } from '../../shared/project-icons.ts';
import { h, icon } from '../lib/dom.ts';
import { projectMarkOf } from '../lib/project-mark.ts';

/** A row's key by its section: `shared/project-sections.ts`'s, for a host id main gave as a word. */
const sectionKey = (root: string, hostId: string | null): string => `${hostId ?? '-'}|${root}`;

export interface ArchiveRowActions {
  /** Back in the list of the section it was archived in: `hostId` that host's, null Mozel's own; `all`, an older mark. */
  unarchiveProject: (root: string, hostId: string | null, all: boolean) => void;
  /** Deleted for good (asked first; its folder on disk is never touched), in its section alone. */
  deleteProject: (root: string, hostId: string | null, all: boolean) => void;
  unarchiveThread: (threadId: string) => void;
  deleteThread: (threadId: string) => void;
  /** A host's name and mark, for the row of a project archived in that host's section. */
  hostOf?: (hostId: string) => { name: string; mark: string | null } | null;
}

/** When something went, in words for a tooltip ("archived 3 days ago"). */
function when(at: number, now = Date.now()): string {
  if (at <= 0) return '';
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/** The last folder of a root, for a project the area names by nothing else. */
const baseName = (root: string): string => root.split(/[\\/]/).filter(Boolean).pop() ?? root;

/**
 * The rows of the area, top to bottom: the archived projects (the newest first), each followed by its archived
 * conversations; then the projects still in the list that have archived conversations, by their newest one.
 * `names` gives a project in the list its folder's name.
 */
export function archiveRows(area: ArchiveArea, icons: ProjectIcons, names: ReadonlyMap<string, string>, acts: ArchiveRowActions): HTMLElement[] {
  const rows: HTMLElement[] = [];
  // By section: a host's archived conversations stand under that host's row of the project, never another's.
  const threadsOf = new Map<string, ArchiveArea['threads']>();
  for (const thread of area.threads) threadsOf.set(sectionKey(thread.root, thread.hostId), [...(threadsOf.get(sectionKey(thread.root, thread.hostId)) ?? []), thread]);
  const out = new Set(area.projects.map((project) => sectionKey(project.root, project.hostId)));
  const twice = new Map<string, number>();
  for (const key of new Set([...out, ...threadsOf.keys()])) {
    const root = key.slice(key.indexOf('|') + 1);
    twice.set(root, (twice.get(root) ?? 0) + 1);
  }
  const button = (cls: string, title: string, label: string, run: () => void, ...kids: Array<Node | string>): HTMLElement =>
    h('button', { class: `parch-act ${cls}`, type: 'button', title, attrs: { 'aria-label': label }, on: { click: (event) => { event.stopPropagation(); run(); } } }, ...kids);
  const head = (root: string, name: string, hostId: string | null, archived: { at: number; away: boolean; all: boolean } | null): HTMLElement => {
    const host = hostId !== null ? (acts.hostOf?.(hostId) ?? null) : null;
    // Its host named in words where the folder has a row under another host too; its mark says it always.
    const under = host && (twice.get(root) ?? 0) > 1 ? ` under ${host.name}` : '';
    const says = archived === null ? `${name}${under}: in the list; its archived conversations follow` : archived.away ? `${name}${under}: its folder was taken out of the list before. Unarchive gives it back` : `${name}${under}: archived ${when(archived.at)}. Nothing in it was closed or deleted`;
    const all = archived?.all === true;
    return h(
      'div',
      { class: `parch-row parch-project${archived === null ? ' in-list' : ''}`, title: says, dataset: { id: `archived:${root}`, host: hostId ?? '' } },
      h('span', { class: 'ico', attrs: { 'aria-hidden': 'true' } }, projectMarkOf(icons, root, 14)),
      h('span', { class: 'label' }, name),
      // Whose section it is in: the host's mark, as the host's rule wears it.
      host?.mark ? h('img', { class: 'parch-host', attrs: { alt: host.name, title: host.name, src: host.mark, width: '12', height: '12', draggable: 'false' } }) : null,
      archived !== null
        ? h(
            'span',
            { class: 'parch-acts' },
            button('parch-unarchive', `Unarchive ${name}${under}: back in the list`, `Unarchive ${name}${under}`, () => acts.unarchiveProject(root, hostId, all), 'Unarchive'),
            button('parch-delete', `Delete ${name}${under}… (asks first; its folder on disk is not touched)`, `Delete ${name}${under}`, () => acts.deleteProject(root, hostId, all), icon('trash', 12)),
          )
        : null,
    );
  };
  const thread = (one: ArchiveArea['threads'][number]): HTMLElement =>
    h(
      'div',
      { class: 'parch-row parch-thread', title: `${one.title}: archived ${when(one.at)}`, dataset: { id: `archived-thread:${one.threadId}` } },
      h('span', { class: 'ico', attrs: { 'aria-hidden': 'true' } }, icon('bot', 12)),
      h('span', { class: 'label' }, one.title),
      h(
        'span',
        { class: 'parch-acts' },
        button('parch-unarchive', `Unarchive “${one.title}”: its row again`, `Unarchive ${one.title}`, () => acts.unarchiveThread(one.threadId), 'Unarchive'),
        button('parch-delete', `Delete “${one.title}”… (asks first)`, `Delete ${one.title}`, () => acts.deleteThread(one.threadId), icon('trash', 12)),
      ),
    );
  for (const project of area.projects) {
    rows.push(head(project.root, project.name || baseName(project.root), project.hostId, { at: project.at, away: project.away, all: project.all === true }));
    for (const one of threadsOf.get(sectionKey(project.root, project.hostId)) ?? []) rows.push(thread(one));
  }
  // Projects in the list with conversations archived: in the order of their newest one (the threads come newest first).
  for (const [key, threads] of threadsOf) {
    if (out.has(key) || threads.length === 0) continue;
    const { root, hostId } = threads[0]!;
    rows.push(head(root, names.get(root) ?? baseName(root), hostId, null));
    for (const one of threads) rows.push(thread(one));
  }
  return rows;
}
