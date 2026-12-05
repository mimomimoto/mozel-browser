// The widget spec (shared/widgets.ts): what passes, what is refused and with
// which code and path, versions, anything that would carry code, the floors, and what Mozel derives (permissions, cost).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSteps } from '../src/shared/widget-pipe.ts';
import { BOARD_SPEC, BUILT_IN, checkBoard, checkWidget, costOf, defaultBoard, LAUNCHER_ID, ON_REQUEST, offeredSize, permissionsOf, projectId, sizeOfPart, sizeOfPlace, sizeOfSpan, sizesOf, SPANS_OF, span, SIZES_OF, WIDGET_SPEC, type WidgetSpec } from '../src/shared/widgets.ts';
import { pack, spanIn } from '../src/shared/dash-grid.ts';

const prs = (): Record<string, unknown> => structuredClone(BUILT_IN.find((spec) => spec.id === 'w-prs')!) as unknown as Record<string, unknown>;
const codes = (raw: unknown, options: Parameters<typeof checkWidget>[1] = {}): string[] => {
  const checked = checkWidget(raw, options);
  return checked.ok ? [] : checked.errors.map((error) => `${error.code} ${error.path}`);
};

test('Mozel’s own widgets and the board a profile begins with pass, as they are', () => {
  for (const spec of BUILT_IN) assert.deepEqual(codes(spec), [], spec.id);
  const board = checkBoard(defaultBoard());
  assert.equal(board.ok, true);
  if (!board.ok) return;
  // The default board: the pull requests at L first, the Launcher (Medium) beside them; on four columns the grid
  // packs them at the top left, side by side, and the two Small ones under the Launcher.
  assert.equal(board.value.spec, 'mozel.dashboard/3');
  assert.deepEqual(board.value.order, ['w-prs', LAUNCHER_ID, 'w-tokens-today', 'w-plan', 'w-tokens-daily', 'w-memory', 'w-network', 'w-advisories', 'w-kev']);
  assert.deepEqual(board.value.launcher, { size: 'M' });
  const cells = pack(board.value.order, (id) => spanIn(sizeOfPart(board.value, id), 4), 4);
  assert.deepEqual(cells['w-prs'], { col: 0, row: 0, cols: 2, rows: 2 });
  assert.deepEqual(cells[LAUNCHER_ID], { col: 2, row: 0, cols: 2, rows: 1 });
  assert.deepEqual([cells['w-tokens-today'], cells['w-plan']], [{ col: 2, row: 1, cols: 1, rows: 1 }, { col: 3, row: 1, cols: 1, rows: 1 }]);
  // The to-dos and the calendar are not on a board a profile begins with: their first face on a Mac is macOS's question.
  assert.deepEqual([...ON_REQUEST], ['w-todos', 'w-calendar']);
  assert.equal(board.value.order.length, BUILT_IN.length - ON_REQUEST.size + 1);
  for (const id of ON_REQUEST) assert.equal(board.value.order.includes(id), false, id);
  assert.deepEqual(sizesOf(board.value, LAUNCHER_ID), ['M', 'W']);
  assert.deepEqual(sizesOf(board.value, 'w-tokens-today'), ['S', 'M']);
});

test('a field the spec does not have is refused; one that would carry code is refused as code, wherever it stands', () => {
  assert.deepEqual(codes({ ...prs(), colour: 'red' }), ['unknown-field $.colour']);
  for (const field of ['html', 'script', 'command', 'args', 'template', 'expression', 'regex', 'css', 'headers', 'token']) assert.deepEqual(codes({ ...prs(), [field]: 'x' }), [`code $.${field}`], field);
  const spec = prs();
  (spec['view'] as Record<string, unknown>)['html'] = '<b>x</b>';
  assert.deepEqual(codes(spec), ['code $.view.html']);
  const source = prs();
  ((source['sources'] as Array<Record<string, unknown>>)[0]!)['command'] = 'gh pr merge 1';
  assert.deepEqual(codes(source), ['code $.sources[0].command']);
});

test('text that is markup, a template, a script’s address or a control character is refused as code', () => {
  for (const title of ['<script>alert(1)</script>', 'a ${process.env.HOME}', '{{ secrets }}', 'javascript:alert(1)', 'tab\u0007bell', 'a `cmd`']) assert.deepEqual(codes({ ...prs(), title }), ['code $.title'], title);
  assert.deepEqual(codes({ ...prs(), title: 'Tokens < 1M, and A > B' }), []);
});

test('versions: a spec of a newer version is refused with what it was made for, never half read', () => {
  const checked = checkWidget({ ...prs(), spec: 'mozel.widget/2', somethingNew: true });
  assert.equal(checked.ok, false);
  if (checked.ok) return;
  assert.deepEqual(checked.errors, [{ code: 'version', path: '$.spec', message: `made for mozel.widget/2; this Mozel reads ${WIDGET_SPEC}` }]);
  assert.deepEqual(codes({ ...prs(), spec: 'something' }), ['version $.spec']);
  const { spec: _left, ...without } = prs();
  void _left;
  assert.deepEqual(codes(without), ['required $.spec']);
  const board = checkBoard({ ...defaultBoard(), spec: 'mozel.dashboard/9' });
  assert.equal(board.ok, false);
  if (!board.ok) assert.equal(board.errors[0]!.code, 'version');
});

test('sources: an unknown kind or read is refused; a program’s arguments are never the spec’s', () => {
  const kind = prs();
  (kind['sources'] as Array<Record<string, unknown>>)[0]!['kind'] = 'shell';
  assert.deepEqual(codes(kind), ['unknown-source $.sources[0].kind']);
  const read = prs();
  (read['sources'] as Array<Record<string, unknown>>)[0]!['read'] = 'pr merge';
  assert.deepEqual(codes(read), ['unknown-read $.sources[0].read']);
  // A read of the list this version cannot run yet: in the grammar, refused as not yet.
  const later = prs();
  (later['sources'] as Array<Record<string, unknown>>)[0]!['read'] = 'runs.of-projects';
  assert.deepEqual(codes(later), ['not-yet $.sources[0].read']);
  assert.deepEqual(codes(later, { grammar: true }), []);
  // A test's source exists only where main says so.
  const fixture = { ...prs(), sources: [{ id: 'f', kind: 'test', name: 'list' }] };
  assert.deepEqual(codes(fixture), ['unknown-source $.sources[0].kind']);
  assert.deepEqual(codes(fixture, { allowTest: true }), []);
});

test('web: https only, no name or password, no key or token in the address; a key is named only, and refused for now', () => {
  const web = (url: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ ...structuredClone(BUILT_IN.find((spec) => spec.id === 'w-kev')!), sources: [{ id: 'kev', kind: 'web', url, format: 'json', at: '/vulnerabilities', fields: { key: '/cveID' }, ...extra }] });
  assert.deepEqual(codes(web('http://www.cisa.gov/feed.json')), ['url $.sources[0].url']);
  assert.deepEqual(codes(web('https://me:pw@example.org/feed.json')), ['url $.sources[0].url']);
  assert.deepEqual(codes(web('https://example.org/feed.json?api_key=abc')), ['url $.sources[0].url']);
  // A token's shape, made here so that no file holds one.
  assert.deepEqual(codes(web(`https://example.org/feed.json?q=${['ghp', 'abcdefghijklmnopqrstuvwxyz0123'].join('_')}`)), ['url $.sources[0].url']);
  assert.deepEqual(codes(web('https://example.org/feed.json', { key: { name: 'nvd' } })), ['not-yet $.sources[0].key']);
  assert.deepEqual(codes({ ...web('https://example.org/feed.rss'), sources: [{ id: 'a', kind: 'web', url: 'https://example.org/feed.rss', format: 'rss' }] }), ['not-yet $.sources[0].format']);
});

test('the view: a form of the shape’s, at a size it may stand at; colours, CSS and a second axis have no field', () => {
  assert.deepEqual(codes({ ...prs(), view: { form: 'columns' } }), ['form $.view.form']);
  assert.deepEqual(codes({ ...prs(), layout: { size: 'S' } }), ['size $.layout.size']);
  assert.deepEqual(codes({ ...prs(), view: { form: 'list', color: '#ff0000' } }), ['type $.view.color']);
  assert.deepEqual(codes({ ...prs(), view: { form: 'list', y2: 'value' } }), ['unknown-field $.view.y2']);
  const log = { ...structuredClone(BUILT_IN.find((spec) => spec.id === 'w-tokens-daily')!), view: { form: 'columns', scale: { y: 'log' } } };
  assert.deepEqual(codes(log), ['range $.view.scale.y']);
});

test('a room of its own in cells: any span its form allows, both or neither; the named size follows it', () => {
  const at = (layout: Record<string, unknown>) => checkWidget({ ...prs(), layout });
  const three = at({ size: 'M', cols: 3, rows: 3 });
  assert.equal(three.ok, true);
  if (three.ok) assert.deepEqual(three.value.layout, { size: 'XL', cols: 3, rows: 3 });
  // A list needs two columns and a row at the least; four by four at the most; whole cells only.
  assert.deepEqual(codes({ ...prs(), layout: { size: 'M', cols: 1, rows: 2 } }), ['size $.layout.cols']);
  assert.deepEqual(codes({ ...prs(), layout: { size: 'M', cols: 2, rows: 5 } }), ['range $.layout.rows']);
  assert.deepEqual(codes({ ...prs(), layout: { size: 'M', cols: 2.5, rows: 1 } }), ['range $.layout.cols']);
  assert.deepEqual(codes({ ...prs(), layout: { size: 'M', cols: 3 } }), ['required $.layout.rows']);
  // A figure: one cell to two by two.
  const figure = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-tokens-today')!) as unknown as Record<string, unknown>;
  assert.deepEqual(codes({ ...figure, layout: { size: 'S', cols: 2, rows: 2 } }), []);
  assert.deepEqual(codes({ ...figure, layout: { size: 'S', cols: 3, rows: 1 } }), ['size $.layout.cols']);
  // Every named size a form was offered lies in its range, so a board saved before still loads as it was.
  for (const [form, sizes] of Object.entries(SIZES_OF)) {
    const { min, max } = SPANS_OF[form as keyof typeof SPANS_OF];
    for (const size of sizes) {
      const one = span(size, 4);
      assert.ok(one.cols >= min.cols && one.cols <= max.cols && one.rows >= min.rows && one.rows <= max.rows, `${form} ${size}`);
    }
  }
  assert.deepEqual([sizeOfSpan({ cols: 1, rows: 3 }), sizeOfSpan({ cols: 2, rows: 1 }), sizeOfSpan({ cols: 2, rows: 4 }), sizeOfSpan({ cols: 3, rows: 1 }), sizeOfSpan({ cols: 4, rows: 2 })], ['S', 'M', 'L', 'W', 'XL']);
});

/** A board of the first form: an order, the Launcher's size, rooms in cells of four columns. */
const firstForm = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  spec: 'mozel.dashboard/1',
  launcher: { size: 'M' },
  order: ['w-prs', LAUNCHER_ID, 'w-tokens-today', 'w-plan', 'w-tokens-daily', 'w-memory', 'w-network', 'w-advisories', 'w-kev'],
  widgets: BUILT_IN.filter((spec) => !ON_REQUEST.has(spec.id)),
  blocks: [],
  ...extra,
});

test('a board of the first form is converted to the grid: its parts in the order its four columns drew them, each at the nearest size offered', () => {
  const old = checkBoard(firstForm());
  assert.equal(old.ok, true);
  if (!old.ok) return;
  assert.equal(old.value.spec, BOARD_SPEC);
  assert.deepEqual(old.value.order, defaultBoard().order);
  assert.deepEqual(old.value.launcher, { size: 'M' });
  assert.equal(old.value.widgets.find((spec) => spec.id === 'w-tokens-today')!.layout.size, 'S');
  assert.equal(old.value.locked, false);
  assert.ok(old.notes.includes('converted from mozel.dashboard/1'));
  // Rooms of their own: the Launcher three columns, the exploited list three by three, in the dense flow; read top left
  // first, each at the nearest size its form is offered (the Launcher between M and W takes M; the list L).
  const kev = { ...BUILT_IN.find((spec) => spec.id === 'w-kev')!, layout: { size: 'M', cols: 3, rows: 3 } };
  const wide = checkBoard(firstForm({ launcher: { size: 'M', cols: 3 }, order: [LAUNCHER_ID, 'w-kev', 'w-tokens-today'], widgets: [kev, BUILT_IN.find((spec) => spec.id === 'w-tokens-today')!] }));
  assert.equal(wide.ok, true);
  if (wide.ok) {
    assert.deepEqual(wide.value.order, [LAUNCHER_ID, 'w-tokens-today', 'w-kev']);
    assert.deepEqual(wide.value.launcher, { size: 'M' });
    assert.deepEqual(wide.value.widgets.find((spec) => spec.id === 'w-kev')!.layout, { size: 'L' });
  }
  const narrow = checkBoard(firstForm({ launcher: { size: 'M', cols: 1 } }));
  assert.equal(narrow.ok, false);
  if (!narrow.ok) assert.deepEqual(narrow.errors.map((error) => `${error.code} ${error.path}`), ['range $.launcher.cols']);
});

test('a board of the second form (free places) is converted to the grid: top left first, each at the nearest size offered, the lock kept', () => {
  const widget = (id: string): WidgetSpec => structuredClone(BUILT_IN.find((spec) => spec.id === id)!);
  const second = {
    spec: 'mozel.dashboard/2',
    // Memory at the top left, the exploited list to its right a little lower, the Launcher across the board under both.
    places: { launcher: { x: 0, y: 20, w: 48, h: 6 }, 'w-kev': { x: 30, y: 2, w: 16, h: 14 }, 'w-memory': { x: 0, y: 0, w: 12, h: 8 }, 'w-ghost': { x: 0, y: 40, w: 12, h: 8 } },
    locked: true,
    widgets: [widget('w-kev'), widget('w-memory'), widget('w-plan')],
    blocks: [],
  };
  const made = checkBoard(second);
  assert.equal(made.ok, true, JSON.stringify(made));
  if (!made.ok) return;
  assert.equal(made.value.spec, BOARD_SPEC);
  // In reading order; a place of a part not there is dropped; a part without one (the plan) took the first free place
  // from the top (as the second form placed it: beside Memory), so it comes second.
  assert.deepEqual(made.value.order, ['w-memory', 'w-plan', 'w-kev', LAUNCHER_ID]);
  assert.deepEqual(made.value.launcher, { size: 'W' });
  assert.deepEqual(Object.fromEntries(made.value.widgets.map((spec) => [spec.id, spec.layout.size])), { 'w-kev': 'L', 'w-memory': 'M', 'w-plan': 'S' });
  assert.equal(made.value.locked, true);
  assert.ok(made.notes.includes('converted from mozel.dashboard/2'));
  // The second form's own checks still hold: a place that is not whole numbers, or an id that is not a part's.
  const bad = (extra: Record<string, unknown>) => {
    const checked = checkBoard({ ...second, ...extra });
    return checked.ok ? [] : checked.errors.map((error) => `${error.code} ${error.path}`);
  };
  assert.deepEqual(bad({ places: { ...second.places, launcher: { x: 0.5, y: 0, w: 24, h: 8 } } }), ['range $.places.launcher.x']);
  assert.deepEqual(bad({ places: { ...second.places, 'not an id': { x: 0, y: 0, w: 24, h: 8 } } }), ['type $.places.not an id']);
  assert.deepEqual(bad({ order: [] }), ['unknown-field $.order']);
  // The named size a form drew by is the nearest it is offered.
  assert.equal(sizeOfPlace('list', { w: 12, h: 6 }), 'M');
  assert.equal(sizeOfPlace('number', { w: 8, h: 5 }), 'S');
  assert.equal(sizeOfPlace('number', { w: 20, h: 8 }), 'M');
  assert.equal(sizeOfPlace(LAUNCHER_ID, { w: 40, h: 8 }), 'W');
});

test('a board of the third form: the order made whole, each size kept to those its form is offered; what is not a part refused', () => {
  const board = defaultBoard();
  const made = checkBoard({ ...board, order: ['w-kev', 'w-kev', 'w-ghost', LAUNCHER_ID], widgets: board.widgets.map((spec) => (spec.id === 'w-tokens-today' ? { ...spec, layout: { size: 'L' } } : spec)) });
  assert.equal(made.ok, true);
  if (!made.ok) return;
  // Each part once, nothing that is not there, the rest after in the board's own order.
  assert.deepEqual(made.value.order, ['w-kev', LAUNCHER_ID, 'w-prs', 'w-tokens-today', 'w-plan', 'w-tokens-daily', 'w-memory', 'w-network', 'w-advisories']);
  // A figure is offered S and M: L (2 × 2) becomes M (2 × 1), the nearest.
  assert.equal(made.value.widgets.find((spec) => spec.id === 'w-tokens-today')!.layout.size, 'M');
  assert.equal(offeredSize(['M', 'L', 'W', 'XL'], 'S'), 'M');
  assert.equal(offeredSize(['W', 'XL'], 'L'), 'XL');
  const bad = (extra: Record<string, unknown>) => {
    const checked = checkBoard({ ...board, ...extra });
    return checked.ok ? [] : checked.errors.map((error) => `${error.code} ${error.path}`);
  };
  assert.deepEqual(bad({ order: ['not an id'] }), ['type $.order[0]']);
  assert.deepEqual(bad({ launcher: { size: 'S' } }), ['size $.launcher.size']);
  assert.deepEqual(bad({ places: {} }), ['unknown-field $.places']);
  // A newer form is not read (kept aside by main).
  const newer = checkBoard({ ...board, spec: 'mozel.dashboard/4' });
  assert.equal(newer.ok, false);
});

test('a board’s places: read as kept, the order made their reading order; made whole (only parts on the board, two on one cell settled downwards, a part without one under the rest, kept inside the grid); a file of before has none; what is not a place refused', () => {
  const board = defaultBoard();
  // A file of before (no `grid`): no places; it is packed until a window places it.
  const before = checkBoard(board);
  assert.equal(before.ok && before.value.grid, null);
  const spots = Object.fromEntries(board.order.map((id, i) => [id, { col: 0, row: i * 3 }]));
  const kept = checkBoard({ ...board, grid: { columns: 4, spots } });
  assert.equal(kept.ok, true);
  if (!kept.ok) return;
  assert.deepEqual(kept.value.grid, { columns: 4, spots });
  assert.deepEqual(kept.value.order, board.order);
  // Made whole: a part that is not on the board left out, two on one cell (the later moves down), one without a place
  // under the rest, one past the right edge at the first free cell of its row from the left.
  const messy: Record<string, { col: number; row: number }> = { ...spots, 'w-ghost': { col: 1, row: 1 }, 'w-plan': { ...spots['w-prs']! }, 'w-memory': { col: 3, row: 40 } };
  delete messy['w-kev'];
  const made = checkBoard({ ...board, grid: { columns: 4, spots: messy } });
  assert.equal(made.ok, true);
  if (!made.ok) return;
  const cells = Object.fromEntries(Object.entries(made.value.grid!.spots).map(([id, spot]) => [id, { ...spot, ...spanIn(sizeOfPart(made.value, id), 4) }]));
  assert.deepEqual(Object.keys(cells).sort(), [...board.order].sort());
  const all = Object.values(cells);
  assert.ok(all.every((a, i) => all.every((b, j) => i === j || a.col >= b.col + b.cols || b.col >= a.col + a.cols || a.row >= b.row + b.rows || b.row >= a.row + a.rows)));
  assert.ok(all.every((cell) => cell.col + cell.cols <= 4));
  assert.deepEqual(made.value.grid!.spots['w-memory'], { col: 0, row: 40 });
  assert.equal(made.value.grid!.spots['w-kev']!.row, 41);
  assert.equal(made.value.order.at(-1), 'w-kev');
  // What is not a place is refused, with its path.
  const bad = (grid: unknown) => {
    const checked = checkBoard({ ...board, grid });
    return checked.ok ? [] : checked.errors.map((error) => `${error.code} ${error.path}`);
  };
  assert.deepEqual(bad({ columns: 13, spots: {} }), ['range $.grid.columns']);
  assert.deepEqual(bad({ columns: 4, spots: { 'w-kev': { col: -1, row: 0 } } }), ['range $.grid.spots.w-kev.col']);
  assert.deepEqual(bad({ columns: 4, spots: { 'not an id': { col: 0, row: 0 } } }), ['type $.grid.spots.not an id']);
  assert.deepEqual(bad({ columns: 4, spots: {}, x: 1 }), ['unknown-field $.grid.x']);
});
test('refresh: faster than the sources may be read is raised to their floor and said; Mozel’s own values only in sight', () => {
  const checked = checkWidget({ ...prs(), refresh: { every: 'live' } });
  assert.equal(checked.ok, true);
  if (!checked.ok) return;
  assert.equal(checked.value.refresh.every, '5m');
  assert.match(checked.notes[0]!, /raised to 5 min/);
  const memory = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-memory')!);
  assert.deepEqual(codes({ ...memory, refresh: { every: 'live', while: 'open' } }), ['refresh $.refresh.while']);
  assert.deepEqual(codes({ ...prs(), refresh: { every: '15m', at: '08:00' } }), ['refresh $.refresh.at']);
  assert.deepEqual(codes({ ...prs(), refresh: { every: '1d', at: '08:00', days: 'weekdays', between: '07:00-21:00' } }), []);
  assert.deepEqual(codes({ ...prs(), refresh: { every: '15m', on: ['event:files-changed'] } }), ['not-yet $.refresh.on']);
});

test('projects: chosen by Mozel’s id for a project, never by a folder’s path', () => {
  assert.deepEqual(codes({ ...prs(), projects: { mode: 'chosen', chosen: ['/Users/me/Code/mozel'] } }), ['type $.projects.chosen[0]']);
  const id = projectId('/Users/me/Code/mozel');
  assert.match(id, /^p-[a-z0-9]{6,24}$/);
  assert.equal(projectId('/Users/me/Code/mozel'), id);
  assert.notEqual(projectId('/Users/me/Code/said'), id);
  assert.deepEqual(codes({ ...prs(), projects: { mode: 'chosen', chosen: [id] } }), []);
});

test('steps: names are known before they are used; a model’s summary and a model’s own source wait for phase 2', () => {
  const advisories = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-advisories')!) as unknown as Record<string, unknown>;
  (advisories['transform'] as Array<Record<string, unknown>>)[0]!['against'] = 'nothere';
  assert.deepEqual(codes(advisories), ['reference $.transform[0].against']);
  const summary = { ...prs(), shape: 'text', view: { form: 'text' }, layout: { size: 'L' }, model: { use: 'light', caps: { tokensPerRun: 40_000, runsPerDay: 2, tokensPerDay: 80_000 } }, transform: [{ step: 'summarise', prompt: 'Five lines on what is new.', maxLines: 5, cite: true, tools: { web: ['www.cisa.gov'], files: 'projects' } }], refresh: { every: '1d', at: '08:00' } };
  assert.deepEqual(codes(summary), ['not-yet $.transform[0].step']);
  assert.deepEqual(codes(summary, { grammar: true }), []);
  assert.deepEqual(codes({ ...summary, model: { use: 'none' } }, { grammar: true }), ['model $.model.use']);
  assert.deepEqual(codes({ ...summary, transform: [{ step: 'summarise', prompt: 'x y', maxLines: 5, cite: true, tools: { web: ['https://www.cisa.gov/'] } }] }, { grammar: true }), ['url $.transform[0].tools.web[0]']);
  assert.deepEqual(codes({ ...prs(), alerts: [{ when: { field: 'status', op: 'becomes', value: 'failing' }, say: 'Checks failed on {title}', repeat: 'once', enabled: true }] }), ['not-yet $.alerts[0].enabled']);
  assert.deepEqual(codes({ ...prs(), alerts: [{ when: { field: 'status', op: 'becomes', value: 'failing' }, say: 'Checks failed on {title}', repeat: 'once', enabled: false }] }), []);
});

test('MCP: a server of the user’s by its name and one resource by its URI; starting it is asked first', () => {
  const mcp = { ...prs(), sources: [{ id: 'docs', kind: 'mcp', server: 'docs', resource: 'status://board' }], transform: [] };
  assert.deepEqual(codes(mcp), []);
  assert.deepEqual(codes({ ...mcp, sources: [{ id: 'docs', kind: 'mcp', server: 'docs', resource: 'status://board', tool: 'wipe' }] }), ['unknown-field $.sources[0].tool']);
  assert.deepEqual(codes({ ...mcp, sources: [{ id: 'docs', kind: 'mcp', server: '../x', resource: 'status://board' }] }), ['type $.sources[0].server']);
  assert.deepEqual(permissionsOf(checkWidget(mcp).ok ? (mcp as unknown as WidgetSpec) : (mcp as unknown as WidgetSpec)).keys, ['mcp:docs']);
});

test('permissions: each program, host and server once; a model run bound to a hash of its prompt, tools and projects', () => {
  const advisories = BUILT_IN.find((spec) => spec.id === 'w-advisories')!;
  assert.deepEqual(permissionsOf(advisories), { keys: ['program:gh'], model: null });
  assert.deepEqual(permissionsOf(BUILT_IN.find((spec) => spec.id === 'w-kev')!).keys, ['host:www.cisa.gov']);
  assert.deepEqual(permissionsOf(BUILT_IN.find((spec) => spec.id === 'w-memory')!).keys, []);
  const summary = (prompt: string, tools: unknown): WidgetSpec => ({ ...structuredClone(advisories), shape: 'text', view: { form: 'text' }, model: { use: 'light', caps: { tokensPerRun: 40_000, runsPerDay: 2, tokensPerDay: 80_000 } }, transform: [{ step: 'summarise', prompt, maxLines: 5, cite: true, tools: tools as 'none' }] });
  const one = permissionsOf(summary('Five lines.', { web: ['www.cisa.gov'], files: 'projects' }));
  assert.deepEqual(one.keys.sort(), ['files:all', 'host:www.cisa.gov', 'program:gh']);
  assert.equal(one.model?.key, 'run:w-advisories');
  assert.deepEqual([one.model?.hosts, one.model?.files], [['www.cisa.gov'], true]);
  assert.notEqual(permissionsOf(summary('Six lines.', { web: ['www.cisa.gov'], files: 'projects' })).model?.hash, one.model?.hash);
  assert.notEqual(permissionsOf(summary('Five lines.', 'none')).model?.hash, one.model?.hash);
});

test('cost: reads and fetches a day from the interval; a model’s tokens as a range, wider when it has tools', () => {
  assert.deepEqual(costOf(BUILT_IN.find((spec) => spec.id === 'w-prs')!), { fetches: 0, reads: { gh: 96 }, runs: 0, tokensPerDay: null });
  assert.deepEqual(costOf(BUILT_IN.find((spec) => spec.id === 'w-kev')!), { fetches: 4, reads: {}, runs: 0, tokensPerDay: null });
  const advisories = BUILT_IN.find((spec) => spec.id === 'w-advisories')!;
  const run = (tools: unknown): WidgetSpec => ({ ...structuredClone(advisories), shape: 'text', view: { form: 'text' }, refresh: { every: '1d', at: '08:00' }, model: { use: 'light', caps: { tokensPerRun: 40_000, runsPerDay: 2, tokensPerDay: 80_000 } }, transform: [{ step: 'summarise', prompt: 'x y', maxLines: 5, cite: true, tools: tools as 'none' }] });
  const plain = costOf(run('none')).tokensPerDay!;
  const tooled = costOf(run({ files: 'projects' })).tokensPerDay!;
  assert.deepEqual(plain, { low: 24_000, high: 40_000 });
  assert.ok(tooled.low < plain.low && tooled.high === plain.high);
});

test('a first form’s order is made whole: the Launcher once, every widget once, nothing that is not there; a widget twice is refused', () => {
  const board = checkBoard(firstForm({ order: ['ghost'] }));
  assert.equal(board.ok, true);
  if (board.ok) assert.deepEqual([board.value.order[0], board.value.order.filter((id) => id === LAUNCHER_ID).length, board.value.order.includes('ghost')], [LAUNCHER_ID, 1, false]);
  const twice = checkBoard({ ...defaultBoard(), widgets: [...defaultBoard().widgets, defaultBoard().widgets[0]] });
  assert.equal(twice.ok, false);
  const block = checkBoard({ ...defaultBoard(), widgets: [{ ...defaultBoard().widgets[0]!, layout: { size: 'L', block: 'b-imported' } }] });
  assert.equal(block.ok, false);
  const withBlock = checkBoard({ ...defaultBoard(), blocks: [{ id: 'b-imported', title: 'Security', from: { kind: 'file', name: 'security.mozel-dashboard.json', version: '1' }, folded: false }], widgets: [{ ...defaultBoard().widgets[0]!, layout: { size: 'L', block: 'b-imported' } }] });
  assert.equal(withBlock.ok, true);
});

test('what the web gave links to where it is: an exploited CVE opens its page at NVD, the list names its own page', () => {
  const kev = BUILT_IN.find((spec) => spec.id === 'w-kev')!;
  const reads = new Map([['kev', { rows: [{ key: 'CVE-2026-31220', vendor: 'Northwind', product: 'VPN gateway', time: '2026-11-20' }] }]]);
  const [row] = runSteps(kev, reads, Date.parse('2026-11-22T09:00:00Z'));
  assert.equal(row?.['link'], 'https://nvd.nist.gov/vuln/detail/CVE-2026-31220');
  const source = kev.sources[0]!;
  assert.equal(source.kind === 'web' ? source.page : null, 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog');
  // A value in an address is one part of it: it cannot add a path, a query or another host.
  const odd = runSteps(kev, new Map([['kev', { rows: [{ key: 'x/../y?z=1#w', time: '2026-11-20' }] }]]), Date.parse('2026-11-22T09:00:00Z'));
  assert.equal(odd[0]?.['link'], 'https://nvd.nist.gov/vuln/detail/x%2F..%2Fy%3Fz%3D1%23w');
  // A page is held to what an address is held to.
  const web = (page: unknown): Record<string, unknown> => ({ ...structuredClone(kev), sources: [{ ...structuredClone(source), page }] });
  assert.equal(checkWidget(web('https://www.cisa.gov/known-exploited-vulnerabilities-catalog')).ok, true);
  assert.equal(checkWidget(web('http://www.cisa.gov/catalog')).ok, false);
  assert.equal(checkWidget(web('javascript:alert(1)')).ok, false);
});

test('to-dos and a calendar: their lists by id, the agenda’s days and automations; a board saved before them reads as it did', () => {
  const todos = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-todos')!) as unknown as Record<string, unknown>;
  const calendar = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-calendar')!) as unknown as Record<string, unknown>;
  const kinds = (raw: unknown): string[] => codes(raw).map((one) => one.split(' ')[0]!);
  assert.deepEqual(kinds(todos), []);
  assert.deepEqual(kinds(calendar), []);
  // Lists and calendars named by EventKit's ids (a UUID, a calendar's id with a colon) or Mozel's own.
  assert.deepEqual(kinds({ ...todos, sources: [{ id: 'todos', kind: 'todos', lists: ['8C1E7A62-1D4B-4F55-9A0B-6C0B9D7E3F21', 'mozel', 'A:B'] }] }), []);
  assert.deepEqual(kinds({ ...todos, sources: [{ id: 'todos', kind: 'todos', lists: ['no spaces here'] }] }), ['type']);
  assert.deepEqual(kinds({ ...todos, sources: [{ id: 'todos', kind: 'todos' }] }), ['required', 'range']);
  assert.deepEqual(kinds({ ...todos, sources: [{ id: 'todos', kind: 'todos', lists: [], folder: '/Users' }] }), ['unknown-field']);
  assert.deepEqual(kinds({ ...calendar, sources: [{ id: 'cal', kind: 'calendar', calendars: [], days: 9, automations: true }] }), ['range']);
  assert.deepEqual(kinds({ ...calendar, sources: [{ id: 'cal', kind: 'calendar', calendars: [], days: 2, automations: 'yes' }] }), ['type']);
  // Its rows as to-dos or as an agenda: only a list draws them so.
  assert.deepEqual(kinds({ ...todos, view: { form: 'list', mode: 'kanban' } }), ['type']);
  const memory = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-memory')!) as unknown as Record<string, unknown>;
  assert.deepEqual(kinds({ ...memory, view: { form: 'bars', mode: 'todo' } }), ['form']);
  // Read only in sight, every minute and every five, never under 30 seconds; nothing to allow in Mozel (macOS asks).
  const checked = checkWidget({ ...todos, refresh: { every: 'live', while: 'in-sight' } });
  assert.ok(checked.ok);
  if (checked.ok) assert.equal(checked.value.refresh.every, '1m');
  assert.deepEqual(permissionsOf(BUILT_IN.find((spec) => spec.id === 'w-todos')!).keys, []);
  // Never in the background: only while a window shows the board, as Mozel's own measures.
  assert.deepEqual(kinds({ ...calendar, refresh: { every: '5m', while: 'open' } }), ['refresh']);
  // A board saved before (without them) loads as it was, and one with them too.
  const before = checkBoard(defaultBoard());
  assert.ok(before.ok);
  const both = checkBoard({ ...defaultBoard(), widgets: [...defaultBoard().widgets, todos, calendar] });
  assert.ok(both.ok, JSON.stringify(both));
  // Not in the order the board names: they go at its end, at their own size (L).
  if (both.ok) {
    assert.deepEqual(both.value.order.slice(-2), ['w-todos', 'w-calendar']);
    for (const id of ['w-todos', 'w-calendar']) assert.equal(sizeOfPart(both.value, id), 'L');
  }
});

test('the to-dos and the calendar are offered Small too, kept at Small when read back; another list is not', () => {
  const calendar = structuredClone(BUILT_IN.find((one) => one.id === 'w-calendar')!);
  const todos = structuredClone(BUILT_IN.find((one) => one.id === 'w-todos')!);
  assert.deepEqual(sizesOf({ widgets: [calendar, todos] }, 'w-calendar'), ['S', 'M', 'L', 'W', 'XL']);
  assert.deepEqual(sizesOf({ widgets: [calendar, todos] }, 'w-todos'), ['S', 'M', 'L', 'W', 'XL']);
  calendar.layout = { size: 'S' };
  todos.layout = { size: 'S' };
  assert.equal(checkWidget(calendar).ok, true);
  const read = checkBoard({ ...defaultBoard(), order: [...defaultBoard().order, 'w-calendar', 'w-todos'], widgets: [...defaultBoard().widgets, calendar, todos] });
  assert.ok(read.ok);
  if (read.ok) for (const id of ['w-calendar', 'w-todos']) assert.equal(read.value.widgets.find((one) => one.id === id)!.layout.size, 'S');
  // A list that is neither keeps its form's sizes: Medium and up.
  const list = { ...structuredClone(calendar), id: 'w-u-list', view: { form: 'list' as const } };
  assert.equal(checkWidget(list).ok, false);
  assert.deepEqual(SIZES_OF.list, ['M', 'L', 'W', 'XL']);
});

test('Plan usage names any provider by its id (2026-12-04): all, Claude Code’s and Codex’s old names, Gemini, OpenCode; not a sentence', () => {
  const plan = (program: unknown): Record<string, unknown> => {
    const spec = structuredClone(BUILT_IN.find((one) => one.id === 'w-plan')!) as unknown as Record<string, unknown>;
    (spec['sources'] as Array<Record<string, unknown>>)[0]!['program'] = program;
    return spec;
  };
  for (const program of ['all', 'claude-code', 'codex', 'gemini', 'opencode', 'qwen']) assert.deepEqual(codes(plan(program)), [], program);
  assert.deepEqual(codes(plan('Gemini CLI')), ['range $.sources[0].program']);
  assert.deepEqual(codes(plan(3)), ['range $.sources[0].program']);
});
