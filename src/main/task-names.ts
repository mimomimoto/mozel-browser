// A task named by its agent (shared/task-names.ts): once its first turn has ended, or when the user asks from the
// conversation's menu, its own agent is asked with the lightest model it lists, in a folder of Mozel's own, for a
// title and a few words for its branch. A name the user gave is never replaced by itself; the branch takes
// its new name only while it is Mozel's and on this Mac alone (shared/task-names.ts `branchKept`).

import { mkdir } from 'node:fs/promises';
import type { AgentThread } from '../shared/agent.ts';
import { NAME_SHAPE, nameFrom, namePrompt, renamedBranch } from '../shared/task-names.ts';
import type { Task } from '../shared/tasks.ts';
import { askOnce, type OnceAgent } from './agent/once.ts';

export interface TaskNamesDeps {
  /** A folder of Mozel's own to ask in. */
  dir: string;
  /** Names are written after the first turn (Settings › Agents). */
  on: () => boolean;
  task: (taskId: string) => Task | undefined;
  thread: (threadId: string) => AgentThread | undefined;
  /** The conversation's program with its lightest model; null: it cannot be asked. */
  agent: (threadId: string) => Promise<OnceAgent | null>;
  /** The task takes the title (as its agent's, not the user's). */
  retitle: (taskId: string, title: string) => void;
  /** Its branch takes the new name, where it still may; whether it did. */
  rebranch: (taskId: string, to: string) => Promise<boolean>;
  timeoutMs?: number | undefined;
}

const TIMEOUT_MS = 2 * 60_000;
/** A task whose name could not be written this often is left with its own words. */
const TRIES = 2;

/** The user's first words in a conversation, and its last answer that ended. */
function wordsOf(thread: AgentThread): { said: string; answered: string } | null {
  const first = thread.entries.find((entry) => entry.kind === 'user');
  const done = [...thread.turns].reverse().find((turn) => turn.status === 'completed');
  if (first?.kind !== 'user' || !done) return null;
  const answered = thread.entries
    .filter((entry) => entry.kind === 'text' && entry.parent === null && entry.turn === done.id)
    .map((entry) => (entry.kind === 'text' ? entry.text : ''))
    .join('\n\n');
  return first.text.trim() === '' ? null : { said: first.text, answered };
}

export class TaskNames {
  private readonly deps: TaskNamesDeps;
  private readonly asking = new Set<string>();
  private readonly tries = new Map<string, number>();

  constructor(deps: TaskNamesDeps) {
    this.deps = deps;
  }

  /**
   * A turn of the task's conversation ended well: after its first, a task the user has not named, that no lead and no
   * issue named, is named by its agent.
   */
  turnEnded(taskId: string): void {
    const task = this.deps.task(taskId);
    if (!this.deps.on() || !task?.threadId || task.named || task.askedBy || task.issue || task.archivedAt !== null) return;
    const thread = this.deps.thread(task.threadId);
    if (!thread || thread.turns.length !== 1 || thread.turns[0]!.status !== 'completed') return;
    if ((this.tries.get(taskId) ?? 0) >= TRIES) return;
    void this.name(taskId, false).catch(() => undefined);
  }

  /** Named again because the user asked: also over a name of theirs, and whatever Settings say of the first turn. */
  async again(taskId: string): Promise<{ title: string; branch: string | null }> {
    return this.name(taskId, true);
  }

  private async name(taskId: string, asked: boolean): Promise<{ title: string; branch: string | null }> {
    if (this.asking.has(taskId)) throw new Error('Its name is being written');
    const task = this.deps.task(taskId);
    const thread = task?.threadId ? this.deps.thread(task.threadId) : undefined;
    const words = thread ? wordsOf(thread) : null;
    if (!task || !thread || !words) throw new Error('It has no answer to be named from yet');
    this.asking.add(taskId);
    try {
      const agent = await this.deps.agent(thread.id);
      if (!agent) throw new Error('Its agent cannot be asked for a name');
      await mkdir(this.deps.dir, { recursive: true });
      const name = nameFrom(await askOnce(agent, { cwd: this.deps.dir, prompt: namePrompt(words.said, words.answered), shape: NAME_SHAPE, what: 'name', timeoutMs: this.deps.timeoutMs ?? TIMEOUT_MS }));
      if (typeof name === 'string') throw new Error(name);
      // As the task is now: gone, put away, or named by the user meanwhile, it keeps what it has.
      const now = this.deps.task(taskId);
      if (!now || now.archivedAt !== null) throw new Error('The task was put away meanwhile');
      if (!asked && now.named === 'you') throw new Error('You named it meanwhile');
      this.deps.retitle(taskId, name.title);
      const branch = name.branch && now.branch ? renamedBranch(now.branch, name.branch, taskId) : null;
      const moved = branch !== null && branch !== now.branch ? await this.deps.rebranch(taskId, branch) : false;
      return { title: name.title, branch: moved ? branch : null };
    } catch (error) {
      this.tries.set(taskId, (this.tries.get(taskId) ?? 0) + 1);
      throw error;
    } finally {
      this.asking.delete(taskId);
    }
  }
}
