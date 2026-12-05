// What a widget's data says of itself, in words and in one level: its figures in a named format,
// its state in one sentence (Morning Paper's headline), when it was read and how often (Mission's foot), where it comes
// from (Morning Paper's Source line), how much it calls for the user (Star Chart's magnitude dots, Mission's lamps) and
// the family of its source (Sumi Night's crests). Made from the data by templates, never by a model; English, as every
// interface word. Pure.

import { agendaNow, dayAfter, midnight, todoCounts, untilWords } from './agenda.ts';
import { EVERY_SAYS, staleAfterOf, type CategoriesData, type ItemsData, type SeriesData, type Source, type ValueData, type WidgetData, type WidgetSpec, type WidgetState } from './widgets.ts';
import { DEFAULT_PERIOD, tickerRow } from './quotes.ts';
import { agentWords } from './host-words.ts';

// ----- figures ------------------------------------------------------------------------------------------------------------

const compactParts = (v: number): [string, string] => {
  const a = Math.abs(v);
  if (a >= 1e9) return [(v / 1e9).toFixed(a >= 1e10 ? 0 : 1), 'B'];
  if (a >= 1e6) return [(v / 1e6).toFixed(a >= 1e7 ? 1 : 2), 'M'];
  if (a >= 1e3) return [(v / 1e3).toFixed(a >= 1e4 ? 0 : 1), 'k'];
  return [String(Math.round(v)), ''];
};
const bytesParts = (v: number, rate = false): [string, string] => {
  const units = rate ? ['B/s', 'kB/s', 'MB/s', 'GB/s'] : ['B', 'KB', 'MB', 'GB'];
  let value = v;
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000;
    i += 1;
  }
  return [value >= 10 || i === 0 ? String(Math.round(value)) : value.toFixed(1), units[i]!];
};

/** A number in a named format, as its figure and its unit apart (the unit is drawn smaller beside a big figure). */
export function formatParts(value: number | null, format: string | undefined): [string, string] {
  if (value === null || !Number.isFinite(value)) return ['—', ''];
  switch (format) {
    case 'compact':
    case 'tokens':
      return compactParts(value);
    case 'percent':
      return [String(Math.round(value)), '%'];
    case 'bytes':
      return bytesParts(value);
    case 'rate':
      return bytesParts(value, true);
    case 'usd':
      return [`$${value.toFixed(2)}`, ''];
    case 'duration':
      return value >= 3_600_000 ? [(value / 3_600_000).toFixed(1), 'h'] : value >= 60_000 ? [String(Math.round(value / 60_000)), 'min'] : [String(Math.round(value / 1000)), 's'];
    default:
      return [Math.round(value).toLocaleString('en-US'), ''];
  }
}

/** A number in a named format, in one piece ("412k", "1.2 GB", "62%"). */
export function formatted(value: number | null, format: string | undefined, glue = ' '): string {
  const [figure, unit] = formatParts(value, format);
  return unit === '' ? figure : unit === '%' ? `${figure}%` : `${figure}${glue}${unit}`;
}

/** The format a unit is said in when the view names none. */
export function formatOfUnit(unit: unknown): string | undefined {
  return unit === 'tokens' ? 'compact' : unit === 'bytes' ? 'bytes' : unit === 'bytes/s' ? 'rate' : unit === 'percent' ? 'percent' : unit === 'usd' ? 'usd' : unit === 'ms' ? 'duration' : undefined;
}

/** "9:05", in this Mac's time, without AM or PM (the board's own way). */
export function clockWords(at: number): string {
  return new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s?(AM|PM)$/, '');
}

/** "Nov 20". */
export function dayWords(at: number): string {
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

/** Whether a widget's data has nothing to show. */
function nothingIn(data: WidgetData): boolean {
  switch (data.shape) {
    case 'value':
      return data.value === null;
    case 'series':
      return data.series.every((series) => series.points.every((point) => !point.y));
    case 'categories':
    case 'items':
      return data.items.length === 0;
    case 'text':
      return data.paragraphs.length === 0;
    default:
      return true;
  }
}

const isStale = (spec: WidgetSpec, state: WidgetState, now: number): boolean => state.at !== null && now - state.at > staleAfterOf(spec);

// ----- how much it calls for the user --------------------------------------------------------------------------------------

/**
 * How much a widget calls for the user, from its state: it asks to be allowed, or a row needs the user or is failing
 * (a critical advisory, a limit reached): `needs-you`; it could not be read: `failed`; its value is old: `old`; a row
 * warns, a limit is near (80 %), an advisory is high: `look`; else `none`. What it could not read or read long ago
 * comes first.
 */
export type Attention = 'needs-you' | 'failed' | 'old' | 'look' | 'none';
export const ATTENTION_SAYS: Record<Attention, string> = { 'needs-you': 'Needs you', failed: 'Could not be read', old: 'Old', look: 'Something to look at', none: 'Nothing new' };

const shareLevel = (share: number): Attention => (share >= 1 ? 'needs-you' : share >= 0.8 ? 'look' : 'none');
const RANK: Record<Attention, number> = { none: 0, look: 1, old: 2, failed: 3, 'needs-you': 4 };
const most = (levels: Attention[]): Attention => levels.reduce<Attention>((a, b) => (RANK[b] > RANK[a] ? b : a), 'none');

export function attentionOf(spec: WidgetSpec, state: WidgetState, now: number): Attention {
  if (state.ask) return 'needs-you';
  // macOS has not been asked yet: the widget asks (a press); denied or restricted: it cannot be read.
  if (state.access) return state.access.status === 'not-determined' ? 'needs-you' : 'failed';
  if (state.error) return 'failed';
  if (isStale(spec, state, now)) return 'old';
  const data = state.data;
  if (!data) return 'none';
  // To-dos: one overdue needs you, one due today is something to look at. An agenda: what is on now or in 15 minutes.
  if (data.shape === 'items' && spec.view.mode === 'todo') {
    const counts = todoCounts(data.items, now);
    return counts.overdue > 0 ? 'needs-you' : counts.today > 0 ? 'look' : 'none';
  }
  if (data.shape === 'items' && spec.view.mode === 'agenda') {
    const { current, minutes, next } = agendaNow(data.items, now);
    return current.length > 0 || (next?.sign === 'event' && minutes !== null && minutes <= 15) ? 'look' : 'none';
  }
  if (data.shape === 'items')
    return most(
      data.items.map((item) => {
        const tags = (item.tags ?? []).map((tag) => tag.toLowerCase());
        if (item.status === 'needs-you' || item.status === 'failing' || item.status === 'critical' || tags.includes('critical')) return 'needs-you';
        if (item.status === 'warning' || tags.includes('high')) return 'look';
        return 'none';
      }),
    );
  if (data.shape === 'categories' && (spec.view.form === 'meter' || data.items.some((item) => item.limit !== undefined)))
    return most(data.items.map((item) => shareLevel(item.value / (item.limit && item.limit > 0 ? item.limit : 100))));
  if (data.shape === 'value' && data.value !== null && (spec.view.form === 'meter' || data.limit)) return shareLevel(data.value / (data.limit?.value && data.limit.value > 0 ? data.limit.value : 100));
  return 'none';
}

// ----- the family of its source ----------------------------------------------------------------------------------------------

/**
 * The family a widget's source belongs to, for a sign of its own (Sumi Night's crests): the user's program (gh, glab),
 * Mozel's own measures, the network, plans and advisories, a page of the web, an MCP server, or a model that wrote it.
 */
export type SourceFamily = 'program' | 'mozel' | 'net' | 'plans' | 'web' | 'mcp' | 'model' | 'todos' | 'calendar' | 'yours';
export const SOURCE_FAMILY_SAYS: Record<SourceFamily, string> = { program: 'Read with your program', mozel: 'Measured by Mozel', net: 'Measured by Mozel, roughly', plans: 'Plans and advisories', web: 'A page of the web', mcp: 'Your MCP server', model: 'Written by a model', todos: 'Your to-dos', calendar: 'Your calendar', yours: 'Written by you' };

export function sourceFamilyOf(spec: WidgetSpec, data: WidgetData | null = null): SourceFamily {
  if (spec.model.use !== 'none' || (data?.shape === 'text' && data.writtenBy)) return 'model';
  const source = spec.sources[0];
  if (!source) return 'mozel';
  switch (source.kind) {
    case 'program':
      return source.read === 'advisories' ? 'plans' : 'program';
    case 'mozel.plan':
      return 'plans';
    case 'mozel.metrics':
      return source.measure.includes('network') ? 'net' : 'mozel';
    case 'web':
      return 'web';
    case 'mcp':
      return 'mcp';
    case 'agent':
      return 'model';
    case 'todos':
      return 'todos';
    case 'calendar':
      return 'calendar';
    case 'note':
    case 'links':
      return 'yours';
    case 'quotes':
      return 'model';
    default:
      return 'mozel';
  }
}

// ----- when it was read, and how often -----------------------------------------------------------------------------------------

/** "As of 9:05 · Every 15 min" (Mission's foot); "As of Nov 20 · Daily" from another day; null before the first read. */
export function asOfWords(spec: WidgetSpec, state: WidgetState, now: number): string | null {
  if (state.at === null) return null;
  const every = spec.refresh.every;
  const how = every === 'live' || every === '1d' || every === 'manual' ? EVERY_SAYS[every] : `Every ${EVERY_SAYS[every]}`;
  return `As of ${sameDay(state.at, now) ? clockWords(state.at) : dayWords(state.at)} · ${how}`;
}

// ----- where it comes from ---------------------------------------------------------------------------------------------------

const WINDOW_SAYS: Record<string, string> = { '24h': 'the last day', '7d': '7 days', '14d': '14 days', '30d': '30 days' };

function projectsWords(spec: WidgetSpec): string {
  if (spec.projects.mode === 'current') return 'in the project in front';
  if (spec.projects.mode === 'chosen') return spec.projects.chosen.length === 1 ? 'in 1 project' : `in ${spec.projects.chosen.length} projects`;
  return 'in your projects';
}

/** Where the to-do and calendar widgets read: the Mac's Reminders and Calendar, or Mozel's own store (main says which). */
export type AgendaBackend = 'eventkit' | 'own' | 'none';

function sourceSays(source: Source, spec: WidgetSpec, backend: AgendaBackend): string {
  switch (source.kind) {
    case 'todos':
      if (backend === 'own') return 'Mozel’s own list';
      return `Reminders, ${source.lists.length === 0 ? 'every list' : source.lists.length === 1 ? '1 list' : `${source.lists.length} lists`}`;
    case 'calendar':
      // (A source's `automations` asks for Mozel's own tasks that come again: Mozel has none.)
      return backend === 'own' ? 'Mozel’s own calendar' : `Calendar, ${source.calendars.length === 0 ? 'every calendar' : source.calendars.length === 1 ? '1 calendar' : `${source.calendars.length} calendars`}`;
    case 'program':
      return source.read === 'advisories' ? `${source.program} advisories` : `${source.program}, as you, ${projectsWords(spec)}`;
    case 'mozel.usage':
      return spec.shape === 'value' ? 'Mozel, from today’s turns' : `Mozel, from the turns of ${WINDOW_SAYS[source.window] ?? source.window}`;
    case 'mozel.plan':
      return source.program === 'all' ? 'Your agents and hosts, as they report it' : `${source.program === 'claude-code' ? 'Claude Code' : agentWords(source.program)}, as it and your hosts report it`;
    case 'mozel.metrics':
      return source.measure.includes('network') ? 'Mozel, open connections, roughly' : 'Mozel, by process tree';
    case 'mozel.agents':
      return 'Mozel, its agents';
    case 'local.files':
      return source.files === 'lockfiles' ? 'your lockfiles' : 'files on this Mac';
    case 'local.git':
      return `git, ${projectsWords(spec)}`;
    case 'web': {
      let host = source.url;
      try {
        host = new URL(source.url).hostname.replace(/^www\./, '');
      } catch {
        // an address the spec checker let through is always a URL; this keeps the words whole if not
      }
      return host;
    }
    case 'mcp':
      return `MCP server “${source.server}”`;
    case 'agent':
      return 'a model';
    case 'widget':
      return 'another widget';
    case 'note':
      return 'your words';
    case 'links':
      return source.links.length === 1 ? 'your link' : `your ${source.links.length} links`;
    case 'quotes':
      return 'your AI, from what it looked up';
    case 'test':
      return 'a test source';
  }
}

/**
 * Where a widget's values come from, in a few words (Morning Paper's "Source:" line): "gh, as you, in your projects",
 * "gh advisories, matched to your lockfiles", "cisa.gov", "Haiku 4.5 over 4 sources".
 */
export function sourceWords(spec: WidgetSpec, data: WidgetData | null = null, backend: AgendaBackend = 'eventkit'): string {
  if (data?.shape === 'text' && data.writtenBy) return `${data.writtenBy.model} over ${data.sources.length === 1 ? '1 source' : `${data.sources.length} sources`}`;
  const [first, ...rest] = spec.sources;
  if (!first) return 'Mozel';
  let words = sourceSays(first, spec, backend);
  for (const source of rest) words += source.kind === 'local.files' && source.files === 'lockfiles' ? ', matched to your lockfiles' : `, with ${sourceSays(source, spec, backend)}`;
  if (spec.model.use !== 'none') words += ', summed up by a model';
  // Not capitalised: a program and a host are written as they are ("gh", "cisa.gov"), after "Source:".
  return words;
}

// ----- its state in one sentence ----------------------------------------------------------------------------------------------

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** "Week" → "week" (a word), "API" stays. */
const lowerWord = (word: string): string => (/^[A-Z][a-z]/.test(word) ? word.charAt(0).toLowerCase() + word.slice(1) : word);

/** A figure as a sentence says it: "412k", "1.2 GB", "62 %" (what it counts is the widget's name, over the sentence). */
function amount(value: number | null, format: string | undefined): string {
  const [figure, u] = formatParts(value, format);
  if (u === '') return figure;
  return u === '%' || u === 'k' || u === 'M' || u === 'B' ? `${figure}${u === '%' ? ' %' : u}` : `${figure} ${u}`;
}

function numberLead(spec: WidgetSpec, data: ValueData): string {
  const said = amount(data.value, spec.view.format?.['value'] ?? formatOfUnit(data.unit));
  const delta = data.delta;
  if (!delta) return said;
  const n = Math.abs(delta.value);
  return `${said}, ${delta.value > 0 ? `up ${n} % on` : delta.value < 0 ? `down ${n} % on` : 'as on'} ${delta.vs}`;
}

function meterLead(spec: WidgetSpec, data: CategoriesData | ValueData): string | null {
  const rows = data.shape === 'value' ? (data.value === null ? [] : [{ label: data.label ?? spec.title, value: data.value, limit: data.limit?.value, group: undefined as string | undefined }]) : data.items;
  let top: (typeof rows)[number] | null = null;
  let share = -1;
  for (const row of rows) {
    const one = row.value / (row.limit && row.limit > 0 ? row.limit : 100);
    if (one > share) [top, share] = [row, one];
  }
  if (!top) return null;
  const group = top.group?.split(' · ')[0];
  const who = group ? `${group}’s ${lowerWord(top.label)}` : top.label;
  if (share >= 1) return `${who} has reached its limit`;
  return `${who} is at ${Math.round(share * 100)} %${group ? '' : ' of its limit'}`;
}

function barsLead(spec: WidgetSpec, data: CategoriesData): string | null {
  const format = spec.view.format?.[spec.view.value ?? 'value'] ?? formatOfUnit(data.unit);
  const top = data.items.reduce<CategoriesData['items'][number] | null>((a, b) => (a === null || b.value > a.value ? b : a), null);
  if (!top) return null;
  const total = data.total ?? data.items.reduce((sum, item) => sum + item.value, 0);
  // "of" the whole only where the whole reads as more than the first (1.0 GB of 1.0 GB says nothing).
  const of = data.unit === 'bytes' && formatted(total, format) !== formatted(top.value, format) ? ` of ${formatted(total, format)}` : '';
  return `${top.label} first, with ${formatted(top.value, format)}${of}${data.unit === 'bytes/s' ? ' now' : ''}`;
}

function columnsLead(spec: WidgetSpec, data: SeriesData): string | null {
  const points = data.series[0]?.points ?? [];
  if (points.length === 0) return null;
  const values = points.map((point) => point.y ?? 0);
  const total = values.reduce((a, b) => a + b, 0);
  const mostAt = values.indexOf(Math.max(...values));
  const format = spec.view.format?.[spec.view.y ?? 'y'] ?? 'compact';
  const days = points.length === 1 ? '1 day' : `${points.length} days`;
  return `${formatted(total, format, '')} in ${days}${values[mostAt]! > 0 ? `, most on ${points[mostAt]!.x}` : ''}`;
}

/** A ticker's: the one that moved most over the period it shows, and how: "NVDA up most, +12.40 % over three months". */
function tickerLead(spec: WidgetSpec, data: SeriesData, now: number): string | null {
  const period = spec.view.period ?? DEFAULT_PERIOD;
  let top: { label: string; change: number; since: string } | null = null;
  for (const row of data.series) {
    if (row.last === undefined) continue;
    const { change, since } = tickerRow(row, period, now);
    if (change === null) continue;
    if (!top || Math.abs(change) > Math.abs(top.change)) top = { label: row.label, change, since };
  }
  if (!top) return null;
  if (top.change === 0) return `Nothing has moved ${top.since}`;
  return `${top.label} ${top.change > 0 ? 'up' : 'down'} most, ${top.change > 0 ? '+' : '−'}${Math.abs(top.change).toFixed(2)} % ${top.since}`;
}

function listLead(data: ItemsData, now: number): string | null {
  const items = data.items;
  const count = (test: (status: string | undefined) => boolean): number => items.filter((item) => test(item.status)).length;
  const needs = count((status) => status === 'needs-you');
  const failing = count((status) => status === 'failing' || status === 'critical');
  if (needs > 0 || failing > 0) return [needs > 0 ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : '', failing > 0 ? `${failing} ${failing === 1 ? 'is' : 'are'} failing` : ''].filter(Boolean).join(', ');
  if (items.some((item) => item.status)) return items.length === 1 ? 'It does not need you' : `None of the ${items.length} needs you`;
  // Tagged by severity (an advisory's): the worst first.
  const tagged = (tag: string): typeof items => items.filter((item) => (item.tags ?? []).some((one) => one.toLowerCase() === tag));
  if (items.some((item) => item.tags?.length)) {
    const critical = tagged('critical');
    const high = tagged('high');
    if (critical.length === 1) return `One critical: ${critical[0]!.title}${critical[0]!.subtitle ? ` in ${critical[0]!.subtitle}` : ''}`;
    if (critical.length > 1) return `${critical.length} critical${high.length > 0 ? `, ${high.length} high` : ''}`;
    if (high.length > 0) return `${high.length} high, none critical`;
    return `${items.length} found, none critical or high`;
  }
  // Rows with a time: how many came in the last seven days.
  const times = items.map((item) => (item.time ? Date.parse(item.time) : Number.NaN)).filter((at) => Number.isFinite(at));
  if (times.length > 0) {
    const week = times.filter((at) => at >= now - 7 * 86_400_000);
    if (week.length > 0) return `${week.length} added since ${dayWords(Math.min(...week))}`;
    return `The newest from ${dayWords(Math.max(...times))}`;
  }
  return plural(items.length, 'item', 'items');
}

/**
 * The widget's state in one sentence, made from its data (Morning Paper's headline):
 * "1 needs you, 1 is failing", "412k, up 18 % on yesterday", "Codex is at 88 % of its limit", "4.5M in 14 days,
 * most on Nov 19". Null where a sentence would not hold: before the first read, after a failure, for an old or empty
 * value, a question, or a model's own text (its title stays its headline).
 */
export function leadOf(spec: WidgetSpec, state: WidgetState, now: number): string | null {
  const data = state.data;
  if (!data || state.error || state.ask || isStale(spec, state, now) || nothingIn(data)) return null;
  switch (spec.view.form) {
    case 'number':
      return data.shape === 'value' ? numberLead(spec, data) : null;
    case 'meter':
      return data.shape === 'categories' || data.shape === 'value' ? meterLead(spec, data) : null;
    case 'bars':
      return data.shape === 'categories' ? barsLead(spec, data) : null;
    case 'columns':
      return data.shape === 'series' ? columnsLead(spec, data) : null;
    case 'sparkline':
      return data.shape === 'series' ? tickerLead(spec, data, now) : null;
    case 'list':
      if (data.shape !== 'items') return null;
      return spec.view.mode === 'todo' ? todoLead(data, now) : spec.view.mode === 'agenda' ? agendaLead(data, now) : listLead(data, now);
    default:
      return null;
  }
}

/** "3 due today, 1 overdue"; "Nothing due today, 2 later"; "All done" when what is left was completed today. */
function todoLead(data: ItemsData, now: number): string {
  const counts = todoCounts(data.items, now);
  const parts = [counts.today > 0 ? `${counts.today} due today` : '', counts.overdue > 0 ? `${counts.overdue} overdue` : ''].filter(Boolean);
  if (parts.length > 0) return parts.join(', ');
  if (counts.later + counts.none === 0) return 'All done';
  return counts.later > 0 ? `Nothing due today, ${counts.later} later` : 'Nothing due today';
}

/** A time of day as this machine writes one ("9:30 AM", "14:00"): an agenda says times ahead, where AM and PM matter. */
export function agendaClock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/**
 * "Now: Standup, until 10:30 AM"; "Next: Design review in 25 min"; "Next: Design review at 2:00 PM"; "Next: Design
 * review tomorrow at 9:30 AM"; an automation's run "Next: Triage runs in 25 min"; only all-day: "Today: Holiday".
 */
function agendaLead(data: ItemsData, now: number): string | null {
  const { current, next, minutes } = agendaNow(data.items, now);
  const first = current[0];
  if (first?.end) return `Now: ${first.title}, until ${agendaClock(Date.parse(first.end))}${current.length > 1 ? ` (and ${current.length - 1} more)` : ''}`;
  if (next?.time && minutes !== null) {
    const at = Date.parse(next.time);
    const runs = next.sign === 'automation' ? ' runs' : '';
    if (minutes <= 60) return `Next: ${next.title}${runs} ${untilWords(minutes)}`;
    if (at < dayAfter(now, 1)) return `Next: ${next.title}${runs} at ${agendaClock(at)}`;
    if (at < dayAfter(now, 2)) return `Next: ${next.title}${runs} tomorrow at ${agendaClock(at)}`;
    return `Next: ${next.title}${runs} on ${dayWords(at)}`;
  }
  const allDay = data.items.find((item) => item.allDay && item.time && Date.parse(item.time) < dayAfter(now, 1) && Date.parse(item.end ?? item.time) > midnight(now));
  return allDay ? `Today: ${allDay.title}` : null;
}
