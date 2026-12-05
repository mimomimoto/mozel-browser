// The host that stands in for one without an adapter, in tests (main/host-stand-in.ts): what its file says is what the
// registry's card, its summaries and its tasks say; the card's roots are the folders the sidebar shows under its mark.
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AgentHostRegistry } from '../src/main/agent-hosts.ts';
import { standInHost, standInHostId, standInLine, type StandInSpec } from '../src/main/host-stand-in.ts';

const marksDir = path.join(process.cwd(), 'assets/hosts');

function specFile(spec: StandInSpec): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-stand-in-'));
  const file = path.join(dir, 'host.json');
  writeFileSync(file, JSON.stringify(spec));
  return file;
}

const SPEC: StandInSpec = {
  hostId: 'orca',
  version: '0.4.0',
  projects: [
    { id: 'p1', title: 'Atlas', root: '/tmp/stand-in/atlas' },
    { id: 'p2', title: 'Lantern', root: '/tmp/stand-in/lantern' },
  ],
  threads: [
    { id: 'a1', projectId: 'p1', title: 'Rewrite the import pipeline', providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'running' },
    { id: 'a2', projectId: 'p2', title: 'Fix the flaky drag test', providerInstanceId: 'codex', model: 'gpt-5.5-codex', status: 'idle' },
    { id: 'a3', projectId: 'nowhere', title: 'An orphan', status: 'idle' },
  ],
};

test('the variable names the host; without it, or with a file that says no host, there is none', () => {
  assert.equal(standInHostId({}), null);
  assert.equal(standInHostId({ MOZEL_HOST_STAND_IN: '/nowhere/host.json' }), null);
  assert.equal(standInHostId({ MOZEL_HOST_STAND_IN: specFile({ hostId: 'zed' as never }) }), null);
  assert.equal(standInHostId({ MOZEL_HOST_STAND_IN: specFile(SPEC) }), 'orca');
});

test('a line of the file’s: the provider and model stand in the summary’s runsOn, a running thread works', () => {
  const now = 1_700_000_000_000;
  const running = standInLine('orca', SPEC.threads![0]!, now);
  assert.equal(running.threadId, 'orca-a1');
  assert.equal(running.providerInstanceId, 'claude');
  assert.equal(running.model, 'claude-haiku-5-5');
  assert.equal(running.status, 'running');
  assert.equal(running.workingSince, now - 60_000);
  const idle = standInLine('orca', SPEC.threads![1]!, now);
  assert.equal(idle.status, 'idle');
  assert.equal(idle.workingSince, null);
  const bare = standInLine('orca', SPEC.threads![2]!, now);
  assert.equal(bare.providerInstanceId, 'claude');
  assert.equal(bare.model, null);
});

test('the host from its file: projects, threads in their projects (an orphan left out), summaries, tasks, the card’s roots; the file read again when it changes', async () => {
  const file = specFile(SPEC);
  let told = 0;
  const host = standInHost(file, () => told++);
  assert.ok(host);
  try {
    assert.equal(host.id, 'orca');
    assert.equal(host.name, 'Orca');
    assert.equal(host.on, true);
    assert.equal(host.state().kind, 'connected');
    assert.equal(host.state().version, '0.4.0');
    assert.deepEqual(host.projectList().map((one) => one.root), ['/tmp/stand-in/atlas', '/tmp/stand-in/lantern']);
    assert.deepEqual(host.threads().map((one) => [one.threadId, one.root]), [['orca-a1', '/tmp/stand-in/atlas'], ['orca-a2', '/tmp/stand-in/lantern']]);
    assert.equal(host.owns('orca-a1'), true);
    assert.equal(host.owns('orca-a3'), true, 'the orphan is still its own');
    assert.equal(host.working(), true);
    const summaries = host.summaries();
    assert.deepEqual(summaries.map((one) => [one.id, one.status, one.runsOn]), [
      ['orca-a1', 'working', { agent: 'claude', model: 'claude-haiku-5-5' }],
      ['orca-a2', 'idle', { agent: 'codex', model: 'gpt-5.5-codex' }],
    ]);
    const tasks = host.tasks((threadId) => (threadId === 'orca-a1' ? 'tab-1' : null));
    assert.deepEqual(tasks.map((one) => [one.threadId, one.root, one.tabId]), [['orca-a1', '/tmp/stand-in/atlas', 'tab-1'], ['orca-a2', '/tmp/stand-in/lantern', null]]);
    await assert.rejects(host.send('orca-a1', { text: 'x', steer: false }), /stand-in/);

    const hosts = new AgentHostRegistry({ enabled: (hostId) => hostId === 'orca', marksDir });
    hosts.add(host);
    await hosts.readMarks();
    const [card] = hosts.cards();
    assert.ok(card);
    assert.equal(card.enabled, true);
    assert.deepEqual(card.roots, ['/tmp/stand-in/atlas', '/tmp/stand-in/lantern']);
    assert.match(card.mark ?? '', /^data:image\/png;base64,/);

    // The file changes: the host is away, and says so; its roots are none (its list is stale), its rows still its own.
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ ...SPEC, kind: 'not-running' }));
    renameSync(tmp, file);
    const until = Date.now() + 3_000;
    while (host.state().kind !== 'not-running' && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(host.state().kind, 'not-running');
    assert.equal(host.whyNot(), 'Orca is not running');
    assert.ok(told >= 1, 'the change was told');
    assert.deepEqual(hosts.cards()[0]!.roots, []);
    assert.equal(host.owns('orca-a1'), true);

    // Off: no card says it is on, and the registry's launcher has nothing.
    writeFileSync(tmp, JSON.stringify({ ...SPEC, enabled: false }));
    renameSync(tmp, file);
    const until2 = Date.now() + 3_000;
    while (host.on && Date.now() < until2) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(host.on, false);
    assert.equal(host.state().kind, 'off');
    assert.equal(hosts.launcher(), null);
  } finally {
    host.stop();
  }
});
