// Crash resilience for the main process: every uncaught error or gone child process is appended
// to a local log (message and stack only, never page content), and a run marker tells the next
// start whether the last one ended cleanly. Nothing leaves the machine.

import { appendFile, chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export interface CrashLog {
  /** Absolute path of the log file. */
  file: string;
  /** True when the previous run left its marker behind (crash, kill, power loss). */
  uncleanExit: boolean;
  /** Writes an entry; safe to call from any process event. */
  record: (kind: string, detail: string) => void;
  /** Call once everything is flushed on a normal quit. */
  markCleanExit: () => Promise<void>;
}

const MAX_LOG_BYTES = 2_000_000;

function trim(text: string, max = 4000): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Reads the marker of the previous run and writes this run's. Call before anything else. */
export async function installCrashLog(userData: string, pid = process.pid): Promise<CrashLog> {
  const dir = path.join(userData, 'logs');
  const file = path.join(dir, 'crashes.log');
  const marker = path.join(userData, 'running.json');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // Owner-only, like the profile's other files; also tightens a log and folder an older build left readable to others.
  if (process.platform !== 'win32') {
    await chmod(dir, 0o700).catch(() => undefined);
    await chmod(file, 0o600).catch(() => undefined);
  }
  let uncleanExit: boolean;
  try {
    const previous = JSON.parse(await readFile(marker, 'utf8')) as { pid?: unknown; startedAt?: unknown };
    uncleanExit = typeof previous.pid === 'number';
  } catch {
    uncleanExit = false;
  }
  await writeFile(marker, JSON.stringify({ pid, startedAt: new Date().toISOString() }), { mode: 0o600 });
  const record = (kind: string, detail: string): void => {
    const line = JSON.stringify({ ts: new Date().toISOString(), kind, detail: trim(detail) });
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      appendFileSync(file, `${line}\n`, { mode: 0o600 });
    } catch {
      /* the disk is the last thing we can complain to */
    }
  };
  if (uncleanExit) record('unclean-exit', 'The previous run did not remove its marker: it crashed, was killed, or the Mac went down.');
  // Rotate when the log grows past the limit.
  try {
    if (existsSync(file)) {
      const text = await readFile(file, 'utf8');
      if (text.length > MAX_LOG_BYTES) await writeFile(file, text.slice(-MAX_LOG_BYTES / 2));
    }
  } catch {
    /* keep going */
  }
  process.on('uncaughtException', (err) => record('uncaughtException', `${err.message}\n${err.stack ?? ''}`));
  process.on('unhandledRejection', (reason) => record('unhandledRejection', reason instanceof Error ? `${reason.message}\n${reason.stack ?? ''}` : String(reason)));
  return {
    file,
    uncleanExit,
    record,
    markCleanExit: async () => {
      await appendFile(file, '').catch(() => undefined);
      await rm(marker, { force: true }).catch(() => undefined);
    },
  };
}
