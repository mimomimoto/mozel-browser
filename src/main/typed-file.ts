// What text typed or pasted into the address field stands for on this Mac's disks: the file or the folder at the path it
// names, a place with nothing there, or no place at all (words that begin with a slash). No Electron here, so it can be
// unit-tested; what is found is opened by app/local-files.ts.

import { stat } from 'node:fs/promises';
import path from 'node:path';
import { typedPath } from '../shared/local-pages.ts';

/** What stands at a path. `closed`: the system does not let Mozel look. `late`: the disk has not answered in time. */
export type Found = 'file' | 'folder' | 'none' | 'closed' | 'late';

export interface TypedPlace {
  /** The whole path. */
  path: string;
  found: Found;
}

/** How long the palette waits for a disk while the user types (a sleeping network volume may take seconds). */
const LOOK_MS = 400;

async function lookAt(file: string): Promise<Found> {
  try {
    const info = await stat(file);
    return info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'none';
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === 'EPERM' || code === 'EACCES' ? 'closed' : 'none';
  }
}

async function inTime(look: Promise<Found>, patience: number): Promise<Found> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Found>((resolve) => (timer = setTimeout(() => resolve('late'), patience)));
  try {
    return await Promise.race([look, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The place on this Mac that typed or pasted text names, or null when it names none and is words. A `file:` address or a
 * path from the home folder is a place also where nothing stands; one from the root is so only as the name of a file in
 * a folder that is there (`/dev/null とは`, `/r/books`, `/imagine a cat.png` and `/usr/bin vs /usr/local/bin` are words).
 */
export async function typedPlace(raw: string, home: string, patience = LOOK_MS, look: (file: string) => Promise<Found> = lookAt): Promise<TypedPlace | null> {
  const typed = typedPath(raw);
  if (typed === null) return null;
  const named = [...new Set(typed.paths.map((one) => path.normalize(one.startsWith('~/') ? path.join(home, one.slice(2)) : one)))];
  const found = await Promise.all(named.map(async (one): Promise<TypedPlace> => ({ path: one, found: await inTime(look(one), patience) })));
  const there = found.find((place) => place.found !== 'none');
  if (there) return there;
  const first = found[0]!;
  if (typed.sure) return first;
  const folder = path.dirname(first.path);
  const namesFile = /[^/\s]\.[A-Za-z0-9]{1,8}$/.test(first.path) && folder !== '/';
  return namesFile && (await inTime(look(folder), patience)) === 'folder' ? first : null;
}
