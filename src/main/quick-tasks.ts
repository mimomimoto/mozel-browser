// A saved task, started only by the user: it leaves the list once its task is created, or shows the failure reason on
// its row. A started task gets exactly the permissions of one started from the desk: its preset's, never more.

import type { TaskDraft } from '../shared/tasks.ts';
import type { Drafts } from './drafts.ts';

interface Deps {
  drafts: Drafts;
  /** Creates the task a saved one stands for, in the background. Throws with the reason when it cannot. */
  start: (draft: TaskDraft) => Promise<void>;
}

export class DraftStarter {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  /** Starts one saved task now on the user's action: it leaves the list once its task is created, or shows why not. */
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
