// What a widget's data says of itself for the dashboard's styles (shared/widget-words.ts, shared/dash-styles.ts):
// the sentence of its state, when it was read and how often, where it comes from, how much it
// calls for the user, the family of its source; and the five styles with their default.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanDashboardName, DASH_STYLES, DASH_STYLE_SAYS, DASHBOARD_NAME_MAX, DEFAULT_DASH_STYLE, dashboardName, dashStyleOf, rowsFewer } from '../src/shared/dash-styles.ts';
import { asOfWords, attentionOf, formatParts, formatted, leadOf, sourceFamilyOf, sourceWords } from '../src/shared/widget-words.ts';
import { BUILT_IN, type ItemsData, type WidgetData, type WidgetSpec, type WidgetState } from '../src/shared/widgets.ts';

const NOW = new Date(2026, 10, 22, 9, 5, 40).getTime();
const AT = new Date(2026, 10, 22, 9, 5).getTime();
const built = (id: string): WidgetSpec => structuredClone(BUILT_IN.find((spec) => spec.id === id)!);
const state = (data: WidgetData | null, extra: Partial<WidgetState> = {}): WidgetState => ({ id: 'w', data, at: data ? AT : null, reading: false, error: null, why: null, ask: null, notes: [], ...extra });
const iso = (daysAgo: number): string => new Date(NOW - daysAgo * 86_400_000).toISOString();

test('the five styles, in the order the user chose them, Quiet Desk the default; anything else reads as the default', () => {
  assert.deepEqual([...DASH_STYLES], ['quiet-desk', 'star-chart', 'mission', 'morning-paper', 'sumi-night']);
  assert.deepEqual(DASH_STYLES.map((style) => DASH_STYLE_SAYS[style].name), ['Quiet Desk', 'Star Chart', 'Mission', 'Morning Paper', 'Sumi Night']);
  assert.equal(DEFAULT_DASH_STYLE, 'quiet-desk');
  assert.equal(dashStyleOf('mission'), 'mission');
  for (const raw of [undefined, null, 'today', 'Mission', 3, {}]) assert.equal(dashStyleOf(raw), 'quiet-desk', JSON.stringify(raw) ?? 'undefined');
  // Mission's foot takes a line from a list.
  assert.deepEqual(DASH_STYLES.map(rowsFewer), [0, 0, 1, 0, 0]);
});

test('figures keep their formats (moved from the renderer unchanged)', () => {
  assert.deepEqual(formatParts(1_240_000, 'compact'), ['1.24', 'M']);
  assert.deepEqual(formatParts(412_000, 'compact'), ['412', 'k']);
  assert.deepEqual(formatParts(2_100_000_000, 'bytes'), ['2.1', 'GB']);
  assert.deepEqual(formatParts(1_200_000, 'rate'), ['1.2', 'MB/s']);
  assert.deepEqual(formatParts(null, 'compact'), ['—', '']);
  assert.equal(formatted(84, 'percent'), '84%');
  assert.equal(formatted(4_500_000, 'compact', ''), '4.50M');
});

test('how much a widget calls for the user: a question or a row that needs you, a failed read, an old value, a near limit, nothing', () => {
  const prs = built('w-prs');
  const items = (...rows: Array<{ status?: string; tags?: string[] }>): WidgetData => ({ shape: 'items', items: rows.map((row, i) => ({ key: String(i), title: `t${i}`, ...row })) as never, at: '' });
  assert.equal(attentionOf(prs, state(items({ status: 'ok' }), { ask: { key: 'program:gh', says: 'Allow?' } }), NOW), 'needs-you');
  assert.equal(attentionOf(prs, state(items({ status: 'ok' }), { error: 'gh is not signed in' }), NOW), 'failed');
  assert.equal(attentionOf(prs, state(items({ status: 'ok' }), { at: NOW - 3 * 3_600_000 }), NOW), 'old');
  assert.equal(attentionOf(prs, state(items({ status: 'ok' }, { status: 'needs-you' })), NOW), 'needs-you');
  assert.equal(attentionOf(prs, state(items({ status: 'failing' })), NOW), 'needs-you');
  assert.equal(attentionOf(prs, state(items({ status: 'warning' }, { status: 'ok' })), NOW), 'look');
  assert.equal(attentionOf(prs, state(items({ status: 'ok' }, { status: 'draft' })), NOW), 'none');
  assert.equal(attentionOf(built('w-advisories'), state(items({ tags: ['Critical'] }, { tags: ['High'] })), NOW), 'needs-you');
  assert.equal(attentionOf(built('w-advisories'), state(items({ tags: ['High'] })), NOW), 'look');
  const plan = built('w-plan');
  const meter = (...values: number[]): WidgetData => ({ shape: 'categories', unit: 'percent', items: values.map((value, i) => ({ key: String(i), label: `r${i}`, value, limit: 100 })), at: '' });
  assert.equal(attentionOf(plan, state(meter(12, 84)), NOW), 'look');
  assert.equal(attentionOf(plan, state(meter(12, 100)), NOW), 'needs-you');
  assert.equal(attentionOf(plan, state(meter(12, 40)), NOW), 'none');
  // A ranking with no limits, and nothing read yet, call for nothing.
  assert.equal(attentionOf(built('w-memory'), state({ shape: 'categories', unit: 'bytes', items: [{ key: 'a', label: 'Agents', value: 9e9 }], at: '' }, { at: NOW - 5_000 }), NOW), 'none');
  assert.equal(attentionOf(prs, state(null, { reading: true }), NOW), 'none');
});

test('the family of each source, for its crest: the program, Mozel, the network, plans and advisories, the web, a model', () => {
  assert.deepEqual(
    BUILT_IN.map((spec) => [spec.id, sourceFamilyOf(spec)]),
    [
      ['w-prs', 'program'],
      ['w-tokens-today', 'mozel'],
      ['w-plan', 'plans'],
      ['w-tokens-daily', 'mozel'],
      ['w-memory', 'mozel'],
      ['w-network', 'net'],
      ['w-advisories', 'plans'],
      ['w-kev', 'web'],
      ['w-todos', 'todos'],
      ['w-calendar', 'calendar'],
    ],
  );
  const text: WidgetData = { shape: 'text', paragraphs: [{ text: 'x', sources: [] }], sources: [], writtenBy: { program: 'claude', model: 'Haiku 4.5' }, at: '' };
  assert.equal(sourceFamilyOf({ ...built('w-kev'), shape: 'text', view: { form: 'text' } }, text), 'model');
  assert.equal(sourceFamilyOf({ ...built('w-kev'), model: { use: 'light', caps: { tokensPerRun: 10_000, runsPerDay: 1 } } } as WidgetSpec), 'model');
});

test('when it was read and how often: the time today, the day before today; Live, Daily, By hand and every other interval', () => {
  const data: WidgetData = { shape: 'value', value: 1, unit: 'count', at: '' };
  assert.equal(asOfWords(built('w-prs'), state(data), NOW), 'As of 9:05 · Every 15 min');
  assert.equal(asOfWords(built('w-memory'), state(data), NOW), 'As of 9:05 · Live');
  assert.equal(asOfWords(built('w-kev'), state(data, { at: new Date(2026, 10, 20, 18, 0).getTime() }), NOW), 'As of Nov 20 · Every 6 h');
  assert.equal(asOfWords({ ...built('w-kev'), refresh: { every: '1d', at: '08:00' } }, state(data), NOW), 'As of 9:05 · Daily');
  assert.equal(asOfWords({ ...built('w-kev'), refresh: { every: 'manual' } }, state(data), NOW), 'As of 9:05 · By hand');
  assert.equal(asOfWords(built('w-prs'), state(null), NOW), null);
});

test('where it comes from, in a few words, for each of Mozel’s own widgets and for a model’s text', () => {
  assert.deepEqual(BUILT_IN.map((spec) => sourceWords(spec)), [
    'gh, as you, in your projects',
    'Mozel, from today’s turns',
    'Your agents and hosts, as they report it',
    'Mozel, from the turns of 14 days',
    'Mozel, by process tree',
    'Mozel, open connections, roughly',
    'gh advisories, matched to your lockfiles',
    'cisa.gov',
    'Reminders, every list',
    'Calendar, every calendar',
  ]);
  // Elsewhere (Windows, Linux) Mozel's own list and calendar.
  assert.equal(sourceWords(built('w-todos'), null, 'own'), 'Mozel’s own list');
  assert.equal(sourceWords(built('w-calendar'), null, 'own'), 'Mozel’s own calendar');
  assert.equal(sourceWords({ ...built('w-todos'), sources: [{ id: 'todos', kind: 'todos', lists: ['a', 'b'] }] }), 'Reminders, 2 lists');
  assert.equal(sourceWords({ ...built('w-prs'), projects: { mode: 'chosen', chosen: ['p-aaaaaa', 'p-bbbbbb', 'p-cccccc'] } }), 'gh, as you, in 3 projects');
  const text: WidgetData = { shape: 'text', paragraphs: [{ text: 'x', sources: [1] }], sources: [{ title: 'a', url: 'https://a.example' }, { title: 'b', url: 'https://b.example' }], writtenBy: { program: 'claude', model: 'Haiku 4.5' }, at: '' };
  assert.equal(sourceWords(built('w-kev'), text), 'Haiku 4.5 over 2 sources');
});

test('the state in one sentence, made from the data of each form', () => {
  const list = (rows: Array<Record<string, unknown>>): WidgetData => ({ shape: 'items', items: rows.map((row, i) => ({ key: String(i), title: `#${i}`, ...row })) as unknown as ItemsData['items'], at: '' });
  const prs = built('w-prs');
  assert.equal(leadOf(prs, state(list([{ status: 'needs-you' }, { status: 'failing' }, { status: 'ok' }])), NOW), '1 needs you, 1 is failing');
  assert.equal(leadOf(prs, state(list([{ status: 'needs-you' }, { status: 'needs-you' }])), NOW), '2 need you');
  assert.equal(leadOf(prs, state(list([{ status: 'ok' }, { status: 'draft' }, { status: 'running' }])), NOW), 'None of the 3 needs you');
  const adv = built('w-advisories');
  assert.equal(leadOf(adv, state(list([{ title: 'tinyzip 0.9.2', subtitle: 'said', tags: ['critical'] }, { tags: ['high'] }])), NOW), 'One critical: tinyzip 0.9.2 in said');
  assert.equal(leadOf(adv, state(list([{ tags: ['high'] }, { tags: ['moderate'] }])), NOW), '1 high, none critical');
  const kev = built('w-kev');
  assert.equal(leadOf(kev, state(list([{ time: iso(1) }, { time: iso(3) }, { time: iso(5) }, { time: iso(40) }])), NOW), `3 added since ${new Date(NOW - 5 * 86_400_000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`);
  assert.equal(leadOf(built('w-tokens-today'), state({ shape: 'value', value: 412_000, unit: 'tokens', delta: { value: 18, vs: 'yesterday', good: 'neither' }, at: '' }), NOW), '412k, up 18 % on yesterday');
  assert.equal(leadOf(built('w-tokens-today'), state({ shape: 'value', value: 1_240_000, unit: 'tokens', at: '' }), NOW), '1.24M');
  const plan = built('w-plan');
  assert.equal(leadOf(plan, state({ shape: 'categories', unit: 'percent', items: [{ key: 'a', label: '5h', value: 62, limit: 100, group: 'Claude Code · Max plan' }, { key: 'b', label: 'Week', value: 84, limit: 100, group: 'Claude Code · Max plan' }], at: '' }), NOW), 'Claude Code’s week is at 84 %');
  assert.equal(leadOf(plan, state({ shape: 'categories', unit: 'percent', items: [{ key: 'a', label: 'Week', value: 41, limit: 100 }, { key: 'b', label: 'Codex', value: 88, limit: 100 }], at: '' }), NOW), 'Codex is at 88 % of its limit');
  assert.equal(leadOf(plan, state({ shape: 'categories', unit: 'percent', items: [{ key: 'b', label: 'Codex', value: 100, limit: 100 }], at: '' }), NOW), 'Codex has reached its limit');
  assert.equal(leadOf(built('w-memory'), state({ shape: 'categories', unit: 'bytes', items: [{ key: 'a', label: 'Agents', value: 2.1e9 }, { key: 'b', label: 'Browsing', value: 1.6e9 }], at: '' }, { at: NOW - 5_000 }), NOW), 'Agents first, with 2.1 GB of 3.7 GB');
  // The whole is named only where it reads as more than the first.
  assert.equal(leadOf(built('w-memory'), state({ shape: 'categories', unit: 'bytes', items: [{ key: 'a', label: 'Mozel itself', value: 1.0e9 }, { key: 'b', label: 'Other programs', value: 147e3 }], at: '' }, { at: NOW - 5_000 }), NOW), 'Mozel itself first, with 1.0 GB');
  assert.equal(leadOf(built('w-network'), state({ shape: 'categories', unit: 'bytes/s', items: [{ key: 'a', label: 'Browsing', value: 1.2e6 }, { key: 'b', label: 'Agents', value: 3.4e5 }], at: '' }, { at: NOW - 5_000 }), NOW), 'Browsing first, with 1.2 MB/s now');
  const days = ['Nov 9', 'Nov 10', 'Nov 11'];
  assert.equal(leadOf(built('w-tokens-daily'), state({ shape: 'series', unit: 'tokens', x: 'time', series: [{ key: 'v', label: 'v', points: days.map((x, i) => ({ x, y: [1e6, 3e6, 0.5e6][i]! })) }], at: '' }), NOW), '4.50M in 3 days, most on Nov 10');
});

test('no sentence before the first read, after a failure, for an old or empty value, a question, or a model’s own text', () => {
  const prs = built('w-prs');
  const one: WidgetData = { shape: 'items', items: [{ key: 'a', title: 'a', status: 'needs-you' }], at: '' };
  assert.equal(leadOf(prs, state(null, { reading: true }), NOW), null);
  assert.equal(leadOf(prs, state(one, { error: 'gh is not signed in' }), NOW), null);
  assert.equal(leadOf(prs, state(one, { at: NOW - 3 * 3_600_000 }), NOW), null);
  assert.equal(leadOf(prs, state({ shape: 'items', items: [], at: '' }), NOW), null);
  assert.equal(leadOf(prs, state(one, { ask: { key: 'program:gh', says: 'Allow?' } }), NOW), null);
  const text: WidgetData = { shape: 'text', paragraphs: [{ text: 'x', sources: [] }], sources: [], at: '' };
  assert.equal(leadOf({ ...prs, shape: 'text', view: { form: 'text' } }, state(text), NOW), null);
});

test('to-dos and the agenda: their sentences, how much they call for the user, and a widget macOS does not let read', () => {
  const todos = built('w-todos');
  const calendar = built('w-calendar');
  const items = (...rows: Array<Record<string, unknown>>): WidgetData => ({ shape: 'items', items: rows.map((row, i) => ({ key: `r:${i}`, title: `t${i}`, ...row })), at: '' });
  const today = '2026-11-22';
  // "3 due today, 1 overdue"; nothing today but later; all done; an empty list says nothing.
  assert.equal(leadOf(todos, state(items({ time: today }, { time: today }, { time: new Date(2026, 10, 22, 17).toISOString() }, { time: '2026-11-20' }, { time: '2026-11-25' })), NOW), '3 due today, 1 overdue');
  assert.equal(leadOf(todos, state(items({ time: '2026-11-20' })), NOW), '1 overdue');
  assert.equal(leadOf(todos, state(items({ time: '2026-11-25' }, {})), NOW), 'Nothing due today, 1 later');
  assert.equal(leadOf(todos, state(items({ time: today, done: true })), NOW), 'All done');
  assert.equal(leadOf(todos, state(items({})), NOW), 'Nothing due today');
  assert.equal(leadOf(todos, state(items()), NOW), null);
  assert.equal(attentionOf(todos, state(items({ time: '2026-11-20' })), NOW), 'needs-you');
  assert.equal(attentionOf(todos, state(items({ time: today })), NOW), 'look');
  assert.equal(attentionOf(todos, state(items({ time: '2026-11-25' })), NOW), 'none');
  // The agenda: now and until when; the next and how long until it; later today, tomorrow; an automation "runs".
  const at = (hour: number, minute = 0, day = 22): string => new Date(2026, 10, day, hour, minute).toISOString();
  assert.match(leadOf(calendar, state(items({ time: at(9), end: at(9, 30), sign: 'event', title: 'Standup' })), NOW)!, /^Now: Standup, until 9:30( AM)?$/);
  assert.equal(leadOf(calendar, state(items({ time: at(9, 30), end: at(10), sign: 'event' })), NOW), 'Next: t0 in 25 min');
  assert.equal(leadOf(calendar, state(items({ time: at(9, 30), sign: 'automation' })), NOW), 'Next: t0 runs in 25 min');
  assert.match(leadOf(calendar, state(items({ time: at(14), end: at(15), sign: 'event' })), NOW)!, /^Next: t0 at (2:00 PM|14:00)$/);
  assert.match(leadOf(calendar, state(items({ time: at(9, 30, 23), end: at(10, 0, 23), sign: 'event' })), NOW)!, /^Next: t0 tomorrow at (9:30 AM|9:30)$/);
  assert.equal(leadOf(calendar, state(items({ time: new Date(2026, 10, 22).toISOString(), end: new Date(2026, 10, 23).toISOString(), allDay: true, sign: 'event' })), NOW), 'Today: t0');
  assert.equal(attentionOf(calendar, state(items({ time: at(9), end: at(9, 30), sign: 'event' })), NOW), 'look');
  assert.equal(attentionOf(calendar, state(items({ time: at(9, 15), end: at(9, 30), sign: 'event' })), NOW), 'look');
  assert.equal(attentionOf(calendar, state(items({ time: at(11), end: at(12), sign: 'event' })), NOW), 'none');
  // macOS not asked yet: it needs you; denied or restricted: it could not be read; no sentence either way.
  assert.equal(attentionOf(todos, state(null, { access: { service: 'reminders', status: 'not-determined' } }), NOW), 'needs-you');
  assert.equal(attentionOf(calendar, state(null, { access: { service: 'calendars', status: 'denied' } }), NOW), 'failed');
  assert.equal(leadOf(todos, state(null, { access: { service: 'reminders', status: 'denied' } }), NOW), null);
});

test('the dashboard’s name: the user’s, on one line and at most 40 characters; empty, or only spaces, is Dashboard', () => {
  assert.equal(dashboardName(''), 'Dashboard');
  assert.equal(dashboardName(null), 'Dashboard');
  assert.equal(dashboardName('   '), 'Dashboard');
  assert.equal(dashboardName('  Morning\n desk '), 'Morning desk');
  assert.equal(cleanDashboardName('朝の  机'), '朝の 机');
  const long = 'x'.repeat(DASHBOARD_NAME_MAX + 10);
  assert.equal(cleanDashboardName(long).length, DASHBOARD_NAME_MAX);
  // Counted in characters, not code units: a name of emoji is not cut in half.
  assert.equal([...cleanDashboardName('🌅'.repeat(50))].length, DASHBOARD_NAME_MAX);
});
