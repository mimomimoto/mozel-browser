// The two screens a new conversation begins on: a quick chat's start (only the field, a third down the pane over the
// sea, the agent's chip at its foot) and the Agent desk (a shelf of the recent projects as cards, the same field and
// chip, where and how gathered in one button). The chip opens one menu read from the hosts' catalogs (the T3
// stand-in's, e2e/fixtures/t3-fake.mjs, and two hosts that are off). Against the stand-in for T3's server; no model, no
// network.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { BEHIND_GROUNDS } from '../src/shared/material.ts';
import { launchMozel, pairT3, t3Env, wordsOnGlass, type App, type WordsOnGlass } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let atlas = '';
let atlasId = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

type Launch = Record<string, unknown> & { projectId?: string; modelSelection?: { instanceId?: string; model?: string; options?: Array<{ id: string; value: unknown }> }; workspaceStrategy?: { type?: string } };
type Snap = { activeSpaceId: string; spaces: Array<{ id: string; activeItemId: string | null }>; items: Record<string, { id: string; kind: string; threadId?: string }> };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const front = async () => {
  const now = (await bridge('state:get')) as Snap;
  const space = now.spaces.find((one) => one.id === now.activeSpaceId)!;
  return space.activeItemId ? now.items[space.activeItemId] : undefined;
};
const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread') as Launch[];
const conv = () => mozel.chrome.locator('.pane.active .cv');
const desk = () => mozel.chrome.locator('.task-new');
const quickChip = () => conv().locator('.agc-chip');
const deskChip = () => desk().locator('.agc-chip');
const menu = () => mozel.chrome.locator('.agc-menu:not([hidden])');
const quickSetting = async () => ((await bridge('settings:get')) as { mozelAi: { uses: Record<string, unknown> } }).mozelAi.uses['quick'] ?? null;
const newQuickChat = async () => {
  await bridge('palette:run', { action: { kind: 'command', command: 'new-quick-chat' }, mode: 'new' });
  await expect(conv()).toHaveClass(/cv-draft/);
  await expect(conv().locator('.cv-input')).toBeFocused();
};
const openDesk = async () => {
  await bridge('palette:run', { action: { kind: 'command', command: 'new-agent' }, mode: 'new' });
  await expect(desk()).toBeVisible();
  await expect(desk().locator('.task-prompt')).toBeFocused();
};
const scheme = async (which: 'dark' | 'light') => {
  await mozel.chrome.emulateMedia({ colorScheme: which });
  await bridge('settings:set', { theme: which });
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-start-')));
  // A project that is a repository, for the shelf's branch and a worktree.
  atlas = path.join(base, 'atlas');
  mkdirSync(atlas);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: atlas, env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'ignore' });
  git('init', '--quiet', '-b', 'main');
  git('-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '--quiet', '--allow-empty', '-m', 'first');
  writeFileSync(path.join(atlas, 'README.md'), '# Atlas\n');
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  atlasId = fake.addProjectElsewhere({ title: 'atlas', root: atlas });
  await pairT3(mozel, fake, [fake.projectRoot, atlas], { keepOwn: true });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a quick chat begins with the field alone, a third down the pane, and a chip that names the agent: unset, the host’s own default', async () => {
  await newQuickChat();
  // No heading and no sentence: the field and what is at its foot.
  await expect(conv().locator('.cv-empty-who, .cv-empty-where')).toHaveCount(0);
  await expect(conv().locator('.cv-input')).toHaveAttribute('placeholder', 'Ask anything');
  const where = await conv().evaluate((el) => {
    const pane = el.getBoundingClientRect();
    const field = el.querySelector('.cv-composer')!.getBoundingClientRect();
    return { top: (field.top - pane.top) / pane.height, width: field.width };
  });
  expect(where.top).toBeGreaterThan(0.22);
  expect(where.top).toBeLessThan(0.4);
  expect(Math.round(where.width)).toBe(640);
  expect(await quickSetting()).toBeNull();
  await expect(quickChip()).toHaveText('T3 Code default');
  await expect(conv().locator('.stf-send')).toBeDisabled();
});

test('the chip’s menu lists the hosts’ providers and models; a choice is written to Settings › Agents › Quick chats and the next quick chat runs on it', async () => {
  await quickChip().click();
  await expect(menu()).toBeVisible();
  // The hosts as heads; T3 Code's two ready providers; the two hosts that are off, each in one line.
  await expect(menu().locator('.agc-head')).toHaveText(['T3 Code', 'Orca']);
  await expect(menu().locator('.agc-prov')).toHaveText(['Codex', 'Claude']);
  await expect(menu().locator('.agc-off')).toHaveText(['Off · turn it on in Settings']);
  // Claude lists thirteen models: the newest of each family and the default stand, the rest folded.
  await menu().locator('.agc-prov', { hasText: /^Claude$/ }).click();
  await expect(menu().locator('.agc-model .agc-row-name')).toHaveText(['Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Fable 5.1', 'Claude Haiku 5.5']);
  await expect(menu().locator('.agc-model', { hasText: 'Claude Opus 5.5' }).locator('.agc-row-sub')).toHaveText('default');
  await expect(menu().locator('.agc-more')).toHaveText('9 more models…');
  await expect(menu().locator('.agc-foot')).toHaveText('Kept for your next quick chat');
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, 'q1-menu.png') });
  await menu().locator('.agc-model', { hasText: 'Claude Haiku 5.5' }).click();
  await expect(menu()).toHaveCount(0);
  await expect(quickChip()).toBeFocused();
  await expect(quickChip()).toHaveText('Haiku 5.5');
  await expect.poll(quickSetting).toEqual({ hostId: 't3', instanceId: 'claudeAgent', model: 'claude-haiku-5-5', effort: null });
  // Its effort, in the same menu, which stays open for it.
  await quickChip().click();
  await expect(menu().locator('.agc-eff')).toHaveText(['Low', 'Medium', 'High', 'Xhigh', 'Max', 'Ultrathink']);
  await menu().locator('.agc-eff', { hasText: /^Low$/ }).click();
  await expect(menu().locator('.agc-eff.on')).toHaveText('Low');
  await expect(quickChip()).toHaveText('Haiku 5.5low');
  await expect.poll(quickSetting).toEqual({ hostId: 't3', instanceId: 'claudeAgent', model: 'claude-haiku-5-5', effort: 'low' });
  await mozel.chrome.keyboard.press('Escape');
  await expect(menu()).toHaveCount(0);
  // Sent: the conversation begins on that provider, model and effort.
  const before = launches().length;
  await conv().locator('.cv-input').fill('Name three quiet birds');
  await conv().locator('.stf-send').click();
  await expect.poll(() => launches().length, { timeout: 20_000 }).toBe(before + 1);
  const made = launches().at(-1)!;
  expect(made.modelSelection?.instanceId).toBe('claudeAgent');
  expect(made.modelSelection?.model).toBe('claude-haiku-5-5');
  expect(made.modelSelection?.options).toEqual([{ id: 'effort', value: 'low' }]);
  await expect.poll(async () => (await front())?.threadId ?? '', { timeout: 20_000 }).toMatch(/^t3-/);
  // The next quick chat's chip says it was kept.
  await newQuickChat();
  await expect(quickChip()).toHaveText('Haiku 5.5low');
});

test('the menu is used with the keyboard: Return opens it on the chosen model, the arrows walk it, Escape gives the keyboard back', async () => {
  await quickChip().focus();
  await mozel.chrome.keyboard.press('Enter');
  await expect(menu()).toBeVisible();
  await expect(menu().locator('.agc-model.on')).toBeFocused();
  await mozel.chrome.keyboard.press('ArrowUp');
  await expect(menu().locator('.agc-model', { hasText: 'Claude Fable 5.1' })).toBeFocused();
  // ← to the providers, ↑ to Codex, → shows Codex's models and goes into them.
  await mozel.chrome.keyboard.press('ArrowLeft');
  await expect(menu().locator('.agc-prov', { hasText: /^Claude$/ })).toBeFocused();
  await mozel.chrome.keyboard.press('ArrowUp');
  await expect(menu().locator('.agc-prov', { hasText: /^Codex$/ })).toBeFocused();
  await mozel.chrome.keyboard.press('ArrowRight');
  await expect(menu().locator('.agc-model').first()).toBeFocused();
  await expect(menu().locator('.agc-model .agc-row-name').first()).toHaveText('GPT-6.2-Sol');
  // Escape closes the menu only: the chat stays, the keyboard on the chip, nothing chosen.
  await mozel.chrome.keyboard.press('Escape');
  await expect(menu()).toHaveCount(0);
  await expect(conv()).toHaveClass(/cv-draft/);
  await expect(quickChip()).toBeFocused();
  await expect(quickChip()).toHaveText('Haiku 5.5low');
  // A choice by Return.
  await mozel.chrome.keyboard.press('ArrowDown');
  await expect(menu().locator('.agc-model.on')).toBeFocused();
  await mozel.chrome.keyboard.press('ArrowLeft');
  await mozel.chrome.keyboard.press('ArrowUp');
  await mozel.chrome.keyboard.press('ArrowRight');
  await mozel.chrome.keyboard.press('Enter');
  await expect(menu()).toHaveCount(0);
  // The effort goes with the new model where it takes it (GPT-6.2-Sol has a low effort too).
  await expect(quickChip()).toHaveText('GPT-6.2-Sollow');
  await expect.poll(quickSetting).toEqual({ hostId: 't3', instanceId: 'codex', model: 'gpt-6.2-sol', effort: 'low' });
});

test('the desk shows the projects as a shelf; a card picks the project, and the start goes there with the agent chosen on the chip', async () => {
  await openDesk();
  const cards = desk().locator('.dshelf-card[data-root]');
  await expect(cards).toHaveCount(2);
  await expect(desk().locator('.dshelf-all')).toHaveText('All projects…');
  // The desk always works in a project: one card is lit.
  await expect(desk().locator('.dshelf-card.on')).toHaveCount(1);
  const card = desk().locator(`.dshelf-card[data-root="${atlas}"]`);
  await card.click();
  await expect(card).toHaveClass(/\bon\b/);
  await expect(card).toHaveAttribute('aria-checked', 'true');
  await expect(card.locator('.dshelf-name')).toHaveText('atlas');
  await expect(card.locator('.dshelf-br')).toHaveText('main');
  await expect(desk().locator('.desk-how')).toHaveText('Own worktree from main · Ask first');
  // The other project's folder is no repository: its card says so.
  const other = desk().locator(`.dshelf-card[data-root="${fake.projectRoot}"]`);
  await expect(other.locator('.dshelf-br')).toHaveText('No Git');
  await expect(other.locator('.dshelf-ln')).toHaveText('Works in the folder');
  // The arrows walk the shelf and choose (a radio group); back to atlas.
  await card.focus();
  await mozel.chrome.keyboard.press('ArrowLeft');
  await expect(desk().locator('.dshelf-card.on')).not.toHaveAttribute('data-root', atlas);
  await expect(desk().locator('.dshelf-card.on')).toBeFocused();
  await mozel.chrome.keyboard.press('ArrowRight');
  await expect(desk().locator('.dshelf-card.on')).toHaveAttribute('data-root', atlas);
  // The agent: Codex's GPT-6-Luna at high effort.
  await deskChip().click();
  await expect(menu().locator('.agc-foot')).toHaveText('Kept for your next agent');
  await menu().locator('.agc-prov', { hasText: /^Codex$/ }).click();
  await menu().locator('.agc-model', { hasText: 'GPT-6-Luna' }).click();
  await deskChip().click();
  await menu().locator('.agc-eff', { hasText: /^High$/ }).click();
  await mozel.chrome.keyboard.press('Escape');
  await expect(deskChip()).toHaveText('GPT-6-Lunahigh');
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, 'a2-chosen.png') });
  const before = launches().length;
  await desk().locator('.task-prompt').fill('Describe the project');
  await desk().locator('.task-start').click();
  await expect.poll(() => launches().length, { timeout: 20_000 }).toBe(before + 1);
  const made = launches().at(-1)!;
  expect(made.projectId).toBe(atlasId);
  expect(made.workspaceStrategy?.type).toBe('worktree');
  expect(made.modelSelection?.instanceId).toBe('codex');
  expect(made.modelSelection?.model).toBe('gpt-6-luna');
  expect(made.modelSelection?.options).toEqual([{ id: 'reasoningEffort', value: 'high' }]);
  // The desk begins with that agent next time (what the last start was made with).
  await expect(desk()).toBeHidden({ timeout: 20_000 });
  await openDesk();
  await expect(deskChip()).toHaveText('GPT-6-Lunahigh');
  await mozel.chrome.keyboard.press('Escape');
});

test('All projects… lists every project with a search, another folder, a clone and a new project', async () => {
  await openDesk();
  await desk().locator('.dshelf-all').click();
  const pop = desk().locator('.desk-projects-pop');
  await expect(pop).toBeVisible();
  await expect(pop.locator('.desk-find')).toBeFocused();
  await expect(pop.locator('.desk-project .desk-name')).toHaveCount(2);
  await mozel.chrome.keyboard.type('atl');
  await expect(pop.locator('.desk-project .desk-name')).toHaveText(['atlas']);
  await expect(pop.locator('.desk-folder-add, .desk-clone, .desk-new-project')).toHaveCount(3);
  await mozel.chrome.keyboard.press('Enter');
  await expect(pop).toBeHidden();
  await expect(desk().locator('.dshelf-card.on')).toHaveAttribute('data-root', atlas);
  // Where and how: one button, its list the choices that went one step in.
  await desk().locator('.desk-how').click();
  const how = desk().locator('.desk-how-pop');
  await expect(how).toBeVisible();
  await expect(how.locator('.task-where .seg')).toHaveText(['Own worktree', 'In the project']);
  await expect(how.locator('.task-access')).toBeVisible();
  await expect(how.locator('.desk-how-act')).toHaveText(['from main', 'Past sessions…', 'Start behind', 'Keep for Later']);
  await how.locator('.task-where .seg', { hasText: 'In the project' }).click();
  await expect(desk().locator('.desk-how')).toHaveText('In the project, on main · Ask first');
  await how.locator('.task-where .seg', { hasText: 'Own worktree' }).click();
  await mozel.chrome.keyboard.press('Escape');
  await expect(how).toBeHidden();
  await expect(desk()).toBeVisible();
  await mozel.chrome.keyboard.press('Escape');
});

test('the menu stays inside the window with every model unfolded, at every window size', async () => {
  const was = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.getBounds());
  const size = (width: number, height: number) => mozel.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 32, width: w, height: h }), [width, height] as const);
  /** The menu's box at rest (its opening scale over), the window, the desk's visible box and what it scrolls, the focused row in its column. */
  const read = () =>
    mozel.chrome.evaluate(async () => {
      const box = document.querySelector<HTMLElement>('.agc-menu:not([hidden])')!;
      await Promise.all(box.getAnimations().map((one) => one.finished.catch(() => undefined)));
      const r = box.getBoundingClientRect();
      const scroller = document.querySelector<HTMLElement>('.task-new')!;
      const s = scroller.getBoundingClientRect();
      const row = document.activeElement instanceof HTMLElement && box.contains(document.activeElement) ? document.activeElement : null;
      const column = row?.closest<HTMLElement>('.agc-col') ?? null;
      const rr = row?.getBoundingClientRect();
      const cr = column?.getBoundingClientRect();
      return {
        menu: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        window: { width: innerWidth, height: innerHeight },
        desk: { left: s.left + scroller.clientLeft, top: s.top + scroller.clientTop, right: s.left + scroller.clientLeft + scroller.clientWidth, bottom: s.top + scroller.clientTop + scroller.clientHeight, scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight, scrollTop: scroller.scrollTop },
        focused: row?.dataset['key'] ?? null,
        rowInColumn: rr && cr ? rr.top >= cr.top - 1 && rr.bottom <= cr.bottom + 1 : null,
        models: box.querySelectorAll('.agc-model').length,
      };
    });
  for (const [width, height] of [[1280, 800], [1100, 700], [1000, 600], [1000, 520]] as const) {
    await size(width, height);
    await mozel.chrome.waitForTimeout(300);
    await openDesk();
    const deskBefore = await desk().evaluate((el) => ({ scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight }));
    await deskChip().click();
    await expect(menu()).toBeVisible();
    await menu().locator('.agc-prov', { hasText: /^Claude$/ }).click();
    await expect(menu().locator('.agc-more')).toHaveText('9 more models…');
    await menu().locator('.agc-more').click();
    await expect(menu().locator('.agc-model')).toHaveCount(13);
    const seen = await read();
    if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `menu-more-${width}x${height}.png`) });
    const at = `${width}×${height}: ${JSON.stringify(seen)}`;
    // Inside the window, and inside the desk's own visible box (which would otherwise scroll to show it).
    expect(seen.menu.left, at).toBeGreaterThanOrEqual(seen.desk.left);
    expect(seen.menu.top, at).toBeGreaterThanOrEqual(Math.max(0, seen.desk.top));
    expect(seen.menu.right, at).toBeLessThanOrEqual(Math.min(seen.window.width, seen.desk.right));
    expect(seen.menu.bottom, at).toBeLessThanOrEqual(Math.min(seen.window.height, seen.desk.bottom));
    // The desk scrolls no further for it, either way.
    expect([seen.desk.scrollWidth, seen.desk.scrollHeight], at).toEqual([deskBefore.scrollWidth, deskBefore.scrollHeight]);
    expect(seen.desk.scrollTop, at).toBe(0);
    // The first model that was folded has the keyboard and is in sight in its column, which scrolls for the rest.
    expect(seen.focused, at).toBe('m:claude-fable-5');
    expect(seen.rowInColumn, at).toBe(true);
    await mozel.chrome.keyboard.press('End');
    expect((await read()).rowInColumn, `${at}: End`).toBe(true);
    await mozel.chrome.keyboard.press('Escape');
    await expect(menu()).toHaveCount(0);
    await mozel.chrome.keyboard.press('Escape');
    await expect(desk()).toBeHidden();
  }
  await mozel.app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setBounds(bounds), was);
});

test('both screens keep their words over the glass and the sea, menu open too, by night and by day', async () => {
  const { chrome } = mozel;
  const lowest: Record<string, WordsOnGlass> = {};
  await newQuickChat();
  for (const which of ['dark', 'light'] as const) {
    await scheme(which);
    await expect(conv()).toHaveAttribute('data-sea', which, { timeout: 10_000 });
    await chrome.waitForTimeout(500);
    if (SHOTS) await chrome.screenshot({ path: path.join(SHOTS, `q1-${which}.png`) });
    lowest[`quick ${which}`] = await wordsOnGlass(chrome, '.pane.active .cv .cv-dock', BEHIND_GROUNDS[which]);
    await quickChip().click();
    await expect(menu()).toBeVisible();
    await chrome.waitForTimeout(300);
    if (SHOTS) await chrome.screenshot({ path: path.join(SHOTS, `q1-menu-${which}.png`) });
    lowest[`quick menu ${which}`] = await wordsOnGlass(chrome, '.agc-menu:not([hidden])', BEHIND_GROUNDS[which]);
    await chrome.keyboard.press('Escape');
  }
  await openDesk();
  for (const which of ['dark', 'light'] as const) {
    await scheme(which);
    await expect(desk()).toHaveAttribute('data-sea', which, { timeout: 10_000 });
    await chrome.waitForTimeout(500);
    if (SHOTS) await chrome.screenshot({ path: path.join(SHOTS, `a2-${which}.png`) });
    lowest[`desk ${which}`] = await wordsOnGlass(chrome, '.task-new', BEHIND_GROUNDS[which]);
    await deskChip().click();
    await expect(menu()).toBeVisible();
    await chrome.waitForTimeout(300);
    if (SHOTS) await chrome.screenshot({ path: path.join(SHOTS, `a2-menu-${which}.png`) });
    lowest[`desk menu ${which}`] = await wordsOnGlass(chrome, '.agc-menu:not([hidden])', BEHIND_GROUNDS[which]);
    await chrome.keyboard.press('Escape');
    await desk().locator('.desk-how').click();
    await chrome.waitForTimeout(300);
    if (SHOTS) await chrome.screenshot({ path: path.join(SHOTS, `a2-how-${which}.png`) });
    lowest[`desk how ${which}`] = await wordsOnGlass(chrome, '.desk-how-pop', BEHIND_GROUNDS[which]);
    await chrome.keyboard.press('Escape');
  }
  await chrome.keyboard.press('Escape');
  await chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  console.log(`lowest ${JSON.stringify(Object.fromEntries(Object.entries(lowest).map(([name, low]) => [name, Number(low.low.toFixed(2))])))}`);
  const under = Object.entries(lowest).filter(([, low]) => low.low < 4.5).map(([name, low]) => `${name}: ${low.low.toFixed(2)} (${low.which})`);
  expect(under, JSON.stringify(lowest, null, 1)).toEqual([]);
  for (const [name, low] of Object.entries(lowest)) expect(low.lines, name).toBeGreaterThan(0);
});

test('the Quick Chat start and the Agent desk put their field in one place at one size, at every window size', async () => {
  const was = await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.getBounds());
  const size = (width: number, height: number) => mozel.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setBounds({ x: 0, y: 32, width: w, height: h }), [width, height] as const);
  /** The field's box; on the desk the shelf's top and bottom and every card's (none cut); the page's size, for the message. */
  const rect = (sel: string) =>
    mozel.chrome.evaluate((q) => {
      const r = document.querySelector(q)!.getBoundingClientRect();
      const wrap = document.querySelector('.task-new:not([hidden]) .desk-shelf-wrap');
      const shelf = wrap?.getBoundingClientRect();
      const cut = [...(wrap?.querySelectorAll<HTMLElement>('.dshelf-card') ?? [])].filter((card) => card.scrollHeight > card.clientHeight + 1 || card.scrollWidth > card.clientWidth + 1).length;
      return { box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], shelf: shelf ? [Math.round(shelf.top), Math.round(shelf.bottom)] : null, cut, page: [innerWidth, innerHeight] };
    }, sel);
  // The window the suite opens in, a large one, a laptop's 1000 × 700, a short one, and the shortest the window may be
  // (WINDOW_LEAST, 480); by day and by night, over the sea.
  for (const which of ['light', 'dark'] as const) {
    await scheme(which);
    for (const [width, height] of [[was.width, was.height], [1440, 900], [1000, 700], [1000, 560], [1000, 480]] as const) {
      await size(width, height);
      await mozel.chrome.waitForTimeout(300);
      await newQuickChat();
      await expect(conv()).toHaveAttribute('data-sea', which, { timeout: 10_000 });
      await mozel.chrome.waitForTimeout(400);
      const quick = await rect('.pane.active .cv .cv-composer');
      if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `align-quick-${quick.page.join('x')}-${which}.png`) });
      await openDesk();
      await expect(desk()).toHaveAttribute('data-sea', which, { timeout: 10_000 });
      await mozel.chrome.waitForTimeout(400);
      const start = await rect('.task-new .task-composer');
      if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `align-desk-${start.page.join('x')}-${which}.png`) });
      const at = `${width} × ${height} ${which}: ${JSON.stringify({ quick, desk: start })}`;
      expect.soft(start.box, at).toEqual(quick.box);
      // The shelf stands above the field, clear of it, inside the page, its cards whole.
      expect.soft(start.shelf, at).not.toBeNull();
      expect.soft(start.shelf![0], at).toBeGreaterThanOrEqual(0);
      expect.soft(start.shelf![1], at).toBeLessThanOrEqual(start.box[1]!);
      expect.soft(start.cut, at).toBe(0);
      await mozel.chrome.keyboard.press('Escape');
      await expect(desk()).toBeHidden();
    }
  }
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await bridge('settings:set', { theme: 'system' });
  await mozel.app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))!.setBounds(bounds), was);
});
