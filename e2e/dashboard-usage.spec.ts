// The dashboard's usage as the hosts report it: Tokens today, Plan usage, Agents at work and Turns by project read the
// stand-in for T3's server (e2e/fixtures/t3-fake.mjs), since every conversation runs in T3 Code: its usage summary
// (`server.getUsageSummary`, as T3's Usage page reads it), its providers' usage limits (renewed by `providerStatuses` on
// its config stream), its shell's lines (a run at work, the runs named).
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { CATALOG } from '../src/shared/dash-gallery.ts';
import { BUILT_IN, type WidgetSpec } from '../src/shared/widgets.ts';
import { launchMozel, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let fake: FakeT3;
let base = '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type State = { at: number | null; error: string | null; data: { shape: string; value?: number | null; items?: Array<{ key: string; label: string; value: number | null }>; series?: Array<{ points: Array<{ x: string; y: number | null }> }> } | null };
const stateOf = async (id: string): Promise<State | null> => ((await bridge('dashboard:get')) as { states: Record<string, State> }).states[id] ?? null;
const spec = (id: string): WidgetSpec => structuredClone([...BUILT_IN, ...CATALOG.map((one) => one.spec)].find((one) => one.id === id)!);
const part = (id: string) => mozel.chrome.locator(`.dash-board > .wg[data-widget="${id}"]`);
const totals = (uncached: number, cached: number, written: number, output: number) => ({ uncachedInputTokens: uncached, cachedInputTokens: cached, cacheCreationTokens: written, outputTokens: output, reasoningTokens: 0 });
const bucket = (hoursAgo: number, model: string, tokens: ReturnType<typeof totals>) => {
  const at = new Date(Date.now() - hoursAgo * 3_600_000);
  const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
  return { day, hourStart: at.toISOString(), provider: 'claude', model, totals: tokens, costUsd: 0, cacheSavingsUsd: 0, costSource: 'unpriced', records: 3, unpricedRecords: 3, sessions: 1 };
};

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-dash-usage-')));
  // Today's tokens just now (the minutes since midnight hold at least this bucket), and two days ago.
  const now = new Date();
  const sinceMidnight = (now.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 3_600_000;
  fake = await startFakeT3({
    home: path.join(base, 't3home'),
    delayMs: 5,
    usageLimits: [
      { id: 'five_hour', kind: 'session', label: 'Session', usedPercent: 37, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() },
      { id: 'seven_day', kind: 'weekly', label: 'Weekly', usedPercent: 12, resetsAt: new Date(Date.now() + 80 * 3_600_000).toISOString() },
    ],
    usage: { buckets: [bucket(Math.min(0.2, sinceMidnight / 2), 'claude-opus-5-5', totals(1_000, 40_000, 2_000, 3_000)), bucket(48, 'claude-sonnet-5', totals(100, 0, 0, 900))] },
  });
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await fake?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the dashboard reads the hosts: Tokens today and this week from T3’s summary, Plan usage from its providers, Agents at work and Waiting on you from its lines, turns by project', async () => {
  test.setTimeout(120_000);
  const profile = path.join(base, 'profile');
  mkdirSync(profile, { recursive: true });
  const ids = ['w-tokens-today', 'w-plan', 'w-t-agents', 'w-t-waiting', 'w-t-tokens-week', 'w-t-tokens-models', 'w-t-turns'];
  const widgets = ids.map(spec);
  writeFileSync(path.join(profile, 'dashboard.json'), JSON.stringify({ board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['launcher', ...ids], widgets, blocks: [] } }));
  mozel = await launchMozel(profile, { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  // The recorded project stays: its threads are the lines counted.
  await pairT3(mozel, fake, [], { keepOwn: true });
  await fake.runHolds(fake.threadIds.a, 'Keep working on the parser');
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1600, height: 1000 }));
  await mozel.chrome.locator('.sidebar .dash-open').click();
  await expect(mozel.chrome.locator('.launcher-input')).toBeFocused();
  // Tokens today: T3's own total of the bucket (input, cache reads and writes, output): 46,000.
  await expect.poll(async () => (await stateOf('w-tokens-today'))?.data?.value ?? null, { timeout: 20_000 }).toBe(46_000);
  await expect(part('w-tokens-today')).toContainText('46');
  // The week by day: seven columns, today's last, the day two days back with its 1,000.
  await expect.poll(async () => (await stateOf('w-t-tokens-week'))?.data?.series?.[0]?.points.map((point) => point.y) ?? null, { timeout: 20_000 }).toEqual([0, 0, 0, 0, 1_000, 0, 46_000]);
  await expect(part('w-t-tokens-week').locator('.cols > i')).toHaveCount(7);
  await expect.poll(async () => (await stateOf('w-t-tokens-models'))?.data?.items?.map((item) => [item.label, item.value]) ?? null, { timeout: 20_000 }).toEqual([['claude-opus-5-5', 46_000], ['claude-sonnet-5', 1_000]]);
  // Plan usage: the provider's two windows as T3 last said them, the shorter first. The board read it at its start, before
  // T3 was paired; T3's word then came inside the widget's floor of 20 seconds, and is read when the floor has passed.
  await expect.poll(async () => (await stateOf('w-plan'))?.data?.items?.filter((item) => !(item as { quiet?: boolean }).quiet).map((item) => [item.label, item.value]) ?? null, { timeout: 40_000 }).toEqual([['5h', 37], ['Week', 12]]);
  // A provider T3 lists without limits says so in one line under the meters (2026-12-04), never as a meter.
  await expect(part('w-plan').locator('.mrow-none')).toContainText(['Not reported by T3 Code']);
  await expect(part('w-plan').locator('.mrow .track > i')).toHaveCount(2);
  // T3 reads the limits again: the meter follows without a restart (`providerStatuses`, then the widget's plan event).
  fake.limitsElsewhere([{ id: 'five_hour', kind: 'session', label: 'Session', usedPercent: 85, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString(), windowDurationMins: 300 }]);
  await expect.poll(async () => (await stateOf('w-plan'))?.data?.items?.filter((item) => !(item as { quiet?: boolean }).quiet).map((item) => [item.label, item.value]) ?? null, { timeout: 40_000 }).toEqual([['5h', 85]]);
  await expect(part('w-plan').locator('.mrow.warn')).toHaveCount(1);
  // Agents at work: the thread whose run T3 says is at work.
  await expect.poll(async () => (await stateOf('w-t-agents'))?.data?.value ?? null, { timeout: 20_000 }).toBe(1);
  // Turns by project: the runs T3's lines named, under their project's name.
  await expect.poll(async () => ((await stateOf('w-t-turns'))?.data?.items ?? []).reduce((sum, item) => sum + (item.value ?? 0), 0), { timeout: 20_000 }).toBeGreaterThan(0);
  // Waiting on you: a request of the agent's that waits for an answer (an approval), as T3's line says it.
  await expect.poll(async () => (await stateOf('w-t-waiting'))?.data?.value ?? null).toBe(0);
  await fake.approvalWaits(fake.threadIds.b, 'Write the notes file');
  await expect.poll(async () => (await stateOf('w-t-waiting'))?.data?.value ?? null, { timeout: 20_000 }).toBe(1);
  await fake.runEnds(fake.threadIds.a);
});
