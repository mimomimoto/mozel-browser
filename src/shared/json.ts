// Reading JSON that comes from elsewhere (a host, a program, a file): each value as the type it should be, or as the
// empty one of that type. Nothing is guessed and nothing throws.

export type Json = Record<string, unknown>;

export const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** An object; `{}` for anything else. */
export const obj = (value: unknown): Json => (isRecord(value) ? value : {});
export const objOrNull = (value: unknown): Json | null => (isRecord(value) ? value : null);

export const str = (value: unknown): string => (typeof value === 'string' ? value : '');
/** A string that says something: null for an empty one too. */
export const strOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
/** A string's first `max` characters. */
export const text = (value: unknown, max = 2000): string => (typeof value === 'string' ? value.slice(0, max) : '');

export const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** A list's entries as objects. */
export const objects = (value: unknown): Json[] => list(value).map(obj);

/** A time written as text (ISO 8601), in milliseconds. */
export const timeOf = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
};
