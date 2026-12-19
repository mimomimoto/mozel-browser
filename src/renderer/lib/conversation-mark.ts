// The mark of a conversation kept as a favorite or bookmark: its ball in its current state, as its tab draws it, or the
// agent's tile when it has no task.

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

/** The conversation's last words as one line, for the detail under its name ('' while unknown). */
export function conversationLine(threadId: string, state: Pick<UiState, 'threads'>): string {
  return state.threads.find((thread) => thread.id === threadId)?.lastSaid.replace(/\s+/g, ' ').slice(0, 120) ?? '';
}
