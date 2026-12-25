// How much of a long conversation is drawn (components/conversation-transcript.ts): its newest turns, and earlier ones
// once the reader scrolls up to them or something asks for one (a timeline's turn, a found word, a quoted answer, a
// helper's call). Each drawn turn holds its answers as elements; a conversation of a thousand turns drawn whole held
// hundreds of MB in the chrome page.

import type { AgentThread } from '../../shared/agent.ts';

/** Turns drawn at first, and added each time the reader comes to the top of what is drawn. */
export const TURNS_SHOWN = 40;

/** The index of the first turn drawn: the turn `first` names while it is one of them, else the newest `shown`. */
export function windowStart(turnIds: readonly string[], first: string | null, shown = TURNS_SHOWN): number {
  const newest = Math.max(0, turnIds.length - shown);
  if (first === null) return newest;
  const at = turnIds.indexOf(first);
  return at === -1 ? newest : Math.min(at, newest);
}

/** The first turn to draw so that `turnId` is drawn too; null when it is drawn already or is no turn of these. */
export function startFor(turnIds: readonly string[], start: number, turnId: string): string | null {
  const at = turnIds.indexOf(turnId);
  return at !== -1 && at < start ? turnIds[at]! : null;
}

/** The first turn to draw for `shown` more turns before `start`; null when every turn is drawn. */
export function earlierStart(turnIds: readonly string[], start: number, shown = TURNS_SHOWN): string | null {
  return start > 0 ? turnIds[Math.max(0, start - shown)]! : null;
}

/**
 * The oldest turn whose words (the user's or the agent's, a thought) hold `needle` (lower case), for Find: what Find can
 * find must be drawn. Null when none does.
 */
export function oldestMention(thread: Pick<AgentThread, 'turns' | 'entries'>, needle: string): string | null {
  if (needle === '') return null;
  const turns = new Set<string>();
  for (const entry of thread.entries) if ((entry.kind === 'user' || entry.kind === 'text' || entry.kind === 'thinking') && entry.text.toLowerCase().includes(needle)) turns.add(entry.turn);
  return thread.turns.find((turn) => turns.has(turn.id))?.id ?? null;
}
