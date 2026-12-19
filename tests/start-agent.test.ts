// The new-conversation screens' data: which of a provider's models the agent menu shows (the
// stand-in's recorded catalog: Claude's thirteen and Codex's ten), the preset a desk's start is kept under, a prompt
// link's preset as the chip's choice, a project card's "when", and the desk's last agent kept over a restart.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chipModelName, modelFamily, shownModels } from '../src/shared/mozel-ai.ts';
import { childPlace, choiceOfPreset, lastWords, presetFor } from '../src/shared/start-agent.ts';
import { TaskManager } from '../src/main/tasks.ts';

const config = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 't3', 'server-config.json'), 'utf8')) as { config: { providers: Array<{ instanceId: string; models: Array<{ slug: string; name: string; isDefault?: boolean }> }> } };
const modelsOf = (instanceId: string) => config.config.providers.find((one) => one.instanceId === instanceId)!.models.map((one) => ({ id: one.slug, name: one.name, isDefault: one.isDefault === true }));

test('a model’s family and version are read from its name', () => {
  assert.deepEqual(modelFamily('Claude Opus 5.5'), { family: 'claude opus', version: [5, 5] });
  assert.deepEqual(modelFamily('GPT-6.1 Terra'), { family: 'gpt terra', version: [6, 1] });
  assert.deepEqual(modelFamily('GPT-6-Astra'), { family: 'gpt astra', version: [6] });
  assert.deepEqual(modelFamily('Its own default'), { family: 'its own default', version: [] });
  assert.equal(chipModelName('Claude Haiku 5.5'), 'Haiku 5.5');
  assert.equal(chipModelName('GPT-6-Luna'), 'GPT-6-Luna');
});

test('a long list shows the newest of each family and the default, in the host’s order; the rest is folded', () => {
  const claude = shownModels(modelsOf('claudeAgent'));
  assert.deepEqual(claude.shown.map((one) => one.name), ['Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Fable 5.1', 'Claude Haiku 5.5']);
  assert.equal(claude.more.length, 9);
  const codex = shownModels(modelsOf('codex'));
  assert.deepEqual(codex.shown.map((one) => one.name), ['GPT-6.2-Sol', 'GPT-6.2-Astra', 'GPT-6.1 Terra', 'GPT-6-Astra', 'GPT-6-Luna']);
  assert.equal(codex.more.length, 5);
  // The chosen one stands although its family has a newer one.
  assert.ok(shownModels(modelsOf('claudeAgent'), ['claude-opus-4-6']).shown.some((one) => one.id === 'claude-opus-4-6'));
  // A short list is shown whole.
  assert.deepEqual(shownModels(modelsOf('claudeAgent').slice(0, 5)).more, []);
});

test('the preset a start is kept under follows the provider; a prompt link’s preset becomes the chip’s choice', () => {
  const presets = [
    { id: 'shell', command: 'zsh', args: [] },
    { id: 'claude', command: 'claude', args: [] },
    { id: 'codex', command: '/usr/local/bin/codex', args: [] },
  ];
  assert.equal(presetFor(presets, { hostId: 't3', instanceId: 'codex', model: null, effort: null }), 'codex');
  assert.equal(presetFor(presets, { hostId: 'orca', instanceId: 'claudeAgent', model: null, effort: null }), 'claude');
  assert.equal(presetFor(presets, null), 'shell');
  assert.equal(presetFor([], null), 't3');
  assert.deepEqual(choiceOfPreset(presets, 'codex', 'gpt-6-luna'), { hostId: 't3', instanceId: 'codex', model: 'gpt-6-luna', effort: null });
  assert.equal(choiceOfPreset(presets, 'shell', null), null);
  assert.equal(choiceOfPreset(presets, 'gone', null), null);
});

test('a project card says when it was last at work in days', () => {
  const now = new Date(2026, 10, 28, 9, 0).getTime();
  assert.equal(lastWords(new Date(2026, 10, 28, 0, 5).getTime(), now), 'Today');
  assert.equal(lastWords(new Date(2026, 10, 27, 23, 50).getTime(), now), 'Yesterday');
  assert.equal(lastWords(new Date(2026, 10, 25, 12, 0).getTime(), now), '3 days ago');
});

test('the desk’s last agent is kept with the last start, read back field by field', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'mozel-start-agent-'));
  const file = path.join(base, 'tasks.json');
  const make = () => new TaskManager({ file, promptsDir: path.join(base, 'prompts'), worktreesDir: path.join(base, 'worktrees'), scratchDir: path.join(base, 'scratch'), presets: () => [], startSession: () => ({ sessionId: 's', tabId: 't' }), session: () => undefined, endSession: () => undefined, changed: () => undefined });
  const one = make();
  await one.load();
  one.rememberStart({ presetId: 'codex', isolation: 'worktree', access: 'supervised', plan: false, model: null, agent: { hostId: 't3', instanceId: 'codex', model: 'gpt-6-luna', effort: 'high' } });
  await one.flush();
  const again = make();
  await again.load();
  assert.deepEqual(again.lastStart(), { presetId: 'codex', isolation: 'worktree', access: 'supervised', plan: false, model: null, agent: { hostId: 't3', instanceId: 'codex', model: 'gpt-6-luna', effort: 'high' } });
  // A choice that is no choice (an unknown host) is not kept: the host's own default.
  again.rememberStart({ presetId: 'codex', isolation: 'local', access: null, plan: true, model: null, agent: { hostId: 'nobody', instanceId: 'x', model: null, effort: null } as never });
  assert.equal(again.lastStart()?.agent, undefined);
});

test('a lead’s child begins in the lead’s host, in the project where that host makes no worktree', () => {
  // An Orca chat's child: Orca alone, in the project, on top of nothing (Orca makes no worktree for a chat).
  assert.deepEqual(childPlace({ hostId: 'orca', worktree: false }, false), { host: 'orca', isolation: 'local', onTop: null });
  // A T3 thread's child: T3 alone, in a worktree as the lead asked.
  assert.deepEqual(childPlace({ hostId: 't3', worktree: true }, false), { host: 't3' });
  // A task for another project goes to the host that knows that folder; a lead of no host's names none.
  assert.deepEqual(childPlace({ hostId: 'orca', worktree: false }, true), {});
  assert.deepEqual(childPlace(null, false), {});
});
