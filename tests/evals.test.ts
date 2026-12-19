// A project's evals (src/shared/evals.ts, src/main/evals.ts): the file of cases, the runner with its tasks made by a
// stand-in, each check run in its task's folder after the first turn, and the runs kept.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Evals } from '../src/main/evals.ts';
import { checkSaid, evalCasesFrom, evalRunFromRecord, evalScore, type EvalRun } from '../src/shared/evals.ts';

test('the project’s file of cases: each with words and a one-line check; what is wrong with it is said', () => {
  assert.deepEqual(evalCasesFrom({ cases: [{ title: '  Keep  it ', prompt: ' Fix it. ', check: ' npm test ' }, { prompt: 'Second line\nmore', check: 'true' }] }), [
    { title: 'Keep it', prompt: 'Fix it.', check: 'npm test' },
    { title: 'Second line', prompt: 'Second line\nmore', check: 'true' },
  ]);
  assert.equal(evalCasesFrom({}), 'The file has no "cases": a list of {"title", "prompt", "check"}.');
  assert.equal(evalCasesFrom({ cases: [] }), 'The file lists no case.');
  assert.equal(evalCasesFrom({ cases: [{ prompt: 'x' }] }), 'Case 1 needs a "prompt" and a "check".');
  assert.equal(evalCasesFrom({ cases: [{ prompt: 'x', check: 'a\nb' }] }), 'Case 1: its check is one line.');
  assert.equal((evalCasesFrom({ cases: Array.from({ length: 30 }, () => ({ prompt: 'x', check: 'true' })) }) as unknown[]).length, 20);
  assert.equal(checkSaid('\u001b[32mok\u001b[0m\n\n1\n2\n3\n4\n5\n6\n7'), '2\n3\n4\n5\n6\n7');
  // A run that was under way when Mozel closed is said so when read again.
  const run = evalRunFromRecord({ id: 'r', at: 1, folder: '/p', cases: [{ prompt: 'x', check: 'true' }], presets: [{ id: 'a', name: 'A' }], cells: [{ caseIndex: 0, presetId: 'a', taskId: 't', state: 'working', ms: null, said: '' }] });
  assert.equal(run!.cells[0]!.state, 'error');
  assert.equal(run!.cells[0]!.said, 'Mozel was closed before it ended.');
  assert.deepEqual(evalScore(run!, 'a'), { passed: 0, ended: 1, of: 1 });
});

test('a run makes a task of each case for each agent; after a first turn its check runs in the task’s folder; the run is kept', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-evals-')));
  const project = path.join(base, 'atlas');
  mkdirSync(path.join(project, '.mozel'), { recursive: true });
  writeFileSync(path.join(project, '.mozel', 'evals.json'), JSON.stringify({ cases: [{ title: 'Made', prompt: 'Make DONE.', check: 'test -f DONE && echo found' }, { title: 'Said', prompt: 'Say hi.', check: 'echo no >&2; exit 3' }] }));
  const started: Array<{ prompt: string; presetId: string; access: string; race: string }> = [];
  const folders = new Map<string, string>();
  let changes = 0;
  const make = () =>
    new Evals({
      dir: path.join(base, 'profile', 'evals'),
      start: (input) => {
        started.push({ prompt: input.prompt, presetId: input.presetId, access: input.access, race: input.race });
        const taskId = `task-${started.length}`;
        const folder = path.join(base, 'worktrees', taskId);
        mkdirSync(folder, { recursive: true });
        folders.set(taskId, folder);
        return Promise.resolve({ taskId, folder });
      },
      folderOf: (taskId) => folders.get(taskId) ?? null,
      environment: () => Promise.resolve({ ...(process.env as Record<string, string>) }),
      changed: () => (changes += 1),
    });
  const evals = make();
  await assert.rejects(evals.run(project, [], 'accept-edits'), /at least one agent/);
  const run = await evals.run(project, [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }], 'accept-edits');
  assert.equal(started.length, 4);
  assert.deepEqual(started.map((one) => [one.prompt, one.presetId, one.access]), [
    ['Make DONE.', 'claude', 'accept-edits'],
    ['Make DONE.', 'codex', 'accept-edits'],
    ['Say hi.', 'claude', 'accept-edits'],
    ['Say hi.', 'codex', 'accept-edits'],
  ]);
  // The tasks of one case are one race.
  assert.equal(started[0]!.race, started[1]!.race);
  assert.notEqual(started[0]!.race, started[2]!.race);
  // The first agent made the file; the second did not; the second case's check fails for both; one was stopped.
  writeFileSync(path.join(folders.get('task-1')!, 'DONE'), '');
  assert.equal(evals.turnEnded('task-1', 'completed'), true);
  assert.equal(evals.turnEnded('task-2', 'completed'), true);
  assert.equal(evals.turnEnded('task-3', 'completed'), true);
  assert.equal(evals.turnEnded('task-4', 'interrupted'), true);
  // Not an eval's task: not taken.
  assert.equal(evals.turnEnded('task-9', 'completed'), false);
  const settled = async (): Promise<EvalRun> => {
    for (let i = 0; i < 200; i += 1) {
      const now = (await evals.list(project))[0]!;
      if (now.cells.every((cell) => cell.state !== 'working' && cell.state !== 'checking')) return now;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the checks did not end');
  };
  const done = await settled();
  assert.deepEqual(done.cells.map((cell) => [cell.caseIndex, cell.presetId, cell.state]), [
    [0, 'claude', 'passed'],
    [0, 'codex', 'failed'],
    [1, 'claude', 'failed'],
    [1, 'codex', 'error'],
  ]);
  assert.equal(done.cells[0]!.said, 'found');
  assert.equal(done.cells[2]!.said, 'no');
  assert.equal(done.cells[3]!.said, 'The agent was stopped.');
  assert.deepEqual(evalScore(done, 'claude'), { passed: 1, ended: 2, of: 2 });
  assert.equal(run.id, done.id);
  assert.ok(changes > 0);
  // A first turn only: the same task's later turn is not checked again.
  assert.equal(evals.turnEnded('task-1', 'completed'), false);
  // Kept: another instance reads the run back.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const again = make();
  assert.deepEqual((await again.list(project))[0]!.cells.map((cell) => cell.state), ['passed', 'failed', 'failed', 'error']);
  // No file: said so.
  assert.equal(await again.cases(base), 'No .mozel/evals.json in this project.');
});
