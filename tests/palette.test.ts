import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paletteAnswer, paletteResults, type PaletteSources } from '../src/main/palette.ts';
import type { Item } from '../src/shared/ipc.ts';

const items: Item[] = [
  {
    kind: 'web',
    id: 'a',
    url: 'https://github.com/acme/atlas',
    title: 'acme/atlas',
    favicon: null,
    pinned: false,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    crashed: false,
    error: null,
    audible: false,
    muted: false,
    video: false,
    pip: false,
    zoom: 100,
    asleep: false,
    poppedOut: false,
    customTitle: null,
    pinnedUrl: null, favoriteId: null, bookmarkId: null, agent: null,
  },
  { kind: 'terminal', id: 't', sessionId: 's1', title: 'zsh', pinned: false, presetId: 'shell', cwd: '/Users/x', tmuxName: null },
];

function sources(overrides: Partial<PaletteSources> = {}): PaletteSources {
  return {
    items,
    activeItemId: 'a',
    history: (query, limit) =>
      [{ url: 'https://developer.mozilla.org/', title: 'MDN Web Docs', lastVisit: Date.now(), visits: 3 }]
        .filter((e) => `${e.title} ${e.url}`.toLowerCase().includes(query.toLowerCase()))
        .slice(0, limit),
    searchTemplate: 'https://www.google.com/search?q=%s',
    ...overrides,
  };
}

test('empty query lists the row of new things, then recent history, and no other commands', () => {
  const results = paletteResults('', 'new', sources());
  assert.deepEqual(results.slice(0, 4).map((r) => r.tile), ['Terminal', 'Board', 'Quick Chat', 'Agent']);
  assert.ok(results.some((r) => r.icon === 'history'));
  assert.equal(results.some((r) => r.action.kind === 'command' && r.tile === undefined), false);
  // A command is still matched by its name.
  assert.ok(paletteResults('new terminal', 'new', sources()).some((r) => r.action.kind === 'command' && r.title === 'New Terminal'));
});

test('a host-like query offers the URL first and a search last', () => {
  const results = paletteResults('example.com', 'new', sources());
  assert.deepEqual(results[0]?.action, { kind: 'url', url: 'https://example.com' });
  assert.deepEqual(results.at(-1)?.action, { kind: 'search', query: 'example.com' });
});

test('words put the search action first, so Enter searches even when tabs match', () => {
  const results = paletteResults('atlas', 'new', sources());
  assert.deepEqual(results[0]?.action, { kind: 'search', query: 'atlas' });
  assert.ok(results.some((r) => r.action.kind === 'item' && r.action.itemId === 'a'));
  assert.equal(results.filter((r) => r.action.kind === 'search').length, 1);
});

test('open items and history match by substring; the active item is skipped in current mode', () => {
  const results = paletteResults('atlas', 'current', sources());
  assert.ok(!results.some((r) => r.action.kind === 'item' && r.action.itemId === 'a'));
  const inNew = paletteResults('atlas', 'new', sources());
  assert.ok(inNew.some((r) => r.action.kind === 'item' && r.action.itemId === 'a'));
  const mdn = paletteResults('mdn', 'new', sources());
  assert.ok(mdn.some((r) => r.icon === 'history' && r.action.kind === 'url' && r.action.url === 'https://developer.mozilla.org/'));
});

test('commands match by title and keywords', () => {
  const results = paletteResults('theme dark', 'new', sources());
  assert.ok(results.some((r) => r.action.kind === 'command' && r.action.command === 'theme-dark'));
  const term = paletteResults('shell', 'new', sources());
  assert.ok(term.some((r) => r.action.kind === 'command' && r.action.command === 'new-terminal'));
});

test('commands for the active web tab and recently closed items appear by keyword', () => {
  const pin = paletteResults('pin tab', 'new', sources());
  assert.ok(pin.some((r) => r.action.kind === 'command' && r.action.command === 'tab-pin' && r.title === 'Pin Tab'));
  const none = paletteResults('pin tab', 'new', sources({ activeItemId: 't' })); // a terminal has no tab commands
  assert.equal(none.some((r) => r.action.kind === 'command' && r.action.command === 'tab-pin'), false);
  const closed = paletteResults('docs', 'new', sources({ closed: [{ itemId: 'x', title: 'Old docs', url: 'https://old.example/docs' }] }));
  const reopen = closed.find((r) => r.action.kind === 'reopen');
  assert.ok(reopen);
  assert.equal(reopen.title, 'Old docs');
  assert.ok(reopen.subtitle.startsWith('Recently closed'));
});

test('paletteAnswer completes a host from favorites or history and knows when to suggest', () => {
  const answer = paletteAnswer('git', 'new', sources({ favorites: [{ id: 'f', url: 'https://github.com/', title: 'GitHub', favicon: null, split: null, folder: null, spaceId: null }], suggestions: true }));
  assert.equal(answer.completion, 'github.com');
  assert.equal(answer.suggestable, true); // one word is still a search; the completion rides along
  const words = paletteAnswer('rust traits', 'new', sources({ suggestions: true, hosts: () => [] }));
  assert.equal(words.completion, null);
  assert.equal(words.suggestable, true);
  assert.equal(paletteAnswer('12*3', 'new', sources({ suggestions: true })).suggestable, false);
  assert.equal(paletteAnswer('12*3', 'new', sources()).results[0]?.title, '= 36');
  // "g rust" is words like any other: Google is the one engine, with no keywords.
  const g = paletteAnswer('g rust', 'new', sources({ suggestions: true }));
  assert.equal(g.suggestable, true);
  assert.equal(g.results[0]?.title, 'Search for “g rust”');
  // Nor is a site search's: "gh rust" is searched whole, with suggestions.
  const site = paletteAnswer('gh rust', 'new', sources({ suggestions: true }));
  assert.equal(site.suggestable, true);
  assert.equal(site.results[0]?.title, 'Search for “gh rust”');
});

test('bookmarks are palette results: open tabs switch, others open the bookmark; splits too', () => {
  const answer = paletteAnswer('atlas', 'new', sources({ bookmarks: [
    { id: 'b1', url: 'https://github.com/acme/atlas', title: 'atlas repo', favicon: null, folder: 'Dev', split: null, spaceId: 's' },
    { id: 'b2', url: 'https://atlas.example/docs', title: 'atlas docs', favicon: null, folder: null, split: null, spaceId: 's' },
    { id: 'b3', url: '', title: 'atlas split', favicon: null, folder: null, split: { name: 'atlas split', root: { kind: 'split', id: 's', direction: 'row', ratio: 0.5, a: { kind: 'leaf', value: { kind: 'web', url: 'https://a.example', title: 'A' } }, b: { kind: 'leaf', value: { kind: 'web', url: 'https://b.example', title: 'B' } } } }, spaceId: 's' },
  ] }));
  const marks = answer.results.filter((r) => r.id.startsWith('bm:'));
  assert.equal(marks.length, 3);
  assert.deepEqual(marks.map((r) => r.action), [{ kind: 'item', itemId: 'a' }, { kind: 'bookmark', bookmarkId: 'b2' }, { kind: 'bookmark', bookmarkId: 'b3' }]);
  assert.ok(marks[0]?.subtitle.startsWith('Switch to'));
  assert.ok(marks[2]?.subtitle.includes('split'));
});

test('a favorite that is a split or a folder is offered as itself, not as an address to go to', () => {
  const split = { name: 'Pair', root: { kind: 'split' as const, id: 's', direction: 'row' as const, ratio: 0.5, a: { kind: 'leaf' as const, value: { kind: 'web' as const, url: 'https://a.example/', title: 'A' } }, b: { kind: 'leaf' as const, value: { kind: 'terminal' as const, presetId: 'shell', cwd: '/tmp', title: 'zsh' } } } };
  const favorites = [
    { id: 'f-split', url: '', title: 'Pair', favicon: null, split, folder: null, spaceId: null },
    { id: 'f-folder', url: '', title: 'Reading', favicon: null, split: null, folder: { name: 'Reading', members: [{ kind: 'tab' as const, slot: { kind: 'web' as const, url: 'https://b.example/', title: 'B' } }, { kind: 'split' as const, split }] }, spaceId: null },
    { id: 'f-page', url: 'https://c.example/', title: 'Page', favicon: null, split: null, folder: null, spaceId: null },
  ];
  // With nothing typed they are not offered (they stand in the sidebar; ⌘T's empty field is the way in to new things).
  assert.deepEqual(paletteAnswer('', 'new', sources({ favorites })).results.filter((r) => r.id.startsWith('f:')), []);
  // Matched by name, each as itself.
  assert.deepEqual(paletteAnswer('pa', 'new', sources({ favorites })).results.filter((r) => r.id.startsWith('f:')).map((r) => [r.title, r.subtitle, r.action]), [
    ['Pair', 'Favorite · split of 2', { kind: 'favorite', favoriteId: 'f-split' }],
    ['Page', 'Favorite · c.example', { kind: 'url', url: 'https://c.example/' }],
  ]);
  // Typed: matched by name, and two of them are never taken for the same address (both have none).
  const typed = paletteAnswer('rea', 'new', sources({ favorites })).results.filter((r) => r.id.startsWith('f:'));
  assert.deepEqual(typed.map((r) => r.action), [{ kind: 'favorite', favoriteId: 'f-folder' }]);
  const both = paletteAnswer('p', 'new', sources({ favorites })).results.filter((r) => r.id.startsWith('f:'));
  assert.deepEqual(both.map((r) => r.title).sort(), ['Page', 'Pair']);
});

test('what was said in a conversation with an agent is a palette result: the line, whose it is, and the way to it', () => {
  const asked: Array<[string, number]> = [];
  const said: PaletteSources['said'] = (query, limit) => {
    asked.push([query, limit]);
    return query.includes('parser') ? [{ itemId: 'c1', title: 'Fix the parser', entry: 'e7', line: '…the parser now splits on semicolons too…' }] : [];
  };
  const results = paletteResults('parser semicolons', 'new', sources({ said }));
  const hit = results.find((result) => result.action.kind === 'said');
  assert.deepEqual(hit, { id: 'said:c1:0', title: '…the parser now splits on semicolons too…', subtitle: 'Said in “Fix the parser”', icon: 'bot', action: { kind: 'said', itemId: 'c1', entry: 'e7', query: 'parser semicolons' } });
  assert.deepEqual(asked, [['parser semicolons', 4]]);
  // Nothing was said of it: no such row; and a palette that knows of no conversations is as it was.
  assert.equal(paletteResults('zebra', 'new', sources({ said })).some((result) => result.action.kind === 'said'), false);
  assert.equal(paletteResults('parser', 'new', sources()).some((result) => result.action.kind === 'said'), false);
});

test('a script of the user’s own for the project of the conversation in front is offered by its name, and run beside that conversation', () => {
  const conversation: Item = { kind: 'agent', id: 'c', threadId: 'th', title: 'Fix the parser', pinned: false, presetId: 'claude', cwd: '/work/atlas' };
  const scripts = { project: 'atlas', list: [{ id: 'own-1', name: 'Clean', command: 'npm run clean' }, { id: 'own-2', name: 'Serve the docs', command: 'python3 -m http.server' }] };
  const offered = (query: string, active = 'c') =>
    paletteResults(query, 'new', sources({ items: [...items, conversation], activeItemId: active, scripts }))
      .filter((result) => result.action.kind === 'script')
      .map((result) => [result.title, result.subtitle, JSON.stringify(result.action)]);
  assert.deepEqual(offered('clean'), [['Run “Clean”', 'A script of atlas · npm run clean', JSON.stringify({ kind: 'script', itemId: 'c', scriptId: 'own-1' })]]);
  // By "run", by its command; not with an empty query.
  assert.deepEqual(offered('run').map(([title]) => title), ['Run “Clean”', 'Run “Serve the docs”']);
  assert.deepEqual(offered('http.server').map(([title]) => title), ['Run “Serve the docs”']);
  assert.deepEqual(offered(''), []);
  // Only while a conversation is in front: there is nothing to run beside otherwise.
  assert.deepEqual(offered('clean', 't'), []);
});
