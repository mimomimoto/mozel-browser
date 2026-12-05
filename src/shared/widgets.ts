// The dashboard's widgets. A widget is data, never
// code: a typed JSON spec (`mozel.widget/1`) in three layers, read the same way by main (before it is saved, read or
// drawn) and by the page (to draw it and to say what is wrong).
//
//   1. Parameters, in fixed groups: name and intent, the projects it is about, its sources (up to six, of thirteen kinds,
//      "this Mac" among them), a model with caps, transform steps (twelve, declarative), refresh, alerts, layout and
//      words. Fixed kinds and choices only; a program's arguments are Mozel's, never the spec's.
//   2. The data's shape: one of seven (value, series, categories, items, table, text, matrix), with fixed fields and
//      limits. What the sources and steps make always ends as the declared shape, or it is not drawn.
//   3. The view: a small grammar (a form of the shape's, channels, colour roles, formats, a highlight, a reference …).
//      Colours, fonts, sizes in pixels, markup and expressions cannot be written.
//
// Mozel derives the rest, which nobody writes: the permissions (hosts, programs, folders, model runs) and the cost.
//
// This version reads a part of the grammar: `checkWidget` refuses, with the code `not-yet`,
// what the spec allows but this Mozel cannot read or draw yet (say so rather than draw nothing). `{ grammar: true }`
// checks the grammar alone (the AI's flow, imports). The Launcher is not a spec: it is the board's one
// built-in part. Pure; no I/O.

import type { AgendaList, Service } from './eventkit.ts';
import type { GalleryView } from './dash-gallery.ts';
import { fromFlow, MAX_H, MAX_Y, OLD_COL, OLD_ROW, readingOrder, UNITS, wholePlaces, type Least, type Place } from './dash-places.ts';
import { below, COLUMNS_MAX, fit, pack, readingOrder as gridOrder, ROWS_MAX, SIZE_ORDER, SIZE_SPAN, spanIn, spotsOf, type Cells, type Spots } from './dash-grid.ts';
import { QUOTE_PERIODS, QUOTES_FLOOR, QUOTES_FLOOR_SAYS, QUOTES_MAX, cleanSymbol, type QuoteHistory, type QuotePeriod } from './quotes.ts';

export const WIDGET_SPEC = 'mozel.widget/1';
export const BOARD_SPEC = 'mozel.dashboard/3';

// ----- shared words ---------------------------------------------------------------------------------------------------

export type Status = 'ok' | 'failing' | 'running' | 'waiting' | 'draft' | 'needs-you' | 'info' | 'warning' | 'critical';
export const STATUSES: readonly Status[] = ['ok', 'failing', 'running', 'waiting', 'draft', 'needs-you', 'info', 'warning', 'critical'];
/** A link in data: an https address, or a place in Mozel (a tab, a project, a conversation). */
export type Link = string | { tab: string } | { project: string } | { conversation: string };
/** What a row stands for, so that its colour follows the thing and not its rank. */
export type EntityRef = { agent: string } | { project: string } | { process: string };
export type Unit = 'count' | 'tokens' | 'bytes' | 'bytes/s' | 'percent' | 'ms' | 's' | 'usd' | { count: string };

// ----- layer 1: parameters --------------------------------------------------------------------------------------------

/** What a Plan usage widget shows: 'all', or one provider's kind (`claude-code` or `claude`, `codex`, `gemini`, `opencode`, …). */
export type PlanProgram = string;

export type SourceKind = 'mozel.metrics' | 'mozel.usage' | 'mozel.plan' | 'mozel.agents' | 'local.files' | 'local.git' | 'program' | 'web' | 'agent' | 'mcp' | 'widget' | 'todos' | 'calendar' | 'note' | 'links' | 'quotes' | 'test';
// (Later kinds, from `todos` on, are added at the end, so that a board saved before them reads as it did.)
export const SOURCE_KINDS: readonly SourceKind[] = ['mozel.metrics', 'mozel.usage', 'mozel.plan', 'mozel.agents', 'local.files', 'local.git', 'program', 'web', 'agent', 'mcp', 'widget', 'todos', 'calendar', 'note', 'links', 'quotes'];
/** The most links a Links widget holds. */
export const LINKS_MAX = 12;
/** The longest a Note's text may be. */
export const NOTE_MAX = 4_000;

/** The reads of the user's programs: a closed list, each with fixed arguments and fixed fields; none writes. */
export const PROGRAM_READS = {
  gh: ['prs.mine', 'prs.review-requested', 'prs.of-projects', 'issues.assigned', 'issues.of-projects', 'advisories', 'releases.of-projects', 'runs.of-projects'],
  glab: ['mrs.mine', 'mrs.of-projects', 'pipelines.of-projects', 'issues.assigned'],
} as const;
export type Program = keyof typeof PROGRAM_READS;

export type Source =
  | { id: string; kind: 'mozel.metrics'; measure: Array<'memory' | 'cpu' | 'network'>; by: 'tree' | 'process' | 'kind'; top?: number }
  | { id: string; kind: 'mozel.usage'; of: 'tokens' | 'turns' | 'cost'; by: Array<'day' | 'hour' | 'agent' | 'model' | 'project'>; window: '24h' | '7d' | '14d' | '30d' }
  | { id: string; kind: 'mozel.plan'; program: PlanProgram }
  | { id: string; kind: 'mozel.agents'; count: 'at-work' | 'waiting' | 'all' }
  | { id: string; kind: 'local.files'; /** "projects", a {folder:name} place, or a folder's whole path. */ in: string; files: 'lockfiles' | 'logs' | { glob: string }; read: 'packages' | 'tail' | 'json' | 'count'; pointer?: string }
  | { id: string; kind: 'local.git'; in: 'projects'; read: 'status' | 'branches' | 'ahead-behind' | 'log' | 'stashes'; since?: Window }
  | { id: string; kind: 'program'; program: Program; read: string; with?: ProgramWith }
  | { id: string; kind: 'web'; url: string; format: 'rss' | 'atom' | 'jsonfeed' | 'json' | 'page'; at?: string; fields?: Record<string, string>; key?: { name: string }; page?: string }
  | { id: string; kind: 'agent'; prompt: string; reads: string[]; tools: Tools }
  | { id: string; kind: 'mcp'; server: string; resource: string }
  | { id: string; kind: 'widget'; widget: string }
  /**
   * The user's to-dos: the Mac's Reminders through Mozel's EventKit helper, elsewhere Mozel's own list.
   * `lists`: the lists shown, by their ids; none named, every list.
   */
  | { id: string; kind: 'todos'; lists: string[] }
  /**
   * The user's calendar: every calendar the Mac has (its accounts) through the helper, elsewhere Mozel's own; `days`
   * from today (2: today and tomorrow); `automations`: the next runs of Mozel's own automations in the same list.
   */
  | { id: string; kind: 'calendar'; calendars: string[]; days: number; automations: boolean }
  /**
   * The user's own words, kept in the spec and shown as they were written: a Note. Nothing is read
   * from anywhere; drawn as text only.
   */
  | { id: string; kind: 'note'; text: string }
  /** The user's own links, each a title and an https address (opened as a tab): a Links widget. Nothing is fetched. */
  | { id: string; kind: 'links'; links: Array<{ title: string; url: string }> }
  /**
   * Stock prices (shared/quotes.ts): up to eight symbols, their prices looked up by the AI the
   * user chose for dashboard widgets, through its host (one run a read). Mozel asks no quote service itself.
   */
  | { id: string; kind: 'quotes'; symbols: string[] }
  | { id: string; kind: 'test'; name: string };

export type Window = '1h' | '24h' | '7d' | '14d' | '30d';

/**
 * What a model run may use besides what it is given (the declared sites and the project files): a read-only web tool limited to the hosts named here (GET, https, no cookies, robots.txt, the same fetch and
 * approvals as a `web` source), and read-only access to the files of the widget's projects (no writes, no commands, no
 * secret's file). `none`: it only writes from what it is given.
 */
export type Tools = 'none' | { web?: string[]; files?: 'projects' };
export interface ProgramWith {
  state?: 'open' | 'closed' | 'merged' | 'all';
  severity?: Array<'critical' | 'high' | 'medium' | 'low'>;
  ecosystem?: 'npm';
  since?: Window;
  limit?: number;
}

export type Projects = { mode: 'all' } | { mode: 'current' } | { mode: 'chosen'; chosen: string[] };

export interface ModelCaps {
  tokensPerRun: number;
  runsPerDay: number;
  tokensPerDay: number;
}
export type ModelParam = { use: 'none' } | { use: 'light'; effort?: 'low' | 'medium' | 'high'; caps: ModelCaps } | { use: 'chosen'; program: string; model: string; effort?: 'low' | 'medium' | 'high'; caps: ModelCaps };

/** A comparison the filter and the alerts know; nothing else compares. */
export type Op = 'eq' | 'ne' | 'in' | 'gte' | 'lte' | 'contains' | 'exists' | 'before' | 'after' | 'within';
export interface Where {
  field: string;
  op: Op;
  value?: string | number | boolean | Array<string | number>;
}

export type Step =
  | { step: 'pick'; from?: string; as?: string; fields: Record<string, string> }
  | { step: 'filter'; from?: string; as?: string; where: Where[]; any?: boolean }
  | { step: 'sort'; from?: string; as?: string; by: string; order: 'asc' | 'desc' }
  | { step: 'limit'; from?: string; as?: string; n: number }
  | { step: 'dedupe'; from?: string; as?: string; by: string }
  | { step: 'window'; from?: string; as?: string; field: string; last: Window }
  | { step: 'union'; from: string[]; as?: string }
  | { step: 'group'; from?: string; as?: string; by: string[]; into: 'categories' | 'series' | 'matrix' }
  | { step: 'aggregate'; from?: string; as?: string; op: 'count' | 'sum' | 'avg' | 'min' | 'max' | 'last' | 'rate'; field?: string; per?: 'second' | 'minute' }
  | { step: 'fold'; from?: string; as?: string; after: number; into: 'Other' }
  | { step: 'match'; from?: string; as?: string; against: string; key: string; version: string }
  | { step: 'summarise'; from?: string | string[]; as?: string; prompt: string; maxLines: number; cite: boolean; tools?: Tools };
export const STEPS = ['pick', 'filter', 'sort', 'limit', 'dedupe', 'window', 'union', 'group', 'aggregate', 'fold', 'match', 'summarise'] as const;

export type Every = 'live' | '1m' | '5m' | '15m' | '1h' | '6h' | '1d' | 'manual';
export const EVERY_ORDER: readonly Every[] = ['live', '1m', '5m', '15m', '1h', '6h', '1d', 'manual'];
export const EVERY_SAYS: Record<Every, string> = { live: 'Live', '1m': '1 min', '5m': '5 min', '15m': '15 min', '1h': '1 h', '6h': '6 h', '1d': 'Daily', manual: 'By hand' };
export const EVERY_MS: Record<Every, number> = { live: 10_000, '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '6h': 21_600_000, '1d': 86_400_000, manual: Number.POSITIVE_INFINITY };
export type RefreshOn = 'open' | 'schedule' | 'event:turn-ended' | 'event:task-pushed' | 'event:files-changed' | 'event:widget-changed' | 'event:plan-reported';
export const REFRESH_ON: readonly RefreshOn[] = ['open', 'schedule', 'event:turn-ended', 'event:task-pushed', 'event:files-changed', 'event:widget-changed', 'event:plan-reported'];

export interface Refresh {
  every: Every;
  /** For `1d`: the time of day ("08:00"). */
  at?: string;
  days?: 'every-day' | 'weekdays';
  /** Only between these times of day ("08:00-21:00"). */
  between?: string;
  on?: RefreshOn[];
  /** `in-sight`: only while a window shows the dashboard; `open`: while Mozel is open, also out of sight. */
  while?: 'in-sight' | 'open';
  /** When it begins to say that it is old (milliseconds; at least the interval). Twice the interval by default. */
  staleAfter?: number;
}

export interface Alert {
  when: { field: string; op: 'gte' | 'lte' | 'becomes' | 'new-item' | 'changes'; value?: string | number };
  say: string;
  repeat: 'once' | 'daily';
  quiet?: string;
  enabled: boolean;
}

export type Size = 'S' | 'M' | 'L' | 'W' | 'XL';
export const SIZES: readonly Size[] = ['S', 'M', 'L', 'W', 'XL'];

// ----- layer 2: the data's shape ------------------------------------------------------------------------------------

export type Shape = 'value' | 'series' | 'categories' | 'items' | 'table' | 'text' | 'matrix';
export const SHAPES: readonly Shape[] = ['value', 'series', 'categories', 'items', 'table', 'text', 'matrix'];

export interface ValueData {
  shape: 'value';
  value: number | null;
  unit: Unit;
  label?: string;
  delta?: { value: number; vs: 'yesterday' | 'last week' | 'previous'; good: 'up' | 'down' | 'neither' };
  limit?: { value: number; label?: string; resetsAt?: string };
  trail?: number[];
  at: string;
}
export interface SeriesData {
  shape: 'series';
  unit: Unit;
  x: 'time' | 'category';
  /**
   * A row each. A ticker's also says its last value, what its change is measured from (`base`: the session's open,
   * or the previous close) and its currency. A ticker's row may carry its history instead of a base: the face draws
   * the period the widget shows from it (shared/quotes.ts, `tickerRow`).
   */
  series: Array<{ key: string; label: string; entity?: EntityRef; points: Array<{ x: string; y: number | null }>; last?: number; base?: number; baseSays?: 'open' | 'previous close'; currency?: string; history?: QuoteHistory }>;
  at: string;
}
export interface CategoryItem {
  key: string;
  label: string;
  value: number;
  limit?: number;
  note?: string;
  /** No figure was reported for it: its row says `note` in place of a meter (Plan usage of a provider nobody reports). */
  quiet?: boolean;
  entity?: EntityRef;
  group?: string;
  open?: Link;
}
export interface CategoriesData {
  shape: 'categories';
  unit: Unit;
  items: CategoryItem[];
  total?: number;
  /** One sentence under the rows, where a read has one to say. */
  foot?: string;
  at: string;
}
export interface Item {
  key: string;
  title: string;
  subtitle?: string;
  link?: Link;
  status?: Status;
  time?: string;
  tags?: string[];
  from?: string;
  /** A to-do's: whether it is done (its row's checkbox). */
  done?: boolean;
  /** An event's end. */
  end?: string;
  /** An event that lasts the day, or a to-do due on a day with no time. */
  allDay?: boolean;
  /** What a row of an agenda is: an event, or the next run of one of Mozel's automations. */
  sign?: 'event' | 'automation';
  /** A row of Mozel's own list or calendar (it can be deleted). */
  own?: boolean;
  /** A to-do's list or an event's calendar colour, "#rrggbb": a small mark beside the row, never its words. */
  color?: string;
  /** Where an event is, as its calendar says. */
  place?: string;
}
export interface ItemsData {
  shape: 'items';
  items: Item[];
  at: string;
}
export interface TableData {
  shape: 'table';
  columns: Array<{ key: string; label: string; type: 'text' | 'number' | 'bytes' | 'rate' | 'percent' | 'time' | 'status' | 'link' | 'entity'; unit?: Unit }>;
  rows: Array<Record<string, unknown>>;
  at: string;
}
export interface TextData {
  shape: 'text';
  paragraphs: Array<{ text: string; sources: number[] }>;
  sources: Array<{ title: string; url: string }>;
  writtenBy?: { program: string; model: string };
  tokens?: number;
  at: string;
}
export interface MatrixData {
  shape: 'matrix';
  rows: Array<{ key: string; label: string; entity?: EntityRef }>;
  columns: Array<{ key: string; label: string }>;
  cells: Array<Array<number | Status | null>>;
  unit?: Unit;
  at: string;
}
export type WidgetData = ValueData | SeriesData | CategoriesData | ItemsData | TableData | TextData | MatrixData;

/** How many of each a shape carries at most. */
export const LIMITS = { trail: 30, series: 8, points: 120, categories: 24, items: 50, columns: 6, rows: 50, paragraphs: 8, textSources: 12, matrixRows: 12, matrixColumns: 24 } as const;

// ----- layer 3: the view -------------------------------------------------------------------------------------------

export type Form = 'number' | 'meter' | 'bars' | 'stacked-bar' | 'columns' | 'stacked-columns' | 'line' | 'area' | 'sparkline' | 'heatmap' | 'status-grid' | 'table' | 'list' | 'text';
export const FORMS_OF: Record<Shape, readonly Form[]> = {
  value: ['number', 'meter'],
  series: ['columns', 'stacked-columns', 'line', 'area', 'sparkline'],
  categories: ['bars', 'meter', 'stacked-bar'],
  items: ['list'],
  table: ['table'],
  text: ['text'],
  matrix: ['heatmap', 'status-grid'],
};
/** The forms this version draws. */
export const DRAWN_FORMS: readonly Form[] = ['number', 'meter', 'bars', 'columns', 'list', 'text', 'sparkline'];

/** The name of what a form draws (Figure, Meter, Ranking, Trend, List, Digest): the back's Type. */
export function typeOfForm(form: Form): string {
  const names: Record<Form, string> = { number: 'Figure', meter: 'Meter', bars: 'Ranking', 'stacked-bar': 'Ranking', columns: 'Trend', 'stacked-columns': 'Trend', line: 'Trend', area: 'Trend', sparkline: 'Figure', heatmap: 'Matrix', 'status-grid': 'Matrix', table: 'Table', list: 'List', text: 'Digest' };
  return names[form];
}
/** The named sizes offered for each form (4 columns: S 1×1, M 2×1, L 2×2, W 4×1, XL 4×2): its back's chips. Its room may be any span of `SPANS_OF`. */
export const SIZES_OF: Record<Form, readonly Size[]> = {
  number: ['S', 'M'],
  meter: ['S', 'M', 'L'],
  bars: ['M', 'L', 'W'],
  'stacked-bar': ['M', 'W'],
  columns: ['M', 'L', 'W', 'XL'],
  'stacked-columns': ['M', 'L', 'W', 'XL'],
  line: ['M', 'L', 'W', 'XL'],
  area: ['M', 'L', 'W'],
  // A row per series, its last value, its change and a line (the stock prices' form); Extra Large: eight symbols with
  // tall lines.
  sparkline: ['S', 'M', 'L', 'W', 'XL'],
  heatmap: ['W', 'XL'],
  'status-grid': ['M', 'L', 'W', 'XL'],
  table: ['L', 'W', 'XL'],
  list: ['M', 'L', 'W', 'XL'],
  text: ['M', 'L', 'W', 'XL'],
};

/** A part's room on the board in cells: columns of the board's four, rows of its row height. */
export interface Span {
  cols: number;
  rows: number;
}
export const BOARD_COLUMNS = 4;
export const MAX_ROWS = 4;
/**
 * How small and how large each form may be drawn, in cells (any span between the two, not only the five named
 * sizes): the least its body needs (a list or a ranking its rows and a line's width, a figure one cell) and the
 * most where more room would show nothing more (a figure, a meter). Every named size a form had stays inside its range.
 */
export const SPANS_OF: Record<Form, { min: Span; max: Span }> = {
  number: { min: { cols: 1, rows: 1 }, max: { cols: 2, rows: 2 } },
  sparkline: { min: { cols: 1, rows: 1 }, max: { cols: 4, rows: 2 } },
  meter: { min: { cols: 1, rows: 1 }, max: { cols: 4, rows: 2 } },
  bars: { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 4 } },
  'stacked-bar': { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 2 } },
  columns: { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 4 } },
  'stacked-columns': { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 4 } },
  line: { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 4 } },
  area: { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 4 } },
  heatmap: { min: { cols: 4, rows: 1 }, max: { cols: 4, rows: 4 } },
  'status-grid': { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 4 } },
  table: { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 4 } },
  list: { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 4 } },
  text: { min: { cols: 2, rows: 1 }, max: { cols: 4, rows: 4 } },
};
export type Format = 'number' | 'compact' | 'percent' | 'bytes' | 'rate' | 'tokens' | 'duration' | 'ago' | 'date' | 'time' | 'usd';
export const FORMATS: readonly Format[] = ['number', 'compact', 'percent', 'bytes', 'rate', 'tokens', 'duration', 'ago', 'date', 'time', 'usd'];

export interface View {
  form: Form;
  x?: string;
  y?: string;
  series?: string;
  label?: string;
  value?: string;
  columns?: string[];
  color?: 'accent' | 'series' | 'sequential' | 'status' | 'muted';
  highlight?: { field: string; equals: string };
  reference?: { value: number | 'limit'; label?: string };
  sort?: { by: string; order: 'asc' | 'desc' } | 'none';
  fold?: { after: number };
  scale?: { y: 'linear' | 'log' };
  format?: Record<string, Format>;
  annotate?: 'none' | 'last' | 'max' | 'ends' | 'each';
  axis?: { x?: 'ends' | 'ticks' | 'none'; y?: 'ticks' | 'none' };
  legend?: 'auto' | 'none';
  bar?: string;
  density?: 'regular' | 'compact';
  /** How a list's rows are drawn: to-dos with a checkbox each and a field to add one, or an agenda, time first. */
  mode?: 'todo' | 'agenda';
  /**
   * What a to-do or calendar widget shows (its back's Show or View row): to-dos due by today, within
   * the week, or all of them (the default); a calendar's view, chosen from its box (auto, the default) or named.
   */
  show?: TodoShow | CalendarShow;
  /** The period a ticker shows (its switch): 1W to 1Y from daily closes, 5Y and Max from monthly ones. Absent: 3M. */
  period?: QuotePeriod;
}
export type TodoShow = 'today' | 'week' | 'all';
export type CalendarShow = 'auto' | 'agenda' | 'day' | 'week';
export const TODO_SHOWS: readonly TodoShow[] = ['today', 'week', 'all'];
export const CALENDAR_SHOWS: readonly CalendarShow[] = ['auto', 'agenda', 'day', 'week'];

// ----- the spec ------------------------------------------------------------------------------------------------------

export interface WidgetSpec {
  spec: typeof WIDGET_SPEC;
  /** Made by Mozel; dropped in an export and made anew in an import. */
  id: string;
  title: string;
  intent?: string;
  description?: string;
  projects: Projects;
  sources: Source[];
  model: ModelParam;
  transform: Step[];
  shape: Shape;
  view: View;
  refresh: Refresh;
  alerts: Alert[];
  /**
   * Where it stands, and how large it is, is the board's (`Board.places`). `size` is the named size
   * nearest to its place, which the forms draw by where they draw by name, and the box a widget without a place is
   * given. `cols` and `rows` (both or neither) are a room in cells of the board's first form, read to convert it.
   */
  layout: { size: Size; cols?: number; rows?: number; block?: string };
  words?: { empty?: string };
}

// ----- what each kind of source is ------------------------------------------------------------------------------------

/** How often a kind may be read, what it starts with, and whether it reads only while the dashboard is in sight. */
export interface KindInfo {
  floor: number;
  floorSays: string;
  every: Every;
  on: RefreshOn[];
  while: 'in-sight' | 'open';
  /** Where it reads, in the words of the permissions. */
  where: string;
}
export const KINDS: Record<SourceKind, KindInfo> = {
  'mozel.metrics': { floor: 10_000, floorSays: '10 seconds', every: 'live', on: ['open', 'schedule'], while: 'in-sight', where: 'this Mac' },
  'mozel.usage': { floor: 60_000, floorSays: 'a minute', every: '1m', on: ['open', 'schedule', 'event:turn-ended'], while: 'in-sight', where: 'this Mac' },
  'mozel.plan': { floor: 20_000, floorSays: '20 seconds', every: '5m', on: ['open', 'schedule', 'event:plan-reported'], while: 'open', where: 'your hosts’ reports' },
  'mozel.agents': { floor: 10_000, floorSays: '10 seconds', every: 'live', on: ['open', 'schedule'], while: 'in-sight', where: 'this Mac' },
  'local.files': { floor: 60_000, floorSays: 'a minute', every: '15m', on: ['open', 'schedule'], while: 'open', where: 'this Mac, read only' },
  'local.git': { floor: 60_000, floorSays: 'a minute', every: '15m', on: ['open', 'schedule'], while: 'open', where: 'this Mac, read only' },
  program: { floor: 300_000, floorSays: '5 minutes', every: '15m', on: ['open', 'schedule'], while: 'open', where: 'your program, as your account' },
  web: { floor: 900_000, floorSays: '15 minutes', every: '1h', on: ['open', 'schedule'], while: 'open', where: 'the web, GET only' },
  agent: { floor: 3_600_000, floorSays: 'an hour', every: '1d', on: ['schedule'], while: 'open', where: 'a model' },
  mcp: { floor: 300_000, floorSays: '5 minutes', every: '1h', on: ['open', 'schedule'], while: 'open', where: 'your MCP server' },
  widget: { floor: 10_000, floorSays: '10 seconds', every: 'live', on: ['event:widget-changed'], while: 'in-sight', where: 'another widget' },
  // Read only while a window shows the dashboard: the user's own lists stay where they are the rest of the time.
  todos: { floor: 30_000, floorSays: '30 seconds', every: '1m', on: ['open', 'schedule'], while: 'in-sight', where: 'your to-dos' },
  calendar: { floor: 30_000, floorSays: '30 seconds', every: '5m', on: ['open', 'schedule'], while: 'in-sight', where: 'your calendars' },
  // What the user wrote into the widget: drawn from its spec when the board opens and whenever it is edited.
  note: { floor: 10_000, floorSays: '10 seconds', every: 'manual', on: ['open'], while: 'open', where: 'this widget' },
  links: { floor: 10_000, floorSays: '10 seconds', every: 'manual', on: ['open'], while: 'open', where: 'this widget' },
  // Stock prices: asked of the user's AI only while the dashboard is in sight (a price nobody looks at is not asked for).
  quotes: { floor: QUOTES_FLOOR, floorSays: QUOTES_FLOOR_SAYS, every: '1h', on: ['open', 'schedule'], while: 'in-sight', where: 'stock prices' },
  test: { floor: 10_000, floorSays: '10 seconds', every: 'manual', on: ['open', 'schedule'], while: 'open', where: 'a test' },
};

/** Which reads of a kind this version can run (the rest are in the grammar and refused as `not-yet`). */
const RUNNABLE: Partial<Record<SourceKind, true>> = { 'mozel.metrics': true, 'mozel.usage': true, 'mozel.plan': true, 'mozel.agents': true, 'local.files': true, program: true, web: true, mcp: true, todos: true, calendar: true, note: true, links: true, quotes: true, test: true };
const RUNNABLE_READS: Record<Program, readonly string[]> = { gh: ['prs.of-projects', 'advisories'], glab: ['mrs.of-projects'] };

/** What a source must be allowed first, as a key per host, program or server: `program:gh`, `host:www.cisa.gov`, `mcp:docs`; null for nothing. */
export function approvalOf(source: Source): string | null {
  if (source.kind === 'program') return `program:${source.program}`;
  if (source.kind === 'web') return `host:${hostOf(source.url)}`;
  if (source.kind === 'local.files' && source.in !== 'projects') return `folder:${source.in}`;
  // Starting the user's server is itself something to allow: it runs a program of theirs.
  if (source.kind === 'mcp') return `mcp:${source.server}`;
  // Stock prices: each read is a run of the user's AI, through its host.
  if (source.kind === 'quotes') return 'ai:dashboard';
  return null;
}

/** How often one source may be read (milliseconds), and in words: its kind's floor. */
export function floorOfSource(source: Source): { ms: number; says: string } {
  return { ms: KINDS[source.kind].floor, says: KINDS[source.kind].floorSays };
}

/** A model's run: what it is given and may use, as one approval bound to a hash of it (a change asks again). */
export interface ModelPermission {
  key: string;
  hash: string;
  program: string;
  model: string;
  prompt: string;
  hosts: string[];
  files: boolean;
}

/**
 * Everything a widget must be allowed before it reads:
 * each host, program, folder and server once; a model's run with its prompt, model, tools, hosts and files, by a hash.
 */
export function permissionsOf(spec: WidgetSpec): { keys: string[]; model: ModelPermission | null } {
  const keys = new Set<string>();
  for (const source of spec.sources) {
    const key = approvalOf(source);
    if (key) keys.add(key);
  }
  const runs: Array<{ prompt: string; tools: Tools }> = [];
  for (const source of spec.sources) if (source.kind === 'agent') runs.push({ prompt: source.prompt, tools: source.tools });
  for (const step of spec.transform) if (step.step === 'summarise') runs.push({ prompt: step.prompt, tools: step.tools ?? 'none' });
  if (runs.length === 0 || spec.model.use === 'none') return { keys: [...keys], model: null };
  const hosts = [...new Set(runs.flatMap((run) => (run.tools === 'none' ? [] : (run.tools.web ?? []))))].sort();
  const files = runs.some((run) => run.tools !== 'none' && run.tools.files === 'projects');
  // The web tool goes only where the user allowed a fetch: each of its hosts is a host to allow, as a web source's.
  for (const host of hosts) keys.add(`host:${host}`);
  if (files) keys.add(`files:${spec.projects.mode === 'chosen' ? spec.projects.chosen.join(',') : spec.projects.mode}`);
  const program = spec.model.use === 'chosen' ? spec.model.program : 'light';
  const model = spec.model.use === 'chosen' ? spec.model.model : 'light';
  const prompt = runs.map((run) => run.prompt).join('\n\n');
  const hash = fnv(JSON.stringify([program, model, spec.model.caps, prompt, hosts, files, spec.projects]));
  return { keys: [...keys], model: { key: `run:${spec.id}`, hash, program, model, prompt, hosts, files } };
}

/** The question that allows it, on the widget's face. */
export function approvalAsks(key: string, every: Every): string {
  const often = every === 'manual' ? 'when you press Refresh' : every === '1d' ? 'once a day while Mozel is open' : `at most every ${EVERY_SAYS[every]} while Mozel is open`;
  if (key === 'ai:dashboard') return `Ask your AI for dashboard widgets to look the prices up (one run each time), ${often}`;
  if (key.startsWith('program:')) return `Read with ${key.slice('program:'.length)}, as your account, ${often}`;
  if (key.startsWith('host:')) return `Fetch from ${key.slice('host:'.length)} ${often}`;
  if (key.startsWith('mcp:')) return `Start your MCP server “${key.slice('mcp:'.length)}” and read one resource, ${often}`;
  if (key.startsWith('files:')) return `Let the model read files in the widget’s projects, ${often}`;
  if (key.startsWith('run:')) return `Run your model with the prompt on its back, ${often}`;
  return `Read files in ${key.slice('folder:'.length)} ${often}`;
}

/** FNV-1a, as a short hex: what binds an approval to what it allowed. */
function fnv(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** The floor of a widget: the strictest of its sources' (a model's run, an hour). */
export function floorOf(spec: Pick<WidgetSpec, 'sources' | 'model'>): number {
  const floors = spec.sources.map((source) => floorOfSource(source).ms);
  if (spec.model.use !== 'none') floors.push(KINDS.agent.floor);
  return floors.length === 0 ? KINDS.test.floor : Math.max(...floors);
}

/** Whether it is read only while a window shows the dashboard. */
export function inSightOnly(spec: Pick<WidgetSpec, 'refresh' | 'sources'>): boolean {
  return (spec.refresh.while ?? (spec.sources.every((source) => KINDS[source.kind].while === 'in-sight') ? 'in-sight' : 'open')) === 'in-sight';
}

/** How long between two reads: the chosen interval, never under the floor. */
export function intervalOf(spec: Pick<WidgetSpec, 'refresh' | 'sources' | 'model'>): number {
  return Math.max(EVERY_MS[spec.refresh.every], floorOf(spec));
}

/** When it begins to say that it is old. */
export function staleAfterOf(spec: Pick<WidgetSpec, 'refresh' | 'sources' | 'model'>): number {
  const interval = intervalOf(spec);
  return spec.refresh.staleAfter ?? (Number.isFinite(interval) ? interval * 2 : Number.POSITIVE_INFINITY);
}

/** The next daily read at `at` ("08:00") after `last`: today's, unless it has been read since. Weekdays skip Saturday and Sunday. */
export function nextDaily(at: string, last: number | null, now: number, days: Refresh['days'] = 'every-day'): number {
  const [hour, minute] = at.split(':').map(Number) as [number, number];
  const day = new Date(now);
  day.setHours(hour, minute, 0, 0);
  if (last !== null && last >= day.getTime()) day.setDate(day.getDate() + 1);
  while (days === 'weekdays' && (day.getDay() === 0 || day.getDay() === 6)) day.setDate(day.getDate() + 1);
  return day.getTime();
}

/** Whether a time of day lies inside `between` ("08:00-21:00"; across midnight when the end is earlier). */
export function withinHours(between: string | undefined, now: number): boolean {
  if (!between) return true;
  const [from, to] = between.split('-').map((part) => {
    const [h, m] = part.split(':').map(Number) as [number, number];
    return h * 60 + m;
  }) as [number, number];
  const d = new Date(now);
  const at = d.getHours() * 60 + d.getMinutes();
  return from <= to ? at >= from && at < to : at >= from || at < to;
}

/**
 * What it reads in a day at most, by kind (the back's "Costs" line), and a model's tokens as a range: from an
 * estimate of a run without tools (24k) up to the caps, which Mozel enforces; a run with tools can vary more, so its
 * range is wider. Mozel's own measures are none of these.
 */
export const RUN_ESTIMATE = 24_000;
export function costOf(spec: WidgetSpec): { fetches: number; reads: Record<string, number>; runs: number; tokensPerDay: { low: number; high: number } | null } {
  const interval = intervalOf(spec);
  const perDay = Number.isFinite(interval) ? Math.floor(86_400_000 / interval) : 0;
  const reads: Record<string, number> = {};
  let fetches = 0;
  for (const source of spec.sources) {
    if (source.kind === 'program') reads[source.program] = (reads[source.program] ?? 0) + perDay;
    if (source.kind === 'web') fetches += perDay;
    if (source.kind === 'quotes') reads['your AI'] = (reads['your AI'] ?? 0) + perDay;
  }
  for (const source of spec.sources) if (source.kind === 'mcp') reads[`mcp ${source.server}`] = (reads[`mcp ${source.server}`] ?? 0) + perDay;
  const runs = spec.model.use === 'none' ? 0 : Math.min(perDay, spec.model.caps.runsPerDay);
  if (spec.model.use === 'none') return { fetches, reads, runs, tokensPerDay: null };
  const tooled = permissionsOf(spec).model;
  const high = Math.min(spec.model.caps.tokensPerDay, runs * spec.model.caps.tokensPerRun);
  const estimate = Math.min(spec.model.caps.tokensPerRun, RUN_ESTIMATE) * runs;
  // Without tools a run is near the estimate; with them it can go to the caps, and the range says so.
  const low = tooled && (tooled.hosts.length > 0 || tooled.files) ? Math.min(estimate, high) / 2 : Math.min(estimate, high);
  return { fetches, reads, runs, tokensPerDay: { low: Math.round(low), high } };
}

// ----- checking ----------------------------------------------------------------------------------------------------------

/** What is wrong with a spec, A2UI's way: a code, where, and a sentence (for an AI to fix it with). */
export interface SpecError {
  code: 'type' | 'required' | 'unknown-field' | 'code' | 'range' | 'version' | 'unknown-source' | 'unknown-read' | 'url' | 'shape' | 'form' | 'size' | 'refresh' | 'model' | 'duplicate' | 'reference' | 'not-yet';
  path: string;
  message: string;
}
export type Checked<T> = { ok: true; value: T; notes: string[] } | { ok: false; errors: SpecError[] };

/** Field names that would carry code or markup: refused by name, wherever they stand. */
const CODE_FIELDS = new Set(['html', 'script', 'scripts', 'code', 'command', 'commands', 'cmd', 'exec', 'args', 'argv', 'shell', 'template', 'expression', 'expr', 'eval', 'function', 'regex', 'regexp', 'css', 'style', 'iframe', 'markdown', 'js', 'javascript', 'jq', 'headers', 'cookie', 'cookies', 'token', 'apikey', 'api_key', 'password']);

/** Markup, a script's address, a template of another language, a backtick, a control character: never in a spec's text. */
// eslint-disable-next-line no-control-regex
const CODE_LIKE = /<\s*[a-z!/?]|javascript:|vbscript:|data:[a-z]+\/|\$\{|\{\{|\}\}|<%|`|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/i;
export function codeLike(text: string): boolean {
  return CODE_LIKE.test(text);
}

/** What looks like a key or a token in an address: the address cannot be kept (nor exported). */
const KEYISH = /[?&](api[_-]?key|key|token|access[_-]?token|auth|secret|sig|signature|password|client[_-]?secret)=/i;
/** File names that are secrets: never read. */
export const SECRET_FILES = /(^|[\\/])(\.env(\..*)?|.*\.p8|.*\.p12|\.ssh|\.asc|id_rsa.*|.*\.pem|.*\.key)$/i;

const SOURCE_ID = /^[a-z][a-z0-9]{0,11}$/;
const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;
const POINTER = /^(\/([^~/]|~[01])*)*$/;
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
const HOURS = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
const PROJECT_ID = /^p-[a-z0-9]{6,24}$/;
/** A list's or a calendar's id: EventKit's (a UUID, or more with colons), or Mozel's own (`mozel`). */
const LIST_ID = /^[A-Za-z0-9][A-Za-z0-9:._@+/=-]{0,254}$/;

/** Sets a field only when there is a value (the specs keep no `undefined`). */
function put<T extends object, K extends keyof T>(target: T, key: K, value: T[K] | null | undefined): void {
  if (value !== null && value !== undefined) target[key] = value;
}

class Checker {
  readonly errors: SpecError[] = [];
  readonly notes: string[] = [];
  readonly grammarOnly: boolean;
  readonly allowTest: boolean;
  constructor(grammarOnly: boolean, allowTest: boolean) {
    this.grammarOnly = grammarOnly;
    this.allowTest = allowTest;
  }
  fail(code: SpecError['code'], path: string, message: string): void {
    this.errors.push({ code, path, message });
  }
  notYet(path: string, message: string): void {
    if (!this.grammarOnly) this.fail('not-yet', path, `${message}: not in this version of Mozel yet`);
  }
  object(value: unknown, path: string, fields: readonly string[], required: readonly string[] = fields): Record<string, unknown> | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      this.fail('type', path, 'expected an object');
      return null;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      this.fail('type', path, 'expected a plain object');
      return null;
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (fields.includes(key)) continue;
      if (CODE_FIELDS.has(key.toLowerCase())) this.fail('code', `${path}.${key}`, `a widget holds no code, markup or secret: “${key}” has no place in it`);
      else this.fail('unknown-field', `${path}.${key}`, `“${key}” is not a field here; the fields are ${fields.join(', ')}`);
    }
    for (const key of required) if (!(key in record)) this.fail('required', `${path}.${key}`, `“${key}” is missing`);
    return record;
  }
  text(value: unknown, path: string, max: number, min = 1): string | null {
    if (typeof value !== 'string') {
      this.fail('type', path, 'expected text');
      return null;
    }
    if (value.trim().length < min) this.fail('range', path, 'expected some words');
    else if (value.length > max) this.fail('range', path, `at most ${max} characters`);
    else if (codeLike(value)) this.fail('code', path, 'plain text only: no markup, templates or scripts');
    else return value;
    return null;
  }
  name(value: unknown, path: string): string | null {
    if (typeof value === 'string' && NAME.test(value)) return value;
    this.fail('type', path, 'a field’s name: letters, digits, “_”, “.” or “-”');
    return null;
  }
  oneOf<T extends string>(value: unknown, path: string, options: readonly T[], code: SpecError['code'] = 'type'): T | null {
    if (typeof value === 'string' && (options as readonly string[]).includes(value)) return value as T;
    this.fail(code, path, `expected one of ${options.join(', ')}`);
    return null;
  }
  list<T>(value: unknown, path: string, min: number, max: number, each: (item: unknown, at: string) => T | null): T[] | null {
    if (!Array.isArray(value) || value.length < min || value.length > max) {
      this.fail('range', path, min === max ? `a list of ${min}` : `a list of ${min} to ${max}`);
      return null;
    }
    const out: T[] = [];
    value.forEach((item, i) => {
      const one = each(item, `${path}[${i}]`);
      if (one !== null) out.push(one);
    });
    return out;
  }
  int(value: unknown, path: string, min: number, max: number): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      this.fail('range', path, `a whole number from ${min} to ${max}`);
      return null;
    }
    return value;
  }
  bool(value: unknown, path: string): boolean | null {
    if (typeof value === 'boolean') return value;
    this.fail('type', path, 'expected true or false');
    return null;
  }
}

function checkUrl(c: Checker, value: unknown, path: string): string | null {
  if (typeof value !== 'string' || value.length > 2048) {
    c.fail('url', path, 'an https address of at most 2048 characters');
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    c.fail('url', path, 'not an address');
    return null;
  }
  if (url.protocol !== 'https:') c.fail('url', path, 'https only');
  else if (url.username || url.password) c.fail('url', path, 'an address with a name or a password in it is not kept');
  else if (KEYISH.test(url.search) || /[?&][^=]+=(sk-|gh[pousr]_|github_pat_|glpat-|AKIA|AIza|xox[baprs]-)/.test(url.search)) c.fail('url', path, 'an address with a key or a token in it is not kept');
  else if (codeLike(value)) c.fail('code', path, 'plain text only');
  else return url.href;
  return null;
}

function checkSource(c: Checker, raw: unknown, path: string): Source | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    c.fail('type', path, 'expected an object');
    return null;
  }
  const kinds = c.allowTest ? [...SOURCE_KINDS, 'test' as const] : SOURCE_KINDS;
  const kind = c.oneOf((raw as Record<string, unknown>)['kind'], `${path}.kind`, kinds, 'unknown-source');
  if (kind === null) return null;
  const fields: Record<SourceKind, { all: readonly string[]; required: readonly string[] }> = {
    'mozel.metrics': { all: ['id', 'kind', 'measure', 'by', 'top'], required: ['id', 'kind', 'measure', 'by'] },
    'mozel.usage': { all: ['id', 'kind', 'of', 'by', 'window'], required: ['id', 'kind', 'of', 'by', 'window'] },
    'mozel.plan': { all: ['id', 'kind', 'program'], required: ['id', 'kind', 'program'] },
    'mozel.agents': { all: ['id', 'kind', 'count'], required: ['id', 'kind', 'count'] },
    'local.files': { all: ['id', 'kind', 'in', 'files', 'read', 'pointer'], required: ['id', 'kind', 'in', 'files', 'read'] },
    'local.git': { all: ['id', 'kind', 'in', 'read', 'since'], required: ['id', 'kind', 'in', 'read'] },
    program: { all: ['id', 'kind', 'program', 'read', 'with'], required: ['id', 'kind', 'program', 'read'] },
    web: { all: ['id', 'kind', 'url', 'format', 'at', 'fields', 'key', 'page'], required: ['id', 'kind', 'url', 'format'] },
    agent: { all: ['id', 'kind', 'prompt', 'reads', 'tools'], required: ['id', 'kind', 'prompt', 'reads', 'tools'] },
    mcp: { all: ['id', 'kind', 'server', 'resource'], required: ['id', 'kind', 'server', 'resource'] },
    widget: { all: ['id', 'kind', 'widget'], required: ['id', 'kind', 'widget'] },
    todos: { all: ['id', 'kind', 'lists'], required: ['id', 'kind', 'lists'] },
    calendar: { all: ['id', 'kind', 'calendars', 'days', 'automations'], required: ['id', 'kind', 'calendars', 'days', 'automations'] },
    note: { all: ['id', 'kind', 'text'], required: ['id', 'kind', 'text'] },
    links: { all: ['id', 'kind', 'links'], required: ['id', 'kind', 'links'] },
    // `via` (`direct` or `ai`) is an older board's choice of source: read without it, as the AI's.
    quotes: { all: ['id', 'kind', 'symbols', 'via'], required: ['id', 'kind', 'symbols'] },
    test: { all: ['id', 'kind', 'name'], required: ['id', 'kind', 'name'] },
  };
  const r = c.object(raw, path, fields[kind].all, fields[kind].required);
  if (!r) return null;
  const id = typeof r['id'] === 'string' && SOURCE_ID.test(r['id']) ? r['id'] : (c.fail('type', `${path}.id`, 'a source’s name: a lower-case letter, then letters and digits, 12 at most'), null);
  if (id === null) return null;
  if (!RUNNABLE[kind]) c.notYet(`${path}.kind`, `reading ${kind}`);
  switch (kind) {
    case 'mozel.metrics': {
      const measure = c.list(r['measure'], `${path}.measure`, 1, 3, (one, at) => c.oneOf(one, at, ['memory', 'cpu', 'network'] as const));
      const by = c.oneOf(r['by'], `${path}.by`, ['tree', 'process', 'kind'] as const);
      if (by !== null && by !== 'tree') c.notYet(`${path}.by`, `measuring by ${by}`);
      const top = r['top'] === undefined ? undefined : (c.int(r['top'], `${path}.top`, 1, 12) ?? undefined);
      return measure && by ? { id, kind, measure, by, ...(top !== undefined ? { top } : {}) } : null;
    }
    case 'mozel.usage': {
      const of = c.oneOf(r['of'], `${path}.of`, ['tokens', 'turns', 'cost'] as const);
      const by = c.list(r['by'], `${path}.by`, 1, 2, (one, at) => c.oneOf(one, at, ['day', 'hour', 'agent', 'model', 'project'] as const));
      const window = c.oneOf(r['window'], `${path}.window`, ['24h', '7d', '14d', '30d'] as const);
      if (by && (by.length > 1 || by[0] === 'hour' || by[0] === 'agent')) c.notYet(`${path}.by`, `turns by ${by.join(' and ')}`);
      return of && by && window ? { id, kind, of, by, window } : null;
    }
    case 'mozel.plan': {
      // 'all', or one provider's kind as the hosts and the logs name it (`claude-code`, the old name, is Claude's).
      const program = typeof r['program'] === 'string' && /^[a-z][a-z0-9-]{1,39}$/.test(r['program']) ? r['program'] : (c.fail('range', `${path}.program`, '“all”, or a provider’s id such as “claude-code”, “codex”, “gemini” or “opencode”'), null);
      return program ? { id, kind, program } : null;
    }
    case 'mozel.agents': {
      const count = c.oneOf(r['count'], `${path}.count`, ['at-work', 'waiting', 'all'] as const);
      return count ? { id, kind, count } : null;
    }
    case 'local.files': {
      const where = r['in'] === 'projects' ? 'projects' : typeof r['in'] === 'string' && /^\{folder:[a-z][a-z0-9-]{0,23}\}$|^\/[^\0]{1,1000}$/.test(r['in']) && !/(^|\/)\.\.(\/|$)/.test(r['in']) ? r['in'] : (c.fail('range', `${path}.in`, '“projects”, a {folder:name} place, or a folder’s whole path without “..”'), null);
      let files: 'lockfiles' | 'logs' | { glob: string } | null = null;
      if (r['files'] === 'lockfiles' || r['files'] === 'logs') files = r['files'];
      else if (r['files'] && typeof r['files'] === 'object') {
        const g = c.object(r['files'], `${path}.files`, ['glob']);
        const glob = g ? c.text(g['glob'], `${path}.files.glob`, 80) : null;
        if (glob !== null && (glob.includes('..') || glob.startsWith('/') || SECRET_FILES.test(glob))) c.fail('range', `${path}.files.glob`, 'a pattern inside the folder, without “..”, and never a secret’s file');
        else if (glob !== null) files = { glob };
      } else c.fail('type', `${path}.files`, 'lockfiles, logs, or { "glob": … }');
      const read = c.oneOf(r['read'], `${path}.read`, ['packages', 'tail', 'json', 'count'] as const);
      const pointer = r['pointer'] === undefined ? undefined : typeof r['pointer'] === 'string' && POINTER.test(r['pointer']) && r['pointer'].length <= 200 ? r['pointer'] : (c.fail('type', `${path}.pointer`, 'a JSON Pointer'), undefined);
      if (where !== null && where !== 'projects') c.notYet(`${path}.in`, 'reading a folder outside the projects');
      if (files !== 'lockfiles' || read !== 'packages') c.notYet(`${path}.read`, 'reading files other than the lockfiles’ packages');
      return where !== null && files !== null && read ? { id, kind, in: where, files, read, ...(pointer !== undefined ? { pointer } : {}) } : null;
    }
    case 'local.git': {
      const read = c.oneOf(r['read'], `${path}.read`, ['status', 'branches', 'ahead-behind', 'log', 'stashes'] as const);
      if (r['in'] !== 'projects') c.fail('range', `${path}.in`, 'git is read in the projects');
      const since = r['since'] === undefined ? undefined : (c.oneOf(r['since'], `${path}.since`, ['1h', '24h', '7d', '14d', '30d'] as const) ?? undefined);
      return read ? { id, kind, in: 'projects', read, ...(since ? { since } : {}) } : null;
    }
    case 'program': {
      const program = c.oneOf(r['program'], `${path}.program`, ['gh', 'glab'] as const, 'unknown-source');
      if (program === null) return null;
      const read = c.oneOf(r['read'], `${path}.read`, PROGRAM_READS[program], 'unknown-read');
      if (read === null) return null;
      if (!RUNNABLE_READS[program].includes(read)) c.notYet(`${path}.read`, `${program} ${read}`);
      let w: ProgramWith | undefined;
      if (r['with'] !== undefined) {
        const o = c.object(r['with'], `${path}.with`, ['state', 'severity', 'ecosystem', 'since', 'limit'], []);
        if (o) {
          w = {};
          if (o['state'] !== undefined) put(w, 'state', c.oneOf(o['state'], `${path}.with.state`, ['open', 'closed', 'merged', 'all'] as const));
          if (o['severity'] !== undefined) put(w, 'severity', c.list(o['severity'], `${path}.with.severity`, 1, 4, (one, at) => c.oneOf(one, at, ['critical', 'high', 'medium', 'low'] as const)));
          if (o['ecosystem'] !== undefined) put(w, 'ecosystem', c.oneOf(o['ecosystem'], `${path}.with.ecosystem`, ['npm'] as const));
          if (o['since'] !== undefined) put(w, 'since', c.oneOf(o['since'], `${path}.with.since`, ['1h', '24h', '7d', '14d', '30d'] as const));
          if (o['limit'] !== undefined) put(w, 'limit', c.int(o['limit'], `${path}.with.limit`, 1, 50));
        }
      }
      return { id, kind, program, read, ...(w ? { with: w } : {}) };
    }
    case 'web': {
      const url = checkUrl(c, r['url'], `${path}.url`);
      const format = c.oneOf(r['format'], `${path}.format`, ['rss', 'atom', 'jsonfeed', 'json', 'page'] as const);
      if (format !== null && format !== 'json') c.notYet(`${path}.format`, `reading ${format}`);
      const at = r['at'] === undefined ? undefined : typeof r['at'] === 'string' && POINTER.test(r['at']) && r['at'].length <= 200 ? r['at'] : (c.fail('type', `${path}.at`, 'a JSON Pointer'), undefined);
      let fields: Record<string, string> | undefined;
      if (r['fields'] !== undefined) {
        if (typeof r['fields'] !== 'object' || r['fields'] === null || Array.isArray(r['fields']) || Object.keys(r['fields']).length > 12) c.fail('range', `${path}.fields`, 'at most 12 names, each a JSON Pointer');
        else {
          fields = {};
          for (const [name, pointer] of Object.entries(r['fields'] as Record<string, unknown>)) {
            if (c.name(name, `${path}.fields`) && typeof pointer === 'string' && POINTER.test(pointer) && pointer.length <= 200) fields[name] = pointer;
            else c.fail('type', `${path}.fields.${name}`, 'a JSON Pointer');
          }
        }
      }
      // A key for a web API is named, never written. Its place is in the
      // grammar; nothing reads or keeps a key, so a spec that names one is refused with that said.
      if (r['key'] !== undefined) {
        const k = c.object(r['key'], `${path}.key`, ['name']);
        if (k && typeof k['name'] === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(k['name'])) c.fail('not-yet', `${path}.key`, 'Mozel does not read or keep keys for web APIs yet: only addresses that need no key');
        else c.fail('type', `${path}.key.name`, 'a key’s name (never the key itself)');
      }
      // The page a person reads for what the address gives (a feed's own page): opened from the widget's back.
      const page = r['page'] === undefined ? undefined : (checkUrl(c, r['page'], `${path}.page`) ?? undefined);
      return url && format ? { id, kind, url, format, ...(at !== undefined ? { at } : {}), ...(fields ? { fields } : {}), ...(page ? { page } : {}) } : null;
    }
    case 'agent': {
      const prompt = c.text(r['prompt'], `${path}.prompt`, 4_000);
      const reads = c.list(r['reads'], `${path}.reads`, 0, 6, (one, at) => (typeof one === 'string' && SOURCE_ID.test(one) ? one : (c.fail('type', at, 'a source’s or a step’s name'), null)));
      const tools = checkTools(c, r['tools'], `${path}.tools`);
      c.notYet(`${path}.kind`, 'a model’s run (phase 2)');
      return prompt && reads && tools ? { id, kind, prompt, reads, tools } : null;
    }
    case 'mcp': {
      const server = typeof r['server'] === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(r['server']) ? r['server'] : (c.fail('type', `${path}.server`, 'the name of one of your MCP servers'), null);
      const resource = c.text(r['resource'], `${path}.resource`, 400);
      if (resource !== null && !/^[a-z][a-z0-9+.-]{0,31}:[^\s]+$/i.test(resource)) c.fail('type', `${path}.resource`, 'a resource’s URI, as the server lists it');
      return server && resource ? { id, kind, server, resource } : null;
    }
    case 'widget': {
      const widget = typeof r['widget'] === 'string' && /^w-[a-z0-9-]{1,40}$/.test(r['widget']) ? r['widget'] : (c.fail('type', `${path}.widget`, 'a widget’s id'), null);
      return widget ? { id, kind, widget } : null;
    }
    case 'todos': {
      const lists = c.list(r['lists'], `${path}.lists`, 0, 40, (one, at) => (typeof one === 'string' && LIST_ID.test(one) ? one : (c.fail('type', at, 'a list’s id, as the Mac or Mozel names it'), null)));
      return lists ? { id, kind, lists: [...new Set(lists)] } : null;
    }
    case 'calendar': {
      const calendars = c.list(r['calendars'], `${path}.calendars`, 0, 40, (one, at) => (typeof one === 'string' && LIST_ID.test(one) ? one : (c.fail('type', at, 'a calendar’s id, as the Mac or Mozel names it'), null)));
      const days = c.int(r['days'], `${path}.days`, 1, 7);
      const automations = c.bool(r['automations'], `${path}.automations`);
      return calendars && days !== null && automations !== null ? { id, kind, calendars: [...new Set(calendars)], days, automations } : null;
    }
    case 'note': {
      // The user's own words, drawn as text only (never markup): any characters but control ones, lines kept.
      const text = r['text'];
      // eslint-disable-next-line no-control-regex
      if (typeof text !== 'string' || text.length > NOTE_MAX || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
        c.fail('range', `${path}.text`, `words of at most ${NOTE_MAX} characters`);
        return null;
      }
      return { id, kind, text };
    }
    case 'links': {
      const links = c.list(r['links'], `${path}.links`, 0, LINKS_MAX, (one, at) => {
        const l = c.object(one, at, ['title', 'url']);
        if (!l) return null;
        const url = checkUrl(c, l['url'], `${at}.url`);
        const title = c.text(l['title'], `${at}.title`, 80);
        return url && title ? { title: title.trim(), url } : null;
      });
      return links ? { id, kind, links } : null;
    }
    case 'quotes': {
      const symbols = c.list(r['symbols'], `${path}.symbols`, 1, QUOTES_MAX, (one, at) => (typeof one === 'string' && cleanSymbol(one) === one ? one : (c.fail('type', at, 'a symbol in capitals: AAPL, 7203.JP, ^SPX'), null)));
      if (r['via'] !== undefined) c.oneOf(r['via'], `${path}.via`, ['direct', 'ai'] as const);
      if (symbols && new Set(symbols).size !== symbols.length) c.fail('duplicate', `${path}.symbols`, 'each symbol once');
      return symbols ? { id, kind, symbols } : null;
    }
    case 'test': {
      const name = c.text(r['name'], `${path}.name`, 60);
      return name ? { id, kind, name } : null;
    }
  }
}

/** A model run's tools: none, or the declared hosts' read-only web and the projects' files, read only. */
function checkTools(c: Checker, raw: unknown, path: string): Tools | null {
  if (raw === 'none') return 'none';
  const r = c.object(raw, path, ['web', 'files'], []);
  if (!r) return null;
  const tools: { web?: string[]; files?: 'projects' } = {};
  if (r['web'] !== undefined) {
    const hosts = c.list(r['web'], `${path}.web`, 1, 6, (one, at) => (typeof one === 'string' && /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(one) ? one : (c.fail('url', at, 'a host’s name (example.org), never an address'), null)));
    if (hosts) tools.web = [...new Set(hosts)];
  }
  if (r['files'] !== undefined) {
    if (r['files'] === 'projects') tools.files = 'projects';
    else c.fail('type', `${path}.files`, '“projects”: only the widget’s projects, read only');
  }
  if (tools.web === undefined && tools.files === undefined) c.fail('required', path, '“none”, or the hosts of its web tool, or “files”: “projects”');
  return tools;
}

function checkStep(c: Checker, raw: unknown, path: string, names: Set<string>): Step | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    c.fail('type', path, 'expected an object');
    return null;
  }
  const step = c.oneOf((raw as Record<string, unknown>)['step'], `${path}.step`, STEPS, 'type');
  if (step === null) return null;
  const own: Record<(typeof STEPS)[number], readonly string[]> = {
    pick: ['fields'],
    filter: ['where', 'any'],
    sort: ['by', 'order'],
    limit: ['n'],
    dedupe: ['by'],
    window: ['field', 'last'],
    union: [],
    group: ['by', 'into'],
    aggregate: ['op', 'field', 'per'],
    fold: ['after', 'into'],
    match: ['against', 'key', 'version'],
    summarise: ['prompt', 'maxLines', 'cite', 'tools'],
  };
  const optional: Record<(typeof STEPS)[number], readonly string[]> = { pick: [], filter: ['any'], sort: [], limit: [], dedupe: [], window: [], union: [], group: [], aggregate: ['field', 'per'], fold: ['into'], match: [], summarise: ['tools'] };
  const r = c.object(raw, path, ['step', 'from', 'as', ...own[step]], ['step', ...own[step].filter((key) => !optional[step].includes(key)), ...(step === 'union' ? ['from'] : [])]);
  if (!r) return null;
  const ref = (value: unknown, at: string): string | null => {
    if (typeof value === 'string' && SOURCE_ID.test(value)) {
      if (!names.has(value)) c.fail('reference', at, `nothing before it is called “${value}”`);
      return value;
    }
    c.fail('type', at, 'a source’s or a step’s name');
    return null;
  };
  let from: string | string[] | undefined;
  if (r['from'] !== undefined) {
    if (Array.isArray(r['from'])) from = c.list(r['from'], `${path}.from`, 1, 6, (one, at) => ref(one, at)) ?? undefined;
    else from = ref(r['from'], `${path}.from`) ?? undefined;
  }
  if (step !== 'union' && step !== 'summarise' && Array.isArray(from)) c.fail('type', `${path}.from`, 'one name');
  const as = r['as'] === undefined ? undefined : typeof r['as'] === 'string' && SOURCE_ID.test(r['as']) ? r['as'] : (c.fail('type', `${path}.as`, 'a name: a lower-case letter, then letters and digits'), undefined);
  if (as !== undefined) names.add(as);
  const base = { ...(from !== undefined && !Array.isArray(from) ? { from } : {}), ...(as !== undefined ? { as } : {}) };
  switch (step) {
    case 'pick': {
      if (typeof r['fields'] !== 'object' || r['fields'] === null || Array.isArray(r['fields']) || Object.keys(r['fields']).length === 0 || Object.keys(r['fields']).length > 12) {
        c.fail('range', `${path}.fields`, '1 to 12 names, each a JSON Pointer or a "{a} · {b}" of fields');
        return null;
      }
      const fields: Record<string, string> = {};
      for (const [name, what] of Object.entries(r['fields'] as Record<string, unknown>)) {
        if (!c.name(name, `${path}.fields`)) continue;
        if (typeof what === 'string' && what.length <= 200 && (POINTER.test(what) && what.startsWith('/') ? true : /^(?:[^{}]|\{[A-Za-z][A-Za-z0-9_.-]{0,39}\})*$/.test(what) && !codeLike(what))) fields[name] = what;
        else c.fail('type', `${path}.fields.${name}`, 'a JSON Pointer, or words with {field} in braces');
      }
      return { step, ...base, fields };
    }
    case 'filter': {
      const where = c.list(r['where'], `${path}.where`, 1, 6, (one, at) => {
        const w = c.object(one, at, ['field', 'op', 'value'], ['field', 'op']);
        if (!w) return null;
        const field = c.name(w['field'], `${at}.field`);
        const op = c.oneOf(w['op'], `${at}.op`, ['eq', 'ne', 'in', 'gte', 'lte', 'contains', 'exists', 'before', 'after', 'within'] as const);
        const value = w['value'];
        const okValue = value === undefined || typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && value.length <= 200 && !codeLike(value)) || (Array.isArray(value) && value.length <= 20 && value.every((v) => typeof v === 'number' || (typeof v === 'string' && v.length <= 200 && !codeLike(v))));
        if (!okValue) c.fail('type', `${at}.value`, 'a word, a number, true or false, or a list of words or numbers');
        if (op !== null && op !== 'exists' && value === undefined) c.fail('required', `${at}.value`, '“value” is missing');
        if (!field || !op || !okValue) return null;
        const made: Where = { field, op };
        if (value !== undefined) made.value = value as NonNullable<Where['value']>;
        return made;
      });
      const any = r['any'] === undefined ? undefined : (c.bool(r['any'], `${path}.any`) ?? undefined);
      return where ? { step, ...base, where, ...(any !== undefined ? { any } : {}) } : null;
    }
    case 'sort': {
      const by = c.name(r['by'], `${path}.by`);
      const order = c.oneOf(r['order'], `${path}.order`, ['asc', 'desc'] as const);
      return by && order ? { step, ...base, by, order } : null;
    }
    case 'limit': {
      const n = c.int(r['n'], `${path}.n`, 1, 50);
      return n !== null ? { step, ...base, n } : null;
    }
    case 'dedupe': {
      const by = c.name(r['by'], `${path}.by`);
      return by ? { step, ...base, by } : null;
    }
    case 'window': {
      const field = c.name(r['field'], `${path}.field`);
      const last = c.oneOf(r['last'], `${path}.last`, ['1h', '24h', '7d', '14d', '30d'] as const);
      return field && last ? { step, ...base, field, last } : null;
    }
    case 'union': {
      if (!Array.isArray(from) || from.length < 2) c.fail('range', `${path}.from`, 'two names or more');
      return Array.isArray(from) ? { step, from, ...(as !== undefined ? { as } : {}) } : null;
    }
    case 'group': {
      const by = c.list(r['by'], `${path}.by`, 1, 2, (one, at) => c.name(one, at));
      const into = c.oneOf(r['into'], `${path}.into`, ['categories', 'series', 'matrix'] as const);
      return by && into ? { step, ...base, by, into } : null;
    }
    case 'aggregate': {
      const op = c.oneOf(r['op'], `${path}.op`, ['count', 'sum', 'avg', 'min', 'max', 'last', 'rate'] as const);
      const field = r['field'] === undefined ? undefined : (c.name(r['field'], `${path}.field`) ?? undefined);
      const per = r['per'] === undefined ? undefined : (c.oneOf(r['per'], `${path}.per`, ['second', 'minute'] as const) ?? undefined);
      if (op !== null && op !== 'count' && field === undefined) c.fail('required', `${path}.field`, '“field” is missing');
      return op ? { step, ...base, op, ...(field !== undefined ? { field } : {}), ...(per !== undefined ? { per } : {}) } : null;
    }
    case 'fold': {
      const after = c.int(r['after'], `${path}.after`, 1, 6);
      if (r['into'] !== undefined && r['into'] !== 'Other') c.fail('type', `${path}.into`, '“Other”');
      return after !== null ? { step, ...base, after, into: 'Other' } : null;
    }
    case 'match': {
      const against = ref(r['against'], `${path}.against`);
      const key = c.name(r['key'], `${path}.key`);
      const version = c.name(r['version'], `${path}.version`);
      return against && key && version ? { step, ...base, against, key, version } : null;
    }
    case 'summarise': {
      const prompt = c.text(r['prompt'], `${path}.prompt`, 4_000);
      const maxLines = c.int(r['maxLines'], `${path}.maxLines`, 1, 8);
      const cite = c.bool(r['cite'], `${path}.cite`);
      const tools = r['tools'] === undefined ? undefined : (checkTools(c, r['tools'], `${path}.tools`) ?? undefined);
      c.notYet(`${path}.step`, 'a model’s summary (phase 2)');
      return prompt && maxLines !== null && cite !== null ? { step, ...(from !== undefined ? { from } : {}), ...(as !== undefined ? { as } : {}), prompt, maxLines, cite, ...(tools !== undefined ? { tools } : {}) } : null;
    }
  }
}

function checkView(c: Checker, raw: unknown, path: string, shape: Shape | null): View | null {
  const r = c.object(raw, path, ['form', 'x', 'y', 'series', 'label', 'value', 'columns', 'color', 'highlight', 'reference', 'sort', 'fold', 'scale', 'format', 'annotate', 'axis', 'legend', 'bar', 'density', 'mode', 'show', 'period'], ['form']);
  if (!r) return null;
  const form = c.oneOf(r['form'], `${path}.form`, Object.values(FORMS_OF).flat(), 'form');
  if (form === null) return null;
  if (shape && !FORMS_OF[shape].includes(form)) c.fail('form', `${path}.form`, `a ${shape} is drawn as ${FORMS_OF[shape].join(', ')}`);
  if (!DRAWN_FORMS.includes(form)) c.notYet(`${path}.form`, `drawing ${form}`);
  const view: View = { form };
  for (const channel of ['x', 'y', 'series', 'label', 'value', 'bar'] as const) if (r[channel] !== undefined) put(view, channel, c.name(r[channel], `${path}.${channel}`));
  if (r['columns'] !== undefined) put(view, 'columns', c.list(r['columns'], `${path}.columns`, 1, 6, (one, at) => c.name(one, at)));
  if (r['color'] !== undefined) put(view, 'color', c.oneOf(r['color'], `${path}.color`, ['accent', 'series', 'sequential', 'status', 'muted'] as const));
  if (r['highlight'] !== undefined) {
    const h = c.object(r['highlight'], `${path}.highlight`, ['field', 'equals']);
    const field = h ? c.name(h['field'], `${path}.highlight.field`) : null;
    const equals = h ? c.text(h['equals'], `${path}.highlight.equals`, 80) : null;
    if (field && equals) view.highlight = { field, equals };
  }
  if (r['reference'] !== undefined) {
    const ref = c.object(r['reference'], `${path}.reference`, ['value', 'label'], ['value']);
    if (ref) {
      const value = ref['value'] === 'limit' ? 'limit' : typeof ref['value'] === 'number' && Number.isFinite(ref['value']) ? ref['value'] : (c.fail('type', `${path}.reference.value`, 'a number, or “limit”'), null);
      const label = ref['label'] === undefined ? undefined : (c.text(ref['label'], `${path}.reference.label`, 24) ?? undefined);
      if (value !== null) view.reference = { value, ...(label !== undefined ? { label } : {}) };
    }
  }
  if (r['sort'] !== undefined) {
    if (r['sort'] === 'none') view.sort = 'none';
    else {
      const s = c.object(r['sort'], `${path}.sort`, ['by', 'order']);
      const by = s ? c.name(s['by'], `${path}.sort.by`) : null;
      const order = s ? c.oneOf(s['order'], `${path}.sort.order`, ['asc', 'desc'] as const) : null;
      if (by && order) view.sort = { by, order };
    }
  }
  if (r['fold'] !== undefined) {
    const f = c.object(r['fold'], `${path}.fold`, ['after']);
    const after = f ? c.int(f['after'], `${path}.fold.after`, 1, 4) : null;
    if (after !== null) view.fold = { after };
  }
  if (r['scale'] !== undefined) {
    const s = c.object(r['scale'], `${path}.scale`, ['y']);
    const y = s ? c.oneOf(s['y'], `${path}.scale.y`, ['linear', 'log'] as const) : null;
    if (y === 'log' && form !== 'line') c.fail('range', `${path}.scale.y`, 'bars, columns and areas stand on zero; a log scale is for a line only');
    else if (y) view.scale = { y };
  }
  if (r['format'] !== undefined) {
    if (typeof r['format'] !== 'object' || r['format'] === null || Array.isArray(r['format']) || Object.keys(r['format']).length > 8) c.fail('range', `${path}.format`, 'at most 8 fields, each with a format’s name');
    else {
      const format: Record<string, Format> = {};
      for (const [field, name] of Object.entries(r['format'] as Record<string, unknown>)) {
        const f = c.name(field, `${path}.format`) ? c.oneOf(name, `${path}.format.${field}`, FORMATS) : null;
        if (f) format[field] = f;
      }
      view.format = format;
    }
  }
  if (r['annotate'] !== undefined) put(view, 'annotate', c.oneOf(r['annotate'], `${path}.annotate`, ['none', 'last', 'max', 'ends', 'each'] as const));
  if (r['axis'] !== undefined) {
    const a = c.object(r['axis'], `${path}.axis`, ['x', 'y'], []);
    if (a) {
      const x = a['x'] === undefined ? undefined : (c.oneOf(a['x'], `${path}.axis.x`, ['ends', 'ticks', 'none'] as const) ?? undefined);
      const y = a['y'] === undefined ? undefined : (c.oneOf(a['y'], `${path}.axis.y`, ['ticks', 'none'] as const) ?? undefined);
      view.axis = { ...(x ? { x } : {}), ...(y ? { y } : {}) };
    }
  }
  if (r['legend'] !== undefined) put(view, 'legend', c.oneOf(r['legend'], `${path}.legend`, ['auto', 'none'] as const));
  if (r['density'] !== undefined) put(view, 'density', c.oneOf(r['density'], `${path}.density`, ['regular', 'compact'] as const));
  if (r['mode'] !== undefined) {
    const mode = c.oneOf(r['mode'], `${path}.mode`, ['todo', 'agenda'] as const);
    if (mode !== null && form !== 'list') c.fail('form', `${path}.mode`, 'only a list draws its rows as to-dos or as an agenda');
    else put(view, 'mode', mode);
  }
  if (r['show'] !== undefined) {
    const mode = view.mode;
    if (mode === 'todo') put(view, 'show', c.oneOf(r['show'], `${path}.show`, TODO_SHOWS));
    else if (mode === 'agenda') put(view, 'show', c.oneOf(r['show'], `${path}.show`, CALENDAR_SHOWS));
    else c.fail('form', `${path}.show`, 'only to-dos and an agenda choose what they show');
  }
  if (r['period'] !== undefined) {
    if (form !== 'sparkline') c.fail('form', `${path}.period`, 'only a ticker (a sparkline) shows a period');
    else put(view, 'period', c.oneOf(r['period'], `${path}.period`, QUOTE_PERIODS));
  }
  return view;
}

function checkRefresh(c: Checker, raw: unknown, path: string, spec: Pick<WidgetSpec, 'sources' | 'model'>): Refresh | null {
  const r = c.object(raw, path, ['every', 'at', 'days', 'between', 'on', 'while', 'staleAfter'], ['every']);
  if (!r) return null;
  let every = c.oneOf(r['every'], `${path}.every`, EVERY_ORDER, 'refresh');
  if (every === null) return null;
  // Faster than its sources may be read: not refused, raised to the floor, and said on its back.
  const floor = floorOf(spec);
  if (EVERY_MS[every] < floor) {
    const raised = EVERY_ORDER.find((one) => EVERY_MS[one] >= floor) ?? 'manual';
    c.notes.push(`${path}.every: raised to ${EVERY_SAYS[raised]}, the most often its sources may be read`);
    every = raised;
  }
  const refresh: Refresh = { every };
  if (r['at'] !== undefined) {
    if (typeof r['at'] === 'string' && TIME_OF_DAY.test(r['at']) && every === '1d') refresh.at = r['at'];
    else c.fail('refresh', `${path}.at`, 'a time of day (08:00), for a daily read');
  }
  if (r['days'] !== undefined) put(refresh, 'days', c.oneOf(r['days'], `${path}.days`, ['every-day', 'weekdays'] as const, 'refresh'));
  if (r['between'] !== undefined) {
    if (typeof r['between'] === 'string' && HOURS.test(r['between'])) refresh.between = r['between'];
    else c.fail('refresh', `${path}.between`, 'two times of day, as 08:00-21:00');
  }
  if (r['on'] !== undefined) {
    const on = c.list(r['on'], `${path}.on`, 1, REFRESH_ON.length, (one, at) => c.oneOf(one, at, REFRESH_ON, 'refresh'));
    if (on) {
      for (const event of on) if (event === 'event:task-pushed' || event === 'event:files-changed' || event === 'event:widget-changed') c.notYet(`${path}.on`, `reading on ${event}`);
      refresh.on = [...new Set(on)];
    }
  }
  if (r['while'] !== undefined) put(refresh, 'while', c.oneOf(r['while'], `${path}.while`, ['in-sight', 'open'] as const, 'refresh'));
  // Mozel's own values are measured only in sight: never in the background.
  if (refresh.while === 'open' && spec.sources.some((source) => KINDS[source.kind].while === 'in-sight')) c.fail('refresh', `${path}.while`, 'Mozel’s own values are measured only while the dashboard is in sight');
  if (r['staleAfter'] !== undefined) {
    const interval = Math.max(EVERY_MS[every], floor);
    if (typeof r['staleAfter'] === 'number' && Number.isInteger(r['staleAfter']) && r['staleAfter'] >= Math.min(interval, 7 * 86_400_000) && r['staleAfter'] <= 7 * 86_400_000) refresh.staleAfter = r['staleAfter'];
    else c.fail('refresh', `${path}.staleAfter`, 'milliseconds, at least the interval and at most a week');
  }
  return refresh;
}

function checkModel(c: Checker, raw: unknown, path: string): ModelParam | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    c.fail('type', path, 'expected an object');
    return null;
  }
  const use = c.oneOf((raw as Record<string, unknown>)['use'], `${path}.use`, ['none', 'light', 'chosen'] as const, 'model');
  if (use === null) return null;
  if (use === 'none') return c.object(raw, path, ['use']) ? { use } : null;
  const r = c.object(raw, path, use === 'light' ? ['use', 'effort', 'caps'] : ['use', 'program', 'model', 'effort', 'caps'], use === 'light' ? ['use', 'caps'] : ['use', 'program', 'model', 'caps']);
  if (!r) return null;
  const caps = c.object(r['caps'], `${path}.caps`, ['tokensPerRun', 'runsPerDay', 'tokensPerDay']);
  const tokensPerRun = caps ? c.int(caps['tokensPerRun'], `${path}.caps.tokensPerRun`, 1_000, 200_000) : null;
  const runsPerDay = caps ? c.int(caps['runsPerDay'], `${path}.caps.runsPerDay`, 1, 48) : null;
  const tokensPerDay = caps ? c.int(caps['tokensPerDay'], `${path}.caps.tokensPerDay`, 1_000, 2_000_000) : null;
  const effort = r['effort'] === undefined ? undefined : (c.oneOf(r['effort'], `${path}.effort`, ['low', 'medium', 'high'] as const) ?? undefined);
  if (tokensPerRun === null || runsPerDay === null || tokensPerDay === null) return null;
  const capped = { caps: { tokensPerRun, runsPerDay, tokensPerDay }, ...(effort ? { effort } : {}) };
  if (use === 'light') return { use, ...capped };
  const program = c.text(r['program'], `${path}.program`, 40);
  const model = c.text(r['model'], `${path}.model`, 80);
  return program && model ? { use, program, model, ...capped } : null;
}

function checkAlert(c: Checker, raw: unknown, path: string): Alert | null {
  const r = c.object(raw, path, ['when', 'say', 'repeat', 'quiet', 'enabled'], ['when', 'say', 'repeat', 'enabled']);
  if (!r) return null;
  const w = c.object(r['when'], `${path}.when`, ['field', 'op', 'value'], ['field', 'op']);
  const field = w ? c.name(w['field'], `${path}.when.field`) : null;
  const op = w ? c.oneOf(w['op'], `${path}.when.op`, ['gte', 'lte', 'becomes', 'new-item', 'changes'] as const) : null;
  const value = w?.['value'];
  if (value !== undefined && typeof value !== 'number' && !(typeof value === 'string' && value.length <= 80 && !codeLike(value))) c.fail('type', `${path}.when.value`, 'a word or a number');
  const say = c.text(r['say'], `${path}.say`, 80);
  const repeat = c.oneOf(r['repeat'], `${path}.repeat`, ['once', 'daily'] as const);
  const quiet = r['quiet'] === undefined ? undefined : typeof r['quiet'] === 'string' && HOURS.test(r['quiet']) ? r['quiet'] : (c.fail('type', `${path}.quiet`, 'two times of day, as 22:00-08:00'), undefined);
  const enabled = c.bool(r['enabled'], `${path}.enabled`);
  if (enabled) c.notYet(`${path}.enabled`, 'an alert under the bell');
  if (!field || !op || say === null || !repeat || enabled === null) return null;
  return { when: { field, op, ...(typeof value === 'number' || typeof value === 'string' ? { value } : {}) }, say, repeat, ...(quiet ? { quiet } : {}), enabled };
}

/**
 * Checks one widget's spec. `grammar`: the grammar alone (what this version cannot read or draw is not refused);
 * `allowTest`: Mozel's own tests may name test sources (main says so; never a packaged build).
 */
export function checkWidget(raw: unknown, options: { grammar?: boolean; allowTest?: boolean; path?: string } = {}): Checked<WidgetSpec> {
  const c = new Checker(options.grammar ?? false, options.allowTest ?? false);
  const spec = checkInto(c, raw, options.path ?? '$');
  return spec && c.errors.length === 0 ? { ok: true, value: spec, notes: c.notes } : { ok: false, errors: c.errors };
}

function checkInto(c: Checker, raw: unknown, path: string): WidgetSpec | null {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const version = (raw as Record<string, unknown>)['spec'];
    if (typeof version === 'string' && version !== WIDGET_SPEC && /^mozel\.widget\/\d+$/.test(version)) {
      c.fail('version', `${path}.spec`, `made for ${version}; this Mozel reads ${WIDGET_SPEC}`);
      return null;
    }
  }
  const r = c.object(raw, path, ['spec', 'id', 'title', 'intent', 'description', 'projects', 'sources', 'model', 'transform', 'shape', 'view', 'refresh', 'alerts', 'layout', 'words'], ['spec', 'id', 'title', 'projects', 'sources', 'model', 'shape', 'view', 'refresh', 'layout']);
  if (!r) return null;
  if ('spec' in r && r['spec'] !== WIDGET_SPEC) c.fail('version', `${path}.spec`, `expected ${WIDGET_SPEC}`);
  const id = typeof r['id'] === 'string' && /^w-[a-z0-9-]{1,40}$/.test(r['id']) ? r['id'] : (c.fail('type', `${path}.id`, 'a widget’s id: “w-” and a short name'), null);
  const title = c.text(r['title'], `${path}.title`, 60);
  const intent = r['intent'] === undefined ? undefined : (c.text(r['intent'], `${path}.intent`, 500) ?? undefined);
  const description = r['description'] === undefined ? undefined : (c.text(r['description'], `${path}.description`, 200) ?? undefined);
  // The projects: all, the one in front, or chosen ones by Mozel's id for them (a folder's path is never written in a spec).
  let projects: Projects | null = null;
  const p = c.object(r['projects'], `${path}.projects`, ['mode', 'chosen'], ['mode']);
  if (p) {
    const mode = c.oneOf(p['mode'], `${path}.projects.mode`, ['all', 'current', 'chosen'] as const);
    if (mode === 'chosen') {
      const chosen = c.list(p['chosen'], `${path}.projects.chosen`, 1, 20, (one, at) => (typeof one === 'string' && PROJECT_ID.test(one) ? one : (c.fail('type', at, 'a project’s id (p-…), never its folder'), null)));
      if (chosen) projects = { mode, chosen: [...new Set(chosen)] };
    } else if (mode) {
      if ('chosen' in p) c.fail('unknown-field', `${path}.projects.chosen`, 'only “chosen” names projects');
      projects = { mode };
    }
  }
  // The sources, then the steps, each name known before it is used.
  const sources = c.list(r['sources'], `${path}.sources`, 1, 6, (one, at) => checkSource(c, one, at)) ?? [];
  const names = new Set<string>();
  sources.forEach((source, i) => {
    if (names.has(source.id)) c.fail('duplicate', `${path}.sources[${i}].id`, `two sources are called “${source.id}”`);
    names.add(source.id);
  });
  const transform = r['transform'] === undefined ? [] : (c.list(r['transform'], `${path}.transform`, 0, 8, (one, at) => checkStep(c, one, at, names)) ?? []);
  const model = checkModel(c, r['model'], `${path}.model`);
  if (model && model.use !== 'none' && !transform.some((step) => step.step === 'summarise') && !sources.some((source) => source.kind === 'agent')) c.fail('model', `${path}.model`, 'a model writes only a summary or an agent’s source: none is asked for');
  if (model && model.use === 'none' && (transform.some((step) => step.step === 'summarise') || sources.some((source) => source.kind === 'agent'))) c.fail('model', `${path}.model.use`, 'a summary is written by a model: say which (light, or chosen)');
  const shape = c.oneOf(r['shape'], `${path}.shape`, SHAPES, 'shape');
  if (shape === 'table' || shape === 'matrix') c.notYet(`${path}.shape`, `a ${shape}`);
  const view = checkView(c, r['view'], `${path}.view`, shape);
  const refresh = model ? checkRefresh(c, r['refresh'], `${path}.refresh`, { sources, model }) : null;
  const alerts = r['alerts'] === undefined ? [] : (c.list(r['alerts'], `${path}.alerts`, 0, 3, (one, at) => checkAlert(c, one, at)) ?? []);
  const l = c.object(r['layout'], `${path}.layout`, ['size', 'cols', 'rows', 'at', 'block'], ['size']);
  let layout: WidgetSpec['layout'] | null = null;
  if (l) {
    const size = c.oneOf(l['size'], `${path}.layout.size`, SIZES, 'size');
    // Its own room (both or neither); a board of the first form has only the named size, whose room it keeps.
    const cols = l['cols'] === undefined ? undefined : (c.int(l['cols'], `${path}.layout.cols`, 1, BOARD_COLUMNS) ?? undefined);
    const rows = l['rows'] === undefined ? undefined : (c.int(l['rows'], `${path}.layout.rows`, 1, MAX_ROWS) ?? undefined);
    if ((l['cols'] === undefined) !== (l['rows'] === undefined)) c.fail('required', `${path}.layout.${l['cols'] === undefined ? 'cols' : 'rows'}`, 'its room names its columns and its rows');
    const own = cols !== undefined && rows !== undefined ? { cols, rows } : null;
    if (size && view) {
      // The to-dos and the calendar from one cell: their faces have a view for it.
      const agenda = view.form === 'list' && (view.mode === 'todo' || view.mode === 'agenda');
      const limits = agenda ? { ...SPANS_OF.list, min: { cols: 1, rows: 1 } } : SPANS_OF[view.form];
      if (!fits(own ?? span(size, BOARD_COLUMNS), limits)) c.fail('size', own ? `${path}.layout.cols` : `${path}.layout.size`, `a ${view.form} takes ${spanSays(limits.min)} to ${spanSays(limits.max)}`);
    }
    // Where it stands is the board's (its order); a spec's own place is not kept in this version.
    if (l['at'] !== undefined) c.notYet(`${path}.layout.at`, 'a place of its own on the board');
    const block = l['block'] === undefined ? undefined : typeof l['block'] === 'string' && /^b-[a-z0-9-]{1,40}$/.test(l['block']) ? l['block'] : (c.fail('type', `${path}.layout.block`, 'a block’s id (b-…)'), undefined);
    if (size) layout = { ...(own ? { size: sizeOfSpan(own), ...own } : { size }), ...(block ? { block } : {}) };
  }
  let words: WidgetSpec['words'] | undefined;
  if (r['words'] !== undefined) {
    const w = c.object(r['words'], `${path}.words`, ['empty'], []);
    const empty = w && w['empty'] !== undefined ? c.text(w['empty'], `${path}.words.empty`, 80) : undefined;
    words = empty ? { empty } : {};
  }
  if (!id || !title || !projects || !model || !shape || !view || !refresh || !layout || sources.length === 0) return null;
  return {
    spec: WIDGET_SPEC,
    id,
    title,
    ...(intent !== undefined ? { intent } : {}),
    ...(description !== undefined ? { description } : {}),
    projects,
    sources,
    model,
    transform,
    shape,
    view,
    refresh,
    alerts,
    layout,
    ...(words !== undefined ? { words } : {}),
  };
}

// ----- the board --------------------------------------------------------------------------------------------------------

/** The Launcher's named sizes (an old board's, and its quick sizes): half the board, or its whole width. It is one, and it cannot be taken off. */
export type LauncherSize = 'M' | 'W';
export const LAUNCHER_SIZES: readonly LauncherSize[] = ['M', 'W'];
export const LAUNCHER_ID = 'launcher';

/** A group brought in from a file or the gallery: it stays together on the board and is folded or taken out whole. */
export interface Block {
  id: string;
  title: string;
  from: { kind: 'file' | 'gallery'; name: string; version: string };
  folded: boolean;
}

/**
 * The one dashboard (`mozel.dashboard/3`): the parts in their order, the Launcher
 * as `launcher` among them, each at one of the grid's sizes (a widget's `layout.size`, the Launcher's `launcher.size`);
 * the grid packs them (shared/dash-grid.ts), so no place is kept. Whether moving and sizing are off; the widgets; the
 * blocks. A board of the first form (an order and rooms in cells of four columns) and of the second (free places in
 * units of a board 48 wide) is read and converted: its parts in reading order, each at the nearest size offered.
 */
export interface Board {
  spec: typeof BOARD_SPEC;
  /**
   * The parts in reading order once the board has places (`grid`): what the keyboard and a screen reader go through.
   * Before that, the order `pack` lays them in.
   */
  order: string[];
  /**
   * Where each part stands: its cell on a grid of `columns` columns, the count the board was
   * last arranged at (`fit` draws it at another). Null for a board that has no places yet (one of an older Mozel, a
   * preset just applied): it is packed in its order until the first window that shows it places it so and keeps that.
   */
  grid: BoardGrid | null;
  launcher: { size: LauncherSize };
  /** ⋯ › Lock Layout: nothing is moved or sized by hand until it is unlocked. */
  locked: boolean;
  widgets: WidgetSpec[];
  blocks: Block[];
}

/** A board's places: the column count they were made for, and each part's cell. */
export interface BoardGrid {
  columns: number;
  spots: Spots;
}

/** The first form of the board: an order, flowed into four columns; still read, never written. */
const BOARD_SPEC_1 = 'mozel.dashboard/1';
/** The second form: free places in units of a board 48 wide; still read, never written. */
const BOARD_SPEC_2 = 'mozel.dashboard/2';

/**
 * The least each form may be drawn at, in units (a 48th of the board across; about 20 pt down): from the old least room
 * (`SPANS_OF`, a figure one column by one row, a list two by one) loosened where a form reads well smaller, as its face
 * now draws for its real box (a figure a third of an old column narrower and a little lower, a list or a ranking half
 * as wide with two rows). The most is the board's width and `MAX_H` for every form.
 */
export const LEAST_OF: Record<Form, Least> = {
  number: { w: 8, h: 5 },
  sparkline: { w: 8, h: 5 },
  meter: { w: 8, h: 5 },
  bars: { w: 12, h: 6 },
  'stacked-bar': { w: 12, h: 5 },
  columns: { w: 12, h: 6 },
  'stacked-columns': { w: 12, h: 6 },
  line: { w: 12, h: 6 },
  area: { w: 12, h: 6 },
  heatmap: { w: 24, h: 6 },
  'status-grid': { w: 12, h: 6 },
  table: { w: 16, h: 6 },
  list: { w: 12, h: 6 },
  text: { w: 12, h: 6 },
};
/** The Launcher's least: its field and the row under it. */
export const LAUNCHER_LEAST: Least = { w: 16, h: 5 };

/** The box a named size stands for (S an old cell, M two across, L two by two, W the board's width, XL two rows of it). */
export function boxOfSize(size: Size): Least {
  const { cols, rows } = span(size, BOARD_COLUMNS);
  return { w: cols * OLD_COL, h: rows * OLD_ROW };
}

/**
 * The named size nearest to a place among the sizes its form is offered (the Launcher's M or W): what a form draws by
 * where it draws by name, and the quick size its back shows pressed when the place is exactly that size's box.
 */
export function sizeOfPlace(form: Form | typeof LAUNCHER_ID, place: Pick<Place, 'w' | 'h'>): Size {
  const offered: readonly Size[] = form === LAUNCHER_ID ? LAUNCHER_SIZES : SIZES_OF[form];
  let best = offered[0] ?? 'M';
  let bestCost = Infinity;
  for (const size of offered) {
    const box = boxOfSize(size);
    const cost = Math.abs(place.w - box.w) / OLD_COL + Math.abs(place.h - box.h) / OLD_ROW;
    if (cost < bestCost) {
      best = size;
      bestCost = cost;
    }
  }
  return best;
}

/** The least the part with this id may be (the Launcher's, or its form's): what a board of the second form was kept to. */
function leastOf(board: Pick<Board, 'widgets'>, id: string): Least {
  if (id === LAUNCHER_ID) return LAUNCHER_LEAST;
  const spec = board.widgets.find((one) => one.id === id);
  return spec ? LEAST_OF[spec.view.form] : { w: 1, h: 1 };
}

/** The size the part with this id has now (the Launcher's, or the widget's). */
export function sizeOfPart(board: Pick<Board, 'widgets' | 'launcher'>, id: string): Size {
  if (id === LAUNCHER_ID) return board.launcher.size;
  return board.widgets.find((one) => one.id === id)?.layout.size ?? 'M';
}

/** `size` if a form is offered it, else the offered size nearest to it in room (ties to the smaller). */
export function offeredSize(offered: readonly Size[], size: Size): Size {
  if (offered.includes(size)) return size;
  const want = SIZE_SPAN[size];
  let best = offered[0] ?? 'M';
  let bestCost = Infinity;
  for (const one of SIZE_ORDER) {
    if (!offered.includes(one)) continue;
    const cost = Math.abs(SIZE_SPAN[one].cols - want.cols) + Math.abs(SIZE_SPAN[one].rows - want.rows);
    if (cost < bestCost) {
      best = one;
      bestCost = cost;
    }
  }
  return best;
}

const PART_ID = /^(launcher|w-[a-z0-9-]{1,40})$/;

/**
 * Checks the whole board and makes it whole rather than refusing it: a widget that does not pass leaves the board whole,
 * places are kept to the board and to each part's range, two that overlap are settled (the later moves down), a part
 * without a place goes to the first free place for its size. A board of the first form is laid out as its four columns
 * drew it (`fromFlow`) and comes back in the second.
 */
export function checkBoard(raw: unknown, options: { allowTest?: boolean } = {}): Checked<Board> {
  const c = new Checker(false, options.allowTest ?? false);
  const version = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>)['spec'] : undefined;
  if (typeof version === 'string' && version !== BOARD_SPEC && version !== BOARD_SPEC_1 && version !== BOARD_SPEC_2 && /^mozel\.dashboard\/\d+$/.test(version)) return { ok: false, errors: [{ code: 'version', path: '$.spec', message: `made for ${version}; this Mozel reads ${BOARD_SPEC}` }] };
  const first = version === BOARD_SPEC_1;
  const second = version === BOARD_SPEC_2;
  const r = first ? c.object(raw, '$', ['spec', 'launcher', 'order', 'widgets', 'blocks']) : second ? c.object(raw, '$', ['spec', 'places', 'locked', 'widgets', 'blocks'], ['spec', 'places', 'widgets', 'blocks']) : c.object(raw, '$', ['spec', 'order', 'grid', 'launcher', 'locked', 'widgets', 'blocks'], ['spec', 'order', 'launcher', 'widgets', 'blocks']);
  if (!r) return { ok: false, errors: c.errors };
  if (r['spec'] !== BOARD_SPEC && r['spec'] !== BOARD_SPEC_1 && r['spec'] !== BOARD_SPEC_2) c.fail('version', '$.spec', `expected ${BOARD_SPEC}`);
  const blocks =
    c.list(r['blocks'], '$.blocks', 0, 20, (one, at) => {
      const b = c.object(one, at, ['id', 'title', 'from', 'folded']);
      if (!b) return null;
      const id = typeof b['id'] === 'string' && /^b-[a-z0-9-]{1,40}$/.test(b['id']) ? b['id'] : (c.fail('type', `${at}.id`, 'a block’s id (b-…)'), null);
      const title = c.text(b['title'], `${at}.title`, 60);
      const from = c.object(b['from'], `${at}.from`, ['kind', 'name', 'version']);
      const kind = from ? c.oneOf(from['kind'], `${at}.from.kind`, ['file', 'gallery'] as const) : null;
      const name = from ? c.text(from['name'], `${at}.from.name`, 80) : null;
      const version = from ? c.text(from['version'], `${at}.from.version`, 20) : null;
      const folded = c.bool(b['folded'], `${at}.folded`);
      return id && title && kind && name && version && folded !== null ? { id, title, from: { kind, name, version }, folded } : null;
    }) ?? [];
  const widgets: WidgetSpec[] = [];
  c.list(r['widgets'], '$.widgets', 0, 60, (one, at) => {
    const spec = checkInto(c, one, at);
    if (!spec) return null;
    if (widgets.some((other) => other.id === spec.id)) c.fail('duplicate', `${at}.id`, `two widgets are called “${spec.id}”`);
    else if (spec.layout.block !== undefined && !blocks.some((block) => block.id === spec.layout.block)) c.fail('reference', `${at}.layout.block`, `no block is called “${spec.layout.block}”`);
    else widgets.push(spec);
    return spec;
  });
  const ids = [LAUNCHER_ID, ...widgets.map((spec) => spec.id)];
  // The third form: the order made whole (each part once, nothing that is not there, a part it lacks at the end) and
  // each size kept to those its form is offered.
  if (!first && !second) {
    const order = c.list(r['order'], '$.order', 0, 61, (one, at) => (typeof one === 'string' && PART_ID.test(one) ? one : (c.fail('type', at, 'a part’s id: “launcher”, or a widget’s (w-…)'), null)));
    const launcher = c.object(r['launcher'], '$.launcher', ['size']);
    const size = launcher ? c.oneOf(launcher['size'], '$.launcher.size', LAUNCHER_SIZES, 'size') : null;
    const locked = r['locked'] === undefined ? false : (c.bool(r['locked'], '$.locked') ?? false);
    const grid = r['grid'] === undefined || r['grid'] === null ? null : checkGrid(c, r['grid']);
    if (c.errors.length > 0 || order === null || size === null) return { ok: false, errors: c.errors };
    const whole: string[] = [];
    for (const id of [...order, ...ids]) if (ids.includes(id) && !whole.includes(id)) whole.push(id);
    for (const spec of widgets) spec.layout = { size: offeredSize(sizesOfView(spec.view), spec.layout.size), ...(spec.layout.block ? { block: spec.layout.block } : {}) };
    const board: Board = { spec: BOARD_SPEC, order: whole, grid: null, launcher: { size }, locked, widgets, blocks };
    if (grid) {
      // The places made whole: only parts on the board, each kept to the board and settled (`fit` at its own count: one
      // that overlaps another moves down), a part without a place under the rest, in its order.
      const known: Spots = {};
      for (const id of whole) if (grid.spots[id]) known[id] = grid.spots[id]!;
      const cells = fit(known, (id) => spanIn(sizeOfPart(board, id), grid.columns), grid.columns);
      for (const id of whole) if (!cells[id]) cells[id] = { ...below(cells), ...spanIn(sizeOfPart(board, id), grid.columns) };
      board.grid = { columns: grid.columns, spots: spotsOf(cells) };
      board.order = gridOrder(board.grid.spots);
    }
    return { ok: true, value: board, notes: c.notes };
  }
  // Where each part stood: the second form's places, or the first form's order and rooms laid out as its grid drew them.
  let given: Record<string, Place | undefined> = {};
  let locked = false;
  if (first) {
    const launcher = c.object(r['launcher'], '$.launcher', ['size', 'cols'], ['size']);
    const size = launcher ? c.oneOf(launcher['size'], '$.launcher.size', LAUNCHER_SIZES, 'size') : null;
    const cols = launcher && launcher['cols'] !== undefined ? c.int(launcher['cols'], '$.launcher.cols', 2, BOARD_COLUMNS) : null;
    const order = Array.isArray(r['order']) ? r['order'].filter((id): id is string => typeof id === 'string') : (c.fail('type', '$.order', 'a list of ids'), []);
    if (c.errors.length > 0 || size === null) return { ok: false, errors: c.errors };
    const spans: Record<string, Span> = { [LAUNCHER_ID]: { cols: cols ?? span(size, BOARD_COLUMNS).cols, rows: 1 } };
    for (const spec of widgets) spans[spec.id] = spec.layout.cols !== undefined && spec.layout.rows !== undefined ? { cols: spec.layout.cols, rows: spec.layout.rows } : span(spec.layout.size, BOARD_COLUMNS);
    // The order made whole, as the first form did: the Launcher once, every widget once, nothing that is not there.
    const ids = new Set([LAUNCHER_ID, ...widgets.map((spec) => spec.id)]);
    const whole: string[] = [];
    for (const id of [...order, ...ids]) if (ids.has(id) && !whole.includes(id)) whole.push(id);
    given = fromFlow(whole, spans);
  } else {
    const places = c.object(r['places'], '$.places', Object.keys(typeof r['places'] === 'object' && r['places'] !== null ? r['places'] : {}), []);
    if (places)
      for (const [id, value] of Object.entries(places)) {
        const at = `$.places.${id}`;
        if (!PART_ID.test(id)) {
          c.fail('type', at, 'a part’s id: “launcher”, or a widget’s (w-…)');
          continue;
        }
        const p = c.object(value, at, ['x', 'y', 'w', 'h']);
        if (!p) continue;
        const x = c.int(p['x'], `${at}.x`, 0, UNITS - 1);
        const y = c.int(p['y'], `${at}.y`, 0, MAX_Y);
        const w = c.int(p['w'], `${at}.w`, 1, UNITS);
        const h = c.int(p['h'], `${at}.h`, 1, MAX_H);
        if (x !== null && y !== null && w !== null && h !== null) given[id] = { x, y, w, h };
      }
    if (r['locked'] !== undefined) locked = c.bool(r['locked'], '$.locked') ?? false;
    if (c.errors.length > 0) return { ok: false, errors: c.errors };
  }
  const wanted = (id: string): Least => {
    if (id === LAUNCHER_ID) return boxOfSize('M');
    const layout = widgets.find((spec) => spec.id === id)!.layout;
    return layout.cols !== undefined && layout.rows !== undefined ? { w: layout.cols * OLD_COL, h: layout.rows * OLD_ROW } : boxOfSize(layout.size);
  };
  const places = wholePlaces(given, ids, (id) => leastOf({ widgets }, id), wanted);
  // Converted to the grid: the parts in reading order (top left first), each at the size offered nearest to its place.
  for (const spec of widgets) spec.layout = { size: sizeOfPlace(spec.view.form, places[spec.id]!), ...(spec.layout.block ? { block: spec.layout.block } : {}) };
  const launcher = { size: sizeOfPlace(LAUNCHER_ID, places[LAUNCHER_ID]!) as LauncherSize };
  return { ok: true, value: { spec: BOARD_SPEC, order: readingOrder(places), grid: null, launcher, locked, widgets, blocks }, notes: [...c.notes, `converted from ${first ? BOARD_SPEC_1 : BOARD_SPEC_2}`] };
}

/** A board's `grid` as read: a column count of the grid's, and each part's cell (a part's id, whole numbers in range). */
function checkGrid(c: Checker, raw: unknown): BoardGrid | null {
  const g = c.object(raw, '$.grid', ['columns', 'spots']);
  if (!g) return null;
  const columns = c.int(g['columns'], '$.grid.columns', 1, COLUMNS_MAX);
  const spots: Spots = {};
  const given = c.object(g['spots'], '$.grid.spots', Object.keys(typeof g['spots'] === 'object' && g['spots'] !== null ? g['spots'] : {}), []);
  if (given)
    for (const [id, value] of Object.entries(given)) {
      const at = `$.grid.spots.${id}`;
      if (!PART_ID.test(id)) {
        c.fail('type', at, 'a part’s id: “launcher”, or a widget’s (w-…)');
        continue;
      }
      const spot = c.object(value, at, ['col', 'row']);
      if (!spot) continue;
      const col = c.int(spot['col'], `${at}.col`, 0, COLUMNS_MAX - 1);
      const row = c.int(spot['row'], `${at}.row`, 0, ROWS_MAX - 1);
      if (col !== null && row !== null) spots[id] = { col, row };
    }
  return columns === null ? null : { columns, spots };
}

/**
 * Each part's cell on a board of `columns` columns, as it is drawn there: the kept places fitted to that count (`fit`),
 * or, for a board with no places yet, its order packed.
 */
export function cellsOfBoard(board: Pick<Board, 'order' | 'grid' | 'widgets' | 'launcher'>, columns: number): Cells {
  const spanOf = (id: string) => spanIn(sizeOfPart(board, id), columns);
  if (!board.grid) return pack(board.order, spanOf, columns);
  const spots: Spots = {};
  for (const id of board.order) if (board.grid.spots[id]) spots[id] = board.grid.spots[id]!;
  const cells = fit(spots, spanOf, columns);
  // (A part with no place, which a checked board never has: under the rest.)
  for (const id of board.order) if (!cells[id]) cells[id] = { ...below(cells), ...spanOf(id) };
  return cells;
}

/** The sizes the part with this id may take by name on the board (its back's quick sizes). */
export function sizesOf(board: Pick<Board, 'widgets'>, id: string): readonly Size[] {
  if (id === LAUNCHER_ID) return LAUNCHER_SIZES;
  const spec = board.widgets.find((one) => one.id === id);
  return spec ? sizesOfView(spec.view) : [];
}

/** The agenda's two lists (to-dos, a calendar) as one cell: their faces choose a view by their box (the next event, a few rows). */
const AGENDA_SIZES: readonly Size[] = ['S', 'M', 'L', 'W', 'XL'];

/**
 * The sizes a widget is offered: its form's (`SIZES_OF`), and for the to-dos and the calendar Small too (their faces
 * have a view for a small box).
 */
export function sizesOfView(view: Pick<WidgetSpec['view'], 'form' | 'mode'>): readonly Size[] {
  return view.form === 'list' && (view.mode === 'todo' || view.mode === 'agenda') ? AGENDA_SIZES : SIZES_OF[view.form];
}

/** How many columns and rows a size takes on a board of `columns` columns (S 1×1, M 2×1, L 2×2, W 4×1, XL 4×2). */
export function span(size: Size, columns: number): { cols: number; rows: number } {
  const cols = size === 'S' ? 1 : size === 'M' || size === 'L' ? Math.min(2, columns) : columns;
  return { cols, rows: (size === 'L' || size === 'XL') && columns > 1 ? 2 : 1 };
}

/** The named size nearest to a room of the first form, which its forms drew by: one column S; two M (one row) or L; wider W or XL. */
export function sizeOfSpan(at: Span): Size {
  if (at.cols <= 1) return 'S';
  if (at.cols === 2) return at.rows >= 2 ? 'L' : 'M';
  return at.rows >= 2 ? 'XL' : 'W';
}

/** "3 × 2": columns by rows. */
export function spanSays(at: Span): string {
  return `${at.cols} × ${at.rows}`;
}

/** Whether a room lies within a part's range. */
export function fits(at: Span, limits: { min: Span; max: Span }): boolean {
  return at.cols >= limits.min.cols && at.cols <= limits.max.cols && at.rows >= limits.min.rows && at.rows <= limits.max.rows;
}

// ----- Mozel's own widgets ---------------------------------------------------------------------------------------------

const none: ModelParam = { use: 'none' };
const all: Projects = { mode: 'all' };
const own = (spec: Omit<WidgetSpec, 'spec' | 'model' | 'alerts' | 'projects'> & { projects?: Projects }): WidgetSpec => ({ spec: WIDGET_SPEC, projects: all, model: none, alerts: [], ...spec, transform: spec.transform });

/**
 * Mozel's own widgets, each a spec like any other (the parameter page's examples where they are the same widget): what a
 * new dashboard starts with (but those of `ON_REQUEST`), and what Add Widget offers.
 */
export const BUILT_IN: readonly WidgetSpec[] = [
  own({
    id: 'w-prs',
    title: 'Open pull requests',
    intent: '各プロジェクトのプルリクエストを見れるように',
    sources: [{ id: 'prs', kind: 'program', program: 'gh', read: 'prs.of-projects', with: { state: 'open', limit: 30 } }],
    transform: [{ step: 'sort', by: 'time', order: 'desc' }],
    shape: 'items',
    view: { form: 'list', columns: ['status', 'title', 'subtitle', 'time'], format: { time: 'ago' } },
    refresh: { every: '15m', on: ['open', 'schedule'], while: 'open' },
    layout: { size: 'L' },
    words: { empty: 'No open pull requests' },
  }),
  own({
    id: 'w-tokens-today',
    title: 'Tokens today',
    sources: [{ id: 'turns', kind: 'mozel.usage', of: 'tokens', by: ['day'], window: '14d' }],
    transform: [{ step: 'aggregate', op: 'last', field: 'y' }],
    shape: 'value',
    view: { form: 'number', format: { value: 'compact' } },
    refresh: { every: '1m', on: ['open', 'schedule', 'event:turn-ended'], while: 'in-sight' },
    layout: { size: 'S' },
    words: { empty: 'No turns today' },
  }),
  own({
    id: 'w-plan',
    title: 'Plan usage',
    sources: [{ id: 'plan', kind: 'mozel.plan', program: 'all' }],
    transform: [],
    shape: 'categories',
    view: { form: 'meter', format: { value: 'percent' } },
    refresh: { every: '5m', on: ['open', 'schedule', 'event:plan-reported'], while: 'open' },
    layout: { size: 'S' },
    words: { empty: 'No host has said its usage yet' },
  }),
  own({
    id: 'w-tokens-daily',
    title: 'Tokens a day',
    sources: [{ id: 'turns', kind: 'mozel.usage', of: 'tokens', by: ['day'], window: '14d' }],
    transform: [],
    shape: 'series',
    view: { form: 'columns', x: 'x', y: 'y', highlight: { field: 'x', equals: 'last' }, annotate: 'max', axis: { x: 'ends' }, format: { y: 'compact' } },
    refresh: { every: '1m', on: ['open', 'schedule', 'event:turn-ended'], while: 'in-sight' },
    layout: { size: 'M' },
    words: { empty: 'No days yet' },
  }),
  own({
    id: 'w-memory',
    title: 'Memory',
    sources: [{ id: 'm', kind: 'mozel.metrics', measure: ['memory'], by: 'tree', top: 12 }],
    transform: [{ step: 'sort', by: 'memory', order: 'desc' }],
    shape: 'categories',
    view: { form: 'bars', label: 'label', value: 'memory', annotate: 'each', format: { memory: 'bytes' } },
    refresh: { every: 'live', while: 'in-sight' },
    layout: { size: 'M' },
    words: { empty: 'Nothing is running' },
  }),
  own({
    id: 'w-network',
    title: 'Network now',
    sources: [{ id: 'n', kind: 'mozel.metrics', measure: ['network'], by: 'tree', top: 12 }],
    transform: [{ step: 'sort', by: 'network', order: 'desc' }],
    shape: 'categories',
    view: { form: 'bars', label: 'label', value: 'network', annotate: 'each', format: { network: 'rate' } },
    refresh: { every: 'live', while: 'in-sight' },
    layout: { size: 'M' },
    words: { empty: 'Nothing is connected' },
  }),
  own({
    id: 'w-advisories',
    title: 'Advisories in my projects',
    intent: '最新の脆弱性情報を、自分のプロジェクトに当たるものだけ',
    sources: [
      { id: 'adv', kind: 'program', program: 'gh', read: 'advisories', with: { ecosystem: 'npm' } },
      { id: 'lock', kind: 'local.files', in: 'projects', files: 'lockfiles', read: 'packages' },
    ],
    transform: [
      { step: 'match', from: 'adv', against: 'lock', key: 'package', version: 'vulnerableRange' },
      { step: 'sort', by: 'severity', order: 'desc' },
      { step: 'pick', fields: { key: '{key} {project} {version}', title: '{package} {version}', subtitle: '/project', link: '/link', time: '/time', tags: '{severity}' } },
    ],
    shape: 'items',
    view: { form: 'list', columns: ['tags', 'title', 'subtitle', 'time'], format: { time: 'ago' } },
    refresh: { every: '1h', on: ['open', 'schedule'], while: 'open' },
    layout: { size: 'M' },
    words: { empty: 'Nothing in your lockfiles is in the newest advisories' },
  }),
  own({
    id: 'w-kev',
    title: 'Exploited, newest',
    sources: [{ id: 'kev', kind: 'web', url: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', format: 'json', at: '/vulnerabilities', fields: { key: '/cveID', vendor: '/vendorProject', product: '/product', name: '/vulnerabilityName', time: '/dateAdded' }, page: 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog' }],
    transform: [
      { step: 'sort', by: 'time', order: 'desc' },
      { step: 'limit', n: 30 },
      // Each row opens its CVE's page at NVD (the list itself has no address per entry).
      { step: 'pick', fields: { key: '/key', title: '{vendor} {product}', subtitle: '/key', time: '/time', link: 'https://nvd.nist.gov/vuln/detail/{key}' } },
    ],
    shape: 'items',
    view: { form: 'list', columns: ['title', 'subtitle', 'time'], format: { time: 'date' } },
    refresh: { every: '6h', on: ['open', 'schedule'], while: 'open' },
    layout: { size: 'M' },
    words: { empty: 'Nothing new on the list' },
  }),
  // To-dos and a calendar: the Mac's Reminders and Calendar through Mozel's EventKit helper, elsewhere Mozel's own list and calendar.
  own({
    id: 'w-todos',
    title: 'To-dos',
    intent: 'todo list とかカレンダーも widget にあるといいよね',
    sources: [{ id: 'todos', kind: 'todos', lists: [] }],
    transform: [],
    shape: 'items',
    view: { form: 'list', mode: 'todo' },
    refresh: { every: '1m', on: ['open', 'schedule'], while: 'in-sight' },
    layout: { size: 'L' },
    words: { empty: 'Nothing due' },
  }),
  own({
    id: 'w-calendar',
    title: 'Calendar',
    intent: 'todo list とかカレンダーも widget にあるといいよね',
    sources: [{ id: 'cal', kind: 'calendar', calendars: [], days: 7, automations: true }],
    transform: [],
    shape: 'items',
    view: { form: 'list', mode: 'agenda' },
    refresh: { every: '5m', on: ['open', 'schedule'], while: 'in-sight' },
    layout: { size: 'L' },
    words: { empty: 'Nothing this week' },
  }),
];

/**
 * Mozel's own widgets a new board does not begin with: the to-dos and the calendar, whose first face on a Mac is macOS's
 * question (Reminders, Calendars). The user puts them on the board (Add Widget), and only a press there asks macOS.
 */
export const ON_REQUEST: ReadonlySet<string> = new Set(['w-todos', 'w-calendar']);

/**
 * The board a new profile starts with: the pull requests at L, the Launcher beside them, laid out
 * as the first form's four columns laid it out.
 */
export function defaultBoard(): Board {
  const widgets = BUILT_IN.filter((spec) => !ON_REQUEST.has(spec.id)).map((spec) => structuredClone(spec));
  const order = ['w-prs', LAUNCHER_ID, 'w-tokens-today', 'w-plan', 'w-tokens-daily', 'w-memory', 'w-network', 'w-advisories', 'w-kev'];
  return { spec: BOARD_SPEC, order, grid: null, launcher: { size: 'M' }, locked: false, widgets, blocks: [] };
}

// ----- what main tells the page -----------------------------------------------------------------------------------------

/** Where a widget stands, as main knows it. The page works out "stale" from `at` and `staleAfterOf`. */
export interface WidgetState {
  id: string;
  /** The last good data, kept through a failure (drawn faded) and over a restart. */
  data: WidgetData | null;
  /** When `data` was read (milliseconds). */
  at: number | null;
  reading: boolean;
  /** Why the last read failed, in one line (Mozel's words); null when it went well. */
  error: string | null;
  /** What kept it from being read in time. */
  why: 'closed' | 'slept' | null;
  /** What must be allowed before it reads, when not yet. */
  ask: { key: string; says: string } | null;
  /** Said on its back: an interval raised to its floor. */
  notes: string[];
  /** A widget of the Mac's Reminders or Calendar that macOS does not let read (yet): which service, and where it stands. */
  access?: { service: Service; status: 'not-determined' | 'denied' | 'restricted' | 'write-only' } | null;
  /** The last change the user made through it (a to-do ticked or added), when it failed: one line. */
  wrote?: { says: string; at: number } | null;
}

/** One thing the dashboard did that left the Mac or ran one of the user's programs: the Activity's rows. */
export interface ActivityEntry {
  at: number;
  widgetId: string;
  title: string;
  /** `write`: a change the user made through a widget (a to-do ticked or added, an event added or deleted). */
  kind: 'read' | 'fetch' | 'model' | 'write';
  /** "gh pr list · mozel", "www.cisa.gov". */
  what: string;
  ms: number;
  bytes: number | null;
  ok: boolean;
  /** "304 Not Modified", or why it failed. */
  note: string;
}

export interface DashboardView {
  board: Board;
  states: Record<string, WidgetState>;
  approved: string[];
  /** The projects a widget can be about: Mozel's id for each, and its name (the back's chips). */
  projects: Array<{ id: string; name: string }>;
  /**
   * Where the to-do and calendar widgets read (the Mac's EventKit, Mozel's own store, or nothing in this build) and the
   * lists and calendars last read, which their backs choose from.
   */
  agenda?: { backend: 'eventkit' | 'own' | 'none'; lists: AgendaList[]; calendars: AgendaList[] };
  /** The gallery: Mozel's presets, which are hidden, and the user's own. */
  gallery?: GalleryView;
  /** The icon each link of a list of links last showed, by its address (main's site icons; none for a site never seen). */
  linkIcons?: Record<string, string>;
}

/**
 * What New Widget… proposes before anything is added: the widget as the AI made it and the check passed it,
 * what it shows now (read once when nothing must be allowed first, else made-up values in its shape: `sample`), what
 * it will ask on its face before it reads, and who made it ("Claude · Claude Haiku 5.5").
 */
export interface WidgetProposal {
  spec: WidgetSpec;
  data: WidgetData;
  sample: boolean;
  ask: { key: string; says: string } | null;
  /** Why it could not be read for the preview, in one line (it is then a sample). */
  error: string | null;
  notes: string[];
  by: string;
}

/** Mozel's id for a project, from its folder: the same in every space and over restarts; the folder itself is never in a spec. */
export function projectId(folder: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < folder.length; i += 1) {
    hash ^= folder.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  let second = 0x1b873593;
  for (let i = folder.length - 1; i >= 0; i -= 1) second = Math.imul(second ^ folder.charCodeAt(i), 0x5bd1e995) >>> 0;
  return `p-${hash.toString(36)}${second.toString(36)}`.slice(0, 18);
}
