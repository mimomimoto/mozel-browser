// What the right sidebar keeps above its host lists: a row of tiles at its top,
// as the left's favorites, each a project; and pinned rows under them, as the left's pinned section, each a project, a
// conversation or one page of a project. What is kept here stands only here: it leaves the host lists below (one place
// per thing).
//
// The pinboard is the profile's, as the right sidebar's registry is: one list, the same in every space and every window.
// It names what it keeps by what lasts (a project by its root, a conversation by its thread, a page by its project's root
// and the page), never by a tab's id: a host that is turned off closes its conversations' tabs, and their places here
// stay, drawn dimmed with the words of why, until the host is back.

import { HOST_INFO, hostOfConversation, isHostId, type AgentHostCard, type AgentHostId } from './agent-hosts.ts';
import { ID_PATTERN, PROJECT_PAGES, type ProjectPage } from './ipc.ts';

/** A tile at the top (a favorite: a project only) or a row under the pin's rule. */
export type PinboardPlace = 'favorite' | 'pinned';
export const PINBOARD_PLACES: readonly PinboardPlace[] = ['favorite', 'pinned'];

export type PinboardRef =
  | { kind: 'project'; root: string }
  | { kind: 'conversation'; threadId: string }
  | { kind: 'page'; root: string; page: ProjectPage };

export interface PinboardEntry {
  id: string;
  place: PinboardPlace;
  ref: PinboardRef;
  /** Its name when it was last seen: what it says while what it names is not there (its host off). */
  title: string;
  /** The project it belongs to (a conversation's, where known; a project's and a page's own). */
  root: string | null;
  /** The host it was of when it was kept: whose words say why it is away. */
  hostId: AgentHostId | null;
}

/** What is put on the pinboard: an entry without its id and place. */
export type PinboardThing = Pick<PinboardEntry, 'ref' | 'title' | 'root' | 'hostId'>;

/** At most this many in each place. */
export const PINBOARD_MAX = 48;
const TITLE_MAX = 200;
const ROOT_MAX = 4096;

const isRoot = (value: unknown): value is string => typeof value === 'string' && value.startsWith('/') && value.length <= ROOT_MAX;
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64 && ID_PATTERN.test(value);

/** One key for what an entry names: two entries never name the same thing. */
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

/** The pinboard read from a file; null when the file has none (a file from before: its pins are carried over, `fromPersisted`). */
export function parsePinboard(raw: unknown): PinboardEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out: PinboardEntry[] = [];
  const seen = new Set<string>();
  const ids = new Set<string>();
  for (const one of raw) {
    if (typeof one !== 'object' || one === null) continue;
    const r = one as Record<string, unknown>;
    const ref = refFrom(r['ref']);
    if (!ref || !isId(r['id']) || ids.has(r['id']) || !(PINBOARD_PLACES as readonly unknown[]).includes(r['place'])) continue;
    const key = pinboardKey(ref);
    if (seen.has(key)) continue;
    // A favorite is a project: a conversation or a page an older file keeps as a tile is a pinned row now.
    const place: PinboardPlace = ref.kind === 'project' ? (r['place'] as PinboardPlace) : 'pinned';
    if (out.filter((entry) => entry.place === place).length >= PINBOARD_MAX) continue;
    seen.add(key);
    ids.add(r['id']);
    out.push({
      id: r['id'],
      place,
      ref,
      title: typeof r['title'] === 'string' ? r['title'].slice(0, TITLE_MAX) : '',
      root: ref.kind === 'conversation' ? (isRoot(r['root']) ? r['root'] : null) : ref.root,
      hostId: typeof r['hostId'] === 'string' && isHostId(r['hostId']) ? r['hostId'] : null,
    });
  }
  return [...pinboardIn(out, 'favorite'), ...pinboardIn(out, 'pinned')];
}

/** What one place holds, in its order. */
export function pinboardIn(board: readonly PinboardEntry[], place: PinboardPlace): PinboardEntry[] {
  return board.filter((entry) => entry.place === place);
}

/** The entry that names this, in either place. */
export function findOnPinboard(board: readonly PinboardEntry[], ref: PinboardRef): PinboardEntry | undefined {
  const key = pinboardKey(ref);
  return board.find((entry) => pinboardKey(entry.ref) === key);
}

/**
 * Puts something on the pinboard at `index` of `place` (its end when null). What is there already, in either place,
 * moves (it keeps its id: one place per thing); its name and host are brought up to date when given.
 */
export function pinOnBoard(board: readonly PinboardEntry[], what: PinboardThing, place: PinboardPlace, index: number | null, makeId: () => string): { board: PinboardEntry[]; entry: PinboardEntry } {
  if (place === 'favorite' && what.ref.kind !== 'project') throw new Error('Only a project can be a favorite here: pin a conversation or a page instead');
  const had = findOnPinboard(board, what.ref);
  const entry: PinboardEntry = {
    id: had?.id ?? makeId(),
    place,
    ref: what.ref,
    title: (what.title || had?.title || '').slice(0, TITLE_MAX),
    root: what.ref.kind === 'conversation' ? (what.root ?? had?.root ?? null) : what.ref.root,
    hostId: what.hostId ?? had?.hostId ?? null,
  };
  const rest = board.filter((one) => one !== had);
  const there = pinboardIn(rest, place);
  if (there.length >= PINBOARD_MAX) throw new Error(place === 'favorite' ? `At most ${PINBOARD_MAX} favorites` : `At most ${PINBOARD_MAX} pinned rows`);
  const at = Math.max(0, Math.min(there.length, index ?? there.length));
  there.splice(at, 0, entry);
  const favorites = place === 'favorite' ? there : pinboardIn(rest, 'favorite');
  const pinned = place === 'pinned' ? there : pinboardIn(rest, 'pinned');
  return { board: [...favorites, ...pinned], entry };
}

/** The pinboard without this entry. */
export function takeOffBoard(board: readonly PinboardEntry[], id: string): PinboardEntry[] {
  return board.filter((entry) => entry.id !== id);
}

/** An entry moved to `index` of `place` (the other place, or within its own). */
export function moveOnBoard(board: readonly PinboardEntry[], id: string, place: PinboardPlace, index: number): PinboardEntry[] {
  const entry = board.find((one) => one.id === id);
  if (!entry) return [...board];
  return pinOnBoard(board, entry, place, index, () => id).board;
}

/** The last part of a folder's path: a project's name where nothing better is known. */
const baseName = (root: string): string => root.split('/').filter(Boolean).at(-1) ?? root;

/** The name an entry is shown by: a page with its project's name. */
export function pinboardTitle(entry: Pick<PinboardEntry, 'ref' | 'title'>, pageTitle: (page: ProjectPage) => string): string {
  if (entry.ref.kind === 'page') return `${entry.title || baseName(entry.ref.root)} · ${pageTitle(entry.ref.page)}`;
  return entry.title || (entry.ref.kind === 'project' ? baseName(entry.ref.root) : 'Conversation');
}

/** The host an entry is of: a conversation's by its id, else the one it was kept with. */
export function pinboardHost(entry: Pick<PinboardEntry, 'ref' | 'hostId'>): AgentHostId | null {
  return entry.ref.kind === 'conversation' ? (hostOfConversation(entry.ref.threadId)?.hostId ?? entry.hostId) : entry.hostId;
}

/**
 * Why an entry cannot be opened now, in a few words (its tile's tooltip, its row's trail), or null when it can: its host is
 * off or out of reach, or (a conversation) its tab is not there while its host is.
 */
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
