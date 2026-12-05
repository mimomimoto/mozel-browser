// A project's evals (like Factory's and Amp's evaluations of agents on a repository's own tasks): cases
// the project keeps in `.mozel/evals.json`, each words for an agent and a command that says whether the work passed;
// run against the agents the user chooses, each case by each agent in a worktree of its own (a race, as tasks given to
// several agents are), the command run in that worktree once the agent's first turn has ended. Pure: the file read,
// a run's cells, and the table's words.

export interface EvalCase {
  title: string;
  prompt: string;
  /** A command of the project's, run in the worktree with /bin/sh: exit 0 is a pass. */
  check: string;
}

export type EvalState = 'working' | 'checking' | 'passed' | 'failed' | 'error';

export interface EvalCell {
  caseIndex: number;
  presetId: string;
  taskId: string | null;
  state: EvalState;
  /** From the task's start to the check's end. */
  ms: number | null;
  /** The end of what the check printed, or why it could not run. */
  said: string;
}

export interface EvalRun {
  id: string;
  at: number;
  folder: string;
  cases: EvalCase[];
  presets: Array<{ id: string; name: string }>;
  cells: EvalCell[];
}

export const EVAL_CASES_MAX = 20;
export const EVAL_AGENTS_MAX = 4;
export const EVAL_CHECK_MS = 10 * 60_000;
export const EVAL_RUNS_KEPT = 10;
const SAID_MAX = 600;

/** The project's cases as its file has them; a string says what is wrong with the file. */
export function evalCasesFrom(raw: unknown): EvalCase[] | string {
  const list = (raw as { cases?: unknown } | null)?.cases;
  if (!Array.isArray(list)) return 'The file has no "cases": a list of {"title", "prompt", "check"}.';
  const cases: EvalCase[] = [];
  for (const [at, item] of list.entries()) {
    const c = (item ?? {}) as Record<string, unknown>;
    const title = typeof c['title'] === 'string' ? c['title'].replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const prompt = typeof c['prompt'] === 'string' ? c['prompt'].trim().slice(0, 8000) : '';
    const check = typeof c['check'] === 'string' ? c['check'].trim().slice(0, 1000) : '';
    if (prompt === '' || check === '') return `Case ${at + 1} needs a "prompt" and a "check".`;
    if (check.includes('\n')) return `Case ${at + 1}: its check is one line.`;
    cases.push({ title: title || prompt.split('\n')[0]!.slice(0, 60), prompt, check });
    if (cases.length === EVAL_CASES_MAX) break;
  }
  return cases.length > 0 ? cases : 'The file lists no case.';
}

/** The last lines of what a check printed, short. */
export function checkSaid(output: string): string {
  // Colours of a terminal's output are taken out.
  // eslint-disable-next-line no-control-regex
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').filter((line) => line.trim() !== '');
  const tail = lines.slice(-6).join('\n');
  return tail.length > SAID_MAX ? `…${tail.slice(-SAID_MAX)}` : tail;
}

/** How many of an agent's cases passed, of how many have ended. */
export function evalScore(run: EvalRun, presetId: string): { passed: number; ended: number; of: number } {
  const mine = run.cells.filter((cell) => cell.presetId === presetId);
  return { passed: mine.filter((cell) => cell.state === 'passed').length, ended: mine.filter((cell) => cell.state === 'passed' || cell.state === 'failed' || cell.state === 'error').length, of: mine.length };
}

/** A kept run, read back: each part of its kind, or none. */
export function evalRunFromRecord(raw: unknown): EvalRun | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const cases = evalCasesFrom({ cases: r['cases'] });
  if (typeof cases === 'string' || typeof r['id'] !== 'string' || typeof r['at'] !== 'number' || typeof r['folder'] !== 'string' || !Array.isArray(r['presets']) || !Array.isArray(r['cells'])) return null;
  const presets = r['presets'].filter((p): p is { id: string; name: string } => typeof (p as { id?: unknown })?.id === 'string' && typeof (p as { name?: unknown })?.name === 'string');
  const states: readonly string[] = ['working', 'checking', 'passed', 'failed', 'error'];
  const cells = r['cells']
    .filter((c): c is EvalCell => typeof c === 'object' && c !== null && Number.isInteger((c as EvalCell).caseIndex) && typeof (c as EvalCell).presetId === 'string' && states.includes((c as EvalCell).state))
    // A run that was under way when Mozel closed does not go on: what had not ended is said so.
    .map((cell) => (cell.state === 'working' || cell.state === 'checking' ? { ...cell, state: 'error' as const, said: 'Mozel was closed before it ended.' } : cell));
  return { id: r['id'], at: r['at'], folder: r['folder'], cases, presets, cells };
}
