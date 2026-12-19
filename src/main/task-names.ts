// Names a task by asking its own agent, with the lightest model it lists and in a folder of Mozel's own, for a title
// and a few branch words. It runs after the first turn ends, or when the user asks from the conversation's menu. A
// user-given name is never replaced automatically, and the branch is renamed only while it is Mozel's and local
// (`branchKept` in shared/task-names.ts).

import { mkdir } from 'node:fs/promises';
import type { AgentThread } from '../shared/agent.ts';
import { NAME_SHAPE, nameFrom, namePrompt, renamedBranch } from '../shared/task-names.ts';
import type { Task } from '../shared/tasks.ts';
import { askOnce, type OnceAgent } from './agent/once.ts';

interface TaskNamesDeps {
  /** A folder of Mozel's own to run the agent in. */
  dir: string;
  /** Whether names are written after the first turn (Settings › Agents). */
  on: () => boolean;
  task: (taskId: string) => Task | undefined;
  thread: (threadId: string) => AgentThread | undefined;
  /** The conversation's program with its lightest model, or null when it cannot be asked. */
  agent: (threadId: string) => Promise<OnceAgent | null>;
  /** Sets the task's title as the agent's, not the user's. */
  retitle: (taskId: string, title: string) => void;
  /** Renames the task's branch where still allowed. Returns whether it did. */
  rebranch: (taskId: string, to: string) => Promise<boolean>;
  timeoutMs?: number | undefined;
}

const TIMEOUT_MS = 2 * 60_000;
/** Attempts before a task keeps its current name. */
const TRIES = 2;

/** The user's first message in a conversation and its last completed answer. */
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
   * A turn ended well. After the first turn, a task not named by the user, a lead or an issue is named by its agent.
   */
  turnEnded(taskId: string): void {
    const task = this.deps.task(taskId);
    if (!this.deps.on() || !task?.threadId || task.named || task.askedBy || task.issue || task.archivedAt !== null) return;
    const thread = this.deps.thread(task.threadId);
    if (!thread || thread.turns.length !== 1 || thread.turns[0]!.status !== 'completed') return;
    if ((this.tries.get(taskId) ?? 0) >= TRIES) return;
    void this.name(taskId, false).catch(() => undefined);
  }

  /** Names the task again at the user's request, even over the user's own name and regardless of the first-turn setting. */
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
      // Re-read the task: if it was removed, archived or named by the user meanwhile, it keeps what it has.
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
