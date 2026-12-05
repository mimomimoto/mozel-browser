// The reply strip: when an AI answers or asks in a session that is out of
// view, a strip rises under the page with what it said and a field that replies to it. A shell
// back at its prompt never raises it. The AI here is a stand-in that reads keys the way Claude
// Code and Codex do (e2e/fixtures/fake-agent.mjs): no model, no network.
import { appendFile, mkdtemp, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, menuCommand, pressInMenu, startServer, type App } from './helpers.ts';

let mozel: App;
let server: Awaited<ReturnType<typeof startServer>>;

type Session = { id: string; title: string; kind: string; ai: string | null; agent: { phase: string } | null; cwd: string; cols: number; rows: number; status: string };
const fixture = path.resolve(import.meta.dirname, 'fixtures', 'fake-agent.mjs');
const bridge = (channel: string, payload?: unknown) =>
  mozel.chrome.evaluate(([c, p]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(c, p), [channel, payload] as const);
const sessions = () => bridge('term:list') as Promise<Session[]>;
const session = async (id: string) => (await sessions()).find((s) => s.id === id)!;
/** Fires an application-menu item by label (menu accelerators are not deliverable through Playwright). */
const menu = (label: string) =>
  mozel.app.evaluate(({ Menu }, wanted) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === wanted) return item;
        const inner = item.submenu ? find(item.submenu.items) : null;
        if (inner) return inner;
      }
      return null;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu item ${wanted}`);
    (item as unknown as { click: () => void }).click();
  }, label);
const notifications = (patch: Record<string, unknown>) =>
  bridge('settings:set', { notifications: { agentDone: false, replyBar: true, ...patch } });
/** What a person does in the AI's own terminal: the words, then Enter. It works for a moment, answers, and goes quiet. */
const ask = (sessionId: string, words: string) => bridge('term:reply', { sessionId, text: words, ai: true });
const strip = () => mozel.chrome.locator('.replybar');
/** The page tab takes the stage: every terminal is out of view. */
const showPage = async () => {
  await mozel.chrome.locator('.list .item', { hasText: 'Reading' }).click();
  await expect(mozel.chrome.locator('.list .item.active', { hasText: 'Reading' })).toBeVisible();
};

let shell: Session;
let agent: Session;

test.beforeAll(async () => {
  server = await startServer({ '/': '<title>Reading</title><h1>A page</h1><p style="height:2000px">long</p>' });
  mozel = await launchMozel();
  await notifications({});
});

test.afterAll(async () => {
  const errors = mozel.errors();
  await mozel.close();
  await server.close();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('a shell that goes quiet out of view gets its mark, never the strip', async () => {
  const { chrome } = mozel;
  await menuCommand(mozel, 'New Terminal');
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  await expect.poll(async () => (await sessions()).length).toBe(1);
  shell = (await sessions())[0]!;

  // A page takes the stage; the terminal is out of view from here on.
  await pressInMenu(mozel, () => chrome.locator('.space-open .newtab').click(), 'New Tab');
  const overlay = mozel.app.windows().find((p) => p.url().endsWith('/overlay.html'))!;
  await overlay.keyboard.type(`${server.url}/`, { delay: 2 });
  await overlay.keyboard.press('Enter');
  await expect(chrome.locator('.list .item.active', { hasText: 'Reading' })).toBeVisible();

  // A command runs for longer than any answer needs to, prints, and the prompt is back.
  await bridge('term:write', { sessionId: shell.id, data: 'sleep 1.5; echo done\r' });
  await expect(chrome.locator('.list .item .dot.attention')).toBeVisible({ timeout: 10_000 });
  expect((await session(shell.id)).ai).toBeNull();
  await chrome.waitForTimeout(1200);
  await expect(strip()).not.toHaveClass(/open/);
  // ⌘J has nobody to offer either.
  await menu('Reply to Waiting AI');
  await expect(chrome.locator('.toast', { hasText: 'No AI session to reply to' })).toBeVisible();
  await expect(strip()).not.toHaveClass(/open/);
});

test('an AI that answers out of view raises the strip with what it said, and the stage makes room', async () => {
  const { chrome } = mozel;
  const created = (await bridge('agent:create', { presetId: 'custom', command: `node ${fixture}`, title: 'Helper' })) as { sessionId: string };
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  // The stand-in is up once it has drawn its prompt and gone quiet: Mozel then looks at who holds
  // the terminal. An agent preset's session: whatever runs in its foreground is the AI.
  await expect.poll(async () => (await session(created.sessionId)).ai, { timeout: 20_000 }).toBe('fake-agent');
  await expect.poll(async () => (await session(created.sessionId)).status, { timeout: 10_000 }).toBe('idle');
  agent = await session(created.sessionId);

  await showPage();
  await expect(strip()).not.toHaveClass(/open/);
  // The strip waits below the bottom edge; that must not make the chrome scrollable (a drag near
  // the edge, or anything scrolled into view, would move the whole interface).
  const scrollable = () => chrome.evaluate(() => [document.documentElement, document.body, document.querySelector('.app')!].map((el) => el.scrollHeight - el.clientHeight));
  expect(await scrollable()).toEqual([0, 0, 0]);
  const stageBefore = (await chrome.locator('.stage').boundingBox())!;

  await ask(agent.id, 'hello');
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.who')).toHaveText('Helper · fake-agent');
  await expect(strip().locator('.status')).toHaveText('replied');
  // What it said, read off its screen: the paragraph above its input area, without its mark.
  // "pasted": the words reached it as a bracketed paste, and Enter as a key of its own.
  await expect(strip().locator('.line')).toHaveText('You said: hello (pasted). Anything else?');
  await expect(strip().locator('.reply')).toHaveAttribute('placeholder', 'Reply to Helper · fake-agent…');
  // It announces itself politely and never takes the keyboard.
  await expect(strip().locator('.msg')).toHaveAttribute('aria-live', 'polite');
  expect(await chrome.evaluate(() => document.querySelector('.replybar')!.contains(document.activeElement))).toBe(false);

  // The stage gave up exactly the strip's height and its gap; the strip sits under it.
  await expect.poll(async () => (await chrome.locator('.stage').boundingBox())!.height).toBe(stageBefore.height - 50);
  // Once it has settled (it travels for 240 ms), it is 44 px tall and 6 px under the stage.
  const gap = async () => {
    const stage = (await chrome.locator('.stage').boundingBox())!;
    const box = (await strip().boundingBox())!;
    return [box.height, Math.round(box.y - (stage.y + stage.height))];
  };
  await expect.poll(gap).toEqual([44, 6]);
  expect(await scrollable()).toEqual([0, 0, 0]);
});

test('a reply typed in the strip reaches the AI; the strip leaves and returns with the next answer', async () => {
  const { chrome } = mozel;
  await strip().locator('.reply').click();
  await chrome.keyboard.type('second question');
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  // The stage has its room back.
  await expect(chrome.locator('.content')).not.toHaveClass(/replying/);
  // It took the reply (text and Enter that arrive together would not have been submitted) and answers.
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.line')).toHaveText('You said: second question (pasted). Anything else?');
});

test('a question with numbered choices offers them as buttons; a choice is taken with its number', async () => {
  const { chrome } = mozel;
  const choices = strip().locator('.choices .choice');
  await strip().locator('.reply').click();
  await chrome.keyboard.type('ask');
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  // The menu is on its screen: what it asks, and its choices in place of the field.
  await expect(strip().locator('.status')).toHaveText('asks');
  await expect(strip().locator('.line')).toHaveText('Do you want to proceed?');
  await expect(choices).toHaveText(['1. Yes', '2. No, and tell me what to do differently (esc)']);
  await expect(choices.nth(0)).toHaveClass(/selected/);
  await expect(strip().locator('.reply')).toBeHidden();
  // The second choice: its number is pressed, as a person would.
  await choices.nth(1).click();
  await expect(strip()).not.toHaveClass(/open/);
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.line')).toHaveText('Declined. What should I do instead?');
  await expect(strip().locator('.reply')).toBeVisible();
  await expect(choices).toHaveCount(0);

  // Again, and this time ↩ takes the highlighted choice.
  await strip().locator('.reply').click();
  await chrome.keyboard.type('ask');
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect(choices).toHaveCount(2, { timeout: 10_000 });
  await strip().locator('button[title="Send Enter to the session"]').click();
  await expect(strip()).not.toHaveClass(/open/);
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.line')).toHaveText('Done. It ran.');
});

test('choices without numbers are taken with the arrow keys and Enter; the keyboard walks them', async () => {
  const { chrome } = mozel;
  const choices = strip().locator('.choices .choice');
  await strip().locator('.reply').click();
  await chrome.keyboard.type('trust');
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.line')).toHaveText('Quick check: do you trust this folder? It will be read and changed.');
  await expect(choices).toHaveText(['No, stop here', 'Yes, go on']);
  // Enter would confirm "No, stop here": that is the one shown as highlighted.
  await expect(choices.nth(0)).toHaveClass(/selected/);

  // Sent away, the strip stays away while the program keeps drawing the same question: here its
  // highlight moves (as if someone pressed ↓ in its terminal) and the menu is drawn again.
  await strip().locator('button[title="Dismiss"]').click();
  await expect(strip()).not.toHaveClass(/open/);
  await bridge('term:write', { sessionId: agent.id, data: '\u001b[B' });
  await chrome.waitForTimeout(3200);
  await expect(strip()).not.toHaveClass(/open/);

  // ⌘J brings it back with the keyboard on the choice that is highlighted now; ← and → walk the choices.
  await menu('Reply to Waiting AI');
  await expect(strip()).toHaveClass(/open/);
  await expect(choices.nth(1)).toHaveClass(/selected/);
  await expect(choices.nth(1)).toBeFocused();
  await chrome.keyboard.press('ArrowLeft');
  await expect(choices.nth(0)).toBeFocused();
  // Enter on "No, stop here": one arrow up and then Enter reach the program.
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.line')).toHaveText('Stopped. Nothing was changed.');

  // Once more, and this time the second choice with the pointer: one arrow down, then Enter.
  await strip().locator('.reply').click();
  await chrome.keyboard.type('trust');
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect(choices).toHaveText(['No, stop here', 'Yes, go on'], { timeout: 10_000 });
  await choices.nth(1).click();
  await expect(strip()).not.toHaveClass(/open/);
  // One arrow down and then Enter reached the program: it took the second choice.
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.line')).toHaveText('Trusted. Going on.');
  await strip().locator('button[title="Dismiss"]').click();
  await expect(strip()).not.toHaveClass(/open/);
});

test('the strip leaves by itself, the mark stays, and ⌘J brings the strip back with the keyboard in it', async () => {
  const { chrome } = mozel;
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.focus());
  await chrome.mouse.move(700, 300);

  // It stays ten seconds (not a setting).
  await ask(agent.id, 'one second');
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip()).not.toHaveClass(/open/, { timeout: 16_000 });
  // Nothing is lost: the session keeps its mark in the list.
  await expect(chrome.locator('.list .item', { hasText: 'Helper' }).locator('.dot.attention')).toBeVisible();

  // ⌘J offers the AI, not the shell that also carries a mark.
  await menu('Reply to Waiting AI');
  await expect(strip()).toHaveClass(/open/);
  await expect(strip()).toHaveClass(/instant/);
  await expect(strip().locator('.who')).toHaveText('Helper · fake-agent');
  await expect(strip().locator('.reply')).toBeFocused();
  // With the keyboard in it the clock does not run: more than its ten seconds are waited out.
  await chrome.waitForTimeout(11_000);
  await expect(strip()).toHaveClass(/open/);
  await chrome.keyboard.press('Escape');
  await expect(strip()).not.toHaveClass(/open/);
  await notifications({});
});

test('⌘J also reaches an AI that simply waits, without a mark', async () => {
  const { chrome } = mozel;
  // Looking at its terminal takes the mark away; back on the page nothing is pending.
  await chrome.locator('.list .item', { hasText: 'Helper' }).click();
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  await showPage();
  await expect(chrome.locator('.list .item', { hasText: 'Helper' }).locator('.dot.attention')).toHaveCount(0);
  await expect(strip()).not.toHaveClass(/open/);

  await menu('Reply to Waiting AI');
  await expect(strip()).toHaveClass(/open/);
  await expect(strip().locator('.who')).toHaveText('Helper · fake-agent');
  // No news: no verb, only its last words and the field.
  await expect(strip().locator('.status')).toBeHidden();
  await expect(strip().locator('.line')).toHaveText('You said: one second (pasted). Anything else?');
  await expect(strip().locator('.reply')).toBeFocused();
  await chrome.keyboard.type('by hand');
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.line')).toHaveText('You said: by hand (pasted). Anything else?');
  await strip().locator('button[title="Dismiss"]').click();
  await expect(strip()).not.toHaveClass(/open/);
});

test('an answer that arrives during a drag waits for the drop', async () => {
  const { chrome } = mozel;
  await expect(strip()).not.toHaveClass(/open/);
  await ask(agent.id, 'mid drag');
  // A divider drag marks the panes as resizing; the strip must not move the stage meanwhile.
  await chrome.evaluate(() => document.querySelector('.panes')!.classList.add('resizing'));
  await expect.poll(async () => (await session(agent.id)).status, { timeout: 10_000 }).toBe('running');
  await expect.poll(async () => (await session(agent.id)).status, { timeout: 10_000 }).toBe('idle');
  await chrome.waitForTimeout(900);
  await expect(strip()).not.toHaveClass(/open/);
  await expect(chrome.locator('.content')).not.toHaveClass(/replying/);
  await chrome.evaluate(() => document.querySelector('.panes')!.classList.remove('resizing'));
  await expect(strip()).toHaveClass(/open/, { timeout: 3000 });
  await expect(strip().locator('.line')).toHaveText('You said: mid drag (pasted). Anything else?');
  await strip().locator('button[title="Dismiss"]').click();
  await expect(strip()).not.toHaveClass(/open/);
});

test('a terminal in view keeps its size while the strip is up', async () => {
  const { chrome } = mozel;
  // The shell's terminal takes the stage; the AI stays out of view.
  await chrome.locator('.list .item', { hasText: shell.title }).first().click();
  await expect(chrome.locator('.pane .term .xterm')).toBeVisible();
  await expect.poll(async () => (await session(shell.id)).status, { timeout: 10_000 }).toBe('idle');
  const term = chrome.locator('.pane .term');
  // The strip of the last test may still be on its way out (the stage follows it for 240 ms, and
  // the terminal is fitted again after it): measure once the pane and the terminal have stopped
  // changing. A terminal that comes into view does not look busy while it redraws, so nothing
  // else waits that long here.
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify([(await chrome.locator('.pane').boundingBox())!.height, (await session(shell.id)).rows]);
      const settled = now === last;
      last = now;
      return settled;
    })
    .toBe(true);
  const before = await session(shell.id);
  const paneBefore = (await chrome.locator('.pane').boundingBox())!;

  await ask(agent.id, 'hold still');
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  // The pane is shorter, the terminal is not: it is anchored to the pane's bottom and clipped at the top.
  await expect.poll(async () => (await chrome.locator('.pane').boundingBox())!.height).toBe(paneBefore.height - 50);
  expect(await term.evaluate((el) => (el as HTMLElement).style.height)).not.toBe('');
  const held = await session(shell.id);
  expect([held.cols, held.rows]).toEqual([before.cols, before.rows]);

  await strip().locator('button[title="Dismiss"]').click();
  await expect(strip()).not.toHaveClass(/open/);
  await expect.poll(() => term.evaluate((el) => (el as HTMLElement).style.height)).toBe('');
  await expect.poll(async () => (await chrome.locator('.pane').boundingBox())!.height).toBe(paneBefore.height);
  const after = await session(shell.id);
  expect([after.cols, after.rows]).toEqual([before.cols, before.rows]);
});

test('an AI that is asked right after it started is heard too', async () => {
  const { chrome } = mozel;
  // Start it and prompt it at once, before its terminal has ever been quiet (Mozel looks at who
  // holds a terminal when it goes quiet: this answer is the first time it does).
  const created = (await bridge('agent:create', { presetId: 'custom', command: `node ${fixture}`, title: 'Early' })) as { sessionId: string };
  await showPage();
  await expect.poll(async () => ((await session(created.sessionId)) as unknown as { tail: string[] }).tail.join('\n'), { timeout: 15_000 }).toContain('for shortcuts');
  expect((await session(created.sessionId)).ai).toBeNull();
  await bridge('term:reply', { sessionId: created.sessionId, text: 'early bird', ai: false });
  await expect(strip()).toHaveClass(/open/, { timeout: 12_000 });
  await expect(strip().locator('.who')).toHaveText('Early · fake-agent');
  await expect(strip().locator('.line')).toHaveText('You said: early bird (pasted). Anything else?');
  // It leaves again: the later tests have one AI in this folder.
  await strip().locator('.reply').click();
  await chrome.keyboard.type('quit');
  await chrome.keyboard.press('Enter');
  await expect.poll(async () => (await session(created.sessionId)).ai, { timeout: 15_000 }).toBeNull();
  await expect(strip()).not.toHaveClass(/open/);
});

test('an AI started by hand in a plain shell is known by its name; once it has quit, its shell is not offered', async () => {
  const { chrome } = mozel;
  // The same stand-in under a name Mozel knows, typed into the plain shell; it does not ask for bracketed paste.
  const bin = await mkdtemp(path.join(os.tmpdir(), 'mozel-e2e-bin-'));
  await symlink(fixture, path.join(bin, 'codex'));
  await bridge('term:write', { sessionId: shell.id, data: `FAKE_AGENT_PLAIN=1 node ${path.join(bin, 'codex')}\r` });
  await expect.poll(async () => (await session(shell.id)).ai, { timeout: 15_000 }).toBe('codex');
  await showPage();

  await ask(shell.id, 'hello from a shell');
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.who')).toHaveText(`${shell.title} · codex`);
  // "typed": without bracketed paste the words go in as they are, and Enter still follows on its own.
  await expect(strip().locator('.line')).toHaveText('You said: hello from a shell (typed). Anything else?');

  // It quits: the shell prompt is back, and the strip offers no field that would type into a shell.
  await strip().locator('.reply').click();
  await chrome.keyboard.type('quit');
  await chrome.keyboard.press('Enter');
  await expect(strip()).not.toHaveClass(/open/);
  await expect.poll(async () => (await session(shell.id)).ai, { timeout: 15_000 }).toBeNull();
  await chrome.waitForTimeout(800);
  await expect(strip()).not.toHaveClass(/open/);
  // A reply meant for an AI is refused there instead of being run as a command.
  await expect(ask(shell.id, 'echo must-not-run')).rejects.toThrow(/No AI is running in that session any more/);
  await chrome.waitForTimeout(600);
  expect(((await session(shell.id)) as unknown as { tail: string[] }).tail.join('\n')).not.toContain('must-not-run');
});

test('hook events mark the session with an AI in its foreground; a menu is offered before the hook reports it', async () => {
  const { chrome } = mozel;
  const choices = strip().locator('.choices .choice');
  // The hook log names a folder (its last two segments), not a terminal.
  const project = agent.cwd.split('/').filter(Boolean).slice(-2).join('/');
  expect((await session(shell.id)).cwd).toBe(agent.cwd);
  const hook = (event: string, extra: Record<string, string> = {}) =>
    appendFile(mozel.agentLog, `${JSON.stringify({ ts: new Date().toISOString(), event, session: 'e2e00001', project, tool: '', detail: '', ...extra })}\n`);
  await expect(strip()).not.toHaveClass(/open/);

  // It is given work; according to its hooks it is at work from here on.
  await ask(agent.id, 'ask');
  await hook('UserPromptSubmit');
  await expect.poll(async () => (await session(agent.id)).agent?.phase, { timeout: 10_000 }).toBe('thinking');
  // It stops at a menu. The hooks have said nothing yet (the real ones report a question seconds
  // late): the strip finds the menu on the screen.
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.status')).toHaveText('asks');
  await expect(choices).toHaveText(['1. Yes', '2. No, and tell me what to do differently (esc)']);
  expect((await session(agent.id)).agent?.phase).toBe('thinking');
  // The hook follows: the session now waits according to its hooks too; the question and the choices stay.
  await hook('Notification', { detail: 'Needs your permission to use Bash' });
  await expect.poll(async () => (await session(agent.id)).agent?.phase, { timeout: 10_000 }).toBe('waiting');
  await expect(strip().locator('.status')).toHaveText('asks');
  await expect(strip().locator('.line')).toHaveText('Do you want to proceed?');
  await expect(strip().locator('.who')).toHaveText('Helper · fake-agent');
  await expect(choices).toHaveCount(2);
  // The shell in the same folder waits at its prompt: the hooks are not about it.
  expect((await session(shell.id)).agent).toBeNull();

  // Yes: it goes back to work (the strip leaves) and is done (the strip returns).
  await choices.nth(0).click();
  await expect(strip()).not.toHaveClass(/open/);
  await hook('PostToolUse', { tool: 'Bash' });
  await expect.poll(async () => (await session(agent.id)).agent?.phase, { timeout: 10_000 }).toBe('thinking');
  await chrome.waitForTimeout(2200);
  await expect(strip()).not.toHaveClass(/open/);
  await hook('Stop');
  await expect(strip()).toHaveClass(/open/, { timeout: 10_000 });
  await expect(strip().locator('.status')).toHaveText('replied');
  await expect(strip().locator('.line')).toHaveText('Done. It ran.');
  await strip().locator('button[title="Dismiss"]').click();
  await expect(strip()).not.toHaveClass(/open/);
});
