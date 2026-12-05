// Every provider, not only Claude Code and Codex (the user's decision of 2026-12-04): tokens from Gemini CLI's,
// Qwen Code's, Copilot CLI's and OpenCode's own logs in a home of the test's own (never the real one); Plan usage that
// shows only what a host reports, saying so where it reports nothing (Orca's Gemini; OpenCode, seen only in the logs);
// and the desk's "folders your agents worked in" chips, named by each program's own name. Against the stand-in for
// Orca (e2e/fixtures/orca-fake.mjs). `MOZEL_SHOT_DIR` keeps pictures of the widgets and the chips, light and dark.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { BUILT_IN, type WidgetSpec } from '../src/shared/widgets.ts';
import { CATALOG } from '../src/shared/dash-gallery.ts';
import { launchMozel, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let orca: FakeOrca;
let base = '';
const shots = process.env['MOZEL_SHOT_DIR'] ?? '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type State = { data: { shape: string; value?: number | null; items?: Array<{ key: string; label: string; value: number | null; group?: string; note?: string; quiet?: boolean }> } | null };
const stateOf = async (id: string): Promise<State | null> => ((await bridge('dashboard:get')) as { states: Record<string, State> }).states[id] ?? null;
const spec = (id: string): WidgetSpec => structuredClone([...BUILT_IN, ...CATALOG.map((one) => one.spec)].find((one) => one.id === id)!);
const scheme = async (which: 'dark' | 'light') => {
  await mozel.chrome.emulateMedia({ colorScheme: which });
  await bridge('settings:set', { theme: which });
};

/** The programs' logs in their own shapes (tests/fixtures/agent-logs/), times minutes ago (`T-5H` five minutes ago). */
function logsHome(dir: string, stars: string, harbor: string): void {
  const fixtures = path.join(import.meta.dirname, '..', 'tests', 'fixtures', 'agent-logs');
  const timed = (name: string): string => readFileSync(path.join(fixtures, name), 'utf8').replace(/T-(\d+)([HM])/g, (_all, n: string, unit: string) => new Date(Date.now() - Number(n) * (unit === 'H' ? 60_000 : 1_000)).toISOString());
  // Gemini CLI: a project of today's layout, its folder in `.project_root`.
  const gemini = path.join(dir, '.gemini', 'tmp', 'stars');
  mkdirSync(path.join(gemini, 'chats'), { recursive: true });
  writeFileSync(path.join(gemini, '.project_root'), stars);
  writeFileSync(path.join(gemini, 'chats', 'session-1.jsonl'), timed('gemini-session.jsonl'));
  // Qwen Code and Copilot CLI, in the same folder as Gemini's (their own records name it).
  mkdirSync(path.join(dir, '.qwen', 'projects', 'stars', 'chats'), { recursive: true });
  writeFileSync(path.join(dir, '.qwen', 'projects', 'stars', 'chats', 'q-session-1.jsonl'), timed('qwen-session.jsonl').replaceAll('/work/qwen-place', stars));
  mkdirSync(path.join(dir, '.copilot', 'session-state', 'cop-session-1'), { recursive: true });
  writeFileSync(path.join(dir, '.copilot', 'session-state', 'cop-session-1', 'events.jsonl'), timed('copilot-events.jsonl').replaceAll('/work/copilot-place', stars));
  // OpenCode 2.3's database, one finished answer in another folder.
  const data = path.join(dir, '.local', 'share', 'opencode');
  mkdirSync(data, { recursive: true });
  const db = new DatabaseSync(path.join(data, 'opencode.db'));
  db.exec('CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, slug text NOT NULL, directory text NOT NULL, title text, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)');
  db.exec('CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)');
  const at = Date.now() - 120_000;
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('ses_1', 'p', 'slug', harbor, 'synthetic title', '2.3.0', at, at);
  db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run('msg_1', 'ses_1', 'assistant', 0, at, at, JSON.stringify({ time: { created: at, completed: at + 1_000 }, agent: 'build', model: { id: 'iceman-free', providerID: 'opencode' }, content: [{ type: 'text', text: 'synthetic answer' }], finish: 'stop', cost: 0, tokens: { input: 7_578, output: 176, reasoning: 75, cache: { read: 0, write: 0 } } }));
  db.close();
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-parity-')));
  const stars = path.join(base, 'work', 'stars');
  const harbor = path.join(base, 'work', 'harbor');
  mkdirSync(stars, { recursive: true });
  mkdirSync(harbor, { recursive: true });
  logsHome(path.join(base, 'logs-home'), stars, harbor);
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 5 });
  const profile = path.join(base, 'profile');
  mkdirSync(profile, { recursive: true });
  const plan: WidgetSpec = { ...spec('w-plan'), layout: { ...spec('w-plan').layout, size: 'XL' } };
  const small: WidgetSpec = { ...spec('w-plan'), id: 'w-x-plan-small' };
  const widgets = [spec('w-tokens-today'), plan, small, spec('w-t-tokens-models')];
  writeFileSync(path.join(profile, 'dashboard.json'), JSON.stringify({ board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['launcher', ...widgets.map((one) => one.id)], widgets, blocks: [] } }));
  mozel = await launchMozel(profile, {
    args: ['--use-mock-keychain'],
    env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200', MOZEL_AGENT_LOGS: path.join(base, 'logs-home'), MOZEL_CLAUDE_HOME: path.join(base, 'no-claude'), MOZEL_CODEX_HOME: path.join(base, 'no-codex') },
  });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).filter((one) => one.kind === 'connected').map((one) => one.hostId), { timeout: 20_000 }).toEqual(['orca']);
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 0, width: 1600, height: 1000 }));
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await orca?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('tokens from Gemini CLI’s, Qwen Code’s, Copilot CLI’s and OpenCode’s logs; Plan usage says which providers nobody reports', async () => {
  test.setTimeout(120_000);
  await mozel.chrome.locator('.sidebar .dash-open').click();
  await expect(mozel.chrome.locator('.launcher-input')).toBeFocused();
  // Tokens today: Gemini 2,000, Qwen 1,200, Copilot 4,120, OpenCode 7,829 (each request once).
  await expect.poll(async () => (await stateOf('w-tokens-today'))?.data?.value ?? null, { timeout: 30_000 }).toBe(15_149);
  await expect.poll(async () => (await stateOf('w-t-tokens-models'))?.data?.items?.map((item) => [item.label, item.value]) ?? null, { timeout: 20_000 }).toEqual([
    ['iceman-free', 7_829],
    ['claude-sonnet-5', 4_000],
    ['gemini-3-pro', 1_540],
    ['qwen3-coder-plus', 1_200],
    ['gemini-3-flash', 460],
    ['gpt-5.5-mini', 120],
  ]);
  // Plan usage: Orca's figures for Claude and Codex; Gemini, which Orca reports nothing for, says so; the providers
  // seen only in the logs (Qwen, Copilot, OpenCode) say no host reports theirs. None is left out.
  await expect
    .poll(async () => (await stateOf('w-plan'))?.data?.items?.filter((item) => item.quiet).map((item) => [item.group, item.note]) ?? null, { timeout: 40_000 })
    .toEqual([
      ['Gemini', 'Not reported by Orca'],
      ['Qwen', 'No host reports its plan usage'],
      ['Copilot', 'No host reports its plan usage'],
      ['OpenCode', 'No host reports its plan usage'],
    ]);
  const meter = mozel.chrome.locator('.dash-board > .wg[data-widget="w-plan"]');
  // One line for each sentence, under the meters: never in place of one. The XL box holds them all, with the program
  // headings whole.
  await expect(meter.locator('.mrow-none')).toHaveText(['GeminiNot reported by Orca', 'Qwen, Copilot, OpenCodeNo host reports its plan usage']);
  await expect(meter.locator('.mrow:not(.mrow-none) .pct')).toHaveText(['41%', '63%', '88%', '5%', '9%']);
  await expect(meter.locator('.wg-rest')).toHaveCount(0);
  for (const which of ['light', 'dark'] as const) {
    await scheme(which);
    await mozel.chrome.waitForTimeout(400);
    // Every program's heading stands whole, at XL and Small, and the rows fit their box: a heading that shrank in the
    // meter's column (its line cut at the top) made room the rows did not have (2026-12-04, seen in these pictures).
    const heads = await mozel.chrome.evaluate(() =>
      ['w-plan', 'w-x-plan-small'].map((id) => {
        const meter = document.querySelector<HTMLElement>(`.dash-board > .wg[data-widget="${id}"] .meter`)!;
        const groups = [...meter.querySelectorAll<HTMLElement>('.meter-group, .mrow-none .mlabel')].map((el) => ({ text: el.textContent, scroll: el.scrollHeight, client: el.clientHeight, line: Math.ceil(parseFloat(getComputedStyle(el).fontSize) * 1.15) }));
        const last = [...meter.children].filter((el) => (el as HTMLElement).getClientRects().length > 0).at(-1)!;
        return { id, groups, over: Math.round(last.getBoundingClientRect().bottom - meter.getBoundingClientRect().bottom) };
      }),
    );
    console.log(which, JSON.stringify(heads));
    for (const one of heads) {
      expect(one.over, `${one.id}: rows past the meter's box`).toBeLessThanOrEqual(0);
      for (const head of one.groups) {
        expect(head.scroll, `${one.id} ${head.text}: cut`).toBeLessThanOrEqual(head.client);
        expect(head.client, `${one.id} ${head.text}: shorter than its line`).toBeGreaterThanOrEqual(head.line);
      }
    }
    expect(heads[0]!.groups.map((one) => one.text)).toEqual(['Claude', 'Codex · plus', 'Gemini', 'Qwen, Copilot, OpenCode']);
    // The whole window: a widget's own picture scrolled the board under a catalogue's sheet in the first run.
    if (shots) await mozel.chrome.screenshot({ path: path.join(shots, `parity-dashboard-${which}.png`) });
  }
  await scheme('light');
});

test('the desk offers the folders Gemini CLI, Qwen Code, Copilot CLI and OpenCode worked in, each by its own name', async () => {
  await bridge('palette:run', { action: { kind: 'command', command: 'new-agent' }, mode: 'new' });
  const desk = mozel.chrome.locator('.task-new');
  await expect(desk).toBeVisible();
  await desk.locator('.dshelf-all').first().click();
  const found = desk.locator('.desk-found');
  // The last worked in first (Copilot's shutdown half a minute ago in `stars`; OpenCode's answer two minutes ago).
  await expect.poll(async () => found.locator('.desk-name').allTextContents(), { timeout: 20_000 }).toEqual(['stars', 'harbor']);
  await expect(found.nth(0).locator('.desk-sub')).toHaveText('Copilot, Qwen, Gemini · 3');
  await expect(found.nth(0)).toHaveAttribute('title', /Copilot, Qwen, Gemini worked here \(3 sessions\)/);
  await expect(found.nth(1).locator('.desk-sub')).toHaveText('OpenCode · 1');
  for (const which of ['light', 'dark'] as const) {
    await scheme(which);
    await mozel.chrome.waitForTimeout(400);
    if (shots) await desk.locator('.desk-projects-pop').screenshot({ path: path.join(shots, `desk-found-${which}.png`) });
  }
  await scheme('light');
  await mozel.chrome.keyboard.press('Escape');
});
