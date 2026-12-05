// A turn whose program stopped while it ran, and what the agent is told of it.
//
// A conversation goes on in its session after Mozel closed or crashed, or after its program ended in the middle of a
// turn: the session goes on, the call that was under way does not. So the agent's first message afterwards carries a
// short note of Mozel's own, read from Mozel's record of the conversation: how the turn ended, its last tool call, and
// whether that call had finished. The agent then looks before it does the same thing twice.

import type { AgentThread, AgentTurn, ToolEntry } from './agent.ts';

/** The longest a call's title is told in the note: the beginning of a long command says what it was. */
const TITLE_MAX = 300;

/**
 * The conversation's last turn, when its program stopped while it ran: Mozel closed or crashed then (`closed`), or the
 * program went by itself or was ended by Mozel (`cut`). Null when the last turn ended as turns end, or there is none.
 */
export function cutTurn(thread: Pick<AgentThread, 'turns'>): AgentTurn | null {
  const last = thread.turns.at(-1);
  if (!last || last.status === 'running' || last.status === 'completed') return null;
  return last.closed === true || last.cut === true ? last : null;
}

/** The last tool call of a turn (a helper agent's too: it is what ran last). */
function lastCall(thread: Pick<AgentThread, 'entries'>, turn: AgentTurn): ToolEntry | null {
  for (let at = thread.entries.length - 1; at >= 0; at -= 1) {
    const entry = thread.entries[at]!;
    if (entry.turn === turn.id && entry.kind === 'tool') return entry;
  }
  return null;
}

/** A call's title on one line, cut to its beginning, in a code span its own backticks cannot end. */
function quoted(title: string): string {
  const one = title.replace(/\s+/g, ' ').trim();
  const cut = one.length > TITLE_MAX ? `${one.slice(0, TITLE_MAX)}…` : one;
  const ticks = '`'.repeat(Math.max(0, ...[...cut.matchAll(/`+/g)].map((run) => run[0].length)) + 1);
  const pad = cut.startsWith('`') || cut.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${cut}${pad}${ticks}`.replace(/<\/mozel-note/gi, '<\\/mozel-note');
}

/**
 * Whether a call had finished when its turn was cut off. A call still running then is closed with the turn's own end
 * (`reduceThread`'s turn-ended, `restThread`), as failed: the same moment is how it is told from one that failed by
 * itself before.
 */
export function callState(call: ToolEntry, turn: AgentTurn): 'unfinished' | 'done' | 'failed' | 'denied' {
  if (call.status === 'running') return 'unfinished';
  if (call.status === 'failed' && call.endedAt !== null && call.endedAt === turn.endedAt) return 'unfinished';
  return call.status === 'done' ? 'done' : call.status === 'denied' ? 'denied' : 'failed';
}

/**
 * Mozel's note for the first message after a cut-off turn: how the turn ended, its last tool call and whether that had
 * finished, and what to do about it. Fenced and marked as Mozel's, not the user's. Short and only what the record says.
 */
export function cutNote(thread: Pick<AgentThread, 'entries'>, turn: AgentTurn): string {
  const how = turn.closed === true ? 'Mozel closed while it ran' : 'your program ended while it ran';
  const call = lastCall(thread, turn);
  const lines = ['<mozel-note>', 'This note is from Mozel, not from the user.', `Your last turn was cut off: ${how}.`];
  if (!call) {
    lines.push('It had made no tool call.');
  } else {
    const what = `${call.name || 'a tool'}${call.title.trim() !== '' ? `: ${quoted(call.title)}` : ''}`;
    const state = callState(call, turn);
    const said =
      state === 'unfinished'
        ? 'It had not finished when the turn was cut off, so whether it took effect is not known.'
        : state === 'done'
          ? `It had finished${call.exitCode !== null ? ` (exit code ${call.exitCode})` : ''}.`
          : state === 'denied'
            ? 'It was refused.'
            : `It had failed${call.exitCode !== null ? ` (exit code ${call.exitCode})` : ''}.`;
    lines.push(`Its last tool call was ${what}. ${said}`, 'Check the state it left (files, git, running processes) before you do it again.');
  }
  lines.push('</mozel-note>');
  return lines.join('\n');
}
