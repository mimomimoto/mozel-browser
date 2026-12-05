// The providers' own marks beside their names: a conversation's row in the right sidebar, the model's chip and its
// picker, and Settings › Agents › Mozel's own AI each draw the provider's mark (assets/providers/, bundled as T3 Code
// and Orca bundle them) before the words, which stay as they were; an unknown provider wears its letter. Each mark is
// read from the window's own pixels (it drew something), in both appearances. Against the T3 stand-in
// (e2e/fixtures/t3-fake.mjs) and a second host of the stand-in kind (main/host-stand-in.ts, as Orca) with a
// conversation each of Codex, Claude, Gemini and one provider no mark is known for. Pictures go into MOZEL_SHOTS when
// it is set.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import type { StandInSpec } from '../src/main/host-stand-in.ts';
import { launchMozel, menuCommand, settled, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let standInFile = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Snap = { items: Record<string, { id: string; kind: string; title: string; threadId?: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snap).items).find((item) => item.threadId === threadId)?.id ?? null;
const rowOf = (itemId: string) => mozel.chrome.locator(`.sidebar-right .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');

const standIn = (spec: StandInSpec): void => {
  writeFileSync(`${standInFile}.tmp`, JSON.stringify(spec));
  renameSync(`${standInFile}.tmp`, standInFile);
};

/**
 * What a mark drew, from the window's own pixels (`capturePage`, the chrome page's zoom taken in): how many of its pixels
 * differ from the ground beside it (the pixel just left of the mark), and the most saturated colour among them.
 */
const drawn = async (selector: string): Promise<{ share: number; vivid: [number, number, number] }> => {
  // In sight first: a picture of the window holds only what is on it (Settings scrolls).
  await mozel.chrome.evaluate((sel) => document.querySelector(sel)!.scrollIntoView({ block: 'center' }), selector);
  await settled(mozel.chrome, selector, 200);
  const r = await mozel.chrome.evaluate((sel) => {
    const b = document.querySelector(sel)!.getBoundingClientRect();
    return { x: b.x, y: b.y, w: b.width, h: b.height };
  }, selector);
  return mozel.app.evaluate(async ({ BrowserWindow }, given) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!;
    const z = win.webContents.getZoomFactor();
    const pad = 3;
    const rect = { x: Math.floor((given.x - pad) * z), y: Math.floor(given.y * z), width: Math.ceil((given.w + pad) * z), height: Math.ceil(given.h * z) };
    const image = await win.webContents.capturePage(rect);
    const size = image.getSize();
    const bits = image.toBitmap();
    const at = (x: number, y: number): [number, number, number] => {
      const i = (y * size.width + x) * 4;
      return [bits[i + 2]!, bits[i + 1]!, bits[i]!];
    };
    const ground = at(0, Math.floor(size.height / 2));
    const from = Math.ceil((pad * size.width) / (given.w + pad));
    let differ = 0;
    let all = 0;
    let vivid: [number, number, number] = ground;
    let most = -1;
    for (let y = 0; y < size.height; y += 1)
      for (let x = from; x < size.width; x += 1) {
        const c = at(x, y);
        all += 1;
        if (Math.max(...c.map((v, k) => Math.abs(v - ground[k]!))) > 40) differ += 1;
        const sat = Math.max(...c) - Math.min(...c);
        if (sat > most) {
          most = sat;
          vivid = c;
        }
      }
    return { share: differ / Math.max(1, all), vivid };
  }, r);
};

/** The appearance, as the page and the app both say it (Playwright draws light unless told). */
const appearance = async (scheme: 'dark' | 'light'): Promise<void> => {
  await mozel.chrome.emulateMedia({ colorScheme: scheme });
  await bridge('settings:set', { theme: scheme });
  await settled(mozel.chrome, '.app', 450);
};
const shoot = async (name: string, scheme: 'dark' | 'light', clip?: string): Promise<void> => {
  if (!SHOTS) return;
  const ground = await mozel.chrome.addStyleTag({ content: `html { background: ${BEHIND_GROUNDS[scheme][0]} !important; }` });
  await mozel.chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = clip ? await mozel.chrome.locator(clip).first().boundingBox() : null;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`), ...(box ? { clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: box.height + 16 } } : {}) });
  await ground.evaluate((node) => (node as Element).remove());
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-provider-marks-')));
  mkdirSync(path.join(base, 'lantern'));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  standInFile = path.join(base, 'stand-in.json');
  standIn({
    hostId: 'orca',
    version: '0.4.0',
    projects: [{ id: 'p-lantern', title: 'Lantern Glass Study', root: path.join(base, 'lantern') }],
    threads: [
      { id: 'm1', projectId: 'p-lantern', title: 'Fix the flaky drag test', providerInstanceId: 'codex', model: 'gpt-5.5-codex', status: 'idle' },
      { id: 'm2', projectId: 'p-lantern', title: 'Measure every material', providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'running' },
      { id: 'm3', projectId: 'p-lantern', title: 'Read the release notes', providerInstanceId: 'gemini', model: 'gemini-3-pro', status: 'idle' },
      { id: 'm4', projectId: 'p-lantern', title: 'Try the new agent', providerInstanceId: 'muse', model: null, status: 'idle' },
    ],
  });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200', MOZEL_HOST_STAND_IN: standInFile } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false } });
  await bridge('hosts:enable', { hostId: 't3', on: true });
  await bridge('hosts:pair', { hostId: 't3', link: fake.pairingLink() });
  await expect.poll(() => itemOf(`t3-${fake.threadIds.a}`), { timeout: 15_000 }).not.toBeNull();
  await expect.poll(() => itemOf('orca-m4')).not.toBeNull();
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a conversation’s row in the right sidebar wears no provider’s mark and no model; the model chip keeps them', async () => {
  const threads = ['orca-m1', 'orca-m2', 'orca-m3', 'orca-m4', `t3-${fake.threadIds.a}`];
  for (const scheme of ['light', 'dark'] as const) {
    await appearance(scheme);
    for (const thread of threads) {
      const row = rowOf((await itemOf(thread))!);
      await expect(row).toBeVisible();
      await expect(row.locator('.item-line-on, .pvm')).toHaveCount(0);
      await expect(row).not.toContainText(/Haiku|GPT|Gemini|Codex ·|Claude ·/);
    }
    await shoot('marks-sidebar', scheme, '.sidebar-right');
  }
});

test('the model’s chip wears its provider’s mark, and so does each model in its picker; the chip’s words stay', async () => {
  await rowOf((await itemOf(`t3-${fake.threadIds.a}`))!).click();
  await expect(conv()).toBeVisible();
  const chip = conv().locator('.cv-pick.model');
  await expect(chip).toHaveText(/^Claude Haiku 5\.5$/);
  await expect(chip.locator('.pvm')).toHaveAttribute('data-mark', 'claude');
  await expect(chip.locator('.pvm')).toHaveAttribute('aria-hidden', 'true');
  for (const scheme of ['light', 'dark'] as const) {
    await appearance(scheme);
    const read = await drawn('.pane.active .cv .cv-pick.model .pvm');
    expect(read.share, scheme).toBeGreaterThan(0.12);
    await shoot('marks-chip', scheme, '.pane.active .cv .cv-bar');
    await chip.click();
    const rows = mozel.chrome.locator('.cv-menu .cv-menu-row');
    await expect(rows.first()).toBeVisible();
    // Every model wears its provider's mark: the agent's own first (the default among them), then the other providers'
    // a thread can move to; an effort wears none.
    const models = mozel.chrome.locator('.cv-menu .cv-menu-row', { has: mozel.chrome.locator('.cv-menu-label .pvm') });
    expect(await models.count()).toBeGreaterThan(1);
    const marks = await models.locator('.pvm').evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset['mark'] ?? ''));
    const own = marks.findIndex((mark) => mark !== 'claude');
    expect(marks.slice(0, own === -1 ? marks.length : own).length).toBeGreaterThan(1);
    expect(marks.every((mark) => mark !== '')).toBe(true);
    await expect(mozel.chrome.locator('.cv-menu .cv-menu-row', { hasText: /^Default effort/ }).locator('.pvm')).toHaveCount(0);
    await expect(mozel.chrome.locator('.cv-menu .cv-menu-label', { hasText: /^Default model$/ })).toHaveText('Default model');
    await shoot('marks-picker', scheme, '.cv-menu');
    await mozel.chrome.keyboard.press('Escape');
    await expect(mozel.chrome.locator('.cv-menu')).toHaveCount(0);
  }
});

test('Settings › Agents › Mozel’s own AI: the chosen provider’s mark before its picker, following the choice', async () => {
  await menuCommand(mozel, 'Settings…');
  const shown = await mozel.chrome.locator('.settings-nav').waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false);
  if (!shown) await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  const row = mozel.chrome.locator('.st-ai-default');
  await expect(row.locator('.st-ai-provider-default')).toBeEnabled();
  await expect(row.locator('.pvm')).toHaveAttribute('data-mark', 'claude');
  // Each use names the provider it runs on: the default's, until it has one of its own.
  const uses = mozel.chrome.locator('.st-ai-use .st-ai-picks > .pvm');
  expect(await uses.count()).toBeGreaterThan(0);
  expect(new Set(await uses.evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset['mark'])))).toEqual(new Set(['claude']));
  for (const scheme of ['light', 'dark'] as const) {
    await appearance(scheme);
    expect((await drawn('.st-ai-default .st-ai-picks > .pvm')).share, scheme).toBeGreaterThan(0.12);
    await shoot('marks-settings', scheme, '.st-ai-default');
  }
  // Codex chosen: OpenAI's mark, drawn in the row's ink.
  await row.locator('.st-ai-provider-default').selectOption('codex');
  await expect(mozel.chrome.locator('.st-ai-default .pvm')).toHaveAttribute('data-mark', 'openai');
  expect((await drawn('.st-ai-default .st-ai-picks > .pvm')).share).toBeGreaterThan(0.12);
  await shoot('marks-settings-codex', 'dark', '.st-ai-default');
  await mozel.chrome.locator('.st-ai-default .st-ai-provider-default').selectOption('claudeAgent');
  await expect(mozel.chrome.locator('.st-ai-default .pvm')).toHaveAttribute('data-mark', 'claude');
});
