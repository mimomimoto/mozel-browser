// Copies the folder another Chrome-family browser installed an extension into (`Extensions/<id>/<version>` in its
// profile) into Mozel's own folder, as that browser installed it. The source is a folder on this Mac that Mozel did not
// write, so it is read as untrusted: only plain files and folders come, a symbolic link or anything that resolves
// outside the source refuses the whole copy, and so does a tree beyond the limits below. Everything is looked at before
// the first file is written; a problem met while writing removes what was written.

import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface CopyLimits {
  files: number;
  /** Bytes of all files together. */
  bytes: number;
  /** Folders and the file inside them: `a/b/c.js` is 3 deep. */
  depth: number;
}

/** As many files and bytes as Mozel unpacks from a store's file (main/zip.ts); far more than any extension has. */
export const COPY_LIMITS: CopyLimits = { files: 20_000, bytes: 256 * 1024 * 1024, depth: 32 };

/** The browser's own verification data: Chromium refuses to load an unpacked folder with it ("_" names are reserved). */
const SKIPPED = new Set(['_metadata']);

interface Planned {
  rel: string;
  folder: boolean;
}

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + path.sep);
/** A path as it is shown in a sentence: relative to the extension, and not too long. */
const shown = (rel: string): string => (rel.length > 80 ? `…${rel.slice(-79)}` : rel);

/**
 * Copies `source` into `target` (made here, and must not exist), leaving out `_metadata`. `within`: the folder the
 * source must lie in once every link is resolved (the browser's profile). Throws a sentence that can be shown to the
 * user, and leaves nothing at `target`, when anything is wrong. Returns how many files and bytes came.
 */
export async function copyExtensionFolder(source: string, target: string, within: string, limits: CopyLimits = COPY_LIMITS): Promise<{ files: number; bytes: number }> {
  const top = await lstat(source).catch(() => null);
  if (!top?.isDirectory()) throw new Error(top?.isSymbolicLink() ? 'Its folder is a symbolic link, which Mozel does not copy' : 'Its folder was not found');
  const root = await realpath(source);
  if (!inside(root, await realpath(within))) throw new Error('Its folder lies outside the browser’s profile');
  const plan = await planCopy(root, limits);
  await mkdir(target, { recursive: false, mode: 0o755 });
  try {
    let bytes = 0;
    let files = 0;
    for (const one of plan) {
      const to = path.join(target, one.rel);
      if (one.folder) {
        await mkdir(to, { mode: 0o755 });
        continue;
      }
      // Opened without following a link (one put in a file's place since it was looked at is refused, not read), and
      // without waiting (a pipe put there would hold the open until something wrote to it).
      const handle = await open(path.join(root, one.rel), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
      if (!handle) throw new Error(`${shown(one.rel)} could not be read, or became a link`);
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) throw new Error(`${shown(one.rel)} is not a plain file`);
        if (bytes + stat.size > limits.bytes) throw new Error(tooLarge(limits));
        const data = await handle.readFile();
        bytes += data.byteLength;
        if (bytes > limits.bytes) throw new Error(tooLarge(limits));
        await writeFile(to, data, { flag: 'wx', mode: 0o644 });
        files += 1;
      } finally {
        await handle.close();
      }
    }
    return { files, bytes };
  } catch (err) {
    await rm(target, { recursive: true, force: true });
    throw err;
  }
}

const tooLarge = (limits: CopyLimits): string => {
  const size = limits.bytes >= 1024 * 1024 ? `${Math.round(limits.bytes / (1024 * 1024)).toLocaleString('en-US')} MB` : `${Math.round(limits.bytes / 1024).toLocaleString('en-US')} KB`;
  return `It is larger than ${size}, more than Mozel copies`;
};

/** Every folder and file under `root`, parents first, after every check; nothing is written yet. */
async function planCopy(root: string, limits: CopyLimits): Promise<Planned[]> {
  const plan: Planned[] = [];
  let files = 0;
  let bytes = 0;
  const walk = async (rel: string, depth: number): Promise<void> => {
    const here = path.join(root, rel);
    // A folder that resolves elsewhere (a link in its path) is not the extension's.
    if (!inside(await realpath(here), root)) throw new Error(`${shown(rel)} resolves outside its folder, which Mozel does not copy`);
    const names = (await readdir(here)).sort();
    for (const name of names) {
      if (rel === '' && SKIPPED.has(name)) continue;
      const child = rel === '' ? name : path.join(rel, name);
      if (depth + 1 > limits.depth) throw new Error(`Its folders are nested more than ${limits.depth} deep, more than Mozel copies`);
      const stat = await lstat(path.join(root, child));
      if (stat.isSymbolicLink()) throw new Error(`It holds a symbolic link (${shown(child)}), which Mozel does not copy`);
      if (stat.isDirectory()) {
        plan.push({ rel: child, folder: true });
        await walk(child, depth + 1);
      } else if (stat.isFile()) {
        files += 1;
        bytes += stat.size;
        if (files > limits.files) throw new Error(`It has more than ${limits.files.toLocaleString('en-US')} files, more than Mozel copies`);
        if (bytes > limits.bytes) throw new Error(tooLarge(limits));
        plan.push({ rel: child, folder: false });
      } else {
        throw new Error(`It holds ${shown(child)}, which is not a plain file or folder`);
      }
    }
  };
  await walk('', 0);
  return plan;
}
