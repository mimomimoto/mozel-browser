// Settings after the audit's proposals: the light model is the Helpers row's Off (and a file that had it off still
// reads off); the boards folder stands in General › Files beside Downloads; a find field above the nav finds rows of
// every page and goes there at once, by keyboard; a host's Forget and Try Again stand on its link's row; the groups'
// headings are one level under the page's name; the update channel is two choices; and Mozel's own AI's pickers keep
// one line at 1440. Both hosts are paired with their stand-ins, so that Agents shows every row it can.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { entryFor } from '../src/renderer/components/settings-index.ts';
import { launchMozel, menuCommand, pairT3, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let orca: FakeOrca;
const SECTIONS = ['General', 'Appearance', 'Agents', 'Notifications', 'Terminal', 'Privacy', 'Passwords', 'Extensions', 'Shortcuts', 'About'];

test.describe.configure({ mode: 'serial' });

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
type Got = { lightModel: boolean; mozelAi: { uses: Record<string, unknown> } };
const got = async (): Promise<Got> => (await bridge('settings:get')) as Got;
const open = async (section: string): Promise<void> => {
  const { chrome } = mozel;
  if (!(await chrome.locator('.settings-nav').isVisible())) await menuCommand(mozel, 'Settings…');
  await chrome.locator('.settings-nav .nav-item').filter({ hasText: new RegExp(`^${section}$`) }).click();
  await expect(chrome.locator('.settings-body .stp-title')).toHaveText(section);
};
const close = async (): Promise<void> => {
  await mozel.chrome.keyboard.press('Escape');
  await expect(mozel.chrome.locator('.settings-nav')).toBeHidden();
};
const row = (label: string) => mozel.chrome.locator('.settings-body .setting-row', { has: mozel.chrome.locator(':scope > .label', { hasText: new RegExp(`^${label}$`) }) });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-settings-proposals-')));
  const repo = path.join(base, 'atlas');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } });
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  t3.addProjectElsewhere({ title: 'atlas', root: repo });
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
  await pairT3(mozel, t3, [repo]);
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((one) => one.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
  await mozel.chrome.mouse.move(2, 450);
});

test.afterAll(async () => {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  await t3?.stop();
  await orca?.stop();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the light model is the Helpers row’s Off: no row of its own, Off turns it off, a provider or the default on again', async () => {
  const { chrome } = mozel;
  await open('Agents');
  await expect(row('Light model')).toHaveCount(0);
  const helpers = chrome.locator('.st-ai-provider-helpers');
  await expect(helpers.locator('option').first()).toHaveText('Off');
  await expect(helpers).not.toHaveValue('off');
  const usesBefore = (await got()).mozelAi.uses;
  await helpers.selectOption('off');
  await expect.poll(async () => (await got()).lightModel).toBe(false);
  // The helpers' own choice is kept for what is asked by a press; the row says what Off does and runs on.
  expect((await got()).mozelAi.uses).toEqual(usesBefore);
  await expect(chrome.locator('.st-ai-says-helpers')).toHaveText(/^Off: no summaries, task names or guesses are asked by themselves/);
  await expect(chrome.locator('.st-ai-use-helpers .pvm')).toHaveCount(0);
  await helpers.selectOption('');
  await expect.poll(async () => (await got()).lightModel).toBe(true);
  await expect(helpers).toHaveValue('');
  await close();
});

test('a settings file that had the light model off opens with the Helpers row at Off', async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-settings-light-')));
  const profile = path.join(base, 'profile');
  mkdirSync(profile);
  writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ version: 6, lightModel: false }));
  const old = await launchMozel(profile, { args: ['--use-mock-keychain'] });
  try {
    await old.app.windows().find((p) => p.url().endsWith('/overlay.html'))?.keyboard.press('Escape');
    await menuCommand(old, 'Settings…');
    await old.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
    await expect(old.chrome.locator('.st-ai-provider-helpers')).toHaveValue('off');
    const kept = (await old.chrome.evaluate(() => (window as unknown as { mozel: { invoke: (c: string) => Promise<unknown> } }).mozel.invoke('settings:get'))) as Got;
    expect(kept.lightModel).toBe(false);
    await old.chrome.keyboard.press('Escape');
  } finally {
    const errors = old.errors();
    await old.close();
    expect(errors, errors.join('\n')).toEqual([]);
  }
});

test('the boards folder stands in General › Files beside Downloads, and Terminal is about terminals', async () => {
  const { chrome } = mozel;
  await open('General');
  const files = chrome.locator('.settings-body section', { has: chrome.locator('.section-head h3', { hasText: /^Files$/ }) });
  await expect(files.locator('.setting-row > .label')).toHaveText(['Downloads', 'Ask where to save', 'Boards']);
  await expect(files.locator('.notes-show')).toBeVisible();
  await open('Terminal');
  await expect(chrome.locator('.settings-body .setting-row > .label')).toHaveText(['Font', 'Size', 'Colours', 'Start in', 'Keep sessions']);
  await close();
});

test('every heading and row of every page can be found: the find field’s index holds them all', async () => {
  const { chrome } = mozel;
  const missing: string[] = [];
  for (const section of SECTIONS) {
    await open(section);
    const drawn = await chrome.evaluate(() => {
      const out: Array<{ heading: string; label?: string }> = [];
      let heading = '';
      for (const part of document.querySelectorAll<HTMLElement>('.settings-body .section-head, .settings-body .setting-row')) {
        if (part.matches('.section-head')) {
          heading = (part.querySelector('h3')?.textContent ?? '').trim();
          out.push({ heading });
        } else {
          const label = part.querySelector(':scope > .label')?.textContent ?? '';
          if (label !== '') out.push({ heading, label });
        }
      }
      return out;
    });
    expect(drawn.length, section).toBeGreaterThan(0);
    for (const one of drawn) if (!entryFor(section, one.heading, one.label)) missing.push(`${section} › ${one.heading}${one.label ? ` › ${one.label}` : ''}`);
  }
  await close();
  expect(missing).toEqual([]);
});

test('the find field: words find rows of any page, ↓ and Return go there at once with the keyboard on the row, Escape takes the words away', async () => {
  const { chrome } = mozel;
  await open('General');
  // Find… with Settings in front puts the keyboard in the field (the menu bar's item, whatever key it has).
  await menuCommand(mozel, 'Find…');
  const field = chrome.locator('.settings .st-find');
  await expect(field).toBeFocused();
  await chrome.keyboard.type('tmux');
  const hits = chrome.locator('.st-find-results .st-find-hit');
  await expect(hits.first().locator('.st-find-title')).toHaveText('Keep sessions');
  await expect(hits.first().locator('.st-find-path')).toHaveText('Terminal › Font and colours');
  await expect(field).toHaveAttribute('aria-expanded', 'true');
  await chrome.keyboard.press('Enter');
  await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText('Terminal');
  const found = row('Keep sessions');
  await expect(found).toHaveClass(/st-found/);
  await expect(found).toBeInViewport();
  await expect(found.getByRole('switch')).toBeFocused();
  // Two words, the second a row's: ↓ moves to the next hit, named to a screen reader; Return goes there.
  await field.focus();
  await chrome.keyboard.type('sound');
  await expect(hits.first().locator('.st-find-title')).toHaveText('Sound');
  await chrome.keyboard.press('Escape');
  await expect(field).toHaveValue('');
  await expect(chrome.locator('.settings-nav')).toBeVisible();
  await chrome.keyboard.type('model');
  const count = await hits.count();
  expect(count).toBeGreaterThan(2);
  await chrome.keyboard.press('ArrowDown');
  await expect(hits.nth(1)).toHaveClass(/\bon\b/);
  await expect(field).toHaveAttribute('aria-activedescendant', 'st-find-1');
  const second = (await hits.nth(1).locator('.st-find-title').textContent()) ?? '';
  // No motion: the page stands at the row in the same frame as the press.
  const at = await chrome.evaluate(() => new Promise<{ now: number; later: number }>((resolve) => {
    document.querySelector<HTMLInputElement>('.settings .st-find')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const scroller = document.querySelector<HTMLElement>('.panel.settings')!;
    const now = scroller.scrollTop;
    setTimeout(() => resolve({ now, later: scroller.scrollTop }), 400);
  }));
  expect(at.now).toBe(at.later);
  await expect(chrome.locator('.settings-body .st-found')).toHaveCount(1);
  expect(await chrome.locator('.settings-body .st-found').textContent()).toContain(second);
  // A command: Shortcuts, narrowed to it, the keyboard on its key.
  await field.focus();
  await chrome.keyboard.type('reload');
  const reload = hits.filter({ has: chrome.locator('.st-find-path', { hasText: /^Shortcuts › / }) }).first();
  await expect(reload).toBeVisible();
  await reload.click();
  await expect(chrome.locator('.settings-nav .nav-item.on')).toHaveText('Shortcuts');
  await expect(chrome.locator('.settings .sc-filter')).toHaveValue(/reload/i);
  await expect(chrome.locator('.settings-body .sc-row.st-found .sc-cap').first()).toBeFocused();
  // Nothing found is said; Escape on an empty field closes Settings as before.
  await field.focus();
  await chrome.keyboard.type('zzqx');
  await expect(chrome.locator('.st-find-none')).toHaveText('No setting is called “zzqx”.');
  await chrome.keyboard.press('Escape');
  await expect(field).toHaveValue('');
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.settings-nav')).toBeHidden();
});

test('a host’s Try Again and Forget stand on its link’s row; its own settings’ row holds Open alone', async () => {
  const { chrome } = mozel;
  await open('Agents');
  for (const [host, name] of [['t3', 'T3 Code'], ['orca', 'Orca']] as const) {
    await expect(row(`Through ${name}`).locator(`.st-${host}-forget`)).toBeVisible();
    await expect(row('Their settings').filter({ has: chrome.locator(`.st-${host}-open`) }).locator('button')).toHaveText([`Open ${name}`]);
  }
  await close();
});

test('the groups’ headings stand one level under the page’s name; Updates has no channel; the pickers keep one line', async () => {
  const { chrome } = mozel;
  for (const section of SECTIONS) {
    await open(section);
    const levels = await chrome.evaluate(() => ({
      page: [...document.querySelectorAll('.settings-body h2')].map((one) => one.className),
      groups: document.querySelectorAll('.settings-body .section-head h3').length,
      under: [...document.querySelectorAll('.settings-body h4')].every((one) => one.closest('.sc-group, .keys-group') !== null),
    }));
    expect(levels, section).toEqual({ page: ['stp-title'], groups: expect.any(Number), under: true });
    expect(levels.groups, section).toBeGreaterThan(0);
  }
  await open('About');
  // Updates: the switch and the status, nothing to choose between builds.
  await expect(chrome.locator('.settings .update-channel, .settings .update-feed')).toHaveCount(0);
  await expect(chrome.locator('.settings .update-status')).toBeVisible();
  await open('Agents');
  // The default's host, provider, model and effort on one line at 1440.
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setSize(1440, 900));
  await expect(chrome.locator('.st-ai-effort-default')).toBeVisible();
  const tops = await chrome.evaluate(() => ['.st-ai-host', '.st-ai-provider-default', '.st-ai-model-default', '.st-ai-effort-default'].map((one) => Math.round(document.querySelector(one)!.getBoundingClientRect().top)));
  expect(new Set(tops).size, JSON.stringify(tops)).toBe(1);
  await close();
});
