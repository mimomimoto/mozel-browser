// Tells the windows of the conversations and the tasks: at once when a row changes, and at most every WORDS_MS when only
// the words of agents at work did. What the windows already have is not sent again: they draw from every list they get.

import type { ThreadSummary } from '../../shared/agent.ts';
import type { EventChannel, EventPayloads } from '../../shared/ipc.ts';
import { sameData } from '../../shared/same-data.ts';
import type { Task } from '../../shared/tasks.ts';
import { sameThreadRows } from '../../shared/thread-rows.ts';

/** How long words alone may wait. */
export const WORDS_MS = 300;

export class ListTeller {
  private readonly send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void;
  private threadsTold: ThreadSummary[] | null = null;
  /** The newest list while its words wait to be told. */
  private threadsWaiting: ThreadSummary[] | null = null;
  private timer: NodeJS.Timeout | null = null;
  private toldAt = 0;
  private tasksTold: Task[] | null = null;

  constructor(send: <K extends EventChannel>(channel: K, payload: EventPayloads[K]) => void) {
    this.send = send;
  }

  threads(list: ThreadSummary[]): void {
    const told = this.threadsTold;
    if (told === null || !sameThreadRows(told, list)) return this.tellThreads(list);
    if (sameData(told, list)) {
      this.threadsWaiting = null;
      return;
    }
    this.threadsWaiting = list;
    this.timer ??= setTimeout(
      () => {
        this.timer = null;
        if (this.threadsWaiting) this.tellThreads(this.threadsWaiting);
      },
      Math.max(0, this.toldAt + WORDS_MS - Date.now()),
    );
  }

  tasks(list: Task[]): void {
    if (this.tasksTold && sameData(this.tasksTold, list)) return;
    this.tasksTold = list;
    this.send('tasks:update', list);
  }

  private tellThreads(list: ThreadSummary[]): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.threadsWaiting = null;
    this.threadsTold = list;
    this.toldAt = Date.now();
    this.send('agents:update', list);
  }
}
