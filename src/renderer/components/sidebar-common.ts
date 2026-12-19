// What the sidebar's parts share: an entry of a folder or of the list, the key of a row for the list's FLIP, and how
// long the list keeps following the row of a tab that came to the front.

import type { Item, Split } from '../../shared/ipc.ts';

/** An entry of a folder (or the list): a plain tab or a whole split. */
export type SidebarEntry = { kind: 'item'; item: Item } | { kind: 'split'; split: Split };

/** How long the list keeps following the row of a tab that just came to the front. */
export const FOLLOW_MS = 800;

/** A row's key for the list's FLIP: a tab's id, or its split's. */
export const listKey = (el: HTMLElement): string | null => el.dataset['id'] ?? (el.dataset['split'] ? `split:${el.dataset['split']}` : (el.dataset['flip'] ?? null));
