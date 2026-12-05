// "Command finished". Not while the user looks at the terminal: there the prompt coming back says it. Told only when it
// helps: a command that ran at least COMMAND_NOTICE_MS ended while its terminal was out of sight (another tab in front,
// Mozel not the app in front, its window minimised). Going quiet after a burst of output is not enough: typing at the
// prompt, a program that draws (an AI's spinner) and a dev server's burst of lines do that too.
//
// Pure: main's notifier (main/notify.ts) asks it, the unit tests too.

import type { PtySessionInfo } from './ipc.ts';

/** A command must have run this long to be worth a notice when it ends out of sight. */
export const COMMAND_NOTICE_MS = 20_000;

type Seen = Pick<PtySessionInfo, 'status' | 'atPrompt' | 'lastSubmitAt' | 'lastOutputAt'>;

/**
 * A command the session was given has ended: it went quiet with the shell back at its prompt, and a line was sent to it
 * since the last such moment (`counted`, the `lastSubmitAt` already looked at). Its length is from that line to its last
 * output. Null when nothing ended: it still runs (a program holds the terminal), the user only typed at the prompt
 * (nothing sent), or what holds the terminal is not known.
 */
export function commandEnded(before: Pick<PtySessionInfo, 'status'> | undefined, session: Seen, counted: number): { ms: number; submitted: number } | null {
  if (before?.status !== 'running' || session.status !== 'idle') return null;
  if (session.atPrompt !== true || session.lastSubmitAt <= 0 || session.lastSubmitAt <= counted) return null;
  return { ms: Math.max(0, session.lastOutputAt - session.lastSubmitAt), submitted: session.lastSubmitAt };
}

/** Whether an ended command is told: long enough, and its terminal out of sight. */
export function tellsCommandEnd(ended: { ms: number } | null, inView: boolean, minMs = COMMAND_NOTICE_MS): boolean {
  return ended !== null && ended.ms >= minMs && !inView;
}
