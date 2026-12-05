// What the page of one window may act on. Each window shows one space; a call from its chrome
// page that names a tab, a split, a folder or a space that another window shows is refused, except the calls that go
// there (which bring that window to the front). The IPC router asks this for every call of a window's page.
//
// Pure: no Electron. Only the fields a call names at its top are read (`itemId`, `itemIds`, `splitId`, `groupId`,
// `spaceId`); what a call carries deeper (a palette result's action) is decided where it is run.

/** Calls that go to what they name: a tab or a space of another window brings that window to the front. */
export const GOES_THERE: ReadonlySet<string> = new Set(['item:activate', 'space:activate', 'split:activate']);

/**
 * Calls whose `spaceId` names where something goes or how the strip is ordered, not a space that is changed: a tab or
 * a folder moved into another space, a library entry given to one, a disc's place in the strip, the disc's menu (which
 * offers only "Show Its Window" for a space another window shows).
 */
export const SPACE_AS_PLACE: ReadonlySet<string> = new Set([
  'item:move-to-space',
  'favorite:space',
  'bookmark:space',
  'bookmark:folder-space',
  'group:move-space',
  'split:move-space',
  'space:move',
  'space:context-menu',
]);

export interface SpaceLookup {
  /** The space the sender's window shows (null: the sender is not a window's page, and nothing is refused). */
  own: string | null;
  spaceOfItem: (itemId: string) => string | null;
  spaceOfSplit: (splitId: string) => string | null;
  spaceOfGroup: (groupId: string) => string | null;
  /** Another window than the sender's shows this space. */
  shownElsewhere: (spaceId: string) => boolean;
}

export const OTHER_WINDOW_REFUSAL = 'Rejected: that is shown in another window';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The spaces a call names at its top, each with what named it. */
export function spacesNamed(channel: string, request: unknown, look: SpaceLookup): string[] {
  if (!isRecord(request)) return [];
  const out: string[] = [];
  const add = (spaceId: string | null): void => {
    if (spaceId !== null && !out.includes(spaceId)) out.push(spaceId);
  };
  const itemId = request['itemId'];
  if (typeof itemId === 'string') add(look.spaceOfItem(itemId));
  const itemIds = request['itemIds'];
  if (Array.isArray(itemIds)) for (const id of itemIds) if (typeof id === 'string') add(look.spaceOfItem(id));
  if (typeof request['splitId'] === 'string') add(look.spaceOfSplit(request['splitId']));
  if (typeof request['groupId'] === 'string') add(look.spaceOfGroup(request['groupId']));
  if (typeof request['spaceId'] === 'string' && !SPACE_AS_PLACE.has(channel)) add(request['spaceId']);
  return out;
}

/** Why a window's page may not make this call, or null when it may. */
export function refusal(channel: string, request: unknown, look: SpaceLookup): string | null {
  if (look.own === null || GOES_THERE.has(channel)) return null;
  for (const spaceId of spacesNamed(channel, request, look)) if (spaceId !== look.own && look.shownElsewhere(spaceId)) return OTHER_WINDOW_REFUSAL;
  return null;
}

/** A window's title in the Window menu and the Dock: its space's name, and that it is private. */
export function windowTitle(space: { name: string; private: boolean } | undefined): string {
  if (!space) return 'Mozel';
  const name = space.name.replace(/\s+/g, ' ').trim() || (space.private ? 'Private' : 'Space');
  return space.private && !/private/i.test(name) ? `${name} (Private)` : name;
}
