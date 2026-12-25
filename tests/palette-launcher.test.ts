// ⌘T as the way in to new things: the empty field's row of
// four new things and the recent things of every kind; a kind's word lifts its new thing to the second row; caps per
// kind; the search engine's suggestions after the new and the open things, three at most; asking a new quick chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAPS, kindOf, paletteAnswer, paletteList, readsAsSentence, type PaletteSources } from '../src/main/palette.ts';
import { placeSuggestions } from '../src/shared/suggest-place.ts';
import type { HistoryEntry, Item, WebItem } from '../src/shared/ipc.ts';

const web = (id: string, url: string, title: string): WebItem => ({
  kind: 'web', id, url, title, favicon: null, pinned: false, loading: false, canGoBack: false, canGoForward: false, crashed: false, error: null, audible: false, muted: false,
  video: false, pip: false, zoom: 100, asleep: false, poppedOut: false, customTitle: null, pinnedUrl: null, favoriteId: null, bookmarkId: null, agent: null,
});
const terminal = (id: string, title: string): Item => ({ kind: 'terminal', id, sessionId: `s-${id}`, title, pinned: false, presetId: 'shell', cwd: '/Users/x', tmuxName: null });
const agent = (id: string, title: string): Item => ({ kind: 'agent', id, threadId: `th-${id}`, title, pinned: false, presetId: 'claude', cwd: '/Users/x/p' });
const board = (id: string, title: string): Item => ({ kind: 'board', id, path: `/Users/x/boards/${id}.board`, title, pinned: false });

const items: Item[] = [
  web('w', 'https://github.com/acme/atlas/pulls', 'Pull requests · atlas'),
  terminal('t1', 'zsh — mozel'),
  terminal('t2', 'npm run dev — site'),
  agent('q', 'Rainy weekend in Kyoto'),
  agent('k', "Fix the palette's scroll"),
  board('b', 'Launcher flows'),
];
const at: Record<string, number> = { w: 100, t1: 50, t2: 5, q: 40, k: 20, b: 30 };
const visited: HistoryEntry[] = [
  { url: 'https://news.ycombinator.com/', title: 'Hacker News', lastVisit: 45, visits: 9 },
  { url: 'https://www.electronjs.org/blog/electron-45', title: 'Electron 45 release notes', lastVisit: 35, visits: 2 },
  { url: 'https://ghostty.org/docs', title: 'Ghostty — a fast terminal', lastVisit: 10, visits: 1 },
];

function sources(overrides: Partial<PaletteSources> = {}): PaletteSources {
  return {
    items,
    activeItemId: 'w',
    lastActive: (id) => at[id],
    quickChats: ['q'],
    history: (query, limit) => visited.filter((e) => `${e.title} ${e.url}`.toLowerCase().includes(query.toLowerCase())).slice(0, limit),
    searchTemplate: 'https://www.google.com/search?q=%s',
    ...overrides,
  };
}

test('the empty field: the four new things as tiles (Terminal, Board, Quick Chat, Agent), then six recent things of every kind, the most recent first', () => {
  const results = paletteList('', 'new', sources()).results;
  assert.deepEqual(results.slice(0, 4).map((r) => [r.tile, r.action]), [
    ['Terminal', { kind: 'command', command: 'new-terminal' }],
    ['Board', { kind: 'command', command: 'new-board' }],
    ['Quick Chat', { kind: 'command', command: 'new-quick-chat' }],
    ['Agent', { kind: 'command', command: 'new-agent' }],
  ]);
  const recent = results.slice(4);
  assert.equal(recent.length, CAPS.recent);
  // Terminal 50, page 45, quick chat 40, page 35, board 30, task 20 (the oldest page and terminal are left out; the tab in front is not offered).
  assert.deepEqual(recent.map((r) => [r.title, r.icon]), [
    ['zsh — mozel', 'terminal'],
    ['Hacker News', 'history'],
    ['Rainy weekend in Kyoto', 'chat'],
    ['Electron 45 release notes', 'history'],
    ['Launcher flows', 'board'],
    ["Fix the palette's scroll", 'bot'],
  ]);
  assert.equal(recent.some((r) => r.tile !== undefined), false);
  // Nothing in it is an address or a search to fall into with Return: the row Enter would take is chosen by a key.
  assert.equal(results.some((r) => r.action.kind === 'search'), false);
});

test('two conversations of one name are told apart by their projects; a quick chat has none', () => {
  const named = sources({ items: [agent('k', 'Fix the tests'), agent('m', 'Fix the tests'), agent('q', 'Fix the tests')], activeItemId: null, projectOf: (id) => ({ k: 'atlas', m: 'mozel', q: 'atlas' })[id] ?? null });
  const rows = (query: string): string[] => paletteList(query, 'new', named).results.filter((r) => r.action.kind === 'item').map((r) => r.subtitle);
  assert.deepEqual(rows('fix the tests').sort(), ['Switch to · Agent · atlas', 'Switch to · Agent · mozel', 'Switch to · Quick chat']);
  // The project's name says where; it is not searched for (a word of a title would drown in a project's conversations).
  assert.deepEqual(rows('mozel'), []);
});

test('a kind word lifts its new thing to row 2, right under Enter’s row, with that kind’s open things under it', () => {
  for (const words of ['te', 'term', 'terminal', 'new te', 'shell']) {
    const results = paletteList(words, 'new', sources()).results;
    assert.equal(results[0]?.action.kind, 'search', words);
    assert.deepEqual(results[1]?.action, { kind: 'command', command: 'new-terminal' }, words);
    assert.equal(results[1]?.title, 'New Terminal');
    assert.equal(results.filter((r) => r.action.kind === 'command' && r.action.command === 'new-terminal').length, 1, words);
  }
  assert.deepEqual(paletteList('te', 'new', sources()).results.slice(2, 4).map((r) => r.title), ['zsh — mozel', 'npm run dev — site']);
  assert.deepEqual(paletteList('chat', 'new', sources()).results[1]?.action, { kind: 'command', command: 'new-quick-chat' });
  assert.deepEqual(paletteList('chat', 'new', sources()).results[2]?.title, 'Rainy weekend in Kyoto');
  // "Task" has no new thing of its own: Agent, which it and "task" both lift.
  assert.deepEqual(paletteList('agent', 'new', sources()).results[1]?.action, { kind: 'command', command: 'new-agent' });
  assert.deepEqual(paletteList('bo', 'new', sources()).results[1]?.action, { kind: 'command', command: 'new-board' });
  assert.deepEqual(paletteList('task', 'new', sources()).results[1]?.action, { kind: 'command', command: 'new-agent' });
  assert.deepEqual(paletteList('task', 'new', sources()).results[2]?.title, "Fix the palette's scroll");
  assert.equal(kindOf('t'), null);
  assert.equal(kindOf('mozel'), null);
  assert.equal(kindOf('ターミナル'), 'terminal');
});

test('caps per kind: open things 4, pages 4, commands 3, a kind’s own 3', () => {
  const many = Array.from({ length: 9 }, (_, i) => terminal(`x${i}`, `docs shell ${i}`));
  const pages: HistoryEntry[] = Array.from({ length: 9 }, (_, i) => ({ url: `https://docs${i}.example/`, title: `docs ${i}`, lastVisit: i, visits: 1 }));
  const results = paletteList('docs', 'new', sources({ items: many, history: (q, limit) => pages.filter((p) => p.title.includes(q)).slice(0, limit) })).results;
  assert.equal(results.filter((r) => r.action.kind === 'item').length, CAPS.open);
  assert.equal(results.filter((r) => r.icon === 'history').length, CAPS.pages);
  assert.equal(paletteList('layout', 'new', sources()).results.filter((r) => r.action.kind === 'command').length, CAPS.commands);
  // "te" lifts New Terminal and three terminals; four more come by their words ("Terminal" is each one's subtitle).
  const te = paletteList('te', 'new', sources({ items: many })).results;
  assert.equal(te.slice(2, 2 + CAPS.ofKind).every((r) => r.icon === 'terminal' && r.action.kind === 'item'), true);
  assert.equal(te.filter((r) => r.action.kind === 'item').length, CAPS.ofKind + CAPS.open);
});

test('suggestions go after the new things and the open things, three at most', () => {
  const answer = paletteAnswer('te', 'new', sources({ suggestions: true }));
  // Search, New Terminal, two terminals, then what matches "te" among the open things (the task about the palette).
  assert.equal(answer.suggestAt, 5);
  const placed = placeSuggestions(answer.results, answer.suggestAt, ['tesla', 'teams', 'telegram', 'temu', 'ted', 'tetris']);
  assert.deepEqual(placed.slice(0, 8).map((r) => r.id), ['search', 'new:terminal', 'i:t1', 'i:t2', 'i:k', 'sg:tesla', 'sg:teams', 'sg:telegram']);
  assert.equal(placed.filter((r) => r.id.startsWith('sg:')).length, 3);
  const again = placeSuggestions(placed, answer.suggestAt, ['tea']);
  assert.deepEqual(again.filter((r) => r.id.startsWith('sg:')).map((r) => r.id), ['sg:tea']);
  assert.equal(again.findIndex((r) => r.id === 'sg:tea'), 5);
  const mozel = paletteAnswer('pull requests', 'new', sources({ suggestions: true }));
  assert.equal(mozel.results[mozel.suggestAt - 1]?.id, 'i:w');
  assert.equal(placeSuggestions(answer.results, 0, ['x'])[0]?.id, 'search');
});

test('words that read as a sentence offer "Ask in a new Quick Chat" on row 2; short words after the pages; never for an address', () => {
  for (const words of ['what to cook this weekend', '週末の予定']) {
    const results = paletteList(words, 'new', sources()).results;
    assert.equal(results[0]?.action.kind, 'search', words);
    assert.deepEqual([results[1]?.title, results[1]?.action], ['Ask in a new Quick Chat', { kind: 'ask', words }], words);
  }
  assert.equal(readsAsSentence('mozel'), false);
  // A short word: after what was found, before the commands.
  const short = paletteList('electron', 'new', sources()).results;
  const ask = short.findIndex((r) => r.action.kind === 'ask');
  assert.ok(ask > short.findIndex((r) => r.icon === 'history'));
  // An address, a sum, or the chat's own word ask nothing.
  for (const words of ['example.com', '12*3', 'chat']) assert.equal(paletteList(words, 'new', sources()).results.some((r) => r.action.kind === 'ask'), false, words);
});

test('⌘L: the tab in front is not offered, and the empty field still shows the new things', () => {
  const results = paletteList('pull', 'current', sources()).results;
  assert.equal(results.some((r) => r.action.kind === 'item' && r.action.itemId === 'w'), false);
  assert.equal(paletteList('', 'current', sources()).results.filter((r) => r.tile !== undefined).length, 4);
});
