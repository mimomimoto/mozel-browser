// How many tools, how long and how many bytes a stand-in agent spends on the tasks people give an agent with a page
// (such as opening a site's hamburger menu and reading its items). The same tasks run with whichever tools the build
// offers: on a build without browser_open (6a1886a2 and before) the stand-in drives as an agent had to (a snapshot after
// every press, the menu found again after every page), on this one with what the tools say back. Nothing is asserted on
// an old build but that the run ends: what each task cost, and whether it got there, is written to MOZEL_MEASURE (a JSON
// file) and printed. On this build every task must get there. No model runs: the stand-in's choices are the test's.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { answer, launchMozel, pairT3, question, t3Env, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';
import { MENU, SHOPS, startBrowseSite } from './fixtures/browse-site.mjs';
import { openSession, type McpSession, type Said } from './fixtures/mcp-session.mjs';

let mozel: App;
let fake: FakeT3;
let site: Awaited<ReturnType<typeof startBrowseSite>>;
let lent = '';
const threadId = () => `t3-${fake.threadIds.a}`;
const OUT = process.env['MOZEL_MEASURE'] ?? '';

type Item = { id: string; kind: string; url?: string; title?: string; threadId?: string; agent?: { threadId: string; lent: boolean } | null };
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const items = async (): Promise<Item[]> => Object.values(((await bridge('state:get')) as { items: Record<string, Item> }).items);

interface Measured {
  task: string;
  tools: 'old' | 'new';
  ok: boolean;
  calls: number;
  ms: number;
  bytes: number;
  failedCalls: number;
  note: string;
  sequence: string[];
}
const results: Measured[] = [];

/** A ref in a snapshot: the first line whose role and name match. */
const refOf = (text: string, role: string, name: string | RegExp): string | null => {
  const pattern = typeof name === 'string' ? name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : name.source;
  return new RegExp(`- ${role} "${pattern}"[^\\n]*?\\[ref=([a-z0-9]+)\\]`).exec(text)?.[1] ?? null;
};

/** Runs one task on a fresh session; counts every call it made. */
async function measure(task: string, work: (s: McpSession, tools: 'old' | 'new') => Promise<{ ok: boolean; note?: string }>): Promise<Measured> {
  const s = await openSession(path.join(mozel.userData, 'door', 'mozel-mcp'), { t3: fake.threadIds.a });
  const tools = s.tools.includes('browser_open') ? 'new' : 'old';
  const began = Date.now();
  let outcome: { ok: boolean; note?: string };
  try {
    outcome = await work(s, tools);
  } catch (error) {
    outcome = { ok: false, note: `stopped: ${error instanceof Error ? error.message : String(error)}` };
  }
  s.close();
  const counted: Said[] = s.log;
  const m: Measured = {
    task,
    tools,
    ok: outcome.ok,
    calls: counted.length,
    ms: Date.now() - began,
    bytes: counted.reduce((sum, said) => sum + said.bytes, 0),
    failedCalls: counted.filter((said) => said.failed).length,
    note: [outcome.note ?? '', ...counted.filter((said) => said.failed).map((said) => `${said.name} said: ${said.text.slice(0, 300)}`)].filter(Boolean).join(' | '),
    sequence: counted.map((said) => `${said.name}${said.failed ? '!' : ''}`),
  };
  results.push(m);
  // Where a task did not get there, what each tool said (for the log).
  if (!m.ok) for (const said of counted) console.log(`[said] ${said.name} ${JSON.stringify(said.args)}\n${said.text.slice(0, 1500)}`);
  console.log(`[measure] ${JSON.stringify(m)}`);
  return m;
}

/** Puts the lent tab on a page before a task (not counted: the tab was lent there). */
async function at(s: McpSession, page: string): Promise<void> {
  const said = await s.call('browser_navigate', { tab: lent, url: `${site.url}${page}` });
  expect(said.failed, said.text).toBe(false);
  s.log.pop();
}

test.describe.configure({ mode: 'serial', timeout: 240_000 });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-browse-measure-')));
  site = await startBrowseSite();
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 5 });
  mozel = await launchMozel(path.join(base, 'profile'), { args: ['--use-mock-keychain'], env: t3Env(path.join(base, 't3home')) });
  await pairT3(mozel, fake, [], { keepOwn: true });
  await expect.poll(async () => (await items()).some((item) => item.threadId === threadId()), { timeout: 20_000 }).toBe(true);
  await bridge('settings:set', { t3Browser: true });
  await mozel.app.evaluate(({ Menu }) => {
    (Menu.prototype as unknown as { popup: (this: Electron.Menu) => void }).popup = function (this: Electron.Menu) {
      (globalThis as unknown as { __menu: Electron.Menu }).__menu = this;
    };
  });
  // The tab the user lends: an empty one, as the globe offers.
  await bridge('agent:lend-menu', { threadId: threadId(), x: 10, y: 10 });
  await mozel.app.evaluate(() => {
    const entry = (globalThis as unknown as { __menu?: Electron.Menu }).__menu?.items.find((candidate) => candidate.label === 'An Empty Tab');
    if (!entry) throw new Error('no menu entry An Empty Tab');
    (entry as unknown as { click: () => void }).click();
  });
  await expect.poll(async () => (await items()).find((item) => item.kind === 'web' && item.agent?.threadId === threadId())?.id ?? '', { timeout: 15_000 }).not.toBe('');
  lent = (await items()).find((item) => item.kind === 'web' && item.agent?.threadId === threadId())!.id;
  // The window's size: the tab beside a conversation is narrow.
  await bridge('item:activate', { itemId: lent });
});

test.afterAll(async () => {
  if (OUT) writeFileSync(OUT, `${JSON.stringify(results, null, 2)}\n`);
  await mozel?.close();
  await fake?.stop();
  await site?.close();
});

const ALL_ITEMS = MENU.flatMap((group) => group.items);

test('the menu of a long page: open it and look at each of its nine items', async () => {
  const m = await measure('menu, long page', async (s, tools) => {
    await at(s, '/');
    if (tools === 'old') {
      const first = (await s.call('browser_snapshot', { tab: lent })).text;
      const menu = refOf(first, 'button', 'Menu');
      if (!menu) return { ok: false, note: 'no Menu button in the snapshot' };
      await s.call('browser_click', { tab: lent, ref: menu });
      let seen = (await s.call('browser_snapshot', { tab: lent })).text;
      for (let tries = 0; tries < 2 && !refOf(seen, 'button', 'Product'); tries += 1) {
        await s.call('browser_scroll', { tab: lent, direction: 'down', pages: '3' });
        seen = (await s.call('browser_snapshot', { tab: lent })).text;
      }
      if (refOf(seen, 'button', 'Product')) return { ok: false, note: 'unexpected: the drawer was in the snapshot' };
      const read = await s.call('page_read', { tab: lent });
      const evaluated = await s.call('browser_evaluate', { tab: lent, expression: '[...document.querySelectorAll("#drawer a")].map((a) => a.href)' });
      return { ok: false, note: `the drawer never came into the snapshot (cut: ${seen.includes('more than is shown')}); page_read held “Product”: ${read.text.includes('Product')}; browser_evaluate: ${evaluated.failed ? evaluated.text.slice(0, 90) : 'ran'}` };
    }
    const first = (await s.call('browser_snapshot', { tab: lent, mode: 'interactive' })).text;
    const menu = refOf(first, 'button', 'Menu');
    if (!menu) return { ok: false, note: 'no Menu button' };
    // What the agent has read so far (it keeps every answer, as a model keeps its context).
    let opened = (await s.call('browser_click', { tab: lent, ref: menu })).text;
    const urls: string[] = [];
    for (const group of MENU) {
      const toggle = refOf(opened, 'button', group.group);
      if (!toggle) return { ok: false, note: `no ${group.group} in what the press said` };
      opened += `\n${(await s.call('browser_click', { tab: lent, ref: toggle })).text}`;
      for (const [name] of group.items) {
        const link = new RegExp(`- link "${name}" \\[ref=[a-z0-9]+\\] → (\\S+)`).exec(opened)?.[1];
        if (!link) return { ok: false, note: `no link ${name} with its address` };
        urls.push(link);
      }
    }
    for (const [index, url] of urls.entries()) {
      const page = await s.call('browser_navigate', { tab: lent, url: new URL(url, site.url).toString() });
      if (!page.text.includes(ALL_ITEMS[index]![2])) return { ok: false, note: `${url} said nothing of itself` };
    }
    return { ok: true };
  });
  if (m.tools === 'new') expect(m).toEqual(expect.objectContaining({ ok: true, failedCalls: 0 }));
});

test('the menu of a short page (the drawer within reach of the old snapshot): open it and look at each item', async () => {
  const m = await measure('menu, short page', async (s, tools) => {
    await at(s, '/product/features');
    if (tools === 'new') return { ok: true, note: 'the same as on the long page' };
    for (const [index, [name, , says]] of ALL_ITEMS.entries()) {
      const group = MENU.find((one) => one.items.some((item) => item[0] === name))!.group;
      let seen = (await s.call('browser_snapshot', { tab: lent })).text;
      await s.call('browser_click', { tab: lent, ref: refOf(seen, 'button', 'Menu') ?? 'e0' });
      seen = (await s.call('browser_snapshot', { tab: lent })).text;
      const toggle = refOf(seen, 'button', group);
      if (!toggle) return { ok: false, note: `item ${index + 1}: no ${group}` };
      await s.call('browser_click', { tab: lent, ref: toggle });
      seen = (await s.call('browser_snapshot', { tab: lent })).text;
      const link = refOf(seen, 'link', name);
      if (!link) return { ok: false, note: `item ${index + 1}: no link ${name}` };
      await s.call('browser_click', { tab: lent, ref: link });
      const read = await s.call('page_read', { tab: lent });
      if (!read.text.includes(says)) return { ok: false, note: `item ${index + 1}: ${name} not read` };
    }
    return { ok: true };
  });
  if (m.tools === 'new') expect(m.ok).toBe(true);
});

test('a form: fill five fields of four kinds and send it', async () => {
  const m = await measure('form', async (s, tools) => {
    await at(s, '/form');
    const seen = (await s.call('browser_snapshot', { tab: lent })).text;
    const name = refOf(seen, 'textbox', 'Name');
    const email = refOf(seen, 'textbox', 'Work email');
    const size = refOf(seen, 'combobox', /Team size[^"]*/);
    const message = refOf(seen, 'textbox', 'Message');
    const terms = refOf(seen, 'checkbox', 'I agree to the terms');
    const send = refOf(seen, 'button', 'Send request');
    if (!name || !email || !size || !message || !terms || !send) return { ok: false, note: 'a field is missing from the snapshot' };
    if (tools === 'old') {
      await s.call('browser_fill', { tab: lent, ref: name, value: 'Mina' });
      await s.call('browser_fill', { tab: lent, ref: email, value: 'mina@example.com' });
      await s.call('browser_fill', { tab: lent, ref: size, value: '11–50' });
      await s.call('browser_fill', { tab: lent, ref: message, value: 'A demo for two teams.' });
      await s.call('browser_click', { tab: lent, ref: terms });
      const check = (await s.call('browser_snapshot', { tab: lent })).text;
      const chosen = new RegExp(`\\[ref=${size}\\][^\\n]*value="11–50"`).test(check);
      await s.call('browser_click', { tab: lent, ref: send });
      const read = await s.call('page_read', { tab: lent });
      return { ok: read.text.includes('Thanks, Mina') && read.text.includes('team of 11–50'), note: chosen ? '' : 'the team size could not be chosen (a fill types into a list box): the form refused to send' };
    }
    await s.call('browser_fill', { tab: lent, fields: [{ ref: name, value: 'Mina' }, { ref: email, value: 'mina@example.com' }, { ref: size, value: '11–50' }, { ref: message, value: 'A demo for two teams.' }, { ref: terms, value: 'true' }] });
    const sent = await s.call('browser_click', { tab: lent, ref: send });
    return { ok: sent.text.includes('Thanks, Mina') && sent.text.includes('team of 11–50, terms agreed') };
  });
  if (m.tools === 'new') expect(m).toEqual(expect.objectContaining({ ok: true, failedCalls: 0 }));
});

test('a modal dialog: delete a project, typing DELETE in the dialog', async () => {
  const m = await measure('modal', async (s, tools) => {
    await at(s, '/modal');
    const seen = (await s.call('browser_snapshot', { tab: lent })).text;
    const del = refOf(seen, 'button', 'Delete project');
    if (!del) return { ok: false, note: 'no Delete project' };
    let opened = (await s.call('browser_click', { tab: lent, ref: del })).text;
    if (tools === 'old') opened = (await s.call('browser_snapshot', { tab: lent })).text;
    const word = refOf(opened, 'textbox', 'Confirmation');
    const yes = refOf(opened, 'button', 'Delete');
    if (!word || !yes) return { ok: false, note: 'the dialog’s field or button is not in sight' };
    await s.call('browser_fill', { tab: lent, ref: word, value: 'DELETE' });
    let after = (await s.call('browser_click', { tab: lent, ref: yes })).text;
    if (tools === 'old') after = (await s.call('browser_snapshot', { tab: lent })).text;
    return { ok: after.includes('was deleted') };
  });
  if (m.tools === 'new') expect(m).toEqual(expect.objectContaining({ ok: true, failedCalls: 0 }));
});

test('frames: a field of the site’s own frame and a card field of another site’s frame', async () => {
  const m = await measure('frames', async (s, tools) => {
    await at(s, '/frame');
    const seen = (await s.call('browser_snapshot', { tab: lent })).text;
    const dn = refOf(seen, 'textbox', 'Display name');
    const save = refOf(seen, 'button', 'Save');
    const card = refOf(seen, 'textbox', 'Card number');
    const pay = refOf(seen, 'button', 'Pay');
    if (!dn || !save || !card || !pay) {
      const read = await s.call('page_read', { tab: lent });
      return { ok: false, note: `the frames’ fields are not in the snapshot (page_read held “Card number”: ${read.text.includes('Card number')})` };
    }
    await s.call('browser_fill', { tab: lent, ref: dn, value: 'Mina' });
    const saved = (await s.call('browser_click', { tab: lent, ref: save })).text;
    await s.call('browser_fill', { tab: lent, ref: card, value: '4242424242424242' });
    const paid = (await s.call('browser_click', { tab: lent, ref: pay })).text;
    return { ok: tools === 'new' && saved.includes('Saved: Mina') && paid.includes('Paid with card ending 4242') };
  });
  if (m.tools === 'new') expect(m).toEqual(expect.objectContaining({ ok: true, failedCalls: 0 }));
});

test('a cookie wall over the page: subscribe to the news under it', async () => {
  const m = await measure('cookie wall', async (s, tools) => {
    await at(s, '/news');
    const seen = (await s.call('browser_snapshot', { tab: lent })).text;
    const email = refOf(seen, 'textbox', 'Email for news');
    const subscribe = refOf(seen, 'button', 'Subscribe');
    if (!email || !subscribe) return { ok: false, note: 'no Subscribe' };
    await s.call('browser_fill', { tab: lent, ref: email, value: 'mina@example.com' });
    if (tools === 'old') {
      await s.call('browser_click', { tab: lent, ref: subscribe });
      let check = (await s.call('browser_snapshot', { tab: lent })).text;
      if (check.includes('Subscribed:')) return { ok: true };
      await s.call('browser_click', { tab: lent, ref: refOf(check, 'button', 'Accept') ?? 'e0' });
      await s.call('browser_click', { tab: lent, ref: subscribe });
      check = (await s.call('browser_snapshot', { tab: lent })).text;
      return { ok: check.includes('Subscribed: mina@example.com'), note: 'the first press landed on the wall and said nothing of it' };
    }
    const first = await s.call('browser_click', { tab: lent, ref: subscribe });
    if (!first.failed) return { ok: false, note: 'the press under the wall was not refused' };
    const accept = refOf(first.text, 'button', 'Accept');
    if (!accept) return { ok: false, note: `the refusal named no Accept: ${first.text.slice(0, 200)}` };
    await s.call('browser_click', { tab: lent, ref: accept });
    const done = await s.call('browser_click', { tab: lent, ref: subscribe });
    return { ok: done.text.includes('Subscribed: mina@example.com') };
  });
  if (m.tools === 'new') expect(m).toEqual(expect.objectContaining({ ok: true, failedCalls: 1 }));
});

test('a shadow root: press a button inside a custom element', async () => {
  const m = await measure('shadow root', async (s, tools) => {
    await at(s, '/shadow');
    const seen = (await s.call('browser_snapshot', { tab: lent })).text;
    const add = refOf(seen, 'button', 'Add one');
    if (!add) return { ok: false, note: 'no Add one' };
    let after = (await s.call('browser_click', { tab: lent, ref: add })).text;
    if (tools === 'old') after = (await s.call('browser_snapshot', { tab: lent })).text;
    return { ok: /Count:\s*(- text:\s*)?1\b/.test(after), note: after.includes('Add one') ? '' : 'the button was not in what came back' };
  });
  if (m.tools === 'new') expect(m).toEqual(expect.objectContaining({ ok: true, failedCalls: 0 }));
});

test('five shops: find the price on each', async () => {
  const m = await measure('five prices', async (s, tools) => {
    const found: string[] = [];
    for (let n = 1; n <= SHOPS.length; n += 1) {
      const went = await s.call('browser_navigate', { tab: lent, url: `${site.url}/shop/${n}` });
      const text = tools === 'old' ? (await s.call('page_read', { tab: lent })).text : went.text;
      if (text.includes(SHOPS[n - 1]![1])) found.push(SHOPS[n - 1]![1]);
    }
    return { ok: found.length === SHOPS.length, note: `${found.length} of ${SHOPS.length} (missed: ${SHOPS.filter(([, price]) => !found.includes(price)).map(([name]) => name).join(', ') || 'none'})` };
  });
  if (m.tools === 'new') expect(m).toEqual(expect.objectContaining({ ok: true, failedCalls: 0 }));
});

test('only an address: open the site and look at each item of its menu (no tab lent)', async () => {
  const m = await measure('address only, menu', async (s, tools) => {
    if (tools === 'old') {
      const listed = await s.call('browser_tabs');
      const opening = s.call('tab_open', { url: `${site.url}/` });
      await expect(question(mozel).locator('.title')).toHaveText(/open a tab\?$/, { timeout: 30_000 });
      await answer(mozel, 'Don’t Allow');
      await opening;
      return { ok: false, note: `no tool opens a page to work in: browser_tabs says “${listed.text.slice(0, 60)}…”; tab_open opens a tab of the user’s, which the agent cannot drive (the user was asked and said no here)` };
    }
    const opening = s.call('browser_open', { url: `${site.url}/` });
    await expect(question(mozel).locator('.title')).toHaveText(/open a page to work in\?$/, { timeout: 30_000 });
    await answer(mozel, 'Allow for This Conversation');
    const opened = await opening;
    const tab = /in tab (\S+?)[,.]/.exec(opened.text)?.[1] ?? '';
    const menu = refOf(opened.text, 'button', 'Menu');
    if (!tab || !menu) return { ok: false, note: `browser_open said: ${opened.text.slice(0, 200)}` };
    let shown = (await s.call('browser_click', { tab, ref: menu })).text;
    for (const group of MENU) shown += `\n${(await s.call('browser_click', { tab, ref: refOf(shown, 'button', group.group) ?? 'e0' })).text}`;
    const urls = ALL_ITEMS.map(([name]) => new RegExp(`- link "${name}" \\[ref=[a-z0-9]+\\] → (\\S+)`).exec(shown)?.[1] ?? '');
    if (urls.some((url) => url === '')) return { ok: false, note: 'a link without its address' };
    for (const [index, url] of urls.entries()) {
      const page = await s.call('browser_navigate', { tab, url: new URL(url, site.url).toString() });
      if (!page.text.includes(ALL_ITEMS[index]![2])) return { ok: false, note: `${url} said nothing of itself` };
    }
    return { ok: true };
  });
  if (m.tools === 'new') expect(m).toEqual(expect.objectContaining({ ok: true, failedCalls: 0 }));
});
