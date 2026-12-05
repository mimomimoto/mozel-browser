// Mozel's own AI (shared/mozel-ai.ts, main/mozel-ai.ts) against the T3 stand-in (e2e/fixtures/t3-fake.mjs,
// whose providers and models are the recorded tests/fixtures/t3/server-config.json): Settings › Agents › Mozel's own AI
// lists the host's providers and models live, the default is Claude's Haiku, a use may differ from the default, a page's
// question launches its thread on the page's own choice, a helper runs as a short thread on the default (tagged, settled
// and archived, never a row), and with T3 off every row and every use says so in words. Pictures with MOZEL_SHOTS.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { DEFAULT_AI_CHOICE, type MozelAiSettings } from '../src/shared/mozel-ai.ts';
import { launchMozel, menuCommand, startServer, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

test.describe.configure({ mode: 'serial' });

let mozel: App;
let fake: FakeT3;
let server: Awaited<ReturnType<typeof startServer>>;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const settings = async (): Promise<MozelAiSettings> => ((await bridge('settings:get')) as { mozelAi: MozelAiSettings }).mozelAi;
const launches = () => fake.commands.filter((one) => one['type'] === 'launchThread');
const commandsOf = (threadId: string, type: string) => fake.commands.filter((one) => one['type'] === type && one['threadId'] === threadId);
const texts = (locator: ReturnType<App['chrome']['locator']>) => locator.evaluateAll((all) => all.map((one) => one.textContent ?? ''));
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const openSettings = async (): Promise<void> => {
  // The menu's Settings… toggles the panel: one left open under a tab is closed by it, so a second press brings it up.
  await menuCommand(mozel, 'Settings…');
  const shown = await mozel.chrome.locator('.settings-nav').waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false);
  if (!shown) await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await expect(mozel.chrome.locator('.st-ai-host')).toBeVisible();
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-ai-')));
  server = await startServer({ '/article': '<!doctype html><html><head><title>The Article</title></head><body><article><h1>The Article</h1><p>Six paragraphs would stand here; one is enough for a question.</p></article></body></html>' });
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 25 });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await bridge('settings:set', { notifications: { agentDone: false, replyBar: false }, t3: true });
  await bridge('t3:pair', { link: fake.pairingLink() });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
  await server?.close();
});

test('Settings › Agents › Mozel’s own AI: the host, its providers that are ready and their models come from T3’s catalog; the default is Claude’s Haiku; every use says "Same as default"', async () => {
  await openSettings();
  const headings = await texts(mozel.chrome.locator('.settings-body .section-head h3'));
  // (Orca's block stands between T3 Code's and Mozel's own AI; Conversations follows: Presets were removed.)
  expect(headings.slice(0, 4)).toEqual(['T3 Code', 'Orca', 'Mozel’s own AI', 'Conversations']);
  expect(await settings()).toEqual({ default: DEFAULT_AI_CHOICE, uses: {} });
  // The one host with a catalog; of the recorded config's ten providers the two that are enabled and ready, in T3's order.
  // Every registered host is offered; Orca has no model catalog for Mozel yet, so only T3's lists follow.
  expect(await texts(mozel.chrome.locator('.st-ai-host option'))).toEqual(['T3 Code', 'Orca']);
  expect(await texts(mozel.chrome.locator('.st-ai-provider-default option'))).toEqual(['Codex', 'Claude']);
  await expect(mozel.chrome.locator('.st-ai-provider-default option:checked')).toHaveText('Claude');
  // Claude's thirteen models under its default, by their names; `haiku` of the setting is the Haiku of the day.
  const models = await texts(mozel.chrome.locator('.st-ai-model-default option'));
  expect(models).toHaveLength(14);
  expect(models.slice(0, 3)).toEqual(['Claude’s default', 'Claude Opus 5.5', 'Claude Sonnet 5.5']);
  await expect(mozel.chrome.locator('.st-ai-model-default option:checked')).toHaveText('Claude Haiku 5.5');
  // Haiku 5.5 takes an effort: the select stands, on the model's own.
  await expect(mozel.chrome.locator('.st-ai-effort-default option:checked')).toHaveText('Its own effort');
  expect(await texts(mozel.chrome.locator('.st-ai-effort-default option'))).toEqual(['Its own effort', 'low', 'medium', 'high', 'xhigh', 'max', 'ultrathink']);
  await expect(mozel.chrome.locator('.st-ai-says-default')).toHaveText('Claude · Claude Haiku 5.5: what every use below runs on unless it says otherwise');
  // The four uses, each on the default, each saying what it is for.
  const labels = await texts(mozel.chrome.locator('.settings-body .setting-row .label'));
  expect(labels.slice(labels.indexOf('Default'), labels.indexOf('Default') + 7)).toEqual(['Default', 'Quick chats', 'Page questions', 'Dashboard widgets', 'Boards', 'Helpers', 'One-shot asks']);
  // A quick chat's agent: unset, the host's own default.
  await expect(mozel.chrome.locator('.st-ai-provider-quick option:checked')).toHaveText('The host’s own default');
  await expect(mozel.chrome.locator('.st-ai-says-quick')).toHaveText('A chat for no project, begun from Quick Chat');
  for (const use of ['page', 'dashboard', 'boards', 'helpers', 'once']) {
    await expect(mozel.chrome.locator(`.st-ai-provider-${use} option:checked`)).toHaveText('Same as default (Claude · Claude Haiku 5.5)');
    await expect(mozel.chrome.locator(`.st-ai-model-${use}`)).toHaveCount(0);
  }
  expect(await texts(mozel.chrome.locator('.st-ai-provider-page option'))).toEqual(['Same as default (Claude · Claude Haiku 5.5)', 'Codex', 'Claude']);
  await expect(mozel.chrome.locator('.st-ai-says-page')).toHaveText('What you ask about a page, in the panel beside it');
  await shoot('mozel-ai-settings');
});

test('a choice in Mozel’s own AI redraws its rows alone: the page stays where it was scrolled to and the select keeps the keyboard', async () => {
  const { chrome } = mozel;
  if (!(await chrome.locator('.st-ai-host').isVisible())) await openSettings();
  // The quick chats' row in the middle of the page, and from now on every time the page is drawn whole counted.
  await chrome.evaluate(() => {
    const scroller = document.querySelector('.settings-body')!.closest<HTMLElement>('.panel')!;
    const row = document.querySelector<HTMLElement>('.st-ai-provider-quick')!;
    scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 2;
    const w = window as unknown as { __pages: number };
    w.__pages = 0;
    new MutationObserver((list) => {
      for (const one of list) for (const node of one.addedNodes) if (node instanceof HTMLElement && node.classList.contains('stp-head')) w.__pages += 1;
    }).observe(document.querySelector('.settings-body')!, { childList: true });
  });
  await chrome.waitForTimeout(200);
  /** A select changed as macOS's own menu changes it (its value, then `change`), and where things stand two frames later. */
  const choose = (selector: string, value: string) =>
    chrome.evaluate(
      async ([sel, v]) => {
        const scroller = document.querySelector('.settings-body')!.closest<HTMLElement>('.panel')!;
        const el = document.querySelector<HTMLSelectElement>(sel)!;
        el.focus({ preventScroll: true });
        const before = { top: scroller.scrollTop, row: el.getBoundingClientRect().top };
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const now = document.querySelector<HTMLSelectElement>(sel);
        return { before, top: scroller.scrollTop, row: now?.getBoundingClientRect().top ?? null, focused: document.activeElement === now, value: now?.value ?? null };
      },
      [selector, value] as const,
    );
  const steps: Array<[string, string, (ai: MozelAiSettings) => unknown, unknown]> = [
    ['.st-ai-provider-quick', 't3:claudeAgent', (ai) => ai.uses.quick, { hostId: 't3', instanceId: 'claudeAgent', model: null, effort: null }],
    ['.st-ai-model-quick', 'claude-sonnet-5-5', (ai) => ai.uses.quick, { hostId: 't3', instanceId: 'claudeAgent', model: 'claude-sonnet-5-5', effort: null }],
    ['.st-ai-effort-quick', 'high', (ai) => ai.uses.quick, { hostId: 't3', instanceId: 'claudeAgent', model: 'claude-sonnet-5-5', effort: 'high' }],
    ['.st-ai-model-default', 'claude-opus-5-5', (ai) => ai.default, { hostId: 't3', instanceId: 'claudeAgent', model: 'claude-opus-5-5', effort: null }],
  ];
  for (const [selector, value, part, saved] of steps) {
    const seen = await choose(selector, value);
    const at = `${selector} = ${value}: ${JSON.stringify(seen)}`;
    expect(seen.value, at).toBe(value);
    // Nothing moved: not the page, not the row; the select is the one that was changed, and has the keyboard.
    expect(seen.top, at).toBe(seen.before.top);
    expect(seen.row, at).toBe(seen.before.row);
    expect(seen.focused, at).toBe(true);
    await expect.poll(async () => part(await settings()), { message: at }).toEqual(saved);
    // Still in place once main has answered: the page, the row, the keyboard.
    await chrome.waitForTimeout(150);
    const after = await chrome.evaluate(([sel]) => {
      const el = document.querySelector<HTMLElement>(sel);
      return { top: document.querySelector('.settings-body')!.closest<HTMLElement>('.panel')!.scrollTop, row: el?.getBoundingClientRect().top ?? null, focused: document.activeElement === el };
    }, [selector] as const);
    expect(after, `${at}, answered: ${JSON.stringify(after)}`).toEqual({ top: seen.before.top, row: seen.before.row, focused: true });
  }
  // With the rows themselves at the top of the view (where the browser's anchor would be one of them): still nothing moves.
  await chrome.evaluate(() => {
    const scroller = document.querySelector('.settings-body')!.closest<HTMLElement>('.panel')!;
    const row = document.querySelector<HTMLElement>('.st-ai-default')!;
    scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 2;
  });
  await chrome.waitForTimeout(200);
  const atTop = await choose('.st-ai-effort-default', 'low');
  expect({ top: atTop.top, row: atTop.row, focused: atTop.focused }, JSON.stringify(atTop)).toEqual({ top: atTop.before.top, row: atTop.before.row, focused: true });
  await expect.poll(async () => (await settings()).default.effort).toBe('low');
  // The page was never drawn whole for it.
  expect(await chrome.evaluate(() => (window as unknown as { __pages: number }).__pages)).toBe(0);
  await expect(chrome.locator('.st-ai-says-quick')).toHaveText('Claude · Claude Sonnet 5.5 · high. A chat for no project, begun from Quick Chat');
  // As it was for the tests after this one (a select with the keyboard holds the page as it is: it is let go first).
  await chrome.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await bridge('settings:set', { mozelAi: { default: DEFAULT_AI_CHOICE, uses: {} } });
  await expect.poll(settings).toEqual({ default: DEFAULT_AI_CHOICE, uses: {} });
  await expect(chrome.locator('.st-ai-model-default option:checked')).toHaveText('Claude Haiku 5.5');
});

test('the default changed to Opus on low effort, and page questions given Codex’s GPT-6-Sol of their own: each is kept, and said in the rows', async () => {
  await mozel.chrome.locator('.st-ai-model-default').selectOption('claude-opus-5-5');
  await expect.poll(async () => (await settings()).default).toEqual({ hostId: 't3', instanceId: 'claudeAgent', model: 'claude-opus-5-5', effort: null });
  await mozel.chrome.locator('.st-ai-effort-default').selectOption('low');
  await expect.poll(async () => (await settings()).default).toEqual({ hostId: 't3', instanceId: 'claudeAgent', model: 'claude-opus-5-5', effort: 'low' });
  await expect(mozel.chrome.locator('.st-ai-says-default')).toHaveText('Claude · Claude Opus 5.5 · low: what every use below runs on unless it says otherwise');
  await expect(mozel.chrome.locator('.st-ai-provider-helpers option:checked')).toHaveText('Same as default (Claude · Claude Opus 5.5 · low)');
  // Page questions: Codex, then one of its models; its model select appears with the provider.
  await mozel.chrome.locator('.st-ai-provider-page').selectOption('t3:codex');
  await expect.poll(async () => (await settings()).uses.page).toEqual({ hostId: 't3', instanceId: 'codex', model: null, effort: null });
  await expect(mozel.chrome.locator('.st-ai-model-page option:checked')).toHaveText('Codex’s default');
  await mozel.chrome.locator('.st-ai-model-page').selectOption('gpt-6-sol');
  await expect.poll(async () => (await settings()).uses.page).toEqual({ hostId: 't3', instanceId: 'codex', model: 'gpt-6-sol', effort: null });
  await expect(mozel.chrome.locator('.st-ai-says-page')).toHaveText('Codex · GPT-6-Sol. What you ask about a page, in the panel beside it');
  // The other uses still follow the default.
  expect(Object.keys((await settings()).uses)).toEqual(['page']);
  await shoot('mozel-ai-settings-chosen');
  await mozel.chrome.keyboard.press('Escape');
});

test('a page’s question launches its T3 thread on the page’s own choice: Codex’s instance, GPT-6-Sol, no effort', async () => {
  const url = `${server.url}/article`;
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect.poll(() => mozel.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().some((c) => c.getURL() === address && !c.isLoading()), url), { timeout: 15_000 }).toBe(true);
  const before = launches().length;
  const { threadId } = (await bridge('pagechat:open', { itemId })) as { threadId: string };
  expect(threadId).toMatch(/^t3-/);
  expect(launches()).toHaveLength(before + 1);
  const launched = launches().at(-1)!;
  expect(launched['modelSelection']).toEqual({ instanceId: 'codex', model: 'gpt-6-sol', options: [] });
  expect(launched['title']).toBe('The Article');
  expect(launched['generateTitle']).toBe(false);
  await expect.poll(() => fake.shellOf(threadId.slice(3))?.thread['tags']).toEqual(['mozel:page']);
  // Who answers, as the picker and the panel say it.
  expect(await bridge('pagechat:agent')).toEqual({ presetId: 't3:codex', agent: 'Codex', model: 'gpt-6-sol', modelName: 'GPT-6-Sol' });
  await bridge('item:close', { itemId });
});

test('a helper (a project’s suggestions) runs as one short T3 thread on the default: in the project, titled, never named by T3, tagged mozel:helper, on Opus at low effort, asked for the shape; settled and archived once read; never a row', async () => {
  const before = launches().length;
  fake.nextAnswer(JSON.stringify({ tasks: [{ title: 'Write the parser’s tests', why: 'None yet', prompt: 'Write unit tests for src/parser.ts' }] }));
  const answer = (await bridge('project:suggest', { folder: fake.projectRoot })) as { by: string; tasks: Array<{ title: string; why: string; prompt: string }> };
  expect(answer).toEqual({ by: 'Claude · Claude Opus 5.5 · low', tasks: [{ title: 'Write the parser’s tests', why: 'None yet', prompt: 'Write unit tests for src/parser.ts' }] });
  expect(launches()).toHaveLength(before + 1);
  const launched = launches().at(-1)!;
  const threadId = launched['threadId'] as string;
  expect(launched['projectId']).toBe(fake.projectId);
  expect(launched['title']).toBe('Mozel asks: suggestions for proj');
  expect(launched['generateTitle']).toBe(false);
  expect(launched['runtimeMode']).toBe('approval-required');
  expect(launched['modelSelection']).toEqual({ instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'low' }] });
  const text = (launched['initialMessage'] as { text: string }).text;
  expect(text).toMatch(/^Suggest what to do next in the project “proj”, whose folder you are in\./);
  expect(text).toContain('Answer with one JSON object and nothing else, of this shape:');
  expect(text).toContain('"required":["tasks"]');
  expect(text.endsWith('Read only: change nothing and run nothing.')).toBe(true);
  // Tagged, then settled and archived by Mozel itself once the answer was read.
  expect(commandsOf(threadId, 'thread.tag.set')).toEqual([expect.objectContaining({ tag: 'mozel:helper', tagged: true })]);
  expect(commandsOf(threadId, 'thread.settle')).toHaveLength(1);
  expect(commandsOf(threadId, 'thread.archive')).toHaveLength(1);
  // No row of the sidebar is it, now or before: a helper's thread is nobody's conversation.
  const items = ((await bridge('state:get')) as { items: Record<string, { threadId?: string }> }).items;
  expect(Object.values(items).some((item) => item.threadId === `t3-${threadId}`)).toBe(false);
  expect(mozel.errors()).toEqual([]);
});

test('with T3 off, the rows say so and nothing falls back: a page question and a helper each refuse in words that name the setting', async () => {
  // (The choices of the tests before, set here too, so that this test stands alone.)
  await bridge('settings:set', { mozelAi: { default: { hostId: 't3', instanceId: 'claudeAgent', model: 'claude-opus-5-5', effort: 'low' }, uses: { page: { hostId: 't3', instanceId: 'codex', model: 'gpt-6-sol', effort: null } } } });
  // Off by its own switch, as the user would. (T3's rows closing takes the panel off the stage, as any change of the item
  // in front does, and the menu's Settings… then toggles a panel that is "open": brought back for the picture only where it comes.)
  await openSettings();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await expect.poll(async () => ((await bridge('settings:get')) as { t3: boolean }).t3).toBe(false);
  await expect(mozel.chrome.locator('.st-ai-says-default')).toHaveText('T3 Code is off: turn it on above. Mozel’s own AI needs it: until then page questions and the helpers say so where they are asked');
  await expect(mozel.chrome.locator('.st-ai-says-page')).toHaveText('T3 Code is off: turn it on above: page questions say so until it is back');
  // The choices stand as they were, shown by their ids, nothing to pick from.
  await expect(mozel.chrome.locator('.st-ai-provider-default option:checked')).toHaveText('claudeAgent (not ready)');
  await expect(mozel.chrome.locator('.st-ai-provider-page option:checked')).toHaveText('T3 Code · codex (not ready)');
  for (let tries = 0; tries < 2 && !(await mozel.chrome.locator('.settings-nav').isVisible()); tries += 1) {
    await menuCommand(mozel, 'Settings…');
    await mozel.chrome.locator('.settings-nav').waitFor({ state: 'visible', timeout: 1_500 }).catch(() => undefined);
  }
  if (await mozel.chrome.locator('.settings-nav').isVisible()) await shoot('mozel-ai-settings-off');
  await mozel.chrome.keyboard.press('Escape');
  const url = `${server.url}/article`;
  const { itemId } = (await bridge('item:open-url', { input: url, background: false })) as { itemId: string };
  await expect.poll(() => mozel.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().some((c) => c.getURL() === address && !c.isLoading()), url), { timeout: 15_000 }).toBe(true);
  const before = launches().length;
  await expect(bridge('pagechat:open', { itemId })).rejects.toThrow(/T3 Code is off: turn it on above\. Mozel’s own AI for page questions is set in Settings › Agents/);
  await expect(bridge('project:suggest', { folder: fake.projectRoot })).rejects.toThrow(/T3 Code is off: turn it on above\. Mozel’s own AI for its helpers is set in Settings › Agents/);
  expect(launches()).toHaveLength(before);
  await bridge('item:close', { itemId });
  await bridge('settings:set', { t3: true });
  await expect.poll(async () => ((await bridge('t3:state')) as { kind: string }).kind, { timeout: 15_000 }).toBe('connected');
});
