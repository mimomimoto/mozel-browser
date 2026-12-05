// Many tabs and many conversations. The browser itself is measured as browser vendors measure theirs (Talos' tabswitch
// and sessionrestore, Chromium's TotalSwitchDuration and MainThreadsCongestion, RAIL's 100 ms and 50 ms): start to a
// full sidebar, tab switches (median and p95 of twenty), long tasks on the chrome page, frames while the
// tab list scrolls, every process's memory and the idle CPU. Engine benchmarks are Chromium's own and are not run here.
// Long: it runs only with MOZEL_PERF=1, and prints one line per scene ("[perf-many] {...}").
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, realpathSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, seededUserData, startServer, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

test.skip(process.env['MOZEL_PERF'] !== '1', 'long: run with MOZEL_PERF=1');
test.describe.configure({ mode: 'serial' });

const SCENES: Array<{ tabs: number; chats: number }> = (process.env['MOZEL_PERF_SCENES'] ?? '10x0,100x0,300x0,100x50,300x50')
  .split(',')
  .map((scene) => scene.split('x').map(Number))
  .map(([tabs = 10, chats = 0]) => ({ tabs, chats }));

let server: Awaited<ReturnType<typeof startServer>>;
test.beforeAll(async () => {
  server = await startServer({ '/': '<title>Seed</title><h1>seed</h1><p>A page.</p>', '/b': '<title>Seed B</title><h1>b</h1><p>Another page.</p>' });
});
test.afterAll(async () => {
  await server.close();
});

const median = (list: number[]): number => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
const p95 = (list: number[]): number => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.ceil(list.length * 0.95) - 1)] ?? 0;
const round = (n: number): number => Math.round(n * 10) / 10;

for (const scene of SCENES) {
  test(`${scene.tabs} tabs, ${scene.chats} conversations`, async () => {
    test.setTimeout(300_000);
    const userData = await seededUserData([`${server.url}/`, `${server.url}/b`], scene.tabs);
    let fake: FakeT3 | null = null;
    let base = '';
    if (scene.chats > 0) {
      base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-perf-t3-')));
      fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 20 });
      for (let i = 2; i < scene.chats; i += 1) fake.threadElsewhere({ title: `Conversation ${i}`, from: fake.threadIds.a });
    }
    const began = Date.now();
    const mozel: App = await launchMozel(userData, { args: ['--use-mock-keychain'], env: base ? { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } : {} });
    const chrome = mozel.chrome;
    try {
      await expect(chrome.locator('.list .item[data-id^="seed-"]')).toHaveCount(scene.tabs, { timeout: 60_000 });
      const startupMs = Date.now() - began;
      if (fake) {
        await menuCommand(mozel, 'Settings…');
        await chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
        await chrome.locator('[aria-label="Conversations through T3 Code"]').click();
        await chrome.locator('.st-t3-link').fill(fake.pairingLink());
        await chrome.locator('.st-t3-pair').click();
        await expect(chrome.locator('.st-t3-state')).toHaveText(/^Connected/, { timeout: 30_000 });
        await chrome.keyboard.press('Escape');
        await expect.poll(() => chrome.locator('.sidebar-right .item').count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(scene.chats);
      }
      // Long tasks of the chrome page from here on, and its frames.
      await chrome.evaluate(() => {
        const w = window as unknown as { __long: number[] };
        w.__long = [];
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) w.__long.push(entry.duration);
        }).observe({ type: 'longtask', buffered: false });
      });
      // Twenty tab switches across the list: press a row, wait for it to be the active one and for the next frame.
      const switches: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        const id = `seed-${(i * 37 + 1) % scene.tabs}`;
        const row = chrome.locator(`.list .item[data-id="${id}"]`);
        // (Rows are drawn again on every change: the click finds its row anew and scrolls to it.)
        await chrome.evaluate((at) => document.querySelector(`.list .item[data-id="${at}"]`)?.scrollIntoView({ block: 'center', behavior: 'instant' }), id);
        const t0 = Date.now();
        await row.click();
        await expect(chrome.locator('.list .item.active')).toHaveAttribute('data-id', id, { timeout: 10_000 });
        await chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        switches.push(Date.now() - t0);
      }
      // Frames while the tab list scrolls: forty wheel steps down and back, every frame's distance from the one before.
      const frames = await chrome.evaluate(async () => {
        const list = document.querySelector<HTMLElement>('.sidebar:not(.sidebar-right) .list') ?? document.querySelector<HTMLElement>('.list')!;
        const deltas: number[] = [];
        let last = performance.now();
        let on = true;
        const tick = (now: number): void => {
          deltas.push(now - last);
          last = now;
          if (on) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        for (let i = 0; i < 40; i += 1) {
          list.scrollBy({ top: i < 20 ? 120 : -120, behavior: 'instant' });
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        on = false;
        return deltas.slice(1);
      });
      const longTasks = await chrome.evaluate(() => (window as unknown as { __long: number[] }).__long);
      // Every process's memory, then the CPU over ten seconds at rest (two readings of getAppMetrics, the second the average).
      const metrics = await mozel.app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type, mb: m.memory.workingSetSize / 1024, cpu: m.cpu.percentCPUUsage, wakeups: m.cpu.idleWakeupsPerSecond })));
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      const idle = await mozel.app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type, cpu: m.cpu.percentCPUUsage, wakeups: m.cpu.idleWakeupsPerSecond })));
      const report = {
        scene: `${scene.tabs}x${scene.chats}`,
        startupMs,
        switchMedianMs: median(switches),
        switchP95Ms: p95(switches),
        longTasks: longTasks.length,
        longTaskMs: Math.round(longTasks.reduce((sum, n) => sum + n, 0)),
        framesOver16: frames.filter((d) => d > 16.7 * 1.5).length,
        frames: frames.length,
        worstFrameMs: round(Math.max(0, ...frames)),
        processes: metrics.length,
        totalMB: Math.round(metrics.reduce((sum, m) => sum + m.mb, 0)),
        byType: Object.fromEntries([...new Set(metrics.map((m) => m.type))].map((type) => [type, Math.round(metrics.filter((m) => m.type === type).reduce((sum, m) => sum + m.mb, 0))])),
        idleCpu: round(idle.reduce((sum, m) => sum + m.cpu, 0)),
        idleWakeups: Math.round(idle.reduce((sum, m) => sum + m.wakeups, 0)),
        load: os.loadavg()[0]!.toFixed(1),
      };
      console.log(`[perf-many] ${JSON.stringify(report)}`);
      expect(report.switchMedianMs).toBeGreaterThan(0);
    } finally {
      await mozel.close();
      await fake?.stop();
    }
  });
}
