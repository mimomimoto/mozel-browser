// JSON persistence helpers for app.getPath('userData'). Writes are atomic (temp file + rename), and files are
// mode 0600 because they hold browsing data.

import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Reads a JSON file. Returns null for a missing file, and for an unreadable or non-JSON one after moving it aside
 * (`name.unreadable-<time>`) so the next save does not overwrite the only copy.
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

/** The save under way per file. Later saves chain on it, so the last call's data lands last. */
const writing = new Map<string, Promise<void>>();

/**
 * Writes a JSON file atomically (temp file, then rename). Concurrent saves of one file run in call order, so a slow
 * first write never lands after the second. The data is serialized at call time.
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

/** Resolves when every save of `file` requested so far has landed or failed. */
export function savesDone(file: string): Promise<void> {
  return (writing.get(file) ?? Promise.resolve()).catch(() => undefined);
}

/** Restricts the profile folder to its owner. No-op on Windows. */
export async function protectFolder(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  await chmod(dir, 0o700).catch(() => undefined);
}

/**
 * Debounces saves so a burst of changes produces one write; changes that never pause (a page that changes its title all
 * the time) are saved every `longestMs` all the same. `flush()` resolves when every save begun so far has
 * landed, including one started by an unawaited flush, so a quit does not exit while a write is still in flight.
 */
export class DebouncedSaver {
  private timer: NodeJS.Timeout | null = null;
  private pending: (() => Promise<void>) | null = null;
  /** Every save begun so far, settled. Failures are logged, not thrown. */
  private landed: Promise<void> = Promise.resolve();

  private readonly delayMs: number;
  private readonly longestMs: number;
  /** When the first change that is not saved yet came. */
  private since = 0;

  constructor(delayMs: number, longestMs = 5_000) {
    this.delayMs = delayMs;
    this.longestMs = longestMs;
  }

  schedule(save: () => Promise<void>): void {
    this.pending = save;
    const now = Date.now();
    if (this.timer) clearTimeout(this.timer);
    else this.since = now;
    this.timer = setTimeout(() => void this.flush(), Math.min(this.delayMs, Math.max(0, this.since + this.longestMs - now)));
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const save = this.pending;
    this.pending = null;
    if (save) {
      // The data is taken now. This flush and every later one wait for this write.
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
