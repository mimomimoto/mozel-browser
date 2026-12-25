// What of a conversation's summary its row in the window shows. An agent at work changes its summary with every few
// words it writes, several times a second; its row says only that it works. Main waits a moment before it tells the
// window of such a change (main/app/list-teller.ts), and the sidebars draw nothing for it (renderer/lib/list-facts.ts).

import type { ThreadSummary } from './agent.ts';
import { sameData } from './same-data.ts';

/** Of a conversation at work, what changes with its words: no row shows it until it rests. */
const WHILE_WORKING: ReadonlySet<string> = new Set(['lastSaid', 'doing', 'statusText', 'updatedAt']);

const working = (thread: ThreadSummary): boolean => thread.status === 'working' || thread.status === 'starting';

/** Whether two lists of conversations are the same rows: equal but for the words of those at work. */
export function sameThreadRows(before: readonly ThreadSummary[], now: readonly ThreadSummary[]): boolean {
  if (before === now) return true;
  if (before.length !== now.length) return false;
  return now.every((thread, i) => {
    const was = before[i]!;
    return thread === was || sameData(was, thread, working(thread) && working(was) ? (key) => WHILE_WORKING.has(key) : undefined);
  });
}
