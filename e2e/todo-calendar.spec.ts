// The dashboard's to-do and calendar widgets: on the Mac, Reminders and Calendar through Mozel's EventKit helper; for
// other platforms, Mozel's own to-dos and calendar. A fresh board has neither; the catalogue offers both; macOS is asked
// only when the user presses Allow on one; each state macOS can be in says so; a tick completes a reminder and an added
// one is due today unless told otherwise, each in the Activity; the backs choose lists and calendars; the agenda is
// time first with now and next (runs of an old file's repeating tasks do not join it); the five styles draw both and
// keep their floors; Mozel's own list and calendar (the path of Windows and Linux, tried on the Mac with
// MOZEL_OWN_AGENDA) are kept over a restart.
//
// The faces follow their box (the calendar's Next, Agenda, Day and Week; the to-dos' lines), an event two calendars
// repeat is one row, a press on an event opens its card in place, a tick stays with Undo for a moment, a to-do is
// renamed in place and given another day from its menu, the add field keeps the keyboard, and every one of these by the
// keyboard as well as by a press.
//
// Nothing here reaches the Mac's own Reminders or Calendar, nor brings up macOS's question: the helper is a stand-in
// (e2e/fixtures/eventkit-fake.mjs, MOZEL_EVENTKIT_HELPER) that answers from a state file; a build from source runs no
// real helper by itself. System Settings and Calendar are never opened: shell.openExternal is replaced in main.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { DASH_STYLES, type DashStyle } from '../src/shared/dash-styles.ts';
import { BEHIND_GROUNDS, DEFAULT_MATERIAL, THROUGH_MIN } from '../src/shared/material.ts';
import { BUILT_IN } from '../src/shared/widgets.ts';
import { launchMozel, wordsOnGlass, type App } from './helpers.ts';

let mozel: App | null = null;
let base = '';
const FAKE = path.join(import.meta.dirname, 'fixtures', 'eventkit-fake.mjs');
const MIN = 60_000;
const DAY = 86_400_000;

const bridge = (c: string, p?: unknown) => mozel!.chrome.evaluate(([ch, pl]) => (window as unknown as { mozel: { invoke: (c: string, p?: unknown) => Promise<unknown> } }).mozel.invoke(ch, pl), [c, p] as const);
const part = (id: string) => mozel!.chrome.locator(`.dash-board > .wg[data-widget="${id}"]`);
const todos = () => part('w-todos');
const calendar = () => part('w-calendar');

const dayString = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const midnight = (at: number): number => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const iso = (at: number): string => new Date(at).toISOString();

type Status = 'not-determined' | 'denied' | 'restricted' | 'full' | 'write-only';
/** What the stand-in answers from: two lists, two calendars, five reminders, events around now. */
function fakeState(status: { reminders: Status; calendars: Status }, onRequest: { reminders: Status; calendars: Status } = { reminders: 'full', calendars: 'full' }) {
  const now = Date.now();
  const tomorrow = midnight(now) + DAY + 10.5 * 60 * MIN;
  return {
    status,
    onRequest,
    lists: [
      { id: 'L-HOME', title: 'Personal', account: 'iCloud' },
      { id: 'L-WORK', title: 'Work', account: 'iCloud' },
    ],
    calendars: [
      { id: 'C-HOME', title: 'Home', account: 'iCloud' },
      { id: 'C-WORK', title: 'Work', account: 'Exchange' },
    ],
    reminders: [
      { id: 'R-1', title: 'Renew the passport', list: 'L-HOME', due: dayString(now - DAY), done: false, doneAt: null },
      { id: 'R-2', title: 'Call the bank', list: 'L-WORK', due: dayString(now), done: false, doneAt: null },
      { id: 'R-3', title: 'Water the plants', list: 'L-HOME', due: dayString(now), done: false, doneAt: null },
      { id: 'R-4', title: 'Send the slides', list: 'L-WORK', due: dayString(now + DAY), done: false, doneAt: null },
      { id: 'R-5', title: 'Read the contract', list: 'L-WORK', due: null, done: false, doneAt: null },
    ],
    events: [
      { id: 'EV-0', title: 'Breakfast', calendar: 'C-HOME', start: iso(now - 4 * 60 * MIN), end: iso(now - 3 * 60 * MIN), allDay: false },
      { id: 'EV-1', title: 'Standup', calendar: 'C-WORK', start: iso(now - 15 * MIN), end: iso(now + 45 * MIN), allDay: false },
      { id: 'EV-2', title: 'Design review', calendar: 'C-WORK', start: iso(now + 25 * MIN), end: iso(now + 55 * MIN), allDay: false },
      { id: 'EV-3', title: 'Dentist', calendar: 'C-HOME', start: iso(tomorrow), end: iso(tomorrow + 45 * MIN), allDay: false },
    ],
  };
}

/** Whether the fixture's event that ended three hours ago ended today (after 3 AM): it is shown, dimmed. */
const pastToday = (): boolean => Date.now() - 3 * 60 * MIN > midnight(Date.now()) + 5 * MIN;

/**
 * A realistic day: two holiday calendars repeating one all-day event, a calendar named like an e-mail address, long
 * Japanese titles, an event on now with a place and a link, a late to-do, several lists.
 */
function userDay() {
  const now = Date.now();
  const today = midnight(now);
  const quarter = Math.floor(now / (15 * MIN)) * 15 * MIN;
  const at = (dayOffset: number, hour: number, minute = 0): string => iso(today + dayOffset * DAY + (hour * 60 + minute) * MIN);
  const allDay = (dayOffset: number, days = 1) => ({ start: iso(midnight(today + dayOffset * DAY + 3_600_000)), end: iso(midnight(today + (dayOffset + days) * DAY + 3_600_000)), allDay: true });
  return {
    ...fakeState({ reminders: 'full', calendars: 'full' }),
    lists: [
      { id: 'L-HOME', title: 'Personal', account: 'iCloud', color: '#1badf8', default: true },
      { id: 'L-WORK', title: 'Work', account: 'iCloud', color: '#ff9500' },
      { id: 'L-SHOP', title: '買い物', account: 'iCloud', color: '#63da38' },
    ],
    calendars: [
      { id: 'C-HOL1', title: 'Holidays in Japan', account: 'Other', color: '#cc73e1' },
      { id: 'C-HOL2', title: 'Japan Holidays', account: 'someone@example.com', color: '#0b8043' },
      { id: 'C-MAIL', title: 'someone@example.com', account: 'someone@example.com', color: '#039be5' },
      { id: 'C-HOME', title: 'Home', account: 'iCloud', color: '#ff2968' },
      { id: 'C-WORK', title: 'Work', account: 'Exchange', color: '#ffcc00' },
    ],
    reminders: [
      { id: 'R-1', title: 'Renew the passport', list: 'L-HOME', due: dayString(now - 2 * DAY), done: false, doneAt: null },
      { id: 'R-2', title: '請求書を経理に送る（11月分、山田さんの承認を得てから）', list: 'L-WORK', due: dayString(now), done: false, doneAt: null },
      { id: 'R-3', title: 'Send the slides for Thursday’s review to the whole design team, with the notes', list: 'L-WORK', due: dayString(now + DAY), done: false, doneAt: null },
      { id: 'R-4', title: '牛乳', list: 'L-SHOP', due: null, done: false, doneAt: null },
    ],
    events: [
      { id: 'EV-H1', title: 'Labor Thanksgiving Day', calendar: 'C-HOL1', ...allDay(0) },
      { id: 'EV-H2', title: 'Labor Thanksgiving Day', calendar: 'C-HOL2', ...allDay(0) },
      { id: 'EV-0', title: 'Breakfast with Mika', calendar: 'C-HOME', start: iso(now - 4 * 60 * MIN), end: iso(now - 3 * 60 * MIN), allDay: false, location: 'Café Tsubame' },
      { id: 'EV-1', title: '四半期レビューと来期のロードマップについての打ち合わせ（第二回）', calendar: 'C-WORK', start: iso(quarter - 15 * MIN), end: iso(quarter + 45 * MIN), allDay: false, location: 'Room 4F-2', url: 'https://meet.example.com/abc-defg-hij' },
      { id: 'EV-9', title: 'Dinner with Aki', calendar: 'C-MAIL', start: at(1, 21), end: at(1, 22, 30), allDay: false, location: '渋谷 Hikarie 8F' },
      { id: 'EV-4', title: 'Standup', calendar: 'C-WORK', start: at(2, 9, 30), end: at(2, 9, 45), allDay: false },
      { id: 'EV-7', title: '大阪出張', calendar: 'C-WORK', ...allDay(3, 2) },
    ],
  };
}

/** A board with both widgets at its top, beside the Launcher (as a user who added them has). */
function agendaBoard(): unknown {
  const pick = (id: string) => structuredClone(BUILT_IN.find((spec) => spec.id === id)!);
  return { board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['w-todos', 'w-calendar', 'launcher'], widgets: [pick('w-todos'), pick('w-calendar')], blocks: [] } };
}

/**
 * A task that came again in 40 minutes, as an older schedules.json kept it (from a removed Settings › Automation): it
 * stays in the file, and its run does not join the agenda.
 */
function automation(profile: string): void {
  const at = new Date(Date.now() + 40 * MIN);
  const now = Date.now();
  writeFileSync(path.join(profile, 'schedules.json'), JSON.stringify({ version: 1, schedules: [{ id: 'auto-1', title: 'Triage the issues', prompt: 'Triage the issues', presetId: 'stand-in', folder: profile, isolation: 'local', access: null, plan: false, model: null, repeat: 'daily', hour: at.getHours(), minute: at.getMinutes(), weekday: 1, cron: null, every: null, threadId: null, createdAt: now, lastRun: now }] }));
}

interface Profile {
  dir: string;
  state: string;
}
function profileWith(name: string, state: unknown, board: unknown): Profile {
  const dir = path.join(base, name);
  mkdirSync(dir, { recursive: true });
  if (board) writeFileSync(path.join(dir, 'dashboard.json'), JSON.stringify(board));
  const file = path.join(base, `${name}-eventkit.json`);
  writeFileSync(file, JSON.stringify(state, null, 1));
  return { dir, state: file };
}
type FakeState = ReturnType<typeof fakeState> & { fail?: { complete?: string; add?: string } };
const readState = (profile: Profile) => JSON.parse(readFileSync(profile.state, 'utf8')) as FakeState;
const writeState = (profile: Profile, change: (state: FakeState) => void): void => {
  const state = readState(profile);
  change(state);
  writeFileSync(profile.state, JSON.stringify(state, null, 1));
};
/** What the stand-in was asked, in order. */
const asked = (profile: Profile): Array<{ op: string; service?: string; lists?: string[] | null; calendars?: string[] | null }> => (existsSync(`${profile.state}.log`) ? readFileSync(`${profile.state}.log`, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { op: string }) : []);

async function launch(profile: Profile, env: Record<string, string> = {}): Promise<App> {
  mozel = await launchMozel(profile.dir, { args: ['--use-mock-keychain'], env: { MOZEL_EVENTKIT_HELPER: FAKE, MOZEL_FAKE_EVENTKIT: profile.state, ...env } });
  // What main would open with the system (System Settings' pane, Calendar's event) is kept instead.
  await mozel.app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as unknown as { __opened: string[] }).__opened = opened;
    shell.openExternal = (url: string) => {
      opened.push(url);
      return Promise.resolve();
    };
  });
  return mozel;
}
const opened = () => mozel!.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.slice());
async function close(): Promise<void> {
  const errors = mozel?.errors() ?? [];
  await mozel?.close();
  mozel = null;
  expect(errors, errors.join('\n')).toEqual([]);
}
async function openBoard(): Promise<void> {
  const { chrome } = mozel!;
  if (!(await chrome.locator('.dash-layer').isVisible())) await chrome.locator('.sidebar .dash-open').click();
  await expect(chrome.locator('.dash')).toBeVisible();
}
/**
 * The window as wide as `width` was beside the one sidebar: the projects' sidebar at the right is added, so that the
 * board has the room the faces' sizes were written for (at 1500 a week's edge falls short of Week).
 */
const size = async (asked: number, height: number): Promise<void> => {
  const width = asked + (await mozel!.chrome.evaluate(() => Math.round(document.querySelector('.sidebar-right')?.getBoundingClientRect().width ?? 0)));
  await mozel!.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.setBounds({ width: w, height: h }), [width, height] as const);
  await expect.poll(() => mozel!.chrome.evaluate(() => innerWidth)).toBeGreaterThan(width - 40);
};
const setStyle = async (style: DashStyle): Promise<void> => {
  await bridge('settings:set', { dashboardStyle: style });
  await expect(mozel!.chrome.locator('.dash')).toHaveAttribute('data-ds', style);
};
/** Animations of the page's own (not a stylesheet's hover) that run in the board now. */
const scripted = () => mozel!.chrome.evaluate(() => document.getAnimations().filter((one) => !(one instanceof CSSTransition) && one.playState === 'running' && ((one.effect as KeyframeEffect | null)?.target as Element | null)?.closest('.dash-board') != null).length);

test.beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-todo-cal-')));
});
test.afterAll(async () => {
  await close();
});

test('a fresh board has neither; the catalogue offers both; macOS is asked only when Allow is pressed, then each reads', async () => {
  const profile = profileWith('fresh', fakeState({ reminders: 'not-determined', calendars: 'not-determined' }), null);
  await launch(profile);
  const { chrome } = mozel!;
  await size(1280, 900);
  await openBoard();
  await expect(chrome.locator('.dash-board > .wg[data-widget="w-prs"]')).toHaveCount(1);
  await expect(todos()).toHaveCount(0);
  await expect(calendar()).toHaveCount(0);
  // Nothing was asked of the helper: no widget of it is on the board.
  expect(asked(profile)).toEqual([]);
  // Add Widget: both offered, neither on the board yet.
  await chrome.locator('.dash-head .dash-add').click();
  const add = chrome.getByRole('dialog', { name: 'Add' });
  await add.getByRole('tab', { name: 'Widgets' }).click();
  // Add's Widgets: both are there and not on the board; each card is the widget drawn small.
  for (const id of ['w-todos', 'w-calendar']) {
    await expect(add.locator(`[data-preset="${id}"]`)).not.toHaveClass(/on-board/);
    await expect(add.locator(`[data-preset="${id}"] .mini-part`)).toHaveCount(1);
  }
  await add.locator('[data-preset="w-todos"] .dgl-add').click();
  // Its face asks; the helper was asked where macOS stands (a read), never to ask macOS.
  const allowReminders = todos().getByRole('button', { name: 'Allow Access to Reminders' });
  await expect(allowReminders).toBeVisible();
  await expect(todos().locator('.wg-access')).toContainText('macOS asks you once');
  expect(asked(profile).map((one) => one.op)).not.toContain('request');
  expect(asked(profile).length).toBeGreaterThan(0);
  await chrome.locator('.dash-head .dash-add').click();
  await add.getByRole('tab', { name: 'Widgets' }).click();
  await add.locator('[data-preset="w-calendar"] .dgl-add').click();
  await expect(calendar().getByRole('button', { name: 'Allow Access to Calendars' })).toBeVisible();
  expect(asked(profile).map((one) => one.op)).not.toContain('request');
  // A press asks macOS (the stand-in answers "full"): the to-dos are read; the calendar still asks.
  await allowReminders.click();
  await expect(todos().locator('.tdf-row')).not.toHaveCount(0);
  expect(asked(profile).filter((one) => one.op === 'request')).toEqual([expect.objectContaining({ op: 'request', service: 'reminders' })]);
  await expect(calendar().getByRole('button', { name: 'Allow Access to Calendars' })).toBeVisible();
  await calendar().getByRole('button', { name: 'Allow Access to Calendars' }).click();
  await expect(calendar().locator('.cal-ev')).not.toHaveCount(0);
  expect(asked(profile).filter((one) => one.op === 'request').map((one) => one.service)).toEqual(['reminders', 'calendars']);
  // From the catalogue each came in at its own size, Large (2 × 2 cells of the grid, not a list's least, Medium), where
  // the calendar shows its agenda and the to-dos every row.
  const sizes = ((await bridge('dashboard:get')) as { board: { widgets: Array<{ id: string; layout: { size: string } }> } }).board.widgets;
  expect(sizes.find((one) => one.id === 'w-todos')!.layout.size).toBe('L');
  expect(sizes.find((one) => one.id === 'w-calendar')!.layout.size).toBe('L');
  await expect(todos()).toHaveAttribute('data-cell', /^\d+ \d+ 2 2$/);
  await expect(calendar().locator('.agf')).toHaveAttribute('data-view', 'agenda');
  await expect(todos().locator('.tdf-row')).toHaveCount(5);
  await expect(todos().locator('.tdf-row').last()).toBeInViewport();
  // Over a restart nothing asks at start: until the board is shown, the helper is not even started.
  await chrome.locator('.sidebar .dash-open').click();
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  await close();
  writeState(profile, (state) => (state.status = { reminders: 'not-determined', calendars: 'not-determined' }));
  const before = asked(profile).length;
  await launch(profile);
  await mozel!.chrome.waitForTimeout(1500);
  expect(asked(profile).length).toBe(before);
  await openBoard();
  // (Read within its last minute, it shows what it last read until it is read again: now, by hand.)
  await bridge('dashboard:refresh', { id: 'w-todos' });
  await expect(todos().getByRole('button', { name: 'Allow Access to Reminders' })).toBeVisible();
  expect(asked(profile).slice(before).map((one) => one.op)).not.toContain('request');
  await close();
});

test('denied, write-only and restricted each say so in one line; Open System Settings opens the pane of that service', async () => {
  const profile = profileWith('states', fakeState({ reminders: 'denied', calendars: 'write-only' }), agendaBoard());
  await launch(profile);
  const { chrome } = mozel!;
  await openBoard();
  await expect(todos().locator('.wg-access.denied')).toHaveText(/Mozel is not allowed to read Reminders\. Allow it in System Settings\.\s*Open System Settings/);
  await expect(calendar().locator('.wg-access.write-only')).toHaveText(/Mozel may add events but not read them\. Allow full access in System Settings\.\s*Open System Settings/);
  // No add field while it cannot be read, and nothing of the to-dos.
  await expect(todos().locator('.tdf-add, .tdf-row')).toHaveCount(0);
  await todos().getByRole('button', { name: 'Open System Settings' }).click();
  await calendar().getByRole('button', { name: 'Open System Settings' }).click();
  await expect.poll(opened).toEqual(['x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders', 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars']);
  // Restricted (a profile or Screen Time): one line, nothing to press.
  writeState(profile, (state) => (state.status.reminders = 'restricted'));
  await bridge('dashboard:refresh', { id: 'w-todos' });
  await expect(todos().locator('.wg-access.restricted')).toHaveText('Access to Reminders is restricted on this Mac.');
  await expect(todos().locator('.wg-access button')).toHaveCount(0);
  // Allowed in System Settings meanwhile: shown again, the board reads it.
  writeState(profile, (state) => (state.status = { reminders: 'full', calendars: 'full' }));
  await chrome.locator('.sidebar .dash-open').click();
  await expect(chrome.locator('.dash-layer')).toBeHidden();
  await chrome.locator('.sidebar .dash-open').click();
  await expect(todos().locator('.tdf-row')).not.toHaveCount(0);
  await expect(calendar().locator('.cal-ev')).not.toHaveCount(0);
  await close();
});

test('a tick completes the reminder in Reminders and stays struck through with Undo for a moment, then folds under “done”; added ones are due today unless told otherwise, in the list chosen; each change is in the Activity; a failure says so in one line', async () => {
  const profile = profileWith('ticks', fakeState({ reminders: 'full', calendars: 'full' }), agendaBoard());
  await launch(profile);
  const { chrome } = mozel!;
  await size(1280, 900);
  await openBoard();
  // By group: overdue, today's, upcoming, then the one with no date; each line names its group, the count after it.
  await expect(todos().locator('.tdf-row .tdf-title')).toHaveText(['Renew the passport', 'Call the bank', 'Water the plants', 'Send the slides', 'Read the contract']);
  await expect(todos().locator('.tdf-sep .tdf-sep-name')).toHaveText(['Overdue', 'Today', 'Upcoming', 'No Date']);
  await expect(todos().locator('.tdf-row').first()).toHaveClass(/late/);
  await expect(todos().getByRole('checkbox', { name: 'Renew the passport' })).toHaveAttribute('aria-description', '1d late, was due Yesterday, in Personal');
  await expect(todos().locator('.tdf-row .tdf-due')).toHaveText(['1d late', 'Today', 'Today', 'Tomorrow', '']);
  // How many are left, beside the title.
  await expect(todos().locator('.agf-note')).toHaveText('5 left');
  // Two lists are shown: a row says its list in its tooltip, never in its words.
  await expect(todos().locator('.tdf-row').nth(1)).toHaveAttribute('title', 'Call the bank · Work · Due Today');
  await expect(todos().locator('.tdf-row').nth(1)).not.toContainText('Work');
  // Every row at least 28 pt; the box drawn at 16 pt; its target the row's left 28 pt; a press on the title ticks nothing.
  for (const row of await todos().locator('.tdf-row').all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(28);
  expect(await todos().locator('.tdf-box').first().evaluate((el) => [el.getBoundingClientRect().width, el.getBoundingClientRect().height])).toEqual([16, 16]);
  await todos().locator('.tdf-row', { hasText: 'Call the bank' }).locator('.tdf-title').click();
  await expect(todos().getByRole('checkbox', { name: 'Call the bank' })).not.toBeChecked();
  // A press at the row's left edge ticks it: at once, and it stays struck through with Undo beside it.
  const bankRow = todos().locator('.tdf-row', { hasText: 'Call the bank' });
  const box = (await bankRow.boundingBox())!;
  await chrome.mouse.click(box.x + 3, box.y + box.height / 2);
  await expect(todos().getByRole('checkbox', { name: 'Call the bank' })).toBeChecked();
  await expect(bankRow).toHaveClass(/pending/);
  await expect(bankRow.getByRole('button', { name: 'Undo' })).toBeVisible();
  expect(await scripted()).toBe(0);
  await expect.poll(() => readState(profile).reminders.find((one) => one.id === 'R-2')!.done).toBe(true);
  // Main has it done (the count says so): it stays where it was, not among the done ones.
  await expect(todos().locator('.agf-note')).toHaveText('4 left');
  await expect(todos().locator('.tdf-row .tdf-title')).toHaveText(['Renew the passport', 'Call the bank', 'Water the plants', 'Send the slides', 'Read the contract']);
  // Undo unticks it (in Reminders too); it never left.
  await bankRow.getByRole('button', { name: 'Undo' }).click();
  await expect(todos().getByRole('checkbox', { name: 'Call the bank' })).not.toBeChecked();
  await expect.poll(() => readState(profile).reminders.find((one) => one.id === 'R-2')!.done).toBe(false);
  await expect(todos().locator('.agf-note')).toHaveText('5 left');
  // Ticked and left so: after its moment it leaves for the fold, the rows below closing up.
  await todos().getByRole('checkbox', { name: 'Call the bank' }).click();
  await expect(todos().locator('.agf-note')).toHaveText('4 left');
  await expect(todos().locator('.tdf-row .tdf-title', { hasText: 'Call the bank' })).toHaveCount(0, { timeout: 8_000 });
  await expect(todos().getByRole('button', { name: /^1 done$/ })).toHaveAttribute('aria-expanded', 'false');
  await todos().getByRole('button', { name: /^1 done$/ }).click();
  await expect(todos().getByRole('checkbox', { name: 'Call the bank' })).toBeChecked();
  await todos().getByRole('button', { name: /^1 done$/ }).click();
  // By the keyboard: from the field down to a row, Space ticks it; nothing moves, and when it leaves the keyboard
  // goes to the row now in its place.
  const field = todos().getByRole('textbox', { name: 'New to-do' });
  await field.focus();
  await chrome.keyboard.press('ArrowDown');
  await expect(todos().getByRole('checkbox', { name: 'Renew the passport' })).toBeFocused();
  await chrome.keyboard.press('ArrowDown');
  await expect(todos().getByRole('checkbox', { name: 'Water the plants' })).toBeFocused();
  await chrome.keyboard.press('Space');
  await expect.poll(() => readState(profile).reminders.find((one) => one.id === 'R-3')!.done).toBe(true);
  await expect(todos().getByRole('checkbox', { name: 'Water the plants' })).toBeChecked();
  await expect(todos().getByRole('checkbox', { name: 'Water the plants' })).toBeFocused();
  expect(await scripted()).toBe(0);
  await expect(todos().locator('.tdf-row .tdf-title', { hasText: 'Water the plants' })).toHaveCount(0, { timeout: 8_000 });
  expect(await scripted()).toBe(0);
  await expect(todos().getByRole('checkbox', { name: 'Send the slides' })).toBeFocused();
  // Up from the first row goes back to the field.
  await chrome.keyboard.press('Home');
  await expect(todos().getByRole('checkbox', { name: 'Renew the passport' })).toBeFocused();
  await chrome.keyboard.press('ArrowUp');
  await expect(field).toBeFocused();
  // Added: due today unless told otherwise; Return keeps the keyboard in the field for the next one.
  await field.fill('Buy stamps');
  await field.press('Enter');
  await expect(field).toHaveValue('');
  await expect(field).toBeFocused();
  await expect.poll(() => readState(profile).reminders.find((one) => one.title === 'Buy stamps')?.due).toBe(dayString(Date.now()));
  await todos().getByRole('combobox', { name: 'Due' }).selectOption('tomorrow');
  await field.fill('Book a table');
  await field.press('Enter');
  await expect.poll(() => readState(profile).reminders.find((one) => one.title === 'Book a table')?.due).toBe(dayString(Date.now() + DAY));
  await todos().getByRole('combobox', { name: 'Due' }).selectOption('none');
  // Two lists: which one beside the field.
  await todos().getByRole('combobox', { name: 'List' }).selectOption('L-WORK');
  await field.fill('Someday');
  await field.press('Enter');
  await expect.poll(() => readState(profile).reminders.find((one) => one.title === 'Someday')).toMatchObject({ due: null, list: 'L-WORK' });
  await expect(todos().locator('.tdf-row .tdf-title', { hasText: 'Buy stamps' })).toHaveCount(1);
  // What is being typed stays when the widget is drawn again (a read, the minute's tick).
  await field.fill('Half a sen');
  await bridge('dashboard:refresh', { id: 'w-todos' });
  await expect.poll(() => asked(profile).filter((one) => one.op === 'reminders').length).toBeGreaterThan(6);
  await chrome.waitForTimeout(400);
  await expect(field).toHaveValue('Half a sen');
  await expect(field).toBeFocused();
  await field.fill('');
  // A change Reminders does not take: one line on the face, the box as Reminders has it.
  writeState(profile, (state) => (state.fail = { complete: 'iCloud is not reachable' }));
  await todos().getByRole('checkbox', { name: 'Send the slides' }).click();
  await expect(todos().locator('.wg-wrote')).toHaveText('Could not complete it: iCloud is not reachable');
  await expect(todos().getByRole('checkbox', { name: 'Send the slides' })).not.toBeChecked();
  writeState(profile, (state) => delete state.fail);
  // The Activity: each change, and the failed one with why; the day's sum counts them as changes.
  await chrome.locator('.dash-more').click();
  await chrome.locator('.dash-menu-row', { hasText: /^Activity$/ }).click();
  const activity = chrome.locator('.dash-activity');
  await expect(activity.locator('.act-what')).toContainText(['Not completed “Send the slides”', 'Reminders · added “Someday”, no date', 'Reminders · added “Book a table”, due tomorrow', 'Reminders · added “Buy stamps”, due today', 'Reminders · completed “Water the plants”', 'Reminders · completed “Call the bank”', 'Reminders · marked not done “Call the bank”', 'Reminders · completed “Call the bank”']);
  await expect(activity.locator('.activity-row.failed .act-figs')).toContainText('iCloud is not reachable');
  await expect(activity.locator('.activity-sum')).toContainText('8 changes');
  await activity.getByRole('button', { name: 'Close the Activity' }).click();
  await close();
});

test('a to-do is renamed in place (a double-click, or Return) and given another day from its menu (a right-click, its ⋯, Shift F10); Escape takes the keyboard back', async () => {
  const profile = profileWith('rename', fakeState({ reminders: 'full', calendars: 'full' }), agendaBoard());
  await launch(profile);
  const { chrome } = mozel!;
  await size(1280, 900);
  await openBoard();
  await expect(todos().locator('.tdf-row')).toHaveCount(5);
  // A double-click on the title: a field with its words; Return writes it, and the keyboard is on its box again.
  await todos().locator('.tdf-row', { hasText: 'Send the slides' }).locator('.tdf-title').dblclick();
  const rename = todos().getByRole('textbox', { name: 'Rename “Send the slides”' });
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue('Send the slides');
  await rename.fill('Send the slides to Mika');
  // A read while it is being written leaves it as it is (the redraw is the face's own).
  await bridge('dashboard:refresh', { id: 'w-todos' });
  await chrome.waitForTimeout(400);
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue('Send the slides to Mika');
  await rename.press('Enter');
  await expect.poll(() => readState(profile).reminders.find((one) => one.id === 'R-4')!.title).toBe('Send the slides to Mika');
  await expect(todos().getByRole('checkbox', { name: 'Send the slides to Mika' })).toBeFocused();
  // Return on a row: the same field; Escape leaves it as it was.
  await chrome.keyboard.press('Enter');
  const again = todos().getByRole('textbox', { name: 'Rename “Send the slides to Mika”' });
  await expect(again).toBeFocused();
  await again.fill('Nothing');
  await chrome.keyboard.press('Escape');
  await expect(todos().getByRole('textbox', { name: /^Rename/ })).toHaveCount(0);
  await expect(todos().getByRole('checkbox', { name: 'Send the slides to Mika' })).toBeFocused();
  // Escape stayed in the widget: the dashboard is still in front.
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  expect(readState(profile).reminders.find((one) => one.id === 'R-4')!.title).toBe('Send the slides to Mika');
  // A right-click: its menu, the day it has marked; Due Tomorrow moves it to its group (in Reminders too).
  await todos().locator('.tdf-row', { hasText: 'Read the contract' }).click({ button: 'right' });
  const menu = todos().getByRole('menu', { name: 'Read the contract' });
  await expect(menu.getByRole('menuitemradio')).toHaveText([/^Due Today/, /^Due Tomorrow/, /^Due Next Week/, /^No Date/]);
  await expect(menu.getByRole('menuitemradio', { name: /^No Date/ })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitem')).toHaveText(['Rename', 'Open in Reminders']);
  await menu.getByRole('menuitemradio', { name: /^Due Tomorrow/ }).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(() => readState(profile).reminders.find((one) => one.id === 'R-5')!.due).toBe(dayString(Date.now() + DAY));
  await expect(todos().locator('.tdf-row', { hasText: 'Read the contract' }).locator('.tdf-due')).toHaveText('Tomorrow');
  // By the keyboard: Shift F10 on its box, the day it has first; down, Return: a week on.
  await todos().getByRole('checkbox', { name: 'Read the contract' }).focus();
  await chrome.keyboard.press('Shift+F10');
  await expect(menu.getByRole('menuitemradio', { name: /^Due Tomorrow/ })).toBeFocused();
  await chrome.keyboard.press('ArrowDown');
  await chrome.keyboard.press('Enter');
  await expect.poll(() => readState(profile).reminders.find((one) => one.id === 'R-5')!.due).toBe(dayString(Date.now() + 7 * DAY));
  await expect(todos().getByRole('checkbox', { name: 'Read the contract' })).toBeFocused();
  // Its ⋯ and Escape: the menu goes, the keyboard is back on the row.
  await todos().getByRole('checkbox', { name: 'Read the contract' }).focus();
  await chrome.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await chrome.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(todos().getByRole('checkbox', { name: 'Read the contract' })).toBeFocused();
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  const row = todos().locator('.tdf-row', { hasText: 'Read the contract' });
  await row.hover();
  await row.getByRole('button', { name: 'More for “Read the contract”' }).click();
  await menu.getByRole('menuitemradio', { name: /^No Date/ }).click();
  await expect.poll(() => readState(profile).reminders.find((one) => one.id === 'R-5')!.due).toBe(null);
  // Open in Reminders: Reminders' address for it (the system is never asked here).
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Open in Reminders' }).click();
  await expect.poll(opened).toEqual(['x-apple-reminderkit://REMCDReminder/R-5']);
  // In the Activity: renamed, and each new day.
  await chrome.locator('.dash-more').click();
  await chrome.locator('.dash-menu-row', { hasText: /^Activity$/ }).click();
  await expect(chrome.locator('.dash-activity .act-what')).toContainText(['Reminders · “Read the contract” no date', `Reminders · “Read the contract” due ${dayString(Date.now() + 7 * DAY)}`, 'Reminders · “Read the contract” due tomorrow', 'Reminders · renamed “Send the slides to Mika”']);
  await close();
});

test('the backs choose which lists and which calendars are read, what the to-dos show, and the calendar’s view', async () => {
  const profile = profileWith('lists', fakeState({ reminders: 'full', calendars: 'full' }), agendaBoard());
  await launch(profile);
  const { chrome } = mozel!;
  await size(1280, 900);
  await openBoard();
  await expect(todos().locator('.tdf-row')).toHaveCount(5);
  await todos().hover();
  await todos().locator('.wg-more').click();
  const lists = todos().locator('.back-row', { has: chrome.locator('.back-label', { hasText: /^Lists$/ }) });
  await expect(lists.locator('.back-chip')).toHaveText(['All', 'Personal', 'Work']);
  await expect(lists.locator('.back-chip.on')).toHaveText('All');
  await lists.locator('.back-chip', { hasText: /^Work$/ }).click();
  await expect(lists.locator('.back-chip.on')).toHaveText('Work');
  await expect.poll(() => asked(profile).filter((one) => one.op === 'reminders').at(-1)?.lists).toEqual(['L-WORK']);
  // Show: due by today (and those late), within the week, or all (as it began).
  const show = todos().locator('.back-row', { has: chrome.locator('.back-label', { hasText: /^Show$/ }) });
  await expect(show.locator('.back-chip')).toHaveText(['Today', 'Week', 'All']);
  await expect(show.locator('.back-chip.on')).toHaveText('All');
  await show.locator('.back-chip', { hasText: /^Today$/ }).click();
  await expect(show.locator('.back-chip.on')).toHaveText('Today');
  await todos().locator('.back-done').click();
  await expect(todos().locator('.tdf-row .tdf-title')).toHaveText(['Call the bank']);
  // What is not shown is counted under the rows; one list shown: no dots of lists.
  await expect(todos().locator('.tdf-rest')).toHaveText('Not shown: 1 later, 1 with no date');
  await expect(todos().locator('.tdf-dot:visible')).toHaveCount(0);
  await todos().hover();
  await todos().locator('.wg-more').click();
  await show.locator('.back-chip', { hasText: /^Week$/ }).click();
  await todos().locator('.back-done').click();
  await expect(todos().locator('.tdf-row .tdf-title')).toHaveText(['Call the bank', 'Send the slides']);
  await calendar().hover();
  await calendar().locator('.wg-more').click();
  const calendars = calendar().locator('.back-row', { has: chrome.locator('.back-label', { hasText: /^Calendars$/ }) });
  await expect(calendars.locator('.back-chip')).toHaveText(['All', 'Home', 'Work']);
  await calendars.locator('.back-chip', { hasText: /^Home$/ }).click();
  await expect.poll(() => asked(profile).filter((one) => one.op === 'events').at(-1)?.calendars).toEqual(['C-HOME']);
  // The view: by the widget's size (Auto), or one named.
  const views = calendar().locator('.back-row', { has: chrome.locator('.back-label', { hasText: /^View$/ }) });
  await expect(views.locator('.back-chip')).toHaveText(['Auto', 'Agenda', 'Day', 'Week']);
  await expect(views.locator('.back-chip.on')).toHaveText('Auto');
  await views.locator('.back-chip', { hasText: /^Week$/ }).click();
  await calendar().locator('.back-done').click();
  await expect(calendar().locator('.agf')).toHaveAttribute('data-view', 'week');
  await expect(calendar().locator('.cal-col')).toHaveCount(7);
  await expect(calendar().locator('.cal-ev .cal-title')).toHaveText(pastToday() ? ['Breakfast', 'Dentist'] : ['Dentist']);
  // Kept in the board's file.
  const view = (await bridge('dashboard:get')) as { board: { widgets: Array<{ id: string; view: { show?: string }; sources: Array<{ lists?: string[]; calendars?: string[] }> }> } };
  expect(view.board.widgets.find((one) => one.id === 'w-todos')!.sources[0]!.lists).toEqual(['L-WORK']);
  expect(view.board.widgets.find((one) => one.id === 'w-todos')!.view.show).toBe('week');
  expect(view.board.widgets.find((one) => one.id === 'w-calendar')!.sources[0]!.calendars).toEqual(['C-HOME']);
  expect(view.board.widgets.find((one) => one.id === 'w-calendar')!.view.show).toBe('week');
  await close();
});

test('the calendar says the day, follows its box (Next, Agenda, Day, Week), shows an event two calendars repeat once and never a calendar’s name in a row', async () => {
  const profile = profileWith('views', userDay(), agendaBoard());
  await launch(profile);
  const { chrome } = mozel!;
  await size(1500, 1000);
  await openBoard();
  const face = calendar().locator('.agf');
  await expect(calendar().locator('.cal-ev')).not.toHaveCount(0);
  // Both faces scroll in their box: the board's row trimming of a free board leaves them whole.
  await expect(face).toHaveAttribute('data-fit', 'scroll');
  await expect(todos().locator('.agf')).toHaveAttribute('data-fit', 'scroll');
  await expect(calendar().locator('.cal-scroll')).toHaveAttribute('data-fit', 'scroll');
  // A box of each size the free board can give it (its cells are not what it reads).
  const boxes: Array<[number, number, string]> = [
    [330, 150, 'next'],
    [560, 320, 'agenda'],
    [420, 640, 'day'],
    [900, 420, 'week'],
  ];
  const sheet = await chrome.addStyleTag({ content: '/* sizes */' });
  for (const [w, h, view] of boxes) {
    await sheet.evaluate((node, [bw, bh]) => ((node as HTMLStyleElement).textContent = `.dash-board > .wg[data-widget="w-calendar"] { width: ${bw}px !important; height: ${bh}px !important; justify-self: start; align-self: start; grid-column: 1 / -1 !important; grid-row: auto / span 6 !important; }`), [w, h] as const);
    await expect(face, `${w} × ${h}`).toHaveAttribute('data-view', view);
    // Every view says what day it is.
    const said = await face.evaluate((el) => (el as HTMLElement).innerText);
    const today = new Date();
    expect(said, view).toContain(view === 'week' ? today.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : view === 'next' ? String(today.getDate()) : today.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }));
    // The holiday both holiday calendars carry: one row (in Next, a chip), naming both in its tooltip; no calendar's name in the face's words.
    const holiday = calendar().locator('.cal-ev', { hasText: 'Labor Thanksgiving Day' });
    if (view !== 'next' || h >= 128) await expect(holiday.first(), view).toHaveAttribute('title', /Holidays in Japan, Japan Holidays/);
    if (view === 'agenda' || view === 'day') await expect(holiday, view).toHaveCount(1);
    expect(said, view).not.toContain('someone@example.com');
    expect(said, view).not.toContain('Japan Holidays');
  }
  // The agenda: by day, a line for each; times in their own column; past ones dimmed, the one on now marked; the next one says when.
  await sheet.evaluate((node) => ((node as HTMLStyleElement).textContent = `.dash-board > .wg[data-widget="w-calendar"] { width: 560px !important; height: 420px !important; justify-self: start; align-self: start; grid-column: 1 / -1 !important; grid-row: auto / span 6 !important; }`));
  await expect(face).toHaveAttribute('data-view', 'agenda');
  await expect(calendar().locator('.cal-dayline .cal-dayname').first()).toHaveText('Today');
  await expect(calendar().locator('.cal-ev.now .cal-title')).toHaveText('四半期レビューと来期のロードマップについての打ち合わせ（第二回）');
  await expect(calendar().locator('.cal-ev.now .cal-soon')).toHaveText(/^until \d{1,2}:\d\d( [AP]M)?$/);
  if (pastToday()) await expect(calendar().locator('.cal-ev.past .cal-title')).toHaveText(['Breakfast with Mika']);
  // Rows of 26 to 30 pt where no place is shown under them; the title at 13.5 pt.
  const sizes = await calendar().locator('.cal-agenda .cal-ev').evaluateAll((els) => els.map((el) => [el.getBoundingClientRect().height, Number.parseFloat(getComputedStyle(el.querySelector('.cal-title')!).fontSize), el.querySelector('.cal-place')?.checkVisibility() ?? false]));
  for (const [height, font, place] of sizes as Array<[number, number, boolean]>) {
    if (!place) expect(height).toBeGreaterThanOrEqual(26);
    if (!place) expect(height).toBeLessThanOrEqual(30);
    expect(font).toBe(13.5);
  }
  // The to-dos in a short box: no group lines (each row says its day instead); in a tall one, the lines.
  const todoBox = await chrome.addStyleTag({ content: '.dash-board > .wg[data-widget="w-todos"] { width: 330px !important; height: 150px !important; justify-self: start; align-self: start; }' });
  await expect(todos().locator('.tdf-sep').first()).toBeHidden();
  await expect(todos().locator('.tdf-row', { hasText: '請求書' }).locator('.tdf-due')).toBeVisible();
  await todoBox.evaluate((node) => ((node as HTMLStyleElement).textContent = '.dash-board > .wg[data-widget="w-todos"] { width: 330px !important; height: 420px !important; justify-self: start; align-self: start; grid-row: auto / span 3 !important; }'));
  await expect(todos().locator('.tdf-sep').first()).toBeVisible();
  await expect(todos().locator('.tdf-row', { hasText: '請求書' }).locator('.tdf-due')).toBeHidden();
  // Read: a week from the start of today, whatever the board said of its days.
  const events = asked(profile).filter((one) => one.op === 'events').at(-1) as unknown as { from: string; to: string };
  expect(Date.parse(events.to) - Date.parse(events.from)).toBeGreaterThanOrEqual(7 * DAY - 2 * 3_600_000);
  await close();
});

test('a press on an event opens its card in place: when, where, its calendars, its link, Open in Calendar; Escape closes it and the keyboard goes back to the row', async () => {
  const profile = profileWith('card', userDay(), agendaBoard());
  automation(profile.dir);
  await launch(profile);
  const { chrome } = mozel!;
  await size(1500, 1000);
  await openBoard();
  const sheet = await chrome.addStyleTag({ content: '.dash-board > .wg[data-widget="w-calendar"] { width: 560px !important; height: 420px !important; justify-self: start; align-self: start; grid-column: 1 / -1 !important; grid-row: auto / span 6 !important; }' });
  await expect(calendar().locator('.agf')).toHaveAttribute('data-view', 'agenda');
  // The holiday: one card naming both calendars, the whole day, nothing to open.
  await calendar().locator('.cal-ev', { hasText: 'Labor Thanksgiving Day' }).click();
  const card = calendar().getByRole('dialog', { name: 'Labor Thanksgiving Day' });
  await expect(card).toBeVisible();
  await expect(card.locator('.cal-card-when')).toHaveText(/, all day$/);
  await expect(card.locator('.cal-card-cals')).toHaveText('Holidays in Japan, Japan Holidays');
  await expect(card.getByRole('button', { name: 'Open in Calendar' })).toBeVisible();
  // Inside the widget: it does not leave the face's box.
  const [inner, outer] = await Promise.all([card.boundingBox(), calendar().boundingBox()]);
  expect(inner!.y + inner!.height).toBeLessThanOrEqual(outer!.y + outer!.height + 0.5);
  await chrome.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(calendar().locator('.cal-ev', { hasText: 'Labor Thanksgiving Day' })).toBeFocused();
  await expect(chrome.locator('.dash-layer')).toBeVisible();
  // By the keyboard: down to the one on now, Return opens it, its place and its link; the keyboard is in the card.
  const onNow = calendar().locator('.cal-ev.now');
  for (let i = 0; i < 6 && !(await onNow.evaluate((el) => el === document.activeElement)); i += 1) await chrome.keyboard.press('ArrowDown');
  await expect(onNow).toBeFocused();
  await chrome.keyboard.press('Enter');
  const meeting = calendar().getByRole('dialog', { name: '四半期レビューと来期のロードマップについての打ち合わせ（第二回）' });
  await expect(meeting).toBeVisible();
  await expect(meeting).toBeFocused();
  await expect(meeting.locator('.cal-card-place')).toHaveText('Room 4F-2');
  await expect(meeting.locator('.cal-card-cals')).toHaveText('Work');
  await expect(meeting.getByRole('button', { name: 'meet.example.com' })).toBeVisible();
  await chrome.keyboard.press('Tab');
  await chrome.keyboard.press('Tab');
  await chrome.keyboard.press('Tab');
  await expect(meeting.getByRole('button', { name: 'Open in Calendar' })).toBeFocused();
  await chrome.keyboard.press('Enter');
  await expect.poll(opened).toEqual([expect.stringMatching(/^ical:\/\/ekevent\/EV-1\?method=show&options=more$/)]);
  await chrome.keyboard.press('Escape');
  await expect(meeting).toHaveCount(0);
  await expect(onNow).toBeFocused();
  // A task that came again (an old file's) does not join the agenda.
  await expect(calendar().locator('.cal-ev.auto')).toHaveCount(0);
  await expect(calendar().locator('.cal-ev', { hasText: 'Triage the issues' })).toHaveCount(0);
  await sheet.evaluate((node) => (node as Element).remove());
  await close();
});

/** A unit of the free board across and down, in pt. */
/** A column's pitch and a row's in pt, as the grid draws them now. */
const units = (page: Page) =>
  page.evaluate(() => {
    const board = document.querySelector<HTMLElement>('.dash-board')!;
    const columns = Number(document.querySelector<HTMLElement>('.dash')!.dataset['columns']);
    return { columns, u: board.getBoundingClientRect().width / columns, row: parseFloat(getComputedStyle(board).getPropertyValue('--dash-uh')) * 8 };
  });

/**
 * Drags a part's size handle (its bottom right corner) by `dx`, `dy` in pt, as a hand does: past the 4 pt threshold, in
 * steps, once more at the end, then up; the part takes the size nearest the hand (shared/dash-grid.ts). What is under
 * the press is asked first.
 */
async function dragCorner(page: Page, id: string, dx: number, dy: number, mid: () => Promise<void> = () => Promise.resolve()): Promise<void> {
  const from = await page.evaluate((one) => {
    const el = document.querySelector<HTMLElement>(`.dash-board > .wg[data-widget="${one}"]`)!;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    const at = { x: r.right - 5, y: r.bottom - 5 };
    const hit = document.elementFromPoint(at.x, at.y) as HTMLElement | null;
    return { ...at, hit: hit?.dataset['edge'] ?? hit?.className ?? '' };
  }, id);
  expect(from.hit, `the handle of ${id}`).toBe('se');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + Math.sign(dx) * 6, from.y + Math.sign(dy) * 6, { steps: 2 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 10 });
  await page.mouse.move(from.x + dx + Math.sign(dx), from.y + dy + Math.sign(dy));
  await mid();
  await page.mouse.up();
}

test('on the grid the handle sizes each face to the grid’s sizes, and the face is kept: the calendar goes through Week, Next and Agenda with its card open in its box; the to-dos keep a draft, a rename and every row', async () => {
  const profile = profileWith('edges', userDay(), agendaBoard());
  await launch(profile);
  const { chrome } = mozel!;
  await size(1500, 1000);
  await openBoard();
  await chrome.mouse.move(4, 600);
  const u = await units(chrome);
  expect(u.columns).toBe(4);
  const sizeOf = async (id: string) => ((await bridge('dashboard:get')) as { board: { widgets: Array<{ id: string; layout: { size: string } }> } }).board.widgets.find((one) => one.id === id)!.layout.size;
  // Both came over from the old board at Large (2 × 2).
  expect(await sizeOf('w-calendar')).toBe('L');
  expect(await sizeOf('w-todos')).toBe('L');
  const face = calendar().locator('.agf');
  await expect(face).toHaveAttribute('data-view', 'agenda');
  // Each face is one element for as long as its widget is on the board: one drawn anew would not carry this mark.
  for (const one of [face, todos().locator('.agf')]) await one.evaluate((el) => ((el as HTMLElement).dataset['probe'] = 'kept'));
  // The card of the event on now, open.
  await calendar().locator('.cal-ev.now').click();
  const card = calendar().getByRole('dialog', { name: '四半期レビューと来期のロードマップについての打ち合わせ（第二回）' });
  await expect(card).toBeVisible();
  const inBox = async (what: string): Promise<void> => {
    const [inner, outer] = await Promise.all([card.boundingBox(), face.boundingBox()]);
    expect(inner!.y, what).toBeGreaterThanOrEqual(outer!.y - 0.5);
    expect(inner!.y + inner!.height, what).toBeLessThanOrEqual(outer!.y + outer!.height + 0.5);
    expect(inner!.x + inner!.width, what).toBeLessThanOrEqual(outer!.x + outer!.width + 0.5);
  };
  await inBox('agenda');
  // Extra Large (Week), Wide (Next: one row is low), Medium (Next), Large again (Agenda): each by the handle, the card open.
  const steps: Array<[dx: number, dy: number, size: string, view: string]> = [
    [2 * u.u, 0, 'XL', 'week'],
    [0, -1 * u.row, 'W', 'next'],
    [-2 * u.u, 0, 'M', 'next'],
    [0, 1 * u.row, 'L', 'agenda'],
  ];
  for (const [dx, dy, size, view] of steps) {
    // While the size changes under the hand, the page leaves the widget alone (its head is the one it had); the face
    // has chosen its view by itself before the release.
    await calendar().locator('.wh').evaluate((el) => ((el as HTMLElement).dataset['probe'] = 'kept'));
    await dragCorner(chrome, 'w-calendar', dx, dy, async () => {
      await expect(face, `${size}, under the hand`).toHaveAttribute('data-view', view);
      await expect(calendar().locator('.wh')).toHaveAttribute('data-probe', 'kept');
    });
    await expect.poll(() => sizeOf('w-calendar')).toBe(size);
    await expect(face, size).toHaveAttribute('data-view', view);
    await expect(card, view).toBeVisible();
    await inBox(view);
  }
  await expect(face).toHaveAttribute('data-probe', 'kept');
  // The keyboard stayed in the card (a press on the handle takes no focus); Escape closes it and puts the keyboard back on its event.
  await expect(card).toBeFocused();
  await chrome.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(calendar().locator('.cal-ev.now')).toBeFocused();
  // A card whose event a smaller view does not draw as a row (tomorrow's dinner in Next) stays open, in the box; Escape
  // then puts the keyboard on the row the view's cursor is on.
  await calendar().locator('.cal-ev', { hasText: 'Dinner with Aki' }).click();
  const dinner = calendar().getByRole('dialog', { name: 'Dinner with Aki' });
  await expect(dinner).toBeVisible();
  await dragCorner(chrome, 'w-calendar', 0, -1 * u.row);
  await expect.poll(() => sizeOf('w-calendar')).toBe('M');
  await expect(face).toHaveAttribute('data-view', 'next');
  await expect(calendar().locator('.cal-ev', { hasText: 'Dinner with Aki' })).toHaveCount(0);
  await expect(dinner).toBeVisible();
  const [inner, outer] = await Promise.all([dinner.boundingBox(), face.boundingBox()]);
  expect(inner!.y + inner!.height).toBeLessThanOrEqual(outer!.y + outer!.height + 0.5);
  await expect(dinner).toBeFocused();
  await chrome.keyboard.press('Escape');
  await expect(dinner).toHaveCount(0);
  await expect(calendar().locator('.cal-ev[tabindex="0"]')).toHaveCount(1);
  await expect(calendar().locator('.cal-ev[tabindex="0"]')).toBeFocused();
  await dragCorner(chrome, 'w-calendar', 0, 1 * u.row);
  await expect(face).toHaveAttribute('data-view', 'agenda');
  // The to-dos: a rename under way stays under way while the handle sizes the widget (the keyboard too); Escape ends it.
  await todos().locator('.tdf-row', { hasText: 'Renew the passport' }).locator('.tdf-title').dblclick();
  const rename = todos().getByRole('textbox', { name: 'Rename “Renew the passport”' });
  await rename.fill('Renew the pass');
  await dragCorner(chrome, 'w-todos', 2 * u.u, 0);
  await expect.poll(() => sizeOf('w-todos')).toBe('XL');
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue('Renew the pass');
  await chrome.keyboard.press('Escape');
  await expect(todos().locator('.tdf-row .tdf-title', { hasText: 'Renew the passport' })).toHaveCount(1);
  // A draft in the field, then the least size (Medium, one row) and back: the draft, every row, nothing trimmed.
  const field = todos().getByRole('textbox', { name: 'New to-do' });
  await field.fill('Half a thought');
  const rows = await todos().locator('.tdf-row').count();
  expect(rows).toBeGreaterThan(3);
  await dragCorner(chrome, 'w-todos', -2 * u.u, -1 * u.row);
  await expect.poll(() => sizeOf('w-todos')).toBe('M');
  await expect(field).toHaveValue('Half a thought');
  await expect(todos().locator('.tdf-row')).toHaveCount(rows);
  await expect(todos().locator('.wg-rest')).toHaveCount(0);
  // Its rows scroll in its box: the last one can be reached.
  await todos().locator('.tdf-row').last().scrollIntoViewIfNeeded();
  await expect(todos().locator('.tdf-row').last()).toBeInViewport();
  await dragCorner(chrome, 'w-todos', 0, 1 * u.row);
  await expect.poll(() => sizeOf('w-todos')).toBe('L');
  await expect(field).toHaveValue('Half a thought');
  await expect(todos().locator('.agf')).toHaveAttribute('data-probe', 'kept');
  await close();
});

test('every style draws both widgets: Mission’s figures, Morning Paper’s sentences, Star Chart’s dots, Sumi Night’s crests; nothing past a widget’s edge', async () => {
  const profile = profileWith('styles', fakeState({ reminders: 'full', calendars: 'full' }), agendaBoard());
  automation(profile.dir);
  await launch(profile);
  await size(1280, 900);
  await openBoard();
  await expect(todos().locator('.tdf-row')).toHaveCount(5);
  // (The old file's task that came again does not join the agenda.)
  const events = pastToday() ? 4 : 3;
  for (const style of DASH_STYLES) {
    await setStyle(style);
    await expect(todos().locator('.tdf-row'), style).toHaveCount(5);
    await expect(todos().locator('.tdf-add'), style).toBeVisible();
    await expect(calendar().locator('.cal-ev'), style).toHaveCount(events);
    // No row and no field is drawn past the face's side (a row's own 6 pt of room for its hover may), and no face past
    // its widget's foot: a long list scrolls inside its face.
    const outside = await mozel!.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.wg[data-widget="w-todos"] :is(.tdf-row, .tdf-add), .wg[data-widget="w-calendar"] .cal-ev')].filter((el) => el.getBoundingClientRect().right > el.closest('.agf')!.getBoundingClientRect().right + 6.5).length);
    expect(outside, style).toBe(0);
    const below = await mozel!.chrome.evaluate(() => [...document.querySelectorAll<HTMLElement>('.wg .agf')].filter((el) => el.getBoundingClientRect().bottom > el.closest('.wg')!.getBoundingClientRect().bottom + 0.5).length);
    expect(below, style).toBe(0);
    // Packed or not, a to-do's row is at least 28 pt and an event's 26 (Mission packs them most).
    const heights = await mozel!.chrome.evaluate(() => [Math.min(...[...document.querySelectorAll('.tdf-row')].map((el) => el.getBoundingClientRect().height)), Math.min(...[...document.querySelectorAll('.cal-agenda .cal-ev')].map((el) => el.getBoundingClientRect().height))]);
    expect(heights[0], style).toBeGreaterThanOrEqual(28);
    expect(heights[1], style).toBeGreaterThanOrEqual(26);
  }
  await setStyle('mission');
  await expect(todos().locator('.wasof')).toHaveText(/^As of \d{1,2}:\d\d · Every 1 min$/);
  expect(await calendar().locator('.cal-when').first().evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/Menlo|SF Mono|monospace/);
  await setStyle('morning-paper');
  await expect(todos().locator('.ds-lead')).toHaveText('2 due today, 1 overdue');
  await expect(calendar().locator('.ds-lead')).toHaveText(/^Now: Standup, until \d{1,2}:\d\d( [AP]M)?$/);
  await expect(todos().locator('.wsrc')).toHaveText('Source: Reminders, every list');
  await expect(calendar().locator('.wsrc')).toHaveText('Source: Calendar, every calendar');
  await setStyle('star-chart');
  await expect(todos().locator('.wm')).toHaveAttribute('data-level', 'needs-you');
  await expect(calendar().locator('.wm')).toHaveAttribute('data-level', 'look');
  await setStyle('sumi-night');
  await expect(todos().locator('.wm')).toHaveAttribute('data-family', 'todos');
  await expect(calendar().locator('.wm')).toHaveAttribute('data-family', 'calendar');
  await expect(todos().locator('.wm .ds-crest')).toHaveCount(1);
  await setStyle('quiet-desk');
  await close();
});

// ----- the floors: words and marks of both widgets on the glass, read from the window's pixels ---------------------------

type Low = { low: number; which: string; count: number };

/**
 * The lowest contrast of the two widgets' marks (a checkbox's ring and its fill, an agenda row's sign, the overdue sign)
 * against what lies behind each, as e2e/dashboard-styles.spec.ts reads the board's: the marks hidden, the window
 * photographed, the picture laid on each ground, each mark's own colour laid over every pixel of its box.
 */
async function marksOnGlass(page: Page, grounds: readonly string[]): Promise<Low> {
  const marks = await page.evaluate(() => {
    const found: Array<{ name: string; color: string; x: number; y: number; w: number; h: number }> = [];
    const add = (name: string, el: Element, color: string): void => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1 || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return;
      // A mark scrolled out of its list is not in sight: what lies in its rectangle then is something else.
      const list = el.closest('.tdf-scroll, .cal-scroll')?.getBoundingClientRect();
      if (list && (r.top < list.top - 0.5 || r.bottom > list.bottom + 0.5)) return;
      found.push({ name: `${name} (${el.closest('.wg')?.querySelector('.wt')?.textContent ?? ''})`, color, x: r.left, y: r.top, w: r.width, h: r.height });
    };
    for (const el of document.querySelectorAll<HTMLInputElement>('.wg .tdf-box')) add(el.checked ? 'a ticked box' : 'a box’s ring', el, el.checked ? getComputedStyle(el).backgroundColor : getComputedStyle(el).color);
    // An event's mark in the faint ink (a calendar with no colour of its own); a calendar's own colour is the user's,
    // shown as it is, and its name is said in words (the tooltip, the card): not held to the floor.
    for (const el of document.querySelectorAll<HTMLElement>('.wg .cal-mark:not(.auto)')) if (!el.style.getPropertyValue('--mark')) add('an event’s mark', el, getComputedStyle(el).backgroundColor);
    for (const el of document.querySelectorAll('.wg .cal-mark.auto')) add('an automation’s mark', el, getComputedStyle(el).boxShadow.match(/rgba?\([^)]*\)|color\([^)]*\)/)?.[0] ?? 'transparent');
    return found;
  });
  const hide = await page.addStyleTag({ content: '.wg :is(.tdf-box, .cal-mark) { visibility: hidden !important; }' });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = (await page.screenshot()).toString('base64');
  await hide.evaluate((node) => (node as Element).remove());
  return page.evaluate(
    async ([data, list, onto]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const k = img.naturalWidth / innerWidth;
      const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      probe.canvas.width = 1;
      probe.canvas.height = 1;
      const rgba = (css: string): number[] => {
        probe.clearRect(0, 0, 1, 1);
        probe.fillStyle = css;
        probe.fillRect(0, 0, 1, 1);
        const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
        return [r, g, b, a / 255];
      };
      const linear = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      const lum = (r: number, g: number, b: number): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
      const out = { low: 99, which: '', count: list.length };
      for (const ground of onto) {
        context.fillStyle = ground;
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0);
        for (const mark of list) {
          const [r = 0, g = 0, b = 0, a = 1] = rgba(mark.color);
          const x0 = Math.max(0, Math.floor(mark.x * k));
          const y0 = Math.max(0, Math.floor(mark.y * k));
          const w = Math.max(1, Math.min(canvas.width - x0, Math.round(mark.w * k)));
          const h = Math.max(1, Math.min(canvas.height - y0, Math.round(mark.h * k)));
          const pixels = context.getImageData(x0, y0, w, h).data;
          const values: number[] = [];
          for (let i = 0; i < pixels.length; i += 4) {
            const ink = lum(a * r + (1 - a) * pixels[i]!, a * g + (1 - a) * pixels[i + 1]!, a * b + (1 - a) * pixels[i + 2]!);
            const behind = lum(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!);
            values.push((Math.max(ink, behind) + 0.05) / (Math.min(ink, behind) + 0.05));
          }
          values.sort((p, q) => p - q);
          const low = values[Math.floor(values.length / 100)] ?? 99;
          if (low < out.low) {
            out.low = low;
            out.which = `${mark.name}, ${mark.color}, over ${ground}`;
          }
        }
      }
      return out;
    },
    [png, marks, grounds] as const,
  );
}

const COLOURS: Array<[string, string | null]> = [
  ['Default', null],
  ['Cinnamon', '#c46a4a'],
];
// The glass at its least over a desktop nothing has dimmed (where the dashboard's floors are lowest), and at the share
// Mozel starts with over the grounds macOS lays behind a clear window.
const SHARES: Array<[number, (look: 'dark' | 'light') => readonly string[]]> = [
  [THROUGH_MIN, () => ['#ffffff', '#000000']],
  [DEFAULT_MATERIAL.through, (look) => BEHIND_GROUNDS[look]],
];

for (const look of ['dark', 'light'] as const)
  test(`both widgets keep their floors ${look === 'dark' ? 'by night' : 'by day'} in every style: words 4.5 : 1, marks 3 : 1`, async () => {
    test.setTimeout(480_000);
    if (!mozel) {
      const profile = profileWith(`floors-${look}`, fakeState({ reminders: 'full', calendars: 'full' }), agendaBoard());
      automation(profile.dir);
      await launch(profile);
    }
    const { chrome } = mozel!;
    await size(1280, 900);
    await openBoard();
    await expect(todos().locator('.tdf-row')).toHaveCount(5);
    // One ticked (and its fold open), so that a filled box is read too.
    if ((await todos().locator('.tdf-box:checked').count()) === 0) {
      await todos().getByRole('checkbox', { name: 'Read the contract' }).click();
      await expect(todos().getByRole('button', { name: /^1 done$/ })).toBeVisible({ timeout: 8_000 });
      await todos().getByRole('button', { name: /^1 done$/ }).click();
    }
    await expect(todos().locator('.tdf-box:checked')).toHaveCount(1);
    await chrome.mouse.move(2, 600);
    await chrome.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const spaceId = ((await bridge('state:get')) as { activeSpaceId: string }).activeSpaceId;
    await chrome.emulateMedia({ colorScheme: look });
    const readings: Record<string, [number, number]> = {};
    const under: string[] = [];
    for (const [through, groundsOf] of SHARES) {
      await bridge('settings:set', { theme: look, material: { through } });
      await expect.poll(() => chrome.evaluate(() => document.documentElement.style.getPropertyValue('--mat-see'))).toBe(String(through / 100));
      for (const [name, colour] of COLOURS) {
        await bridge('space:colours', { spaceId, colour });
        for (const style of DASH_STYLES) {
          await setStyle(style);
          await chrome.mouse.move(2, 600);
          // The ticked box in sight (a style's lines move the rows), the colours eased in: a word and a box stop changing.
          await todos().locator('.tdf-box:checked').evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
          let last = '';
          await expect.poll(async () => {
            const now = await chrome.evaluate(() => [document.querySelector('.wg[data-widget="w-todos"] .tdf-title'), document.querySelector('.wg .tdf-box')].map((el) => (el ? `${getComputedStyle(el).color} ${getComputedStyle(el).backgroundColor}` : '')).join('|'));
            const same = now === last;
            last = now;
            return same;
          }, { intervals: [300] }).toBe(true);
          const grounds = groundsOf(look);
          const words = await wordsOnGlass(chrome, '.wg[data-widget="w-todos"], .wg[data-widget="w-calendar"]', grounds);
          const marks = await marksOnGlass(chrome, grounds);
          const key = `${through} % · ${name} · ${style}`;
          readings[key] = [Number(words.low.toFixed(2)), Number(marks.low.toFixed(2))];
          if (words.low < 4.5) under.push(`${key}: words ${words.low.toFixed(2)} (${words.which})`);
          if (marks.low < 3) under.push(`${key}: marks ${marks.low.toFixed(2)} (${marks.which})`);
          expect(words.lines, key).toBeGreaterThan(14);
          // (Those scrolled out of their list are not read: a style with more room around the board shows fewer.)
          expect(marks.count, key).toBeGreaterThan(6);
        }
      }
    }
    await bridge('space:colours', { spaceId, colour: null });
    await bridge('settings:set', { material: { through: DEFAULT_MATERIAL.through } });
    await setStyle('quiet-desk');
    console.log(`floors ${look} ${JSON.stringify(readings)}`);
    expect(under, JSON.stringify(readings, null, 1)).toEqual([]);
  });

test('Mozel’s own list and calendar (the way of Windows and Linux, MOZEL_OWN_AGENDA here): add, tick, rename, delete with Undo from a row’s menu, an event of a day and a time from the face; all there after a restart', async () => {
  await close();
  const profile = profileWith('own', fakeState({ reminders: 'not-determined', calendars: 'not-determined' }), agendaBoard());
  automation(profile.dir);
  await launch(profile, { MOZEL_OWN_AGENDA: '1' });
  await size(1280, 900);
  await openBoard();
  // Nothing asks: there is no macOS to ask; the helper is never started.
  await expect(todos().locator('.wg-access')).toHaveCount(0);
  await expect(todos().locator('.tdf-empty')).toHaveText('All done');
  await expect(todos().getByRole('textbox', { name: 'New to-do' })).toBeVisible();
  // One list of its own: no choice of list beside the field.
  await expect(todos().getByRole('combobox', { name: 'List' })).toBeHidden();
  // (An old file's task that came again does not join the agenda: the calendar is empty.)
  await expect(calendar().locator('.cal-ev')).toHaveCount(0);
  const field = todos().getByRole('textbox', { name: 'New to-do' });
  for (const title of ['Pick up the parcel', 'Pay the rent', 'Plan the trip']) {
    await field.fill(title);
    await field.press('Enter');
    await expect(todos().locator('.tdf-row .tdf-title', { hasText: title })).toHaveCount(1);
    await expect(field).toBeFocused();
  }
  await todos().getByRole('checkbox', { name: 'Pay the rent' }).click();
  await expect(todos().getByRole('checkbox', { name: 'Pay the rent' })).toBeChecked();
  // Renamed in place.
  await todos().locator('.tdf-row', { hasText: 'Pick up the parcel' }).locator('.tdf-title').dblclick();
  await todos().getByRole('textbox', { name: 'Rename “Pick up the parcel”' }).fill('Pick up the parcel at noon');
  await mozel!.chrome.keyboard.press('Enter');
  await expect(todos().locator('.tdf-row .tdf-title', { hasText: 'Pick up the parcel at noon' })).toHaveCount(1);
  // Delete from its menu, with Undo for a moment: the keyboard goes to Undo, and Undo puts it back.
  await todos().locator('.tdf-row', { hasText: 'Plan the trip' }).click({ button: 'right' });
  const menu = todos().getByRole('menu', { name: 'Plan the trip' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Rename', 'Delete']);
  await menu.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(todos().locator('.tdf-row .tdf-title', { hasText: 'Plan the trip' })).toHaveCount(0);
  await expect(todos().locator('.wg-undo')).toHaveText(/^Deleted “Plan the trip”\s*Undo$/);
  await expect(todos().locator('.wg-undo').getByRole('button', { name: 'Undo' })).toBeFocused();
  await todos().locator('.wg-undo').getByRole('button', { name: 'Undo' }).click();
  await expect(todos().locator('.tdf-row .tdf-title', { hasText: 'Plan the trip' })).toHaveCount(1);
  // An event of a time tomorrow, and one of the whole of today, from the face's New Event (Return adds; the card stays for the next).
  await calendar().hover();
  await calendar().getByRole('button', { name: 'New Event' }).click();
  const form = calendar().getByRole('form', { name: 'New event' });
  await expect(form.getByRole('textbox', { name: 'Event title' })).toBeFocused();
  await form.getByRole('textbox', { name: 'Event title' }).fill('Dentist');
  await form.getByLabel('Day', { exact: true }).fill(dayString(Date.now() + DAY));
  await form.getByLabel('Time', { exact: true }).fill('10:30');
  await form.getByRole('textbox', { name: 'Event title' }).press('Enter');
  await expect(form.getByRole('textbox', { name: 'Event title' })).toHaveValue('');
  await expect(form.getByRole('textbox', { name: 'Event title' })).toBeFocused();
  await form.getByRole('textbox', { name: 'Event title' }).fill('Holiday');
  await form.getByLabel('Day', { exact: true }).fill(dayString(Date.now()));
  await form.getByRole('checkbox', { name: 'All day' }).check();
  await form.getByRole('button', { name: 'Add Event' }).click();
  await mozel!.chrome.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await expect(calendar().getByRole('button', { name: 'New Event' })).toBeFocused();
  await expect(calendar().locator('.cal-ev .cal-title')).toHaveText(['Holiday', 'Dentist']);
  await expect(calendar().locator('.cal-ev').first().locator('.cal-when')).toHaveText('All day');
  await expect(calendar().locator('.cal-ev', { hasText: 'Dentist' }).locator('.cal-start')).toHaveText(/^10:30( AM)?$/);
  // An event of Mozel's own opens nowhere (there is no Calendar for it): its card offers Delete instead.
  await calendar().locator('.cal-ev', { hasText: 'Dentist' }).click();
  const card = calendar().getByRole('dialog', { name: 'Dentist' });
  await expect(card.getByRole('button', { name: 'Open in Calendar' })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Delete' })).toBeVisible();
  await mozel!.chrome.keyboard.press('Escape');
  // Kept in the profile, with its version, written whole.
  const kept = JSON.parse(readFileSync(path.join(profile.dir, 'agenda.json'), 'utf8')) as { version: number; todos: Array<{ title: string; done: boolean; due: string | null }>; events: Array<{ title: string; day: string; time: string | null }> };
  expect(kept.version).toBe(1);
  expect(kept.todos.map((one) => [one.title, one.done, one.due])).toEqual([['Pick up the parcel at noon', false, dayString(Date.now())], ['Pay the rent', true, dayString(Date.now())], ['Plan the trip', false, dayString(Date.now())]]);
  expect(kept.events.map((one) => [one.title, one.day, one.time])).toEqual([['Dentist', dayString(Date.now() + DAY), '10:30'], ['Holiday', dayString(Date.now()), null]]);
  // The helper was never started.
  expect(asked(profile)).toEqual([]);
  // After a restart: all of it there (what was done today folded under its count).
  await close();
  await launch(profile, { MOZEL_OWN_AGENDA: '1' });
  await openBoard();
  await expect(todos().locator('.tdf-row .tdf-title')).toHaveText(['Pick up the parcel at noon', 'Plan the trip']);
  await todos().getByRole('button', { name: /^1 done$/ }).click();
  await expect(todos().getByRole('checkbox', { name: 'Pay the rent' })).toBeChecked();
  await expect(calendar().locator('.cal-ev .cal-title')).toHaveText(['Holiday', 'Dentist']);
  // A row deleted from its card and left so: gone after a restart too.
  await calendar().locator('.cal-ev', { hasText: 'Holiday' }).click();
  await calendar().getByRole('dialog', { name: 'Holiday' }).getByRole('button', { name: 'Delete' }).click();
  await expect(calendar().locator('.cal-ev .cal-title')).toHaveText(['Dentist']);
  await expect.poll(() => (JSON.parse(readFileSync(path.join(profile.dir, 'agenda.json'), 'utf8')) as { events: unknown[] }).events.length).toBe(1);
  appendFileSync(path.join(base, 'own-done.txt'), 'ok\n');
  await close();
});

test('the calendar and the to-dos are offered Small too: the toolbar has all five, and at Small each face shows what a small box holds', async () => {
  await close();
  const profile = profileWith('small', userDay(), agendaBoard());
  await launch(profile);
  const { chrome } = mozel!;
  await size(1500, 1000);
  await openBoard();
  const sizeOf = async (id: string) => ((await bridge('dashboard:get')) as { board: { widgets: Array<{ id: string; layout: { size: string } }> } }).board.widgets.find((one) => one.id === id)!.layout.size;
  for (const [id, part] of [['w-calendar', calendar()], ['w-todos', todos()]] as const) {
    await part.focus();
    await expect(part.locator('.wg-tool-size')).toHaveCount(5);
    // Smaller by a size each: Large, Medium, Small (Medium is not the end).
    await expect(part).toBeFocused();
    await chrome.keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => sizeOf(id)).toBe('M');
    await chrome.keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => sizeOf(id)).toBe('S');
    // One cell: the face is drawn for it, and nothing stands past its edge.
    await expect(part).toHaveAttribute('data-size', 'S');
    const over = await part.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll<HTMLElement>('.wh, .agf *')].filter((one) => one.getClientRects().length > 0 && getComputedStyle(one).visibility !== 'hidden' && one.getBoundingClientRect().right > box.right + 1).length;
    });
    expect(over, id).toBe(0);
  }
  await expect(calendar().locator('.agf')).toHaveAttribute('data-view', /next|agenda/);
  const shots = process.env['MOZEL_SHOTS'];
  if (shots)
    for (const scheme of ['light', 'dark'] as const) {
      await chrome.emulateMedia({ colorScheme: scheme });
      await bridge('settings:set', { theme: scheme });
      await chrome.mouse.move(4, 600);
      await chrome.waitForTimeout(450);
      await chrome.screenshot({ path: path.join(shots, `agenda-small-${scheme}.png`) });
    }
  // Kept over a restart at Small.
  await close();
  await launch(profile);
  await openBoard();
  expect(await sizeOf('w-calendar')).toBe('S');
  expect(await sizeOf('w-todos')).toBe('S');
});
