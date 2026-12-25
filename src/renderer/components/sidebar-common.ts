// What the sidebar's parts share: an entry of a folder or of the list, and how long the list keeps following the row of
// a tab that came to the front.

import type { Item, Split } from '../../shared/ipc.ts';

/** An entry of a folder (or the list): a plain tab or a whole split. */
export type SidebarEntry = { kind: 'item'; item: Item } | { kind: 'split'; split: Split };

/** How long the list keeps following the row of a tab that just came to the front. */
export const FOLLOW_MS = 800;
