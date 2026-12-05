// A task kept for later, started only by the user's press: it leaves the list when its task is made, or keeps the reason
// on its row. What a started task may do is exactly what one started from the desk may: its preset's own leave, never
// more.

import type { TaskDraft } from '../shared/tasks.ts';
import type { Drafts } from './drafts.ts';

interface Deps {
  drafts: Drafts;
  /** Makes the task a kept one stands for, behind what is in front. Throws with the reason when it cannot. */
  start: (draft: TaskDraft) => Promise<void>;
}

export class DraftStarter {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  /** Starts one kept task now, by the user's press: it leaves the list when its task is made, or says why not. */
  async startOne(id: string): Promise<void> {
    const draft = this.deps.drafts.get(id);
    if (!draft || draft.starting) return;
    this.deps.drafts.setStarting(id, true);
    try {
      await this.deps.start(draft);
      this.deps.drafts.remove(id);
    } catch (error) {
      this.deps.drafts.fail(id, error instanceof Error ? error.message.replace(/^Error: /, '') : String(error));
    } finally {
      this.deps.drafts.setStarting(id, false);
    }
  }
}
