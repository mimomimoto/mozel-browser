// Design on a page (like Cursor's Design Mode): an element marked for a conversation is changed in place from its mark
// beside the field, its words and its look, at once on the page; what was changed goes with the next message for the
// agent to make so in the source; an empty field sets a property back, and a mark taken out sets its element back. The
// conversation is a thread of T3 Code's (decision 0015), on the stand-in for its server (e2e/fixtures/t3-fake.mjs),
// whose answers are the test's words; the page is served on this machine.
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, pairT3, startServer, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
const PAGE = `<!doctype html><title>Design</title><body style="margin:0;font:16px sans-serif">
<button id="save" style="position:absolute;left:40px;top:40px;padding:8px;color:rgb(10, 20, 30)">Save</button>
<p id="rich" style="position:absolute;left:40px;top:140px;margin:0">Some <b>bold</b> words</p></body>`;

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await server?.close();
});

test('a marked element is changed in place from its mark, and what changed goes to the agent; set back, and taken out', async () => {
  test.setTimeout(180_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-design-')));
  const work = path.join(base, 'work');
  mkdirSync(work);
  server = await startServer({ '/design': PAGE });
  // T3's server, with no threads and one project: the work folder.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5, empty: true });
  fake.addProjectElsewhere({ title: 'work', root: work });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  const { chrome } = mozel;
  const bridge = (c: string, p?: unknown) => chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
  await pairT3(mozel, fake, [work]);
  fake.nextAnswer('Ready.');
  await bridge('task:create', { prompt: 'say Ready.', presetId: 'claude', cwd: work, isolation: 'local', start: { access: 'supervised' } });
  const conv = chrome.locator('.pane .cv');
  await expect(conv).toBeVisible({ timeout: 30_000 });
  await expect(conv.locator('.cv-said', { hasText: /^Ready\.$/ })).toBeVisible({ timeout: 30_000 });
  type Snap = { items: Record<string, { id: string; kind: string; threadId?: string }> };
  const agent = Object.values(((await bridge('state:get')) as Snap).items).find((item) => item.kind === 'agent')!;
  const address = `${server.url}/design`;
  const pageId = ((await bridge('item:open-url', { input: address, background: true })) as { itemId: string }).itemId;
  await bridge('layout:set', { kind: 'columns', itemIds: [agent.id, pageId] });
  await bridge('item:activate', { itemId: agent.id });
  const page = () => mozel.app.windows().find((candidate) => candidate.url() === address)!;
  await expect.poll(async () => (page() as ReturnType<typeof page> | undefined)?.evaluate(() => document.readyState).catch(() => ''), { timeout: 20_000 }).toBe('complete');
  /** A press as the system sends it to the page's view: main sees it before the page does. */
  const press = (x: number, y: number) =>
    mozel.app.evaluate(
      async ({ webContents }, [url, at]) => {
        const contents = webContents.getAllWebContents().find((candidate) => candidate.getURL() === url)!;
        for (const type of ['mouseMove', 'mouseDown', 'mouseUp'] as const) {
          contents.sendInputEvent({ type, x: at[0], y: at[1], button: 'left', clickCount: 1 });
          await new Promise((resolve) => setTimeout(resolve, 60));
        }
      },
      [address, [x, y]] as const,
    );
  const centre = (selector: string) => page().evaluate((sel) => {
    const r = document.querySelector(sel)!.getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)] as const;
  }, selector);
  /** A point on the paragraph's own words (its first), not on the element inside it. */
  const onWords = (selector: string) => page().evaluate((sel) => {
    const r = document.querySelector(sel)!.getBoundingClientRect();
    return [Math.round(r.left + 6), Math.round(r.top + r.height / 2)] as const;
  }, selector);
  const looks = (selector: string, prop: string) => page().evaluate(([sel, name]) => getComputedStyle(document.querySelector(sel)!).getPropertyValue(name), [selector, prop] as const);
  const spots = () => conv.locator('.cv-spot');

  // Marked: the button, then the paragraph of rich words.
  // (The pointer is begun from the Agent menu of the page's bar, e2e/page-bar.spec.ts; here as that menu asks main for it.
  // That bar is the page's while the page has the keyboard: one bar in the top row, for the pane with it.)
  await bridge('item:activate', { itemId: pageId });
  await bridge('marks:toggle', { itemId: pageId });
  await expect(chrome.locator('.stage-bar .agent-tool')).toHaveClass(/\bon\b/);
  await press(...(await centre('#save')));
  await expect(spots()).toHaveCount(1, { timeout: 10_000 });
  await press(...(await onWords('#rich')));
  await expect(spots()).toHaveCount(2, { timeout: 10_000 });

  // The button's panel: its words and its look as the page shows them.
  await spots().nth(0).getByRole('button', { name: /^Change mark 1 on the page/ }).click();
  const panel = conv.locator('.cv-design');
  await expect(panel).toBeVisible();
  const value = (label: string) => panel.getByRole('textbox', { name: label, exact: true });
  await expect(value('Words')).toHaveValue('Save', { timeout: 10_000 });
  await expect(value('Words')).toBeFocused();
  await expect(value('padding')).toHaveValue('8px');
  await expect(value('color')).toHaveValue('rgb(10, 20, 30)');
  // The rest of its look a press away.
  await expect(value('opacity')).toHaveCount(0);
  await panel.getByRole('button', { name: 'More: line height, spacing, size, opacity' }).click();
  await expect(value('opacity')).toHaveValue('1');
  // The keyboard goes to the first of them.
  await expect(value('line-height')).toBeFocused();
  // Changed: at once on the page, and said with the mark.
  await value('Words').fill('Save changes');
  await value('Words').press('Enter');
  await expect.poll(() => page().evaluate(() => document.querySelector('#save')!.textContent)).toBe('Save changes');
  await value('padding').fill('12px 20px');
  await value('padding').press('Enter');
  await expect.poll(() => looks('#save', 'padding')).toBe('12px 20px');
  await value('color').fill('rebeccapurple');
  await value('color').press('Enter');
  await expect(value('color')).toHaveValue('rgb(102, 51, 153)');
  await expect.poll(() => looks('#save', 'color')).toBe('rgb(102, 51, 153)');
  await expect(spots().nth(0).locator('.cv-spot-changed')).toHaveCount(1);
  await expect(panel.locator('.cv-design-row.changed .cv-design-label')).toHaveText(['Words', 'color', 'padding']);
  // An empty field sets it back: the colour is the page's own again, and is not said.
  await value('color').fill('');
  await value('color').press('Enter');
  await expect.poll(() => looks('#save', 'color')).toBe('rgb(10, 20, 30)');
  await expect(panel.locator('.cv-design-row.changed .cv-design-label')).toHaveText(['Words', 'padding']);
  // A value that would fetch something is refused before the page sees it.
  await expect(bridge('marks:design', { threadId: agent.threadId, n: 1, prop: 'background-color', value: 'url(https://example.invalid/x)' })).rejects.toThrow(/Not a value that may be given here/);
  await expect(bridge('marks:design', { threadId: agent.threadId, n: 1, prop: 'position', value: 'fixed' })).rejects.toThrow();

  // The paragraph's words are not plain (they hold an element): no field for them, only its look.
  await spots().nth(1).getByRole('button', { name: /^Change mark 2 on the page/ }).click();
  await expect(value('margin')).toHaveValue('0px', { timeout: 10_000 });
  await expect(panel.getByRole('textbox', { name: 'Words', exact: true })).toHaveCount(0);
  await spots().nth(1).getByRole('button', { name: /^Change mark 2 on the page/ }).click();
  await expect(panel).toHaveCount(0);

  // The message goes: the agent is told what was changed of mark 1, from what to what, to make so in the source.
  const input = conv.locator('.cv-input');
  fake.nextAnswer('Done.');
  await input.fill('say Done.\nMake [1] like this.');
  await input.press('Enter');
  await expect(conv.locator('.cv-said', { hasText: /^Done\.$/ })).toBeVisible({ timeout: 30_000 });
  const view = (await bridge('agent:view', { threadId: agent.threadId })) as { thread: { entries: Array<{ kind: string; text?: string }> } };
  const told = view.thread.entries.filter((entry) => entry.kind === 'user').at(-1)!.text!;
  expect(told).toContain('Changed on the page by the user, to be made so in the source (the page showed it live):\n- its words: “Save” → “Save changes”\n- padding: 8px → 12px 20px');
  expect(told).not.toContain('- color:');
  // The marks left with their message; the page keeps showing the change until it is loaded again.
  await expect(spots()).toHaveCount(0);
  expect(await page().evaluate(() => document.querySelector('#save')!.textContent)).toBe('Save changes');

  // A mark taken out sets its element back.
  await press(...(await onWords('#rich')));
  await expect(spots()).toHaveCount(1, { timeout: 10_000 });
  await spots().nth(0).getByRole('button', { name: /^Change mark 1 on the page/ }).click();
  await value('margin').fill('6px');
  await value('margin').press('Enter');
  await expect.poll(() => looks('#rich', 'margin')).toBe('6px');
  await spots().nth(0).getByRole('button', { name: /^Take mark / }).click();
  await expect.poll(() => looks('#rich', 'margin')).toBe('0px');
  await expect(spots()).toHaveCount(0);
});
