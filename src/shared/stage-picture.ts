// A page replaced by its picture while the stage animates. A page resized at every frame cannot keep
// up when it is heavy (its right edge lags far behind its pane's and its middle jumps), and even a
// light page lags a frame behind the chrome page (a gap opens between the sidebar and the page). So
// during the animation the page is a picture in its pane, drawn by the chrome page in the same frame
// as everything else; its view is hidden, moved once to its final place, and shown again with a
// short fade.
//
// The picture also says how the page sits in a pane of another width. A page whose content is
// centred with even single-colour margins (most sites) is anchored at its middle, the rest at its
// left edge (an app that fills its width, a terminal-like page). The margins' colour fills what the
// picture does not cover while the pane is wider than it.

type PictureAnchor = 'left' | 'center';

interface PictureEdges {
  anchor: PictureAnchor;
  /** The colour at the page's left and right edges (`#rrggbb`), for the space beside the picture. */
  left: string;
  right: string;
}

/** The isolated world in which the stage asks a page whether it has drawn a frame since. */
export const STAGE_PICTURE_WORLD = 7172;

/** Resolves after the page has drawn two frames: its new size laid out and painted. */
export const PAINTED_SCRIPT = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))';

/** A page's picture as main hands it to the chrome page (and keeps it, to cover the page when it comes back). */
export interface StagePictureOut extends PictureEdges {
  itemId: string;
  /** A JPEG as a data URL. */
  image: string;
  /** In window points. */
  width: number;
  height: number;
}

/** Fade-out duration of the cover once the page has drawn itself at its new size. */
const COVER_FADE_MS = 140;
/** The longest a cover may stay over a page, whatever else goes wrong. */
const COVER_LIMIT_MS = 3000;

/** Main stopped waiting for cover `token`: if it is not over the page yet, it never will be. */
export function cancelCoverScript(token: string): string {
  return `window.__mozelGlideCancel = ${JSON.stringify(token)};`;
}
const COVER_ID = '__mozel_glide_cover';

/**
 * Covers the page, inside its own document, with its picture anchored as the chrome page anchored it
 * (left edge or middle) on its edge colour: a closed shadow root in its own element, on top, taking
 * no input. Runs in an isolated world. Resolves `true` once the picture is decoded and drawn (two
 * frames), `false` when it cannot be shown (the page's CSP refuses `data:` images), so the page is
 * not covered by a plain colour.
 */
export function coverScript(look: { image: string; width: number; height: number; anchor: PictureAnchor; left: string; right: string }, token = ''): string {
  const ground = look.anchor === 'center' ? look.left : look.right;
  const place = look.anchor === 'center' ? 'left:50%;transform:translateX(-50%);' : 'left:0;';
  return `(() => {
  document.getElementById(${JSON.stringify(COVER_ID)})?.remove();
  const host = document.createElement('mozel-glide-cover');
  host.id = ${JSON.stringify(COVER_ID)};
  host.style.cssText = 'all:initial;display:block;position:fixed;inset:0;z-index:2147483647;pointer-events:none;contain:strict;opacity:1;background:${ground};transition:opacity ${COVER_FADE_MS}ms cubic-bezier(0.23,1,0.32,1);';
  const root = host.attachShadow({ mode: 'closed' });
  const img = document.createElement('img');
  img.style.cssText = 'position:absolute;top:0;${place}width:${look.width}px;height:${look.height}px;max-width:none;';
  img.src = ${JSON.stringify(look.image)};
  root.appendChild(img);
  return img.decode().then(() => {
    // Given up on meanwhile (main waited 400 ms; a busy page ran this later): no cover, or it would stay over the page,
    // which then looked frozen and did not scroll (2026-11-27).
    if (window.__mozelGlideCancel === ${JSON.stringify(token)}) return false;
    document.documentElement.appendChild(host);
    // Whatever happens, a cover is gone in three seconds: a glide lasts a few hundred milliseconds.
    setTimeout(() => host.remove(), ${COVER_LIMIT_MS});
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))));
  }, () => false);
})()`;
}

/** Fades the cover out and removes it. Resolves when it is gone. */
export const UNCOVER_SCRIPT = `(() => {
  const host = document.getElementById(${JSON.stringify(COVER_ID)});
  if (!host) return true;
  host.style.opacity = '0';
  return new Promise((done) => setTimeout(() => { host.remove(); done(true); }, ${COVER_FADE_MS + 20}));
})()`;

const hex = (r: number, g: number, b: number): string => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/**
 * Reads a picture's edges from its pixels (`bgra`: 4 bytes per pixel, blue first, as Electron's
 * `toBitmap` gives them on macOS and Windows), `width` × `height` pixels at `scale` pixels per point.
 * On fifteen rows between a tenth and nine tenths of the height, it measures how far the edge pixel's
 * colour runs in from each side (within 8 per channel). Anchored at the middle when both runs are at
 * least 24 pt and within 15 % (at least 12 pt) of each other.
 */
export function readEdges(bgra: Uint8Array, width: number, height: number, scale: number): PictureEdges {
  if (width < 2 || height < 2 || bgra.length < width * height * 4) return { anchor: 'left', left: '#ffffff', right: '#ffffff' };
  return readEdgeRows(
    edgeRows(height).map((y) => bgra.subarray(y * width * 4, (y + 1) * width * 4)),
    width,
    scale,
  );
}

/** The rows `readEdges` reads (15, from a tenth to nine tenths of the height). Main crops only these: copying a whole page bitmap on a 2x screen takes tens of milliseconds, fifteen rows well under one, and every animation waits for it. */
export function edgeRows(height: number): number[] {
  return Array.from({ length: 15 }, (_, k) => Math.min(height - 1, Math.round(height * (0.1 + (0.8 * k) / 14))));
}

/** `readEdges` over the rows `edgeRows` names, each `width` BGRA pixels. */
export function readEdgeRows(rows: readonly Uint8Array[], width: number, scale: number): PictureEdges {
  const runs: Array<[number, number]> = [];
  const lefts: number[][] = [];
  const rights: number[][] = [];
  if (width < 2 || rows.length === 0 || rows.some((row) => row.length < width * 4)) return { anchor: 'left', left: '#ffffff', right: '#ffffff' };
  for (const bgra of rows) {
    const same = (i: number, j: number): boolean => Math.abs(bgra[i]! - bgra[j]!) <= 8 && Math.abs(bgra[i + 1]! - bgra[j + 1]!) <= 8 && Math.abs(bgra[i + 2]! - bgra[j + 2]!) <= 8;
    const first = 0;
    const last = (width - 1) * 4;
    let l = 0;
    while (l < width && same(l * 4, first)) l += 1;
    let r = 0;
    while (r < width && same((width - 1 - r) * 4, last)) r += 1;
    runs.push([l / scale, r / scale]);
    lefts.push([bgra[first + 2]!, bgra[first + 1]!, bgra[first]!]);
    rights.push([bgra[last + 2]!, bgra[last + 1]!, bgra[last]!]);
  }
  const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const colour = (rows: number[][]): string => hex(median(rows.map((c) => c[0]!)), median(rows.map((c) => c[1]!)), median(rows.map((c) => c[2]!)));
  // A row of one colour all across says nothing about where the content sits.
  const content = runs.filter((run) => run[0] * scale < width);
  const edges = { left: colour(lefts), right: colour(rights) };
  if (content.length < 3) return { anchor: 'left', ...edges };
  const l = median(content.map((run) => run[0]));
  const r = median(content.map((run) => run[1]));
  const even = Math.abs(l - r) <= Math.max(12, 0.15 * Math.max(l, r));
  return { anchor: Math.min(l, r) >= 24 && even ? 'center' : 'left', ...edges };
}
