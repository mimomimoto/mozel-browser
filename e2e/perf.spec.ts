// Performance budget: a 200-tab profile must start, render the sidebar and
// switch tabs within fixed limits, and the whole app must stay within a memory ceiling. Numbers
// are printed so a regression shows up in the log before it crosses a limit.
import { expect, test } from '@playwright/test';
import type { PerfReport } from '../src/shared/ipc.ts';
import { launchMozel, seededUserData, startServer, type App } from './helpers.ts';

const TABS = 200;
const BUDGET = {
  /** From Playwright's launch call to a sidebar with every row (includes Electron boot). */
  startupMs: 8000,
  /** Main-process marks: window shown and chrome page's first paint, since process start. */
  windowShownMs: 2500,
  firstRenderMs: 4000,
  /** Click on a row until it is the active tab (sidebar re-render with 200 rows). */
  switchMs: 600,
  /** Working set of every process together, one page loaded. */
  totalMB: 1400,
};

let server: Awaited<ReturnType<typeof startServer>>;
let mozel: App;
test.beforeAll(async () => {
  server = await startServer({ '/': '<title>Seed</title><h1>seed</h1>', '/b': '<title>Seed B</title><h1>b</h1>' });
});
test.afterAll(async () => {
  await mozel?.close();
  await server.close();
});

test(`performance budget with ${TABS} tabs`, async () => {
  const userData = await seededUserData([`${server.url}/`, `${server.url}/b`], TABS);
  const launchedAt = Date.now();
  mozel = await launchMozel(userData);
  const { chrome } = mozel;
  await expect(chrome.locator('.list .item')).toHaveCount(TABS);
  const startupMs = Date.now() - launchedAt;

  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  await expect.poll(async () => ((await bridge('app:perf')) as PerfReport).marks['first-render']).toBeTruthy();

  const switchStart = Date.now();
  await chrome.locator('.list .item[data-id="seed-150"]').click();
  await expect(chrome.locator('.list .item.active')).toHaveAttribute('data-id', 'seed-150');
  const switchMs = Date.now() - switchStart;

  await chrome.waitForTimeout(1500); // let the newly shown page settle before reading memory
  const perf = (await bridge('app:perf')) as PerfReport;
  const table = {
    startupMs,
    windowShownMs: perf.marks['window-shown'],
    firstRenderMs: perf.marks['first-render'],
    switchMs,
    totalMB: perf.totalMB,
    processes: perf.processes.length,
  };
  console.log(`[perf] ${JSON.stringify(table)}`);

  expect(startupMs, 'startup').toBeLessThan(BUDGET.startupMs);
  expect(perf.marks['window-shown'], 'window shown').toBeLessThan(BUDGET.windowShownMs);
  expect(perf.marks['first-render'], 'first render').toBeLessThan(BUDGET.firstRenderMs);
  expect(switchMs, 'tab switch').toBeLessThan(BUDGET.switchMs);
  expect(perf.totalMB, 'memory').toBeLessThan(BUDGET.totalMB);
  expect(mozel.errors()).toEqual([]);
});
