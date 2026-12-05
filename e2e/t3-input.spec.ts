// Writing and answering in a T3 Code thread as in T3's own chat, against the stand-in for T3's server
// (e2e/fixtures/t3-fake.mjs): the field's words and its three triggers (`/` with the folder's commands and `/skill:`,
// `$` skills, `@`), /clear arming a fresh session, Return steering a run at work and ⌘Return queueing, the Stop while an
// approval waits, words over an approval as its feedback, the typing guard, the approval's More, a question of two
// answered step by step (digits, Previous, words of the user's own, Submit), one put away, one choice-only, ⌘S and ⇧⌘M
// in the field, and a prompt over T3's limit. What the real T3 Code does with the same presses is in
// docs/decisions/0014-t3-code.md. Pictures go into MOZEL_SHOTS when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ThreadSummary } from '../src/shared/agent.ts';
import { launchMozel, menuCommand, type App } from './helpers.ts';
import { startFakeT3, type FakeT3 } from './fixtures/t3-fake.mjs';

let mozel: App;
let fake: FakeT3;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';

interface Snapshot {
  items: Record<string, { id: string; kind: string; title: string; threadId?: string }>;
}
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const threads = () => bridge('agent:list') as Promise<ThreadSummary[]>;
const itemOf = async (threadId: string): Promise<string | null> => Object.values(((await bridge('state:get')) as Snapshot).items).find((item) => item.threadId === threadId)?.id ?? null;
const row = (itemId: string) => mozel.chrome.locator(`.list .item[data-id="${itemId}"]`);
const conv = () => mozel.chrome.locator('.pane.active .cv');
const field = () => conv().locator('.cv-input');
const ask = () => conv().locator('.cv-ask');
const send = () => conv().locator('.cv-send');
const rows = () => conv().locator('.cv-complete-row');
const idle = (id: string) => expect.poll(async () => (await threads()).find((one) => one.id === id)?.status, { timeout: 20_000 }).toBe('idle');
const dispatches = () => fake.commands.filter((one) => one['type'] === 'message.dispatch');
const shoot = async (name: string): Promise<void> => {
  if (SHOTS) await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
let a = '';
let b = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-input-')));
  // Runs play slowly enough (60 ms a step) for a message to be typed into one at work.
  fake = await startFakeT3({ home: path.join(base, 't3home'), delayMs: 60, catalog: { commands: ['compact', 'machine-only'], folderCommands: ['compact', { name: 'summarize', description: 'Summarize the repository in one line. (project)' }], skills: ['lolo'], folderSkills: ['hello', 'lolo'] } });
  a = `t3-${fake.threadIds.a}`;
  b = `t3-${fake.threadIds.b}`;
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_T3_HOME: path.join(base, 't3home'), MOZEL_T3_RETRY_MS: '200' } });
  await menuCommand(mozel, 'Settings…');
  await mozel.chrome.locator('.settings-nav .nav-item', { hasText: /^Agents$/ }).click();
  await mozel.chrome.locator('[aria-label="Conversations through T3 Code"]').click();
  await mozel.chrome.locator('.st-t3-link').fill(fake.pairingLink());
  await mozel.chrome.locator('.st-t3-pair').click();
  await expect(mozel.chrome.locator('.st-t3-state')).toHaveText(/^Connected/);
  await expect.poll(async () => (await itemOf(a)) !== null && (await itemOf(b)) !== null).toBe(true);
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('the field says T3’s words; `/` lists T3’s two, the folder’s commands and every skill; `$` lists the skills and writes `$name`', async () => {
  await row((await itemOf(a))!).click();
  await expect(conv()).toBeVisible();
  await expect(field()).toHaveAttribute('placeholder', 'Ask anything. @ files, $ skills, / commands');
  await field().click();
  await field().type('/');
  await expect(rows().locator('.cv-complete-label')).toHaveText(['/model', '/clear', '/compact', '/summarize', '/skill:hello', '/skill:lolo']);
  await shoot('t3-input-slash');
  // Mozel's own commands are not offered for a thread T3 holds; the machine's command is replaced by the folder's list.
  await field().type('bran');
  await expect(rows()).toHaveCount(0);
  await field().fill('');
  await field().type('/skill:he');
  await expect(rows().locator('.cv-complete-label')).toHaveText(['/skill:hello']);
  await field().press('Enter');
  await expect(field()).toHaveValue('$hello ');
  await field().fill('');
  await field().type('$');
  await expect(rows().locator('.cv-complete-label')).toHaveText(['hello', 'lolo']);
  await shoot('t3-input-dollar');
  // Matched on the name first, then on what a skill says of itself (T3's search reads both): "The hello skill" has "lo" too.
  await field().type('lo');
  await expect(rows().locator('.cv-complete-label')).toHaveText(['lolo', 'hello']);
  await field().press('Tab');
  await expect(field()).toHaveValue('$lolo ');
  // Money is not a trigger.
  await field().fill('It costs $5');
  await expect(rows()).toHaveCount(0);
  // /compact only as the whole message.
  await field().fill('Then /');
  await field().press('Home');
  await field().fill('/comp more words');
  await field().press('Home');
  await field().type('/');
  await expect(rows().locator('.cv-complete-label')).not.toContainText(['/compact']);
  await field().fill('');
  // `$hello` goes to T3 as the words of the message, as T3's own composer sends a skill.
  await field().fill('$hello and say hi');
  await field().press('Enter');
  await expect.poll(() => dispatches().at(-1)?.['text']).toBe('$hello and say hi');
  await idle(a);
});

test('/clear arms a fresh session: said above the field; the next message goes to T3 with freshContext; Keep the current session takes it back', async () => {
  await row((await itemOf(a))!).click();
  await field().fill('/clear');
  await field().press('Enter');
  await expect(conv().locator('.cv-fresh')).toHaveText(/Your next message starts a fresh session/);
  await expect(field()).toHaveValue('');
  await shoot('t3-input-fresh');
  await conv().locator('.cv-fresh .btn', { hasText: /^Keep the current session$/ }).click();
  await expect(conv().locator('.cv-fresh')).toBeHidden();
  await field().fill('/clear');
  await field().press('Enter');
  await expect(conv().locator('.cv-fresh')).toBeVisible();
  await field().fill('Begin anew');
  await field().press('Enter');
  await expect.poll(() => dispatches().at(-1)?.['freshContext']).toBe(true);
  await expect(conv().locator('.cv-fresh')).toBeHidden();
  expect(fake.commands.some((one) => one['type'] === 'thread.user-input.dismiss')).toBe(false);
  await idle(a);
});

test('while a run works, Return steers it (T3’s default) and ⌘Return queues; the button beside the field says Queue', async () => {
  void fake.otherClientSends(fake.threadIds.a, 'A slow run of another client');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status, { timeout: 10_000 }).toBe('working');
  await expect(field()).toHaveAttribute('placeholder', 'Say more: it goes into this turn');
  await field().fill('Into the run');
  await expect(conv().locator('.cv-steer')).toHaveText('Queue');
  await expect(send()).toHaveAttribute('aria-label', 'Send into this turn');
  await field().press('Enter');
  await expect.poll(() => dispatches().at(-1)?.['deliveryIntent']).toBe('steer');
  expect((dispatches().at(-1)?.['dispatchMode'] as { type: string }).type).toBe('steer_active');
  await idle(a);
  void fake.otherClientSends(fake.threadIds.a, 'Another slow run');
  await expect.poll(async () => (await threads()).find((one) => one.id === a)?.status, { timeout: 10_000 }).toBe('working');
  await field().fill('After the run');
  await field().press('Meta+Enter');
  await expect.poll(() => (dispatches().at(-1)?.['dispatchMode'] as { type: string } | undefined)?.type).toBe('queue_after_active');
  await idle(a);
});

test('an approval waits: Stop with nothing written; More holds Allow for This Conversation and Cancel; words sent are T3’s feedback with a decline', async () => {
  await row((await itemOf(b))!).click();
  await expect(conv()).toBeVisible();
  void fake.approvalWaits(fake.threadIds.b, 'Write the file');
  await expect(ask()).toBeVisible({ timeout: 15_000 });
  await expect(send()).toHaveAttribute('data-does', 'stop');
  await expect(send()).toBeEnabled();
  // One button for each accept decision T3 offers (no slider): a request without options (Claude's) offers no Always;
  // Cancel stays under More.
  await expect(ask().locator('.cv-reach-acts .btn')).toHaveText(['Allow', 'Allow · this session', 'Deny']);
  await ask().locator('.cv-ask-more-menu').click();
  await expect(mozel.chrome.locator('.cv-menu .cv-menu-label')).toHaveText(['Cancel']);
  await shoot('t3-input-approval-more');
  await mozel.chrome.keyboard.press('Escape');
  await expect(field()).toHaveAttribute('placeholder', 'Send feedback to decline this request');
  await field().fill('Not that file, the other one');
  await expect(send()).toHaveAttribute('data-does', 'send');
  await field().press('Enter');
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'runtime-request.respond').at(-1)?.['feedback']).toBe('Not that file, the other one');
  expect(fake.commands.filter((one) => one['type'] === 'runtime-request.respond').at(-1)?.['decision']).toBe('decline');
  await expect(ask()).toBeHidden();
  await idle(b);
});

test('an approval that arrives while the user types is held out of sight until the keys rest; a Return meanwhile sends the message, not an answer', async () => {
  await row((await itemOf(b))!).click();
  const before = dispatches().length;
  await field().click();
  await field().type('I am still ', { delay: 120 });
  void fake.approvalWaits(fake.threadIds.b, 'Write it again');
  // The request reaches Mozel while the keys are still going: it is not shown.
  await field().type('writing this sentence out', { delay: 120 });
  await expect.poll(() => fake.log(fake.threadIds.b).some((one) => one.event.type === 'runtime-request.updated' && one.event.payload['status'] === 'pending' && one.event.payload['id'] !== fake.commands.filter((c) => c['type'] === 'runtime-request.respond').at(-1)?.['requestId'])).toBe(true);
  // Within 1.5 s of the last key: the card is not up, and Return goes to the message.
  await expect(ask()).toBeHidden();
  await field().press('Enter');
  // The words went as a message (queued after the run that waits), and the held request is shown now.
  await expect.poll(() => dispatches().length).toBe(before + 1);
  expect(dispatches().at(-1)?.['text']).toBe('I am still writing this sentence out');
  await expect(ask()).toBeVisible();
  await shoot('t3-input-held-shown');
  // The message waits its turn behind the run that waits: in the queue above the field.
  await expect(conv().locator('.cv-queued-text')).toHaveText('I am still writing this sentence out');
});

test('a queued message is changed in the field (the pencil, ⌥↑ at the start): Return keeps it, Escape leaves it; ⇧⌘Return sends the first queued message now', async () => {
  const queued = () => conv().locator('.cv-queued');
  await expect(queued()).toHaveCount(1);
  await field().fill('');
  await queued().locator('.cv-queued-edit').click();
  await expect(field()).toHaveValue('I am still writing this sentence out');
  await expect(send()).toHaveAttribute('aria-label', 'Update queued message');
  await expect(queued()).toHaveClass(/editing/);
  await shoot('t3-input-queued-edit');
  await field().fill('I am still writing this sentence out, changed');
  await field().press('Enter');
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'queued-run.edit').at(-1)?.['text']).toBe('I am still writing this sentence out, changed');
  await expect(conv().locator('.cv-queued-text')).toHaveText('I am still writing this sentence out, changed');
  await expect(field()).toHaveValue('');
  await expect(send()).toHaveAttribute('data-does', 'stop');
  // ⌥↑ at the start of the field: the last queued message is in the field again; Escape puts the field back as it was.
  await field().fill('a draft of mine');
  await field().press('Home');
  await field().press('Alt+ArrowUp');
  await expect(field()).toHaveValue('I am still writing this sentence out, changed');
  await field().press('Escape');
  await expect(field()).toHaveValue('a draft of mine');
  await expect(queued()).not.toHaveClass(/editing/);
  await field().fill('');
  // ⇧⌘Return: the first queued message goes into the run at work (T3's promote-to-steer), and leaves the queue.
  await field().press('Meta+Shift+Enter');
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'queued-message.promote-to-steer').length).toBe(1);
  await expect(queued()).toHaveCount(0);
  // The approval that was held is answered now; the run goes on.
  await ask().locator('button[data-choice="allow"]').click();
  await expect(ask()).toBeHidden();
  await idle(b);
});

test('two questions, one at a time: a digit chooses, a single choice moves on, several toggle, Previous goes back, words of the user’s own win, Submit sends every answer at once', async () => {
  await row((await itemOf(a))!).click();
  await expect(conv()).toBeVisible();
  void fake.questionWaits(fake.threadIds.a, 'Ask me two things', { two: true });
  await expect(ask()).toBeVisible({ timeout: 15_000 });
  await expect(ask().locator('.cv-ask-head strong')).toHaveText('Colour');
  await expect(ask().locator('.cv-ask-head .cv-ask-more')).toHaveText('1/2');
  await expect(ask().locator('.cv-ask-q')).toHaveText('Which colour?');
  await expect(ask().locator('.cv-option-label')).toHaveText(['Red', 'Blue']);
  await expect(field()).toHaveAttribute('placeholder', 'Type your own answer, or leave this blank to use the selected option');
  await expect(ask().locator('.cv-q-next')).toHaveText('Next');
  await expect(ask().locator('.cv-q-next')).toBeDisabled();
  await shoot('t3-input-question-1');
  // A digit while no field has the keyboard: the second option; the card waits for Next (no auto-advance).
  // (The transcript is given the keyboard by focus, not by a press: a press into it can meet a sidebar's resizer or open
  // a thought's line.)
  await conv().locator('.cv-scroll').focus();
  await expect(conv().locator('.cv-scroll')).toBeFocused();
  await mozel.chrome.keyboard.press('2');
  await expect(ask().locator('.cv-option.on .cv-option-label')).toHaveText(['Blue']);
  await mozel.chrome.waitForTimeout(400);
  await expect(ask().locator('.cv-ask-head strong')).toHaveText('Colour');
  await ask().locator('.cv-q-next').click();
  await expect(ask().locator('.cv-ask-head strong')).toHaveText('Fruit');
  await expect(ask().locator('.cv-ask-head .cv-ask-more')).toHaveText('2/2');
  await expect(ask().locator('.cv-q-next')).toHaveText('Submit');
  await expect(ask().locator('.cv-q-next')).toBeDisabled();
  await ask().locator('.cv-option', { hasText: 'Apple' }).click();
  await ask().locator('.cv-option', { hasText: 'Plum' }).click();
  await expect(ask().locator('.cv-option.on .cv-option-label')).toHaveText(['Apple', 'Plum']);
  await expect(ask().locator('.cv-q-next')).toBeEnabled();
  await shoot('t3-input-question-2');
  // Back: the first question with its choice kept; words typed are its answer instead, and the options show unchosen.
  await ask().locator('.cv-q-prev').click();
  await expect(ask().locator('.cv-ask-head strong')).toHaveText('Colour');
  await expect(ask().locator('.cv-option.on .cv-option-label')).toHaveText(['Blue']);
  await field().fill('Green, actually');
  await expect(ask().locator('.cv-option.on')).toHaveCount(0);
  await expect(ask().locator('.cv-q-next')).toHaveText('Next');
  await field().press('Enter');
  await expect(ask().locator('.cv-ask-head strong')).toHaveText('Fruit');
  await expect(field()).toHaveValue('');
  await field().press('Enter');
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'runtime-request.respond').at(-1)?.['answers']).toEqual({ 'Which colour?': 'Green, actually', 'Which fruits?': ['Apple', 'Plum'] });
  await expect(ask()).toBeHidden();
  await idle(a);
});

test('Other: the user’s own answer is written in its row among the options, wins over a choice, keeps the keyboard and goes with Return', async () => {
  await row((await itemOf(a))!).click();
  await expect(conv()).toBeVisible();
  void fake.questionWaits(fake.threadIds.a, 'Ask me two things', { two: true });
  await expect(ask()).toBeVisible({ timeout: 15_000 });
  const other = ask().locator('.cv-other-input');
  await expect(other).toHaveAttribute('placeholder', 'Other…');
  // The options are counted as before; the row is not one of them.
  await expect(ask().locator('.cv-option-label')).toHaveText(['Red', 'Blue']);
  await ask().locator('.cv-option', { hasText: 'Blue' }).click();
  await expect(ask().locator('.cv-option.on .cv-option-label')).toHaveText(['Blue']);
  await other.click();
  await other.pressSequentially('Teal, please');
  // Its words are the answer: the option shows unchosen, the row chosen, and the keyboard stays in it.
  await expect(ask().locator('.cv-option.on')).toHaveCount(0);
  await expect(ask().locator('.cv-other')).toHaveClass(/\bon\b/);
  await expect(other).toBeFocused();
  await expect(other).toHaveValue('Teal, please');
  await expect(ask().locator('.cv-q-next')).toBeEnabled();
  await shoot('t3-input-question-other');
  await other.press('Enter');
  await expect(ask().locator('.cv-ask-head strong')).toHaveText('Fruit');
  // A choice puts the row's words away.
  await ask().locator('.cv-other-input').fill('Figs');
  await ask().locator('.cv-option', { hasText: 'Pear' }).click();
  await expect(ask().locator('.cv-other-input')).toHaveValue('');
  await ask().locator('.cv-q-next').click();
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'runtime-request.respond').at(-1)?.['answers']).toEqual({ 'Which colour?': 'Teal, please', 'Which fruits?': ['Pear'] });
  await expect(ask()).toBeHidden();
  await idle(a);
});

test('a question T3 lets be put away has Dismiss, and T3’s own command goes; a choice-only question disables the field and says so', async () => {
  await row((await itemOf(a))!).click();
  void fake.questionWaits(fake.threadIds.a, 'Ask me, dismissibly', { dismissible: true });
  await expect(ask()).toBeVisible({ timeout: 15_000 });
  await expect(ask().locator('.cv-q-dismiss')).toHaveText('Dismiss');
  await ask().locator('.cv-q-dismiss').click();
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'thread.user-input.dismiss').length).toBe(1);
  await expect(ask()).toBeHidden();
  await idle(a);
  // The field's own words wait while a question takes it, and come back when it is gone.
  await field().fill('My draft');
  void fake.questionWaits(fake.threadIds.a, 'Ask me, choice only', { choiceOnly: true });
  await expect(ask()).toBeVisible({ timeout: 15_000 });
  await expect(field()).toBeDisabled();
  await expect(field()).toHaveAttribute('placeholder', 'Choose an option above');
  await expect(ask().locator('.cv-q-dismiss')).toHaveCount(0);
  await shoot('t3-input-question-choice-only');
  await ask().locator('.cv-option', { hasText: 'Blue' }).click();
  await expect(ask()).toBeVisible();
  await ask().locator('.cv-q-next').click();
  await expect.poll(() => fake.commands.filter((one) => one['type'] === 'runtime-request.respond').at(-1)?.['answers']).toEqual({ 'Which colour do you prefer?': 'Blue' });
  await expect(ask()).toBeHidden();
  await expect(field()).toBeEnabled();
  await expect(field()).toHaveValue('My draft');
  await idle(a);
});

test('⌘S puts the words aside and brings them back; ⇧⌘M opens the model menu; a prompt over 120,000 characters is said and not sent', async () => {
  await row((await itemOf(a))!).click();
  await field().fill('Put me aside');
  await field().press('Meta+s');
  await expect(field()).toHaveValue('');
  await expect(conv().locator('.cv-stash-badge')).toHaveText('Stash 1');
  await field().press('Meta+s');
  await expect(field()).toHaveValue('Put me aside');
  await expect(conv().locator('.cv-stash-badge')).toHaveCount(0);
  await field().press('Meta+Shift+m');
  await expect(mozel.chrome.locator('.cv-menu .cv-menu-label').first()).toHaveText('Default model');
  await mozel.chrome.keyboard.press('Escape');
  const before = dispatches().length;
  await field().fill('x'.repeat(120_001));
  await expect(conv().locator('.cv-limit')).toHaveText('Prompt is 1 character over the 120,000-character limit. Shorten or split it before sending.');
  await expect(send()).toBeDisabled();
  await field().press('Enter');
  await mozel.chrome.waitForTimeout(300);
  expect(dispatches().length).toBe(before);
  await field().fill('');
  await expect(conv().locator('.cv-limit')).toBeHidden();
  expect(mozel.errors()).toEqual([]);
});
