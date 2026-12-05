// What a tab is, said by the shape of its icon. A page shows its site's own icon. The other kinds are small tiles,
// each with a build of its own, so that a list of them reads at a glance without a word: a terminal is a filled tile
// (a screen), a board a soft one with its shapes. A split draws its own panes and a folder is a solid folder: those two
// are drawn where their heads are built.
//
// The tiles are drawn in the colour of the row they stand in (`currentColor`), so that they
// follow a row that is in front, behind, or part of a split that is not shown.

import type { Item, SceneSlot } from '../../shared/ipc.ts';
import type { Tree } from '../../shared/layout.ts';
import { h, icon, type IconName } from './dom.ts';
import { layoutGlyph } from './layout-glyph.ts';

export type TileKind = 'terminal' | 'board' | 'task' | 'agent' | 'chat' | 'overview' | 'changes' | 'automations' | 'setup';

// A task's agent in a terminal is a terminal too (a filled tile): the branch in it says that it works on a branch of
// its own. A conversation with an agent, drawn by Mozel itself, is a filled tile with the agent's spark.
// A project's pages: its overview a grid, its changes a branch, its automations a calendar, its agents' setup layers.
const GLYPH: Record<TileKind, IconName> = { terminal: 'terminal', board: 'board', task: 'branch', agent: 'spark', chat: 'bubble', overview: 'grid', changes: 'branch', automations: 'calendar', setup: 'layers' };

/** The kind of a tab that is not a page. */
export function tileKindOf(item: { kind: 'terminal' | 'board' | 'agent' | 'project'; page?: string; quick?: boolean }): TileKind {
  if (item.kind === 'terminal') return 'terminal';
  // A quick chat wears the speech bubble the page's Ask and the board's panel wear.
  if (item.kind === 'agent') return item.quick === true ? 'chat' : 'agent';
  if (item.kind === 'project') return item.page === 'changes' ? 'changes' : item.page === 'automations' ? 'automations' : item.page === 'setup' ? 'setup' : 'overview';
  return 'board';
}

/** The tile of a kind, `size` pixels square. */
export function kindTile(kind: TileKind, size = 16): HTMLElement {
  const tile = h('span', { class: `kind k-${kind}`, attrs: { 'aria-hidden': 'true' } }, icon(GLYPH[kind], Math.round(size * 0.7)));
  tile.style.width = `${size}px`;
  tile.style.height = `${size}px`;
  return tile;
}

/** The icon of a tab: its page's own, a globe for a page without one, or the tile of its kind. */
export function itemIcon(item: Item, size = 16): Node {
  if (item.kind !== 'web') return kindTile(tileKindOf(item), size);
  if (!item.favicon) return icon('globe', Math.round(size * 0.875));
  const img = h('img', { attrs: { alt: '' } });
  img.src = item.favicon;
  return img;
}

/** A split: its own panes, drawn, wherever a split is shown (a head in the list, the rail, a favorite, a bookmark). */
export function splitGlyph(root: Tree<unknown>, size = 16): SVGSVGElement {
  return layoutGlyph(root, size, Math.round(size * 0.8));
}

/** A project (a folder of tabs with a root): a box, so that it is never read as one of the user's own folders. */
export function projectGlyph(size = 14): SVGSVGElement {
  const svg = icon('cube', size);
  svg.classList.add('kind-project');
  return svg;
}

/** A folder of tabs: a solid folder. (The outline is the button that makes one, and a folder of files.) */
export function folderGlyph(size = 14): SVGSVGElement {
  const svg = icon('folder', size);
  svg.classList.add('kind-folder');
  return svg;
}

/** The same for a tab that is only kept (a pane of a saved split, a tab of a saved folder). */
export function slotIcon(slot: SceneSlot, size = 16): Node {
  return slot.kind === 'web' ? icon('globe', Math.round(size * 0.875)) : kindTile(tileKindOf(slot), size);
}
