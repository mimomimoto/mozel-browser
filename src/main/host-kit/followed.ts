// Which of a host's conversations its link goes on following (main/t3/link.ts, main/orca/link.ts).

import type { AgentThread } from '../../shared/agent.ts';

interface Followed {
  thread: Pick<AgentThread, 'status'>;
  /** When a page last showed it. */
  viewedAt: number;
}

/**
 * The conversations to let go of, the longest unseen first, so that at most `max` at rest are followed. One at work or
 * asking does not count, nor one `kept` names: a lead with ten helpers would push out the conversation on screen.
 */
export function toLetGo(followed: Iterable<readonly [string, Followed]>, max: number, kept: (threadId: string) => boolean): string[] {
  const atRest = [...followed].filter(([threadId, one]) => (one.thread.status === 'idle' || one.thread.status === 'failed') && !kept(threadId));
  atRest.sort((a, b) => a[1].viewedAt - b[1].viewedAt);
  return atRest.slice(0, Math.max(0, atRest.length - max)).map(([threadId]) => threadId);
}
