// A bot's cards in its chat, against the stand-in for Orca's runtime (e2e/fixtures/orca-fake.mjs
// and its bots): what a bot of Orca's leaves for its owner in a chat, journalled as Orca 1.4.284 journals it (a status item
// whose `presentation` names the card and whose field of that name carries it). Each card stands under the line that says
// it, as a request of Mozel's own look; its presses answer through Orca's own methods (`bots.create` with `fromOffer`,
// `bots.update`'s `offerAnswer` and `bots.offer.answer`), and the line then says what became of it. Pictures go into
// MOZEL_SHOTS when it is set.
import { mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { launchMozel, type App } from './helpers.ts';
import { startFakeOrca, type FakeOrca } from './fixtures/orca-fake.mjs';

let mozel: App;
let fake: FakeOrca;
const SHOTS = process.env['MOZEL_SHOTS'] ?? '';
const bridge = (c: string, p?: unknown) => mozel.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const right = () => mozel.chrome.locator('.sidebar-right .list');
const conv = () => mozel.chrome.locator('.pane.active .cv');
const card = () => conv().locator('.cv-ask .cv-hc-proposal');
const shoot = async (name: string): Promise<void> => {
  if (!SHOTS) return;
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'dark' });
  await mozel.chrome.waitForTimeout(400);
  await mozel.chrome.screenshot({ path: path.join(SHOTS, `${name}-dark.png`) });
  await mozel.chrome.emulateMedia({ colorScheme: 'light' });
  await mozel.chrome.waitForTimeout(400);
};
let scout = '';
let offers = 0;
/** An offer's id, a uuid as the real Orca makes it (its item's id ends with it). */
const offerIdOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** A new bot Scout proposes, as the real Orca 1.4.284 journalled `orca bot create --offer` (its `botCreateOffer`). */
const botOffer = (name: string, extra: Record<string, unknown> = {}) => {
  offers += 1;
  return {
    presentation: 'bot-create-offer',
    field: 'botCreateOffer',
    command: `orca bot create --offer --name "${name}"`,
    text: `Scout suggests a new bot, ${name}: Keeps the release notes tidy. Create it from New bot in Orca.`,
    value: { botId: scout, offerId: offerIdOf(offers), proposal: { name, purpose: 'Keeps the release notes tidy.', mascot: 'F1', watches: 'merged pull requests', does: 'Writes a line for each change', reports: 'a summary every Friday', ...extra }, offeredAt: Date.now() },
  };
};
/** Scout's Home Chat in front, with a turn that leaves these cards. */
const leaves = async (words: string, cards: ReturnType<typeof botOffer>[]): Promise<void> => {
  const row = right().locator(`.item.obt-bot[data-bot="${scout}"]`);
  await row.click();
  await expect(conv()).toBeVisible();
  fake.nextRun({ kind: 'cards', cards, text: 'I left a card for you.' });
  await conv().locator('.cv-input').fill(words);
  await conv().locator('.cv-input').press('Enter');
  await expect(conv().locator('.cv-said').last()).toHaveText('I left a card for you.');
};
const asked = (method: string) => fake.bots.asked().filter((one) => one.method === method);

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-orca-cards-')));
  fake = await startFakeOrca({ dataDir: path.join(base, 'orca'), delayMs: 25 });
  mozel = await launchMozel(undefined, { args: ['--use-mock-keychain'], env: { MOZEL_ORCA_DATA: path.join(base, 'orca'), MOZEL_ORCA_RETRY_MS: '200' } });
  await mozel.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((chromeWindow) => chromeWindow.webContents.getURL().endsWith('/index.html'))?.setSize(1500, 940));
  scout = fake.bots.make('Scout', { model: 'claude-haiku-5-5' });
  await bridge('hosts:enable', { hostId: 'orca', on: true });
  await bridge('hosts:pair', { hostId: 'orca', link: fake.accessLink() });
  await expect.poll(async () => ((await bridge('hosts:state')) as Array<{ hostId: string; kind: string }>).find((one) => one.hostId === 'orca')?.kind, { timeout: 15_000 }).toBe('connected');
  await expect(right().locator(`.item.obt-bot[data-bot="${scout}"]`)).toBeVisible({ timeout: 15_000 });
});

test.afterAll(async () => {
  await mozel?.close();
  await fake?.stop();
});

test('a new bot a bot proposes stands as a card under its line; Create Bot makes it in Orca from the card, and the line says so', async () => {
  await leaves('Create a helper bot named Helper.', [botOffer('Helper')]);
  await expect(card()).toBeVisible();
  // Under the line that says it, in the turn (not above the field).
  await expect(conv().locator('.cv-turn .cv-ask')).toBeVisible();
  await expect(conv().locator('.cv-notice', { hasText: /^Scout proposes a new bot: Helper$/ })).toBeVisible();
  await expect(card().locator('.cv-ask-head strong')).toHaveText('New bot: Helper');
  await expect(card().locator('.cv-ask-why')).toHaveText('Keeps the release notes tidy.');
  await expect(card().locator('.cv-pc-lines li')).toHaveText(['Watches merged pull requests.', 'Writes a line for each change.', 'Reports a summary every Friday.']);
  await expect(card().locator('.cv-pc-name')).toHaveValue('Helper');
  // The field stays the user's: a card does not take it.
  await expect(conv().locator('.cv-input')).toBeEnabled();
  await shoot('cards-new-bot');
  await card().locator('.cv-pc-act').click();
  await expect.poll(() => fake.bots.bot('Helper')?.['name'] ?? null).toBe('Helper');
  const made = asked('bots.create').at(-1)!.params;
  expect(made['fromOffer']).toEqual({ botId: scout, offerId: offerIdOf(1) });
  // Its agent, model and leave are Scout's (no model nobody chose).
  expect([made['agent'], made['launch'], made['permissionMode']]).toEqual(['claude', { model: 'claude-haiku-5-5' }, 'ask']);
  expect(made['seed']).toEqual({ purpose: 'Keeps the release notes tidy.', watches: 'merged pull requests', does: 'Writes a line for each change', reports: 'a summary every Friday' });
  // Look around off, as for every bot made from Mozel.
  await expect.poll(() => (fake.bots.bot('Helper')?.['lookAround'] as { on?: boolean } | undefined)?.on).toBe(false);
  await expect(card()).toHaveCount(0);
  await expect(conv().locator('.cv-notice', { hasText: /^Scout proposed a new bot: Helper was created$/ })).toBeVisible();
  await expect(right().locator('.item.obt-bot', { hasText: 'Helper' })).toBeVisible();
  await shoot('cards-new-bot-created');
});

test('a proposed name that is taken waits for another; Not Now tells the bot “Dismiss” as Orca’s card does', async () => {
  await leaves('Propose two more bots.', [botOffer('Scout'), botOffer('Drafter')]);
  // The first card is the one shown; the second waits behind it ("1 of 2").
  await expect(card().locator('.cv-ask-head strong')).toHaveText('New bot: Scout');
  await expect(card().locator('.cv-pc-blocked')).toHaveText('A bot named Scout exists already: give this one another name.');
  await expect(card().locator('.cv-pc-act')).toBeDisabled();
  await card().locator('.cv-pc-name').fill('Scout Two');
  await expect(card().locator('.cv-pc-act')).toBeEnabled();
  await card().locator('.cv-pc-act').click();
  await expect.poll(() => fake.bots.bot('Scout Two')?.['name'] ?? null).toBe('Scout Two');
  await expect(conv().locator('.cv-notice', { hasText: /^Scout proposed a new bot: Scout Two was created$/ })).toBeVisible();
  // The second card: Not Now.
  await expect(card().locator('.cv-ask-head strong')).toHaveText('New bot: Drafter');
  await card().locator('.cv-pc-not-now').click();
  await expect.poll(() => asked('bots.offer.answer').map((one) => (one.params as { text: string }).text)).toEqual(['Dismiss']);
  const answers = (fake.bots.bot('Scout')?.['offerAnswers'] ?? []) as Array<{ dismissed?: boolean }>;
  expect(answers.filter((one) => one.dismissed)).toHaveLength(1);
  await expect(card()).toHaveCount(0);
  await expect(conv().locator('.cv-notice', { hasText: /^Scout proposed a new bot, Drafter: not now$/ })).toBeVisible();
  expect(fake.bots.bot('Drafter')).toBeNull();
});

test('an import a bot plans is a card of its parts: one left out, Import tells the bot what to bring as Orca’s card words it', async () => {
  await leaves('Bring my bot over from Claw.', [
    {
      presentation: 'bot-import-plan',
      field: 'botImportPlan',
      command: 'orca bot import --plan',
      text: 'Scout shows what it would import from Claw.',
      value: { botId: scout, app: 'Claw', name: 'Claw helper', items: [{ group: 'comes', what: 'Its soul', why: 'Who it is' }, { group: 'comes', what: 'Two schedules', to: 'automations', why: 'They run daily' }, { group: 'stays', what: 'Its Slack link', why: 'Accounts are linked in Orca' }] },
    } as unknown as ReturnType<typeof botOffer>,
  ]);
  await expect(card().locator('.cv-ask-head strong')).toHaveText('Import Claw helper?');
  await expect(card().locator('.cv-pc-group-head')).toHaveText(['Comes over', 'Stays in Claw']);
  await expect(card().locator('.cv-pc-act')).toHaveText('Import 2 Items');
  await shoot('cards-import');
  await card().getByRole('checkbox', { name: 'Import Two schedules' }).uncheck();
  await expect(card().locator('.cv-pc-act')).toHaveText('Import 1 Item');
  await card().locator('.cv-pc-act').click();
  await expect.poll(() => asked('bots.offer.answer').map((one) => (one.params as { text: string }).text).at(-1)).toBe('Import it, but leave out: Two schedules.');
  const answers = (fake.bots.bot('Scout')?.['offerAnswers'] ?? []) as Array<{ sent?: { chosen: string[] } }>;
  expect(answers.find((one) => one.sent)?.sent).toEqual({ chosen: ['0'] });
  await expect(card()).toHaveCount(0);
  await expect(conv().locator('.cv-notice', { hasText: /^Scout asked to import from Claw: answered$/ })).toBeVisible();
});

test('an account a bot asks to connect is Orca’s to sign in: the card says so with Open Orca, and Not Now answers it here', async () => {
  await leaves('Connect Slack for me.', [
    {
      presentation: 'connector-offer',
      field: 'connectorOffer',
      command: 'orca bot connectors --offer slack',
      text: 'Your owner now sees a card to connect Slack.',
      value: { botId: scout, source: 'slack' },
    } as unknown as ReturnType<typeof botOffer>,
  ]);
  await expect(card().locator('.cv-ask-head strong')).toHaveText('Connect Slack');
  await expect(card().locator('.cv-hc-note')).toHaveText('Slack is connected in Orca: Mozel never signs in to an account for a bot.');
  await expect(card().locator('.cv-hc-open')).toHaveText('Open Orca');
  await expect(card().locator('.cv-pc-act')).toHaveCount(0);
  await shoot('cards-connect');
  await card().locator('.cv-pc-not-now').click();
  await expect(card()).toHaveCount(0);
  await expect(conv().locator('.cv-notice', { hasText: /^Scout asked to connect Slack: not now$/ })).toBeVisible();
  // Nothing of an account was asked of Orca.
  expect(fake.bots.asked().some((one) => /^bots\.(connect|slack|composio|googleSetup)\./.test(one.method))).toBe(false);
});

test('a card answered in Orca’s own window (a bot made there from it) leaves Mozel’s chat by itself', async () => {
  await leaves('One more bot.', [botOffer('Archivist')]);
  await expect(card().locator('.cv-ask-head strong')).toHaveText('New bot: Archivist');
  // Orca's own window presses Create bot (`bots.create` with `fromOffer`).
  const offerId = offerIdOf(offers);
  fake.bots.createdInOrca('Archivist', { botId: scout, offerId });
  await expect(card()).toHaveCount(0);
  await expect(conv().locator('.cv-notice', { hasText: /^Scout proposed a new bot: Archivist was created$/ })).toBeVisible();
});
