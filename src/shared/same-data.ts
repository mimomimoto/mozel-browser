// Whether two values hold the same data as JSON would write them, without writing them: walked side by side, it stops
// at the first difference and allocates nothing. The chrome page asks this of every state main sends (a snapshot of
// every tab, favicons included, a few hundred KB) several times per change; comparing two JSON strings of it wrote both
// in full first, also when the first key already differed.

/** A plain object, as main sends them (arrays are walked apart; anything else is compared through JSON). */
function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * True when `a` and `b` would be written as the same JSON, key order aside. Keys whose value is `undefined` count as
 * absent, as in JSON. `skip(key)` leaves a key out of the comparison at any depth (an object's keys only).
 */
export function sameData(a: unknown, b: unknown, skip?: (key: string) => boolean): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!sameData(a[i], b[i], skip)) return false;
    return true;
  }
  if (plainObject(a) && plainObject(b)) {
    let count = 0;
    for (const key in a) {
      if (!Object.prototype.hasOwnProperty.call(a, key)) continue;
      const value = a[key];
      if (value === undefined || skip?.(key)) continue;
      count += 1;
      if (!sameData(value, b[key], skip)) return false;
    }
    for (const key in b) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) continue;
      if (b[key] === undefined || skip?.(key)) continue;
      count -= 1;
    }
    return count === 0;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    // Numbers JSON cannot write (NaN, Infinity) are written as null.
    if (typeof a === 'number' && typeof b === 'number') return !Number.isFinite(a) && !Number.isFinite(b);
    return false;
  }
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}
