// A project's tray by days, and what it keeps: a tab notes when it landed in a tray; the tray draws its tabs under
// Today, Yesterday and the dates; what the project keeps (its last days, its newest pages) holds, the rest goes to
// History › Archived and comes back from there; the tab in front stays; all of it after a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/main/state.ts';
import type { WebItem } from '../src/shared/ipc.ts';
import { dayFolded, dayKey, dayName, daysAgo, trayDayFoldsFrom, trayDays, trayKeepFrom, trayKeepOf, trayOverflow } from '../src/shared/trays.ts';

const at = (month: number, day: number, hour = 10, year = 2026): number => new Date(year, month - 1, day, hour).getTime();
const now = at(12, 2, 15);

test('a day is the calendar’s where the Mac is: Today, Yesterday, the weekday in the last week, then the date', () => {
  assert.equal(dayKey(at(12, 2, 0)), '2026-12-02');
  assert.equal(daysAgo(at(12, 2, 0), now), 0);
  assert.equal(daysAgo(at(12, 1, 23), now), 1, 'an hour before midnight is yesterday');
  assert.equal(daysAgo(at(11, 25), now), 7);
  assert.equal(dayName(at(12, 2, 1), now), 'Today');
  assert.equal(dayName(at(12, 1), now), 'Yesterday');
  assert.equal(dayName(at(11, 29), now), 'Sun, Nov 29');
  assert.equal(dayName(at(11, 20), now), 'Nov 20');
  assert.equal(dayName(at(12, 30, 10, 2025), now), 'Dec 30, 2025');
  // Today and Yesterday stand open and older days folded, until a day is folded or opened by hand.
  assert.equal(dayFolded(at(12, 2), now, undefined, '2026-12-02'), false);
  assert.equal(dayFolded(at(12, 1), now, undefined, '2026-12-01'), false);
  assert.equal(dayFolded(at(11, 30), now, undefined, '2026-11-30'), true);
  assert.equal(dayFolded(at(11, 30), now, { '2026-11-30': false }, '2026-11-30'), false);
  assert.equal(dayFolded(at(12, 2), now, { '2026-12-02': true }, '2026-12-02'), true);
});

test('a tray’s tabs stand under their days, the newest day first, each day’s tabs in the list’s order', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const days = trayDays(items, { a: at(11, 30), b: at(12, 2, 9), c: at(11, 30, 18) }, { d: at(12, 1) }, now);
  assert.deepEqual(days.map((day) => [day.key, day.items.map((item) => item.id)]), [
    ['2026-12-02', ['b']],
    ['2026-12-01', ['d']],
    ['2026-11-30', ['a', 'c']],
  ]);
  // No time at all: today.
  assert.equal(trayDays([{ id: 'x' }], undefined, {}, now)[0]!.key, '2026-12-02');
});

test('a page opened again lands anew: under today, its tray’s newest; the tab of the space used last is the one found', async () => {
  const state = AppState.createDefault();
  const tray = state.trayFor('/work/atlas', 'atlas', state.getActiveSpace().id);
  const [old, twin, loose] = ['https://a.example/#1', 'https://a.example/#2', 'https://b.example/'].map((url) => state.createWebItem(url, { background: true }));
  for (const item of [old!, twin!]) state.addToGroup(item.id, tray.id);
  const landed = (id: string) => state.trayPages(tray.id).find((page) => page.id === id)!.at;
  const shown = (address: string) => state.webTabShowing((url) => url.startsWith(address))?.id;
  await new Promise((resolve) => setTimeout(resolve, 5)); // not in the millisecond both were made in
  state.activateItem(twin!.id);
  assert.equal(shown('https://a.example/'), twin!.id, 'two show it: the one used last');
  assert.equal(shown('https://b.example/'), loose!.id);
  assert.equal(shown('https://c.example/'), undefined);
  state.getActiveSpace().groups.find((group) => group.id === tray.id)!.landed![old!.id] = at(11, 20);
  assert.equal(landed(old!.id), at(11, 20));
  state.landAgain(old!.id);
  assert.ok(Date.now() - landed(old!.id) < 60_000);
  // Outside a tray there is nothing to note.
  state.landAgain(loose!.id);
  assert.equal(state.trayPages(tray.id).length, 2);
});

test('a tray’s folded days read from a file: days with a yes or no, nothing else; a day left alone follows its age', () => {
  const kept = trayDayFoldsFrom({ '2026-11-20': false, '2026-12-02': true, 'files:2026-11-29': true, '2026-11-28': 'yes' });
  assert.deepEqual(kept, { '2026-11-20': false, '2026-12-02': true });
  // Yesterday stands open; as it ages it folds.
  assert.equal(dayFolded(at(12, 1), now, kept, '2026-12-01'), false);
  assert.equal(dayFolded(at(12, 1), at(12, 4), kept, '2026-12-01'), true);
});

test('what a project keeps is read strictly: whole counts in range, one entry a project, none that limits nothing', () => {
  const kept = trayKeepFrom([
    { root: '/work/atlas', days: 2, items: 3 },
    { root: '/work/beacon', days: null, items: 0 },
    { root: 'relative', days: 1, items: null },
    { root: '/work/cove', days: 2.5, items: 9999 },
    { root: '/work/atlas', days: 7, items: null },
    'nonsense',
  ]);
  assert.deepEqual(kept, [{ root: '/work/atlas', days: 7, items: null }]);
  assert.deepEqual(trayKeepOf(kept, '/work/atlas'), { root: '/work/atlas', days: 7, items: null });
  assert.equal(trayKeepOf(kept, '/work/beacon'), null);
  assert.deepEqual(trayKeepFrom('not a list'), []);
});

test('the pages past the last days or the newest pages go; the tab in front stays and still counts among the newest', () => {
  const pages = [
    { id: 'today-1', at: at(12, 2, 9), held: false },
    { id: 'today-2', at: at(12, 2, 11), held: false },
    { id: 'yesterday', at: at(12, 1), held: false },
    { id: 'old', at: at(11, 28), held: false },
    { id: 'old-front', at: at(11, 27), held: true },
  ];
  assert.deepEqual(trayOverflow(pages, { days: 2, items: null }, now).sort(), ['old']);
  assert.deepEqual(trayOverflow(pages, { days: null, items: 2 }, now).sort(), ['old', 'yesterday']);
  assert.deepEqual(trayOverflow(pages, { days: 1, items: 1 }, now).sort(), ['old', 'today-1', 'yesterday']);
  assert.deepEqual(trayOverflow(pages, { days: null, items: null }, now), []);
});

test('a tab notes when it landed in a tray; the tray keeps it over a restart; one that left is forgotten', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const tray = state.trayFor('/work/atlas', 'atlas', home.id);
  const before = Date.now();
  const page = state.createWebItem('mozel-page://0123456789abcdef0123456789abcdef/report.html', { spaceId: home.id });
  state.addToGroup(page.id, tray.id);
  const landed = state.snapshot().spaces[0]!.groups.find((group) => group.id === tray.id)!.landed!;
  assert.ok(landed[page.id]! >= before && landed[page.id]! <= Date.now());
  // Added again to the same tray: the time stays.
  state.addToGroup(page.id, tray.id);
  assert.equal(state.snapshot().spaces[0]!.groups.find((group) => group.id === tray.id)!.landed![page.id], landed[page.id]);
  state.foldTrayDay(tray.id, '2026-11-30', false);
  state.foldTrayDay(tray.id, 'nonsense', true);
  const restored = AppState.fromPersisted(JSON.parse(JSON.stringify(state.serialize())))!;
  const again = restored.snapshot().spaces[0]!.groups.find((group) => group.id === tray.id)!;
  assert.equal(again.landed![page.id], landed[page.id]);
  assert.deepEqual(again.dayFolds, { '2026-11-30': false });
  // Out of the tray: forgotten.
  restored.removeFromGroup(page.id);
  assert.deepEqual(restored.snapshot().spaces[0]!.groups.find((group) => group.id === tray.id)!.landed, {});
  // A file with odd values keeps none of them.
  const saved = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<{ groups: Array<Record<string, unknown>> }> };
  const group = saved.spaces[0]!.groups.find((one) => one['id'] === tray.id)!;
  group['landed'] = { [page.id]: 'yesterday', other: -5 };
  group['dayFolds'] = { '2026-11-30': 'yes', 'browser:2026-11-30': 'no', '../../etc': true };
  const odd = AppState.fromPersisted(saved)!;
  const oddGroup = odd.snapshot().spaces[0]!.groups.find((one) => one.id === tray.id)!;
  assert.deepEqual(oddGroup.dayFolds, {});
  // The page's time, unreadable, counts from when it was last in front (here: now).
  assert.ok(oddGroup.landed![page.id]! >= before);
});

test('when a private space’s page landed in a tray is not written to disk, as the page is not', () => {
  const state = AppState.createDefault();
  const priv = state.createSpace('Private', true);
  const tray = state.trayFor('/work/atlas', 'atlas');
  const page = state.createWebItem('https://a.example').id;
  const board = state.createBoardItem({ path: '/work/atlas/plan.board' }).id;
  for (const id of [page, board]) state.addToGroup(id, tray.id);
  const saved = state.serialize().spaces.find((space) => space.id === priv.id)!;
  assert.deepEqual([Object.keys(saved.groupOf), Object.keys(saved.groups[0]!.landed!)], [[board], [board]]);
});

test('a tray’s pages past what its project keeps go to History › Archived and come back from there; the tab in front stays', () => {
  const state = AppState.createDefault();
  const home = state.getActiveSpace();
  const tray = state.trayFor('/work/atlas', 'atlas', home.id);
  const pages = ['one', 'two', 'three', 'four'].map((name) => {
    const page = state.createWebItem(`https://${name}.example/`, { spaceId: home.id });
    state.addToGroup(page.id, tray.id);
    return page;
  });
  const board = state.createBoardItem({ path: '/notes/2026-12-02.board' }, { spaceId: home.id });
  state.addToGroup(board.id, tray.id);
  state.activateItem(pages[0]!.id);
  const listed = state.trayPages(tray.id);
  assert.deepEqual(listed.map((one) => one.id), pages.map((page) => page.id), 'pages only: the board is not one');
  assert.deepEqual(listed.map((one) => one.held), [true, false, false, false], 'the tab in front stays');
  // So does a page something goes on in: it plays, it stands in its own window, an agent works in it.
  for (const use of [{ audible: true }, { poppedOut: true }, { agent: { threadId: 't', lent: true } }] satisfies Partial<WebItem>[]) {
    state.updateItem<WebItem>(pages[1]!.id, use);
    assert.deepEqual(state.trayPages(tray.id).map((one) => one.held), [true, true, false, false], JSON.stringify(use));
    state.updateItem<WebItem>(pages[1]!.id, { audible: false, poppedOut: false, agent: null });
  }
  // Keep the newest one: the three others are older; the one in front stays all the same.
  const stamped = listed.map((one, index) => ({ ...one, at: 1_000 + index }));
  const gone = state.archivePages(trayOverflow(stamped, { days: null, items: 1 }, Date.now()));
  assert.deepEqual(gone.map((tab) => tab.url).sort(), ['https://three.example/', 'https://two.example/']);
  assert.deepEqual(state.groupItemIds(tray.id), [pages[0]!.id, pages[3]!.id, board.id]);
  assert.equal(state.listArchived().length, 2);
  // History brings one back, as a page of its own.
  const back = state.restoreArchived(state.listArchived()[0]!.id);
  assert.ok(back && state.getItem(back.id));
  // Never the tab in front.
  state.activateItem(pages[0]!.id);
  assert.deepEqual(state.archivePages([pages[0]!.id]), []);
  assert.ok(state.getItem(pages[0]!.id));
});

test('a tab let go between a tray’s rows landed there now, as one let go on its head; carried within the tray, it keeps its day', () => {
  const made = AppState.createDefault();
  const spaceId = made.getActiveSpace().id;
  const [fresh, dropped, left, right] = ['fresh', 'dropped', 'left', 'right'].map((name) => made.createWebItem(`https://${name}.example/`).id) as [string, string, string, string];
  const trayId = made.trayFor('/work/atlas', 'atlas', spaceId).id;
  made.addToGroup(fresh, trayId);
  const splitId = made.createSplitFromTree({ kind: 'split', id: 'n', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: left }, b: { kind: 'leaf', value: right } }, 'Pair')!.id;
  // They were last in front days ago.
  const saved = JSON.parse(JSON.stringify(made.serialize())) as { lastActive: Record<string, number> };
  const longAgo = Date.now() - 5 * 86_400_000;
  for (const id of [dropped, left, right]) saved.lastActive[id] = longAgo;
  const state = AppState.fromPersisted(saved)!;
  const today = dayKey(Date.now());
  const days = (): Record<string, string> => {
    const tray = state.snapshot().spaces[0]!.groups.find((group) => group.id === trayId)!;
    return Object.fromEntries(Object.entries(tray.landed ?? {}).map(([id, when]) => [id, dayKey(when)]));
  };
  assert.equal(state.dropMember('item', dropped, fresh, true, trayId, false), true);
  assert.equal(state.dropMember('split', splitId, fresh, true, trayId, false), true);
  assert.deepEqual(days(), { [fresh]: today, [dropped]: today, [splitId]: today });
  // Moved among the tray's rows on another day, it stays under the day it landed.
  const later = JSON.parse(JSON.stringify(state.serialize())) as { spaces: Array<{ groups: Array<{ id: string; landed?: Record<string, number> }> }> };
  later.spaces[0]!.groups.find((group) => group.id === trayId)!.landed![dropped] = longAgo;
  const next = AppState.fromPersisted(later)!;
  next.dropMember('item', dropped, fresh, false, trayId, false);
  assert.equal(next.snapshot().spaces[0]!.groups.find((group) => group.id === trayId)!.landed![dropped], longAgo);
});
