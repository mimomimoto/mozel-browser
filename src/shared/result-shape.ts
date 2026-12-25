// The shape of an answer asked of an agent: a restricted JSON Schema and Mozel's own checker (no
// package). Only what can be checked plainly is accepted: types, object properties and which are
// required, whether others are allowed, list items and length, enums, number bounds, string lengths,
// and descriptions. No pattern, format, $ref or combinators, so every part of an accepted shape is
// checked. Pure.

import { isRecord } from './json.ts';
/** Maximum nesting depth of a shape and of a value. */
const DEPTH_MAX = 32;
/** Maximum faults reported for a wrong value. */
const FAULTS_MAX = 20;

type ShapeType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';

export type ResultShape = Record<string, unknown>;

/** A value's type, in JSON Schema terms. */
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

/** Each fault of a value against a shape, by the path of the wrong part; none when it matches. At most twenty. */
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
