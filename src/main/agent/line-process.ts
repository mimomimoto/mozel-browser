// A program spoken to in lines of JSON over its input and output: what every agent protocol
// Mozel speaks rides on (Claude Code's stream-json, Codex's app server, ACP).

import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';

export interface LineProcessOptions {
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** One line of the program's output, parsed. Lines that are not JSON are not passed on. */
  onLine: (value: unknown) => void;
  /** The program has gone: its exit code (null when a signal ended it) and the end of what it wrote to its error output. */
  onExit: (code: number | null, said: string) => void;
  /** It gives way to the browser: a lower priority, which what it starts inherits. */
  gentle?: boolean;
}

export interface LineProcess {
  /** Writes a line (it ends with a line break already). False when the program is gone. */
  write(line: string): boolean;
  /** Ends the program and whatever it started. */
  kill(): void;
  readonly alive: boolean;
  /** Its process while it runs: what it leaves running is found under it. */
  readonly pid: number | null;
}

const STDERR_KEPT = 4_000;
/** The niceness of an agent's program when it is to give way. */
export const GENTLE_PRIORITY = 10;
/** A program that does not go when asked is ended after this. */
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
    // A process group of its own, so that ending it reaches the tools and servers it started.
    child = spawn(options.program, options.args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    // Below the browser: what the program runs (builds, tests, servers) inherits it, and pages and typing stay quick.
    if (options.gentle && child.pid !== undefined) {
      try {
        os.setPriority(child.pid, GENTLE_PRIORITY);
      } catch {
        // Not allowed here: it runs as it is.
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
        continue; // a banner, a warning of the shell: not the protocol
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
  child.stdin?.on('error', () => undefined); // a program that went while it was written to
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
