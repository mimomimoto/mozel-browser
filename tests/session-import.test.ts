// A past session of Claude Code's or Codex's goes to a linked host, never to Mozel's engine (main/session-import.ts):
// which host takes it, the folder T3 Code's scan files it under, the thread T3 made of it (its id as T3's
// AgentSessionImporter names it), and why none was made.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentHostId, HostProject } from '../src/shared/agent-hosts.ts';
import { IMPORT_HOSTS_WORDS, importedThreadOf, importHostFor, importRootOf, notTakenWords, T3_IMPORT_WINDOW_MS } from '../src/main/session-import.ts';

interface Fake {
  id: AgentHostId;
  name: string;
  on: boolean;
  whyNot: () => string | null;
  importSession?: () => Promise<{ threadId: string; brought: number }>;
  projectOfRoot: (root: string) => HostProject | null;
}
const host = (id: AgentHostId, shape: { on?: boolean; why?: string | null; imports?: boolean; roots?: string[] } = {}): Fake => ({
  id,
  name: { t3: 'T3 Code', orca: 'Orca' }[id],
  on: shape.on ?? true,
  whyNot: () => shape.why ?? null,
  ...(shape.imports === false ? {} : { importSession: () => Promise.resolve({ threadId: `${id}-x`, brought: 1 }) }),
  projectOfRoot: (root) => ((shape.roots ?? []).includes(root) ? ({ id: 'p', root } as unknown as HostProject) : null),
});
const picked = (answer: ReturnType<typeof importHostFor<Fake>>): string => ('host' in answer ? answer.host.id : `why: ${answer.why}`);

test('the host chosen on the desk takes the session where it can; else one that knows the folder; else the first linked', () => {
  assert.equal(picked(importHostFor([host('t3'), host('orca')], 'orca', ['/work/atlas'])), 'orca');
  assert.equal(picked(importHostFor([host('t3'), host('orca', { roots: ['/work/atlas'] })], null, ['/work/atlas'])), 'orca');
  assert.equal(picked(importHostFor([host('t3'), host('orca', { roots: ['/work/atlas'] })], null, ['/work/other'])), 't3');
  // A chosen host that is away, or that cannot take one in (no import of Mozel's), gives way to one that can.
  assert.equal(picked(importHostFor([host('t3'), host('orca', { why: 'Orca is not running' })], 'orca')), 't3');
  assert.equal(picked(importHostFor([host('t3'), host('orca', { imports: false })], 'orca')), 't3');
});

test('with no host that can take it now, the words say why: the host that could, else what to turn on', () => {
  assert.equal(picked(importHostFor([host('t3', { why: 'T3 Code is not running: open it' })], null)), 'why: T3 Code is not running: open it');
  assert.equal(picked(importHostFor([host('t3', { on: false }), host('orca', { imports: false })], null)), `why: ${IMPORT_HOSTS_WORDS}`);
  assert.equal(picked(importHostFor([], null)), `why: ${IMPORT_HOSTS_WORDS}`);
  assert.match(IMPORT_HOSTS_WORDS, /T3 Code or Orca/);
});

test('T3’s scan files the session under its own folder, its repository’s main checkout, or the candidate that holds it', () => {
  const scan = [
    { path: '/work/atlas', projectId: 'p1' },
    { path: '/work/atlas/tools', projectId: null },
    { path: '/elsewhere', projectId: null },
  ];
  assert.deepEqual(importRootOf(scan, ['/work/atlas/tools']), { root: '/work/atlas/tools', projectId: null });
  // A worktree's session: counted toward its main checkout (the last root Mozel found).
  assert.deepEqual(importRootOf(scan, ['/work/.wt/atlas-1', '/work/atlas']), { root: '/work/atlas', projectId: 'p1' });
  // A folder below a candidate that T3 lists only as the candidate.
  assert.deepEqual(importRootOf(scan, ['/work/atlas/src/deep/']), { root: '/work/atlas', projectId: 'p1' });
  // Nothing in the scan: the repository's main checkout, else the folder itself.
  assert.deepEqual(importRootOf([], ['/new/place/sub', '/new/place']), { root: '/new/place', projectId: null });
  assert.deepEqual(importRootOf([], ['/new/place']), { root: '/new/place', projectId: null });
  assert.deepEqual(importRootOf([{ path: '/work/atlas-old', projectId: 'p9' }], ['/work/atlas']), { root: '/work/atlas', projectId: null });
});

test('the thread T3 made of a session is found by its id (import:<instance>:<session id>), Claude’s and Codex’s', () => {
  const claude = '11111111-2222-4333-8444-555555555555';
  const codex = '019a0000-1111-4222-8333-444455556666';
  const listed = ['6d9a0b51-0000-4000-8000-000000000001', `import:claudeAgent:${claude}`, `import:codex:${codex}`, `import:claudeWork:99${claude}`];
  assert.equal(importedThreadOf(listed, claude), `import:claudeAgent:${claude}`);
  assert.equal(importedThreadOf(listed, codex), `import:codex:${codex}`);
  assert.equal(importedThreadOf(listed, '22222222-2222-4333-8444-555555555555'), null);
  // A thread of T3's own with the id inside its name is not the import.
  assert.equal(importedThreadOf([`thread:${claude}`], claude), null);
});

test('no thread made: an older session is said as T3’s 30 days, a recent one as what T3 skipped', () => {
  const now = Date.UTC(2026, 10, 28, 12);
  assert.equal(T3_IMPORT_WINDOW_MS, 30 * 86_400_000);
  assert.match(notTakenWords(now - 31 * 86_400_000, 0, now), /^T3 Code takes in only sessions of the last 30 days, and this one was last written on Oct 28, 2026$/);
  assert.equal(notTakenWords(now - 86_400_000, 2, now), 'T3 Code did not take this session in (it skipped 2 sessions of this project)');
  assert.equal(notTakenWords(now - 86_400_000, 1, now), 'T3 Code did not take this session in (it skipped 1 session of this project)');
  assert.equal(notTakenWords(now, 0, now), 'T3 Code did not take this session in');
});
