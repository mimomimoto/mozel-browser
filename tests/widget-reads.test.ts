// What the dashboard's sources read (shared/widget-reads.ts, main/widget-sources.ts) and how a widget's steps make it its
// shape (shared/widget-pipe.ts), on recorded output:
//   tests/fixtures/widgets/gh-pr-list.json  `gh pr list --json number,title,isDraft,reviewDecision,statusCheckRollup,
//                                           updatedAt` of this repository (one draft; its url added from
//                                           the number, as `--json url` gives it)
//   tests/fixtures/widgets/kev.json         CISA's KEV feed of that day: its head, its oldest entry and its five newest
//   tests/fixtures/widgets/nettop.csv       `nettop -P -L 1 -x -J bytes_in,bytes_out` on this Mac (other lines cut)
//   tests/fixtures/ps/mozel-heavy.txt       `ps -axww -o pid=,ppid=,pgid=,rss=,%cpu=,command=` of a busy Mozel
// The check rollups of gh's other states are written from gh's documented fields (CheckRun, StatusContext), not recorded.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, symlinkSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AgentUsage } from '../src/shared/agent.ts';
import { pointer, runSteps, shapeOf, toShape } from '../src/shared/widget-pipe.ts';
import { ghPullArgs, ghPullRecords, glabMergeRecords, parseNettop, planRecords, usageByDay } from '../src/shared/widget-reads.ts';
import { BUILT_IN, type WidgetSpec } from '../src/shared/widgets.ts';
import { widgetReader, type SourceDeps } from '../src/main/widget-sources.ts';

const FIX = path.join(import.meta.dirname, 'fixtures');
const read = (name: string): string => readFileSync(path.join(FIX, name), 'utf8');
const spec = (id: string): WidgetSpec => structuredClone(BUILT_IN.find((one) => one.id === id)!);
const NOW = Date.parse('2026-11-21T12:00:00Z');

test('gh’s pull requests as records (recorded, and each state of the checks as gh documents it)', () => {
  const real = ghPullRecords(JSON.parse(read('widgets/gh-pr-list.json')), 'mozel');
  assert.deepEqual(real, [{ key: 'mozel#42', number: 42, title: '#42 feat(ui): add a compact layout for the settings page', subtitle: 'mozel', project: 'mozel', link: 'https://github.com/acme/atlas/pull/42', status: 'draft', time: '2026-11-21T20:55:28Z' }]);
  const base = { title: 't', url: 'https://github.com/o/r/pull/1', isDraft: false, updatedAt: '2026-11-21T10:00:00Z', reviewDecision: '' };
  const status = (fields: Record<string, unknown>): unknown => ghPullRecords([{ ...base, number: 1, ...fields }], 'r')[0]?.['status'];
  assert.equal(status({ statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }, { __typename: 'StatusContext', state: 'SUCCESS' }] }), 'ok');
  assert.equal(status({ statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }] }), 'failing');
  assert.equal(status({ statusCheckRollup: [{ __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: '' }] }), 'running');
  assert.equal(status({ statusCheckRollup: [], reviewDecision: 'CHANGES_REQUESTED' }), 'needs-you');
  assert.equal(status({ statusCheckRollup: [] }), undefined);
  // Not an https link, no number: not a row.
  assert.deepEqual(ghPullRecords([{ ...base, number: 2, url: 'javascript:alert(1)' }, { ...base, url: 'https://github.com/o/r/pull/3' }], 'r'), []);
  // The arguments are Mozel's, read only, whatever a spec says.
  assert.deepEqual(ghPullArgs('open', 30), ['pr', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,url,isDraft,updatedAt,reviewDecision,statusCheckRollup']);
  assert.deepEqual(glabMergeRecords([{ iid: 7, title: 'Fix it', web_url: 'https://gitlab.com/o/r/-/merge_requests/7', draft: true, updated_at: '2026-11-20T00:00:00Z' }], 'r'), [{ key: 'r!7', number: 7, title: '!7 Fix it', subtitle: 'r', project: 'r', link: 'https://gitlab.com/o/r/-/merge_requests/7', status: 'draft', time: '2026-11-20T00:00:00Z' }]);
});

test('the built-in pull requests: the newest change first, as a List’s items', () => {
  const rows = [...ghPullRecords([{ number: 4, title: 'older', url: 'https://github.com/o/r/pull/4', updatedAt: '2026-11-19T00:00:00Z' }], 'said'), ...ghPullRecords(JSON.parse(read('widgets/gh-pr-list.json')), 'mozel')];
  const data = shapeOf(spec('w-prs'), new Map([['prs', { rows }]]), NOW);
  assert.equal(data.shape, 'items');
  if (data.shape !== 'items') return;
  assert.deepEqual(data.items.map((item) => [item.title.slice(0, 3), item.subtitle, item.status ?? null]), [['#42', 'mozel', 'draft'], ['#4 ', 'said', null]]);
});

test('a JSON feed through a web source’s pointers and the built-in KEV steps: the newest first, 30 at most (recorded)', () => {
  const kev = spec('w-kev');
  const source = kev.sources[0]!;
  assert.equal(source.kind, 'web');
  if (source.kind !== 'web') return;
  const feed = JSON.parse(read('widgets/kev.json')) as unknown;
  const list = pointer(feed, source.at!) as unknown[];
  const rows = list.map((entry) => Object.fromEntries(Object.entries(source.fields!).map(([name, at]) => [name, pointer(entry, at)])));
  const data = shapeOf(kev, new Map([['kev', { rows }]]), NOW);
  assert.equal(data.shape, 'items');
  if (data.shape !== 'items') return;
  assert.equal(data.items.length, 6);
  // Within a day the feed's own order stands (the sort keeps it).
  assert.deepEqual(data.items[0], { key: 'CVE-2026-129448', title: 'Apache Roller', subtitle: 'CVE-2026-129448', link: 'https://nvd.nist.gov/vuln/detail/CVE-2026-129448', time: '2026-11-20' });
  assert.equal(data.items.at(-1)!.title, 'Zyxel Multiple Products');
});

test('nettop’s lines (recorded): bytes of open connections by process id; the name nettop cut is not kept', () => {
  const bytes = parseNettop(read('widgets/nettop.csv'));
  assert.deepEqual(bytes.get(22925), { in: 25360, out: 6406 });
  assert.deepEqual(bytes.get(57443), { in: 2795918, out: 122274 });
  assert.equal(bytes.size, 11);
});

test('Mozel’s turns by day: today against yesterday until now, never yesterday’s whole day', () => {
  const at = (iso: string): number => Date.parse(iso);
  const now = new Date(2026, 10, 21, 9, 0).getTime();
  const turns = [
    { at: new Date(2026, 10, 20, 8, 0).getTime(), tokens: 100 },
    { at: new Date(2026, 10, 20, 20, 0).getTime(), tokens: 900 },
    { at: new Date(2026, 10, 21, 8, 30).getTime(), tokens: 150 },
  ];
  void at;
  const rows = usageByDay(turns, 'tokens', 14, now);
  assert.equal(rows.length, 14);
  assert.deepEqual([rows.at(-2)!['y'], rows.at(-2)!['untilNow'], rows.at(-1)!['y'], rows.at(-1)!['x']], [1000, 100, 150, 'Today']);
  const today = shapeOf(spec('w-tokens-today'), new Map([['turns', { rows, unit: 'tokens', vs: 'yesterday' }]]), now);
  assert.deepEqual(today.shape === 'value' && [today.value, today.delta], [150, { value: 50, vs: 'yesterday', good: 'neither' }]);
  const daily = shapeOf(spec('w-tokens-daily'), new Map([['turns', { rows, unit: 'tokens' }]]), now);
  assert.equal(daily.shape === 'series' && daily.series[0]!.points.length, 14);
});

test('the plans’ usage as a meter’s rows: the shorter window first; a model’s own week only when it binds', () => {
  const usage: AgentUsage[] = [
    {
      driver: 'claude',
      plan: 'Max plan',
      unavailable: false,
      at: NOW,
      windows: [
        { key: 'seven_day', name: 'the week', short: 'Week', minutes: 10_080, scoped: false, used: 34, resetsAt: null, state: 'ok' },
        { key: 'five_hour', name: '5 hours', short: '5h', minutes: 300, scoped: false, used: 12, resetsAt: null, state: 'ok' },
        { key: 'model:opus', name: 'the week of Opus', short: 'Opus', minutes: 10_080, scoped: true, used: 5, resetsAt: null, state: 'ok' },
      ],
    },
    { driver: 'codex', plan: null, unavailable: true, at: NOW, windows: [] },
  ];
  // Codex says its plan has no figure here: its row says so, it is not left out (2026-12-04).
  assert.deepEqual(planRecords(usage, 'all', NOW).map((row) => [row['group'], row['label'], row['value']]), [['Claude Code · Max plan', '5h', 12], ['Claude Code · Max plan', 'Week', 34], ['Codex', 'Plan', 0]]);
  assert.deepEqual(planRecords(usage, 'codex', NOW).map((row) => [row['note'], row['quiet']]), [['Not reported by Codex', true]]);
});

test('the shapes keep their limits and their text plain: 50 items, https links only, control characters out', () => {
  const rows = Array.from({ length: 80 }, (_, i) => ({ key: `k${i}`, title: `Row\u0007 ${i}`, link: i === 0 ? 'http://example.org' : 'https://example.org', status: i === 1 ? 'exploded' : 'ok' }));
  const data = toShape({ shape: 'items', view: { form: 'list' }, title: 'x' }, rows, {}, NOW);
  assert.equal(data.shape === 'items' && data.items.length, 50);
  if (data.shape !== 'items') return;
  assert.equal(data.items[0]!.link, undefined);
  assert.equal(data.items[1]!.status, undefined);
  assert.equal(data.items[0]!.title, 'Row 0');
  assert.throws(() => toShape({ shape: 'text', view: { form: 'text' }, title: 'x' }, [], {}, NOW), /model/);
  assert.throws(() => runSteps({ sources: [{ id: 'a', kind: 'test', name: 'x' }], transform: [{ step: 'summarise', prompt: 'x', maxLines: 1, cite: true }] }, new Map(), NOW), /not in this version/);
});

// ----- the reader, with its programs and its network given ----------------------------------------------------------------

const deps = (over: Partial<SourceDeps>): SourceDeps => ({
  mainPid: 10466,
  electron: () => [],
  tabs: () => [],
  agents: () => [],
  terminals: () => [],
  turns: () => Promise.resolve({ records: [] }),
  agentCount: () => 0,
  usage: () => [],
  hostOf: () => Promise.resolve('github' as const),
  program: (name) => Promise.resolve(`/usr/local/bin/${name}`),
  environment: () => Promise.resolve({ PATH: '/usr/bin' }),
  fetch: () => Promise.resolve({ status: 404, text: '', etag: null, bytes: 0 }),
  wait: () => Promise.resolve(),
  ...over,
});

test('memory by tree from one ps (recorded): Mozel itself, Browsing with its tabs, each agent and terminal by name', async () => {
  const TABS = [11721, 11722, 11723, 11724, 11725, 11726, 11727, 11728, 11729, 11730];
  const reader = widgetReader(deps({
    ps: () => Promise.resolve(read('ps/mozel-heavy.txt')),
    electron: () => [{ pid: 10471, type: 'GPU', name: 'GPU' }, { pid: 10472, type: 'Utility', name: 'Network Service' }, ...TABS.map((pid) => ({ pid, type: 'Tab', name: '' }))],
    tabs: () => TABS.map((pid, i) => ({ pid, itemId: `tab-${i}` })),
    agents: () => [{ threadId: 't1', title: 'Fix the login flow', pid: 11118, itemId: 'item-1' }],
    terminals: () => [{ title: 'npm run dev', pid: 13004, itemId: 'item-2' }],
  }));
  const outcome = await reader(spec('w-memory').sources[0]!, spec('w-memory'), { projects: [], memo: {} });
  const rows = outcome.read!.rows;
  assert.deepEqual(rows.map((row) => row['label']).sort(), ['Browsing', 'Fix the login flow', 'Mozel itself', 'Other programs', 'npm run dev']);
  const browsing = rows.find((row) => row['label'] === 'Browsing')!;
  assert.equal(browsing['note'], '10 tabs');
  assert.deepEqual(rows.find((row) => row['label'] === 'Fix the login flow')!['open'], { tab: 'item-1' });
  assert.ok(rows.every((row, i) => i === 0 || Number(rows[i - 1]!['memory']) >= Number(row['memory'])));
  assert.equal(outcome.read!.unit, 'bytes');
  assert.equal(outcome.activity, undefined);
});

test('the network by tree: two nettop reads a second apart the first time; a count that went down is counted from nothing', { skip: process.platform !== 'darwin' && 'nettop is macOS’s' }, async () => {
  const reads = [read('widgets/nettop.csv'), read('widgets/nettop.csv').replace('Electron.57443,2795918,122274', 'Electron.57443,3795918,122274').replace('Mozel Helper.22925,25360,6406', 'Mozel Helper.22925,100,6406')];
  const ps = ' 57443 1 57443 100000 1.0 /x/Electron.app/Contents/MacOS/Electron .\n 22925 57443 57443 5000 0.0 /x/Mozel Helper.app/Contents/MacOS/Mozel Helper --type=renderer\n';
  let waited = 0;
  const reader = widgetReader(deps({ mainPid: 57443, ps: () => Promise.resolve(ps), nettop: () => Promise.resolve(reads.shift()!), wait: (ms) => {
    waited += ms;
    return Promise.resolve();
  }, now: () => NOW, tabs: () => [{ pid: 22925, itemId: 'tab-1' }], electron: () => [{ pid: 22925, type: 'Tab', name: '' }] }));
  const memo: Record<string, unknown> = {};
  const network = spec('w-network');
  const outcome = await reader(network.sources[0]!, network, { projects: [], memo });
  assert.equal(waited, 1_000);
  const rows: Record<string, unknown> = Object.fromEntries(outcome.read!.rows.map((row): [string, unknown] => [String(row['label']), row['network']]));
  // 1 000 000 bytes more in for Mozel's main process in the half second the clock allows; the tab's count went down.
  assert.deepEqual(rows, { 'Mozel itself': 2_000_000, Browsing: 0 });
  assert.equal(outcome.read!.unit, 'bytes/s');
  assert.ok(memo['nettop']);
});

test('gh: Mozel’s own arguments in each GitHub project’s folder, every read in the Activity, failures too', async () => {
  const calls: Array<{ program: string; args: readonly string[]; cwd: string }> = [];
  const reader = widgetReader(deps({
    hostOf: (folder) => Promise.resolve(folder.endsWith('said') ? ('other' as const) : ('github' as const)),
    run: (program, args, cwd) => {
      calls.push({ program, args, cwd });
      return Promise.resolve(cwd.endsWith('broken') ? { code: 1, stdout: '', stderr: 'HTTP 401: Bad credentials\n', ms: 5 } : { code: 0, stdout: read('widgets/gh-pr-list.json'), stderr: '', ms: 12 });
    },
  }));
  const prs = spec('w-prs');
  const outcome = await reader(prs.sources[0]!, prs, { projects: [{ name: 'mozel', folder: '/p/mozel' }, { name: 'said', folder: '/p/said' }], memo: {} });
  assert.deepEqual(calls, [{ program: '/usr/local/bin/gh', args: ghPullArgs('open', 30), cwd: '/p/mozel' }]);
  assert.equal(outcome.read!.rows.length, 1);
  assert.deepEqual(outcome.activity, [{ kind: 'read', what: 'gh pr list · mozel', ms: 12, bytes: Buffer.byteLength(read('widgets/gh-pr-list.json')), ok: true, note: '' }]);
  await assert.rejects(reader(prs.sources[0]!, prs, { projects: [{ name: 'broken', folder: '/p/broken' }], memo: {} }), (error: Error & { activity?: unknown[] }) => error.message === 'HTTP 401: Bad credentials' && error.activity?.length === 1);
  const none = widgetReader(deps({ program: () => Promise.resolve(null) }));
  await assert.rejects(none(prs.sources[0]!, prs, { projects: [], memo: {} }), /gh is not on this Mac/);
});

test('a feed: robots.txt first (once a day), then the address with its ETag; a 304 keeps the body; robots that refuse stop it', async () => {
  const asked: Array<{ url: string; headers: Record<string, string> }> = [];
  const feed = read('widgets/kev.json');
  let robots = 'User-agent: *\nDisallow: /core/\n';
  const reader = widgetReader(deps({
    now: () => NOW,
    fetch: (url, headers) => {
      asked.push({ url, headers });
      if (url.endsWith('/robots.txt')) return Promise.resolve({ status: 200, text: robots, etag: null, bytes: robots.length });
      return Promise.resolve(headers['If-None-Match'] === '"v1"' ? { status: 304, text: '', etag: '"v1"', bytes: 0 } : { status: 200, text: feed, etag: '"v1"', bytes: feed.length });
    },
  }));
  const kev = spec('w-kev');
  const memo: Record<string, unknown> = {};
  const first = await reader(kev.sources[0]!, kev, { projects: [], memo });
  const second = await reader(kev.sources[0]!, kev, { projects: [], memo });
  assert.deepEqual(asked.map((one) => [one.url.replace('https://www.cisa.gov', ''), one.headers['If-None-Match'] ?? null]), [['/robots.txt', null], ['/sites/default/files/feeds/known_exploited_vulnerabilities.json', null], ['/sites/default/files/feeds/known_exploited_vulnerabilities.json', '"v1"']]);
  assert.equal(first.read!.rows.length, 6);
  assert.deepEqual(second.read!.rows, first.read!.rows);
  assert.deepEqual(second.activity!.map((entry) => [entry.what, entry.note]), [['www.cisa.gov', '304 Not Modified']]);
  // A site whose robots.txt says no is not fetched.
  robots = 'User-agent: *\nDisallow: /sites/\n';
  asked.length = 0;
  await assert.rejects(reader(kev.sources[0]!, kev, { projects: [], memo: {} }), /robots\.txt does not allow/);
  assert.deepEqual(asked.map((one) => one.url.replace('https://www.cisa.gov', '')), ['/robots.txt']);
});

test('lockfiles: a plain file in each project only, never a link that leads out', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-lock-')));
  for (const name of ['a', 'b', 'outside']) mkdirSync(path.join(base, name));
  writeFileSync(path.join(base, 'a', 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/aedes': { version: '1.1.0' } } }));
  writeFileSync(path.join(base, 'outside', 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/secret': { version: '1.0.0' } } }));
  symlinkSync(path.join(base, 'outside', 'package-lock.json'), path.join(base, 'b', 'package-lock.json'));
  const reader = widgetReader(deps({}));
  const lock = spec('w-advisories').sources[1]!;
  const outcome = await reader(lock, spec('w-advisories'), { projects: [{ name: 'a', folder: path.join(base, 'a') }, { name: 'b', folder: path.join(base, 'b') }], memo: {} });
  assert.deepEqual(outcome.read!.rows, [{ project: 'a', package: 'aedes', version: '1.1.0' }]);
});
