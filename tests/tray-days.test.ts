// A project's tray by days, and what it keeps: a tab notes when it landed in a tray; the tray draws its tabs under
// Today, Yesterday and the dates; what the project keeps (its last days, its newest pages) holds, the rest goes to
// History › Archived and comes back from there; the tab in front stays; all of it after a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../src/main/state.ts';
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

test('a file from when a tray had a folder per kind: each day’s kinds become one day, open when either was', () => {
  const kinds: Record<string, string[]> = { '2026-12-02': ['browser', 'board'], '2026-12-01': ['browser', 'board'], '2026-11-30': ['browser'], '2026-11-20': ['browser', 'board'], '2026-11-25': ['browser', 'rest'] };
  const on = (day: string): Set<string> => new Set(kinds[day] ?? []);
  const old = {
    // Pages opened by hand, boards folded by hand: open.
    'browser:2026-11-20': false,
    'board:2026-11-20': true,
    // Both folded by hand: folded.
    'browser:2026-12-02': true,
    'board:2026-12-02': true,
    // The pages folded, the boards left as they came (Yesterday stood open): the day follows its age.
    'browser:2026-12-01': true,
    // One kind that day, folded: folded.
    'browser:2026-11-30': true,
    // The pages folded, a terminal in the tray itself (never folded): the day follows its age.
    'browser:2026-11-25': true,
    // Odd entries: none kept.
    'files:2026-11-29': true,
    'board:2026-11-28': 'yes',
  };
  const merged = trayDayFoldsFrom(old, on);
  assert.deepEqual(merged, { '2026-11-20': false, '2026-12-02': true, '2026-11-30': true });
  // Read again, as the file is written after: the same.
  assert.deepEqual(trayDayFoldsFrom(merged, on), merged);
  // A day kept by its day wins over its kinds' entries.
  assert.deepEqual(trayDayFoldsFrom({ 'browser:2026-11-20': false, '2026-11-20': true }, on), { '2026-11-20': true });
  // Yesterday, left to its age, stands open; as it ages it folds, as the boards' folder would have.
  assert.equal(dayFolded(at(12, 1), now, merged, '2026-12-01'), false);
  assert.equal(dayFolded(at(12, 1), at(12, 4), merged, '2026-12-01'), true);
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
  const page = state.createWebItem('mozel-page://0123456789abcdef0123456789abcdef/report.html', { spaceId: home.id });
  const before = Date.now();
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
