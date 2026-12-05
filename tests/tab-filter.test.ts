// The sidebar's filter (shared/tab-filter.ts): kinds and traits that combine, words found anywhere a tab may be
// named, the pages open twice and which copies can go.
import assert from 'node:assert/strict';
import test from 'node:test';
import { duplicates, filterCounts, filterOn, matchesFilter, NO_FILTER, sameAddress, toggled, type TabFacts } from '../src/shared/tab-filter.ts';
import { labelsFrom } from '../src/shared/tasks.ts';

const tab = (id: string, kind: TabFacts['kind'], traits: TabFacts['traits'] extends ReadonlySet<infer T> ? T[] : never, ...words: string[]): TabFacts => ({ id, kind, traits: new Set(traits), words });

const page = tab('p1', 'web', ['playing'], 'Lo-fi radio', 'https://music.example.com/live');
const asks = tab('a1', 'agent', ['calls'], 'Fix the parser', 'fix-parser', '#31', 'Should I keep the query string?');
const works = tab('a2', 'agent', ['works'], 'Docs site', 'docs-nav');
const shell = tab('t1', 'terminal', [], 'zsh', 'apps/mozel');
const notes = tab('e1', 'board', [], 'notes.board', 'docs/notes.board');

test('kinds are any of those chosen; traits are any of those chosen; the two together are both', () => {
  const all = [page, asks, works, shell, notes];
  const shown = (filter: Parameters<typeof matchesFilter>[1]) => all.filter((one) => matchesFilter(one, filter)).map((one) => one.id);
  assert.deepEqual(shown(NO_FILTER), ['p1', 'a1', 'a2', 't1', 'e1']);
  assert.deepEqual(shown({ ...NO_FILTER, kinds: ['agent'] }), ['a1', 'a2']);
  assert.deepEqual(shown({ ...NO_FILTER, kinds: ['agent', 'terminal'] }), ['a1', 'a2', 't1']);
  assert.deepEqual(shown({ ...NO_FILTER, traits: ['calls', 'playing'] }), ['p1', 'a1']);
  assert.deepEqual(shown({ ...NO_FILTER, kinds: ['agent'], traits: ['works'] }), ['a2']);
  assert.equal(filterOn(NO_FILTER), false);
  assert.equal(filterOn({ ...NO_FILTER, text: '  ' }), false);
  assert.equal(filterOn({ ...NO_FILTER, traits: ['asleep'] }), true);
});

test('words are each found somewhere: a title, an address, a branch, a pull request, what an agent said', () => {
  const all = [page, asks, works, shell, notes];
  const shown = (text: string) => all.filter((one) => matchesFilter(one, { ...NO_FILTER, text })).map((one) => one.id);
  assert.deepEqual(shown('#31'), ['a1']);
  assert.deepEqual(shown('QUERY string'), ['a1']);
  assert.deepEqual(shown('music live'), ['p1']);
  assert.deepEqual(shown('docs'), ['a2', 'e1']);
  assert.deepEqual(shown('docs parser'), []);
});

test('the counts of each kind and trait, and a choice turned on and off', () => {
  const counts = filterCounts([page, asks, works, shell, notes]);
  assert.deepEqual(counts.kinds, { web: 1, agent: 2, terminal: 1, board: 1 });
  assert.deepEqual(counts.traits, { calls: 1, works: 1, review: 0, playing: 1, asleep: 0, duplicate: 0 });
  assert.deepEqual(toggled(['web'], 'agent'), ['web', 'agent']);
  assert.deepEqual(toggled(['web', 'agent'], 'web'), ['agent']);
});

test('a page open twice: every copy is shown, and all but the one in front (else the first) can be closed', () => {
  assert.equal(sameAddress('https://example.com/a#top'), 'https://example.com/a');
  assert.equal(sameAddress('https://example.com/'), 'https://example.com');
  assert.equal(sameAddress('https://example.com'), 'https://example.com');
  assert.notEqual(sameAddress('https://example.com/a?x=1'), sameAddress('https://example.com/a?x=2'));
  const pages = [
    { id: '1', url: 'https://example.com/a' },
    { id: '2', url: 'https://example.com/b' },
    { id: '3', url: 'https://example.com/a#part' },
    { id: '4', url: 'https://example.com/' },
    { id: '5', url: 'https://example.com' },
    { id: '6', url: 'https://example.com/a' },
    { id: '7', url: 'about:blank' },
    { id: '8', url: 'about:blank' },
  ];
  const first = duplicates(pages, null);
  assert.deepEqual([...first.all].sort(), ['1', '3', '4', '5', '6']);
  assert.deepEqual(first.extra, ['3', '6', '5']);
  // The copy in front stays.
  assert.deepEqual(duplicates(pages, '6').extra, ['1', '3', '5']);
});

test('a task’s labels filter its tab: any of the labels chosen; counted a label each; and labels are written as the user writes them', () => {
  const facts: TabFacts[] = [
    { id: 'a', kind: 'agent', traits: new Set(), words: ['Fix it'], labels: ['bug', 'ui'] },
    { id: 'b', kind: 'agent', traits: new Set(), words: ['Make it'], labels: ['ui'] },
    { id: 'c', kind: 'web', traits: new Set(), words: ['A page'] },
  ];
  const shown = (labels: string[]): string[] => facts.filter((one) => matchesFilter(one, { ...NO_FILTER, labels })).map((one) => one.id);
  assert.deepEqual(shown([]), ['a', 'b', 'c']);
  assert.deepEqual(shown(['bug']), ['a']);
  assert.deepEqual(shown(['bug', 'ui']), ['a', 'b']);
  assert.equal(filterOn({ ...NO_FILTER, labels: ['ui'] }), true);
  assert.deepEqual([...filterCounts(facts).labels], [['bug', 1], ['ui', 2]]);
  assert.deepEqual(labelsFrom(' bug,  UI ,ui, a/b ,, x'.concat(',', 'y'.repeat(30))), ['bug', 'UI', 'a/b', 'x']);
  assert.deepEqual(labelsFrom('one,two,three,four,five,six'), ['one', 'two', 'three', 'four', 'five']);
});
