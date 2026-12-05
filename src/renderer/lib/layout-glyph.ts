// A split drawn small: its panes as tiles, in the places they have on the stage. Used where
// a split is told by its shape and not by a word: a favorite's tile, the patterns a split can
// be arranged in, the card that says what a favorite holds.

import { layoutRects, type Tree } from '../../shared/layout.ts';

const NS = 'http://www.w3.org/2000/svg';

/** `width` × `height` in CSS pixels; the tiles are drawn in the element's own colour. */
export function layoutGlyph(root: Tree<unknown>, width: number, height: number, gap = 1.5): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('layout-glyph');
  // Worked out at ten times the size: the stage's own arithmetic rounds to whole pixels.
  const scale = 10;
  for (const { rect } of layoutRects(root, { x: 0, y: 0, width: width * scale, height: height * scale }, gap * scale).panes) {
    const tile = document.createElementNS(NS, 'rect');
    tile.setAttribute('x', String(rect.x / scale));
    tile.setAttribute('y', String(rect.y / scale));
    tile.setAttribute('width', String(Math.max(0.5, rect.width / scale)));
    tile.setAttribute('height', String(Math.max(0.5, rect.height / scale)));
    tile.setAttribute('rx', '1.2');
    tile.setAttribute('fill', 'currentColor');
    svg.appendChild(tile);
  }
  return svg;
}
