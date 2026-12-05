// A widget's face: Mozel's frame (the title at the top left, when its value is from at the top right, the ⋯ that turns
// it) around the body its form draws from its shape. The four states are the same for every form: reading (the shape,
// faint, still; "Reading…" after a second), failed (the last value in the quiet ink, one line why, Try Again), empty
// (the form's own words), old (the time in the strong ink with a hollow clock, and why in its tooltip). Before anything
// is fetched or run, its question (Allow). Colours are tokens and roles, never a spec's; text is drawn as text only.

import type { CategoriesData, Form, Item, ItemsData, Link, SeriesData, Size, Status, TextData, ValueData, WidgetData, WidgetSpec, WidgetState } from '../../shared/widgets.ts';
import { LIMITS, staleAfterOf } from '../../shared/widgets.ts';
import { formatOfUnit, formatParts, formatted } from '../../shared/widget-words.ts';
import { agendaBody, todoBody, type AgendaActions } from './agenda-faces.ts';
import { h, icon, type IconName } from '../lib/dom.ts';
import { agentBall } from '../lib/pixel-ball.ts';
import { providerMark } from '../lib/provider-mark.ts';
import { providerMarkOf } from '../../shared/provider-marks.ts';
import { DEFAULT_PERIOD, PERIOD_SAYS, PERIOD_WORDS, QUOTE_PERIODS, tickerRow, type QuotePeriod } from '../../shared/quotes.ts';

export interface FaceActions {
  /** Opens a row's link: an https address in a new tab, or a tab of Mozel's to the front. */
  open: (link: Link) => void;
  retry: (id: string) => void;
  approve: (key: string) => void;
  /** The to-do and calendar widgets: where they read, and what a press on them does. */
  agenda?: AgendaActions;
  /** A ticker's period switch: the period chosen. Absent: the face draws no switch. */
  period?: (id: string, period: QuotePeriod) => void;
}
export type { AgendaActions };

const ns = 'http://www.w3.org/2000/svg';
const svg = (tag: string, attrs: Record<string, string>): SVGElement => {
  const el = document.createElementNS(ns, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  return el;
};

// ----- formats (figures: shared/widget-words.ts, where the dashboard's styles make sentences of them) -----------------------

/** How long ago, short: "now", "12m", "2h", "3d". */
export function agoShort(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const hours = Math.round(m / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
const dayWords = (at: number): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const clock = (at: number): string => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s?(AM|PM)$/, '');

/** A time as a row says it, in the format the view names ("ago" by default, "date", "time"). */
function timeWords(iso: string | undefined, format: string | undefined, now: number): string {
  if (!iso) return '';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  if (format === 'date') return dayWords(at);
  if (format === 'time') return clock(at);
  return agoShort(at, now);
}

// ----- the frame's top right -------------------------------------------------------------------------------------------

/** Whether a widget's value is old: read longer ago than it says it may be (twice its interval, or its own staleAfter). */
export function isStale(spec: WidgetSpec, state: WidgetState, now: number): boolean {
  return state.at !== null && now - state.at > staleAfterOf(spec);
}

/** What the top right says: when the value is from ("9:05", "Nov 20"), "Live", "approx.", or how old, with why. */
export function timeSpot(spec: WidgetSpec, state: WidgetState, now: number, readingLong: boolean): { text: string; stale: boolean; title: string } {
  if (state.ask) return { text: '', stale: false, title: '' };
  // The user's own words and links are not read from anywhere: no time to say.
  if (spec.sources.every((source) => source.kind === 'note' || source.kind === 'links')) return { text: '', stale: false, title: '' };
  if (state.at === null) return { text: state.reading && readingLong ? 'Reading…' : '', stale: false, title: '' };
  if (isStale(spec, state, now)) {
    const why = state.why === 'closed' ? 'Mozel was closed' : state.why === 'slept' ? 'the Mac slept' : state.error ? 'it could not be read' : 'it has not been read since';
    return { text: `${agoShort(state.at, now)} ago`, stale: true, title: `Read ${agoShort(state.at, now)} ago: ${why}` };
  }
  const approx = spec.sources.some((source) => source.kind === 'mozel.metrics' && source.measure.includes('network'));
  if (approx) return { text: 'approx.', stale: false, title: `Rough: open connections only · read at ${clock(state.at)}` };
  if (spec.refresh.every === 'live') return { text: 'Live', stale: false, title: `Read at ${clock(state.at)}` };
  const today = new Date(state.at).toDateString() === new Date(now).toDateString();
  return { text: today ? clock(state.at) : dayWords(state.at), stale: false, title: `Read at ${new Date(state.at).toLocaleString('en-US')}` };
}

/**
 * The sign a widget wears at its title, from what it reads: what a model wrote wears lines of text (no sparkle, in any
 * style: its foot says who wrote it), Mozel's own measures its chip.
 */
export function signOf(spec: WidgetSpec, data: WidgetData | null = null): IconName | 'chip' | 'pr' | 'net' | 'lines' | 'ticker' {
  if (spec.model.use !== 'none' || (data?.shape === 'text' && data.writtenBy)) return 'lines';
  const source = spec.sources[0];
  if (!source) return 'chip';
  if (source.kind === 'mozel.metrics') return source.measure.includes('network') ? 'net' : 'chip';
  if (source.kind === 'mozel.plan') return 'shield';
  if (source.kind === 'program') return source.read.startsWith('prs') || source.read.startsWith('mrs') ? 'pr' : 'shield';
  if (source.kind === 'web') return 'globe';
  if (source.kind === 'mcp') return 'layers';
  if (source.kind === 'agent') return 'lines';
  if (source.kind === 'todos') return 'check';
  if (source.kind === 'calendar') return 'calendar';
  // Stock prices: a little line that goes up and down.
  if (source.kind === 'quotes') return 'ticker';
  // A note wears a note and a list of links a link.
  if (source.kind === 'note') return 'note';
  if (source.kind === 'links') return 'link';
  if (source.kind === 'mozel.agents') return 'bot';
  return 'chip';
}

/** A few signs the app's icon set does not have, drawn in its stroke. */
export function sign(name: IconName | 'chip' | 'pr' | 'net' | 'lines' | 'ticker', size = 13): SVGElement {
  if (name !== 'chip' && name !== 'pr' && name !== 'net' && name !== 'lines' && name !== 'ticker') return icon(name, size);
  const el = svg('svg', { viewBox: '0 0 16 16', width: String(size), height: String(size), fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  const paths: Record<'chip' | 'pr' | 'net' | 'lines' | 'ticker', string[]> = {
    chip: ['M5.5 4h5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 4 10.5v-5A1.5 1.5 0 0 1 5.5 4Z', 'M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2'],
    pr: ['M4.5 2.3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z', 'M4.5 10.7a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z', 'M11.5 10.7a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z', 'M4.5 5.3v5.4M11.5 10.7V6.5a2 2 0 0 0-2-2H7.5', 'm8.8 3.2-1.4 1.3 1.4 1.3'],
    net: ['M5 13V3M2.5 5.5 5 3l2.5 2.5', 'M11 3v10M8.5 10.5 11 13l2.5-2.5'],
    lines: ['M3 4h10M3 8h10M3 12h6.5'],
    ticker: ['M2 11.5 5.5 7.5 8.3 9.6 13.8 4', 'M10.8 4h3v3'],
  };
  for (const d of paths[name]) el.append(svg('path', { d }));
  return el;
}

/** A status as its mark: a shape and its words (never colour alone). */
const STATUS_SAYS: Record<Status, string> = { ok: 'OK', failing: 'Failing', running: 'Running', waiting: 'Waiting', draft: 'Draft', 'needs-you': 'Needs you', info: 'Info', warning: 'Warning', critical: 'Critical' };
function statusMark(status: Status): HTMLElement {
  const el = h('span', { class: `wg-mark ${status}`, title: STATUS_SAYS[status], attrs: { role: 'img', 'aria-label': STATUS_SAYS[status] } });
  if (status === 'ok') el.append(icon('check', 12));
  else if (status === 'failing' || status === 'critical') el.append(icon('x', 12));
  else if (status === 'needs-you' || status === 'warning') el.append(icon('alert', 12));
  else if (status === 'info') el.append(icon('info', 12));
  else {
    const ring = svg('svg', { viewBox: '0 0 16 16', width: '12', height: '12', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'aria-hidden': 'true' });
    ring.append(svg('circle', { cx: '8', cy: '8', r: '5.6', 'stroke-dasharray': '2.2 2' }));
    if (status === 'running') ring.append(svg('circle', { cx: '8', cy: '8', r: '1.8', fill: 'currentColor', stroke: 'none' }));
    el.append(ring);
  }
  return el;
}

// ----- the bodies ---------------------------------------------------------------------------------------------------------

/**
 * How many rows a list or a ranking draws: all it has. A face is drawn for its real box: the page then keeps the rows
 * the box has room for and says the rest (`fitRows`), so that every size and every style's type and room count, not a
 * count per named size. The arguments stay for the faces that still pass them.
 */
const rowsAt = (_size?: Size, _spec?: WidgetSpec): number => LIMITS.items;

/**
 * A face drawn for its real box: a list, a ranking, a meter or a model's text keeps the rows (paragraphs) its box has
 * room for, measured as laid out (a day's divider of an agenda counts for its room, not as a row; a text's byline stays
 * under it), and says the rest in one line ("and 3 more"). Where one row and that line do not fit together, the row
 * stands alone. Called by the page once the face is in its box, and again whenever the box changes. A list that
 * scrolls inside its box instead marks itself, or its body, `data-fit="scroll"` and is left whole.
 */
export function fitRows(face: HTMLElement): void {
  const list = face.querySelector<HTMLElement>(':scope > .wg-body > :is(.wg-list, .bars, .meter, .dg, .wtk)');
  if (!list || list.closest('[data-fit="scroll"]')) return;
  if (list.matches('.wtk')) {
    alignTicker(list);
    keepRows(list);
    drawTicker(list);
  } else keepRows(list);
}

/**
 * How much smaller than its own px an element is seen: the board's CSS `zoom` scales what `getBoundingClientRect` reads
 * and not `clientHeight` or a length the page sets, so a place read from the screen is divided by this first. 1 unscaled.
 */
function seenScale(el: HTMLElement): number {
  const zoom = el.currentCSSZoom;
  return zoom > 0 ? zoom : 1;
}

/** The rows (paragraphs) a list's box has room for, the rest said in one line ("and 3 more"). */
function keepRows(list: HTMLElement): void {
  // What the face said itself (rows beyond what it drew) is counted in, and said once.
  let hidden = 0;
  for (const rest of list.querySelectorAll<HTMLElement>(':scope > .wg-rest')) {
    hidden += Number(/\d+/.exec(rest.textContent ?? '')?.[0] ?? 0);
    rest.remove();
  }
  // A text's byline (a small meter's note) is its foot: it stays, under what is kept.
  const shown = list.querySelector<HTMLElement>(':scope > .wfoot');
  const foot = shown && shown.getClientRects().length > 0 ? shown : null;
  const rows = [...list.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== shown);
  if (rows.length === 0) return;
  // The room in the list's own px, every place read from the screen turned into the same (a board drawn smaller);
  // its height as laid out, not `clientHeight`, which rounds 82.7 up to 83.
  const seen = seenScale(list);
  const box = list.getBoundingClientRect();
  const room = box.height / seen - (list.offsetHeight - list.clientHeight);
  const top = box.top;
  const below = (el: Element): number => (el.getBoundingClientRect().bottom - top) / seen;
  if (hidden === 0 && below(foot ?? rows.at(-1)!) <= room + 0.5) return;
  const counts = (el: Element): boolean => el.matches('.li, .rrow, .mrow, .wtk-row, p');
  // Measured with words in it (an empty line has no height).
  const rest = h('div', { class: 'wg-rest' }, 'and 0 more');
  list.insertBefore(rest, shown);
  const end = foot ?? rest;
  const drop = (): void => {
    const el = rows.pop()!;
    if (counts(el)) hidden += 1;
    el.remove();
  };
  while (rows.length > 1 && below(end) > room + 0.5) {
    drop();
    // A divider is never the last thing kept.
    while (rows.length > 1 && !counts(rows.at(-1)!)) drop();
  }
  if (hidden === 0 || below(end) > room + 0.5) rest.remove();
  else rest.textContent = `and ${hidden} more`;
}

function numberBody(spec: WidgetSpec, data: ValueData, size: Size): HTMLElement {
  const [figure, unit] = formatParts(data.value, spec.view.format?.['value'] ?? formatOfUnit(data.unit));
  const sub = data.delta ? `${data.delta.value > 0 ? '+' : data.delta.value < 0 ? '−' : '±'}${Math.abs(data.delta.value)} % on ${data.delta.vs}` : (data.label ?? '');
  const row = h('div', { class: 'fig-row' }, h('div', { class: 'fig-main' }, h('div', { class: 'big' }, figure, unit ? h('span', { class: 'u' }, unit) : null), sub ? h('div', { class: 'delta' }, sub) : null));
  if (data.trail && data.trail.length > 1 && size !== 'S') row.append(sparkline(data.trail));
  return row;
}

/** A line of the last values, 2 px, the last point marked in the accent; the rest quiet. */
function sparkline(values: readonly number[]): SVGElement {
  const w = 120;
  const hgt = 40;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const x = (i: number): number => 4 + (i * (w - 8)) / Math.max(1, values.length - 1);
  const y = (v: number): number => hgt - 5 - ((v - min) * (hgt - 10)) / Math.max(1, max - min);
  const line = svg('svg', { class: 'spark', viewBox: `0 0 ${w} ${hgt}`, width: String(w), height: String(hgt), 'aria-hidden': 'true' });
  line.append(svg('polyline', { points: values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  const last = values.length - 1;
  line.append(svg('circle', { class: 'spark-end', cx: x(last).toFixed(1), cy: y(values[last]!).toFixed(1), r: '4' }));
  return line;
}

/**
 * A ticker: a row per symbol, its name, a small line of the period the widget shows, its last price and its change over
 * that period (an arrow, a sign and the percent: never colour alone). At Small the line gives way to the words. The
 * numbers stand in the strong ink (their contrast is the text's); the line and the change's ground carry the accent
 * when it went up, the attention colour when it went down. A period its history does not hold yet draws the prices with
 * no line and no change, and says so in one line under the rows: asking now, or not read yet.
 */
function tickerBody(spec: WidgetSpec, state: WidgetState, data: SeriesData, size: Size, now: number, actions: FaceActions): HTMLElement {
  const period = spec.view.period ?? DEFAULT_PERIOD;
  const body = h('div', { class: 'wtk', attrs: { role: 'list', 'aria-label': spec.title } });
  let unheld = false;
  for (const row of data.series.slice(0, LIMITS.series)) {
    const last = row.last ?? row.points.at(-1)?.y ?? null;
    const drawn = tickerRow(row, period, now);
    if (!drawn.held && last !== null) unheld = true;
    const change = last === null ? null : drawn.change;
    const way = change === null ? 'none' : change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
    const price = last === null ? '—' : last.toLocaleString('en-US', { minimumFractionDigits: last < 10 ? 3 : 2, maximumFractionDigits: last < 10 ? 3 : 2 });
    const pct = change === null ? '' : `${change > 0 ? '+' : change < 0 ? '−' : '±'}${Math.abs(change).toFixed(2)}%`;
    const words = `${row.label}: ${last === null ? 'no price' : `${price}${row.currency ? ` ${row.currency}` : ''}`}${pct ? `, ${pct} ${drawn.since}` : ''}`;
    const values = last === null ? [] : drawn.values;
    body.append(
      h(
        'div',
        { class: `wtk-row ${way}`, title: words, attrs: { role: 'listitem', 'aria-label': words } },
        h('span', { class: 'wtk-sym' }, row.label),
        size !== 'S' && values.length > 1 ? tickerLine(values) : h('span', { class: 'wtk-room', attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'wtk-price' }, price, row.currency && size !== 'S' ? h('em', {}, row.currency) : null),
        h('span', { class: `wtk-chg ${way}`, attrs: { 'aria-hidden': 'true' } }, way === 'up' ? '▲' : way === 'down' ? '▼' : '', pct),
      ),
    );
  }
  if (unheld) {
    const says = state.reading ? `Asking your AI for the ${PERIOD_SAYS[period]} closes…` : `No ${PERIOD_SAYS[period]} closes yet`;
    body.append(h('div', { class: 'wfoot wtk-note', attrs: { role: 'status' } }, h('span', { class: 'wtk-note-words' }, says), !state.reading && !state.error && actions.period ? h('button', { class: 'btn sm ghost wtk-ask', type: 'button', dataset: { part: 'period-ask' }, on: { click: () => actions.retry(spec.id) } }, 'Ask Now') : null));
  }
  return body;
}

/**
 * A ticker's period switch, where it stands: from Medium the six chips in its head, right after its title; at Small one
 * chip above its rows. Null for any other widget, before anything with a history was read, and on a face that cannot be
 * pressed.
 */
export function headPeriods(spec: WidgetSpec, state: WidgetState, size: Size, actions: Pick<FaceActions, 'period'>): HTMLElement | null {
  const choose = actions.period;
  if (spec.view.form !== 'sparkline' || state.data?.shape !== 'series' || !choose || !state.data.series.some((row) => row.history)) return null;
  return periodBar(spec, size, (period) => choose(spec.id, period));
}

/**
 * A ticker's period switch: 1W 1M 3M 1Y 5Y Max as one radio group, one stop for Tab, ← → Home End to choose. At Small one
 * chip that names the period and steps to the next on a press (six chips do not fit in a cell's head beside its title, and
 * a row of them above the rows would cost a row of prices). Nothing in it moves: a choice is a change of ink.
 */
function periodBar(spec: WidgetSpec, size: Size, choose: (period: QuotePeriod) => void): HTMLElement {
  const period = spec.view.period ?? DEFAULT_PERIOD;
  if (size === 'S') {
    const next = QUOTE_PERIODS[(QUOTE_PERIODS.indexOf(period) + 1) % QUOTE_PERIODS.length]!;
    return h(
      'div',
      { class: 'wtk-periods one' },
      h('button', { class: 'wtk-period on', type: 'button', title: `Change ${PERIOD_WORDS[period]}: press for ${PERIOD_SAYS[next]}`, dataset: { part: 'period-cycle' }, attrs: { 'aria-label': `Period: ${PERIOD_SAYS[period]}. Press for ${PERIOD_SAYS[next]}` }, on: { click: () => choose(next) } }, PERIOD_SAYS[period]),
    );
  }
  const group = h('div', { class: 'wtk-periods', attrs: { role: 'radiogroup', 'aria-label': `Period of “${spec.title}”` } });
  const buttons = QUOTE_PERIODS.map((one) =>
    h(
      'button',
      {
        class: `wtk-period${one === period ? ' on' : ''}`,
        type: 'button',
        title: `Change ${PERIOD_WORDS[one]}`,
        dataset: { part: `period-${one}` },
        attrs: { role: 'radio', 'aria-checked': String(one === period), tabindex: one === period ? '0' : '-1' },
        on: { click: () => choose(one) },
      },
      PERIOD_SAYS[one],
    ),
  );
  group.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const at = buttons.findIndex((button) => button === document.activeElement);
    if (at < 0) return;
    const to = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? Math.min(buttons.length - 1, at + 1) : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? Math.max(0, at - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (to === at) return;
    // The keyboard goes with the choice at once; the face drawn for it keeps it there (its data-part).
    buttons.forEach((button, i) => {
      button.classList.toggle('on', i === to);
      button.setAttribute('aria-checked', String(i === to));
      button.tabIndex = i === to ? 0 : -1;
    });
    buttons[to]!.focus({ preventScroll: true });
    choose(QUOTE_PERIODS[to]!);
  });
  group.append(...buttons);
  return group;
}

/** What each ticker line draws, by its slot: kept for the fitting, which draws it again at the slot's real size. */
const lineValues = new WeakMap<Element, readonly number[]>();

/**
 * A ticker's line: the closes of the period, in a slot that takes the free middle of its row. Drawn first stretched to
 * the slot (a face that is never fitted, a miniature, still shows its shape), then again by `fitTicker` at the slot's
 * own size in pixels: a 2 px stroke (1.6 in a compact row), the last close a dot, and, where the row has the height for
 * it, a faint dashed rule at the period's first close, so that above it reads as up and below as down. Its colour says
 * which way the period went (as the change beside it does, with its arrow and sign).
 */
function tickerLine(values: readonly number[]): HTMLElement {
  const way = values.at(-1)! > values[0]! ? 'up' : values.at(-1)! < values[0]! ? 'down' : 'flat';
  const slot = h('span', { class: `wtk-line ${way}`, attrs: { 'aria-hidden': 'true' } });
  lineValues.set(slot, values);
  const max = Math.max(...values);
  const min = Math.min(...values);
  const x = (i: number): number => (i * 100) / Math.max(1, values.length - 1);
  const y = (v: number): number => (max === min ? 10 : 18 - ((v - min) * 16) / (max - min));
  const line = svg('svg', { viewBox: '0 0 100 20', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  line.append(svg('polyline', { points: values.map((v, i) => `${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  slot.append(line);
  return slot;
}

/** A line drawn again at its slot's size in pixels. */
function drawLine(slot: HTMLElement): void {
  const values = lineValues.get(slot);
  const w = Math.floor(slot.clientWidth);
  const hgt = Math.floor(slot.clientHeight);
  if (!values || values.length < 2 || w < 8 || hgt < 8) return;
  const compact = hgt < 22;
  const r = compact ? 2 : 2.5;
  const pad = r + 1;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const x = (i: number): number => pad + (i * (w - pad * 2)) / (values.length - 1);
  const y = (v: number): number => (max === min ? hgt / 2 : hgt - pad - ((v - min) * (hgt - pad * 2)) / (max - min));
  const line = svg('svg', { width: String(w), height: String(hgt), viewBox: `0 0 ${w} ${hgt}`, 'aria-hidden': 'true' });
  if (hgt >= 26 && max !== min) {
    const at = y(values[0]!).toFixed(1);
    line.append(svg('line', { class: 'wtk-start', x1: '0', x2: String(w), y1: at, y2: at, stroke: 'currentColor', 'stroke-width': '1', 'stroke-dasharray': '2 3' }));
  }
  line.append(svg('polyline', { points: values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-width': compact ? '1.6' : '2', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  line.append(svg('circle', { cx: x(values.length - 1).toFixed(1), cy: y(values.at(-1)!).toFixed(1), r: String(r), fill: 'currentColor' }));
  slot.replaceChildren(line);
}

/**
 * A ticker fitted to its box, around `fitRows`: its columns lined up across the rows (the widest name, price and change
 * of the rows), so that every line starts and ends at the same place and takes the room between; then, once the rows
 * that fit are kept (they shrink to a compact height before any is let go, and share what height is left: a tall box
 * has tall rows, never a half-empty card), each line drawn at its slot's size, and a row tall enough said so
 * (`data-tall`: larger figures).
 */
function alignTicker(list: HTMLElement): void {
  if (list.closest('.wg.size-S')) return;
  const seen = seenScale(list);
  for (const [part, name] of [['.wtk-sym', '--wtk-sym'], ['.wtk-price', '--wtk-price'], ['.wtk-chg', '--wtk-chg']] as const) {
    list.style.removeProperty(name);
    const widths = [...list.querySelectorAll<HTMLElement>(`:scope > .wtk-row > ${part}`)].map((el) => el.getBoundingClientRect().width / seen);
    if (widths.length > 0) list.style.setProperty(name, `${Math.ceil(Math.max(...widths))}px`);
  }
}
function drawTicker(list: HTMLElement): void {
  const row = list.querySelector<HTMLElement>(':scope > .wtk-row');
  list.toggleAttribute('data-tall', row !== null && row.getBoundingClientRect().height / seenScale(list) >= 52);
  for (const slot of list.querySelectorAll<HTMLElement>(':scope > .wtk-row > .wtk-line')) drawLine(slot);
}

function meterBody(spec: WidgetSpec, data: CategoriesData | ValueData, size: Size): HTMLElement {
  const all = data.shape === 'value' ? (data.value === null ? [] : [{ key: 'v', label: data.label ?? spec.title, value: data.value, limit: data.limit?.value ?? 100, note: data.limit?.resetsAt ? `Resets ${clock(Date.parse(data.limit.resetsAt))}` : undefined, group: undefined, quiet: false }]) : data.items;
  const rows = all.filter((row) => !row.quiet);
  // The providers nobody reported a figure for (Plan usage): one line for each sentence, naming them, under the meters;
  // never in place of a meter, never counted among the rows left out.
  const silent = new Map<string, string[]>();
  for (const row of all) if (row.quiet) silent.set(row.note ?? '', [...(silent.get(row.note ?? '') ?? []), row.group ?? row.label]);
  const body = h('div', { class: 'meter' });
  const groups = new Set(rows.map((row) => row.group ?? ''));
  let group: string | null = null;
  // Small with several programs (Plan usage of two hosts): each program's fullest row alone, named by its program,
  // so that every program is in sight; the other rows are counted in the line under them.
  const share = (row: (typeof rows)[number]): number => row.value / (row.limit && row.limit > 0 ? row.limit : 100);
  const fullest = size === 'S' && groups.size > 1 ? [...groups].map((name) => rows.filter((row) => (row.group ?? '') === name).reduce((a, b) => (share(b) > share(a) ? b : a))) : null;
  const shown = fullest ?? rows.slice(0, size === 'S' ? 3 : 6);
  const plan = spec.sources.some((source) => source.kind === 'mozel.plan');
  for (const row of shown) {
    if (fullest) {
      const name = row.group ?? row.label;
      body.append(meterRow({ ...row, label: name }, `${name}: ${row.label}`, plan && providerMarkOf(name) !== null ? providerMark(name, 12) : null));
      continue;
    }
    if (groups.size > 1 && (row.group ?? '') !== group) {
      group = row.group ?? '';
      // A plan's program (Claude Code, Codex) wears its provider's own mark before its name.
      body.append(h('div', { class: 'meter-group' }, plan && providerMarkOf(group) !== null ? providerMark(group, 12) : null, group));
    }
    body.append(meterRow(row, `${row.group ? `${row.group}: ` : ''}${row.label}`, null));
    if (size !== 'S' && row.note) body.append(h('div', { class: 'mnote' }, row.note));
  }
  const left = rows.length - shown.length;
  if (left > 0) body.append(h('div', { class: 'wg-rest' }, `and ${left} more`));
  for (const [says, names] of silent) body.append(meterNone(names.join(', '), says, plan && names.length === 1 && providerMarkOf(names[0]) !== null ? providerMark(names[0], 12) : null));
  // Small: the widget's sentence (Plan usage), where there is one, is its one-line foot in place of the first reset,
  // whole in its title; the rows give way to it as to any foot (fitRows).
  const says = data.shape === 'categories' ? data.foot : undefined;
  if (size === 'S' && says) body.append(h('div', { class: 'wfoot wg-says-line', title: says, attrs: { role: 'status' } }, says));
  else if (size === 'S' && shown[0]?.note) body.append(h('div', { class: 'wfoot' }, shown[0].note));
  const only = [...groups][0];
  if (groups.size === 1 && only && size !== 'S') body.prepend(h('div', { class: 'meter-group' }, only));
  return body;
}

/** A line with no figure (the providers nobody reported a plan for): their names and the plain sentence, no track. */
function meterNone(label: string, says: string, mark: Node | null): HTMLElement {
  return h('div', { class: 'mrow mrow-none', title: `${label}: ${says}` }, h('span', { class: 'mlabel' }, mark, label), h('span', { class: 'mnone' }, says));
}

/** One meter row: its label (after a mark, where it has one), its track and its share. */
function meterRow(row: { label: string; value: number; limit?: number | undefined; note?: string | undefined }, says: string, mark: Node | null): HTMLElement {
  const limit = row.limit && row.limit > 0 ? row.limit : 100;
  const share = Math.max(0, Math.min(1, row.value / limit));
  return h(
    'div',
    { class: `mrow${share >= 0.8 ? ' warn' : ''}`, title: `${says} ${Math.round(share * 100)}%${share >= 1 ? ' · reached' : ''}${row.note ? ` · ${row.note}` : ''}` },
    h('span', { class: 'mlabel' }, mark, row.label),
    h('span', { class: 'track', attrs: { role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(share * 100)), 'aria-label': says } }, fillOf(share)),
    h('span', { class: 'pct' }, share >= 1 ? 'reached' : `${Math.round(share * 100)}%`),
  );
}

/** A meter's fill, its share also as `--p` (0 to 1) for a style that draws it in steps (Mission's ten cells). */
function fillOf(share: number): HTMLElement {
  const fill = h('i', { style: { width: `${(share * 100).toFixed(1)}%` } });
  fill.style.setProperty('--p', share.toFixed(3));
  return fill;
}

function entityMark(item: CategoriesData['items'][number]): Element | null {
  const entity = item.entity;
  if (!entity) return null;
  if ('agent' in entity) return agentBall({ level: 'lead', tone: null, state: 'ready', size: 13, key: `wg-${entity.agent}` });
  if ('process' in entity) {
    if (entity.process === 'browsing') return icon('globe', 13);
    if (entity.process === 'terminal') return icon('terminal', 13);
    if (entity.process === 'mozel') return sign('chip', 13);
  }
  return null;
}

function barsBody(spec: WidgetSpec, data: CategoriesData, size: Size, actions: FaceActions, fewer = 0): HTMLElement {
  const format = spec.view.format?.[spec.view.value ?? 'value'] ?? formatOfUnit(data.unit);
  const items = [...data.items];
  if (spec.view.sort !== 'none' && !spec.view.sort) items.sort((a, b) => b.value - a.value);
  const max = Math.max(...items.map((item) => item.value), 1);
  const shown = items.slice(0, Math.max(1, rowsAt(size, spec) - fewer));
  const body = h('div', { class: 'bars' });
  for (const item of shown) {
    const open = item.open;
    const row = h(
      open ? 'button' : 'div',
      { class: 'rrow', ...(open ? { type: 'button', on: { click: () => actions.open(open) } } : {}), title: `${item.label}${item.note ? ` · ${item.note}` : ''}: ${formatted(item.value, format)}` },
      h('span', { class: 'n' }, entityMark(item), h('span', { class: 'nl' }, item.label), item.note ? h('em', {}, item.note) : null),
      h('span', { class: 'bar-track' }, h('span', { class: 'wg-bar', style: { width: `${Math.max(item.value > 0 ? 2 : 0, (item.value / max) * 100).toFixed(1)}%` } })),
      h('span', { class: 'val' }, formatted(item.value, format)),
    );
    body.append(row);
  }
  if (items.length > shown.length) body.append(h('div', { class: 'wg-rest' }, `and ${items.length - shown.length} more`));
  return body;
}

function columnsBody(spec: WidgetSpec, data: SeriesData): HTMLElement {
  const points = data.series[0]?.points ?? [];
  const format = spec.view.format?.[spec.view.y ?? 'y'] ?? 'compact';
  const values = points.map((point) => point.y ?? 0);
  const total = values.reduce((a, b) => a + b, 0);
  const max = Math.max(...values, 1);
  const mostAt = values.indexOf(Math.max(...values));
  const highlight = spec.view.highlight;
  const strong = (i: number): boolean => (highlight ? (highlight.equals === 'last' ? i === points.length - 1 : highlight.equals === 'max' ? i === mostAt : points[i]?.x === highlight.equals) : i === points.length - 1);
  const cols = h('div', { class: 'cols', attrs: { role: 'img', 'aria-label': `${spec.title}: ${points.map((point) => `${point.x} ${formatted(point.y, format)}`).join(', ')}` } });
  points.forEach((point, i) => {
    cols.append(h('i', { class: strong(i) ? 'now' : '', title: `${point.x}: ${formatted(point.y, format)}`, style: { height: `${Math.max(point.y ? 2 : 0, ((point.y ?? 0) / max) * 100).toFixed(1)}%` } }));
  });
  const most = mostAt >= 0 && values[mostAt]! > 0 ? ` · most on ${points[mostAt]!.x}` : '';
  return h(
    'div',
    { class: 'trend' },
    h('div', { class: 'trend-top' }, h('span', { class: 'big' }, formatted(total, format, '')), h('span', { class: 'delta' }, `in ${points.length} ${points.length === 1 ? 'day' : 'days'}${most}`)),
    cols,
    spec.view.axis?.x === 'none' ? null : h('div', { class: 'axis' }, h('span', {}, points[0]?.x ?? ''), h('span', {}, points.at(-1)?.x ?? '')),
  );
}

/** The icon each link's site last showed (main's site icons, by address), for the rows of a list of links. */
let linkIcons: Readonly<Record<string, string>> = {};
export function setLinkIcons(icons: Readonly<Record<string, string>> | undefined): void {
  linkIcons = icons ?? {};
}

function listBody(spec: WidgetSpec, data: ItemsData, size: Size, now: number, actions: FaceActions, fewer = 0): HTMLElement {
  if (spec.view.mode === 'todo') return todoBody(spec, data, size, now, actions.agenda, fewer);
  if (spec.view.mode === 'agenda') return agendaBody(spec, data, size, now, actions.agenda, fewer);
  const timeFormat = spec.view.format?.['time'];
  const body = h('div', { class: 'wg-list' });
  const shown = data.items.slice(0, Math.max(1, rowsAt(size, spec) - fewer));
  for (const item of shown) {
    const link = item.link;
    const siteIcon = typeof link === 'string' && spec.sources[0]?.kind === 'links' ? linkIcons[link] : undefined;
    const lead = siteIcon ? h('img', { class: 'wg-site-icon', attrs: { src: siteIcon, alt: '', width: '14', height: '14', draggable: 'false' } }) : item.status ? statusMark(item.status) : item.tags?.[0] ? h('span', { class: `sev ${item.tags[0].toLowerCase()}` }, item.tags[0].charAt(0).toUpperCase() + item.tags[0].slice(1)) : null;
    const when = timeWords(item.time, timeFormat, now);
    const row = h(
      link ? 'button' : 'div',
      { class: `li${lead ? '' : ' bare'}`, ...(link ? { type: 'button', on: { click: () => actions.open(link) } } : {}), title: rowTitle(item) },
      lead ?? h('span', { class: 'wg-mark none', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'tt' }, h('span', { class: 'tl' }, item.title), item.subtitle ? h('em', {}, item.subtitle) : null),
      h('span', { class: 'wg-when' }, when),
    );
    body.append(row);
  }
  if (data.items.length > shown.length) body.append(h('div', { class: 'wg-rest' }, `and ${data.items.length - shown.length} more`));
  return body;
}
// ----- to-dos and the agenda: their faces are agenda-faces.ts -------------------------------------------------------------

/**
 * A widget macOS does not let read. Not asked yet: what it would show, and the button that asks (macOS's own dialog, on
 * this press only). Denied, or calendars allowed to add only: one line and the way to System Settings' pane.
 * Restricted (a profile or Screen Time): one line.
 */
function accessFace(access: NonNullable<WidgetState['access']>, agenda: AgendaActions | undefined): HTMLElement {
  const what = access.service === 'reminders' ? 'Reminders' : 'Calendars';
  const words =
    access.status === 'not-determined'
      ? access.service === 'reminders'
        ? 'Show your reminders here, and tick them off. macOS asks you once.'
        : 'Show today’s and tomorrow’s events from every calendar on this Mac. macOS asks you once.'
      : access.status === 'restricted'
        ? `Access to ${what} is restricted on this Mac.`
        : access.status === 'write-only'
          ? 'Mozel may add events but not read them. Allow full access in System Settings.'
          : `Mozel is not allowed to read ${what}. Allow it in System Settings.`;
  const button =
    access.status === 'not-determined'
      ? h('button', { class: 'btn sm primary wg-allow', type: 'button', dataset: { part: 'allow-access' }, on: { click: () => agenda?.requestAccess() } }, `Allow Access to ${what}`)
      : access.status === 'restricted'
        ? null
        : h('button', { class: 'btn sm wg-privacy', type: 'button', dataset: { part: 'open-privacy' }, on: { click: () => agenda?.openPrivacy() } }, 'Open System Settings');
  // The question's sign as on any widget that asks first (a shield); a refusal's a lock.
  return h('div', { class: `wg-ask wg-access ${access.status}` }, h('div', { class: 'wg-ask-words' }, icon(access.status === 'not-determined' ? 'shield' : 'lock', 13), h('span', {}, words)), button ? h('div', { class: 'wg-ask-acts' }, button) : null);
}

const rowTitle = (item: Item): string => [item.title, item.subtitle, item.status ? STATUS_SAYS[item.status] : null, item.tags?.join(', ')].filter(Boolean).join(' · ');

function textBody(data: TextData, actions: FaceActions): HTMLElement {
  const body = h('div', { class: 'dg' });
  for (const paragraph of data.paragraphs) {
    const p = h('p', {}, paragraph.text);
    for (const n of paragraph.sources) {
      const source = data.sources[n - 1];
      p.append(' ', source ? h('button', { class: 'src', type: 'button', title: source.title, on: { click: () => actions.open(source.url) } }, String(n)) : h('span', { class: 'src' }, String(n)));
    }
    body.append(p);
  }
  // Who wrote it, in words (no sparkle): its byline slopes as the text does, the figures after it stand.
  const by = data.writtenBy ? `Written by ${data.writtenBy.model}` : '';
  const tokens = data.tokens ? `${formatted(data.tokens, 'compact', '')} tokens` : '';
  const rest = [tokens, data.sources.length > 0 ? `${data.sources.length} ${data.sources.length === 1 ? 'source' : 'sources'}` : ''].filter(Boolean).join(' · ');
  if (by || rest) body.append(h('div', { class: 'wfoot' }, by ? h('span', { class: 'wby' }, by) : null, rest ? h('span', { class: 'wrest' }, by ? ` · ${rest}` : rest) : null));
  return body;
}

/** Whether a widget's data has nothing to show. */
export function isEmpty(data: WidgetData): boolean {
  switch (data.shape) {
    case 'value':
      return data.value === null;
    case 'series':
      return data.series.every((series) => series.last === undefined && series.points.every((point) => !point.y));
    case 'categories':
      return data.items.length === 0;
    case 'items':
      return data.items.length === 0;
    case 'text':
      return data.paragraphs.length === 0;
    default:
      return true;
  }
}

/** The form's own words when there is nothing. */
const EMPTY_WORDS: Record<Form, string> = { number: 'Nothing yet', meter: 'Nothing said yet', bars: 'Nothing is running', 'stacked-bar': 'Nothing yet', columns: 'No days yet', 'stacked-columns': 'No days yet', line: 'Nothing yet', area: 'Nothing yet', sparkline: 'Nothing yet', heatmap: 'Nothing yet', 'status-grid': 'Nothing yet', table: 'Nothing yet', list: 'Nothing here', text: 'Nothing written yet' };

/** The body of a widget's face for its state. */
export function faceBody(spec: WidgetSpec, state: WidgetState, size: Size, now: number, actions: FaceActions, fewer = 0): HTMLElement {
  if (state.access) return accessFace(state.access, actions.agenda);
  if (state.ask) {
    const ask = state.ask;
    return h(
      'div',
      { class: 'wg-ask' },
      h('div', { class: 'wg-ask-words' }, icon('shield', 13), h('span', {}, ask.says)),
      h('div', { class: 'wg-ask-acts' }, h('button', { class: 'btn sm primary wg-allow', type: 'button', on: { click: () => actions.approve(ask.key) } }, 'Allow')),
    );
  }
  const data = state.data;
  if (!data) {
    if (state.error) return h('div', { class: 'wg-body' }, errLine(spec, state, actions));
    // Reading: the shape, faint and still (nothing turns).
    return h('div', { class: 'wg-body ghost', attrs: { 'aria-busy': 'true' } }, h('i', { class: 'ghostline' }), h('i', { class: 'ghostline short' }), h('i', { class: 'ghostline' }));
  }
  // One sentence under the rows where the read says one; a
  // small meter says it as its foot instead (meterBody).
  const inMeter = size === 'S' && spec.view.form === 'meter' && !isEmpty(data);
  const foot = data.shape === 'categories' && data.foot && !inMeter ? h('p', { class: 'wg-says', attrs: { role: 'status' } }, data.foot) : null;
  if (isEmpty(data)) return h('div', { class: 'wg-body' }, h('div', { class: 'wg-empty' }, spec.words?.empty ?? EMPTY_WORDS[spec.view.form]), foot, state.error ? errLine(spec, state, actions) : null);
  let inner: HTMLElement;
  if (spec.view.form === 'number' && data.shape === 'value') inner = numberBody(spec, data, size);
  else if (spec.view.form === 'meter' && (data.shape === 'categories' || data.shape === 'value')) inner = meterBody(spec, data, size);
  else if (spec.view.form === 'bars' && data.shape === 'categories') inner = barsBody(spec, data, size, actions, fewer);
  else if (spec.view.form === 'columns' && data.shape === 'series') inner = columnsBody(spec, data);
  else if (spec.view.form === 'sparkline' && data.shape === 'series') inner = tickerBody(spec, state, data, size, now, actions);
  else if (spec.view.form === 'list' && data.shape === 'items') inner = listBody(spec, data, size, now, actions, fewer);
  else if (spec.view.form === 'text' && data.shape === 'text') inner = textBody(data, actions);
  else inner = h('div', { class: 'wg-empty' }, 'This form is not drawn by this version of Mozel yet');
  // Failed: the last value stays, whole and in the quiet ink (dashboard.css), with why and Try Again.
  if (state.error) inner.classList.add('faded');
  // A small ticker's period chip stands above its rows (from Medium the six stand in its head: `headPeriods`); a face that
  // cannot be pressed (a miniature) has none.
  const bar = size === 'S' ? headPeriods(spec, state, size, actions) : null;
  return h('div', { class: 'wg-body' }, bar, inner, foot, state.error ? errLine(spec, state, actions) : null);
}

export function errLine(spec: WidgetSpec, state: WidgetState, actions: Pick<FaceActions, 'retry'>): HTMLElement {
  return h('div', { class: 'errline', attrs: { role: 'status' } }, icon('alert', 12), h('span', { class: 'err-words', title: state.error ?? '' }, state.error ?? ''), h('button', { class: 'btn sm ghost wg-retry', type: 'button', on: { click: () => actions.retry(spec.id) } }, 'Try Again'));
}
