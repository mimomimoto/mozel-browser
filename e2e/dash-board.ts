// A board for the dashboard's styles: the pull requests at L beside the Launcher, the tokens of today and the plan at S,
// then the days, Memory and Network (Mozel's own, measured), the advisories, the exploited list and a model's digest
// at M. Each widget but Memory and Network reads a test source (MOZEL_WIDGET_FIXTURES), so that nothing leaves the
// machine; `write` puts the board and the fixtures where a profile and the launch expect them.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BUILT_IN } from '../src/shared/widgets.ts';

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const test = (id: string, title: string, shape: string, form: string, size: string, view: Record<string, unknown> = {}, every = '1h') => ({
  spec: 'mozel.widget/1',
  id,
  title,
  projects: { mode: 'all' },
  sources: [{ id: 'f', kind: 'test', name: id }],
  model: { use: 'none' },
  transform: [],
  shape,
  view: { form, ...view },
  refresh: { every, while: 'open' },
  alerts: [],
  layout: { size },
  words: { empty: `Nothing for ${title}` },
});

const DAYS = ['Nov 9', 'Nov 10', 'Nov 11', 'Nov 12', 'Nov 13', 'Nov 14', 'Nov 15', 'Nov 16', 'Nov 17', 'Nov 18', 'Nov 19', 'Nov 20', 'Nov 21', 'Today'];
const TOKENS = [182, 240, 310, 205, 120, 98, 140, 388, 452, 501, 612, 470, 349, 412];

/** The widgets' data, by the name of their test source. */
export function fixtures(): Record<string, { data: unknown }> {
  const at = new Date().toISOString();
  const pr = (status: string, title: string, subtitle: string, since: number) => ({ key: title, title, subtitle, status, time: ago(since) });
  return {
    'w-prs': {
      data: {
        shape: 'items',
        items: [
          pr('needs-you', 'Voice mode ends on Escape', 'mozel #29', 12 * MIN),
          pr('failing', 'App Store screenshots', 'said #25', 38 * MIN),
          pr('running', 'Split view keeps its ratio', 'mozel #30', 1 * HOUR),
          pr('ok', 'Dashboard styles as a setting', 'mozel #31', 2 * HOUR),
          pr('waiting', 'Widget on the Lock Screen', 'said #24', 3 * HOUR),
          pr('draft', 'Night routes', 'lost-streets #7', 5 * HOUR),
          pr('ok', 'Passwords through AutoFill', 'mozel #28', 1 * DAY),
          pr('ok', 'Haptics on save', 'said #23', 2 * DAY),
          pr('waiting', 'Tile cache for the map', 'lost-streets #6', 3 * DAY),
          pr('ok', 'Reader mode keeps the font', 'mozel #27', 4 * DAY),
          pr('ok', 'Offline tiles', 'lost-streets #5', 5 * DAY),
          pr('draft', 'Agents as dust', 'mozel #26', 6 * DAY),
        ],
        at,
      },
    },
    'w-tokens': { data: { shape: 'value', value: 412_000, unit: 'tokens', delta: { value: 18, vs: 'yesterday', good: 'neither' }, trail: TOKENS.slice(-7).map((v) => v * 1000), at } },
    'w-plan': {
      data: {
        shape: 'categories',
        unit: 'percent',
        items: [
          { key: '5h', label: '5 h', value: 62, limit: 100, note: 'Resets 2:00 PM' },
          { key: 'week', label: 'Week', value: 41, limit: 100 },
          { key: 'codex', label: 'Codex', value: 88, limit: 100 },
        ],
        at,
      },
    },
    'w-daily': { data: { shape: 'series', unit: 'tokens', x: 'time', series: [{ key: 'value', label: 'Tokens a day', points: DAYS.map((x, i) => ({ x, y: TOKENS[i]! * 1000 })) }], at } },
    'w-adv': {
      data: {
        shape: 'items',
        items: [
          { key: 'a', title: 'tinyzip 0.9.2', subtitle: 'said', tags: ['critical'], time: ago(2 * HOUR) },
          { key: 'b', title: 'fastqs 2.1.0', subtitle: 'mozel', tags: ['high'], time: ago(5 * HOUR) },
          { key: 'c', title: 'yamlish 4.0.1', subtitle: 'mozel', tags: ['moderate'], time: ago(1 * DAY) },
          { key: 'd', title: 'colorette 2.0.19', subtitle: 'lost-streets', tags: ['low'], time: ago(3 * DAY) },
        ],
        at,
      },
    },
    'w-kev': {
      data: {
        shape: 'items',
        items: [
          { key: 'a', title: 'Northwind VPN gateway', subtitle: 'CVE-2026-31220', time: ago(2 * DAY) },
          { key: 'b', title: 'Contoso Mail server', subtitle: 'CVE-2026-29871', time: ago(3 * DAY) },
          { key: 'c', title: 'Fabrikam router OS', subtitle: 'CVE-2026-30104', time: ago(4 * DAY) },
          { key: 'd', title: 'Adatum print service', subtitle: 'CVE-2026-28555', time: ago(5 * DAY) },
        ],
        at,
      },
    },
    'w-digest': {
      data: {
        shape: 'text',
        paragraphs: [
          { text: 'tinyzip 0.9.2 in said has a critical advisory; 0.9.3 fixes it.', sources: [1] },
          { text: 'fastqs 2.1.0 (high) is in mozel and said; no fixed version yet.', sources: [2] },
          { text: 'Two were added to the exploited list; none is in your projects.', sources: [3, 4] },
        ],
        sources: [1, 2, 3, 4].map((n) => ({ title: `Source ${n}`, url: `https://example.com/${n}` })),
        writtenBy: { program: 'claude', model: 'Haiku 4.5' },
        tokens: 6200,
        at,
      },
    },
  };
}

/** The board, in its reference order. */
export function board(): unknown {
  const memory = BUILT_IN.find((spec) => spec.id === 'w-memory')!;
  const network = BUILT_IN.find((spec) => spec.id === 'w-network')!;
  const widgets = [
    test('w-prs', 'Open pull requests', 'items', 'list', 'L', { format: { time: 'ago' } }, '15m'),
    test('w-tokens', 'Tokens today', 'value', 'number', 'S', { format: { value: 'compact' } }, '1h'),
    test('w-plan', 'Plan usage', 'categories', 'meter', 'S', { format: { value: 'percent' } }, '5m'),
    test('w-daily', 'Tokens a day', 'series', 'columns', 'M', { highlight: { field: 'x', equals: 'last' }, format: { y: 'compact' } }, '1h'),
    structuredClone(memory),
    structuredClone(network),
    test('w-adv', 'Advisories in my projects', 'items', 'list', 'M', { format: { time: 'ago' } }, '1h'),
    test('w-kev', 'Exploited, newest', 'items', 'list', 'M', { format: { time: 'date' } }, '6h'),
    test('w-digest', 'Security morning', 'text', 'text', 'M', {}, '6h'),
  ];
  return { board: { spec: 'mozel.dashboard/1', launcher: { size: 'M' }, order: ['w-prs', 'launcher', 'w-tokens', 'w-plan', 'w-daily', 'w-memory', 'w-network', 'w-adv', 'w-kev', 'w-digest'], widgets, blocks: [] } };
}

/** Writes the board into a profile and the fixtures beside it; returns the fixtures' file for MOZEL_WIDGET_FIXTURES. */
export function write(profile: string, base: string): string {
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, 'dashboard.json'), JSON.stringify(board()));
  const file = path.join(base, `dash-fixtures-${path.basename(profile)}.json`);
  writeFileSync(file, JSON.stringify(fixtures()));
  return file;
}
