// The dashboard's usage from Orca and the agents' own logs. Plan usage from Orca's rate limits (`accounts.list`, in its
// bundled code's shape); the tokens from synthetic Claude Code and Codex logs in a home of the test's own (never the
// real one), by day, model and project; and Orca's analytics not added on top of the logs that already hold them.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { CATALOG } from '../src/shared/dash-gallery.ts';
import { BUILT_IN, type WidgetSpec } from '../src/shared/widgets.ts';
import { launchMozel, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let orca: FakeOrca;
let base = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type State = { data: { shape: string; value?: number | null; items?: Array<{ key: string; label: string; value: number | null; group?: string }> } | null };
const stateOf = async (id: string): Promise<State | null> => ((await bridge('dashboard:get')) as { states: Record<string, State> }).states[id] ?? null;
const spec = (id: string): WidgetSpec => structuredClone([...BUILT_IN, ...CATALOG.map((one) => one.spec)].find((one) => one.id === id)!);

/** The synthetic logs (tests/fixtures/agent-logs/) with their times minutes ago (`T-5H` five minutes ago): all today. */
function logsHome(dir: string): void {
  const fixtures = path.join(import.meta.dirname, '..', 'tests', 'fixtures', 'agent-logs');
  const timed = (name: string): string => readFileSync(path.join(fixtures, name), 'utf8').replace(/T-(\d+)([HM])/g, (_all, n: string, unit: string) => new Date(Date.now() - Number(n) * (unit === 'H' ? 60_000 : 1_000)).toISOString());
  const projects = path.join(dir, '.claude', 'projects', '-work-atlas');
  const sessions = path.join(dir, '.codex', 'sessions', '2026', '11', '28');
  mkdirSync(projects, { recursive: true });
  mkdirSync(sessions, { recursive: true });
  writeFileSync(path.join(projects, 's-1.jsonl'), timed('claude-session.jsonl'));
  writeFileSync(path.join(projects, 's-2.jsonl'), timed('claude-resumed.jsonl'));
  writeFileSync(path.join(sessions, 'rollout-new.jsonl'), timed('codex-rollout.jsonl'));
  writeFileSync(path.join(sessions, 'rollout-old.jsonl'), timed('codex-older.jsonl'));
}

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-dash-hosts-')));
  logsHome(path.join(base, 'logs-home'));
  // Orca's analytics on for Codex: the logs hold Codex already, so they are not asked for it nor added.
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 5, analytics: ['codexUsage'] });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await orca?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('Plan usage from Orca; tokens from the agents’ logs by day, model and project, counted once', async () => {
  test.setTimeout(120_000);
  const profile = path.join(base, 'profile');
  mkdirSync(profile, { recursive: true });
  const byProject: WidgetSpec = { ...spec('w-t-turns'), id: 'w-x-tokens-projects', title: 'Tokens by project', sources: [{ id: 't', kind: 'mozel.usage', of: 'tokens', by: ['project'], window: '7d' }] };
  // Plan usage made tall enough for its five rows (at its own size it draws the first three that fit).
  const plan: WidgetSpec = { ...spec('w-plan'), layout: { ...spec('w-plan').layout, size: 'XL' } };
  // And at its own small size: each program's fullest row alone.
  const small: WidgetSpec = { ...spec('w-plan'), id: 'w-x-plan-small' };
  const widgets = [spec('w-tokens-today'), plan, small, spec('w-t-tokens-models'), byProject];
  writeFileSync(path.join(profile, 'dashboard.json'), JSON.stringify({ board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['launcher', ...widgets.map((one) => one.id)], widgets, blocks: [] } }));
  mozel = await launchMozel(profile, {
    args: ['--use-mock-keychain'],
    env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200', MOZEL_AGENT_LOGS: path.join(base, 'logs-home') },
  });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).filter((one) => one.kind === 'connected').map((one) => one.hostId).sort(), { timeout: 20_000 }).toEqual(['orca']);
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1600, height: 1000 }));
  await mozel.chrome.locator('.sidebar .dash-open').click();
  await expect(mozel.chrome.locator('.launcher-input')).toBeFocused();
  // Plan usage: Orca's rate limits (Claude's 5h, week and binding Fable week; Codex). Gemini is unavailable. One host
  // alone keeps its groups' names as they are.
  await expect
    .poll(async () => (await stateOf('w-plan'))?.data?.items?.map((item) => [item.group, item.label, item.value]) ?? null, { timeout: 40_000 })
    .toEqual([
      ['Claude', '5h', 41],
      ['Claude', 'Week', 63],
      ['Claude', 'Fable', 88],
      ['Codex · plus', '5h', 5],
      ['Codex · plus', 'Week', 9],
      // Gemini, for which Orca has no figure, says so (2026-12-04): not left out.
      ['Gemini', 'Plan', 0],
    ]);
  await expect(mozel.chrome.locator('.dash-board > .wg[data-widget="w-plan"] .mrow-none')).toHaveText(['GeminiNot reported by Orca']);
  const meter = mozel.chrome.locator('.dash-board > .wg[data-widget="w-plan"]');
  await expect(meter).toContainText('Claude');
  await expect(meter).toContainText('Codex · plus');
  await expect(meter.locator('.mrow.warn')).toHaveCount(1);
  // Small: one row a program, its fullest (Claude at its binding Fable week, 88 %; Codex at its week, 9 %), and the
  // rest counted.
  const smallMeter = mozel.chrome.locator('.dash-board > .wg[data-widget="w-x-plan-small"]');
  await expect.poll(async () => smallMeter.locator('.mrow .pct').allTextContents(), { timeout: 20_000 }).toEqual(['88%', '9%']);
  await expect(smallMeter.locator('.wg-rest')).toHaveText('and 3 more');
  if (process.env['MOZEL_SHOT']) await smallMeter.screenshot({ path: process.env['MOZEL_SHOT'] });
  // Tokens today: the logs' requests once each (a resume's copy and a snapshot after its request not again): 3,797.
  // Orca counts Codex: it is in the logs, not added.
  await expect.poll(async () => (await stateOf('w-tokens-today'))?.data?.value ?? null, { timeout: 30_000 }).toBe(3_797);
  await expect.poll(async () => (await stateOf('w-t-tokens-models'))?.data?.items?.map((item) => [item.label, item.value]) ?? null, { timeout: 20_000 }).toEqual([
    ['gpt-5.5-codex', 2_000],
    ['claude-sonnet-5', 1_000],
    ['gpt-5-codex', 500],
    ['claude-opus-5-5', 290],
    ['claude-fable-5', 7],
  ]);
  // By project: the folder the program ran in (a worktree inside a project's folder is the project's).
  await expect.poll(async () => ((await stateOf('w-x-tokens-projects'))?.data?.items ?? []).map((item) => [item.label, item.value]).sort(), { timeout: 20_000 }).toEqual([
    ['atlas', 2_297],
    ['harbor', 1_500],
  ]);
  // Orca's analytics were not asked for what the logs hold (Claude, Codex): only whether the others are on.
  const usageCalls = orca.commands.filter((one) => one.method === 'usage.call').map((one) => (one.params as { method: string }).method);
  expect(usageCalls.every((method) => method.endsWith(':getScanState') && !method.startsWith('claude') && !method.startsWith('codex'))).toBe(true);
});
