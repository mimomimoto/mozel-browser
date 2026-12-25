// Password generation, free of Electron imports so it can be unit-tested.

import { randomInt } from 'node:crypto';

/** `length` characters (20 by default) from four classes, each class present; no ambiguous glyphs (0/O, 1/l/I). */
export function generatePassword(length = 20): string {
  const classes = ['abcdefghijkmnpqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+?'];
  const all = classes.join('');
  const out: string[] = classes.map((set) => set[randomInt(set.length)]!);
  while (out.length < length) out.push(all[randomInt(all.length)]!);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out.join('');
}
