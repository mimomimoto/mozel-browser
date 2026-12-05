// Workflows (shared/workflow.ts has the plan): kept while Mozel is open, one for each request of an agent. The user
// runs it from the asking conversation's dock, or says no; its phases go one after the other and the tasks of a phase
// at once; how it ended is told to the conversation that asked, once, with what each task said.

import { randomUUID } from 'node:crypto';
import { valueFaults, type ResultShape } from '../shared/result-shape.ts';
import { RESULT_TRIES, phasePrompt, resultAsk, workflowAnswer, workflowFromRecord, workflowReport, type Workflow, type WorkflowPlan, type WorkflowTask } from '../shared/workflow.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';

/** How a task's turn ended, as the agents' engine says it. */
export type TurnEnd = 'completed' | 'failed' | 'interrupted';

export interface WorkflowsDeps {
  /** Makes one task of a phase for the conversation, as start_task does (it asks before it changes anything). */
  start: (threadId: string, prompt: string, agent: string | null) => Promise<{ taskId: string }>;
  /** Stops a task's turn that runs. */
  stop: (taskId: string) => void;
  /** Says something to a task's conversation, as a message of Mozel's (a turn to give the result its phase asks for). */
  tell?: (taskId: string, text: string) => void;
  /** Tells the conversation that asked; its agent hears it when it rests. */
  report: (threadId: string, text: string) => void;
  /** The workflows changed: the conversations draw them. */
  changed?: (list: Workflow[]) => void;
  now?: () => number;
  /** Where the workflows are kept across a restart (none: only while Mozel is open). */
  file?: string;
  /** How a task's last turn ended, when its conversation is at rest (null: at work, or never began). */
  turnOf?: (taskId: string) => { status: TurnEnd; said: string; error: string | null } | null;
}

const VERSION = 1;
/** Ended workflows kept for the record beside those waiting or at work. */
const ENDED_KEPT = 20;

/** Turn ends of tasks not known yet (a turn may end before the task's making has returned): the last few, by task. */
const EARLY_MAX = 64;

export class Workflows {
  private readonly deps: WorkflowsDeps;
  private readonly runs = new Map<string, Workflow>();
  private readonly early = new Map<string, { status: TurnEnd; said: string; error: string | null }>();
  private readonly saver = new DebouncedSaver(200);

  constructor(deps: WorkflowsDeps) {
    this.deps = deps;
  }

  /**
   * The kept workflows, read back. One that was running goes on where it was: a task whose turn ended while Mozel was
   * closed is settled from its conversation, the tasks of its phase not made yet are made, and a turn that the quit
   * interrupted waits for the user (Go On in that task).
   */
  async load(): Promise<void> {
    if (!this.deps.file) return;
    const raw = await readJsonFile(this.deps.file);
    const list = raw && typeof raw === 'object' && Array.isArray((raw as { runs?: unknown }).runs) ? (raw as { runs: unknown[] }).runs : [];
    for (const record of list) {
      const run = workflowFromRecord(record);
      if (run && !this.runs.has(run.id)) this.runs.set(run.id, run);
    }
    for (const run of this.runs.values()) {
      if (run.state !== 'running') continue;
      for (const task of run.phases[run.phase]?.tasks ?? []) {
        if (task.state !== 'working' || !task.taskId) continue;
        const ended = this.deps.turnOf?.(task.taskId);
        if (ended && ended.status !== 'interrupted') this.settle(task, ended.status, ended.said, ended.error);
      }
      void this.begin(run, run.phase);
    }
    this.changed();
  }

  /** The file is written before Mozel goes. */
  async shutdown(): Promise<void> {
    await this.saver.flush();
  }

  all(): Workflow[] {
    return [...this.runs.values()];
  }

  /** An agent asked for one: it waits for the user. */
  ask(threadId: string, plan: WorkflowPlan): Workflow {
    const run: Workflow = {
      id: randomUUID(),
      threadId,
      title: plan.title,
      phases: plan.phases.map((phase) => ({ title: phase.title, shape: phase.shape, tasks: phase.tasks.map((task): WorkflowTask => ({ ...task, state: 'waiting', taskId: null, answer: '', result: null, tries: 0 })) })),
      phase: 0,
      state: 'asking',
      createdAt: this.now(),
      endedAt: null,
      closed: false,
    };
    this.runs.set(run.id, run);
    this.changed();
    return run;
  }

  /** The user said run it: its first phase begins. */
  async run(id: string): Promise<void> {
    const run = this.runs.get(id);
    if (!run || run.state !== 'asking') return;
    run.state = 'running';
    this.changed();
    await this.begin(run, 0);
  }

  /** The user said no: nothing runs, and the conversation is told. */
  decline(id: string): void {
    const run = this.runs.get(id);
    if (!run || run.state !== 'asking') return;
    run.state = 'declined';
    this.end(run);
  }

  /** The user closed the line of one that ended (it stood in the dock for its results). */
  close(id: string): void {
    const run = this.runs.get(id);
    if (!run || run.state === 'asking' || run.state === 'running' || run.closed) return;
    run.closed = true;
    this.changed();
  }

  /** The user stopped it: the turns of its phase that run are stopped, and the conversation is told what there was. */
  stop(id: string): void {
    const run = this.runs.get(id);
    if (!run || run.state !== 'running') return;
    run.state = 'stopped';
    for (const task of run.phases[run.phase]?.tasks ?? []) {
      if (task.state !== 'working') continue;
      task.state = 'stopped';
      if (task.taskId) this.deps.stop(task.taskId);
    }
    this.end(run);
  }

  /** The shape a task's phase asks its result to have, while the task is at work in a running workflow; null otherwise. */
  shapeOf(taskId: string): ResultShape | null {
    const found = this.find(taskId);
    if (!found || found.run.state !== 'running' || found.phase !== found.run.phase || found.task.state !== 'working') return null;
    return found.run.phases[found.phase]?.shape ?? null;
  }

  /**
   * A task gives its result (the door's give_result): kept when it has its phase's shape, else answered with each fault
   * by its path, for the agent to give it again. What the agent is told.
   */
  give(taskId: string, value: unknown): string {
    const found = this.find(taskId);
    const shape = found ? this.shapeOf(taskId) : null;
    if (!found || !shape) throw new Error('No workflow waits for a result from this task.');
    const faults = valueFaults(shape, value);
    if (faults.length > 0) return `The result does not have its shape:\n${faults.map((fault) => `- ${fault}`).join('\n')}\nGive it again, with each of these put right.`;
    found.task.result = { value };
    this.changed();
    return 'Taken: the result is kept for the workflow. End your turn when your work is done.';
  }

  /**
   * A task's turn ended. True when the task is a workflow's: then it is taken as its answer (its first ended turn in
   * its phase), and the conversation that asked is not told of it alone. A task whose phase asks for a result of a
   * shape and has not given one is asked again (two corrective turns), then fails.
   */
  turnEnded(taskId: string, status: TurnEnd, said: string, error: string | null): boolean {
    const found = this.find(taskId);
    if (!found) {
      this.early.delete(taskId);
      this.early.set(taskId, { status, said, error });
      if (this.early.size > EARLY_MAX) this.early.delete(this.early.keys().next().value!);
      return false;
    }
    const { run, phase, task } = found;
    if (run.state !== 'running' || phase !== run.phase || task.state !== 'working') return true;
    const shape = run.phases[phase]?.shape ?? null;
    if (shape && status === 'completed' && !task.result) {
      if (task.tries < RESULT_TRIES && this.deps.tell) {
        task.tries += 1;
        this.changed();
        this.deps.tell(taskId, `Your turn ended without a result that has the shape this task asks for (try ${task.tries} of ${RESULT_TRIES}). ${resultAsk(shape)}`);
        return true;
      }
      this.settle(task, 'failed', said, `it gave no result of the shape its phase asks for, after ${task.tries} corrective ${task.tries === 1 ? 'turn' : 'turns'}`);
      this.changed();
      void this.next(run);
      return true;
    }
    this.settle(task, status, said, error);
    this.changed();
    void this.next(run);
    return true;
  }

  private settle(task: WorkflowTask, status: TurnEnd, said: string, error: string | null): void {
    task.state = status === 'completed' ? 'done' : status === 'failed' ? 'failed' : 'stopped';
    task.answer = workflowAnswer(status === 'failed' && error ? `${said.trim()}\n(It failed: ${error})`.trim() : said);
  }

  private find(taskId: string): { run: Workflow; phase: number; task: WorkflowTask } | null {
    for (const run of this.runs.values()) {
      for (const [phase, step] of run.phases.entries()) {
        const task = step.tasks.find((one) => one.taskId === taskId);
        if (task) return { run, phase, task };
      }
    }
    return null;
  }

  /**
   * A phase begins: its tasks are made one after another (each then works by itself), with what the phase before said.
   * Tasks already made (a phase taken up again after a restart) are left as they are.
   */
  private async begin(run: Workflow, phase: number): Promise<void> {
    run.phase = phase;
    this.changed();
    for (const task of run.phases[phase]?.tasks ?? []) {
      if (run.state !== 'running') return;
      if (task.state !== 'waiting') continue;
      try {
        const made = await this.deps.start(run.threadId, phasePrompt(run, phase, task), task.agent);
        task.taskId = made.taskId;
        task.state = 'working';
        // Stopped while it was being made: its turn is stopped at once.
        if (run.state !== 'running') {
          task.state = 'stopped';
          this.deps.stop(made.taskId);
          this.changed();
          return;
        }
        // Its turn may have ended already.
        const ended = this.early.get(made.taskId);
        if (ended) {
          this.early.delete(made.taskId);
          this.settle(task, ended.status, ended.said, ended.error);
        }
      } catch (error) {
        task.state = 'failed';
        task.answer = error instanceof Error ? error.message : String(error);
      }
      this.changed();
    }
    await this.next(run);
  }

  /** Once no task of the phase is waiting or at work: the next phase, or the end. */
  private async next(run: Workflow): Promise<void> {
    if (run.state !== 'running') return;
    const tasks = run.phases[run.phase]?.tasks ?? [];
    if (tasks.some((task) => task.state === 'waiting' || task.state === 'working')) return;
    if (tasks.every((task) => task.state === 'failed')) {
      run.state = 'failed';
      this.end(run);
      return;
    }
    // begin() moves the phase on before it waits for anything: a second call for the same phase finds the next one waiting.
    if (run.phase + 1 < run.phases.length) return this.begin(run, run.phase + 1);
    run.state = 'done';
    this.end(run);
  }

  private end(run: Workflow): void {
    run.endedAt = this.now();
    this.changed();
    this.deps.report(run.threadId, workflowReport(run));
  }

  private changed(): void {
    this.deps.changed?.(this.all());
    const file = this.deps.file;
    if (!file) return;
    // What waits or works, and the last few that ended.
    const live = this.all().filter((run) => run.state === 'asking' || run.state === 'running');
    const ended = this.all()
      .filter((run) => run.state !== 'asking' && run.state !== 'running')
      .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
      .slice(0, ENDED_KEPT);
    this.saver.schedule(() => writeJsonFileAtomic(file, { version: VERSION, runs: [...live, ...ended] }));
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}
