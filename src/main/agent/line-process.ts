// A child program spoken to in lines of JSON over stdin and stdout: the transport of Claude Code's
// stream-json, Codex's app server and ACP.

import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';

interface LineProcessOptions {
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** Each parsed line of output. Lines that are not JSON are dropped. */
  onLine: (value: unknown) => void;
  /** The program exited: its code (null when a signal ended it) and the tail of its stderr. */
  onExit: (code: number | null, said: string) => void;
  /** Run at a lower priority, which its child processes inherit. */
  gentle?: boolean;
}

interface LineProcess {
  /** Writes a line that already ends with a line break. False when the program is gone. */
  write(line: string): boolean;
  /** Ends the program and everything it started. */
  kill(): void;
  readonly alive: boolean;
  /** Its process id while it runs; the processes it leaves running are found under it. */
  readonly pid: number | null;
}

const STDERR_KEPT = 4_000;
/** The niceness of a `gentle` program. */
export const GENTLE_PRIORITY = 10;
/** A program that ignores SIGTERM gets SIGKILL after this. */
const KILL_AFTER_MS = 3_000;

export function startLineProcess(options: LineProcessOptions): LineProcess {
  let child: ChildProcess;
  let alive = true;
  let said = '';
  let buffer = '';
  let done = false;
  const finish = (code: number | null): void => {
    if (done) return;
    done = true;
    alive = false;
    options.onExit(code, said.trim());
  };
  try {
    // Its own process group, so that ending it also ends the tools and servers it started.
    child = spawn(options.program, options.args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    // Builds, tests and servers it runs inherit the lower priority, so pages and typing stay responsive.
    if (options.gentle && child.pid !== undefined) {
      try {
        os.setPriority(child.pid, GENTLE_PRIORITY);
      } catch {
        /* not permitted: run at normal priority */
      }
    }
  } catch (error) {
    alive = false;
    queueMicrotask(() => options.onExit(null, error instanceof Error ? error.message : String(error)));
    return { write: () => false, kill: () => undefined, alive: false, pid: null };
  }
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim() === '') continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        continue; // a shell banner or warning, not the protocol
      }
      try {
        options.onLine(value);
      } catch (error) {
        console.warn('[agent] a line could not be handled:', error);
      }
    }
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    said = (said + chunk).slice(-STDERR_KEPT);
  });
  child.stdin?.on('error', () => undefined); // the program exited during a write
  child.on('error', (error) => {
    said = `${said}\n${error.message}`.slice(-STDERR_KEPT);
    finish(null);
  });
  child.on('exit', (code) => finish(code));

  const signal = (name: NodeJS.Signals): void => {
    if (child.pid === undefined) return;
    try {
      if (process.platform === 'win32') child.kill(name);
      else process.kill(-child.pid, name);
    } catch {
      /* gone already */
    }
  };
  return {
    write(line: string): boolean {
      if (!alive || !child.stdin || child.stdin.destroyed) return false;
      return child.stdin.write(line) || true;
    },
    kill(): void {
      if (!alive) return;
      alive = false;
      try {
        child.stdin?.end();
      } catch {
        /* closed already */
      }
      signal('SIGTERM');
      setTimeout(() => {
        if (!done) signal('SIGKILL');
      }, KILL_AFTER_MS).unref();
    },
    get alive(): boolean {
      return alive;
    },
    get pid(): number | null {
      return alive ? (child.pid ?? null) : null;
    },
  };
}
