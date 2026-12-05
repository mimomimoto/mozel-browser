// Small, real pictures of widgets, so it is clear at a glance what will be added: a widget drawn by the board's own
// renderer (`faceBody`, the style's title sign) in the space a size takes on a board, then scaled down as a whole. It
// uses the widget's data when it is on the board, else made-up values in its shape (`sampleOf`, shared/widget-make.ts:
// the single source of samples, also used by New Widget…'s preview), labelled as samples. A whole board is drawn the
// same way, every part at its cell. Nothing in a picture can be pressed or focused, and a screen reader gets only the
// card's own label. Drawn once when a surface opens, never per frame.

import type { DashStyle } from '../../shared/dash-styles.ts';
import { rowsFewer } from '../../shared/dash-styles.ts';
import { pack, ROW_UNITS, spanIn, type Cells } from '../../shared/dash-grid.ts';
import { sampleOf } from '../../shared/widget-make.ts';
import { LAUNCHER_ID, WIDGET_SPEC, type Form, type Shape, type Size, type WidgetData, type WidgetSpec, type WidgetState } from '../../shared/widgets.ts';
import { h } from '../lib/dom.ts';
import { titleSign } from './dash-look.ts';
import { faceBody } from './widgets.ts';

/** The board a picture is drawn at before scaling: a 200 pt column, the default row pitch, the gutters. */
export const MINI = { u: 200, uh: 19.75, gx: 10, gy: 10 } as const;

/** The box (pt, before scaling) a size takes on a four-column board. */
export function boxOf(size: Size): { w: number; h: number } {
  const span = spanIn(size, 4);
  return { w: span.cols * MINI.u - MINI.gx, h: span.rows * MINI.uh * ROW_UNITS - MINI.gy };
}

/** A note's text and a links widget's rows are their own data: they need no read, and no sample replaces them. */
function ownData(spec: WidgetSpec, at: string): WidgetData | null {
  const source = spec.sources[0];
  if (source?.kind === 'note') return { shape: 'text', paragraphs: source.text.split(/\n{2,}/).map((text) => ({ text, sources: [] })), sources: [], at };
  if (source?.kind === 'links') return { shape: 'items', items: source.links.map((one, i) => ({ key: `l${i}`, title: one.title, subtitle: one.url.replace(/^https?:\/\//, '').split('/')[0] ?? '' })), at };
  return null;
}

/** What a picture shows: the widget's board state when it has data, else samples in its shape. */
function stateFor(spec: WidgetSpec, live: WidgetState | undefined, now: number): { state: WidgetState; sample: boolean } {
  if (live?.data) return { state: { ...live, reading: false, error: null, ask: null }, sample: false };
  const at = new Date(now).toISOString();
  const own = ownData(spec, at);
  if (own) return { state: { id: spec.id, data: own, at: now, reading: false, error: null, why: null, ask: null, notes: [], access: null, wrote: null }, sample: false };
  const data = sampleOf(spec, at);
  return { state: { id: spec.id, data, at: now, reading: false, error: null, why: null, ask: null, notes: [], access: null, wrote: null }, sample: true };
}

const none = (): void => undefined;

/** A widget of a kind only (New Widget…'s Kind): its shape and form, a title, no data. */
export function kindSpec(title: string, shape: Shape, form: Form, size: Size): WidgetSpec {
  return { spec: WIDGET_SPEC, id: `w-kind-${form}`, title, projects: { mode: 'all' }, sources: [], model: { use: 'none' }, transform: [], shape, view: { form }, refresh: { every: 'manual', on: ['open'], while: 'open' }, alerts: [], layout: { size }, words: { empty: '' } };
}

/** One widget as the board draws it, in a size's space (not yet scaled). */
export function partOf(spec: WidgetSpec, size: Size, style: DashStyle, live?: WidgetState, now = Date.now()): { el: HTMLElement; sample: boolean } {
  const { state, sample } = stateFor(spec, live, now);
  const face = h('div', { class: 'wg-face' }, h('div', { class: 'wh' }, titleSign(style, spec, state, now), h('h3', { class: 'wt' }, spec.title)), faceBody(spec, state, size, now, { open: none, retry: none, approve: none }, rowsFewer(style)));
  const el = h('section', { class: `wg size-${size} form-${spec.view.form}${spec.view.mode ? ` mode-${spec.view.mode}` : ''} mini-part`, dataset: { form: spec.view.form }, attrs: { 'aria-hidden': 'true' } }, face);
  el.inert = true;
  const box = boxOf(size);
  el.style.width = `${box.w}px`;
  el.style.height = `${box.h}px`;
  return { el, sample };
}

/**
 * A widget's picture in a box `width` pt wide (and at most `height` tall): the part drawn at its size and scaled down
 * as a whole (CSS `zoom`), on a stage of the resulting size. `sample`: its values are made up.
 */
export function miniature(spec: WidgetSpec, size: Size, style: DashStyle, room: { width: number; height: number; scale?: number }, live?: WidgetState): { el: HTMLElement; sample: boolean } {
  const { el, sample } = partOf(spec, size, style, live);
  const box = boxOf(size);
  // One scale for every picture on a surface (`scale`), so a Small one looks smaller than a Large one; only what would
  // not fit is scaled down further.
  const zoom = Math.min(room.scale ?? 1, room.width / box.w, room.height / box.h);
  el.style.zoom = zoom.toFixed(4);
  const stage = h('div', { class: 'mini-stage', attrs: { 'aria-hidden': 'true' } }, el);
  stage.style.width = `${Math.round(box.w * zoom)}px`;
  stage.style.height = `${Math.round(box.h * zoom)}px`;
  return { el: stage, sample };
}

/** One part of a board to draw small: a widget's spec, or the Launcher. */
export interface MiniPart {
  id: string;
  size: Size;
  spec: WidgetSpec | null;
}

/**
 * A whole board, small: every part at its cell (`cells`, or its order packed into four columns as the grid packs a
 * board without positions), the Launcher as its band, each widget a real face with samples, all scaled to `width`.
 */
export function boardMiniature(parts: readonly MiniPart[], style: DashStyle, width: number, rowsMost = 6, cells?: Cells, columns = 4): HTMLElement {
  const placed = cells ?? pack(
    parts.map((one) => one.id),
    (id) => spanIn(parts.find((one) => one.id === id)!.size, columns),
    columns,
  );
  const now = Date.now();
  const rows = Math.min(rowsMost, Math.max(2, ...Object.values(placed).map((cell) => cell.row + cell.rows)));
  const pitch = MINI.uh * ROW_UNITS;
  const sheet = h('div', { class: 'mini-board' });
  sheet.style.width = `${columns * MINI.u}px`;
  sheet.style.height = `${rows * pitch}px`;
  for (const one of parts) {
    const cell = placed[one.id];
    if (!cell || cell.row >= rows) continue;
    const el = one.id === LAUNCHER_ID || !one.spec ? h('section', { class: 'wg launch mini-part mini-launch', attrs: { 'aria-hidden': 'true' } }, h('b', {})) : partOf(one.spec, one.size, style, undefined, now).el;
    el.style.position = 'absolute';
    el.style.left = `${cell.col * MINI.u + MINI.gx / 2}px`;
    el.style.top = `${cell.row * pitch + MINI.gy / 2}px`;
    el.style.width = `${cell.cols * MINI.u - MINI.gx}px`;
    el.style.height = `${Math.min(cell.rows, rows - cell.row) * pitch - MINI.gy}px`;
    sheet.append(el);
  }
  const zoom = width / (columns * MINI.u);
  sheet.style.zoom = zoom.toFixed(4);
  sheet.inert = true;
  const stage = h('div', { class: 'mini-stage board', attrs: { 'aria-hidden': 'true' } }, sheet);
  stage.style.height = `${Math.round(rows * pitch * zoom)}px`;
  return stage;
}
