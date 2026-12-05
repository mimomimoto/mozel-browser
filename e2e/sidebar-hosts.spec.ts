// The sidebar's sections per host of conversations: one rule per host that is on, its sign the host's own mark; under
// it the host's projects with the host's conversations, each row saying what it runs on ("Claude · Haiku 5.5") and
// whether it runs. Against the T3 stand-in (e2e/fixtures/t3-fake.mjs) and a second host of the stand-in kind
// (main/host-stand-in.ts, `MOZEL_HOST_STAND_IN`, as Orca), which shares one project root with T3. The hosts' sections
// stand in the right sidebar (projects-right.spec.ts): the window's, their folds kept with the chrome's shape, not per
// space. Pictures go into MOZEL_SHOTS when it is set.
import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import type { StandInSpec } from '../src/main/host-stand-in.ts';
import { launchMozel, settled, wordsOnGlass, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let base = '';
let standInFile = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Snap = {
  activeSpaceId: string;
  spaces: Array<{ id: string; folds: string[]; itemIds: string[]; activeItemId: string | null; groups: Array<{ id: string; name: string; collapsed: boolean; root: string | null }>; groupOf: Record<string, string> }>;
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
};
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const snap = async () => (await bridge('state:get')) as Snap;
const space = async () => {
  const s = await snap();
  return s.spaces.find((one) => one.id === s.activeSpaceId)!;
};
const itemOf = async (threadId: string): Promise<string | null> => Object.values((await snap()).items).find((item) => item.threadId === threadId)?.id ?? null;
const rule = (host: string) => mozel.chrome.locator(`.sidebar-right .list .side-rule.host-rule[data-host="${host}"]`);
const blocks = (host: string) => mozel.chrome.locator(`.sidebar-right .list .tab-group[data-host="${host}"]`);
const rowOf = (itemId: string) => mozel.chrome.locator(`.sidebar-right .list .item[data-id="${itemId}"]`);
const pointerAway = () => mozel.chrome.mouse.move(900, 400);
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

/** The stand-in's file, written whole and renamed into place (the host reads it again when it changes). */
const standIn = (spec: StandInSpec): void => {
  writeFileSync(`${standInFile}.tmp`, JSON.stringify(spec));
  renameSync(`${standInFile}.tmp`, standInFile);
};
const SPEC = (): StandInSpec => ({
  hostId: 'orca',
  version: '0.4.0',
  projects: [
    { id: 'p-shared', title: 'Shared', root: fake.projectRoot },
    { id: 'p-lantern', title: 'Lantern Glass Study', root: path.join(base, 'lantern') },
  ],
  threads: [
    { id: 'a1', projectId: 'p-shared', title: 'Rewrite the import pipeline for the catalogue', providerInstanceId: 'claude', model: 'claude-haiku-5-5', status: 'running' },
    { id: 'a2', projectId: 'p-lantern', title: 'Fix the flaky drag test', providerInstanceId: 'codex', model: 'gpt-5.5-codex', status: 'idle' },
    { id: 'a3', projectId: 'p-lantern', title: 'Measure every material against the floor at the narrowest width', providerInstanceId: 'opencode', model: 'anthropic/claude-opus-5-5-20261101', status: 'failed' },
  ],
});

/**
 * What the list shows, top to bottom, as words: a rule by its section (a host's by its id), a folder by its name with
 * the host whose section it stands in, a tab by its title and what it runs on. Only what is laid out.
 */
const sections = () =>
  mozel.chrome.evaluate(() => {
    const out: string[] = [];
    const shown = (el: Element): boolean => el.getClientRects().length > 0;
    const walk = (parent: Element): void => {
      for (const child of parent.children) {
        if (!shown(child) || child.classList.contains('indicator')) continue;
        const el = child as HTMLElement;
        if (el.classList.contains('side-rule')) out.push(`rule ${el.classList.contains('host-rule') ? `host:${el.dataset['host']}${el.classList.contains('away') ? ' away' : ''}` : el.classList.contains('kind-rule') ? `kind:${el.dataset['host']}:${el.dataset['kind']}` : el.classList.contains('proj-rule') ? 'projects' : el.classList.contains('bookmarks-head') ? 'bookmarks' : el.classList.contains('pin-rule') ? 'pinned' : 'rest'}`);
        else if (el.classList.contains('bookmarks-section') || el.classList.contains('pinned')) walk(el);
        else if (el.classList.contains('tab-group')) {
          out.push(`folder ${el.querySelector('.tab-group-head .name')?.textContent ?? ''}${el.dataset['host'] ? ` @${el.dataset['host']}` : ''}`);
          for (const row of el.querySelectorAll<HTMLElement>(':scope > .item')) out.push(`  tab ${row.querySelector('.label')?.textContent ?? ''}${row.classList.contains('working') ? ' working' : ''}`);
        } else if (el.classList.contains('item')) out.push(`tab ${el.querySelector('.label')?.textContent ?? ''}`);
      }
    };
    walk(document.querySelector('.sidebar-right .list:not(.pinned)')!);
    return out;
  });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-sidebar-hosts-')));
  mkdirSync(path.join(base, 'lantern'));
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  standInFile = path.join(base, 'stand-in.json');
  standIn(SPEC());
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200', MOZEL_HOST_STAND_IN: standInFile } });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a host that is on has a rule with its own mark; a host that is off has none; its projects and rows stand under it, each row saying what it runs on and whether it runs', async () => {
  const orca = rule('orca');
  await expect(orca).toBeVisible();
  // The mark is the host's own picture (assets/hosts/orca.png, read by main), not a glyph; the name is only for the ear.
  await expect(orca.locator('img.host-mark')).toBeVisible();
  expect(await orca.locator('img.host-mark').getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  await expect(orca.locator('.rule-sign')).toHaveAttribute('aria-label', /^Fold Orca’s projects( · \d+ waiting)?$/);
  // (Its badge's number is the only text the sign may hold.)
  expect(await orca.locator('.rule-sign').evaluate((el) => el.textContent?.replace(/\d+\+?/g, '').trim())).toBe('');
  // T3 is off: no rule for it, and the projects' own rule (the cube) stands for nothing (no project of nobody's).
  await expect(rule('t3')).toHaveCount(0);
  await expect(mozel.chrome.locator('.sidebar-right .list .side-rule.proj-rule')).toBeHidden();
  // Under the host's rule, its projects, and in them its conversations: the program and the model, whole; the running one marked.
  await expect.poll(sections).toEqual([
    'rule host:orca', 'rule kind:orca:agents',
    'folder Shared @orca',
    '  tab Rewrite the import pipeline for the catalogue working',
    'folder Lantern Glass Study @orca',
    '  tab Fix the flaky drag test',
    '  tab Measure every material against the floor at the narrowest width',
  ]);
  const running = rowOf((await itemOf('orca-a1'))!);
  await expect(running).toHaveClass(/\bworking\b/);
  // No provider's mark nor model on the row.
  await expect(running.locator('.item-line-on, .pvm')).toHaveCount(0);
  // The one at work: its ball in a hue with its sweep, in place of a disc before its words.
  await expect(running.locator('.ico > .pball.s-works[data-hue]')).toHaveCount(1);
  await expect(running.locator('> .pb-sweep')).toHaveCount(0);
  await expect(running.locator('.ico .pball.twinkling > .twk')).toHaveCount(1);
  const idle = rowOf((await itemOf('orca-a2'))!);
  await expect(idle).not.toHaveClass(/\bworking\b/);
  await expect(idle.locator('.item-line-on, .pvm')).toHaveCount(0);
  await shoot('hosts-one');
});

test('T3 turned on and paired: its rule stands first with its mark; a project both hosts know stands under each with that host’s conversations only', async () => {
  await bridge('hosts:enable', { hostId: 't3', on: true });
  // On but not paired: the rule is there, its mark faint, and its tooltip says why.
  const t3 = rule('t3');
  await expect(t3).toBeVisible();
  await expect(t3).toHaveClass(/\baway\b/);
  await expect(t3.locator('.rule-sign')).toHaveAttribute('aria-label', /^Fold T3 Code’s projects · T3 Code is not paired yet \(Settings › Agents\)( · \d+ waiting)?$/);
  await bridge('hosts:pair', { hostId: 't3', link: fake.pairingLink() });
  await expect(t3).not.toHaveClass(/\baway\b/);
  await expect(t3.locator('.rule-sign')).toHaveAttribute('aria-label', /^Fold T3 Code’s projects( · \d+ waiting)?$/);
  // T3's list comes a moment after the pairing: wait for its rows.
  await expect.poll(() => itemOf(`t3-${fake.threadIds.a}`)).not.toBeNull();
  await expect.poll(() => itemOf(`t3-${fake.threadIds.b}`)).not.toBeNull();
  const a = (await itemOf(`t3-${fake.threadIds.a}`))!;
  const b = (await itemOf(`t3-${fake.threadIds.b}`))!;
  await expect(rowOf(a)).toBeVisible();
  await expect(rowOf(b)).toBeVisible();
  // T3's section first (the hosts' order), the stand-in's after it; the shared project under each, T3's rows under T3,
  // the stand-in's row under the stand-in, the one folder drawn twice and nothing twice in it.
  const shared = (await space()).groups.find((group) => group.root === fake.projectRoot)!;
  const list = await sections();
  expect(list.indexOf('rule host:t3')).toBe(0);
  expect(list.indexOf('rule host:orca')).toBeGreaterThan(list.indexOf('rule host:t3'));
  // Each head says the host's own name of the project: T3's, then the stand-in's "Shared".
  expect(list.filter((line) => line === `folder ${shared.name} @t3` || line === 'folder Shared @orca')).toEqual([`folder ${shared.name} @t3`, 'folder Shared @orca']);
  const t3Block = blocks('t3').filter({ has: mozel.chrome.locator(`[data-id="${a}"]`) });
  await expect(t3Block).toHaveCount(1);
  await expect(t3Block.locator(':scope > .item')).toHaveCount(2);
  await expect(t3Block.locator(':scope > .item .item-line-on')).toHaveCount(0);
  const orcaBlock = blocks('orca').filter({ has: mozel.chrome.locator(`[data-id="${await itemOf('orca-a1')}"]`) });
  await expect(orcaBlock).toHaveCount(1);
  await expect(orcaBlock).toHaveAttribute('data-host-view', 'orca');
  await expect(orcaBlock.locator(':scope > .item')).toHaveCount(1);
  expect(await mozel.chrome.locator(`.sidebar-right .list .tab-group[data-group="${shared.id}"]`).count()).toBe(2);
  // Every row stands once.
  const ids = await mozel.chrome.locator('.sidebar-right .list .item[data-id]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['id']));
  expect(new Set(ids).size).toBe(ids.length);
  await shoot('hosts-two');
});

test('a T3 run at work shows as running, and rests again', async () => {
  const a = (await itemOf(`t3-${fake.threadIds.a}`))!;
  await expect(rowOf(a)).not.toHaveClass(/\bworking\b/);
  fake.otherClientSends(fake.threadIds.a, 'List the files');
  await expect(rowOf(a)).toHaveClass(/\bworking\b/, { timeout: 15_000 });
  await expect(rowOf(a)).not.toHaveClass(/\bworking\b/, { timeout: 30_000 });
});

test('a press on a host’s mark folds its section alone, kept as the window’s; the other host’s rows stay', async () => {
  const orcaRows = () => mozel.chrome.locator('.sidebar-right .list .tab-group[data-host="orca"]');
  await expect(orcaRows()).toHaveCount(2);
  await rule('orca').locator('.rule-sign').click();
  await expect(orcaRows()).toHaveCount(0);
  await expect(blocks('t3')).toHaveCount(1);
  await expect(rule('orca')).toHaveClass(/\bfolded\b/);
  await expect(rule('orca').locator('.rule-sign')).toHaveAttribute('aria-label', /^Unfold Orca’s projects( · \d+ waiting)?$/);
  const folds = async () => ((await bridge('settings:get')) as { shell: { projectFolds: string[] } }).shell.projectFolds;
  await expect.poll(folds).toEqual(['host:orca']);
  expect((await space()).folds).toEqual([]);
  await rule('orca').locator('.rule-sign').click();
  await expect(orcaRows()).toHaveCount(2);
  await expect.poll(folds).toEqual([]);
  await pointerAway();
});

test('a host on but away: its mark goes faint and its tooltip says why; its rows stay. Off: its section goes, rows and all; back on, they return', async () => {
  const a1 = (await itemOf('orca-a1'))!;
  standIn({ ...SPEC(), kind: 'not-running' });
  await expect(rule('orca')).toHaveClass(/\baway\b/);
  await expect(rule('orca').locator('.rule-sign')).toHaveAttribute('aria-label', /^Fold Orca’s projects · Orca is not running( · \d+ waiting)?$/);
  await expect(rowOf(a1)).toBeVisible();
  await expect(blocks('orca')).toHaveCount(2);
  await shoot('hosts-away');
  standIn({ ...SPEC(), enabled: false });
  await expect(rule('orca')).toBeHidden();
  await expect(blocks('orca')).toHaveCount(0);
  await expect(rowOf(a1)).toHaveCount(0);
  // Its folder of its own went with it; the shared one stands under T3 alone.
  await expect.poll(sections).not.toContain('folder Lantern Glass Study @orca');
  const shared = (await space()).groups.find((group) => group.root === fake.projectRoot)!;
  expect(await mozel.chrome.locator(`.sidebar-right .list .tab-group[data-group="${shared.id}"]`).count()).toBe(1);
  await expect(blocks('t3')).toHaveCount(1);
  standIn(SPEC());
  await expect(rule('orca')).toBeVisible();
  await expect(rule('orca')).not.toHaveClass(/\baway\b/);
  await expect.poll(async () => (await itemOf('orca-a1')) !== null).toBe(true);
  await expect(blocks('orca')).toHaveCount(2);
});

test('the words on the glass hold the floor, in both appearances, at the narrowest width and a wide one; pictures', async () => {
  const { chrome } = mozel;
  const lowest: Record<string, number> = {};
  for (const scheme of ['dark', 'light'] as const) {
    await chrome.emulateMedia({ colorScheme: scheme });
    await bridge('settings:set', { theme: scheme });
    for (const width of ['220px', '320px']) {
      await chrome.evaluate((w) => document.documentElement.style.setProperty('--sidebar-r-w', w), width);
      await settled(chrome, '.sidebar-right');
      let before = '';
      await expect
        .poll(async () => {
          const now = await chrome.evaluate(() => getComputedStyle(document.querySelector('.sidebar-right')!, '::before').backgroundColor);
          const still = now === before;
          before = now;
          return still;
        }, { intervals: [350] })
        .toBe(true);
      const read = await wordsOnGlass(chrome, '.sidebar-right .list', BEHIND_GROUNDS[scheme]);
      expect(read.lines, `${scheme} ${width}: lines read`).toBeGreaterThan(6);
      lowest[`${scheme} ${width}`] = read.low;
      expect(read.low, `${scheme} ${width}: ${read.which}`).toBeGreaterThanOrEqual(4.5);
      if (SHOTS) {
        // The picture over a ground of the appearance (a clear page keeps its transparency otherwise).
        const ground = await chrome.addStyleTag({ content: `html { background: ${BEHIND_GROUNDS[scheme][0]} !important; }` });
        await chrome.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const box = (await chrome.locator('.sidebar-right').boundingBox())!;
        await chrome.screenshot({ path: path.join(SHOTS, `hosts-${scheme}-${width}.png`), clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 620) } });
        await ground.evaluate((node) => (node as Element).remove());
      }
    }
    await chrome.evaluate(() => document.documentElement.style.removeProperty('--sidebar-r-w'));
  }
  if (SHOTS) writeFileSync(path.join(SHOTS, 'hosts-contrast.json'), JSON.stringify(lowest, null, 2));
  await chrome.emulateMedia({ colorScheme: 'dark' });
  await bridge('settings:set', { theme: 'system' });
});
