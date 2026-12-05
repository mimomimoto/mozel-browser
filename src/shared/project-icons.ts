// What a project wears where it is drawn: the cube, one of the ready-made icons the spaces offer
// (shared/space-icons.ts), a glyph of the user's own, or a picture the user gave. It belongs to the project's folder,
// not to one of its folders of tabs: the same project wears the same icon in every space and every window.
//
// A picture is read by main from a file the user chose (main/project-icons.ts), cut to a centred square, made 128
// pixels a side and kept as a PNG in a folder of Mozel's; the page is given it as a data: address (its policy refuses
// blob:), never the file's path.

import type { MarkColour } from './mark-colour.ts';
import type { SpaceIconId } from './space-icons.ts';

/**
 * What a project wears: a ready-made icon, its own glyph, a picture (a data:image/png address and its id), or null (the
 * cube). `from: 't3'` marks what a project of T3 Code's wears from T3 (its icon, its favicon, its two letters)
 * rather than what the user chose in Mozel: drawn like the user's own, but the picker offers it as none of the user's
 * (Reset pressed, the field of one's own empty).
 * `colour`: the colour the user chose for it (shared/mark-colour.ts), the same whatever it wears; a
 * project that wears the cube in a colour is `{ cube: true, colour }`.
 */
export type ProjectMark = (({ icon: SpaceIconId } | { glyph: string } | { image: string; id: string } | { cube: true }) & { from?: 't3'; colour?: MarkColour }) | null;

/** Every project's icon by its folder, as main has it (a folder that wears the cube is not in it). */
export type ProjectIcons = Record<string, ProjectMark>;

/** The largest file a picture is read from. */
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;

/** The side of a kept picture, in pixels: 128 holds at the largest place it is drawn (the overview's 18 points at 3 ×). */
export const PICTURE_SIDE = 128;

/** What the file dialog offers (the kinds main reads; SVG is never one: it can carry scripts and remote references). */
export const PICTURE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif'] as const;

/** How a picture the user gave went. `svg`: it was an SVG (the picker says why, beside its tiles). */
export interface PictureOutcome {
  outcome: 'set' | 'canceled' | 'refused';
  /** Why it was refused, in a sentence for a toast; '' otherwise. */
  says: string;
  svg: boolean;
}

/** A short key of what a project wears, for a redraw's signature (a picture by its id, not its whole address). */
export function projectMarkKey(mark: ProjectMark | undefined): string {
  if (!mark) return '';
  const tint = mark.colour ? `/${mark.colour}` : '';
  if ('icon' in mark) return `i:${mark.icon}${tint}`;
  if ('glyph' in mark) return `g:${mark.glyph}${tint}`;
  if ('cube' in mark) return `c${tint}`;
  return `p:${mark.id}${tint}`;
}

/** A mark drawn in the colour the user chose: the cube when it wears no icon of its own; as it is without a colour. */
export function withColour(mark: ProjectMark | undefined, colour: MarkColour | null): ProjectMark {
  if (!colour) return mark ?? null;
  return { ...(mark ?? { cube: true as const }), colour };
}

/** Every project's mark with its colour (`colours` by folder) put on it. */
export function withColours(icons: ProjectIcons, colours: Readonly<Record<string, MarkColour>>): ProjectIcons {
  const out: ProjectIcons = { ...icons };
  for (const [root, colour] of Object.entries(colours)) out[root] = withColour(icons[root], colour);
  return out;
}
