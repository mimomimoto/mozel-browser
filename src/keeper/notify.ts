// What the keeper tells the user while no Mozel is connected (docs/decisions/0012-agent-keeper.md, section 4): a
// notification through Mozel's own notifier (`Mozel Alerts.app`, packaging/notifier), which opens Mozel at the
// conversation when it is pressed. At most once a run every 30 s, and six a minute in all. Never the command, a path,
// a file, the agent's words or anything it printed: the conversation's title (60 characters at most) and what
// happened.

import { execFile } from 'node:child_process';

export const NOTICE_RUN_GAP_MS = 30_000;
export const NOTICES_A_MINUTE = 6;
const TITLE_MAX = 60;

export type NoticeKind = 'permission' | 'question' | 'plan' | 'done' | 'failed';

export interface Notice {
  /** The line under "Mozel": the agent's name. */
  subtitle: string;
  body: string;
  thread: string;
}

/** The words of a notification, or null when nothing is said (a turn the user stopped). */
export function noticeWords(kind: NoticeKind, title: string, agent: string, thread: string): Notice {
  const chars = [...title.replace(/\s+/g, ' ').trim()];
  const name = `“${chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join('')}…` : chars.join('') || 'A conversation'}”`;
  const body =
    kind === 'permission'
      ? `${name} asks for your approval. Open Mozel to answer.`
      : kind === 'question'
        ? `${name} asks you something. Open Mozel to answer.`
        : kind === 'plan'
          ? `${name} has a plan for you. Open Mozel to answer.`
          : kind === 'done'
            ? `${name} finished.`
            : `${name} stopped: its turn failed.`;
  return { subtitle: agent.slice(0, 80) || 'Agent', body, thread };
}

/** Keeps to the limits: once a run every 30 s, six a minute in all. */
export class NoticeGate {
  private readonly lastOfRun = new Map<string, number>();
  private recent: number[] = [];

  allows(run: string, now: number): boolean {
    const last = this.lastOfRun.get(run);
    if (last !== undefined && now - last < NOTICE_RUN_GAP_MS) return false;
    this.recent = this.recent.filter((at) => now - at < 60_000);
    if (this.recent.length >= NOTICES_A_MINUTE) return false;
    this.lastOfRun.set(run, now);
    this.recent.push(now);
    return true;
  }
}

/**
 * Hands a notification to the notifier. An app bundle is opened by LaunchServices (`open -g -n -a`), so that macOS
 * knows it by its own name; a plain file (a test's stand-in) is run as it is. The words go in as arguments, never as
 * part of a script. `keeperDir` is where the notifier leaves the conversation to open when it is pressed.
 */
export function postNotice(notifier: string, notice: Notice, keeperDir: string, done: (ok: boolean) => void = () => undefined): void {
  const args = ['post', '--title', 'Mozel', '--subtitle', notice.subtitle, '--body', notice.body, '--thread', notice.thread, '--keeper', keeperDir];
  const [file, all] = notifier.endsWith('.app') ? ['/usr/bin/open', ['-g', '-n', '-a', notifier, '--args', ...args]] : [notifier, args];
  execFile(file, all, { timeout: 10_000, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env['HOME'] ?? '' } }, (error) => done(error === null));
}
