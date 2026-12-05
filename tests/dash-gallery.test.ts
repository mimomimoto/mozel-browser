// The dashboard's gallery (shared/dash-gallery.ts, main/dashboard.ts): Mozel's presets are whole (every catalogue
// widget passes the spec, every dashboard preset makes a board that passes, each part at a size it is offered);
// applying one replaces the board and keeps the board before as "Your last board", which applying puts back (Undo and
// Redo); the user's own board and widget are kept and put on again; Mozel's presets are hidden and shown again, the
// user's own deleted and put back; the gallery read from disk is made whole; the pace a test asks for is kept.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Dashboard, type Reader } from '../src/main/dashboard.ts';
import { BOARD_PRESETS, boardOfPreset, CATALOG, checkGallery, galleryView, LAST_BOARD } from '../src/shared/dash-gallery.ts';
import { BUILT_IN, checkBoard, checkWidget, defaultBoard, LAUNCHER_ID, SIZES_OF, type DashboardView, type Size, type Source } from '../src/shared/widgets.ts';
import { pack, spanIn } from '../src/shared/dash-grid.ts';

const T0 = new Date(2026, 10, 27, 9, 0).getTime();

function harness(options: { file?: unknown; pace?: number } = {}) {
  let now = T0;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let ids = 0;
  const files = new Map<string, string>();
  if (options.file !== undefined) files.set('/p/dashboard.json', JSON.stringify(options.file));
  const reads: Array<{ at: number; source: Source }> = [];
  const views: DashboardView[] = [];
  const read: Reader = (source) => {
    reads.push({ at: now, source });
    return Promise.resolve({ read: { rows: [] } });
  };
  const dashboard = new Dashboard({
    file: '/p/dashboard.json',
    cacheFile: '/p/dashboard-cache.json',
    read,
    projects: () => [],
    allProjects: () => [],
    changed: (view) => views.push(view),
    ...(options.pace ? { pace: options.pace } : {}),
    now: () => now,
    timers: {
      set: (fn, ms) => {
        ids += 1;
        timers.push({ at: now + ms, fn, id: ids });
        return ids;
      },
      clear: (id) => {
        const at = timers.findIndex((timer) => timer.id === id);
        if (at !== -1) timers.splice(at, 1);
      },
    },
    io: {
      read: (file) => Promise.resolve(files.get(file) ?? null),
      write: (file, text) => {
        files.set(file, text);
        return Promise.resolve();
      },
      writeSync: (file, text) => void files.set(file, text),
      moveAside: () => Promise.resolve(),
    },
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const advance = async (ms: number): Promise<void> => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      now = Math.max(now, next.at);
      next.fn();
      await settle();
    }
    now = end;
    await settle();
  };
  const saved = (): { board: { order: string[]; widgets: Array<{ id: string }> }; gallery: { hidden: string[]; boards: Array<{ id: string; name: string }>; widgets: Array<{ id: string; name: string }> } } => JSON.parse(files.get('/p/dashboard.json')!) as ReturnType<typeof saved>;
  return { dashboard, reads, views, files, saved, advance, settle, last: () => views.at(-1)! };
}

test('every ready-made widget passes the spec; every dashboard preset makes a board that passes, each part at a size it is offered', () => {
  for (const entry of CATALOG) {
    const checked = checkWidget(entry.spec);
    assert.ok(checked.ok, `${entry.id}: ${JSON.stringify(checked)}`);
    assert.equal(entry.own, BUILT_IN.some((spec) => spec.id === entry.id), entry.id);
  }
  assert.deepEqual(BOARD_PRESETS.map((one) => one.name), ['Developer', 'Morning Briefing', 'Investor', 'Daily Life', 'Writer & Research', 'Agent Pilot', 'Calm']);
  let n = 0;
  for (const preset of BOARD_PRESETS) {
    for (const part of preset.parts) if (part.entry !== LAUNCHER_ID) assert.ok(CATALOG.some((entry) => entry.id === part.entry), `${preset.id}: ${part.entry}`);
    const board = boardOfPreset(preset, () => `w-u-${String((n += 1)).padStart(8, '0')}`);
    const checked = checkBoard(board);
    assert.ok(checked.ok, `${preset.id}: ${JSON.stringify(checked)}`);
    // Nothing was changed by the check: every part stands at the size the preset gave it.
    if (checked.ok) for (const spec of checked.value.widgets) assert.ok(SIZES_OF[spec.view.form].includes(spec.layout.size), `${preset.id}: ${spec.id}`);
    assert.equal(board.order.filter((id) => id === LAUNCHER_ID).length, 1);
    assert.equal(board.order.length, preset.parts.length);
    // Dense: on a board of four columns (Mozel's usual width) and of two, the parts leave no cell empty.
    const sizeOf = (id: string): Size => (id === LAUNCHER_ID ? board.launcher.size : board.widgets.find((one) => one.id === id)!.layout.size);
    for (const columns of [4, 2]) {
      const cells = Object.values(pack(board.order, (id) => spanIn(sizeOf(id), columns), columns));
      const rows = Math.max(...cells.map((cell) => cell.row + cell.rows));
      assert.equal(cells.reduce((sum, cell) => sum + cell.cols * cell.rows, 0), rows * columns, `${preset.id} at ${columns} columns`);
    }
  }
  // Richer than the first ones: every preset but Calm holds six parts or more.
  for (const preset of BOARD_PRESETS) if (preset.id !== 'p-calm') assert.ok(preset.parts.length >= 6, preset.id);
  // Mozel's own keep their ids; the rest are made anew.
  const investor = boardOfPreset(BOARD_PRESETS.find((one) => one.id === 'p-investor')!, () => 'w-u-aaaaaaaa');
  assert.ok(investor.order.includes('w-calendar'));
  assert.deepEqual(investor.widgets.find((spec) => spec.sources[0]?.kind === 'quotes')?.id, 'w-u-aaaaaaaa');
});

test('a dashboard preset in place of the board; the board before is “Your last board” on disk; applying it puts it back, and again', async () => {
  const h = harness();
  await h.dashboard.load();
  h.dashboard.start();
  const before = structuredClone(h.last().board.order);
  assert.deepEqual(h.dashboard.apply('p-investor'), { name: 'Investor' });
  const investor = h.last().board;
  assert.ok(investor.widgets.some((spec) => spec.sources[0]?.kind === 'quotes'));
  assert.deepEqual(h.saved().board.order, investor.order);
  const last = h.saved().gallery.boards.find((one) => one.id === LAST_BOARD)!;
  assert.equal(last.name, 'Before “Investor”');
  assert.deepEqual((last as unknown as { board: { order: string[] } }).board.order, before);
  // Undo: the board before, as it was; the Investor board becomes the last one.
  assert.deepEqual(h.dashboard.apply(LAST_BOARD), { name: 'Your last board' });
  assert.deepEqual(h.last().board.order, before);
  assert.deepEqual((h.saved().gallery.boards.find((one) => one.id === LAST_BOARD) as unknown as { board: { order: string[] } }).board.order, investor.order);
  assert.equal(h.saved().gallery.boards.find((one) => one.id === LAST_BOARD)!.name, 'Before you put back “Investor”');
  // Redo: the same press.
  h.dashboard.apply(LAST_BOARD);
  assert.deepEqual(h.last().board.order, investor.order);
  // Only one last board is kept; an unknown id is refused.
  assert.equal(h.saved().gallery.boards.filter((one) => one.id === LAST_BOARD).length, 1);
  assert.throws(() => h.dashboard.apply('p-nothing'), /no such dashboard/);
  // The gallery's view: Mozel's six, then the last board; the Investor's ticker a card that asks for its symbols.
  const view = h.last().gallery!;
  assert.deepEqual(view.boards.map((one) => one.id), [...BOARD_PRESETS.map((one) => one.id), LAST_BOARD]);
  assert.equal(view.widgets.find((one) => one.id === 't-stocks')!.stocks, true);
  assert.equal(view.widgets.find((one) => one.id === 'w-calendar')!.onBoard, true);
});

test('the user’s own: a board kept under a name and applied again; a widget kept and put on anew; both survive a restart', async () => {
  const h = harness();
  await h.dashboard.load();
  h.dashboard.start();
  const id = h.dashboard.addEntry('t-stocks', { symbols: ['7203.JP', 'AAPL'], every: '6h', title: 'Mine' });
  const stocks = h.last().board.widgets.find((spec) => spec.id === id)!;
  assert.match(id, /^w-u-[a-z0-9]{8}$/);
  assert.deepEqual([stocks.title, stocks.sources[0], stocks.refresh.every], ['Mine', { id: 'q', kind: 'quotes', symbols: ['7203.JP', 'AAPL'] }, '6h']);
  // The pace is kept to the AI's floor (15 minutes); not a ticker: no symbols.
  const fast = h.dashboard.addEntry('t-stocks', { every: '1m' });
  assert.equal(h.last().board.widgets.find((spec) => spec.id === fast)!.refresh.every, '15m');
  assert.throws(() => h.dashboard.addEntry('t-focus', { symbols: ['AAPL'] }), /Only a ticker/);
  assert.throws(() => h.dashboard.addEntry('w-prs'), /on the board already/);
  const board = h.dashboard.saveBoardAs('  My   desk  ');
  const widget = h.dashboard.saveWidget(id);
  assert.match(board, /^d-u-[a-z0-9]{8}$/);
  assert.match(widget, /^c-u-[a-z0-9]{8}$/);
  assert.deepEqual(h.saved().gallery.boards.map((one) => one.name), ['My desk']);
  assert.deepEqual(h.saved().gallery.widgets.map((one) => one.name), ['Mine']);
  const again = h.dashboard.addEntry(widget);
  assert.notEqual(again, id);
  assert.deepEqual(h.last().board.widgets.find((spec) => spec.id === again)!.sources, stocks.sources);
  const order = h.last().board.order.filter((one) => one !== again);
  h.dashboard.apply('p-calm');
  h.dashboard.apply(board);
  assert.deepEqual(h.last().board.order, order);
  // A restart reads the gallery back.
  const next = harness({ file: JSON.parse(h.files.get('/p/dashboard.json')!) });
  await next.dashboard.load();
  next.dashboard.start();
  assert.deepEqual(next.last().gallery!.boards.filter((one) => one.mine).map((one) => one.name), ['My desk', 'Before “My desk”']);
  assert.deepEqual(next.last().gallery!.widgets.filter((one) => one.mine).map((one) => [one.name, one.line]), [['Mine', '7203.JP, AAPL · by your AI']]);
});

test('Mozel’s presets are hidden and shown again (never deleted); the user’s own are deleted and put back by Undo', async () => {
  const h = harness();
  await h.dashboard.load();
  h.dashboard.start();
  h.dashboard.removeEntry('p-developer');
  h.dashboard.removeEntry('t-stocks');
  assert.deepEqual(h.saved().gallery.hidden, ['p-developer', 't-stocks']);
  assert.equal(h.last().gallery!.boards.find((one) => one.id === 'p-developer')!.hidden, true);
  h.dashboard.restoreEntry('p-developer');
  assert.deepEqual(h.saved().gallery.hidden, ['t-stocks']);
  h.dashboard.showHidden();
  assert.deepEqual(h.saved().gallery.hidden, []);
  const mine = h.dashboard.saveBoardAs('Mine');
  h.dashboard.removeEntry(mine);
  assert.deepEqual(h.saved().gallery.boards, []);
  assert.throws(() => h.dashboard.apply(mine), /no such dashboard/);
  h.dashboard.restoreEntry(mine);
  assert.deepEqual(h.saved().gallery.boards.map((one) => one.id), [mine]);
  assert.throws(() => h.dashboard.restoreEntry('p-calm'), /nothing of that preset/);
  assert.throws(() => h.dashboard.removeEntry('c-u-zzzzzzzz'), /no such preset/);
});

test('a gallery read from disk is made whole: unknown hidden ids, entries of another form and specs that do not pass are left out', () => {
  const good = { id: 'c-u-abcdefgh', name: ' A\u0007 name ', at: 1, spec: CATALOG.find((one) => one.id === 't-focus')!.spec };
  const gallery = checkGallery({
    hidden: ['p-calm', 'p-calm', 'x-evil', 7],
    boards: [{ id: 'd-u-abcdefgh', name: 'Desk', at: 2, board: defaultBoard() }, { id: 'd-u-bad', name: 'x', at: 2, board: defaultBoard() }, { id: 'd-u-zzzzzzzz', name: 'x', at: 3, board: { spec: 'mozel.dashboard/9' } }],
    widgets: [good, { ...good, id: 'c-u-12345678', spec: { ...good.spec, sources: [{ id: 'x', kind: 'shell', command: 'ls' }] } }, { ...good, id: 'w-u-abcdefgh' }],
  });
  assert.deepEqual(gallery.hidden, ['p-calm']);
  assert.deepEqual(gallery.boards.map((one) => one.id), ['d-u-abcdefgh']);
  assert.deepEqual(gallery.widgets.map((one) => [one.id, one.name]), [['c-u-abcdefgh', 'A name']]);
  assert.deepEqual(checkGallery('nonsense'), { hidden: [], boards: [], widgets: [] });
  assert.equal(galleryView(gallery, defaultBoard()).widgets.find((one) => one.id === 'w-prs')!.onBoard, true);
});

test('a refresh pace is kept: a ticker at 15 min is read every 15 min while in sight, a test’s pace makes it seconds', async () => {
  const board = { ...defaultBoard(), order: ['launcher', 'w-u-aaaaaaaa'], widgets: [{ ...CATALOG.find((one) => one.id === 't-stocks')!.spec, id: 'w-u-aaaaaaaa', refresh: { every: '15m', on: ['open', 'schedule'], while: 'in-sight' } }] };
  const h = harness({ file: { board, approvals: { 'ai:dashboard': { at: 1 } } } });
  await h.dashboard.load();
  h.dashboard.start();
  h.dashboard.setVisible('w', true);
  await h.advance(1);
  assert.equal(h.reads.length, 1);
  await h.advance(899_000);
  assert.equal(h.reads.length, 1);
  await h.advance(2_000);
  assert.equal(h.reads.length, 2);
  // Out of sight: nothing is read.
  h.dashboard.setVisible('w', false);
  await h.advance(3_600_000);
  assert.equal(h.reads.length, 2);
  const fast = harness({ file: { board, approvals: { 'ai:dashboard': { at: 1 } } }, pace: 60 });
  await fast.dashboard.load();
  fast.dashboard.start();
  fast.dashboard.setVisible('w', true);
  await fast.advance(1);
  await fast.advance(15_000);
  // 15 min at a pace of 60 is 15 s: the first read and one more (a read is at least a second after the last).
  assert.equal(fast.reads.length, 2);
  // Not allowed yet: asked on its face, nothing read. A board of an earlier build (the removed direct source, and its
  // host allowed) is read as the AI's: what it allowed then counts for nothing, and the AI is asked for first.
  const old = { ...board, widgets: [{ ...board.widgets[0]!, sources: [{ id: 'q', kind: 'quotes', symbols: ['AAPL'], via: 'direct' }], refresh: { every: '5m', on: ['open', 'schedule'], while: 'in-sight' } }] };
  const ask = harness({ file: { board: old, approvals: { 'host:stooq.com': { at: 1 } } } });
  await ask.dashboard.load();
  ask.dashboard.start();
  ask.dashboard.setVisible('w', true);
  await ask.advance(60_000);
  assert.equal(ask.reads.length, 0);
  assert.equal(ask.last().states['w-u-aaaaaaaa']!.ask!.key, 'ai:dashboard');
  assert.deepEqual(ask.last().board.widgets[0]!.sources, [{ id: 'q', kind: 'quotes', symbols: ['AAPL'] }]);
});
