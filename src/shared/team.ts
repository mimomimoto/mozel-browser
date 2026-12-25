// A lead's team: its agents talking to each other, and the record of who told whom what (instruction
// routes and shared messages, shown as a simple chat). Messages are addressed, one per receiver,
// delivered by waking an idle receiver or after its running turn, never interrupting a tool call.
// They carry a fixed header marking them as another agent's words that approve nothing, and are
// capped per turn, per pair, per team, and per run of messages without the user. One record serves
// the routes on the score and the team's chat. Pure: main keeps the record (main/team-log.ts) and
// sends the messages; the renderer draws them.

/**
 * A team record note's kind: a lead gave a child its task (`ask`, read from the task itself), told it
 * more (`tell`); a child's turn ended and its lead was told (`report`); a child spoke to a teammate
 * (`peer`); the user spoke in the team's chat (`user`), or let paused agents continue (`resume`).
 */
export type TeamKind = 'ask' | 'tell' | 'report' | 'peer' | 'user' | 'resume';

export interface TeamNote {
  id: string;
  at: number;
  /** The team lead's conversation. */
  lead: string;
  /** The sender's conversation, or `user`. */
  from: string;
  /** The receivers' conversations (none for `resume`). */
  to: string[];
  kind: TeamKind;
  text: string;
}

export const TEAM_USER = 'user';
export const NOTE_TEXT_MAX = 2000;
/** Maximum messages among a team's agents per hour: the budget the team's chat shows. */
export const TEAM_PER_HOUR = 40;
/** Consecutive agent messages without a word from the user, after which the agents are paused. */
export const HOPS_MAX = 8;
const HOUR_MS = 60 * 60_000;
/** Maximum notes kept per team. */
export const TEAM_NOTES_MAX = 400;

const KINDS: readonly TeamKind[] = ['ask', 'tell', 'report', 'peer', 'user', 'resume'];
const ID = /^[A-Za-z0-9-]{1,64}$/;

/** A team's state: its agents' messages this hour, and whether too many in a row without the user pause them. */
export function teamStanding(notes: readonly TeamNote[], now: number): { thisHour: number; paused: boolean } {
  const thisHour = notes.filter((note) => note.kind === 'peer' && now - note.at < HOUR_MS).reduce((sum, note) => sum + note.to.length, 0);
  let hops = 0;
  for (const note of [...notes].sort((a, b) => a.at - b.at)) {
    if (note.kind === 'user' || note.kind === 'resume') hops = 0;
    else if (note.kind === 'peer') hops += note.to.length;
  }
  return { thisHour, paused: hops >= HOPS_MAX };
}

/** A stored note, validated, or null. */
export function noteFrom(raw: unknown): TeamNote | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r['id'] === 'string' && ID.test(r['id']) ? r['id'] : null;
  const lead = typeof r['lead'] === 'string' && ID.test(r['lead']) ? r['lead'] : null;
  const from = typeof r['from'] === 'string' && (r['from'] === TEAM_USER || ID.test(r['from'])) ? r['from'] : null;
  const kind = KINDS.includes(r['kind'] as TeamKind) ? (r['kind'] as TeamKind) : null;
  const at = typeof r['at'] === 'number' && Number.isFinite(r['at']) && r['at'] > 0 ? r['at'] : null;
  if (!id || !lead || !from || !kind || at === null) return null;
  const to = Array.isArray(r['to']) ? r['to'].filter((one): one is string => typeof one === 'string' && ID.test(one)).slice(0, 32) : [];
  const text = typeof r['text'] === 'string' ? r['text'].slice(0, NOTE_TEXT_MAX) : '';
  return { id, at, lead, from, to, kind, text };
}

/** A record line for a note's text: its first lines, cut at a word. */
export function noteLine(text: string, max = 160): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : `${one.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}
