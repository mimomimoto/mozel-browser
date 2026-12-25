// A recommended setup (shared/harness-recommend.ts, main/harness.ts HarnessDesk.recommend): the prompt with the parts,
// their use and the last check's findings; the answer read in its shape, with a part that does not exist or a file
// outside the harness refused; the picture's signs; the Markdown; and the desk asking a stand-in once, with a
// recommended file added through the proposal and written only on Apply.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HarnessDesk, readHarness } from '../src/main/harness.ts';
import { addablePath, changeWords, recommendFrom, recommendMarkdown, recommendMarks, recommendPrompt, type RecommendPart } from '../src/shared/harness-recommend.ts';
import type { HarnessUse } from '../src/shared/harness-use.ts';

/** The model for small jobs through its host (`via`, main/mozel-ai.ts `hostAgent`): each ask goes to `answer`, never to a program. */
const hostAsk = (answer: (prompt: string) => unknown) => Promise.resolve({ driver: 'claude' as const, model: null, via: (ask: { prompt: string }) => Promise.resolve(answer(ask.prompt)) });

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const PARTS: RecommendPart[] = [
  { ref: 'P1', id: '/p/CLAUDE.md', cat: 'context', label: 'p/CLAUDE.md', path: 'CLAUDE.md', tokens: 120, use: '' },
  { ref: 'P2', id: '/p/.claude/skills/old/SKILL.md', cat: 'skills', label: 'old', path: '.claude/skills/old/SKILL.md', tokens: 30, use: 'never loaded' },
  { ref: 'P3', id: 'agent:/p/.claude/agents/r.md', cat: 'agents', label: 'r', path: '.claude/agents/r.md', tokens: 9, use: 'not in the record' },
];
const SPECS = ['CLAUDE.md', 'CLAUDE.local.md', '.claude', '.mcp.json'];
const EXISTING = new Set(['CLAUDE.md', '.claude/skills/old/SKILL.md', '.claude/agents/r.md']);

test('the prompt: the parts with their weight and use, the last check’s findings, where a new file may go, the files', () => {
  const prompt = recommendPrompt(PARTS, [{ fileA: '/h/CLAUDE.md', quoteA: 'Always x', fileB: '/p/CLAUDE.md', quoteB: 'Never x', why: 'They cannot both hold.' }], SPECS, [{ path: '/p/CLAUDE.md', name: 'p/CLAUDE.md', layer: 'instructions', text: '- One.\n' }]);
  assert.match(prompt, /^Recommend a better setup of how you, the agent, are set up in this folder/);
  assert.match(prompt, /^P2 · skills · old · \.claude\/skills\/old\/SKILL\.md · ≈30 at start · never loaded$/m);
  assert.match(prompt, /^P3 · agents · r · \.claude\/agents\/r\.md · ≈9 at start · not in the record$/m);
  assert.match(prompt, /“Always x” \(\/h\/CLAUDE\.md\) conflicts with “Never x” \(\/p\/CLAUDE\.md\): They cannot both hold\./);
  assert.match(prompt, /Paths a new file may take \(relative to the project’s root\):\nCLAUDE\.md\nCLAUDE\.local\.md\n\.claude\n\.mcp\.json/);
  assert.match(prompt, /=== \/p\/CLAUDE\.md \(instructions: p\/CLAUDE\.md\) ===\n- One\.\n/);
  // Without a check: said so, not left out.
  assert.match(recommendPrompt(PARTS, [], SPECS, []), /Contradictions found by the last check:\nNone \(the check was not run, or found none\)\./);
});

test('the answer read: changes that name a listed part or a new file inside the harness kept; the rest refused, never shown', () => {
  const answer = {
    changes: [
      { kind: 'remove', part: 'P2', why: 'Never loaded.', saves: 30, evidence: 'never loaded' },
      { kind: 'add', part: './.claude/skills/new-check/SKILL.md', why: 'A check nothing does.', saves: -20.4, evidence: 'the files' },
      { kind: 'change', part: ' P1 ', why: 'Say it once.', saves: 10, evidence: 'the files' },
      { kind: 'keep-question', part: 'P3', why: 'Keep r?', saves: 0, evidence: 'not in the record' },
      // Refused: a part that does not exist, files outside the harness or already there, shapes that are not the shape.
      { kind: 'remove', part: 'P9', why: 'x', saves: 1, evidence: 'x' },
      { kind: 'add', part: '../outside.md', why: 'x', saves: 0, evidence: 'x' },
      { kind: 'add', part: '/etc/passwd', why: 'x', saves: 0, evidence: 'x' },
      { kind: 'add', part: 'src/index.ts', why: 'x', saves: 0, evidence: 'x' },
      { kind: 'add', part: 'CLAUDE.md', why: 'x', saves: 0, evidence: 'x' },
      { kind: 'delete', part: 'P1', why: 'x', saves: 0, evidence: 'x' },
      { kind: 'remove', part: 'P1', why: '  ', saves: 0, evidence: 'x' },
      { kind: 'remove', part: 'P1', why: 'x', saves: Number.NaN, evidence: 'x' },
      'nope',
    ],
  };
  const read = recommendFrom(answer, PARTS, SPECS, EXISTING);
  assert.ok(typeof read !== 'string');
  assert.equal(read.refused, 9);
  assert.deepEqual(
    read.changes.map((one) => [one.kind, one.partId, one.path, one.label, one.cat, one.saves]),
    [
      ['remove', '/p/.claude/skills/old/SKILL.md', null, 'old', 'skills', 30],
      ['add', null, '.claude/skills/new-check/SKILL.md', 'new-check', 'skills', -20],
      ['change', '/p/CLAUDE.md', null, 'p/CLAUDE.md', 'context', 10],
      ['keep-question', 'agent:/p/.claude/agents/r.md', null, 'r', 'agents', 0],
    ],
  );
  assert.equal(recommendFrom({ list: [] }, PARTS, SPECS, EXISTING), 'The agent gave no list in its shape.');
  assert.equal(recommendFrom(null, PARTS, SPECS, EXISTING), 'The agent gave no list in its shape.');
  assert.deepEqual(recommendFrom({ changes: [] }, PARTS, SPECS, EXISTING), { changes: [], refused: 0 });
  // At most twelve kept.
  const many = recommendFrom({ changes: Array.from({ length: 20 }, () => ({ kind: 'change', part: 'P1', why: 'x', saves: 0, evidence: 'x' })) }, PARTS, SPECS, EXISTING);
  assert.equal(typeof many !== 'string' && many.changes.length, 12);
  assert.deepEqual(['.claude/commands/ship.md', '.claude/../x.md', '.claudex/a.md', 'web/CLAUDE.md'].map((file) => addablePath(file, SPECS, EXISTING)), [true, false, false, false]);
});

test('the picture’s signs, the Markdown, and the words a change is drafted from', () => {
  const read = recommendFrom(
    {
      changes: [
        { kind: 'change', part: 'P2', why: 'Shorter.', saves: 5, evidence: 'x' },
        { kind: 'remove', part: 'P2', why: 'Never loaded.', saves: 30, evidence: 'never loaded' },
        { kind: 'add', part: '.claude/commands/ship.md', why: 'A command for the release.', saves: -15, evidence: 'the files' },
        { kind: 'keep-question', part: 'P3', why: 'Keep r?', saves: 0, evidence: '' },
      ],
    },
    PARTS,
    SPECS,
    EXISTING,
  );
  assert.ok(typeof read !== 'string');
  const { marks, adds } = recommendMarks(read.changes);
  // A part named twice keeps the weightier sign.
  assert.deepEqual([...marks], [['/p/.claude/skills/old/SKILL.md', 'removed'], ['agent:/p/.claude/agents/r.md', 'kept']]);
  assert.deepEqual(adds, [{ id: 'add:.claude/commands/ship.md', label: '/ship', cat: 'commands', path: '.claude/commands/ship.md' }]);
  const md = recommendMarkdown({ ...read, refused: 1, before: 223, after: 203 }, 'atlas');
  assert.match(md, /^# Recommended setup: atlas\n\nTokens at start: ≈223 → ≈203/);
  assert.match(md, /## Remove \(1\)\n\n### old · ≈−30 at start\n\nNever loaded\.\n\n\*Evidence: never loaded\*/);
  assert.match(md, /## Add \(1\)\n\n### \/ship \(\.claude\/commands\/ship\.md\) · ≈\+15 at start/);
  assert.match(md, /## For you to decide \(1\)\n\n### r\n\nKeep r\?\n\n\*Evidence: none given\*/);
  assert.match(md, /1 more change was left out/);
  assert.deepEqual(read.changes.map(changeWords), ['Change old: Shorter.', 'Remove old from the harness (its entry, or its words): Never loaded.', 'Add .claude/commands/ship.md: A command for the release.', 'Change r: Keep r?']);
});

test('the desk asks the agent once with the files, the use and the last findings; a file to add goes through the proposal and is written on Apply', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-recommend-')));
  const home = path.join(base, 'home');
  const proj = path.join(base, 'proj');
  mkdirSync(path.join(proj, '.git'), { recursive: true });
  write(path.join(proj, 'CLAUDE.md'), '- Typecheck.\n');
  write(path.join(proj, '.claude', 'skills', 'old', 'SKILL.md'), '---\nname: old\ndescription: Old.\n---\n');
  write(path.join(proj, '.claude', 'hooks', 'there.sh'), '#!/bin/sh\n');
  let use: HarnessUse = { threads: [{ id: 't1', title: 't', driver: 'claude', first: 1, last: 2, turns: [{ at: 1, input: 10, output: 2, cached: 0 }], uses: [], denied: [], context: null }], cut: false, now: 3 };
  const asked: string[] = [];
  const answers: unknown[] = [];
  const desk = new HarnessDesk({
    home,
    map: (threadId) => readHarness({ threadId, driver: 'claude', cwd: proj, home, access: 'Asks' }),
    program: () =>
      hostAsk((prompt) => {
        asked.push(prompt);
        return answers.shift();
      }),
    use: () => use,
  });
  answers.push({
    changes: [
      { kind: 'remove', part: 'P2', why: 'Never loaded.', saves: 12, evidence: 'never loaded' },
      // A file that is there already, though no part shows it: no addition.
      { kind: 'add', part: '.claude/hooks/there.sh', why: 'x', saves: 0, evidence: 'x' },
      { kind: 'add', part: '.claude/commands/ship.md', why: 'A command.', saves: -4, evidence: 'the files' },
    ],
  });
  const rec = await desk.recommend('t1');
  assert.match(asked[0]!, /^P2 · skills · old · \.claude\/skills\/old\/SKILL\.md · ≈\d+ at start · never loaded$/m);
  assert.match(asked[0]!, /=== .*CLAUDE\.md \(instructions: proj\/CLAUDE\.md\) ===/);
  // Mozel's own leave is no file of the agent's: not offered (a real agent asks about it otherwise).
  assert.doesNotMatch(asked[0]!, / · permissions · Asks · /);
  assert.deepEqual([rec.changes.map((one) => one.kind), rec.refused, rec.before - rec.after], [['remove', 'add'], 1, 8]);
  // Applied through the proposal: the new file is offered empty; nothing is written before Apply.
  const file = path.join(proj, '.claude', 'commands', 'ship.md');
  answers.push({ file, find: '', replace: '- Run the checks.\n', why: 'The command.' });
  const proposal = await desk.propose('t1', 'Add .claude/commands/ship.md: A command.', '.claude/commands/ship.md');
  assert.match(asked[1]!, new RegExp(`=== ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(new: \\.claude/commands/ship\\.md\\) ===\n`));
  assert.equal(existsSync(file), false);
  await desk.apply('t1', proposal.id);
  assert.equal(readFileSync(file, 'utf8'), '- Run the checks.\n');
  // A path outside the harness, or one that is there, is refused before the agent is asked.
  await assert.rejects(desk.propose('t1', 'x', '../outside.md'), /not a new file of the harness/);
  await assert.rejects(desk.propose('t1', 'x', '.claude/hooks/there.sh'), /not a new file of the harness/);
  assert.equal(asked.length, 2);
  // Without a session in Mozel's record no part is called never used: the agent is told there is no count.
  use = { threads: [], cut: false, now: 3 };
  answers.push({ changes: [] });
  await desk.recommend('t1');
  assert.match(asked[2]!, /^P2 · skills · old · \.claude\/skills\/old\/SKILL\.md · ≈\d+ at start · no count$/m);
});
