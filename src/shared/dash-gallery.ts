// The dashboard's gallery: presets to pick from, to make one's own, and to delete the ones not needed, for many uses.
// Two kinds of preset, both made only of what Mozel's
// widgets can really show:
//
//   - Dashboards: a whole board for a use (Developer, Investor, Daily Life, Writer & Research, Calm, Agent Pilot), each an
//     order of catalogue widgets and the Launcher, each at a size its form is offered. Applying one replaces the board;
//     the board before is kept as "Your last board" (on disk, so that it survives a quit) and a press puts it back.
//   - Widgets: Mozel's own (BUILT_IN, at most once on a board) and ready-made ones built from the same typed specs
//     (stock prices looked up by the user's AI, a few notes and link lists, Mozel's agents): each added anew.
//
// The user's own: a board saved as a dashboard preset, a widget saved as a catalogue entry; deleted for good. Mozel's
// presets are hidden, never deleted, and shown again from the gallery. Pure: no I/O.

import { BUILT_IN, checkBoard, checkWidget, LAUNCHER_ID, LAUNCHER_SIZES, sizesOfView, WIDGET_SPEC, type Board, type LauncherSize, type Size, type WidgetSpec } from './widgets.ts';
import { linksSpec, noteSpec } from './widget-make.ts';

/** What a preset's card wears (the renderer draws it): a sign of the app's set or one of the dashboard's own. */
export type PresetSign = 'code' | 'ticker' | 'calendar' | 'note' | 'moon' | 'bot' | 'check' | 'link' | 'pr' | 'chip' | 'net' | 'shield' | 'globe' | 'lines' | 'spark' | 'star';

/** One ready-made widget: its name, a line, its sign, and the spec it puts on the board. */
export interface CatalogEntry {
  id: string;
  name: string;
  line: string;
  sign: PresetSign;
  /** Mozel's own (on a board at most once, under its own id), or a template added anew each time. */
  own: boolean;
  spec: WidgetSpec;
}

/** One part of a dashboard preset: the Launcher, or a catalogue entry, at a size. */
export interface PresetPart {
  entry: string;
  size: Size;
}

export interface BoardPreset {
  id: string;
  name: string;
  line: string;
  sign: PresetSign;
  parts: PresetPart[];
}

/** The user's own dashboard preset: a board as it stood when it was saved. `d-last` is the board before the last apply. */
export interface SavedBoard {
  id: string;
  name: string;
  at: number;
  board: Board;
}

/** The user's own catalogue entry: a widget as it stood when it was saved. */
export interface SavedWidget {
  id: string;
  name: string;
  at: number;
  spec: WidgetSpec;
}

/** What the gallery keeps (in `dashboard.json`, beside the board): Mozel's presets hidden, and the user's own. */
export interface Gallery {
  hidden: string[];
  boards: SavedBoard[];
  widgets: SavedWidget[];
}

/** The id of the board before the last preset was applied (one, overwritten by the next apply). */
export const LAST_BOARD = 'd-last';
/** The most presets of the user's own of each kind. */
export const SAVED_MAX = 24;
export const SAVED_NAME_MAX = 40;

const template = (id: string, spec: Omit<WidgetSpec, 'spec' | 'id' | 'model' | 'alerts' | 'projects' | 'transform'> & Partial<Pick<WidgetSpec, 'transform' | 'projects'>>): WidgetSpec => ({ spec: WIDGET_SPEC, id, projects: { mode: 'all' }, model: { use: 'none' }, transform: [], alerts: [], ...spec });

/** A ticker of stock prices: looked up by the user's AI, through its host; Mozel asks no quote service. */
export function stocksSpec(id: string, title: string, symbols: readonly string[], size: Size, every?: WidgetSpec['refresh']['every']): WidgetSpec {
  return template(id, {
    title: title.trim().slice(0, 60) || 'Stocks',
    sources: [{ id: 'q', kind: 'quotes', symbols: [...symbols] }],
    shape: 'series',
    view: { form: 'sparkline' },
    refresh: { every: every ?? '1h', on: ['open', 'schedule'], while: 'in-sight' },
    layout: { size },
    words: { empty: 'No prices yet' },
  });
}

const builtIn = (id: string): WidgetSpec => structuredClone(BUILT_IN.find((spec) => spec.id === id)!);
const own = (id: string, name: string, line: string, sign: PresetSign): CatalogEntry => ({ id, name, line, sign, own: true, spec: builtIn(id) });
const made = (id: string, name: string, line: string, sign: PresetSign, spec: WidgetSpec): CatalogEntry => ({ id, name, line, sign, own: false, spec });

/** The catalogue: Mozel's own widgets first, then the ready-made ones. Every spec here passes `checkWidget`. */
export const CATALOG: readonly CatalogEntry[] = [
  own('w-prs', 'Pull requests', 'Your projects’ open pull requests, read with gh', 'pr'),
  own('w-advisories', 'Advisories', 'New advisories that hit your lockfiles', 'shield'),
  own('w-kev', 'Exploited, newest', 'CISA’s newest exploited vulnerabilities', 'globe'),
  own('w-tokens-today', 'Tokens today', 'What your agents used today', 'chip'),
  own('w-tokens-daily', 'Tokens a day', 'Two weeks of your agents’ tokens', 'chip'),
  own('w-plan', 'Plan usage', 'How much of your plans is used', 'shield'),
  own('w-memory', 'Memory', 'What holds the memory, by app', 'chip'),
  own('w-network', 'Network now', 'What is connected now, roughly', 'net'),
  own('w-todos', 'To-dos', 'Your reminders, to tick off', 'check'),
  own('w-calendar', 'Calendar', 'Your week, from every calendar', 'calendar'),
  made('t-stocks', 'Stocks', 'Prices your AI looks up, with a little line', 'ticker', stocksSpec('w-t-stocks', 'Stocks', ['AAPL', 'MSFT', 'NVDA', 'GOOGL'], 'L')),
  made('t-markets', 'Markets', 'The big indices, looked up by your AI', 'ticker', stocksSpec('w-t-markets', 'Markets', ['^SPX', '^NDQ', '^NKX', '^DAX'], 'L')),
  made('t-agents', 'Agents at work', 'How many of your agents are working now', 'bot', template('w-t-agents', { title: 'Agents at work', sources: [{ id: 'a', kind: 'mozel.agents', count: 'at-work' }], shape: 'value', view: { form: 'number' }, refresh: { every: 'live', while: 'in-sight' }, layout: { size: 'S' }, words: { empty: 'Nobody is working' } })),
  made('t-waiting', 'Waiting on you', 'How many of your agents wait for an answer', 'bot', template('w-t-waiting', { title: 'Waiting on you', sources: [{ id: 'a', kind: 'mozel.agents', count: 'waiting' }], shape: 'value', view: { form: 'number' }, refresh: { every: 'live', while: 'in-sight' }, layout: { size: 'S' }, words: { empty: 'Nobody waits' } })),
  made('t-turns', 'Turns by project', 'Where your agents worked this week', 'chip', template('w-t-turns', { title: 'Turns by project', sources: [{ id: 't', kind: 'mozel.usage', of: 'turns', by: ['project'], window: '7d' }], shape: 'categories', view: { form: 'bars', annotate: 'each' }, refresh: { every: '1m', on: ['open', 'schedule', 'event:turn-ended'], while: 'in-sight' }, layout: { size: 'M' }, words: { empty: 'No turns this week' } })),
  // A week of tokens as the hosts count them: by day, today marked, and by model. Not by project: T3 Code's summary
  // names no project, so the week by project is Turns by project.
  made('t-tokens-week', 'Tokens this week', 'Seven days of your agents’ tokens, today marked', 'chip', template('w-t-tokens-week', { title: 'Tokens this week', sources: [{ id: 'turns', kind: 'mozel.usage', of: 'tokens', by: ['day'], window: '7d' }], shape: 'series', view: { form: 'columns', x: 'x', y: 'y', highlight: { field: 'x', equals: 'last' }, annotate: 'max', axis: { x: 'ends' }, format: { y: 'compact' } }, refresh: { every: '1m', on: ['open', 'schedule', 'event:turn-ended'], while: 'in-sight' }, layout: { size: 'M' }, words: { empty: 'No tokens this week' } })),
  made('t-tokens-models', 'Tokens by model', 'Which models your agents used this week', 'chip', template('w-t-tokens-models', { title: 'Tokens by model', sources: [{ id: 't', kind: 'mozel.usage', of: 'tokens', by: ['model'], window: '7d' }], transform: [{ step: 'sort', by: 'value', order: 'desc' }], shape: 'categories', view: { form: 'bars', annotate: 'each', format: { value: 'compact' } }, refresh: { every: '1m', on: ['open', 'schedule', 'event:turn-ended'], while: 'in-sight' }, layout: { size: 'M' }, words: { empty: 'No tokens this week' } })),
  made('t-focus', 'Today’s one thing', 'A note for what matters today', 'star', noteSpec('w-t-focus', 'Today’s one thing', 'One thing that matters today:\n\n…', 'M')),
  made('t-three', 'Three good things', 'A small note to fill in each evening', 'note', noteSpec('w-t-three', 'Three good things', '1.\n2.\n3.', 'M')),
  made('t-draft', 'Draft', 'A page for words in progress', 'lines', noteSpec('w-t-draft', 'Draft', 'Working title\n\nFirst lines go here.', 'L')),
  made('t-watch', 'Watch notes', 'Why you hold what you hold', 'note', noteSpec('w-t-watch', 'Watch notes', 'Why I hold it, and what would change my mind.', 'M')),
  made('t-dev-links', 'Dev desk', 'Pull requests, notifications and the docs', 'link', linksSpec('w-t-dev-links', 'Dev desk', [{ title: 'My pull requests', url: 'https://github.com/pulls' }, { title: 'Notifications', url: 'https://github.com/notifications' }, { title: 'MDN', url: 'https://developer.mozilla.org/' }, { title: 'Can I use', url: 'https://caniuse.com/' }], 'M')),
  made('t-reading', 'Reading list', 'Places to read and look things up', 'link', linksSpec('w-t-reading', 'Reading list', [{ title: 'Wikipedia', url: 'https://en.wikipedia.org/' }, { title: 'arXiv, newest', url: 'https://arxiv.org/list/cs/new' }, { title: 'Project Gutenberg', url: 'https://www.gutenberg.org/' }, { title: 'Internet Archive', url: 'https://archive.org/' }], 'M')),
  made('t-money-links', 'Market desk', 'Filings and rates to look up', 'link', linksSpec('w-t-money-links', 'Market desk', [{ title: 'SEC filings', url: 'https://www.sec.gov/edgar/search/' }, { title: 'FRED', url: 'https://fred.stlouisfed.org/' }], 'M')),
  // Public feeds with no key, each fetched only after the user allows its host on the widget, robots.txt read first:
  // Hacker News's front page (Algolia's API: its robots.txt is absent) and DEV's top of the week. Open-Meteo, CoinGecko and Lobsters forbid robots and are not offered.
  made('t-hn', 'Hacker News', 'The front page, with points and comments', 'lines', template('w-t-hn', {
    title: 'Hacker News',
    sources: [{ id: 'hn', kind: 'web', url: 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30', format: 'json', at: '/hits', fields: { id: '/objectID', title: '/title', points: '/points', comments: '/num_comments', time: '/created_at' } }],
    transform: [
      { step: 'sort', by: 'points', order: 'desc' },
      { step: 'limit', n: 30 },
      { step: 'pick', fields: { key: '/id', title: '/title', subtitle: '{points} points · {comments} comments', time: '/time', link: 'https://news.ycombinator.com/item?id={id}' } },
    ],
    shape: 'items',
    view: { form: 'list', columns: ['title', 'subtitle', 'time'], format: { time: 'ago' } },
    refresh: { every: '15m', on: ['open', 'schedule'], while: 'open' },
    layout: { size: 'L' },
    words: { empty: 'Nothing on the front page' },
  })),
  made('t-devto', 'DEV this week', 'The week’s most liked posts on DEV', 'lines', template('w-t-devto', {
    title: 'DEV this week',
    sources: [{ id: 'dev', kind: 'web', url: 'https://dev.to/api/articles?top=7&per_page=30', format: 'json', fields: { id: '/id', title: '/title', url: '/url', likes: '/positive_reactions_count', author: '/user/name', time: '/published_at' } }],
    transform: [
      { step: 'limit', n: 30 },
      { step: 'pick', fields: { key: '/id', title: '/title', subtitle: '{author} · {likes} likes', time: '/time', link: '/url' } },
    ],
    shape: 'items',
    view: { form: 'list', columns: ['title', 'subtitle', 'time'], format: { time: 'ago' } },
    refresh: { every: '1h', on: ['open', 'schedule'], while: 'open' },
    layout: { size: 'M' },
    words: { empty: 'No posts this week' },
  })),
  made('t-everyday', 'Everyday', 'Weather, maps and the news', 'link', linksSpec('w-t-everyday', 'Everyday', [{ title: 'Weather', url: 'https://www.windy.com/' }, { title: 'Maps', url: 'https://www.openstreetmap.org/' }, { title: 'News', url: 'https://apnews.com/' }], 'M')),
];

const launcher = (size: LauncherSize = 'M'): PresetPart => ({ entry: LAUNCHER_ID, size });
const part = (entry: string, size?: Size): PresetPart => ({ entry, size: size ?? CATALOG.find((one) => one.id === entry)!.spec.layout.size });

/** Mozel's dashboard presets, one per use. */
export const BOARD_PRESETS: readonly BoardPreset[] = [
  // Each fills the four columns of a board of Mozel's usual width with no gap (`pack` lays them in this order): a row of
  // the Launcher, then figures in Small tiles beside a Large list, then lists two by two: dense, with no half of the
  // board left empty.
  {
    id: 'p-developer',
    name: 'Developer',
    line: 'Reviews, advisories, your agents and the day’s news, at a glance',
    sign: 'code',
    parts: [launcher('W'), part('w-prs', 'L'), part('w-tokens-today', 'S'), part('w-plan', 'S'), part('t-agents', 'S'), part('t-waiting', 'S'), part('w-tokens-daily', 'W'), part('t-hn', 'L'), part('w-advisories', 'M'), part('w-kev', 'M'), part('t-turns', 'M'), part('w-memory', 'M'), part('t-dev-links', 'M'), part('t-devto', 'M')],
  },
  {
    id: 'p-morning',
    name: 'Morning Briefing',
    line: 'The day ahead, what is due, the markets and the news',
    sign: 'spark',
    parts: [launcher('W'), part('w-calendar', 'L'), part('w-todos', 'L'), part('t-markets', 'M'), part('t-hn', 'M'), part('t-devto', 'M'), part('t-focus', 'M')],
  },
  {
    id: 'p-investor',
    name: 'Investor',
    line: 'Your stocks and the indices, the week, your notes and filings',
    sign: 'ticker',
    parts: [launcher('W'), part('t-stocks', 'L'), part('t-markets', 'L'), part('w-calendar', 'M'), part('w-todos', 'M'), part('t-watch', 'M'), part('t-money-links', 'M')],
  },
  {
    id: 'p-daily',
    name: 'Daily Life',
    line: 'Your day, your to-dos, three good things and something to read',
    sign: 'calendar',
    parts: [launcher('W'), part('w-calendar', 'L'), part('w-todos', 'L'), part('t-focus', 'M'), part('t-three', 'M'), part('t-everyday', 'M'), part('t-reading', 'M')],
  },
  {
    id: 'p-writer',
    name: 'Writer & Research',
    line: 'A draft in full view, your reading and what the web talks about',
    sign: 'note',
    parts: [launcher('W'), part('t-draft', 'XL'), part('t-reading', 'M'), part('t-hn', 'M'), part('t-focus', 'M'), part('w-todos', 'M')],
  },
  {
    id: 'p-agents',
    name: 'Agent Pilot',
    line: 'What your agents use, who waits on you, where they worked',
    sign: 'bot',
    parts: [part('t-agents', 'S'), part('t-waiting', 'S'), part('w-tokens-today', 'S'), part('w-plan', 'S'), part('w-tokens-daily', 'W'), part('t-turns', 'M'), part('w-prs', 'M'), part('w-memory', 'M'), part('w-network', 'M'), launcher('W')],
  },
  {
    id: 'p-calm',
    name: 'Calm',
    line: 'The Launcher, one note, the day: little else',
    sign: 'moon',
    parts: [launcher('W'), part('t-focus', 'M'), part('w-calendar', 'M')],
  },
];

/** A fresh id: a prefix and eight letters or digits. */
export function freshId(prefix: 'w-u-' | 'd-u-' | 'c-u-', taken: (id: string) => boolean, random: () => number = Math.random): string {
  for (;;) {
    let id = prefix;
    for (let i = 0; i < 8; i += 1) id += Math.floor(random() * 36).toString(36);
    if (!taken(id)) return id;
  }
}

/** A catalogue entry's spec as it goes on a board: Mozel's own under its own id, a template or an own entry under a fresh one. */
export function specOfEntry(entry: Pick<CatalogEntry, 'own' | 'spec'>, id: () => string, size?: Size): WidgetSpec {
  const spec = structuredClone(entry.spec);
  if (!entry.own) spec.id = id();
  if (size && sizesOfView(spec.view).includes(size)) spec.layout = { ...spec.layout, size };
  return spec;
}

/**
 * The board a dashboard preset makes: its parts in its order, each at its size; Mozel's own under their ids, the rest
 * under fresh ones (`id`). Unlocked, no blocks.
 */
export function boardOfPreset(preset: BoardPreset, id: () => string, entries: readonly CatalogEntry[] = CATALOG): Board {
  const widgets: WidgetSpec[] = [];
  const order: string[] = [];
  let launcherSize: LauncherSize = 'M';
  for (const one of preset.parts) {
    if (one.entry === LAUNCHER_ID) {
      launcherSize = (LAUNCHER_SIZES as readonly Size[]).includes(one.size) ? (one.size as LauncherSize) : 'M';
      order.push(LAUNCHER_ID);
      continue;
    }
    const entry = entries.find((e) => e.id === one.entry);
    if (!entry) continue;
    const spec = specOfEntry(entry, id, one.size);
    if (widgets.some((w) => w.id === spec.id)) continue;
    widgets.push(spec);
    order.push(spec.id);
  }
  if (!order.includes(LAUNCHER_ID)) order.push(LAUNCHER_ID);
  // No places yet: the first window that shows it packs it in this order, as the preset was drawn, and keeps that.
  return { spec: 'mozel.dashboard/3', order, grid: null, launcher: { size: launcherSize }, locked: false, widgets, blocks: [] };
}

/** An empty gallery: nothing hidden, nothing of the user's own. */
export function emptyGallery(): Gallery {
  return { hidden: [], boards: [], widgets: [] };
}

const SAVED_ID = /^(d-u-[a-z0-9]{8}|d-last|c-u-[a-z0-9]{8})$/;
const PRESET_IDS = new Set<string>([...BOARD_PRESETS.map((one) => one.id), ...CATALOG.map((one) => one.id)]);

/** A name as it is kept: one line, spaces folded, `SAVED_NAME_MAX` characters at most; empty becomes `otherwise`. */
export function cleanName(raw: string, otherwise: string): string {
  // eslint-disable-next-line no-control-regex
  const one = [...raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, SAVED_NAME_MAX).join('').trim();
  return one === '' ? otherwise : one;
}

/**
 * The gallery as read from disk, made whole rather than refused: hidden ids that are Mozel's presets, once each; the
 * user's boards (each checked as a board is) and widgets (each checked as a widget is), with ids and names of their
 * form, the newest `SAVED_MAX` of each. What does not pass is left out.
 */
export function checkGallery(raw: unknown, options: { allowTest?: boolean } = {}): Gallery {
  const out = emptyGallery();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  if (Array.isArray(r['hidden'])) for (const id of r['hidden']) if (typeof id === 'string' && PRESET_IDS.has(id) && !out.hidden.includes(id)) out.hidden.push(id);
  const entry = (one: unknown): { id: string; name: string; at: number; rest: Record<string, unknown> } | null => {
    if (!one || typeof one !== 'object' || Array.isArray(one)) return null;
    const e = one as Record<string, unknown>;
    if (typeof e['id'] !== 'string' || !SAVED_ID.test(e['id']) || typeof e['name'] !== 'string' || typeof e['at'] !== 'number' || !Number.isFinite(e['at'])) return null;
    return { id: e['id'], name: cleanName(e['name'], 'Untitled'), at: e['at'], rest: e };
  };
  if (Array.isArray(r['boards']))
    for (const one of r['boards']) {
      const e = entry(one);
      if (!e || !e.id.startsWith('d-') || out.boards.some((b) => b.id === e.id)) continue;
      const board = checkBoard(e.rest['board'], options);
      if (board.ok) out.boards.push({ id: e.id, name: e.name, at: e.at, board: board.value });
    }
  if (Array.isArray(r['widgets']))
    for (const one of r['widgets']) {
      const e = entry(one);
      if (!e || !e.id.startsWith('c-') || out.widgets.some((w) => w.id === e.id)) continue;
      const spec = checkWidget(e.rest['spec'], options);
      if (spec.ok) out.widgets.push({ id: e.id, name: e.name, at: e.at, spec: spec.value });
    }
  out.boards = out.boards.slice(-(SAVED_MAX + 1));
  out.widgets = out.widgets.slice(-SAVED_MAX);
  return out;
}

/**
 * What the page is shown of the gallery: Mozel's presets with whether each is hidden, and the user's own. The user's own
 * carry their specs (a saved widget's, a saved board's parts'), so that Add can draw them; Mozel's are drawn from
 * the catalogue the page has itself, and are not sent again with every board.
 */
export interface GalleryView {
  boards: Array<{ id: string; name: string; line: string; sign: PresetSign; mine: boolean; hidden: boolean; at: number | null; parts: Array<{ id: string; size: Size; sign: PresetSign; spec?: WidgetSpec }> }>;
  widgets: Array<{ id: string; name: string; line: string; sign: PresetSign; mine: boolean; hidden: boolean; at: number | null; size: Size; onBoard: boolean; stocks: boolean; spec?: WidgetSpec }>;
}

/** The sign of a spec, for a card of the user's own (as its widget wears it on the board). */
export function signOfSpec(spec: WidgetSpec): PresetSign {
  const source = spec.sources[0];
  if (!source) return 'chip';
  if (source.kind === 'quotes') return 'ticker';
  if (source.kind === 'note') return 'note';
  if (source.kind === 'links') return 'link';
  if (source.kind === 'todos') return 'check';
  if (source.kind === 'calendar') return 'calendar';
  if (source.kind === 'program') return source.read.startsWith('prs') || source.read.startsWith('mrs') ? 'pr' : 'shield';
  if (source.kind === 'web') return 'globe';
  if (source.kind === 'mozel.metrics') return source.measure.includes('network') ? 'net' : 'chip';
  if (source.kind === 'mozel.agents') return 'bot';
  return 'chip';
}

/** A line for a widget of the user's own: what it is, from its spec. */
function lineOfSpec(spec: WidgetSpec): string {
  const source = spec.sources[0];
  if (source?.kind === 'quotes') return `${source.symbols.join(', ')} · by your AI`;
  if (source?.kind === 'note') return 'Your note';
  if (source?.kind === 'links') return `${source.links.length} ${source.links.length === 1 ? 'link' : 'links'}`;
  return spec.description ?? spec.intent?.slice(0, 80) ?? 'Your widget';
}

/** Ids for a preview's parts (never put on a board). */
function counter(): () => string {
  let n = 0;
  return () => `w-x-${(n += 1)}`;
}

export function galleryView(gallery: Gallery, board: Pick<Board, 'widgets'>): GalleryView {
  const partsOf = (b: Board, mine = false): GalleryView['boards'][number]['parts'] =>
    b.order.map((id) => {
      if (id === LAUNCHER_ID) return { id, size: b.launcher.size, sign: 'spark' };
      const spec = b.widgets.find((w) => w.id === id)!;
      return { id, size: spec.layout.size, sign: signOfSpec(spec), ...(mine ? { spec } : {}) };
    });
  const boards: GalleryView['boards'] = BOARD_PRESETS.map((preset) => ({ id: preset.id, name: preset.name, line: preset.line, sign: preset.sign, mine: false, hidden: gallery.hidden.includes(preset.id), at: null, parts: partsOf(boardOfPreset(preset, counter())) }));
  for (const saved of gallery.boards) boards.push({ id: saved.id, name: saved.name, line: `${saved.board.widgets.length} ${saved.board.widgets.length === 1 ? 'widget' : 'widgets'}`, sign: 'star', mine: true, hidden: false, at: saved.at, parts: partsOf(saved.board, true) });
  const widgets: GalleryView['widgets'] = CATALOG.map((entry) => ({ id: entry.id, name: entry.name, line: entry.line, sign: entry.sign, mine: false, hidden: gallery.hidden.includes(entry.id), at: null, size: entry.spec.layout.size, onBoard: entry.own && board.widgets.some((w) => w.id === entry.id), stocks: entry.spec.sources[0]?.kind === 'quotes' }));
  for (const saved of gallery.widgets) widgets.push({ id: saved.id, name: saved.name, line: lineOfSpec(saved.spec), sign: signOfSpec(saved.spec), mine: true, hidden: false, at: saved.at, size: saved.spec.layout.size, onBoard: false, stocks: saved.spec.sources[0]?.kind === 'quotes', spec: saved.spec });
  return { boards, widgets };
}
