// The right sidebar's pinboard above the host lists: pinned rows (a project, a conversation, or one page of a
// project). A pinned item is shown only here, not in the host lists below.
//
// The pinboard belongs to the profile: one list in every space and window. Entries are keyed by what lasts (a project's
// root, a conversation's thread, a page's project root and page), never by tab id: a host that is turned off closes its
// conversation tabs, and their entries stay, dimmed with the reason, until the host is back.

import { HOST_INFO, hostOfConversation, isHostId, type AgentHostCard, type AgentHostId } from './agent-hosts.ts';
import { ID_PATTERN, PROJECT_PAGES, type ProjectPage } from './ipc.ts';

type PinboardRef =
  | { kind: 'project'; root: string }
  | { kind: 'conversation'; threadId: string }
  | { kind: 'page'; root: string; page: ProjectPage };

/** A pinned row. */
export interface PinboardEntry {
  id: string;
  ref: PinboardRef;
  /** The name when last seen, shown while the target is unavailable (its host off). */
  title: string;
  /** The project it belongs to (known for a conversation; a project's or page's own). */
  root: string | null;
  /** The host it belonged to when pinned, used to say why it is unavailable. */
  hostId: AgentHostId | null;
}

export type PinboardThing = Pick<PinboardEntry, 'ref' | 'title' | 'root' | 'hostId'>;

/** Maximum pinned rows. */
const PINBOARD_MAX = 48;
const TITLE_MAX = 200;
const ROOT_MAX = 4096;

const isRoot = (value: unknown): value is string => typeof value === 'string' && value.startsWith('/') && value.length <= ROOT_MAX;
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64 && ID_PATTERN.test(value);

/** One key per target: two entries never name the same thing. */
export function pinboardKey(ref: PinboardRef): string {
  switch (ref.kind) {
    case 'project':
      return `project:${ref.root}`;
    case 'conversation':
      return `conversation:${ref.threadId}`;
    case 'page':
      return `page:${ref.page}:${ref.root}`;
  }
}

function refFrom(raw: unknown): PinboardRef | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r['kind'] === 'project' && isRoot(r['root'])) return { kind: 'project', root: r['root'] };
  if (r['kind'] === 'conversation' && isId(r['threadId'])) return { kind: 'conversation', threadId: r['threadId'] };
  if (r['kind'] === 'page' && isRoot(r['root']) && (PROJECT_PAGES as readonly unknown[]).includes(r['page'])) return { kind: 'page', root: r['root'], page: r['page'] as ProjectPage };
  return null;
}

/**
 * The pinboard read from a file; null when the file has none (an older file's pins are carried over by `fromPersisted`).
 * An older file's right-sidebar favorites (`place: 'favorite'`, tiles that are no longer made) are left out.
 */
export function parsePinboard(raw: unknown): PinboardEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out: PinboardEntry[] = [];
  const seen = new Set<string>();
  const ids = new Set<string>();
  for (const one of raw) {
    if (typeof one !== 'object' || one === null) continue;
    const r = one as Record<string, unknown>;
    if (r['place'] !== undefined && r['place'] !== 'pinned') continue;
    const ref = refFrom(r['ref']);
    if (!ref || !isId(r['id']) || ids.has(r['id'])) continue;
    const key = pinboardKey(ref);
    if (seen.has(key) || out.length >= PINBOARD_MAX) continue;
    seen.add(key);
    ids.add(r['id']);
    out.push({
      id: r['id'],
      ref,
      title: typeof r['title'] === 'string' ? r['title'].slice(0, TITLE_MAX) : '',
      root: ref.kind === 'conversation' ? (isRoot(r['root']) ? r['root'] : null) : ref.root,
      hostId: typeof r['hostId'] === 'string' && isHostId(r['hostId']) ? r['hostId'] : null,
    });
  }
  return out;
}

export function findOnPinboard(board: readonly PinboardEntry[], ref: PinboardRef): PinboardEntry | undefined {
  const key = pinboardKey(ref);
  return board.find((entry) => pinboardKey(entry.ref) === key);
}

/** Pins at `index` (the end when null). An existing entry for the same target moves and keeps its id; its name and host are updated when given. */
export function pinOnBoard(board: readonly PinboardEntry[], what: PinboardThing, index: number | null, makeId: () => string): { board: PinboardEntry[]; entry: PinboardEntry } {
  const had = findOnPinboard(board, what.ref);
  const entry: PinboardEntry = {
    id: had?.id ?? makeId(),
    ref: what.ref,
    title: (what.title || had?.title || '').slice(0, TITLE_MAX),
    root: what.ref.kind === 'conversation' ? (what.root ?? had?.root ?? null) : what.ref.root,
    hostId: what.hostId ?? had?.hostId ?? null,
  };
  const rest = board.filter((one) => one !== had);
  if (rest.length >= PINBOARD_MAX) throw new Error(`At most ${PINBOARD_MAX} pinned rows`);
  const at = Math.max(0, Math.min(rest.length, index ?? rest.length));
  rest.splice(at, 0, entry);
  return { board: rest, entry };
}

export function takeOffBoard(board: readonly PinboardEntry[], id: string): PinboardEntry[] {
  return board.filter((entry) => entry.id !== id);
}

export function moveOnBoard(board: readonly PinboardEntry[], id: string, index: number): PinboardEntry[] {
  const entry = board.find((one) => one.id === id);
  if (!entry) return [...board];
  return pinOnBoard(board, entry, index, () => id).board;
}

/** The last segment of a folder path: a project's name when nothing better is known. */
const baseName = (root: string): string => root.split('/').filter(Boolean).at(-1) ?? root;

/** The entry's display name; a page includes its project's name. */
export function pinboardTitle(entry: Pick<PinboardEntry, 'ref' | 'title'>, pageTitle: (page: ProjectPage) => string): string {
  if (entry.ref.kind === 'page') return `${entry.title || baseName(entry.ref.root)} · ${pageTitle(entry.ref.page)}`;
  return entry.title || (entry.ref.kind === 'project' ? baseName(entry.ref.root) : 'Conversation');
}

/** The entry's host: a conversation's by its id, else the one it was pinned with. */
function pinboardHost(entry: Pick<PinboardEntry, 'ref' | 'hostId'>): AgentHostId | null {
  return entry.ref.kind === 'conversation' ? (hostOfConversation(entry.ref.threadId)?.hostId ?? entry.hostId) : entry.hostId;
}

/** Why an entry cannot be opened now (the row's trail), or null: its host is off or unreachable, or a conversation's tab is missing while its host is up. */
export function pinboardAway(entry: Pick<PinboardEntry, 'ref' | 'hostId'>, cards: readonly Pick<AgentHostCard, 'hostId' | 'name' | 'enabled' | 'kind'>[], live: boolean): string | null {
  const hostId = pinboardHost(entry);
  const card = hostId ? cards.find((one) => one.hostId === hostId) : undefined;
  const name = card?.name ?? (hostId ? HOST_INFO[hostId].name : '');
  if (hostId && (!card || !card.enabled || card.kind === 'off')) return `${name} is off`;
  if (card && card.kind !== 'connected' && !live) {
    if (card.kind === 'not-running') return `${name} is not running`;
    if (card.kind === 'needs-pairing') return `${name} is not paired yet`;
    if (card.kind === 'connecting') return `Connecting to ${name}…`;
    return `${name} cannot be reached`;
  }
  if (entry.ref.kind === 'conversation' && !live) return 'Not open: settled, or gone from its host';
  return null;
}
