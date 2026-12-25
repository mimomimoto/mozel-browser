// A thread read anew from main (`agent:view`: after a gap in the events, after T3's older pages arrived, when the
// agent's catalog changed) holds new objects for every turn and entry, also for those that did not change. The
// transcript redraws a block when its entry is another object (components/conversation-transcript.ts), so every re-read
// redrew the whole transcript, moved what the reader was looking at and threw the old elements away at once. What is
// equal to the copy the page had is taken from that copy: an identical re-read redraws nothing.

import type { AgentThread } from '../../shared/agent.ts';
import { sameData } from '../../shared/same-data.ts';

/** `next`, with each turn and entry that equals the one of the same id in `before` replaced by that one. */
export function reuseUnchanged(before: AgentThread | null, next: AgentThread): AgentThread {
  if (!before) return next;
  const pick = <T extends { id: string }>(had: readonly T[], now: readonly T[]): T[] => {
    const byId = new Map(had.map((one) => [one.id, one]));
    return now.map((one) => {
      const old = byId.get(one.id);
      return old !== undefined && sameData(old, one) ? old : one;
    });
  };
  return { ...next, turns: pick(before.turns, next.turns), entries: pick(before.entries, next.entries) };
}
