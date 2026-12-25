// What the chrome page sends its window's sheets (main/sheet-window.ts, renderer/sheet.ts): its store, whole or the
// parts that changed, and two things besides the store under keys of their own.

/** The attributes of the chrome page's `<html>` and `<body>` (theme, material, the sidebars' widths as custom properties). */
export interface SheetRoot {
  html: Record<string, string>;
  body: Record<string, string>;
}

/** The root's attributes, beside the store's own keys. */
export const SHEET_ROOT_KEY = '__sheetRoot';
/** What changed in the store's snapshot since the sheets were last told (a `StateChange`, shared/state-patch.ts), in its place. */
export const SHEET_STATE_KEY = '__sheetState';
/** What waits on the user (the right sidebar's conversations), as a list, or null. */
export const SHEET_WAITING_KEY = '__sheetWaiting';

/**
 * The parts of `next` that are not the very values of `last` (the store keeps a value that did not change: store.ts),
 * and `last` brought up to date. Every key of `next` when `full`.
 */
export function storePatch(last: Map<string, unknown>, next: Readonly<Record<string, unknown>>, full: boolean): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(next)) {
    if (!full && last.has(key) && last.get(key) === value) continue;
    patch[key] = value;
    last.set(key, value);
  }
  return patch;
}

/** A root's attributes as a plain record. */
export function attributesOf(el: { getAttributeNames(): string[]; getAttribute(name: string): string | null }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of el.getAttributeNames()) out[name] = el.getAttribute(name) ?? '';
  return out;
}

/** A call of the sidebar's own (a rename or a move from a row's menu, a command) for the sheet that is out on `side`. */
export const SHEET_CALL_KEY = '__sheetCall';
/** The sidebar methods a call may name. */
export const SHEET_CALLS = ['startLabels', 'startRenameFromMenu', 'orderMove', 'showNewProject', 'newBookmarkFolder', 'forgetBookmarkFolder', 'openFilter'] as const;
export type SheetCallName = (typeof SHEET_CALLS)[number];
export interface SheetCall {
  side: 'left' | 'right';
  name: SheetCallName;
  args: unknown[];
}
