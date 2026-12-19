// What a profile held of the settings Mozel no longer has is kept once in a file of its own (main/removed-settings.ts):
// readable by the user only, without any secret, never written twice, and not at all where there is nothing to keep.

import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { keepRemovedSettings, removedSettingsFile } from '../src/main/removed-settings.ts';

const profile = (): string => realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-removed-')));
const TOKEN = 'b'.repeat(48);
const RULE = 'a'.repeat(64);

test('an old profile’s prompts, presets, rules and keys are written once, readable by the user only, and no secret is among them', async () => {
  const dir = profile();
  writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({
      version: 6,
      savedPrompts: [{ name: 'review', text: 'Review $ARGUMENTS for bugs.' }],
      agentPresets: [
        { id: 'shell', name: 'Shell', kind: 'shell', command: '', args: [] },
        { id: 'claude', name: 'Claude Code', kind: 'agent', command: 'claude', args: [] },
        { id: 'opus', name: 'Claude Opus', kind: 'agent', command: 'claude', args: ['--model', 'opus'], use: 'Reviews', env: ['ANTHROPIC_BASE_URL=https://example.test', 'SOME_TOKEN=secret-value'] },
      ],
    }),
  );
  writeFileSync(
    path.join(dir, 'door.json'),
    JSON.stringify({
      version: 1,
      port: 51000,
      hooks: [{ id: RULE, title: 'Triage', prompt: 'Triage\nwhat came in', presetId: 'claude', folder: '/work/atlas', isolation: 'worktree', createdAt: 5 }],
      keys: [
        { id: 'abcdef012345', name: 'My terminal', level: 'tasks', token: TOKEN, createdAt: 6, via: 'key', expiresAt: null },
        { id: 'abcdef012346', name: 'The mozel command', level: 'tasks', token: 'c'.repeat(48), createdAt: 7, via: 'key', expiresAt: null, command: true },
      ],
      bridge: 'd'.repeat(48),
    }),
  );
  const now = new Date(2026, 11, 3, 9, 30);
  const file = await keepRemovedSettings(dir, now);
  assert.equal(file, path.join(dir, 'removed-settings-2026-12-03.json'));
  assert.equal(removedSettingsFile(now), 'removed-settings-2026-12-03.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const kept = readFileSync(file, 'utf8');
  for (const secret of [TOKEN, 'c'.repeat(48), 'd'.repeat(48), RULE, 'secret-value', 'https://example.test']) assert.equal(kept.includes(secret), false, secret);
  const read = JSON.parse(kept) as Record<string, unknown>;
  assert.deepEqual(read['savedPrompts'], [{ name: 'review', text: 'Review $ARGUMENTS for bugs.' }]);
  // Mozel's own presets as they came are not the user's: only the one the user made.
  assert.deepEqual(read['presets'], [{ id: 'opus', name: 'Claude Opus', kind: 'agent', command: 'claude', args: ['--model', 'opus'], use: 'Reviews', envNames: ['ANTHROPIC_BASE_URL', 'SOME_TOKEN'] }]);
  assert.deepEqual(read['doorRules'], [{ title: 'Triage', prompt: 'Triage\nwhat came in', presetId: 'claude', folder: '/work/atlas', isolation: 'worktree', createdAt: 5 }]);
  assert.deepEqual(read['doorKeys'], [
    { name: 'My terminal', level: 'tasks', via: 'key', createdAt: 6, expiresAt: null, mozelCommand: false },
    { name: 'The mozel command', level: 'tasks', via: 'key', createdAt: 7, expiresAt: null, mozelCommand: true },
  ]);
  // The old files are left as they were.
  assert.ok(readFileSync(path.join(dir, 'door.json'), 'utf8').includes(TOKEN));
  // Once: a later start, another day, writes nothing more.
  assert.equal(await keepRemovedSettings(dir, new Date(2026, 11, 4)), null);
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith('removed-settings-')), ['removed-settings-2026-12-03.json']);
});

test('nothing to keep, nothing written: a new profile, or one that held only Mozel’s own presets', async () => {
  const empty = profile();
  assert.equal(await keepRemovedSettings(empty), null);
  const plain = profile();
  writeFileSync(path.join(plain, 'settings.json'), JSON.stringify({ version: 6, theme: 'dark', savedPrompts: [], agentPresets: [{ id: 'shell', name: 'Shell', kind: 'shell', command: '', args: [] }, { id: 'claude', name: 'Claude Code', kind: 'agent', command: 'claude', args: [] }] }));
  writeFileSync(path.join(plain, 'door.json'), JSON.stringify({ version: 1, port: 51000, keys: [], clients: [] }));
  assert.equal(await keepRemovedSettings(plain), null);
  assert.deepEqual(readdirSync(plain).filter((name) => name.startsWith('removed-settings-')), []);
  assert.equal(await keepRemovedSettings(path.join(plain, 'not-there')), null);
});
