// The sidebar's search (shared/tab-filter.ts): a field always in the row under the favorites, its magnifier at the
// row's end, or `/`. Words filter the whole list as they are typed; a filter that matches nothing says so; Escape clears
// it and gives the list the keyboard; ↓ goes into the results. The skipped tests below cover chips that showed the tabs
// by what they are and by what they need. The conversation is a thread of T3 Code's (decision 0015) on the stand-in for
// its server, whose recorded approval makes it wait for the user.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, pairT3, question, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;

test.beforeAll(async () => {
  server = await startServer({
    '/alpha': '<title>Alpha page</title><p>alpha</p>',
    '/beta': '<title>Beta page</title><p>beta</p>',
  });
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-filter-')));
  mkdirSync(path.join(base, 'work'));
  // T3's server, with no threads and one project: the work folder.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  fake.addProjectElsewhere({ title: 'work', root: path.join(base, 'work') });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await server?.close();
});

// Skipped: the search field has no chips under it; the search is its words only.
test.skip('the magnifier shows the tabs by kind and by need, closes the extra copies, and Escape ends it', async () => {
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  const rows = chrome.locator('.space-open .item');
  // Two copies of one page, another page, a terminal, a board, and a conversation with an agent that has answered.
  await bridge('item:create', { kind: 'web', url: `${server.url}/alpha` });
  await bridge('item:create', { kind: 'web', url: `${server.url}/beta` });
  await bridge('item:create', { kind: 'web', url: `${server.url}/alpha#later` });
  await bridge('item:create', { kind: 'terminal' });
  await bridge('board:new');
  const work = path.join(base, 'work');
  await pairT3(mozel, fake, [work]);
  const { taskId } = (await bridge('task:create', { prompt: 'say The parser keeps the query.', presetId: 'claude', cwd: work, isolation: 'local', start: { access: 'supervised', behind: true } })) as { taskId: string };
  // The conversation waits for the user: an approval asked in T3 (the stand-in's recorded one) stands on its row. Asked
  // once the stand-in has played the launch's run to its end (its shell line says idle before its last thread events).
  const t3id = taskId.replace(/^t3-/, '');
  await expect.poll(() => fake.log(t3id).some((one) => one.event.type === 'run.updated' && one.event.payload['status'] === 'completed'), { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => ((await bridge('agent:list')) as Array<{ id: string; status: string }>).find((one) => one.id === taskId)?.status, { timeout: 30_000 }).toBe('idle');
  void fake.approvalWaits(t3id, 'Write the file, please');
  await expect(chrome.locator('.item .pball[data-bead="waits"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(rows.filter({ hasText: /^Alpha page/ })).toHaveCount(2);
  const all = await rows.count();

  // The magnifier, at the end of the search row under the favorites, begins a search with the keyboard in its field. The
  // broom and the order stand on the ordinary section's rule.
  const funnel = chrome.locator('.search-row .search-btn');
  // A conversation waits for the user here, and nothing stands between the field and its magnifier; the waiting
  // conversation says so on its own row, in the right sidebar.
  const waiting = chrome.locator('.sidebar-right .item', { hasText: /The parser keeps the query/ });
  await expect(waiting).toHaveCount(1);
  expect(await chrome.evaluate(() => [...document.querySelectorAll('.space-open .search-row > *')].filter((el) => (el as HTMLElement).getClientRects().length > 0).map((el) => el.className))).toEqual(['filter-input', 'iconbtn search-btn']);
  await expect(chrome.locator('.sidebar .waits-lens')).toHaveCount(0);
  expect(await chrome.evaluate(() => [...document.querySelectorAll('.space-open .rest-rule .rule-tools > *')].map((el) => (el as HTMLElement).dataset['part']))).toEqual(['sweep', 'sort']);
  await funnel.click();
  await expect(chrome.locator('.search-row')).toHaveClass(/\bon\b/);
  await expect(chrome.locator('.filter-panel')).toBeVisible();
  await expect(chrome.locator('.filter-input')).toBeFocused();
  await expect(funnel).toHaveAttribute('aria-pressed', 'true');
  const chip = (name: RegExp) => chrome.locator('.filter-chips').getByRole('button', { name });
  // A chip for each kind there is in this list, and for each need there is; none for what there is not. The conversation
  // stands in the right sidebar, never in this list: neither its kind nor its need is offered here.
  await expect(chip(/^Terminals$/)).toBeVisible();
  await expect(chip(/^Boards$/)).toBeVisible();
  await expect(chip(/^Open twice or more$/)).toBeVisible();
  await expect(chip(/^Agents$/)).toHaveCount(0);
  await expect(chip(/^Need you$/)).toHaveCount(0);
  await expect(chrome.getByRole('button', { name: /^Asleep, / })).toHaveCount(0);

  // A kind: only its tabs. Two kinds: either.
  await chip(/^Terminals$/).click();
  await expect(chip(/^Terminals$/)).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);
  await chip(/^Boards$/).click();
  await expect(rows).toHaveCount(2);
  await chip(/^Terminals$/).click();
  await chip(/^Boards$/).click();
  await expect(rows).toHaveCount(all);

  // Words match titles. What the agent said is the conversation's, on the right: this list has nothing to find there.
  await chrome.locator('.filter-input').fill('alpha');
  await expect(rows).toHaveCount(2);
  await chrome.locator('.filter-input').fill('query parser');
  await expect(rows).toHaveCount(0);
  await expect(chrome.locator('.filter-empty')).toHaveText('No tab matches');
  await expect(chrome.locator('.sidebar-right .item', { hasText: /The parser keeps the query/ })).toHaveCount(1);
  await chrome.locator('.filter-input').fill('');

  // The pages open twice, together; one press keeps the one in front (else the first) and closes the rest.
  await chip(/^Open twice or more$/).click();
  await expect(rows).toHaveCount(2);
  const tidy = chrome.getByRole('button', { name: 'Close 1 extra copy' });
  // It asks first; Cancel closes nothing.
  await tidy.click();
  await expect(question(mozel)).toContainText('Close 1 extra copy?');
  await answer(mozel, 'Cancel');
  await expect(rows).toHaveCount(2);
  await tidy.click();
  await answer(mozel, 'Close 1 Tab');
  await expect(rows).toHaveCount(0);
  await expect(chrome.locator('.filter-empty')).toHaveText('No tab matches');
  await expect(tidy).toHaveCount(0);

  // Escape from a chip ends the filter: every tab is back, but the copy that was closed.
  await chip(/^Open twice or more$/).focus();
  await chrome.keyboard.press('Escape');
  await expect(chrome.locator('.search-row')).not.toHaveClass(/\bon\b/);
  await expect(chrome.locator('.filter-panel')).toBeHidden();
  await expect(funnel).toHaveAttribute('aria-pressed', 'false');
  await expect(rows).toHaveCount(all - 1);
  await expect(rows.filter({ hasText: /^Alpha page/ })).toHaveCount(1);
});

// Skipped: the search field has no chips under it; the search is its words only.
test.skip('what a filter shows is put into a folder of its own, or closed together and brought back by Undo; conversations stay', async () => {
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  const rows = chrome.locator('.space-open .item');
  // A fragment: the test server names its pages by the whole request, so a query would have no title.
  await bridge('item:create', { kind: 'web', url: `${server.url}/beta#second` });
  await expect(rows.filter({ hasText: /^Beta page/ })).toHaveCount(2);
  const all = await rows.count();
  const funnel = chrome.locator('.search-row .search-btn');
  await funnel.click();
  await expect(chrome.locator('.filter-input')).toBeFocused();
  // Words that find the pages: the actions stand under the chips, the folder named for the words.
  await chrome.locator('.filter-input').fill('page');
  await expect(rows).toHaveCount(3);
  const act = (name: RegExp) => chrome.locator('.filter-chips').getByRole('button', { name });
  await act(/^Put 3 into a folder$/).click();
  const folder = chrome.locator('.tab-group', { has: chrome.locator('.tab-group-head', { hasText: /^page/ }) });
  await expect(folder.locator('.item')).toHaveCount(3);

  // Closed together: the toast offers Undo, and Undo brings every one back.
  await act(/^Close 3$/).click();
  await expect(rows).toHaveCount(0);
  await expect(chrome.locator('.sidebar-right .item', { hasText: /The parser keeps the query/ })).toHaveCount(1);
  const toast = chrome.locator('.toast');
  await expect(toast.locator('.toast-words')).toHaveText('Closed 3 tabs');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: /^Beta page/ })).toHaveCount(2);

  // A conversation is never among what is shown here (it stands on the right): the actions closed pages and boards, and
  // the conversation stayed where it is (above).
  await chrome.locator('.filter-input').fill('');
  await chrome.keyboard.press('Escape');
  await expect(rows).toHaveCount(all);
});

// Skipped: the search field has no chips under it; the search is its words only.
test.skip('arranged by need: what needs the user first, the rest after, each section headed by its bead; folders wait until it ends', async () => {
  const { chrome } = mozel;
  const funnel = chrome.locator('.search-row .search-btn');
  const groups = chrome.locator('.space-open .tab-group');
  await expect(groups).not.toHaveCount(0);
  await funnel.click();
  const arrange = chrome.getByRole('button', { name: 'Arrange by need' });
  await arrange.click();
  await expect(arrange).toHaveAttribute('aria-pressed', 'true');
  const heads = chrome.locator('.space-open .need-head');
  // Nothing in this list needs the user: the conversation that waits stands in the right sidebar. One section, headed by
  // its sign alone; no folder is drawn meanwhile.
  await expect(heads).toHaveCount(1);
  await expect(heads.first()).toHaveAttribute('aria-label', 'The rest');
  expect(await heads.evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText.trim()))).toEqual(['']);
  await expect(chrome.locator('.space-open .item', { hasText: /The parser keeps the query/ })).toHaveCount(0);
  await expect(groups).toHaveCount(0);
  // Rows are not dragged in an order by need.
  expect(await chrome.locator('.space-open .item[draggable]').count()).toBe(0);
  // Ending the panel ends the arrangement: the folders are back.
  await chrome.keyboard.press('Escape');
  await expect(heads).toHaveCount(0);
  await expect(groups).not.toHaveCount(0);
});

test('the search is its words only: the magnifier opens the field and no chips stand under it', async () => {
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  // Pages, a terminal and a board, for the search after this one.
  await bridge('item:create', { kind: 'web', url: `${server.url}/alpha` });
  await bridge('item:create', { kind: 'web', url: `${server.url}/beta` });
  await bridge('item:create', { kind: 'web', url: `${server.url}/alpha#later` });
  await bridge('item:create', { kind: 'terminal' });
  await bridge('board:new');
  await expect.poll(() => chrome.locator('.space-open .list .item').count()).toBeGreaterThan(3);
  await chrome.locator('.space-open .search-row').click();
  await expect(chrome.locator('.filter-input')).toBeFocused();
  await expect(chrome.locator('.filter-panel')).toBeHidden();
  await chrome.keyboard.press('Escape');
});

test('the search row: words typed in its field filter the whole list at once; Escape clears them and gives the list the keyboard; ↓ goes into the results', async () => {
  const { chrome } = mozel;
  const rows = chrome.locator('.space-open .list .item');
  const field = chrome.locator('.search-row .filter-input');
  const all = await rows.count();
  expect(all).toBeGreaterThan(3);
  // The field is there before anything is pressed, quiet; a press in it begins the search.
  await expect(field).toBeVisible();
  await expect(chrome.locator('.search-row')).not.toHaveClass(/\bon\b/);
  await field.click();
  await expect(field).toBeFocused();
  await expect(chrome.locator('.search-row')).toHaveClass(/\bon\b/);
  // Each key filters at once, across the whole list (folders and loose tabs alike).
  await field.pressSequentially('bet', { delay: 20 });
  await expect(rows).toHaveCount(1);
  expect(await rows.evaluateAll((els) => els.map((el) => el.querySelector('.label')?.textContent ?? ''))).toEqual(['Beta page']);
  // ↓: the keyboard into the results, on the first.
  await chrome.keyboard.press('ArrowDown');
  await expect(chrome.locator('.space-open .list:not(.pinned)')).toBeFocused();
  await expect(chrome.locator('.space-open .list .item.kbd .label')).toHaveText('Beta page');
  // Back in the field, Escape clears it: every tab again, the list has the keyboard, the row is quiet.
  await field.focus();
  await chrome.keyboard.press('Escape');
  await expect(field).toHaveValue('');
  await expect(rows).toHaveCount(all);
  await expect(chrome.locator('.space-open .list:not(.pinned)')).toBeFocused();
  await expect(chrome.locator('.search-row')).not.toHaveClass(/\bon\b/);
  await expect(chrome.locator('.filter-panel')).toBeHidden();
  // Leaving an empty field ends the search too; words left in it keep it on.
  await field.click();
  await expect(chrome.locator('.search-row')).toHaveClass(/\bon\b/);
  await chrome.locator('.sidebar:not(.sidebar-right) .titlebar').click({ position: { x: 5, y: 5 } });
  await expect(chrome.locator('.search-row')).not.toHaveClass(/\bon\b/);
  await field.fill('alpha');
  await chrome.locator('.sidebar:not(.sidebar-right) .titlebar').click({ position: { x: 5, y: 5 } });
  await expect(chrome.locator('.search-row')).toHaveClass(/\bon\b/);
  await expect(rows).not.toHaveCount(all);
  await chrome.locator('.search-row .search-btn').click();
  await expect(field).toHaveValue('');
  await expect(rows).toHaveCount(all);
});
