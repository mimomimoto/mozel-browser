// What a project's overview holds. A glance, not a second list of the right sidebar: what waits for the user (an
// approval, a question, a plan, a failure; never an answer that was merely not read yet), what is at work (a lead and
// its sub-agents one row), and the latest few. The same conversations the right sidebar lists and the Inbox counts: no
// helper ask of Mozel's, no quick chat, nothing the sidebar does not list.

import type { Bead, ThreadSummary } from './agent.ts';
import { isHelperTitle } from './mozel-ai.ts';
import { plainLines } from './notify-words.ts';
import { parentOf, type Task, type TaskStatus } from './tasks.ts';

/** What the Inbox holds a conversation for (components/inbox.ts `inboxKind`), or null. */
export type WaitKind = 'approval' | 'question' | 'plan' | 'failed' | 'done';

export interface OverviewFact {
  task: Task;
  bead: Bead;
  status: TaskStatus;
  thread: ThreadSummary | null;
}

export interface OverviewRow<F extends OverviewFact = OverviewFact> {
  fact: F;
  /** Its sub-agents (every level below it), and how many of them work now. */
  kids: number;
  kidsAtWork: number;
  /** It, or one of its sub-agents, has an answer nobody has read (the Inbox's "Done"). */
  unread: boolean;
  /** For a sub-agent that waits: the lead it belongs to. */
  lead: Task | null;
}

export interface Overview<F extends OverviewFact = OverviewFact> {
  waiting: Array<OverviewRow<F>>;
  working: Array<OverviewRow<F>>;
  recent: Array<OverviewRow<F>>;
  /** Answers nobody has read among the conversations listed: with `waiting`, what the Inbox counts for this project. */
  unread: number;
}

/** How many of the latest stand in sight before "Show All". */
export const RECENT_SHOWN = 5;

const WAITS = new Set<WaitKind>(['approval', 'question', 'plan', 'failed']);

/**
 * The overview of a project's conversations. `kindOf`: what the Inbox would hold a conversation for. `listed`: whether
 * the right sidebar lists a conversation (a lead, or a sub-agent with a row of its own); a conversation it does not list
 * stands nowhere here either, but still counts as a sub-agent of its lead.
 */
export function overviewOf<F extends OverviewFact>(facts: readonly F[], opts: { kindOf: (thread: ThreadSummary) => WaitKind | null; listed?: (threadId: string) => boolean }): Overview<F> {
  const helper = (fact: F): boolean => isHelperTitle(fact.task.title) || (fact.thread !== null && isHelperTitle(fact.thread.title));
  const mine = facts.filter((fact) => !helper(fact) && fact.task.quick !== true);
  const byThread = new Map<string, F>();
  for (const fact of mine) if (fact.task.threadId) byThread.set(fact.task.threadId, fact);
  /** The lead a conversation belongs to: the top of its parents that stand in this project (itself for a lead). */
  const topOf = (fact: F): F => {
    let at = fact;
    const seen = new Set<string>();
    for (;;) {
      const parent = parentOf(at.task);
      const up = parent !== null ? byThread.get(parent) : undefined;
      if (!up || seen.has(up.task.id)) return at;
      seen.add(up.task.id);
      at = up;
    }
  };
  const shown = (fact: F): boolean => !fact.task.threadId || !opts.listed || opts.listed(fact.task.threadId);
  const kindOf = (fact: F): WaitKind | null => {
    if (fact.thread) return opts.kindOf(fact.thread);
    // Without a conversation (a terminal's agent): its bead says it; a session that went quiet is no question.
    if (fact.bead === 'failed') return 'failed';
    if (fact.bead === 'waits') return fact.status.text === 'answered' ? 'done' : 'question';
    return null;
  };
  const groups = new Map<string, { lead: F; members: F[] }>();
  for (const fact of mine) {
    const top = topOf(fact);
    const group = groups.get(top.task.id) ?? { lead: top, members: [] };
    if (top !== fact) group.members.push(fact);
    groups.set(top.task.id, group);
  }
  const waiting: Array<OverviewRow<F>> = [];
  const working: Array<OverviewRow<F>> = [];
  const recent: Array<OverviewRow<F>> = [];
  let unread = 0;
  for (const fact of mine) if (shown(fact) && kindOf(fact) === 'done') unread += 1;
  for (const { lead, members } of groups.values()) {
    const kids = members.length;
    const kidsAtWork = members.filter((one) => one.bead === 'works').length;
    const anyUnread = [lead, ...members].some((one) => shown(one) && kindOf(one) === 'done');
    const row = (fact: F, of: Task | null = null): OverviewRow<F> => ({ fact, kids: of ? 0 : kids, kidsAtWork: of ? 0 : kidsAtWork, unread: of ? false : anyUnread, lead: of });
    // A sub-agent that waits for the user is a row of its own there (the Inbox holds it as a card of its own).
    for (const one of members) if (shown(one) && WAITS.has(kindOf(one) as WaitKind)) waiting.push(row(one, lead.task));
    const leadKind = kindOf(lead);
    if (!shown(lead)) continue;
    if (leadKind !== null && WAITS.has(leadKind)) waiting.push(row(lead));
    else if (lead.bead === 'works' || kidsAtWork > 0) working.push(row(lead));
    else recent.push(row(lead));
  }
  const when = (row: OverviewRow<F>): number => row.fact.thread?.askAt ?? row.fact.thread?.updatedAt ?? row.fact.task.createdAt;
  const newest = (a: OverviewRow<F>, b: OverviewRow<F>): number => when(b) - when(a);
  return { waiting: waiting.sort(newest), working: working.sort(newest), recent: recent.sort(newest), unread };
}

/** At most this many characters on a row's line. */
const GLANCE_MAX = 90;

/**
 * A row's line at a glance: plain words (no Markdown marks, fences or data), a path cut to its last part, one line.
 * `last`: the last line that reads as words (an answer ends with what it says last), else the first.
 */
export function glanceLine(text: string, last = false): string {
  const lines = plainLines(text);
  const line = (last ? lines.at(-1) : lines[0]) ?? '';
  const short = line
    .replace(/(?<=^|[\s(])(?:~|\.{1,2})?(?:\/[^\s/`'"()]+){2,}\/?/g, (path) => path.replace(/\/$/, '').split('/').pop() ?? path)
    .replace(/\s+/g, ' ')
    .trim();
  return short.length > GLANCE_MAX ? `${short.slice(0, GLANCE_MAX - 1).trimEnd()}…` : short;
}
