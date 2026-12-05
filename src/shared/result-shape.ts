// The shape of what a workflow's task returns (docs/decisions/0009-the-remaining-gaps.md; bb's `agent(prompt,
// {schema})`): a restricted JSON Schema, and Mozel's own checker of it (no package). Only what can be checked plainly
// is taken: types, an object's properties and which are required, whether others may be there, a list's items and
// length, a choice of values, numbers' bounds, strings' lengths, and words that describe. No pattern, format, reference
// or combination (bb leaves the same out): what a shape says, Mozel checks, all of it. Pure.

/** The largest shape taken, as its JSON text, and the most parts in it (bb's limits). */
export const SHAPE_MAX_BYTES = 64 * 1024;
export const SHAPE_NODES_MAX = 4096;
/** How deep a shape and a value may nest. */
const DEPTH_MAX = 32;
/** The faults said of a wrong value, at most. */
const FAULTS_MAX = 20;

const TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'] as const;
type ShapeType = (typeof TYPES)[number];

/** The words a shape may hold, and what each must be. */
const KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'description', 'title']);

export type ResultShape = Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value: number): boolean => Number.isInteger(value) && value >= 0;

/**
 * What is wrong with a shape (null when it is one Mozel can check): a word it does not know, a part of the wrong kind,
 * too large. Said for the agent that wrote it, with the path of the part.
 */
export function shapeProblem(shape: unknown): string | null {
  let text: string;
  try {
    text = JSON.stringify(shape);
  } catch {
    return 'The shape is not JSON.';
  }
  if (text === undefined || new TextEncoder().encode(text).length > SHAPE_MAX_BYTES) return `A shape is ${SHAPE_MAX_BYTES / 1024} KiB at most.`;
  let nodes = 0;
  const walk = (part: unknown, at: string, depth: number): string | null => {
    nodes += 1;
    if (nodes > SHAPE_NODES_MAX) return `A shape has ${SHAPE_NODES_MAX} parts at most.`;
    if (depth > DEPTH_MAX) return `${at}: a shape nests ${DEPTH_MAX} deep at most.`;
    if (!isRecord(part)) return `${at}: a part of a shape is an object ({"type": …}).`;
    for (const key of Object.keys(part)) if (!KEYWORDS.has(key)) return `${at}: “${key}” is not taken (only ${[...KEYWORDS].join(', ')}).`;
    const type = part['type'];
    const types = Array.isArray(type) ? type : type === undefined ? [] : [type];
    if (types.length === 0 && part['enum'] === undefined) return `${at}: a part names its "type" (or an "enum" of values).`;
    for (const one of types) if (!TYPES.includes(one as ShapeType)) return `${at}: "type" is one of ${TYPES.join(', ')}.`;
    for (const key of ['description', 'title']) if (part[key] !== undefined && typeof part[key] !== 'string') return `${at}: "${key}" is words.`;
    for (const key of ['minimum', 'maximum']) if (part[key] !== undefined && (typeof part[key] !== 'number' || !Number.isFinite(part[key]))) return `${at}: "${key}" is a number.`;
    for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems']) if (part[key] !== undefined && (typeof part[key] !== 'number' || !count(part[key]))) return `${at}: "${key}" is a whole number from 0.`;
    if (part['enum'] !== undefined) {
      if (!Array.isArray(part['enum']) || part['enum'].length === 0 || part['enum'].length > 200) return `${at}: "enum" is a list of 1 to 200 values.`;
      for (const value of part['enum']) if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) return `${at}: the values of "enum" are words, numbers, true, false or null.`;
    }
    if (part['additionalProperties'] !== undefined && typeof part['additionalProperties'] !== 'boolean') return `${at}: "additionalProperties" is true or false here.`;
    if (part['required'] !== undefined) {
      if (!Array.isArray(part['required']) || part['required'].some((name) => typeof name !== 'string')) return `${at}: "required" is a list of names.`;
      const named = isRecord(part['properties']) ? part['properties'] : {};
      const unknown = (part['required'] as string[]).find((name) => !(name in named));
      if (unknown !== undefined) return `${at}: "${unknown}" is required but not among "properties".`;
    }
    if (part['properties'] !== undefined) {
      if (!isRecord(part['properties'])) return `${at}: "properties" is an object of shapes.`;
      for (const [name, inner] of Object.entries(part['properties'])) {
        const problem = walk(inner, `${at}.properties.${name}`, depth + 1);
        if (problem) return problem;
      }
    }
    if (part['items'] !== undefined) return walk(part['items'], `${at}.items`, depth + 1);
    return null;
  };
  return walk(shape, '$', 0);
}

/** A value's kind, in the shape's words. */
function kindOf(value: unknown): ShapeType | 'other' {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isFinite(value) ? (Number.isInteger(value) ? 'integer' : 'number') : 'other';
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'object') return typeof value as ShapeType;
  return 'other';
}

const show = (value: unknown): string => {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
};

/**
 * Each fault of a value against a shape (one Mozel can check: `shapeProblem` said null), by the path of the part that
 * is wrong; none when the value has the shape. At most twenty are said.
 */
export function valueFaults(shape: ResultShape, value: unknown): string[] {
  const faults: string[] = [];
  const check = (part: ResultShape, item: unknown, at: string, depth: number): void => {
    if (faults.length >= FAULTS_MAX) return;
    if (depth > DEPTH_MAX) {
      faults.push(`${at}: nests too deep`);
      return;
    }
    const kind = kindOf(item);
    const type = part['type'];
    const types = (Array.isArray(type) ? type : type === undefined ? [] : [type]) as ShapeType[];
    // An integer is a number too.
    if (types.length > 0 && !types.some((one) => one === kind || (one === 'number' && kind === 'integer'))) {
      faults.push(`${at}: is ${kind === 'other' ? 'not JSON' : `a${/^[aeiou]/.test(kind) ? 'n' : ''} ${kind}`}, not ${types.join(' or ')}`);
      return;
    }
    if (Array.isArray(part['enum']) && !part['enum'].some((choice) => choice === item)) {
      faults.push(`${at}: ${show(item)} is not one of ${part['enum'].map(show).join(', ')}`);
      return;
    }
    if (typeof item === 'number') {
      if (typeof part['minimum'] === 'number' && item < part['minimum']) faults.push(`${at}: ${item} is under ${part['minimum']}`);
      if (typeof part['maximum'] === 'number' && item > part['maximum']) faults.push(`${at}: ${item} is over ${part['maximum']}`);
    }
    if (typeof item === 'string') {
      const length = [...item].length;
      if (typeof part['minLength'] === 'number' && length < part['minLength']) faults.push(`${at}: is ${length} characters, fewer than ${part['minLength']}`);
      if (typeof part['maxLength'] === 'number' && length > part['maxLength']) faults.push(`${at}: is ${length} characters, more than ${part['maxLength']}`);
    }
    if (Array.isArray(item)) {
      if (typeof part['minItems'] === 'number' && item.length < part['minItems']) faults.push(`${at}: has ${item.length} items, fewer than ${part['minItems']}`);
      if (typeof part['maxItems'] === 'number' && item.length > part['maxItems']) faults.push(`${at}: has ${item.length} items, more than ${part['maxItems']}`);
      if (isRecord(part['items'])) for (const [index, inner] of item.entries()) check(part['items'], inner, `${at}[${index}]`, depth + 1);
    }
    if (isRecord(item)) {
      const properties = isRecord(part['properties']) ? part['properties'] : {};
      for (const name of Array.isArray(part['required']) ? (part['required'] as string[]) : []) if (!(name in item)) faults.push(`${at}: "${name}" is missing`);
      for (const [name, inner] of Object.entries(item)) {
        const shape = properties[name];
        if (isRecord(shape)) check(shape, inner, `${at}.${name}`, depth + 1);
        else if (part['additionalProperties'] === false) faults.push(`${at}: "${name}" is not one of its properties`);
      }
    }
  };
  check(shape, value, '$', 0);
  return faults.slice(0, FAULTS_MAX);
}

/**
 * A value as a small table, for the page: a list of records as rows (the columns are their names, in the order they
 * first come), one record as a row, a list of plain values as one column, a plain value as one cell. Cells are words.
 */
export function resultTable(value: unknown, rowsMax = 50, cellMax = 200): { columns: string[]; rows: string[][]; more: number } {
  const cell = (item: unknown): string => {
    const text = typeof item === 'string' ? item : item === undefined ? '' : (JSON.stringify(item) ?? '');
    return text.length > cellMax ? `${text.slice(0, cellMax - 1)}…` : text;
  };
  const records = Array.isArray(value) ? value : [value];
  if (records.length > 0 && records.every(isRecord)) {
    const columns: string[] = [];
    for (const record of records) for (const name of Object.keys(record)) if (!columns.includes(name)) columns.push(name);
    return { columns, rows: records.slice(0, rowsMax).map((record) => columns.map((name) => cell(record[name]))), more: Math.max(0, records.length - rowsMax) };
  }
  if (Array.isArray(value)) return { columns: ['value'], rows: value.slice(0, rowsMax).map((item) => [cell(item)]), more: Math.max(0, value.length - rowsMax) };
  return { columns: ['value'], rows: [[cell(value)]], more: 0 };
}
