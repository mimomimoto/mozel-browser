// The sessions Claude Code and Codex keep of their own (main/cli-sessions.ts): listed newest first with their folder and
// title, and read back as what was said, the programs' own words left out. Made-up files in the programs' shapes.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-cli-sessions-')));
process.env['MOZEL_CLAUDE_HOME'] = path.join(base, 'claude');
process.env['MOZEL_CODEX_HOME'] = path.join(base, 'codex');
const { listCliSessions, readCliSession } = await import('../src/main/cli-sessions.ts');

const CLAUDE_ID = '11111111-2222-4333-8444-555555555555';
const CODEX_ID = '019a0000-1111-4222-8333-444455556666';
const lines = (...frames: unknown[]): string => `${frames.map((frame) => JSON.stringify(frame)).join('\n')}\n`;

test('both programs’ sessions are listed newest first, with their folder and title; their own words are not a title', async () => {
  const claudeDir = path.join(base, 'claude', 'projects', '-work-atlas');
  mkdirSync(claudeDir, { recursive: true });
  const claudeFile = path.join(claudeDir, `${CLAUDE_ID}.jsonl`);
  writeFileSync(
    claudeFile,
    lines(
      { type: 'user', cwd: '/work/atlas', sessionId: CLAUDE_ID, isMeta: true, message: { role: 'user', content: '<command-name>/init</command-name>' }, timestamp: '2026-11-17T09:00:00Z' },
      { type: 'user', cwd: '/work/atlas', sessionId: CLAUDE_ID, message: { role: 'user', content: 'Fix the parser, please.' }, timestamp: '2026-11-17T09:00:01Z' },
      { type: 'assistant', cwd: '/work/atlas', sessionId: CLAUDE_ID, message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Fixed: it splits on commas.' }, { type: 'tool_use', id: 't', name: 'Edit', input: {} }] }, timestamp: '2026-11-17T09:00:05Z' },
      { type: 'user', cwd: '/work/atlas', sessionId: CLAUDE_ID, isSidechain: true, message: { role: 'user', content: 'A helper’s own words' }, timestamp: '2026-11-17T09:00:06Z' },
      { type: 'user', cwd: '/work/atlas', sessionId: CLAUDE_ID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] }, timestamp: '2026-11-17T09:00:07Z' },
      { type: 'ai-title', sessionId: CLAUDE_ID, aiTitle: 'Fix the CSV parser' },
    ),
  );
  const codexDir = path.join(base, 'codex', 'sessions', '2026', '11', '18');
  mkdirSync(codexDir, { recursive: true });
  const codexFile = path.join(codexDir, `rollout-2026-11-18T10-00-00-${CODEX_ID}.jsonl`);
  writeFileSync(
    codexFile,
    lines(
      { timestamp: '2026-11-18T10:00:00Z', type: 'session_meta', payload: { id: CODEX_ID, cwd: '/work/harbor' } },
      { timestamp: '2026-11-18T10:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
      { timestamp: '2026-11-18T10:00:02Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add a health check\nto the server' }] } },
      { timestamp: '2026-11-18T10:00:09Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Added /healthz.' }] } },
    ),
  );
  utimesSync(claudeFile, new Date('2026-11-17T09:01:00Z'), new Date('2026-11-17T09:01:00Z'));
  utimesSync(codexFile, new Date('2026-11-18T10:01:00Z'), new Date('2026-11-18T10:01:00Z'));
  const listed = await listCliSessions();
  assert.deepEqual(
    listed.map(({ program, id, cwd, title }) => ({ program, id, cwd, title })),
    [
      { program: 'codex', id: CODEX_ID, cwd: '/work/harbor', title: 'Add a health check' },
      { program: 'claude', id: CLAUDE_ID, cwd: '/work/atlas', title: 'Fix the CSV parser' },
    ],
  );
  // Read back: the user's words and the answers, in order; meta lines, helpers, tool results and thoughts left out.
  const claude = await readCliSession('claude', CLAUDE_ID);
  assert.deepEqual(claude?.said.map(({ role, text }) => [role, text]), [
    ['user', 'Fix the parser, please.'],
    ['agent', 'Fixed: it splits on commas.'],
  ]);
  const codex = await readCliSession('codex', CODEX_ID);
  assert.deepEqual(codex?.said.map(({ role, text }) => [role, text]), [
    ['user', 'Add a health check\nto the server'],
    ['agent', 'Added /healthz.'],
  ]);
  assert.equal(await readCliSession('codex', '00000000-0000-4000-8000-000000000000'), null);
  assert.equal(await readCliSession('claude', '../etc'), null);
});

test('the folders worked in are offered by their project: a worktree counts for its repository, what is skipped or gone is left out, the last first', async () => {
  const { cliFolders } = await import('../src/main/cli-sessions.ts');
  const sessions = [
    { program: 'claude' as const, cwd: '/w/atlas', at: 10 },
    { program: 'codex' as const, cwd: '/w/atlas-feature', at: 40 },
    { program: 'claude' as const, cwd: '/w/gone', at: 50 },
    { program: 'claude' as const, cwd: '/w/open/src', at: 60 },
    { program: 'claude' as const, cwd: '/w/quill', at: 30 },
    { program: 'claude' as const, cwd: '/w/atlas', at: 20 },
  ];
  const asked: string[] = [];
  const rootOf = (cwd: string): Promise<string | null> => {
    asked.push(cwd);
    return Promise.resolve(cwd === '/w/gone' ? null : cwd === '/w/atlas-feature' ? '/w/atlas' : cwd);
  };
  const found = await cliFolders(sessions, rootOf, (folder) => folder.startsWith('/w/open'));
  assert.deepEqual(found, [
    { folder: '/w/atlas', programs: ['claude', 'codex'], sessions: 3, at: 40 },
    { folder: '/w/quill', programs: ['claude'], sessions: 1, at: 30 },
  ]);
  assert.deepEqual(asked, ['/w/atlas', '/w/atlas-feature', '/w/gone', '/w/quill'], 'each folder asked once, a skipped one never');
  assert.equal((await cliFolders(sessions, rootOf, () => false, 1)).length, 1);
  // Every program's folders from its logs (2026-12-04): Gemini CLI's two sessions in a worktree of Atlas, OpenCode's own.
  const logged = [...sessions, { program: 'gemini', cwd: '/w/atlas-feature', at: 70, count: 2 }, { program: 'opencode', cwd: '/w/harbor', at: 65, count: 1 }];
  assert.deepEqual(await cliFolders(logged, rootOf, (folder) => folder.startsWith('/w/open')), [
    { folder: '/w/atlas', programs: ['claude', 'codex', 'gemini'], sessions: 5, at: 70 },
    { folder: '/w/harbor', programs: ['opencode'], sessions: 1, at: 65 },
    { folder: '/w/quill', programs: ['claude'], sessions: 1, at: 30 },
  ]);
});
