// The dashboard's timer (main/dashboard.ts): only while Mozel is open and awake; Mozel's own values only in sight; a
// program or a feed only once allowed, then in the background at its interval (never under its floor); what fell due
// while Mozel was closed or the Mac slept read once, in the first minute; nothing after a quit; two widgets that read the
// same thing given one read; every read of a program and every fetch in the Activity; the board kept.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Dashboard, type DashboardDeps, type ReadOutcome, type Reader } from '../src/main/dashboard.ts';
import { BUILT_IN, defaultBoard, type DashboardView, type Source, type WidgetSpec } from '../src/shared/widgets.ts';
import { pack, readingOrder, spanIn, spotsOf } from '../src/shared/dash-grid.ts';

const T0 = new Date(2026, 10, 21, 9, 0).getTime();

/** A clock and timers the test moves by hand, files in memory, and a reader that counts what it is asked. */
function harness(options: { board?: unknown; cache?: unknown; fail?: (source: Source) => string | null; make?: DashboardDeps['make'] } = {}) {
  let now = T0;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let ids = 0;
  const files = new Map<string, string>();
  if (options.board !== undefined) files.set('/p/dashboard.json', JSON.stringify(options.board));
  if (options.cache !== undefined) files.set('/p/dashboard-cache.json', JSON.stringify(options.cache));
  const reads: string[] = [];
  const views: DashboardView[] = [];
  const read: Reader = (source) => {
    reads.push(source.kind === 'program' ? `${source.program} ${source.read}` : source.kind === 'web' ? 'web' : source.kind);
    const failed = options.fail?.(source) ?? null;
    if (failed) return Promise.reject(Object.assign(new Error(failed), { activity: [{ kind: 'read', what: 'gh pr list · mozel', ms: 3, bytes: 0, ok: false, note: failed }] }));
    const outcome: ReadOutcome = { read: { rows: [] } };
    if (source.kind === 'program') outcome.activity = [{ kind: 'read', what: `gh ${source.read}`, ms: 4, bytes: 10, ok: true, note: '' }];
    if (source.kind === 'web') outcome.activity = [{ kind: 'fetch', what: 'www.cisa.gov', ms: 5, bytes: 20, ok: true, note: '' }];
    return Promise.resolve(outcome);
  };
  const dashboard = new Dashboard({
    file: '/p/dashboard.json',
    cacheFile: '/p/dashboard-cache.json',
    read,
    projects: () => [{ name: 'mozel', folder: '/p/mozel' }],
    allProjects: () => [],
    changed: (view) => views.push(view),
    ...(options.make ? { make: options.make } : {}),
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
      moveAside: (file) => {
        files.set(`${file}.unread`, files.get(file) ?? '');
        files.delete(file);
        return Promise.resolve();
      },
    },
  });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  /** Moves the clock, firing each timer at its time, and lets the reads it begins end. */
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
  return { dashboard, reads, views, files, advance, settle, setNow: (at: number) => void (now = at), last: () => views.at(-1)! };
}

const only = (...ids: string[]) => ({ ...defaultBoard(), widgets: BUILT_IN.filter((spec) => ids.includes(spec.id)) });

test('Mozel’s own values are measured only while a window shows the dashboard, at their interval', async () => {
  const h = harness({ board: { board: only('w-memory') } });
  await h.dashboard.load();
  h.dashboard.start();
  await h.advance(60_000);
  assert.deepEqual(h.reads, []);
  h.dashboard.setVisible('window-1', true);
  await h.advance(1);
  assert.deepEqual(h.reads, ['mozel.metrics']);
  await h.advance(10_000);
  assert.equal(h.reads.length, 2);
  h.dashboard.setVisible('window-1', false);
  await h.advance(120_000);
  assert.equal(h.reads.length, 2);
});

test('a program waits for its approval, asked once for gh: both widgets that read with gh go at once, then at their intervals', async () => {
  const h = harness({ board: { board: only('w-prs', 'w-advisories') } });
  await h.dashboard.load();
  h.dashboard.start();
  await h.advance(60_000);
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.last().states['w-prs']!.ask, { key: 'program:gh', says: 'Read with gh, as your account, at most every 15 min while Mozel is open' });
  assert.equal(h.last().states['w-advisories']!.ask?.key, 'program:gh');
  h.dashboard.approve('program:gh');
  await h.settle();
  assert.deepEqual(h.reads.sort(), ['gh advisories', 'gh prs.of-projects', 'local.files']);
  assert.equal(h.last().states['w-prs']!.ask, null);
  assert.deepEqual(h.last().approved, ['program:gh']);
  // Kept with the board: a restart does not ask again.
  assert.match(h.files.get('/p/dashboard.json')!, /"program:gh"/);
  // In the background (out of sight): the pull requests every 15 minutes, the advisories every hour.
  h.reads.length = 0;
  await h.advance(60 * 60_000);
  assert.equal(h.reads.filter((one) => one === 'gh prs.of-projects').length, 4);
  assert.equal(h.reads.filter((one) => one === 'gh advisories').length, 1);
  assert.throws(() => h.dashboard.approve('host:evil.example'), /No widget asks/);
});

test('floors: an interval faster than a program may be read is raised to 5 minutes, and said on the back', async () => {
  const h = harness({ board: { board: only('w-prs'), approvals: { 'program:gh': { at: T0 } } } });
  await h.dashboard.load();
  h.dashboard.start();
  await h.advance(1_000);
  h.dashboard.setRefresh('w-prs', 'live');
  assert.equal(h.last().board.widgets[0]!.refresh.every, '5m');
  assert.deepEqual(h.last().states['w-prs']!.notes, ['raised to 5 min, the most often its sources may be read']);
  h.reads.length = 0;
  await h.advance(15 * 60_000);
  assert.equal(h.reads.length, 3);
  h.dashboard.setRefresh('w-prs', 'manual');
  h.reads.length = 0;
  await h.advance(60 * 60_000);
  assert.equal(h.reads.length, 0);
  h.dashboard.refresh('w-prs');
  await h.settle();
  assert.equal(h.reads.length, 1);
});

test('asleep, nothing runs; awake, what fell due is read once, in the first minute, and says the Mac slept', async () => {
  const h = harness({ board: { board: only('w-kev'), approvals: { 'host:www.cisa.gov': { at: T0 } } } });
  await h.dashboard.load();
  h.dashboard.start();
  await h.advance(1_000);
  assert.equal(h.reads.length, 1);
  h.dashboard.suspend();
  await h.advance(14 * 3_600_000);
  assert.equal(h.reads.length, 1);
  h.dashboard.resume();
  assert.equal(h.last().states['w-kev']!.why, 'slept');
  await h.advance(60_000);
  assert.equal(h.reads.length, 2);
  assert.equal(h.last().states['w-kev']!.why, null);
});

test('after a quit nothing begins, and what is known is written at once', async () => {
  const h = harness({ board: { board: only('w-kev'), approvals: { 'host:www.cisa.gov': { at: T0 } } } });
  await h.dashboard.load();
  h.dashboard.start();
  await h.advance(1_000);
  h.dashboard.stop();
  const cache = JSON.parse(h.files.get('/p/dashboard-cache.json')!) as { widgets: Record<string, { at: number }>; activity: unknown[] };
  assert.equal(cache.widgets['w-kev']!.at, T0);
  assert.equal(cache.activity.length, 1);
  await h.advance(48 * 3_600_000);
  assert.equal(h.reads.length, 1);
});

test('what fell due while Mozel was closed is read once, spread over the first minute; until then it says Mozel was closed', async () => {
  const old = T0 - 10 * 3_600_000;
  const h = harness({
    board: { board: only('w-kev', 'w-prs'), approvals: { 'host:www.cisa.gov': { at: old }, 'program:gh': { at: old } } },
    cache: { widgets: { 'w-kev': { data: { shape: 'items', items: [], at: '' }, at: old, error: null }, 'w-prs': { data: { shape: 'items', items: [], at: '' }, at: old, error: null } }, memo: {}, activity: [] },
  });
  await h.dashboard.load();
  h.dashboard.start();
  assert.deepEqual([h.last().states['w-kev']!.why, h.last().states['w-prs']!.why], ['closed', 'closed']);
  assert.equal(h.last().states['w-kev']!.at, old);
  await h.advance(1_000);
  assert.equal(h.reads.length, 0);
  await h.advance(60_000);
  assert.equal(h.reads.length, 2);
  assert.equal(h.last().states['w-kev']!.why, null);
});

test('two widgets that read the same thing are given one read, and the Activity says it once', async () => {
  const second: WidgetSpec = { ...structuredClone(BUILT_IN.find((spec) => spec.id === 'w-prs')!), id: 'w-prs-two', title: 'Mine too' };
  const board = { ...only('w-prs'), widgets: [BUILT_IN.find((spec) => spec.id === 'w-prs')!, second] };
  const h = harness({ board: { board, approvals: { 'program:gh': { at: T0 } } } });
  await h.dashboard.load();
  h.dashboard.start();
  await h.advance(1_000);
  assert.deepEqual(h.reads, ['gh prs.of-projects']);
  assert.deepEqual(h.dashboard.activityLog().map((entry) => [entry.what, entry.widgetId]), [['gh prs.of-projects', 'w-prs']]);
  assert.ok(h.last().states['w-prs-two']!.at !== null);
});

test('a read that fails keeps the last value, says why in one line, and is in the Activity as failed', async () => {
  let fail = false;
  const h = harness({ board: { board: only('w-prs'), approvals: { 'program:gh': { at: T0 } } }, fail: () => (fail ? 'HTTP 401: Bad credentials' : null) });
  await h.dashboard.load();
  h.dashboard.start();
  await h.advance(1_000);
  const good = h.last().states['w-prs']!;
  fail = true;
  h.dashboard.refresh('w-prs');
  await h.settle();
  const after = h.last().states['w-prs']!;
  assert.deepEqual([after.error, after.at, after.data], ['HTTP 401: Bad credentials', good.at, good.data]);
  assert.deepEqual(h.dashboard.activityLog()[0], { kind: 'read', what: 'gh pr list · mozel', ms: 3, bytes: 0, ok: false, note: 'HTTP 401: Bad credentials', at: T0 + 1_000, widgetId: 'w-prs', title: 'Open pull requests' });
});

test('the board: placed once as packed, then every part kept on its cell; arranged, refused when not whole, locked, a widget taken off (its cells stay empty), put back on its cell, added on a cell or under the rest; all kept', async () => {
  const h = harness();
  await h.dashboard.load();
  h.dashboard.start();
  const saved = (): { board: ReturnType<typeof defaultBoard> } => JSON.parse(h.files.get('/p/dashboard.json')!) as { board: ReturnType<typeof defaultBoard> };
  const board = () => h.last().board;
  const sizeOf = (id: string) => (id === 'launcher' ? board().launcher.size : board().widgets.find((spec) => spec.id === id)!.layout.size);
  // A new board has no places: it is packed in its order until a window places it, and placing it keeps that packing.
  assert.equal(board().grid, null);
  const order = [...board().order];
  h.dashboard.placeFirst(4);
  const packed = pack(order, (id) => spanIn(sizeOf(id), 4), 4);
  assert.deepEqual(saved().board.grid, { columns: 4, spots: spotsOf(packed) });
  assert.deepEqual(saved().board.order, readingOrder(packed));
  // A second window placing it (or this one again) changes nothing.
  h.dashboard.placeFirst(2);
  assert.equal(saved().board.grid!.columns, 4);
  const parts = (cells: Record<string, { col: number; row: number }>, sizes: Record<string, string> = {}) => board().order.map((id) => ({ id, size: (sizes[id] ?? sizeOf(id)) as 'S', col: cells[id]!.col, row: cells[id]!.row }));
  // The exploited list carried to the tenth row: it stands there, nothing else moves, its old cells stay empty.
  const spots: Record<string, { col: number; row: number }> = { ...saved().board.grid!.spots, 'w-kev': { col: 0, row: 9 } };
  h.dashboard.arrange(4, parts(spots));
  assert.equal(saved().board.spec, 'mozel.dashboard/3');
  assert.deepEqual(saved().board.grid!.spots, spots);
  assert.equal(saved().board.order.at(-1), 'w-kev');
  // Refused whole: a size the form is not offered, a part twice or missing, one not on the board, past the edge, two on one cell.
  assert.throws(() => h.dashboard.arrange(4, parts(spots, { 'w-tokens-today': 'XL' })), /not offered that size/);
  assert.throws(() => h.dashboard.arrange(4, parts(spots, { launcher: 'S' })), /Launcher is not offered/);
  assert.throws(() => h.dashboard.arrange(4, [...parts(spots).slice(1), parts(spots)[1]!]), /each once/);
  assert.throws(() => h.dashboard.arrange(4, parts(spots).slice(1)), /each once/);
  assert.throws(() => h.dashboard.arrange(4, [...parts(spots).slice(1), { id: 'w-todos', size: 'L', col: 0, row: 30 }]), /not on the board/);
  assert.throws(() => h.dashboard.arrange(4, parts({ ...spots, 'w-kev': { col: 3, row: 9 } })), /past the edge/);
  assert.throws(() => h.dashboard.arrange(4, parts({ ...spots, 'w-kev': { ...spots['w-memory']! } })), /same cell/);
  assert.deepEqual(saved().board.grid!.spots, spots);
  // The lock is kept with the board.
  h.dashboard.setLocked(true);
  assert.equal(saved().board.locked, true);
  h.dashboard.setLocked(false);
  // Taken off: nothing closes up; put back (Undo) on its cell, as it was.
  assert.throws(() => h.dashboard.remove('launcher'), /Launcher stays/);
  const kev = structuredClone(saved().board.widgets.find((spec) => spec.id === 'w-kev')!);
  h.dashboard.remove('w-kev');
  assert.equal(saved().board.widgets.some((spec) => spec.id === 'w-kev'), false);
  const left = Object.fromEntries(Object.entries(spots).filter(([id]) => id !== 'w-kev'));
  assert.deepEqual(saved().board.grid!.spots, left);
  h.dashboard.restore('w-kev');
  assert.deepEqual(saved().board.grid!.spots, spots);
  assert.deepEqual(saved().board.widgets.find((spec) => spec.id === 'w-kev'), kev);
  assert.throws(() => h.dashboard.restore('w-kev'), /nothing of that widget/);
  assert.throws(() => h.dashboard.add('w-kev'), /already/);
  // Added on a cell (a double-click there, a drop from the catalogue): it stands there and nothing else moves.
  h.dashboard.add('w-todos', { col: 2, row: 12, columns: 4 });
  assert.deepEqual(saved().board.grid!.spots['w-todos'], { col: 2, row: 12 });
  assert.deepEqual(Object.fromEntries(Object.entries(saved().board.grid!.spots).filter(([id]) => id !== 'w-todos')), spots);
  // Added from the + button (no cell): at the left, under every part.
  h.dashboard.add('w-calendar');
  assert.deepEqual(saved().board.grid!.spots['w-calendar'], { col: 0, row: 14 });
  assert.equal(saved().board.widgets.find((spec) => spec.id === 'w-calendar')!.layout.size, 'L');
  // Added onto a part that stands there (not its size): that part moves straight down below it (the landing rule).
  const prs = saved().board.grid!.spots['w-prs']!;
  const top = h.dashboard.create({ kind: 'note', title: 'Top', text: 'x', size: 'M' }, { ...prs, columns: 4 });
  assert.deepEqual(saved().board.grid!.spots[top], prs);
  assert.deepEqual(saved().board.grid!.spots['w-prs'], { col: prs.col, row: prs.row + 1 });
  // Read back from the file: the same places.
  const again = harness({ board: JSON.parse(h.files.get('/p/dashboard.json')!) });
  await again.dashboard.load();
  again.dashboard.start();
  assert.deepEqual(again.last().board.grid, saved().board.grid);
  // A board of the first form is read and converted (no places yet); the next save writes the third.
  const old = harness({ board: { board: { spec: 'mozel.dashboard/1', launcher: { size: 'W' }, order: ['w-kev', 'launcher'], widgets: [BUILT_IN.find((spec) => spec.id === 'w-kev')], blocks: [] } } });
  await old.dashboard.load();
  old.dashboard.start();
  assert.deepEqual([old.last().board.order, old.last().board.launcher, old.last().board.grid], [['w-kev', 'launcher'], { size: 'W' }, null]);
  // A file this Mozel cannot read (a newer form) is kept aside, not written over.
  const bad = harness({ board: { board: { ...defaultBoard(), spec: 'mozel.dashboard/4' } } });
  await bad.dashboard.load();
  assert.equal(bad.files.has('/p/dashboard.json.unread'), true);
});

test('widgets of the user’s own: a Note and Links made at once, each read from its spec (nothing fetched), edited on its back, kept; a title changed on any widget', async () => {
  const h = harness();
  await h.dashboard.load();
  h.dashboard.start();
  const saved = (): { board: ReturnType<typeof defaultBoard> } => JSON.parse(h.files.get('/p/dashboard.json')!) as { board: ReturnType<typeof defaultBoard> };
  const note = h.dashboard.create({ kind: 'note', title: 'Today', text: 'Ship the grid\n\nThen the notes', size: 'L' });
  assert.match(note, /^w-u-[a-z0-9]{8}$/);
  assert.equal(saved().board.order.at(-1), note);
  const spec = saved().board.widgets.find((one) => one.id === note)!;
  assert.deepEqual([spec.title, spec.shape, spec.view.form, spec.layout.size, spec.sources], ['Today', 'text', 'text', 'L', [{ id: 'note', kind: 'note', text: 'Ship the grid\n\nThen the notes' }]]);
  const links = h.dashboard.create({ kind: 'links', title: 'Docs', links: [{ title: 'Electron', url: 'https://www.electronjs.org/docs' }], size: 'S' });
  // A list is offered M at the least: S becomes M.
  assert.equal(saved().board.widgets.find((one) => one.id === links)!.layout.size, 'M');
  assert.equal(saved().board.order.at(-1), links);
  // An address that is not https is refused, and nothing is added.
  assert.throws(() => h.dashboard.create({ kind: 'links', title: 'Bad', links: [{ title: 'x', url: 'http://example.org' }], size: 'M' }), /https only/);
  assert.equal(saved().board.widgets.length, defaultBoard().widgets.length + 2);
  // Edited: the words, the links, a title (any widget's).
  h.dashboard.configure(note, { text: 'Only the grid' });
  assert.deepEqual(saved().board.widgets.find((one) => one.id === note)!.sources, [{ id: 'note', kind: 'note', text: 'Only the grid' }]);
  h.dashboard.configure(links, { title: 'Reading', links: [{ title: 'MDN', url: 'https://developer.mozilla.org/' }, { title: 'Node', url: 'https://nodejs.org/api/' }] });
  const edited = saved().board.widgets.find((one) => one.id === links)!;
  assert.equal(edited.title, 'Reading');
  assert.equal(edited.sources[0]!.kind === 'links' && edited.sources[0].links.length, 2);
  h.dashboard.configure('w-kev', { title: 'KEV' });
  assert.equal(saved().board.widgets.find((one) => one.id === 'w-kev')!.title, 'KEV');
  assert.throws(() => h.dashboard.configure('w-kev', { text: 'x' }), /no words of yours/);
  // Read as soon as they are made: the reader is asked for their kinds, which fetch nothing.
  await h.advance(1_000);
  assert.ok(h.reads.includes('note'));
  assert.ok(h.reads.includes('links'));
});

test('New Widget…: the words, a size and a kind asked of the AI through the host; its answer checked like any widget, with Mozel’s id and the size chosen, proposed first (nothing added), then added or dropped; a wrong answer is said and adds nothing; in the Activity', async () => {
  const asked: Array<{ title: string; prompt: string; shape: object; what: string }> = [];
  let answer: unknown = null;
  const h = harness({ make: (ask) => (asked.push(ask), Promise.resolve({ answer, by: 'Claude · Claude Haiku 5.5' })) });
  await h.dashboard.load();
  h.dashboard.start();
  const saved = (): { board: ReturnType<typeof defaultBoard> } => JSON.parse(h.files.get('/p/dashboard.json')!) as { board: ReturnType<typeof defaultBoard> };
  const memory = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-memory')!) as unknown as Record<string, unknown>;
  // The AI answers with an id, a size and a model of its own: Mozel's id, the chosen size (Large) and no model stand.
  answer = { widget: { ...memory, id: 'w-memory', title: 'Memory by app', layout: { size: 'S' }, model: { use: 'light' } } };
  const count = defaultBoard().widgets.length;
  const proposal = await h.dashboard.propose('memory by app, largest first', 'L', 'ranking');
  const id = proposal.spec.id;
  assert.match(id, /^w-u-/);
  // Proposed only: nothing on the board yet. Mozel's own measures need no leave, so the preview read them once.
  assert.equal(h.files.has('/p/dashboard.json') ? saved().board.widgets.length : count, count);
  assert.deepEqual([proposal.sample, proposal.ask, proposal.by, proposal.data.shape], [false, null, 'Claude · Claude Haiku 5.5', 'categories']);
  assert.ok(h.reads.includes('mozel.metrics'));
  // Added: on the board, with what the preview read as its first values.
  assert.equal(h.dashboard.adopt(id), id);
  assert.deepEqual(h.last().states[id]!.data, proposal.data);
  assert.throws(() => h.dashboard.adopt(id), /no longer proposed/);
  assert.equal(asked.length, 1);
  assert.match(asked[0]!.prompt, /memory by app, largest first/);
  assert.match(asked[0]!.prompt, /It stands at the size L\. It is a Ranking/);
  assert.equal(asked[0]!.what, 'a widget');
  const made = saved().board.widgets.find((one) => one.id === id)!;
  assert.deepEqual([made.title, made.layout.size, made.model, made.intent], ['Memory by app', 'L', { use: 'none' }, 'memory by app, largest first']);
  assert.equal(saved().board.order.at(-1), id);
  // An answer that does not fit the spec is said in the check's words; nothing is added.
  answer = { widget: { title: 'Bad', sources: [{ id: 'x', kind: 'shell', command: 'ls' }], shape: 'items', view: { form: 'list' }, refresh: { every: '1h' } } };
  await assert.rejects(h.dashboard.propose('a list of my files', 'M', 'list'), /does not fit: sources\[0\]\.kind: expected one of/);
  assert.equal(saved().board.widgets.filter((one) => one.id.startsWith('w-u-')).length, 1);
  // One that must be allowed first is not read for the preview: sample values in its shape, and the leave it will ask.
  answer = { widget: { title: 'Exploited', sources: structuredClone(BUILT_IN.find((spec) => spec.id === 'w-kev')!.sources), transform: [], shape: 'items', view: { form: 'list' }, refresh: { every: '6h' } } };
  const reads = h.reads.length;
  const asks = await h.dashboard.propose('the newest exploited vulnerabilities', 'M', 'list');
  assert.equal(asks.sample, true);
  assert.equal(asks.data.shape, 'items');
  assert.match(asks.ask!.key, /cisa\.gov/);
  assert.equal(h.reads.length, reads);
  // Cancel drops it: it cannot be added any more, and nothing was.
  h.dashboard.discard(asks.spec.id);
  assert.throws(() => h.dashboard.adopt(asks.spec.id), /no longer proposed/);
  assert.equal(saved().board.widgets.filter((one) => one.id.startsWith('w-u-')).length, 1);
  const activity = h.dashboard.activityLog().filter((entry) => entry.kind === 'model');
  assert.deepEqual(activity.map((entry) => [entry.what, entry.ok]), [['Claude · Claude Haiku 5.5 · a new widget', true], ['Claude · Claude Haiku 5.5 · a new widget', true], ['Claude · Claude Haiku 5.5 · a new widget', true]]);
  // Without the host's AI (this build, or a host that is off): said, nothing added.
  const none = harness();
  await none.dashboard.load();
  await assert.rejects(none.dashboard.propose('anything at all', 'M', 'any'), /cannot make widgets/);
  const off = harness({ make: () => Promise.reject(new Error('T3 Code is off: turn it on above. Mozel’s own AI for dashboard widgets is set in Settings › Agents')) });
  await off.dashboard.load();
  await assert.rejects(off.dashboard.propose('anything at all', 'M', 'any'), /T3 Code is off/);
  assert.deepEqual(off.dashboard.activityLog().map((entry) => entry.ok), [false]);
});

test('an event inside a widget’s floor is read when the floor has passed, not dropped (a host that says its plan seconds after the first read)', async () => {
  const h = harness({ board: { board: only('w-plan') } });
  await h.dashboard.load();
  h.dashboard.start();
  await h.advance(1);
  assert.deepEqual(h.reads, ['mozel.plan']);
  // T3 connects five seconds on and says its providers' limits: inside the floor of 20 seconds.
  await h.advance(5_000);
  h.dashboard.event('event:plan-reported');
  await h.advance(1);
  assert.equal(h.reads.length, 1);
  await h.advance(15_000);
  assert.deepEqual(h.reads, ['mozel.plan', 'mozel.plan']);
  // Outside the floor an event is read at once, as before.
  await h.advance(25_000);
  h.dashboard.event('event:plan-reported');
  await h.advance(1);
  assert.equal(h.reads.length, 3);
});
