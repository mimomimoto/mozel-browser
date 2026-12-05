// A widget's transform steps and its last step into the declared shape. The sources give records (flat objects with
// the fields their kind names); the steps take them, by name or one after another, and the end is made into the spec's shape with its fields and limits. Nothing here is an
// expression: comparisons are a fixed list, dates and versions are compared by Mozel's own functions, templates only put
// fields in braces. What does not fit fails with a sentence, and the widget keeps its last value. Pure.

import { inRange } from './advisories.ts';
import { LIMITS, STATUSES, type CategoriesData, type Item, type ItemsData, type Link, type SeriesData, type Source, type Status, type Step, type Unit, type ValueData, type WidgetData, type WidgetSpec, type Where } from './widgets.ts';

export type Row = Record<string, unknown>;

/** What a source read: its records, and what they count in (for the shape's unit). */
export interface Read {
  rows: Row[];
  unit?: Unit;
  /** For a value read by day: what the comparison is against ("yesterday"). */
  vs?: 'yesterday' | 'last week' | 'previous';
  /** One sentence the widget says under its rows (Plan usage: where its numbers come from, or a "sign in again"). */
  foot?: string;
}

const WINDOW_MS: Record<string, number> = { '1h': 3_600_000, '24h': 86_400_000, '7d': 7 * 86_400_000, '14d': 14 * 86_400_000, '30d': 30 * 86_400_000 };
/** The order Mozel knows for words that are ranks (a severity, a status): sorting by them sorts by rank. */
const RANKS: Record<string, number> = { critical: 5, high: 4, failing: 4, 'needs-you': 3, medium: 3, warning: 3, running: 2, low: 2, waiting: 1, draft: 1, info: 1, ok: 0 };

/** A JSON Pointer into a value ("/a/0/b"); undefined where nothing is. */
export function pointer(value: unknown, path: string): unknown {
  if (path === '') return value;
  let at: unknown = value;
  for (const raw of path.split('/').slice(1)) {
    const part = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(at)) at = /^\d+$/.test(part) ? at[Number(part)] : undefined;
    else if (at !== null && typeof at === 'object' && Object.prototype.hasOwnProperty.call(at, part)) at = (at as Record<string, unknown>)[part];
    else return undefined;
  }
  return at;
}

const word = (value: unknown): string => (value === null || value === undefined ? '' : typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '');
const timeOf = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

function compare(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') {
    if (a in RANKS && b in RANKS) return RANKS[a]! - RANKS[b]!;
    const ta = timeOf(a);
    const tb = timeOf(b);
    if (ta !== null && tb !== null && /^\d{4}-\d{2}-\d{2}/.test(a) && /^\d{4}-\d{2}-\d{2}/.test(b)) return ta - tb;
    return a.localeCompare(b, 'en', { numeric: true });
  }
  if (a === undefined || a === null) return b === undefined || b === null ? 0 : -1;
  if (b === undefined || b === null) return 1;
  return 0;
}

function holds(row: Row, where: Where, now: number): boolean {
  const value = row[where.field];
  switch (where.op) {
    case 'exists':
      return value !== undefined && value !== null && value !== '';
    case 'eq':
      return word(value) === word(where.value);
    case 'ne':
      return word(value) !== word(where.value);
    case 'in':
      return Array.isArray(where.value) && where.value.some((one) => word(one) === word(value));
    case 'gte':
      return compare(value, where.value) >= 0;
    case 'lte':
      return compare(value, where.value) <= 0;
    case 'contains':
      return Array.isArray(value) ? value.some((one) => word(one) === word(where.value)) : word(value).toLowerCase().includes(word(where.value).toLowerCase());
    case 'before':
    case 'after': {
      const at = timeOf(value);
      const bound = timeOf(where.value);
      return at !== null && bound !== null && (where.op === 'before' ? at < bound : at > bound);
    }
    case 'within': {
      const at = timeOf(value);
      const span = WINDOW_MS[word(where.value)];
      return at !== null && span !== undefined && at >= now - span;
    }
  }
}

/** A template's braces filled from a record ("{vendor} {product}"); a pointer ("/project") read from it. */
function pick(row: Row, what: string, asLink = false): unknown {
  if (what.startsWith('/')) return pointer(row, what);
  // In an address each value is one part of it: encoded, so that a value cannot add a path, a query or another host.
  if (asLink) return what.replace(/\{([A-Za-z][A-Za-z0-9_.-]{0,39})\}/g, (_all, name: string) => encodeURIComponent(word(row[name])));
  return what.replace(/\{([A-Za-z][A-Za-z0-9_.-]{0,39})\}/g, (_all, name: string) => word(row[name])).replace(/\s+/g, ' ').trim();
}

function aggregate(rows: readonly Row[], op: Extract<Step, { step: 'aggregate' }>['op'], field: string | undefined): number | null {
  if (op === 'count') return rows.length;
  const values = rows.map((row) => (field ? row[field] : undefined)).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (values.length === 0) return null;
  switch (op) {
    case 'sum':
      return values.reduce((a, b) => a + b, 0);
    case 'avg':
      return values.reduce((a, b) => a + b, 0) / values.length;
    case 'min':
      return Math.min(...values);
    case 'max':
      return Math.max(...values);
    case 'last':
      return values[values.length - 1]!;
    case 'rate':
      return values.length < 2 ? null : values[values.length - 1]! - values[values.length - 2]!;
  }
}

/** Runs the steps on what the sources read; returns the last result's rows. */
export function runSteps(spec: Pick<WidgetSpec, 'sources' | 'transform'>, reads: ReadonlyMap<string, Read>, now: number): Row[] {
  const named = new Map<string, Row[]>();
  for (const [id, read] of reads) named.set(id, read.rows);
  let current: Row[] = reads.get(spec.sources[0]?.id ?? '')?.rows ?? [];
  const take = (from: string | undefined): Row[] => (from === undefined ? current : (named.get(from) ?? []));
  for (const step of spec.transform) {
    let out: Row[];
    switch (step.step) {
      case 'pick':
        out = take(step.from).map((row) => {
          const made: Row = {};
          for (const [name, what] of Object.entries(step.fields)) made[name] = name === 'tags' ? word(pick(row, what)).split(/\s*,\s*/).filter(Boolean) : pick(row, what, name === 'link' || name === 'open');
          return made;
        });
        break;
      case 'filter':
        out = take(step.from).filter((row) => (step.any ? step.where.some((where) => holds(row, where, now)) : step.where.every((where) => holds(row, where, now))));
        break;
      case 'sort': {
        const sign = step.order === 'desc' ? -1 : 1;
        out = take(step.from)
          .map((row, i) => ({ row, i }))
          .sort((a, b) => sign * compare(a.row[step.by], b.row[step.by]) || a.i - b.i)
          .map(({ row }) => row);
        break;
      }
      case 'limit':
        out = take(step.from).slice(0, step.n);
        break;
      case 'dedupe': {
        const seen = new Set<string>();
        out = take(step.from).filter((row) => {
          const key = word(row[step.by]);
          if (key !== '' && seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        break;
      }
      case 'window':
        out = take(step.from).filter((row) => {
          const at = timeOf(row[step.field]);
          return at !== null && at >= now - WINDOW_MS[step.last]!;
        });
        break;
      case 'union':
        out = step.from.flatMap((name) => named.get(name) ?? []);
        break;
      case 'group': {
        const groups = new Map<string, Row[]>();
        for (const row of take(step.from)) {
          const key = step.by.map((field) => word(row[field])).join(' · ');
          groups.set(key, [...(groups.get(key) ?? []), row]);
        }
        out = [...groups].map(([key, rows]) => ({ key, label: key, rows, value: rows.length }));
        break;
      }
      case 'aggregate': {
        const input = take(step.from);
        if (input.length > 0 && input.every((row) => Array.isArray(row['rows']))) out = input.map((group) => ({ ...group, value: aggregate(group['rows'] as Row[], step.op, step.field) }));
        else {
          const values = step.field ? input.map((row) => row[step.field!]).filter((value): value is number => typeof value === 'number') : [];
          const last = input[input.length - 1];
          const before = input[input.length - 2];
          // `last` keeps what it is compared with: the one before it, until the same time of its day when the source says.
          const previous = step.op === 'last' && before ? (typeof before['untilNow'] === 'number' ? before['untilNow'] : step.field ? before[step.field] : undefined) : undefined;
          out = [{ value: aggregate(input, step.op, step.field), ...(typeof previous === 'number' ? { previous } : {}), trail: values.slice(-LIMITS.trail), ...(last && typeof last['label'] === 'string' ? { label: last['label'] } : {}) }];
        }
        break;
      }
      case 'fold': {
        const input = take(step.from);
        const rest = input.slice(step.after);
        out = input.slice(0, step.after);
        if (rest.length > 0) out.push({ key: 'other', label: 'Other', value: rest.reduce((sum, row) => sum + (typeof row['value'] === 'number' ? row['value'] : 0), 0), other: true });
        break;
      }
      case 'match': {
        const against = named.get(step.against) ?? [];
        out = [];
        for (const row of take(step.from)) {
          const range = word(row[step.version]);
          for (const other of against) {
            if (word(other[step.key]) !== word(row[step.key]) || word(row[step.key]) === '') continue;
            const version = word(other['version']);
            if (!inRange(version, range)) continue;
            out.push({ ...row, project: other['project'], version });
          }
        }
        break;
      }
      case 'summarise':
        throw new Error('A model’s summary is not in this version of Mozel yet');
    }
    current = out;
    if (step.as !== undefined) named.set(step.as, out);
  }
  return current;
}

// ----- into the shape --------------------------------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const clean = (value: unknown, max: number): string => word(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const finite = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** A link in data, kept only as it may be: https (no name or password in it), or a place in Mozel. */
function linkOf(value: unknown): Link | undefined {
  if (typeof value === 'string') {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && value.length <= 2048 ? url.href : undefined;
    } catch {
      return undefined;
    }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const r = value as Record<string, unknown>;
    for (const key of ['tab', 'project', 'conversation'] as const) if (typeof r[key] === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(r[key])) return { [key]: r[key] } as Link;
  }
  return undefined;
}

const isoOf = (value: unknown): string | undefined => {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/.test(value)) return value;
  const at = typeof value === 'number' && Number.isFinite(value) ? value : null;
  return at === null ? undefined : new Date(at).toISOString();
};

/** The last rows made into the spec's shape, within its limits; a shape the rows cannot make is refused with a sentence. */
export function toShape(spec: Pick<WidgetSpec, 'shape' | 'view' | 'title'>, rows: readonly Row[], read: Pick<Read, 'unit' | 'vs' | 'foot'>, now: number): WidgetData {
  const at = new Date(now).toISOString();
  const unit: Unit = read.unit ?? 'count';
  switch (spec.shape) {
    case 'value': {
      const row = rows[0];
      const value = row ? finite(row[spec.view.value ?? 'value']) : null;
      const previous = row ? finite(row['previous']) : null;
      const trail = row && Array.isArray(row['trail']) ? (row['trail'] as unknown[]).filter((one): one is number => typeof one === 'number' && Number.isFinite(one)).slice(-LIMITS.trail) : [];
      const data: ValueData = { shape: 'value', value, unit, at };
      if (value !== null && previous !== null && previous > 0) data.delta = { value: Math.round(((value - previous) / previous) * 100), vs: read.vs ?? 'previous', good: 'neither' };
      if (trail.length > 1) data.trail = trail;
      return data;
    }
    case 'series': {
      const x = spec.view.x ?? 'x';
      const y = spec.view.y ?? 'y';
      const points = rows.slice(-LIMITS.points).map((row) => ({ x: clean(row[x], 40), y: finite(row[y]) }));
      const series: SeriesData['series'] = [{ key: 'value', label: clean(spec.title, 40), points }];
      return { shape: 'series', unit, x: rows.some((row) => typeof row['day'] === 'string') ? 'time' : 'category', series, at };
    }
    case 'categories': {
      const label = spec.view.label ?? 'label';
      const valueField = spec.view.value ?? 'value';
      const items: CategoriesData['items'] = [];
      for (const row of rows.slice(0, LIMITS.categories)) {
        const value = finite(row[valueField]);
        if (value === null) continue;
        const limit = finite(row['limit']);
        const open = linkOf(row['open']);
        const entity = row['entity'] && typeof row['entity'] === 'object' ? (row['entity'] as CategoriesData['items'][number]['entity']) : undefined;
        items.push({ key: clean(row['key'], 80) || String(items.length), label: clean(row[label], 40), value, ...(limit !== null ? { limit } : {}), ...(row['note'] ? { note: clean(row['note'], 40) } : {}), ...(row['quiet'] === true ? { quiet: true } : {}), ...(entity ? { entity } : {}), ...(row['group'] ? { group: clean(row['group'], 40) } : {}), ...(open ? { open } : {}) });
      }
      const foot = read.foot ? clean(read.foot, 240) : '';
      return { shape: 'categories', unit, items, at, ...(foot ? { foot } : {}) };
    }
    case 'items': {
      const items: Item[] = [];
      for (const row of rows.slice(0, LIMITS.items)) {
        const title = clean(row['title'], 120);
        if (title === '') continue;
        const link = linkOf(row['link']);
        const status = STATUSES.find((one): one is Status => one === row['status']);
        const time = isoOf(row['time']);
        const tags = Array.isArray(row['tags']) ? (row['tags'] as unknown[]).map((tag) => clean(tag, 24)).filter(Boolean).slice(0, 3) : undefined;
        // A to-do's and an event's own fields: kept only as they may be.
        const end = isoOf(row['end']);
        const sign = row['sign'] === 'event' || row['sign'] === 'automation' ? row['sign'] : undefined;
        items.push({
          key: clean(row['key'], 300) || `${items.length}`,
          title,
          ...(row['subtitle'] ? { subtitle: clean(row['subtitle'], 120) } : {}),
          ...(link ? { link } : {}),
          ...(status ? { status } : {}),
          ...(time ? { time } : {}),
          ...(tags && tags.length > 0 ? { tags } : {}),
          ...(row['from'] ? { from: clean(row['from'], 40) } : {}),
          ...(typeof row['done'] === 'boolean' ? { done: row['done'] } : {}),
          ...(end ? { end } : {}),
          ...(typeof row['allDay'] === 'boolean' ? { allDay: row['allDay'] } : {}),
          ...(sign ? { sign } : {}),
          ...(row['own'] === true ? { own: true } : {}),
          ...(typeof row['color'] === 'string' && /^#[0-9a-f]{6}$/i.test(row['color']) ? { color: row['color'].toLowerCase() } : {}),
          ...(row['place'] ? { place: clean(row['place'], 200) } : {}),
        });
      }
      return { shape: 'items', items, at } satisfies ItemsData;
    }
    case 'text':
      throw new Error('A text is written by a model, which is not in this version of Mozel yet');
    default:
      throw new Error(`A ${spec.shape} is not drawn by this version of Mozel yet`);
  }
}

/** Every step and then the shape: what a widget shows from what its sources read. */
export function shapeOf(spec: WidgetSpec, reads: ReadonlyMap<string, Read>, now: number): WidgetData {
  const rows = runSteps(spec, reads, now);
  const first = reads.get(spec.sources[0]?.id ?? '');
  const unit = spec.sources.map((source: Source) => reads.get(source.id)?.unit).find((one) => one !== undefined);
  return toShape(spec, rows, { ...(unit ? { unit } : {}), ...(first?.vs ? { vs: first.vs } : {}), ...(first?.foot ? { foot: first.foot } : {}) }, now);
}
