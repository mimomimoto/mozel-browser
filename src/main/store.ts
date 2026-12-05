// Small JSON persistence helpers for app.getPath('userData'). Writes are atomic
// (temp file + rename) so a crash never leaves a half-written state file, and the files are
// the user's alone (0600): they hold where the user has been.

import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Reads a JSON file. A missing file is null. So is one that is there but cannot be read, or is
 * not JSON; that one is first moved aside (`name.unreadable-<time>`): the caller starts from
 * defaults, and its next save would otherwise write over the only copy of what the user had.
 */
export async function readJsonFile(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ENOENT') return null;
    await keepAside(file, err);
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    await keepAside(file, err);
    return null;
  }
}

async function keepAside(file: string, err: unknown): Promise<void> {
  const aside = `${file}.unreadable-${Date.now()}`;
  console.warn(`[store] ${path.basename(file)} cannot be read (${err instanceof Error ? err.message : String(err)}); kept as ${path.basename(aside)}`);
  await rename(file, aside).catch(() => undefined);
}

/** The save of each file under way: the next one waits for it (one temporary file a file, the last call's data last). */
const writing = new Map<string, Promise<void>>();

/**
 * Writes a JSON file whole (a temporary file, then a rename). Two saves of one file at once are made one after the
 * other, in the order they were asked, so that a slow first write never lands after the second. The data is taken
 * when the call is made.
 */
export function writeJsonFileAtomic(file: string, data: unknown): Promise<void> {
  const text = JSON.stringify(data, null, 2);
  const mine = (writing.get(file) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, file);
  });
  writing.set(file, mine);
  void mine
    .finally(() => {
      if (writing.get(file) === mine) writing.delete(file);
    })
    .catch(() => undefined);
  return mine;
}

/** Resolves when every save of `file` asked for so far has landed (or failed): what a reader of the file waits for. */
export function savesDone(file: string): Promise<void> {
  return (writing.get(file) ?? Promise.resolve()).catch(() => undefined);
}

/** The profile folder is for its owner only (other accounts on the machine cannot list or read it). No-op where modes mean nothing. */
export async function protectFolder(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  await chmod(dir, 0o700).catch(() => undefined);
}

/**
 * Debounces saves so a burst of state changes produces one write. `flush()` resolves when every save begun so far has
 * landed, also one a flush nobody awaited began a moment before (`void saver.flush()`): a quit that flushes must not
 * find nothing pending while the last write is still on its way to the disk.
 */
export class DebouncedSaver {
  private timer: NodeJS.Timeout | null = null;
  private pending: (() => Promise<void>) | null = null;
  /** Every save begun so far, settled (a failure is logged, not thrown). */
  private landed: Promise<void> = Promise.resolve();

  private readonly delayMs: number;

  constructor(delayMs: number) {
    this.delayMs = delayMs;
  }

  schedule(save: () => Promise<void>): void {
    this.pending = save;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delayMs);
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const save = this.pending;
    this.pending = null;
    if (save) {
      // Begun now (the data is taken at this moment), and waited for by this flush and by every later one.
      const run = (async () => {
        try {
          await save();
        } catch (err) {
          console.error('[store] save failed:', err);
        }
      })();
      this.landed = Promise.all([this.landed, run]).then(() => undefined);
    }
    await this.landed;
  }
}
