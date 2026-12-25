// Quick tasks: a line typed into the home field becomes a task saved under its project, started by a press
// (main/quick-tasks.ts). Its row says what it waits for.

import type { TaskDraft } from './tasks.ts';

/** A saved task's second line: its state, with its agent's name. */
export function draftLine(draft: Pick<TaskDraft, 'error' | 'starting'>, agent: string): string {
  if ((draft.error ?? null) !== null) return `Could not start · ${draft.error}`;
  if (draft.starting) return `Starting · ${agent} · own worktree`;
  return `Waiting for you · ${agent}`;
}
