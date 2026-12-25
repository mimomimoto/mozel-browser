// A project's icon: the cube, a ready-made icon (shared/space-icons.ts), the user's own glyph, or a
// picture the user gave. It belongs to the project's folder, so a project has the same icon in
// every space and window.
//
// Main reads a picture from a file the user chose (main/project-icons.ts), crops it to a centred
// square, scales it to 128 px and stores it as a PNG in Mozel's folder. The page gets it as a data:
// URL (its CSP refuses blob:), never the file's path.

import type { MarkColour } from './mark-colour.ts';
import type { SpaceIconId } from './space-icons.ts';

/**
 * A project's icon: a ready-made icon, its own glyph, a picture (a data:image/png URL and its id), or
 * null (the cube). `from: 't3'` marks an icon that comes from T3 Code (its icon, favicon or two
 * letters) rather than the user's choice: drawn the same, but the picker shows no user choice.
 * `colour` is the user's colour (shared/mark-colour.ts), whatever the icon; a coloured cube is
 * `{ cube: true, colour }`.
 */
export type ProjectMark = (({ icon: SpaceIconId } | { glyph: string } | { image: string; id: string } | { cube: true }) & { from?: 't3'; colour?: MarkColour }) | null;

/** Every project's icon by folder, as main has it (folders with the cube are absent). */
export type ProjectIcons = Record<string, ProjectMark>;

/** The largest file a picture is read from. */
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;

/** Side of a stored picture in pixels: 128 covers the largest place it is drawn (the overview's 18 points at 3×). */
export const PICTURE_SIDE = 128;

/** Types offered in the file dialog. Never SVG: it can carry scripts and remote references. */
export const PICTURE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif'] as const;

/** Outcome of setting a picture. `svg`: the file was an SVG (the picker explains). */
export interface PictureOutcome {
  outcome: 'set' | 'canceled' | 'refused';
  /** Why it was refused, as a toast sentence; '' otherwise. */
  says: string;
  svg: boolean;
}

/** A short key of a project's icon for a redraw signature (a picture by its id, not its whole URL). */
export function projectMarkKey(mark: ProjectMark | undefined): string {
  if (!mark) return '';
  const tint = mark.colour ? `/${mark.colour}` : '';
  if ('icon' in mark) return `i:${mark.icon}${tint}`;
  if ('glyph' in mark) return `g:${mark.glyph}${tint}`;
  if ('cube' in mark) return `c${tint}`;
  return `p:${mark.id}${tint}`;
}

/** An icon with the user's colour applied: the cube when it has no icon of its own; unchanged without a colour. */
export function withColour(mark: ProjectMark | undefined, colour: MarkColour | null): ProjectMark {
  if (!colour) return mark ?? null;
  return { ...(mark ?? { cube: true as const }), colour };
}

/** Every project's icon with its colour (`colours` by folder) applied. */
export function withColours(icons: ProjectIcons, colours: Readonly<Record<string, MarkColour>>): ProjectIcons {
  const out: ProjectIcons = { ...icons };
  for (const [root, colour] of Object.entries(colours)) out[root] = withColour(icons[root], colour);
  return out;
}
