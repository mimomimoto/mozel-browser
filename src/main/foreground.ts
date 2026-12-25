// What holds a terminal now: the shell waiting at its prompt, or a foreground job. Asked through ps (macOS, Linux): the
// shell's process group against the terminal's foreground process group, then the command line of that group's leader.
// Two short ps runs, only when a session goes quiet or its agent's hooks report.

import { execFile } from 'node:child_process';
import { readlink } from 'node:fs/promises';
import { tmuxServer } from './tmux-server.ts';

function run(file: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 2_000, maxBuffer: 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

/**
 * The command line of the foreground job in the terminal whose shell is `shellPid`. '' when the shell itself is in the
 * foreground (at its prompt); null when it cannot be told (Windows, the process is gone, ps failed).
 */
export async function foregroundCommand(shellPid: number): Promise<string | null> {
  if (process.platform === 'win32' || !Number.isInteger(shellPid) || shellPid <= 0) return null;
  const ids = await run('ps', ['-o', 'pgid=,tpgid=', '-p', String(shellPid)]);
  const [pgid, tpgid] = (ids ?? '').trim().split(/\s+/).map(Number);
  if (pgid === undefined || tpgid === undefined || !Number.isInteger(pgid) || !Number.isInteger(tpgid) || tpgid <= 0) return null;
  if (pgid === tpgid) return '';
  const args = await run('ps', ['-o', 'args=', '-p', String(tpgid)]);
  const line = (args ?? '').split('\n')[0]?.trim() ?? '';
  // The leader may have exited while its job goes on: something runs, but it cannot be named.
  return line === '' ? null : line;
}

/** The processes that started another which still runs (a shell: a program in its terminal, or one it put behind); null when that cannot be told. */
export async function parentProcesses(): Promise<Set<number> | null> {
  const out = await run('ps', ['-axo', 'ppid=']);
  return out === null ? null : new Set(out.split('\n').map(Number));
}

/** The folder a process works in; null when it cannot be told (Windows, the process is gone). */
export async function folderOfProcess(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === 'linux') return readlink(`/proc/${pid}/cwd`).catch(() => null);
  if (process.platform !== 'darwin') return null;
  const out = await run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']);
  return /^n(\/.*)$/m.exec(out ?? '')?.[1] ?? null;
}

/** The folder of a session of Mozel's tmux server, as tmux knows it. */
export async function tmuxPaneFolder(tmux: string, sessionName: string): Promise<string | null> {
  const out = await run(tmux, [...tmuxServer(), 'display-message', '-p', '-t', `=${sessionName}:`, '#{pane_current_path}']);
  return /^(\/.*)$/m.exec(out ?? '')?.[1] ?? null;
}

/** The pid of the shell inside a session of Mozel's tmux server (the PTY itself only runs the tmux client). */
export async function tmuxPanePid(tmux: string, sessionName: string): Promise<number | null> {
  const out = await run(tmux, [...tmuxServer(), 'display-message', '-p', '-t', `=${sessionName}:`, '#{pane_pid}']);
  const pid = Number((out ?? '').trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}
