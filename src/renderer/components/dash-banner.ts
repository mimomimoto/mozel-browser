// The Dashboard's banner in the left sidebar: Mozel's planet in the middle of the plate, a third under a water surface
// in the space's colour, its melted cells spread sideways along the surface (sand to the left, sea to the right,
// following the ball's coast), thinning with distance. With the dashboard in front the surface drops to the plate's
// foot, the whole planet stands above it, and only a short row of cells stays under its foot. No text: the button
// carries the name.
import { glyph } from '../lib/brand.ts';

const NS = 'http://www.w3.org/2000/svg';
/** How far the spread reaches to each side, in 4 px cells (sized for a 260 px plate). */
const REACH = 29;

/** Deterministic per cell: the same picture on every start. */
function hash(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * The cells on the surface: three rows under it (cells of 3, 2.5 and 2 px on the planet's 4 px pitch), each fainter.
 * `wide`: the spread at rest, out to REACH cells each way; else the short row under the planet's foot. Drawn around
 * x 0; the stylesheet puts it under the planet.
 */
function spread(wide: boolean): SVGSVGElement {
  const reach = wide ? REACH : 4;
  const width = reach * 8;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', `dash-spread ${wide ? 'wide' : 'foot'}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', `${-width / 2} 0 ${width} 14`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const rows: Array<[number, number, number]> = [[2, 3, 0.7], [6, 2.5, 0.5], [10, 2, 0.34]];
  rows.forEach(([y, size, strength], row) => {
    for (let c = -reach; c < reach; c += 1) {
      const d = Math.abs(c + 0.5) / reach;
      if (hash(c + 70, row + 13) > (wide ? 0.85 - d * 0.75 - row * 0.08 : 0.8 - row * 0.15)) continue;
      const sand = c < 0 ? hash(c + 9, row + 2) < 0.7 - d * 0.3 : hash(c + 9, row + 2) < 0.12;
      const cell = document.createElementNS(NS, 'rect');
      cell.setAttribute('x', String(c * 4 + (3 - size) / 2));
      cell.setAttribute('y', String(y + (3 - size) / 2));
      cell.setAttribute('width', String(size));
      cell.setAttribute('height', String(size));
      cell.setAttribute('rx', '0.5');
      cell.setAttribute('class', sand ? 'planet-sand' : 'planet-sea');
      cell.style.opacity = (strength * (1 - d * 0.8)).toFixed(2);
      svg.append(cell);
    }
  });
  return svg;
}

/** The banner's drawing, placed inside the row's button (and inside the field that replaces it during a rename). */
export function dashBannerArt(): HTMLElement {
  const art = document.createElement('span');
  art.className = 'dash-art';
  art.setAttribute('aria-hidden', 'true');
  const water = document.createElement('span');
  water.className = 'dash-water';
  const surface = document.createElement('span');
  surface.className = 'dash-surface';
  const cells = document.createElement('span');
  // In the planet's own sand and sea (app.css, `.brand-glyph`), at an even light.
  cells.className = 'dash-cells brand-glyph';
  cells.append(spread(true), spread(false));
  const stage = document.createElement('span');
  stage.className = 'dash-stage';
  const orb = document.createElement('span');
  orb.className = 'dash-orb';
  orb.append(glyph(32));
  stage.append(orb);
  art.append(water, surface, cells, stage);
  return art;
}

/**
 * Keeps the drawing's middle on a whole pixel (`--dash-mid`): the planet's cells are whole pixels, and a plate of odd
 * width would put them on halves.
 */
export function keepBannerCentred(row: HTMLElement): void {
  const set = (width: number): void => row.style.setProperty('--dash-mid', `${Math.floor(width / 2)}px`);
  new ResizeObserver((entries) => {
    for (const entry of entries) set(entry.contentRect.width);
  }).observe(row);
}
