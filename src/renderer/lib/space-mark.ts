// What a space's disc shows, wherever a disc appears (the strip, the rail, the wall's chips, the icon picker): a
// ready-made icon drawn in the disc's ink; else its own glyph; else, for a private space, the mask; else its first
// letter.

import type { Space } from '../../shared/ipc.ts';
import { spaceIcon, type SpaceIconId } from '../../shared/space-icons.ts';
import { icon } from './dom.ts';

const NS = 'http://www.w3.org/2000/svg';

/** A ready-made icon as a line drawing at `size` points, in the colour of the surrounding text. */
export function spaceIconSvg(id: SpaceIconId, size: number): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.dataset['spaceIcon'] = id;
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', spaceIcon(id)?.d ?? '');
  svg.appendChild(path);
  return svg;
}

/** The first letter of a space's name, shown in its disc when it has nothing else. */
export function spaceLetter(name: string): string {
  return ([...name.trim()][0] ?? '·').toUpperCase();
}

/** What goes in a space's disc (the icon is drawn a little smaller than the disc). */
export function spaceMark(space: Pick<Space, 'name' | 'glyph' | 'icon' | 'private'>, iconSize: number): Node | string {
  if (space.icon) return spaceIconSvg(space.icon, iconSize);
  if (space.glyph) return space.glyph;
  if (space.private) return icon('mask', iconSize);
  return spaceLetter(space.name);
}
