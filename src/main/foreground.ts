// What holds a terminal right now: the shell waiting at its prompt, or a job in the foreground.
// Asked through ps (macOS, Linux): the shell's process group against the terminal's foreground
// process group, then the command line of that group's leader. Two short ps runs, only when a
// session goes quiet or its agent's hooks report; nothing is kept beyond the answer.

import { execFile } from 'node:child_process';

function run(file: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 2_000, maxBuffer: 64 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

/**
 * The command line of the job in the foreground of the terminal whose shell is `shellPid`.
 * '' when the shell itself is in the foreground (it waits at its prompt); null when it cannot be
 * told (Windows, the process is gone, ps failed).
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

/** The pid of the shell inside a session of Mozel's tmux server (the PTY itself only runs the tmux client). */
export async function tmuxPanePid(tmux: string, sessionName: string): Promise<number | null> {
  const out = await run(tmux, ['-L', 'mozel', 'display-message', '-p', '-t', `=${sessionName}:`, '#{pane_pid}']);
  const pid = Number((out ?? '').trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}
