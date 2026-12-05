// A project's evals, run (shared/evals.ts): each case given to each chosen agent as a task in a worktree of its own, the
// case's check run in that worktree once the agent's first turn has ended, a run's cells kept in the profile (the last
// few runs per project). Nothing runs but on the user's press, and the checks are the project's own commands, shown on
// its page before the press.

import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { checkSaid, EVAL_AGENTS_MAX, EVAL_CHECK_MS, EVAL_RUNS_KEPT, evalCasesFrom, evalRunFromRecord, type EvalCase, type EvalRun } from '../shared/evals.ts';
import type { AgentAccess } from '../shared/agent.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

interface Deps {
  dir: string;
  /** Makes a task of the case for the agent: a worktree of its own, in the run's race; its id and folder. */
  start: (input: { folder: string; prompt: string; presetId: string; access: AgentAccess; race: string }) => Promise<{ taskId: string; folder: string }>;
  /** The task's folder now (its worktree), or null when the task is gone. */
  folderOf: (taskId: string) => string | null;
  environment: () => Promise<Record<string, string>>;
  changed: (folder: string) => void;
  now?: () => number;
}

export class Evals {
  private readonly deps: Deps;
  private readonly now: () => number;
  /** The runs read or made, by project folder: the newest first. */
  private readonly runs = new Map<string, EvalRun[]>();
  /** Which run and cell a task is. */
  private readonly ofTask = new Map<string, { folder: string; runId: string; cell: number; started: number }>();

  constructor(deps: Deps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  private file(folder: string): string {
    return path.join(this.deps.dir, `${createHash('sha256').update(folder).digest('hex').slice(0, 32)}.json`);
  }

  /** The project's cases (its `.mozel/evals.json`), or what is wrong with them. */
  async cases(folder: string): Promise<EvalCase[] | string> {
    const text = await readFile(path.join(folder, '.mozel', 'evals.json'), 'utf8').catch(() => null);
    if (text === null) return 'No .mozel/evals.json in this project.';
    try {
      return evalCasesFrom(JSON.parse(text));
    } catch {
      return '.mozel/evals.json is not JSON.';
    }
  }

  /** The project's runs, the newest first. */
  async list(folder: string): Promise<EvalRun[]> {
    const had = this.runs.get(folder);
    if (had) return had;
    const raw = (await readJsonFile(this.file(folder))) as { runs?: unknown } | null;
    const runs = (Array.isArray(raw?.runs) ? raw.runs : []).map(evalRunFromRecord).filter((run): run is EvalRun => run !== null && run.folder === folder);
    this.runs.set(folder, runs);
    return runs;
  }

  /** A run of every case by every chosen agent; its tasks are made at once, each behind what is in front. */
  async run(folder: string, presets: Array<{ id: string; name: string }>, access: AgentAccess): Promise<EvalRun> {
    const cases = await this.cases(folder);
    if (typeof cases === 'string') throw new Error(cases);
    if (presets.length === 0) throw new Error('Choose at least one agent.');
    if (presets.length > EVAL_AGENTS_MAX) throw new Error(`${EVAL_AGENTS_MAX} agents at most.`);
    const id = randomUUID();
    const run: EvalRun = { id, at: this.now(), folder, cases, presets, cells: [] };
    cases.forEach((_, caseIndex) => presets.forEach((preset) => run.cells.push({ caseIndex, presetId: preset.id, taskId: null, state: 'working', ms: null, said: '' })));
    const runs = [run, ...(await this.list(folder))].slice(0, EVAL_RUNS_KEPT);
    this.runs.set(folder, runs);
    await this.save(folder);
    for (const [index, cell] of run.cells.entries()) {
      const one = cases[cell.caseIndex]!;
      try {
        const made = await this.deps.start({ folder, prompt: one.prompt, presetId: cell.presetId, access, race: `eval-${id.slice(0, 8)}-${cell.caseIndex + 1}` });
        cell.taskId = made.taskId;
        this.ofTask.set(made.taskId, { folder, runId: id, cell: index, started: this.now() });
      } catch (error) {
        cell.state = 'error';
        cell.said = error instanceof Error ? error.message.slice(0, 300) : 'It could not be started';
      }
    }
    await this.save(folder);
    return run;
  }

  /** A task's turn ended: the first turn of an eval's task has its case's check run in its worktree. */
  turnEnded(taskId: string, status: 'completed' | 'interrupted' | 'failed'): boolean {
    const at = this.ofTask.get(taskId);
    if (!at) return false;
    this.ofTask.delete(taskId);
    const run = this.runs.get(at.folder)?.find((one) => one.id === at.runId);
    const cell = run?.cells[at.cell];
    if (!run || !cell) return true;
    if (status !== 'completed') {
      cell.state = 'error';
      cell.said = status === 'failed' ? 'The agent’s turn failed.' : 'The agent was stopped.';
      cell.ms = this.now() - at.started;
      void this.save(at.folder);
      return true;
    }
    const folder = this.deps.folderOf(taskId);
    if (!folder) {
      cell.state = 'error';
      cell.said = 'Its task is gone.';
      void this.save(at.folder);
      return true;
    }
    cell.state = 'checking';
    void this.save(at.folder);
    void this.check(run.cases[cell.caseIndex]!.check, folder).then(({ passed, said }) => {
      cell.state = passed ? 'passed' : 'failed';
      cell.said = said;
      cell.ms = this.now() - at.started;
      void this.save(at.folder);
    });
    return true;
  }

  private async check(command: string, folder: string): Promise<{ passed: boolean; said: string }> {
    const env = await this.deps.environment();
    return new Promise((resolve) => {
      execFile('/bin/sh', ['-c', command], { cwd: folder, env, timeout: EVAL_CHECK_MS, maxBuffer: 4_000_000, encoding: 'utf8' }, (error, stdout, stderr) => {
        const said = checkSaid(`${stdout}\n${stderr}`);
        if (!error) return resolve({ passed: true, said });
        const killed = (error as { killed?: boolean }).killed === true;
        const code = (error as { code?: unknown }).code;
        resolve({ passed: false, said: killed ? `It took longer than ${EVAL_CHECK_MS / 60_000} minutes.` : said || (typeof code === 'number' ? `It ended with ${code}.` : 'It could not be run.') });
      });
    });
  }

  private async save(folder: string): Promise<void> {
    await mkdir(this.deps.dir, { recursive: true });
    await writeJsonFileAtomic(this.file(folder), { version: 1, runs: this.runs.get(folder) ?? [] });
    this.deps.changed(folder);
  }
}
