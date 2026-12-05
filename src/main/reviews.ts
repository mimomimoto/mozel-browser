// A task's review by an agent (shared/findings.ts has the shape and the prompt). On the user's press, the agent the
// user chose (the task's own or another: Codex reading Claude Code's work, say) reads the task's changes once,
// read-only, beside the task (main/agent/once.ts: through the host of Mozel's own AI, on the chosen agent's provider;
// never a program of Mozel's own), and returns what is wrong, by weight. Kept per task, with what it was written for:
// when the changes move on it is stale, and says so. What the user hands on or puts aside is kept with it.

import { findingsFrom, findingsFromRecord, findingsPrompt, FINDINGS_SHAPE, type Finding, type FindingsState, type TaskFindings } from '../shared/findings.ts';
import { askOnce, type OnceAgent } from './agent/once.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';

export interface ReviewsDeps {
  file: string;
  /** What a task changed, as a guide reads it (main/guides.ts): its key, where, its words and its diff. Null when nothing can be compared. */
  material: (taskId: string) => Promise<{ key: string; dir: string; title: string; base: string; stat: string; log: string; diff: string; files: number } | null>;
  /** The agents that can review the task, its own first. */
  reviewers: (taskId: string) => Array<{ presetId: string; name: string }>;
  /** One of them, asked through the host (main/mozel-ai.ts `hostAgent`); null when it cannot be asked. */
  agent: (presetId: string) => Promise<OnceAgent | null>;
  /** A task's review changed: the drawer asks again. */
  changed: (taskId: string) => void;
  now?: () => number;
}

const VERSION = 1;
/** Reviews kept, the newest. */
const KEPT = 50;
/** How long a review may take. */
const TIMEOUT_MS = 10 * 60_000;

export class Reviews {
  private readonly deps: ReviewsDeps;
  private readonly kept = new Map<string, TaskFindings>();
  private readonly running = new Map<string, { presetId: string; name: string }>();
  private readonly errors = new Map<string, string>();
  private readonly saver = new DebouncedSaver(200);

  constructor(deps: ReviewsDeps) {
    this.deps = deps;
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const list = raw && typeof raw === 'object' && Array.isArray((raw as { reviews?: unknown }).reviews) ? (raw as { reviews: unknown[] }).reviews : [];
    for (const record of list) {
      const found = findingsFromRecord(record);
      if (found) this.kept.set(found.taskId, found);
    }
  }

  async shutdown(): Promise<void> {
    await this.saver.flush();
  }

  /** Where a task's review stands; whether it is stale is read from the changes as they are now. */
  async state(taskId: string): Promise<FindingsState> {
    const findings = this.kept.get(taskId) ?? null;
    const material = await this.deps.material(taskId).catch(() => null);
    return {
      findings,
      running: this.running.get(taskId) ?? null,
      error: this.errors.get(taskId) ?? null,
      stale: findings !== null && material !== null && findings.key !== material.key,
      reviewers: this.deps.reviewers(taskId),
      can: material !== null && material.files > 0,
    };
  }

  /** Reviews a task's changes with one agent: the run goes on by itself, and the drawer is told when it ends. */
  review(taskId: string, presetId: string): void {
    if (this.running.has(taskId)) return;
    const reviewer = this.deps.reviewers(taskId).find((one) => one.presetId === presetId);
    if (!reviewer) throw new Error('That agent cannot review here.');
    this.running.set(taskId, reviewer);
    this.errors.delete(taskId);
    this.deps.changed(taskId);
    void this.compose(taskId, reviewer)
      .then(
        (found) => {
          this.kept.set(taskId, found);
          this.save();
        },
        (error: unknown) => this.errors.set(taskId, error instanceof Error ? error.message : String(error)),
      )
      .finally(() => {
        this.running.delete(taskId);
        this.deps.changed(taskId);
      });
  }

  /** The findings that are open, of those named (all that are open when none are named): what is handed to the agent. */
  open(taskId: string, ids: readonly string[] | null): { items: Finding[]; by: string } {
    const found = this.kept.get(taskId);
    if (!found) return { items: [], by: '' };
    return { items: found.items.filter((item) => item.state === 'open' && (ids === null || ids.includes(item.id))), by: found.by.name };
  }

  /** Findings handed on, put aside, or opened again. */
  mark(taskId: string, ids: readonly string[], state: Finding['state']): void {
    const found = this.kept.get(taskId);
    if (!found) return;
    let moved = false;
    const items = found.items.map((item) => {
      if (!ids.includes(item.id) || item.state === state) return item;
      moved = true;
      return { ...item, state };
    });
    if (!moved) return;
    this.kept.set(taskId, { ...found, items });
    this.save();
    this.deps.changed(taskId);
  }

  /** The task is gone: its review goes with it. */
  forget(taskId: string): void {
    if (this.kept.delete(taskId)) this.save();
    this.errors.delete(taskId);
  }

  private async compose(taskId: string, reviewer: { presetId: string; name: string }): Promise<TaskFindings> {
    const material = await this.deps.material(taskId);
    if (!material || material.files === 0) throw new Error('The task has changed nothing to review yet.');
    const agent = await this.deps.agent(reviewer.presetId);
    if (!agent) throw new Error(`${reviewer.name} cannot be asked for a review through a host.`);
    const prompt = findingsPrompt({ title: material.title, base: material.base, stat: material.stat, log: material.log, diff: material.diff, instructions: '' });
    // It may read and search files, and nothing else: a review starts nothing of the user's and changes nothing.
    const value = await askOnce(agent, { cwd: material.dir, prompt, shape: FINDINGS_SHAPE, what: 'review', timeoutMs: TIMEOUT_MS });
    const items = findingsFrom(value);
    if (typeof items === 'string') throw new Error(items);
    return { taskId, key: material.key, writtenAt: (this.deps.now ?? Date.now)(), by: reviewer, items };
  }

  private save(): void {
    const list = [...this.kept.values()].sort((a, b) => b.writtenAt - a.writtenAt).slice(0, KEPT);
    this.saver.schedule(() => writeJsonFileAtomic(this.deps.file, { version: VERSION, reviews: list }));
  }
}
