// The environment an agent program is started in. A terminal session gets the user's own
// environment by being their login shell; a program Mozel starts directly (an agent spoken to
// over its protocol) would get the app's, which for an app opened from the Dock has neither the
// user's PATH nor what their shell profile exports. So the user's shell is asked once what its
// environment is, as editors do, and agent programs are started with that.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MARK = '__MOZEL_ENV__';
/** A shell profile that hangs must not keep an agent from starting. */
const ASK_TIMEOUT_MS = 8_000;

let asked: Promise<Record<string, string>> | null = null;

function ownEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  return env;
}

/** Where programs are usually installed, for when the shell could not be asked. */
function usualPlaces(): string[] {
  const home = os.homedir();
  return ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local', 'bin'), path.join(home, 'bin'), path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.cargo', 'bin')];
}

function askShell(): Promise<Record<string, string>> {
  const own = ownEnvironment();
  const widened = (env: Record<string, string>): Record<string, string> => {
    const dirs = (env['PATH'] ?? '').split(path.delimiter).filter(Boolean);
    for (const dir of usualPlaces()) if (!dirs.includes(dir)) dirs.push(dir);
    return { ...env, PATH: dirs.join(path.delimiter) };
  };
  if (process.platform === 'win32') return Promise.resolve(own);
  const shell = process.env['SHELL'] || '/bin/zsh';
  return new Promise((resolve) => {
    // Interactive and login, so that what a profile and an rc file export is there; what they
    // print before and after is cut off at the marks. `env -0`: values may hold line breaks.
    execFile(shell, ['-ilc', `printf '%s' '${MARK}'; env -0; printf '%s' '${MARK}'`], { encoding: 'utf8', timeout: ASK_TIMEOUT_MS, maxBuffer: 4_000_000, env: { ...own, MOZEL_RESOLVING_ENVIRONMENT: '1' } }, (error, stdout) => {
      const from = stdout.indexOf(MARK);
      const to = stdout.lastIndexOf(MARK);
      if (error || from === -1 || to <= from) return resolve(widened(own));
      const env: Record<string, string> = {};
      for (const pair of stdout.slice(from + MARK.length, to).split('\0')) {
        const at = pair.indexOf('=');
        if (at > 0) env[pair.slice(0, at)] = pair.slice(at + 1);
      }
      delete env['MOZEL_RESOLVING_ENVIRONMENT'];
      resolve(widened(Object.keys(env).length > 0 ? env : own));
    });
  });
}

/** The user's shell environment, asked once for the life of the app. */
export function shellEnvironment(): Promise<Record<string, string>> {
  asked ??= askShell();
  return asked;
}

/**
 * The environment agents are started in: the user's shell's. With `MOZEL_AGENT_ENV=inherit` the
 * app's own is taken as it is and no shell is asked (tests: a profile that takes seconds to
 * load, or prints, must not decide what a test sees).
 */
export function agentEnvironment(): Promise<Record<string, string>> {
  return process.env['MOZEL_AGENT_ENV'] === 'inherit' ? Promise.resolve(ownEnvironment()) : shellEnvironment();
}

/** The file a command name stands for on the PATH agents are started with; a path is taken as it is. Null when there is none. */
export async function findProgram(command: string): Promise<string | null> {
  if (command.trim() === '') return null;
  if (command.includes('/') || command.includes(path.sep)) return existsSync(command) ? command : null;
  const env = await agentEnvironment();
  const names = process.platform === 'win32' ? [command, `${command}.cmd`, `${command}.exe`] : [command];
  for (const dir of (env['PATH'] ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}
