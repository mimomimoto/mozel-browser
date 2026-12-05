// What a session is doing, in words, and the tone of its status mark. Shared by the Sessions page
// and the reply strip so both say the same thing. Also the rule for "an AI has answered", which is
// what brings the reply strip up.

import type { PtySessionInfo } from './ipc.ts';

export interface SessionStatus {
  text: string;
  tone: 'attention' | 'running' | 'idle' | 'exited';
}

/** Hook state (Claude Code) wins over output activity; `attention` is the renderer's "went quiet while out of view". */
export function sessionStatus(session: Pick<PtySessionInfo, 'status' | 'exitCode' | 'agent'>, attention: boolean): SessionStatus {
  if (session.status === 'exited') return { text: `ended${session.exitCode === null ? '' : ` · exit ${session.exitCode}`}`, tone: 'exited' };
  const agent = session.agent;
  if (agent) {
    if (agent.phase === 'tool') return { text: `${agent.tool ?? 'tool'}${agent.detail ? ` · ${agent.detail}` : ''}`, tone: 'running' };
    if (agent.phase === 'thinking') return { text: 'thinking', tone: 'running' };
    if (agent.phase === 'waiting') return { text: `waiting for you${agent.detail && agent.detail !== 'Session started' ? ` · ${agent.detail}` : ''}`, tone: 'attention' };
    return { text: 'session ended', tone: 'idle' };
  }
  return attention ? { text: 'waiting for you', tone: 'attention' } : { text: session.status, tone: session.status };
}

/** Without hooks, output that went quiet after a shorter streak is an echo or a redraw, not an answer. */
export const ANSWER_MIN_MS = 1_000;

type Answering = Pick<PtySessionInfo, 'status' | 'agent' | 'ai' | 'lastOutputAt' | 'runningSince'>;

/**
 * True when an AI has just answered or asks something: an AI CLI holds the session's terminal
 * (`ai`, see shared/ai-cli.ts) and either its hooks report that it stopped working, or, without
 * hooks, its output went quiet after a real streak. A shell back at its prompt never has.
 * Without hooks this is also true when the program has only just started: the strip then looks
 * at the screen, and a fresh one has nothing to quote (shared/excerpt.ts).
 */
export function answered(before: Answering | undefined, session: Answering): boolean {
  if (session.status === 'exited' || session.ai === null) return false;
  if (session.agent) {
    const was = before?.agent?.phase;
    return session.agent.phase === 'waiting' && (was === 'thinking' || was === 'tool');
  }
  return before?.status === 'running' && session.status === 'idle' && session.lastOutputAt - session.runningSince >= ANSWER_MIN_MS;
}

/**
 * A session without hooks has finished something out of view and gets its mark: it ran and went
 * quiet. A plain shell that was never given a line has only printed its prompt: a new terminal
 * left alone in another space must not read as "waiting for you".
 */
export function finishedWork(before: Pick<PtySessionInfo, 'status'> | undefined, session: Pick<PtySessionInfo, 'status' | 'ai' | 'lastSubmitAt'>): boolean {
  if (before?.status !== 'running' || session.status !== 'idle') return false;
  return session.ai !== null || session.lastSubmitAt > 0;
}

/**
 * An AI's terminal has just gone quiet, whatever that means: not necessarily an answer (it may
 * have only started, or its hooks say it is still at work), but it may be showing a menu.
 */
export function wentQuiet(before: Answering | undefined, session: Answering): boolean {
  return session.ai !== null && before?.status === 'running' && session.status === 'idle';
}

/**
 * The strip's word for what happened: "asks" when a menu is up (the question itself stands next
 * to it); what the hooks say it wants otherwise; "replied" when it has news; nothing when the
 * user called the strip for an AI that simply waits, or that has only just started.
 */
export function replyHeadline(session: Pick<PtySessionInfo, 'agent'>, news: boolean, menu: boolean): string {
  if (menu) return 'asks';
  const detail = session.agent?.phase === 'waiting' ? session.agent.detail : null;
  if (detail === 'Session started') return '';
  return detail || (news ? 'replied' : '');
}

/**
 * An AI that could take a reply right now: it holds the terminal and is not at work. A quiet
 * terminal counts whatever the hooks said last: these programs animate while they work, and
 * hooks do not report everything (after a declined permission Claude Code waits without a word
 * to its hooks).
 */
export function awaitsReply(session: Pick<PtySessionInfo, 'status' | 'agent' | 'ai'>): boolean {
  if (session.ai === null || session.status === 'exited') return false;
  return session.status === 'idle' || session.agent?.phase === 'waiting';
}
