// A lent tab's page as an agent reads it: a snapshot made to fit (words left out first, then the
// middle, with the way to read it), one part of it, the lines that hold some words, and what changed between two looks.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANGES_MAX, fitLines, findNodes, fromNodes, isRef, lineOf, pageChanges, pageHead, withinNodes, type PageNode } from '../src/shared/page-snapshot.ts';

const act = (d: number, t: string, ref: string): PageNode => ({ d, t: `${t} [ref=${ref}]`, ref, k: 'act' });
const box = (d: number, t: string, ref: string): PageNode => ({ d, t: `${t} [ref=${ref}]`, ref, k: 'box' });
const text = (d: number, t: string): PageNode => ({ d, t: `text: ${t}`, k: 'text' });
const head = (d: number, t: string): PageNode => ({ d, t: `heading "${t}" [level=2]`, k: 'head' });

/** A page like the test site's: a banner with a menu button, a long main, a drawer at the very end. */
function page(drawer: boolean, expanded = false): PageNode[] {
  const nodes: PageNode[] = [box(0, 'banner', 'e1'), act(1, 'link "Tidewater" → /', 'e2'), act(1, `button "Menu" [expanded=${expanded}]`, 'e3'), box(0, 'main', 'e4')];
  for (let n = 1; n <= 70; n += 1) nodes.push(head(1, `Chapter ${n}`), text(1, 'Tidewater plans the work before it writes the code: a spec, a design and a list of tasks, each checked by the team.'), act(1, `link "Story ${n}" → /stories/${n}`, `e${100 + n}`));
  if (drawer) nodes.push(box(0, 'navigation "Site menu"', 'e300'), act(1, 'button "Product" [expanded=false]', 'e301'), act(1, 'button "Resources" [expanded=false]', 'e302'));
  return nodes;
}

test('a line: indented by its depth, a mark before it where one is given', () => {
  assert.equal(lineOf(act(2, 'button "Go"', 'e7')), '    - button "Go" [ref=e7]');
  assert.equal(lineOf(act(1, 'button "Go"', 'e7'), '+ '), '+   - button "Go" [ref=e7]');
  assert.equal(isRef('e12'), true);
  assert.equal(isRef('f2e7'), true);
  assert.equal(isRef('12'), false);
  assert.equal(isRef('e12; drop'), false);
});

test('a page that fits is given whole; else the words go first; else the middle, said with the ref to go on from', () => {
  const small = page(true).slice(0, 10);
  assert.deepEqual(fitLines(small, 10_000), { lines: small.map((node) => lineOf(node)), left: null });
  // Without the words it fits: every heading and every press stays, the drawer at the end too.
  const whole = page(true);
  const noWords = fitLines(whole, 9_000);
  assert.ok(noWords.lines.every((line) => !line.includes('text: ')));
  assert.ok(noWords.lines.includes('  - button "Product" [expanded=false] [ref=e301]'));
  assert.match(noWords.left!, /^70 lines of words were left out/);
  // Not even then: the first four fifths and the last fifth, the drawer at the end in sight, the gap said with its first ref.
  const cut = fitLines(whole, 3_000);
  const gap = cut.lines.find((line) => line.startsWith('… '))!;
  assert.match(gap, /^… \d+ lines in the middle of the page were left out here: browser_snapshot with from: e\d+ goes on from there; within: a part’s ref, or find: some words, gives one part\.$/);
  assert.equal(cut.lines.at(-1), '  - button "Resources" [expanded=false] [ref=e302]');
  assert.ok(cut.lines.join('\n').length < 3_400);
  const from = /from: (e\d+)/.exec(gap)![1]!;
  assert.equal(fromNodes(whole.filter((node) => node.k !== 'text'), from)![0]!.ref, from);
});

test('within a part: the line of the ref and what is under it, from depth 0; from a ref on; an unknown ref is null', () => {
  const nodes = page(true);
  assert.deepEqual(withinNodes(nodes, 'e300')!.map((node) => lineOf(node)), ['- navigation "Site menu" [ref=e300]', '  - button "Product" [expanded=false] [ref=e301]', '  - button "Resources" [expanded=false] [ref=e302]']);
  assert.deepEqual(withinNodes(nodes, 'e1')!.map((node) => node.ref), ['e1', 'e2', 'e3']);
  assert.equal(withinNodes(nodes, 'e999'), null);
  assert.equal(fromNodes(nodes, 'e999'), null);
  assert.equal(fromNodes(nodes, 'e301')!.length, 2);
});

test('find: the lines that hold the words (any case), each under the lines it stands in', () => {
  const found = findNodes(page(true), 'resources');
  assert.equal(found.matches, 1);
  assert.deepEqual(found.nodes.map((node) => node.ref), ['e300', 'e302']);
  assert.equal(findNodes(page(true), 'Story 7').matches, 2, 'Story 7 and Story 70');
  assert.equal(findNodes(page(true), 'Chapter').matches, 60, 'sixty matches at most');
  assert.equal(findNodes(page(true), 'nowhere').matches, 0);
});

test('what changed: a menu that opened is told with the line it stands in, a button’s new state as changed; nothing; too much', () => {
  const before = page(true).slice(0, 4);
  const after = [...before.slice(0, 2), act(1, 'button "Menu" [expanded=true]', 'e3'), before[3]!, box(0, 'navigation "Site menu"', 'e300'), act(1, 'button "Product" [expanded=false]', 'e301')];
  const changes = pageChanges(before, after);
  assert.ok(changes && !('none' in changes));
  assert.equal(changes.text, ['  - banner [ref=e1]', '~   - button "Menu" [expanded=true] [ref=e3]', '+ - navigation "Site menu" [ref=e300]', '+   - button "Product" [expanded=false] [ref=e301]'].join('\n'));
  assert.deepEqual([changes.added, changes.changed, changes.removed], [2, 1, 0]);
  // Lines that went are counted, the presses among them named.
  const closed = pageChanges(after, before);
  assert.ok(closed && !('none' in closed));
  assert.match(closed.text, /2 lines went away, among them: navigation "Site menu" \[ref=e300\]; button "Product" \[expanded=false\] \[ref=e301\]\.$/);
  // The same words twice are two lines (one of them went).
  const twice = pageChanges([text(0, 'Saved'), text(0, 'Saved')], [text(0, 'Saved')]);
  assert.ok(twice && !('none' in twice));
  assert.equal(twice.removed, 1);
  assert.deepEqual(pageChanges(before, before), { none: true });
  // More than half of the page is new: the whole page says it better.
  assert.equal(pageChanges(before, page(false)), null);
  // Words that would not fit: the whole page too.
  const many = Array.from({ length: 400 }, (_, n) => act(0, `link "A long name for an item of a list that came, number ${n}"`, `e${1000 + n}`));
  assert.equal(pageChanges([...page(false)], [...page(false), ...many], CHANGES_MAX), null);
});

test('the head: the page, its address, and how long it is (the lines cover all of it)', () => {
  assert.equal(pageHead({ title: 'News', url: 'http://127.0.0.1/news', scroll: { y: 0, height: 900, view: 900 } }), 'Page: News · http://127.0.0.1/news (it fits in one screen)');
  assert.equal(pageHead({ title: '', url: 'http://x/', scroll: { y: 0, height: 9000, view: 900 } }), 'Page: Untitled · http://x/ (10.0 screens long, at its top; the lines cover all of it)');
  assert.match(pageHead({ title: 'Long', url: 'http://x/', scroll: { y: 4050, height: 9000, view: 900 } }), /scrolled 50% down/);
});
