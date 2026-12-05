// A conversation kept as a page is (a favorite's tile, a bookmark's row): drawn by its ball, in the state it is in now,
// as its tab draws it; a conversation without a task by the agent's tile.

import { figureOf } from '../../shared/tasks.ts';
import { agentBall, ballState } from './pixel-ball.ts';
import { toneOf } from './team-hue.ts';
import { kindTile } from './kind-icon.ts';
import { taskStateIn, type UiState } from '../store.ts';

export function conversationMark(threadId: string, state: Pick<UiState, 'tasks' | 'sessions' | 'threads' | 'attention' | 'taskChanges'>, size: number): HTMLElement {
  const task = state.tasks.find((one) => one.threadId === threadId);
  if (!task) return kindTile('agent', size);
  const { level } = figureOf(task, state.tasks);
  const { bead } = taskStateIn(state, task);
  return agentBall({ level, tone: toneOf(state, task), state: ballState(bead), size, key: task.id, mark: bead });
}

/** What a kept conversation said last, in a line: the detail under its name ('' while it is not known). */
export function conversationLine(threadId: string, state: Pick<UiState, 'threads'>): string {
  return state.threads.find((thread) => thread.id === threadId)?.lastSaid.replace(/\s+/g, ' ').slice(0, 120) ?? '';
}
