// What a dashboard style draws that its stylesheet cannot: the sign before each title (Quiet Desk's source sign on its
// tile, Star Chart's magnitude dot, Mission's lamp, Sumi Night's crest; Morning Paper none), Morning Paper's sentence of
// the state and its Source line, Mission's As-of foot, Morning Paper's date at the board's head, and Star Chart's
// graticule and ticks, drawn from the parts' places. Words come from shared/widget-words.ts; colours are the space's
// tokens (styles/dashboard.css).

import type { DashStyle } from '../../shared/dash-styles.ts';
import { ATTENTION_SAYS, SOURCE_FAMILY_SAYS, asOfWords, attentionOf, clockWords, leadOf, sourceFamilyOf, sourceWords, type AgendaBackend, type Attention, type SourceFamily } from '../../shared/widget-words.ts';
import type { WidgetSpec, WidgetState } from '../../shared/widgets.ts';
import type { Places } from '../../shared/dash-places.ts';
import { h } from '../lib/dom.ts';
import { sign, signOf } from './widgets.ts';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag: string, attrs: Record<string, string | number>): SVGElement => {
  const el = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return el;
};

// ----- the sign before a title ---------------------------------------------------------------------------------------

/** Star Chart: the more a widget calls for the user, the bigger its dot (three sizes); old a hollow ring, failed a ring struck through. */
function magnitude(level: Attention): SVGElement {
  const el = svg('svg', { class: `ds-mag ${level}`, viewBox: '0 0 14 14', width: 14, height: 14, 'aria-hidden': 'true' });
  if (level === 'old') el.append(svg('circle', { cx: 7, cy: 7, r: 3.2, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3 }));
  else if (level === 'failed') el.append(svg('circle', { cx: 7, cy: 7, r: 3.6, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3 }), svg('path', { d: 'M3.6 10.4 10.4 3.6', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round' }));
  else el.append(svg('circle', { cx: 7, cy: 7, r: level === 'needs-you' ? 4.3 : level === 'look' ? 3 : 2, fill: 'currentColor' }));
  return el;
}

/** Mission: a square lamp, only its frame when there is nothing, lit when there is, lit in the attention colour when it calls. */
function lamp(level: Attention): SVGElement {
  const el = svg('svg', { class: `ds-lamp ${level}`, viewBox: '0 0 14 14', width: 14, height: 14, 'aria-hidden': 'true' });
  const frame = (extra: Record<string, string | number> = {}): SVGElement => svg('rect', { x: 2.5, y: 2.5, width: 9, height: 9, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3, ...extra });
  if (level === 'old') el.append(frame({ 'stroke-dasharray': '2 1.6' }));
  else if (level === 'failed') el.append(frame(), svg('path', { d: 'M2.5 11.5 11.5 2.5', stroke: 'currentColor', 'stroke-width': 1.3 }));
  else if (level === 'none') el.append(frame());
  else el.append(svg('rect', { x: 2, y: 2, width: 10, height: 10, fill: 'currentColor' }));
  return el;
}

/**
 * Sumi Night: a crest for each family of source, drawn with compass and ruler (circles and straight bars only, in the
 * ink): two bars for the user's program, three stars (mitsuboshi) for Mozel's own measures, two upright bars for the
 * network, a lozenge for plans and advisories, a ring (janome) for the web, three bars for an MCP server, nine stars
 * (kuyo) for a model, three stars each with its bar for the to-dos (a list), and the well frame (igeta: two bars across
 * two) for the calendar (its grid of days).
 */
export function crest(family: SourceFamily, size = 17): SVGElement {
  const el = svg('svg', { class: `ds-crest ${family}`, viewBox: '0 0 16 16', width: size, height: size, fill: 'currentColor', 'aria-hidden': 'true' });
  el.append(svg('circle', { cx: 8, cy: 8, r: 7.1, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.15 }));
  const bar = (x: number, y: number, w: number, hgt: number): SVGElement => svg('rect', { x, y, width: w, height: hgt });
  const dot = (cx: number, cy: number, r: number): SVGElement => svg('circle', { cx, cy, r });
  switch (family) {
    case 'program':
      el.append(bar(3.2, 5.1, 9.6, 1.9), bar(3.2, 9, 9.6, 1.9));
      break;
    case 'mozel':
      el.append(dot(8, 5.3, 1.75), dot(5.1, 10.1, 1.75), dot(10.9, 10.1, 1.75));
      break;
    case 'net':
      el.append(bar(5.1, 3.2, 1.9, 9.6), bar(9, 3.2, 1.9, 9.6));
      break;
    case 'plans':
      el.append(svg('path', { d: 'M8 3.3 12.2 8 8 12.7 3.8 8Z' }));
      break;
    case 'web':
      el.append(svg('circle', { cx: 8, cy: 8, r: 3.7, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }));
      break;
    case 'mcp':
      el.append(bar(3.7, 4.3, 8.6, 1.7), bar(3.2, 7.15, 9.6, 1.7), bar(3.7, 10, 8.6, 1.7));
      break;
    case 'todos':
      for (const y of [5.1, 8, 10.9]) el.append(dot(5.2, y, 1.15), bar(7.3, y - 0.8, 4.6, 1.6));
      break;
    case 'calendar':
      el.append(bar(3.4, 5.6, 9.2, 1.5), bar(3.4, 8.9, 9.2, 1.5), bar(5.6, 3.4, 1.5, 9.2), bar(8.9, 3.4, 1.5, 9.2));
      break;
    case 'yours':
      el.append(bar(3.4, 4.6, 9.2, 1.6), bar(3.4, 7.6, 9.2, 1.6), bar(3.4, 10.6, 5.6, 1.6));
      break;
    case 'model':
      el.append(dot(8, 8, 2));
      for (let a = 0; a < 360; a += 45) el.append(dot(Number((8 + 4.4 * Math.cos((a * Math.PI) / 180)).toFixed(2)), Number((8 + 4.4 * Math.sin((a * Math.PI) / 180)).toFixed(2)), 1.15));
      break;
  }
  return el;
}

/**
 * The sign that stands before a widget's title in a style, with what it says (its tooltip, and its name for a screen
 * reader where it carries a state); null where the style has none (Morning Paper: the rule above and the Source line).
 */
export function titleSign(style: DashStyle, spec: WidgetSpec, state: WidgetState, now: number): HTMLElement | null {
  if (style === 'morning-paper') return null;
  if (style === 'star-chart' || style === 'mission') {
    const level = attentionOf(spec, state, now);
    const says = ATTENTION_SAYS[level];
    return h('span', { class: 'wm', title: says, dataset: { level }, attrs: { role: 'img', 'aria-label': says } }, style === 'star-chart' ? magnitude(level) : lamp(level));
  }
  if (style === 'sumi-night') {
    const family = sourceFamilyOf(spec, state.data);
    return h('span', { class: 'wm', title: SOURCE_FAMILY_SAYS[family], dataset: { family } }, crest(family));
  }
  return h('span', { class: 'wm' }, sign(signOf(spec, state.data), 13));
}

// ----- the sentence over the body, the line under it -------------------------------------------------------------------------

/** Morning Paper's headline (the state in one sentence) and its Source line; Mission's "As of 9:05 · Every 15 min". */
export function styleLines(style: DashStyle, spec: WidgetSpec, state: WidgetState, now: number, backend: AgendaBackend = 'eventkit'): { lead: HTMLElement | null; foot: HTMLElement | null } {
  if (style === 'morning-paper') {
    const lead = spec.view.form === 'text' ? null : leadOf(spec, state, now);
    return { lead: lead ? h('p', { class: 'ds-lead' }, lead) : null, foot: state.ask || state.access ? null : h('div', { class: 'wsrc' }, `Source: ${sourceWords(spec, state.data, backend)}`) };
  }
  // A model's text keeps its own foot (who wrote it), and its time stays at the top right. A face that asks has none.
  if (style === 'mission' && spec.view.form !== 'text' && !state.ask && !state.access) {
    const asOf = asOfWords(spec, state, now);
    return { lead: null, foot: asOf ? h('div', { class: 'wasof' }, asOf) : null };
  }
  return { lead: null, foot: null };
}

/** Morning Paper's date at the board's head: "Sunday, November 22 · 9:05". */
export function dateLine(now: number): string {
  return `${new Date(now).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })} · ${clockWords(now)}`;
}

// ----- Star Chart's graticule and ticks ------------------------------------------------------------------------------------------

/**
 * Star Chart's lines, drawn from the parts' places (where each one lands, never its box on screen, which may be in the
 * middle of a glide): a hairline round every part where it meets another part or the empty board (the gutter's middle,
 * the edge of its place), none along the board's own edge; a hairline round the board, as deep as its lowest part, and a
 * stronger one 4 pt outside it; ticks outside the board, long at each column of the grid and short at each half
 * column, long at each eighth unit down (an old row) and short at each fourth. One path per kind of line, so that
 * where lines meet they are not drawn twice. Drawn again whenever the board changes size, a part is added or taken
 * off, or a place changes (`soon`). Decoration: hidden from screen readers.
 */
export class ChartLines {
  private readonly dash: HTMLElement;
  private readonly board: HTMLElement;
  private readonly source: () => { places: Places; rows: number; columns: number };
  private el: SVGSVGElement | null = null;
  private frame = 0;
  private on = false;
  private readonly sized: ResizeObserver;
  /** How much a transform above the board scales it (a board drawn smaller than the dashboard's own); 1 on the dashboard. */
  private readonly scale: () => number;

  constructor(dash: HTMLElement, board: HTMLElement, source: () => { places: Places; rows: number; columns: number }, scale: () => number = () => 1) {
    this.dash = dash;
    this.board = board;
    this.source = source;
    this.scale = scale;
    this.sized = new ResizeObserver(() => this.soon());
  }

  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (on) {
      this.sized.observe(this.board);
      this.soon();
    } else {
      this.sized.disconnect();
      if (this.frame) cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.el?.remove();
      this.el = null;
    }
  }

  /** Drawn again at the next frame (once, however often it is asked for in one). */
  soon(): void {
    if (!this.on || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw(): void {
    if (!this.on) return;
    const { places, rows, columns } = this.source();
    const w = this.board.getBoundingClientRect().width / (this.scale() || 1);
    const u = w / columns;
    const uh = parseFloat(getComputedStyle(this.board).getPropertyValue('--dash-uh')) || 20;
    const hgt = rows * uh;
    if (w <= 0 || hgt <= 0 || this.board.offsetWidth === 0) {
      this.el?.remove();
      this.el = null;
      return;
    }
    const at = (v: number): string => v.toFixed(2).replace(/\.?0+$/, '');
    let lines = '';
    for (const place of Object.values(places)) {
      const x0 = place.x * u;
      const x1 = (place.x + place.w) * u;
      const y0 = place.y * uh;
      const y1 = (place.y + place.h) * uh;
      if (place.y > 0) lines += `M${at(x0)} ${at(y0)}H${at(x1)}`;
      if (place.y + place.h < rows) lines += `M${at(x0)} ${at(y1)}H${at(x1)}`;
      if (place.x > 0) lines += `M${at(x0)} ${at(y0)}V${at(y1)}`;
      if (place.x + place.w < columns) lines += `M${at(x1)} ${at(y0)}V${at(y1)}`;
    }
    lines += `M-0.5 -0.5H${at(w + 0.5)}V${at(hgt + 0.5)}H-0.5Z`;
    const out = 7.5;
    let long = '';
    let short = '';
    for (let k = 0; k <= columns * 2; k += 1) {
      const x = at((k / 2) * u);
      const edge = k % 2 === 0;
      const len = edge ? 7 : 3.5;
      const d = `M${x} ${at(-out)}V${at(-out - len)}M${x} ${at(hgt + out)}V${at(hgt + out + len)}`;
      if (edge) long += d;
      else short += d;
    }
    for (let k = 0; k <= rows; k += 4) {
      const y = at(k * uh);
      const edge = k % 8 === 0 || k === rows;
      const len = edge ? 7 : 3.5;
      const d = `M${at(-out)} ${y}H${at(-out - len)}M${at(w + out)} ${y}H${at(w + out + len)}`;
      if (edge) long += d;
      else short += d;
    }
    const el = (this.el ??= svg('svg', { class: 'dash-orn', 'aria-hidden': 'true', focusable: 'false' }) as SVGSVGElement);
    el.setAttribute('width', at(w));
    el.setAttribute('height', at(hgt));
    el.setAttribute('viewBox', `0 0 ${at(w)} ${at(hgt)}`);
    el.style.left = `${this.board.offsetLeft}px`;
    el.style.top = `${this.board.offsetTop}px`;
    el.replaceChildren(
      svg('path', { class: 'orn-lines', d: lines, fill: 'none' }),
      svg('rect', { class: 'orn-frame', x: -4.75, y: -4.75, width: at(w + 9.5), height: at(hgt + 9.5), fill: 'none' }),
      svg('path', { class: 'orn-long', d: long, fill: 'none' }),
      svg('path', { class: 'orn-short', d: short, fill: 'none' }),
    );
    if (el.parentNode !== this.dash) this.dash.insertBefore(el, this.board);
  }
}
