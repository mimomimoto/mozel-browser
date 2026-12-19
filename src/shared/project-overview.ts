// What a project's overview holds: what waits for the user (an approval, a question, a plan, a
// failure; never a merely unread answer), what is working (a lead and its sub-agents in one row),
// and the latest few. The same conversations the right sidebar lists and the Inbox counts: no Mozel
// helper asks, no quick chats.

import type { Bead, ThreadSummary } from './agent.ts';
import { isHelperTitle } from './mozel-ai.ts';
import { plainLines } from './notify-words.ts';
import { parentOf, type Task, type TaskStatus } from './tasks.ts';

/** Why the Inbox holds a conversation (components/inbox.ts `inboxKind`), or null. */
export type WaitKind = 'approval' | 'question' | 'plan' | 'failed' | 'done';

export interface OverviewFact {
  task: Task;
  bead: Bead;
  status: TaskStatus;
  thread: ThreadSummary | null;
}

export interface OverviewRow<F extends OverviewFact = OverviewFact> {
  fact: F;
  /** Its sub-agents at every level, and how many are working. */
  kids: number;
  kidsAtWork: number;
  /** It or one of its sub-agents has an unread answer (the Inbox's "Done"). */
  unread: boolean;
  /** For a waiting sub-agent: its lead. */
  lead: Task | null;
}

interface Overview<F extends OverviewFact = OverviewFact> {
  waiting: Array<OverviewRow<F>>;
  working: Array<OverviewRow<F>>;
  recent: Array<OverviewRow<F>>;
  /** Unread answers among the listed conversations; with `waiting`, the Inbox's count for this project. */
  unread: number;
}

/** How many of the latest show before "Show All". */
export const RECENT_SHOWN = 5;

const WAITS = new Set<WaitKind>(['approval', 'question', 'plan', 'failed']);

/** The overview of a project's conversations. `kindOf`: why the Inbox would hold a conversation. `listed`: whether the right sidebar lists it (a lead, or a sub-agent with its own row); an unlisted one is not shown here but still counts as a sub-agent of its lead. */
export function overviewOf<F extends OverviewFact>(facts: readonly F[], opts: { kindOf: (thread: ThreadSummary) => WaitKind | null; listed?: (threadId: string) => boolean }): Overview<F> {
  const helper = (fact: F): boolean => isHelperTitle(fact.task.title) || (fact.thread !== null && isHelperTitle(fact.thread.title));
  const mine = facts.filter((fact) => !helper(fact) && fact.task.quick !== true);
  const byThread = new Map<string, F>();
  for (const fact of mine) if (fact.task.threadId) byThread.set(fact.task.threadId, fact);
  /** A conversation's lead: its topmost ancestor in this project (itself for a lead). */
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
    // Without a conversation (a terminal's agent): its bead tells the state; a session that went quiet is not a question.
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
    // A waiting sub-agent gets its own row (the Inbox holds it as its own card).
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

/** Maximum characters on a row's line. */
const GLANCE_MAX = 90;

/** A row's one-line summary: plain text (no Markdown, fences or data), paths cut to their last segment. `last`: the last line that reads as words, else the first. */
export function glanceLine(text: string, last = false): string {
  const lines = plainLines(text);
  const line = (last ? lines.at(-1) : lines[0]) ?? '';
  const short = line
    .replace(/(?<=^|[\s(])(?:~|\.{1,2})?(?:\/[^\s/`'"()]+){2,}\/?/g, (path) => path.replace(/\/$/, '').split('/').pop() ?? path)
    .replace(/\s+/g, ' ')
    .trim();
  return short.length > GLANCE_MAX ? `${short.slice(0, GLANCE_MAX - 1).trimEnd()}…` : short;
}
