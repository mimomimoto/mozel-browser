// Projects and order, against the stand-ins for T3 Code's server (e2e/fixtures/t3-fake.mjs) and Orca's runtime and
// bots (e2e/fixtures/orca-fake.mjs):
// 1. Projects made in Mozel: New Project from a host's Agents +, the palette and the desk; a new folder or one that is
//    there, a git repository when asked, added to T3 Code (`project.create`) and Orca (`repo.add`).
// 2. Order: conversations, projects and bots dragged into a place of their own in the right sidebar, Move Up / Move
//    Down in a row's menu (opened by a key too), kept over a restart.
// 3. Colours: a colour for a project's mark and a folder's sign.
// 4. Several at once: the send picker sends one thing to several conversations at once.
// Each test makes what it needs, so that each can be run alone (`-g`). Pictures go into MOZEL_SHOTS when it is set,
// in both looks.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { contrast, parseColour } from '../src/shared/colour.ts';
import { FACE_GROUNDS } from '../src/shared/face-colour.ts';
import { launchMozel, newTaskDesk, pairT3, pressInMenu, settled, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let t3: FakeT3;
let orca: FakeOrca;
let base = '';
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const right = () => mozel.chrome.locator('.sidebar-right .list');
const left = () => mozel.chrome.locator('.sidebar:not(.sidebar-right) .list');
const kind = (host: string, which: string) => right().locator(`.side-rule.kind-rule[data-host="${host}"][data-kind="${which}"]`);
const plus = (host: string, which: string) => kind(host, which).locator('> .kind-plus');
const card = () => mozel.chrome.locator('.sidebar-right .npj');
const launch = () => launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: { ...t3Env(path.join(base, 't3home')), MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
const connected = () => expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).filter((one) => one.kind === 'connected').map((one) => one.hostId).sort(), { timeout: 20_000 }).toEqual(['orca', 't3']);
const pointerAway = () => mozel.chrome.mouse.move(700, 400);
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
/** The next folder dialog answers with `picked`. */
const dialogPicks = (picked: string) =>
  mozel.app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [chosen] });
  }, picked);
/** A host's projects on the right, top to bottom, by their heads' names. */
const projectsOf = (host: string) => mozel.chrome.evaluate((h) => [...document.querySelectorAll(`.sidebar-right .list .tab-group[data-host="${h}"] > .tab-group-head .name`)].map((el) => el.textContent ?? ''), host);
/** The folders a host lists as its projects, as main says them. */
const rootsOf = async (host: string) => ((await bridge('hosts:state')) as Array<{ hostId: string; roots: string[] }>).find((one) => one.hostId === host)?.roots ?? [];
/** A host's project on the right, located by its name. */
const projectBlock = (host: string, name: string) => right().locator(`.tab-group[data-host="${host}"]`, { has: mozel.chrome.locator('> .tab-group-head .name', { hasText: new RegExp(`^${name}$`) }) });
/** The conversations of a host's project on the right, top to bottom, by their titles. */
const rowsOf = (host: string, name: string) =>
  mozel.chrome.evaluate(
    ([h, n]) => {
      const block = [...document.querySelectorAll<HTMLElement>(`.sidebar-right .list .tab-group[data-host="${h}"]`)].find((one) => one.querySelector(':scope > .tab-group-head .name')?.textContent === n);
      return [...(block?.querySelectorAll(':scope > .item') ?? [])].map((el) => el.querySelector('.label')?.textContent ?? '');
    },
    [host, name] as const,
  );
const BOT_ROWS = '.sidebar-right .obt-shelf-side[data-part="bots"] > .obt-bot';
/** Orca's bots on the right, top to bottom, by name. */
const botsShown = () => mozel.chrome.evaluate((sel) => [...document.querySelectorAll(sel)].map((el) => el.querySelector('.label')?.textContent ?? ''), BOT_ROWS);
/** What a reorder of the right list may move: its rows, splits' rows, project heads, the mark of what is in front. */
const MOVED_BY_ORDER = '.item, .panes-row, .tab-group-head, .indicator';
/** What animates in the right list now (of what `only` names): each animation's target (tag, classes, row id) and its name or property. */
const movingInRight = (only = '*') =>
  mozel.chrome.evaluate((sel) =>
    document
      .getAnimations()
      .filter((one) => (one.effect as KeyframeEffect | null)?.target instanceof Element && ((one.effect as KeyframeEffect).target as Element).closest('.sidebar-right .list') !== null && ((one.effect as KeyframeEffect).target as Element).matches(sel))
      .map((one) => {
        const el = (one.effect as KeyframeEffect).target as Element;
        const name = 'animationName' in one ? `animation ${(one as CSSAnimation).animationName}` : 'transitionProperty' in one ? `transition ${(one as CSSTransition).transitionProperty}` : `script ${one.id || JSON.stringify((one.effect as KeyframeEffect).getKeyframes().map((frame) => Object.keys(frame).filter((key) => !['offset', 'easing', 'composite', 'computedOffset'].includes(key))))}`;
        return `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}${el.getAttribute('data-id') ? `[${el.getAttribute('data-id')}]` : ''}: ${name} (${one.playState})`;
      }),
    only,
  );
/** Drags with the mouse, moving once more at the end (a driven drag says "over" only when it moves). */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, until: () => Promise<boolean>): Promise<void> {
  const { chrome } = mozel;
  await chrome.mouse.move(from.x, from.y);
  await chrome.mouse.down();
  await chrome.mouse.move(from.x + 6, from.y + 6, { steps: 3 });
  await chrome.mouse.move(to.x, to.y, { steps: 10 });
  let nudge = 0;
  await expect
    .poll(async () => {
      nudge = 1 - nudge;
      await chrome.mouse.move(to.x + nudge, to.y);
      return until();
    })
    .toBe(true);
  await chrome.mouse.up();
}
/** The middle of an element and a point just inside its top. */
const box = async (selector: string) => {
  const found = (await mozel.chrome.locator(selector).first().boundingBox())!;
  return { mid: { x: found.x + Math.min(60, found.width / 2), y: found.y + found.height / 2 }, top: { x: found.x + Math.min(60, found.width / 2), y: found.y + 3 } };
};
/** Both looks: the app's own theme (main agrees) and the page's media. */
const look = async (scheme: 'dark' | 'light'): Promise<void> => {
  await bridge('palette:run', { mode: 'new', action: { kind: 'command', command: scheme === 'dark' ? 'theme-dark' : 'theme-light' } });
  await mozel.chrome.emulateMedia({ colorScheme: scheme });
  await settled(mozel.chrome, '.app', 400);
};
const shoot = async (name: string, selector = '.sidebar-right', page: Page = mozel.chrome): Promise<void> => {
  if (!SHOTS) return;
  for (const scheme of ['dark', 'light'] as const) {
    await look(scheme);
    await pointerAway();
    const shape = (await page.locator(selector).first().boundingBox())!;
    await page.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`), clip: { x: shape.x, y: shape.y, width: shape.width, height: Math.min(shape.height, 820) } });
  }
  await look('dark');
};
/** A project of T3's beside the stand-in's own, once. */
const ensureSecondProject = async (): Promise<string> => {
  const second = path.join(base, 'second');
  if (!existsSync(second)) {
    mkdirSync(second, { recursive: true });
    t3.addProjectElsewhere({ title: 'second', root: second });
  }
  await expect.poll(() => projectsOf('t3'), { timeout: 15_000 }).toContain('second');
  return second;
};
/** Two bots of Orca's, once. */
const ensureBots = async (): Promise<void> => {
  for (const name of ['Scout', 'Wren']) if (!orca.bots.bot(name)) orca.bots.make(name);
  await expect.poll(async () => (await botsShown()).length, { timeout: 15_000 }).toBe(2);
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-projects-order-')));
  orca = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 10 });
  t3 = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launch();
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  await pairT3(mozel, t3, [], { keepOwn: true });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: orca.accessLink() });
  await connected();
  await expect(right().locator('.tab-group[data-host="t3"]').first()).toBeVisible({ timeout: 15_000 });
  await expect(right().locator('.tab-group[data-host="orca"]').first()).toBeVisible({ timeout: 15_000 });
  await settled(mozel.chrome, '.sidebar-right', 800);
});

test.afterAll(async () => {
  await mozel?.close();
  await t3?.stop();
  await orca?.stop();
});

test('New Project from a host’s Agents +: a new folder made a git repository, added to T3 Code and Orca by their own calls; it stands under both and its overview opens', async () => {
  const projects = path.join(base, 'projects');
  mkdirSync(projects, { recursive: true });
  await dialogPicks(projects);
  // The + of T3 Code's Agents: New Agent or New Project….
  expect(await pressInMenu(mozel, () => plus('t3', 'agents').click(), 'New Project…')).toEqual(['New Agent', 'New Project…']);
  await expect(card()).toBeVisible();
  await expect(card().locator('.npj-name')).toBeFocused();
  // Asked from T3 Code's +: T3 Code is ticked, Orca not; a new folder is a repository unless told otherwise.
  await expect(card().locator('.npj-host[data-host="t3"]')).toHaveAttribute('aria-checked', 'true');
  await expect(card().locator('.npj-host[data-host="orca"]')).toHaveAttribute('aria-checked', 'false');
  await expect(card().locator('.npj-git-box')).toBeChecked();
  // A name a folder cannot carry is refused before anything is made.
  await card().locator('.npj-name').fill('../outside');
  await expect(card().locator('.npj-said')).toHaveText('A name does not begin with a dot or a dash');
  await expect(card().locator('.npj-create')).toBeDisabled();
  await card().locator('.npj-name').fill('atlas');
  await card().locator('.npj-where').click();
  await expect(card().locator('.npj-where')).toContainText(/in .*projects$/);
  await card().locator('.npj-host[data-host="orca"]').click();
  await expect(card().locator('.npj-host[data-host="orca"]')).toHaveAttribute('aria-checked', 'true');
  await shoot('new-project-card');
  await card().locator('.npj-create').click();
  await expect(card()).toBeHidden({ timeout: 20_000 });
  const made = path.join(projects, 'atlas');
  expect(git(made, 'log', '--format=%s')).toBe('Start');
  // Each host through its own call: T3's project.create (Mozel made the folder first), Orca's repo.add.
  const created = t3.commands.filter((one) => one['type'] === 'project.create' && one['workspaceRoot'] === made);
  expect(created.map((one) => [one['title'], one['createWorkspaceRootIfMissing']])).toEqual([['atlas', false]]);
  expect(orca.commands.filter((one) => one.method === 'repo.add').map((one) => one.params)).toEqual([{ path: made, kind: 'git', displayName: 'atlas' }]);
  expect(orca.repos().map((one) => one.path)).toContain(made);
  // Both hosts list it; it stands under the first of them (a second host's home of a project with nothing of that
  // host's in it is not drawn), and its overview is in front.
  await expect.poll(() => rootsOf('orca'), { timeout: 15_000 }).toContain(made);
  await expect.poll(() => rootsOf('t3'), { timeout: 15_000 }).toContain(made);
  await expect.poll(() => projectsOf('t3'), { timeout: 15_000 }).toContain('atlas');
  await expect(mozel.chrome.locator('.pane.active .pj-home .pj-title')).toHaveText('atlas', { timeout: 15_000 });
  await shoot('new-project-made');
});

test('New Project of a folder that is there, from the palette: Orca waits for Git; ticked, the folder becomes a repository whose first commit holds none of its files; the desk’s All projects… opens the same card and takes the project', async () => {
  const plain = path.join(base, 'plain');
  mkdirSync(plain, { recursive: true });
  writeFileSync(path.join(plain, 'notes.txt'), 'not for a commit\n');
  await dialogPicks(plain);
  await bridge('palette:run', { action: { kind: 'command', command: 'new-project' }, mode: 'new' });
  await expect(card()).toBeVisible();
  await card().locator('.npj-modes .seg[data-mode="existing"]').click();
  await expect(card().locator('.npj-name')).toBeHidden();
  await card().locator('.npj-where').click();
  await expect(card().locator('.npj-where')).toContainText(/plain$/);
  // No repository: Git is off; Orca alone, ticked, says what it needs, and nothing can be made yet.
  await expect(card().locator('.npj-git-box')).not.toBeChecked();
  for (const [host, want] of [['t3', 'false'], ['orca', 'true']] as const) if ((await card().locator(`.npj-host[data-host="${host}"]`).getAttribute('aria-checked')) !== want) await card().locator(`.npj-host[data-host="${host}"]`).click();
  await expect(card().locator('.npj-said')).toHaveText('Orca needs a git repository');
  await expect(card().locator('.npj-create')).toBeDisabled();
  await card().locator('.npj-git-box').check();
  await expect(card().locator('.npj-create')).toBeEnabled();
  await card().locator('.npj-create').click();
  await expect(card()).toBeHidden({ timeout: 20_000 });
  expect(git(plain, 'log', '--format=%s')).toBe('Start');
  expect(git(plain, 'ls-files')).toBe('');
  expect(orca.repos().map((one) => one.path)).toContain(plain);
  expect(t3.commands.filter((one) => one['type'] === 'project.create' && one['workspaceRoot'] === plain)).toHaveLength(0);
  // Orca's alone: it stands under Orca.
  await expect.poll(() => projectsOf('orca'), { timeout: 15_000 }).toContain('plain');
  await expect(mozel.chrome.locator('.pane.active .pj-home .pj-title')).toHaveText('plain', { timeout: 15_000 });

  // The desk's All projects… → New project…: the same card, the desk's host lit; made, it is the desk's project.
  const into = path.join(base, 'desk');
  mkdirSync(into, { recursive: true });
  await dialogPicks(into);
  await newTaskDesk(mozel);
  await mozel.chrome.locator('.task-new .dshelf-all', { hasText: /^All projects…$/ }).click();
  await mozel.chrome.locator('.desk-new-project').click();
  await expect(card()).toBeVisible();
  await card().locator('.npj-name').fill('ledger');
  await card().locator('.npj-where').click();
  await expect(card().locator('.npj-where')).toContainText(/desk$/);
  await card().locator('.npj-create').click();
  await expect(card()).toBeHidden({ timeout: 20_000 });
  await expect(mozel.chrome.locator('.desk-project.on .desk-name')).toHaveText('ledger', { timeout: 20_000 });
  await mozel.chrome.keyboard.press('Escape');
});

test('conversations, projects and bots are dragged into a place of their own in the right sidebar, and the order is kept over a restart', async () => {
  const root = t3.projectRoot;
  await ensureSecondProject();
  await ensureBots();
  await pointerAway();
  // Two conversations of the stand-in's project: the second dragged above the first.
  const before = await rowsOf('t3', 'proj');
  expect(before).toEqual(['spike one', 'spike approval claudeAgent']);
  const items = projectBlock('t3', 'proj').locator('> .item');
  await expect(items).toHaveCount(2);
  const first = (await items.nth(0).boundingBox())!;
  const second = (await items.nth(1).boundingBox())!;
  await drag({ x: second.x + 60, y: second.y + second.height / 2 }, { x: first.x + 60, y: first.y + 3 }, async () => (await right().locator('.item.drop-before').count()) === 1);
  await expect.poll(() => rowsOf('t3', 'proj')).toEqual(['spike approval claudeAgent', 'spike one']);
  // A project: the last of T3 Code's dragged above the first.
  const shown = await projectsOf('t3');
  expect(shown.length).toBeGreaterThanOrEqual(2);
  const heads = right().locator('.tab-group[data-host="t3"] > .tab-group-head');
  const top = (await heads.nth(0).boundingBox())!;
  const last = (await heads.nth(shown.length - 1).boundingBox())!;
  await drag({ x: last.x + 70, y: last.y + last.height / 2 }, { x: top.x + 70, y: top.y + 2 }, async () => (await right().locator('.tab-group.drop-before').count()) === 1);
  await expect.poll(() => projectsOf('t3')).toEqual([shown.at(-1)!, ...shown.slice(0, -1)]);
  // A bot: Wren above Scout; their faces stay what they were (their hues are given out in Orca's order).
  const faces = () => mozel.chrome.evaluate(() => Object.fromEntries([...document.querySelectorAll('.sidebar-right .obt-shelf-side[data-part="bots"] > .obt-bot')].map((el) => [el.querySelector('.label')?.textContent ?? '', `${el.querySelector('.obt-face')?.className ?? ''}|${el.querySelector('.obt-face')?.textContent ?? ''}`])));
  const facesBefore = await faces();
  expect(await botsShown()).toEqual(['Scout', 'Wren']);
  await drag((await box(`${BOT_ROWS} >> nth=1`)).mid, (await box(`${BOT_ROWS} >> nth=0`)).top, async () => (await right().locator('.obt-bot.drop-before').count()) === 1);
  await expect.poll(botsShown).toEqual(['Wren', 'Scout']);
  expect(await faces()).toEqual(facesBefore);
  await shoot('order-dragged');
  // Kept by main, the same after a quit and a start.
  const kept = (await bridge('right-order:list')) as Record<string, string[]>;
  expect(Object.keys(kept).sort()).toEqual(['orca:bots', `t3:agents:${root}`, 't3:projects'].sort());
  await mozel.close();
  mozel = await launch();
  await connected();
  await expect.poll(() => rowsOf('t3', 'proj'), { timeout: 20_000 }).toEqual(['spike approval claudeAgent', 'spike one']);
  await expect.poll(() => projectsOf('t3'), { timeout: 20_000 }).toEqual([shown.at(-1)!, ...shown.slice(0, -1)]);
  await expect.poll(botsShown, { timeout: 20_000 }).toEqual(['Wren', 'Scout']);
});

test('Move Up and Move Down in a row’s menu: opened by the keyboard (⇧F10), the row moves at once and the keyboard stays on it; at the top Move Up cannot be chosen', async () => {
  const root = t3.projectRoot;
  await expect.poll(async () => (await rowsOf('t3', 'proj')).length, { timeout: 20_000 }).toBe(2);
  const order = await rowsOf('t3', 'proj');
  const items = projectBlock('t3', 'proj').locator('> .item');
  const topId = (await items.nth(0).getAttribute('data-id'))!;
  // The keyboard on the first conversation of the project.
  await right().focus();
  const ring = mozel.chrome.locator('.sidebar-right .kbd');
  await mozel.chrome.keyboard.press('ArrowDown');
  for (let step = 0; step < 40 && (await ring.getAttribute('data-id')) !== topId; step += 1) await mozel.chrome.keyboard.press('ArrowDown');
  await expect(ring).toHaveAttribute('data-id', topId);
  const words = await pressInMenu(mozel, () => mozel.chrome.keyboard.press('Shift+F10'));
  expect(words.slice(0, 3)).toEqual(['(off) Move Up', 'Move Down', '-']);
  // Chosen a while later, as a person reads a menu (its keys never reach the page, so the page's own "a key a moment ago"
  // has lapsed by then: only the menu's word says it was a key's).
  await mozel.chrome.waitForTimeout(1_200);
  await mozel.app.evaluate(() => {
    const menu = (globalThis as unknown as { __keptMenu?: Electron.Menu }).__keptMenu!;
    (menu.items.find((one) => one.label === 'Move Down') as unknown as { click: () => void }).click();
  });
  await expect.poll(() => rowsOf('t3', 'proj')).toEqual([order[1]!, order[0]!]);
  // A key's change does not glide (the command came round by main: the row says so itself): no row, head or mark of the
  // list moves. (A host's count may change by itself meanwhile.)
  expect(await movingInRight(MOVED_BY_ORDER)).toEqual([]);
  await expect(ring).toHaveAttribute('data-id', topId);
  // Back up by the pointer's menu.
  const row = right().locator(`.item[data-id="${topId}"]`);
  await pressInMenu(mozel, () => row.click({ button: 'right' }), 'Move Up');
  await expect.poll(() => rowsOf('t3', 'proj')).toEqual(order);
  expect(((await bridge('right-order:list')) as Record<string, string[]>)[`t3:agents:${root}`]).toHaveLength(2);
  // A bot's row has a menu of these alone.
  await ensureBots();
  const bot = mozel.chrome.locator(BOT_ROWS).first();
  expect(await pressInMenu(mozel, () => bot.click({ button: 'right' }), 'Move Down')).toEqual(['(off) Move Up', 'Move Down']);
  await expect.poll(async () => (await botsShown()).length).toBe(2);
  await pointerAway();
});

test('a colour for a project’s mark and a folder’s sign: on the right’s head and the left’s tray, the folder on the left, a team hue in each look and a colour of one’s own made legible; kept over a restart', async () => {
  const root = t3.projectRoot;
  // A tray of the project on the left (something sent to it), and a folder of the user's own.
  const server = await startServer({ '/a': '<!doctype html><title>Kept</title>', '/b': '<!doctype html><title>Read</title>' });
  const pageId = ((await bridge('item:open-url', { input: `${server.url}/a`, background: true })) as { itemId: string }).itemId;
  const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
  await bridge('tray:add', { itemId: pageId, root, spaceId });
  const folderPage = ((await bridge('item:open-url', { input: `${server.url}/b`, background: true })) as { itemId: string }).itemId;
  const { groupId } = (await bridge('group:create', { itemId: folderPage, name: 'Reading' })) as { groupId: string };
  await server.close();
  const head = projectBlock('t3', 'proj').locator('> .tab-group-head');
  await expect(head).toHaveCount(1, { timeout: 15_000 });
  await pressInMenu(mozel, () => head.click({ button: 'right' }), 'Change Icon…');
  const pop = mozel.chrome.locator('.sidebar-right .sip-project');
  await expect(pop).toBeVisible();
  // None, the eight team hues, and Custom… beside them.
  await expect(pop.locator('.mkc-row .mkc-swatch')).toHaveCount(9);
  await expect(pop.locator('.mkc-custom')).toHaveCount(1);
  await pop.locator('.mkc-swatch[data-colour="team-2"]').click();
  // Chosen, the icons stay open; the mark wears it on the right's head and on the left's tray.
  await expect(pop).toBeVisible();
  await expect(pop.locator('.mkc-swatch[data-colour="team-2"]')).toHaveAttribute('aria-checked', 'true');
  const rightMark = head.locator('.ico [data-tint]');
  const trayMark = left().locator('.tab-group.ptray > .tab-group-head [data-tint]').first();
  await expect(rightMark).toHaveAttribute('data-tint', 'team-2');
  await expect(trayMark).toHaveAttribute('data-tint', 'team-2');
  /** A sign's colour against the token it should wear, in the look in force. */
  const wears = (sign: ReturnType<typeof head.locator>, token: string) =>
    sign.evaluate((el, tok) => {
      const probe = document.createElement('span');
      probe.style.color = `var(${tok})`;
      document.body.append(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      return getComputedStyle(el).color === want;
    }, token);
  for (const scheme of ['dark', 'light'] as const) {
    await look(scheme);
    await expect.poll(() => wears(rightMark, '--team-2')).toBe(true);
  }
  await look('dark');
  await shoot('colour-project-team');
  // A colour of one's own (Custom…), very dark: drawn in a shade of it that stands out from the glass in each look.
  await pop.locator('.mkc-custom').click();
  const chooser = mozel.chrome.locator('.obt-cc');
  await expect(chooser).toBeVisible();
  await chooser.locator('.obt-cc-hex').fill('#1b2a33');
  await chooser.locator('.obt-cc-hex').press('Enter');
  await expect(chooser).toBeHidden();
  await expect(pop).toBeVisible();
  await expect(rightMark).toHaveAttribute('data-tint', '#1b2a33');
  for (const scheme of ['dark', 'light'] as const) {
    await look(scheme);
    const rgb = await rightMark.evaluate((el) => getComputedStyle(el).color);
    const [r, g, b] = rgb.match(/[\d.]+/g)!.map(Number);
    expect(contrast([r!, g!, b!, 1], FACE_GROUNDS[scheme === 'dark' ? 'night' : 'day'])).toBeGreaterThanOrEqual(3);
  }
  await look('dark');
  await mozel.chrome.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  // A folder of the user's own, from its menu: the Colour row alone.
  const folderHead = left().locator(`.tab-group[data-group="${groupId}"] > .tab-group-head`);
  await pressInMenu(mozel, () => folderHead.click({ button: 'right' }), 'Change Colour…');
  const folderPop = mozel.chrome.locator('.sidebar:not(.sidebar-right) .sip-folder');
  await expect(folderPop).toBeVisible();
  await folderPop.locator('.mkc-swatch[data-colour="team-5"]').click();
  await expect(folderHead.locator('.ico [data-tint]')).toHaveAttribute('data-tint', 'team-5');
  for (const scheme of ['dark', 'light'] as const) {
    await look(scheme);
    await expect.poll(() => wears(folderHead.locator('.ico [data-tint]'), '--team-5')).toBe(true);
  }
  await look('dark');
  await shoot('colour-folder', '.sidebar:not(.sidebar-right)');
  await mozel.chrome.keyboard.press('Escape');
  await expect(folderPop).toBeHidden();
  expect(parseColour('#1b2a33')).toEqual([27, 42, 51, 1]);
  // Kept: the project's by its folder on disk, the folder's with the folder.
  await mozel.close();
  mozel = await launch();
  await connected();
  await expect(projectBlock('t3', 'proj').locator('> .tab-group-head .ico [data-tint]')).toHaveAttribute('data-tint', '#1b2a33', { timeout: 20_000 });
  await expect(left().locator(`.tab-group[data-group="${groupId}"] > .tab-group-head .ico [data-tint]`)).toHaveAttribute('data-tint', 'team-5', { timeout: 20_000 });
});

test('the send picker sends one thing to several conversations at once: ticked rows, Send to N, the same page in each one’s field', async () => {
  const server = await startServer({ '/': '<!doctype html><title>Front</title><h1>Front</h1>' });
  try {
    const address = `${server.url}/`;
    await bridge('item:open-url', { input: address, background: false });
    const bar = mozel.chrome.locator('.stage-bar .pane-header[data-kind="web"]');
    await expect(bar).toBeVisible({ timeout: 15_000 });
    await bar.locator('.pane-tools .agent-tool').click();
    const pickerPage = (): Page => mozel.app.windows().find((one) => one.url().endsWith('/picker.html'))!;
    await expect.poll(() => pickerPage()?.locator('.pk-card').isVisible() ?? false, { timeout: 10_000 }).toBe(true);
    const picker = pickerPage();
    // Every conversation the right sidebar lists (T3 Code's two, Orca's two): the two of T3 Code's project are sent to.
    await expect.poll(() => picker.locator('.pk-row').count()).toBeGreaterThanOrEqual(2);
    const row = (title: string) => picker.locator('.pk-row', { has: picker.locator('.pk-t', { hasText: new RegExp(`^${title}$`) }) });
    const one = row('spike one');
    const two = row('spike approval claudeAgent');
    const threads = [(await one.getAttribute('data-thread'))!, (await two.getAttribute('data-thread'))!];
    await expect(picker.locator('.pk-foot')).toHaveText(/^Start a conversation about this page$/);
    // One ticked by its box: the start row says Send to 1.
    await one.locator('.pk-tick').click();
    await expect(one).toHaveAttribute('aria-checked', 'true');
    await expect(picker.locator('.pk-foot')).toHaveText('Send to 1');
    // With one ticked, a press on another row ticks it too (it does not send yet).
    await two.click();
    await expect(two).toHaveAttribute('aria-checked', 'true');
    await expect(picker.locator('.pk-foot')).toHaveText('Send to 2');
    await expect(picker.locator('.pk-row[aria-checked="true"]')).toHaveCount(2);
    await expect(picker.locator('.pk-list')).toHaveAttribute('aria-multiselectable', 'true');
    if (SHOTS) await picker.locator('.pk-card').screenshot({ path: path.join(SHOTS, 'picker-two-ticked.png') });
    await picker.locator('.pk-foot').click();
    // Each one's field holds the page as a chip, and one toast says how many.
    const draft = (threadId: string) => bridge('agent:view', { threadId }).then((view) => (view as { thread: { draft: string } }).thread.draft);
    for (const threadId of threads) await expect.poll(() => draft(threadId), { timeout: 15_000 }).toContain(address);
    await expect(mozel.chrome.locator('.toast')).toContainText('Sent to 2 conversations');
  } finally {
    await server.close();
  }
});
