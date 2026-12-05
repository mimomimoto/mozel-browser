// New widgets, beyond the predefined ones. Two ways: a widget of the user's own words that needs no AI (a Note, Links),
// made here from what the user typed; and "New Widget…", where the user says in words what it should show, picks a size
// and, if they like, a kind (a figure, a meter, a ranking, a trend, a list), and the AI the user chose for dashboard
// widgets (Settings › Agents › Mozel's own AI, through its host: Mozel never calls a model itself) answers with a spec of
// `mozel.widget/1`, which main checks like any other before it goes on the board. Pure: no I/O.

import { BUILT_IN, LINKS_MAX, NOTE_MAX, SIZES_OF, WIDGET_SPEC, offeredSize, type Form, type Shape, type Size, type WidgetData, type WidgetSpec } from './widgets.ts';

/** The kinds a new widget may be asked to be (its typed template), each a shape and the form it is drawn as. */
export type Template = 'any' | 'figure' | 'meter' | 'ranking' | 'trend' | 'list';
export const TEMPLATES: readonly Template[] = ['any', 'figure', 'meter', 'ranking', 'trend', 'list'];
export const TEMPLATE_OF: Readonly<Record<Exclude<Template, 'any'>, { shape: Shape; form: Form; says: string; for: string }>> = {
  figure: { shape: 'value', form: 'number', says: 'Figure', for: 'One number, with how it moved' },
  meter: { shape: 'categories', form: 'meter', says: 'Meter', for: 'How full something is' },
  ranking: { shape: 'categories', form: 'bars', says: 'Ranking', for: 'The largest first' },
  trend: { shape: 'series', form: 'columns', says: 'Trend', for: 'A value day by day' },
  list: { shape: 'items', form: 'list', says: 'List', for: 'Rows to read and open' },
};
export const TEMPLATE_SAYS: Readonly<Record<Template, string>> = { any: 'Any', figure: 'Figure', meter: 'Meter', ranking: 'Ranking', trend: 'Trend', list: 'List' };

/** The most words a description of a new widget may have. */
export const WORDS_MAX = 600;

/** A widget id of the user's own: `w-u-` and eight letters or digits (never one of Mozel's own). */
export function userWidgetId(random: () => number = Math.random): string {
  let id = '';
  for (let i = 0; i < 8; i += 1) id += Math.floor(random() * 36).toString(36);
  return `w-u-${id}`;
}

/** A Note: the user's words, drawn as they were written (no model, nothing read). */
export function noteSpec(id: string, title: string, text: string, size: Size): WidgetSpec {
  return {
    spec: WIDGET_SPEC,
    id,
    title: title.trim().slice(0, 60) || 'Note',
    projects: { mode: 'all' },
    sources: [{ id: 'note', kind: 'note', text: text.slice(0, NOTE_MAX) }],
    model: { use: 'none' },
    transform: [],
    shape: 'text',
    view: { form: 'text' },
    refresh: { every: 'manual', on: ['open'], while: 'open' },
    alerts: [],
    layout: { size: offeredSize(SIZES_OF.text, size) },
    words: { empty: 'Nothing written yet' },
  };
}

/** Links: the user's own addresses, each a row that opens as a tab (nothing fetched). */
export function linksSpec(id: string, title: string, links: ReadonlyArray<{ title: string; url: string }>, size: Size): WidgetSpec {
  return {
    spec: WIDGET_SPEC,
    id,
    title: title.trim().slice(0, 60) || 'Links',
    projects: { mode: 'all' },
    sources: [{ id: 'links', kind: 'links', links: links.slice(0, LINKS_MAX).map((one) => ({ title: one.title.trim().slice(0, 80) || hostWords(one.url), url: one.url })) }],
    model: { use: 'none' },
    transform: [],
    shape: 'items',
    view: { form: 'list', columns: ['title', 'subtitle'] },
    refresh: { every: 'manual', on: ['open'], while: 'open' },
    alerts: [],
    layout: { size: offeredSize(SIZES_OF.list, size) },
    words: { empty: 'No links yet' },
  };
}

/** An address's host, as a link's title when it has none. */
export function hostWords(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 80);
  }
}

/**
 * Lines of "Title https://…" (or a bare address) read into links: what the Links widget's field holds. A line that is
 * not an https address is left out and counted.
 */
export function linksFromLines(text: string): { links: Array<{ title: string; url: string }>; skipped: number } {
  const links: Array<{ title: string; url: string }> = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const match = /^(.*?)\s*(https:\/\/\S+)$/.exec(trimmed);
    if (!match || links.length >= LINKS_MAX) {
      skipped += 1;
      continue;
    }
    links.push({ title: (match[1] ?? '').replace(/[\s:–—-]+$/, '').trim() || hostWords(match[2]!), url: match[2]! });
  }
  return { links, skipped };
}

/** Links written back as the field's lines ("Title https://…"). */
export function linesOfLinks(links: ReadonlyArray<{ title: string; url: string }>): string {
  return links.map((one) => `${one.title} ${one.url}`).join('\n');
}

/** A copy of a record without these fields. */
function without(record: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));
}

/** The shape the AI is asked to answer in: one widget, without its id, layout or model (Mozel sets those). */
export const MAKE_SHAPE = {
  widget: { title: 'string, at most 60 characters', description: 'string', sources: ['source'], transform: ['step'], shape: 'value | series | categories | items | text', view: { form: 'number | meter | bars | columns | sparkline | list' }, refresh: { every: 'live | 1m | 5m | 15m | 1h | 6h | 1d | manual' }, words: { empty: 'string' } },
};

/** What this version of Mozel can read and draw, said to the AI that makes a widget (the grammar's runnable part). */
const GRAMMAR = `A widget is JSON of the spec mozel.widget/1: data, never code. It reads up to six sources, runs up to eight declarative steps, and draws one shape as one form.
Sources this version reads (each { "id": a lower-case name, "kind": …, … }):
- { "kind": "mozel.metrics", "measure": ["memory" | "cpu" | "network"], "by": "tree", "top": 1-12 }: Mozel's own processes (rows: label, memory, cpu, network). Read only in sight: refresh.while "in-sight".
- { "kind": "mozel.usage", "of": "tokens" | "turns", "by": ["day"] | ["model"] | ["project"], "window": "24h" | "7d" | "14d" | "30d" }: the agents' usage (rows: x, y). In sight only.
- { "kind": "mozel.plan", "program": "all" | a provider's id ("claude-code", "codex", "gemini", "opencode", …) }: plan usage in percent as the programs and hosts report it (rows: key, label, value, limit; a provider nobody reports has one row with quiet: true and a note saying so).
- { "kind": "mozel.agents", "count": "at-work" | "waiting" | "all" }: one value. In sight only.
- { "kind": "local.files", "in": "projects", "files": "lockfiles", "read": "packages" }: the projects' npm packages (rows: package, version, project). Its rows have no key or title of their own, so a list of them needs a pick that makes them, with the version in the title: { "step": "pick", "fields": { "key": "{project} {package}", "title": "{package} {version}", "subtitle": "/project" } }.
- { "kind": "program", "program": "gh", "read": "prs.of-projects" | "advisories", "with": { "state": "open", "limit": 1-50, "ecosystem": "npm" } } or { "kind": "program", "program": "glab", "read": "mrs.of-projects" }: the user's own gh or glab, read only (rows: key, title, subtitle, status, time, link).
- { "kind": "web", "url": an https address of a public JSON document (no key, no token), "format": "json", "at": a JSON Pointer to its list, "fields": { "name": "/pointer" }, "page": the https page a person reads for it }.
- { "kind": "mcp", "server": the name of one of the user's MCP servers, "resource": a resource's URI }.
- { "kind": "quotes", "symbols": up to 8 symbols in capitals (AAPL, 7203.JP, ^SPX) }: stock prices, looked up by the user's AI through its host, given as the data itself (no steps): shape "series", form "sparkline". In sight only; at most every 15 minutes.
Steps: pick (fields: { "name": "/pointer" or "{a} {b}" }), filter (where: [{ field, op: eq|ne|in|gte|lte|contains|exists|before|after|within, value }]), sort (by, order: asc|desc), limit (n), dedupe (by), window (field, last: 1h|24h|7d|14d|30d), aggregate (op: count|sum|avg|min|max|last, field).
Shapes and their forms: value → number or meter; categories → bars or meter; series → columns (or sparkline for prices); items → list (rows: key, title, subtitle, status, time, link, tags; a list draws only what a row has as key and title, so a source whose rows are named otherwise, such as local.files or web, needs a pick that makes them).
Refresh: { "every": one of live, 1m, 5m, 15m, 1h, 6h, 1d, manual, "while": "in-sight" | "open" }; a program is read at most every 5 minutes, the web every 15.
Never: a model run, a summary, code, markup, a template of another language, a key or a token.`;

/**
 * The words the AI is given for a new widget: what the user asked for, the size and kind they chose, the grammar this
 * version reads, and two of Mozel's own widgets as examples.
 */
export function makePrompt(words: string, size: Size, template: Template): string {
  const examples = BUILT_IN.filter((spec) => spec.id === 'w-prs' || spec.id === 'w-memory').map((spec) => without(spec as unknown as Record<string, unknown>, ['id', 'layout', 'model', 'alerts', 'spec']));
  const kind = template === 'any' ? 'Choose the shape and form that show it best.' : `It is a ${TEMPLATE_OF[template].says} (${TEMPLATE_OF[template].for.toLowerCase()}): shape "${TEMPLATE_OF[template].shape}", form "${TEMPLATE_OF[template].form}".`;
  return [
    'Make one widget for the dashboard of Mozel, a desktop browser. The user asked for:',
    words.trim().slice(0, WORDS_MAX),
    '',
    `It stands at the size ${size}. ${kind} Its title is short, in the language the user wrote in.`,
    '',
    GRAMMAR,
    '',
    `Two of Mozel's own widgets, as examples: ${JSON.stringify(examples)}`,
  ].join('\n');
}

/**
 * The AI's answer made into a whole spec for `checkWidget`: its widget, with Mozel's own id, the size the user chose
 * (the nearest its form is offered), no model, no alerts, all projects unless it says, and the user's words as its
 * intent. Nothing else of it is changed: what does not fit is refused by the check, in its words.
 */
export function madeWidget(answer: unknown, options: { id: string; size: Size; words: string; template: Template }): unknown {
  const record = answer && typeof answer === 'object' && !Array.isArray(answer) ? (answer as Record<string, unknown>) : {};
  const raw = record['widget'] && typeof record['widget'] === 'object' && !Array.isArray(record['widget']) ? (record['widget'] as Record<string, unknown>) : record;
  const rest = without(raw, ['id', 'layout', 'model', 'alerts', 'spec', 'intent']);
  const view = rest['view'] && typeof rest['view'] === 'object' && !Array.isArray(rest['view']) ? (rest['view'] as Record<string, unknown>) : null;
  const form = typeof view?.['form'] === 'string' && view['form'] in SIZES_OF ? (view['form'] as Form) : options.template === 'any' ? null : TEMPLATE_OF[options.template].form;
  return {
    spec: WIDGET_SPEC,
    id: options.id,
    projects: { mode: 'all' },
    transform: [],
    ...rest,
    intent: options.words.trim().slice(0, 500),
    model: { use: 'none' },
    alerts: [],
    layout: { size: form ? offeredSize(SIZES_OF[form], options.size) : options.size },
  };
}

/**
 * Made-up values in a widget's shape, for the preview of New Widget… when it cannot be read yet (it waits for a
 * leave, or it would run a model): what its face looks like, never what it will say. Its words say it is a sample.
 */
export function sampleOf(spec: Pick<WidgetSpec, 'shape' | 'view'>, at: string): WidgetData {
  const fall = [64, 51, 38, 27, 19, 12];
  switch (spec.shape) {
    case 'value':
      return { shape: 'value', value: 128, unit: 'count', label: 'Sample', trail: [3, 5, 4, 7, 6, 9, 8], at };
    case 'series':
      return spec.view.form === 'sparkline'
        ? { shape: 'series', unit: 'count', x: 'category', series: ['AAA', 'BBB', 'CCC'].map((label, i) => ({ key: label, label, points: [4, 5, 4.5, 6, 5.5, 6.5].map((y, x) => ({ x: String(x), y: y + i })), last: 6.5 + i, base: 5 + i })), at }
        : { shape: 'series', unit: 'count', x: 'category', series: [{ key: 'sample', label: 'Sample', points: [3, 5, 4, 7, 6, 9, 8, 11, 9, 12].map((y, i) => ({ x: `#${i + 1}`, y })) }], at };
    case 'categories':
      return { shape: 'categories', unit: spec.view.form === 'meter' ? 'percent' : 'count', items: fall.slice(0, 5).map((value, i) => ({ key: `s${i}`, label: `Sample ${String.fromCharCode(65 + i)}`, value, ...(spec.view.form === 'meter' ? { limit: 100 } : {}) })), at };
    case 'items':
      return { shape: 'items', items: [1, 2, 3, 4, 5].map((n) => ({ key: `s${n}`, title: `Sample row ${n}`, subtitle: 'example', time: new Date(Date.parse(at) - n * 3_600_000).toISOString() })), at };
    case 'table':
      return { shape: 'table', columns: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'value', label: 'Value', type: 'number' }], rows: fall.slice(0, 4).map((value, i) => ({ name: `Sample ${i + 1}`, value })), at };
    case 'text':
      return { shape: 'text', paragraphs: [{ text: 'Sample words: what it reads will stand here.', sources: [] }], sources: [], at };
    case 'matrix':
      return { shape: 'matrix', rows: ['A', 'B', 'C'].map((label) => ({ key: label, label: `Sample ${label}` })), columns: ['1', '2', '3', '4'].map((key) => ({ key, label: key })), cells: [[1, 2, 3, 4], [2, 3, 4, 1], [3, 4, 1, 2]], at };
  }
}
