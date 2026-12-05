// New widgets (shared/widget-make.ts): a Note and Links of the user's own pass the spec as they are
// made; a Note keeps any words but control characters, Links only https addresses; the field's lines read into links and
// back; the AI's answer is made whole with Mozel's own id, the size chosen and no model, and the rest is left to the check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkWidget, BUILT_IN, SHAPES } from '../src/shared/widgets.ts';
import { linesOfLinks, linksFromLines, linksSpec, madeWidget, makePrompt, noteSpec, sampleOf, userWidgetId } from '../src/shared/widget-make.ts';

test('a preview’s sample values: made in every shape, each saying it is a sample', () => {
  const at = '2026-11-28T09:00:00.000Z';
  for (const shape of SHAPES) {
    const data = sampleOf({ shape, view: { form: 'list' } }, at);
    assert.equal(data.shape, shape);
    assert.equal(data.at, at);
    assert.match(JSON.stringify(data), /Sample|AAA/);
  }
  const ticker = sampleOf({ shape: 'series', view: { form: 'sparkline' } }, at);
  assert.equal(ticker.shape === 'series' && ticker.series.every((row) => row.last !== undefined && row.base !== undefined), true);
});

const codes = (raw: unknown): string[] => {
  const checked = checkWidget(raw);
  return checked.ok ? [] : checked.errors.map((error) => `${error.code} ${error.path}`);
};

test('a Note and Links pass the spec as they are made, at a size their form is offered', () => {
  const note = noteSpec('w-u-abcdefgh', '  Today  ', 'Ship <the> grid {soon}\n\nThen notes', 'S');
  assert.deepEqual(codes(note), []);
  // A text is offered M at the least; the title is trimmed; markup-like words are words (drawn as text only).
  assert.deepEqual([note.title, note.layout.size], ['Today', 'M']);
  const links = linksSpec('w-u-abcdefgh', '', [{ title: '', url: 'https://www.electronjs.org/docs' }], 'XL');
  assert.deepEqual(codes(links), []);
  assert.deepEqual([links.title, links.layout.size, links.sources[0]], ['Links', 'XL', { id: 'links', kind: 'links', links: [{ title: 'electronjs.org', url: 'https://www.electronjs.org/docs' }] }]);
  // Refused: a control character in a note, an address that is not https or carries a key, more than twelve links.
  assert.deepEqual(codes(noteSpec('w-u-abcdefgh', 'x', `a${String.fromCharCode(7)}b`, 'M')), ['range $.sources[0].text']);
  assert.deepEqual(codes(linksSpec('w-u-abcdefgh', 'x', [{ title: 'a', url: 'http://example.org' }], 'M')), ['url $.sources[0].links[0].url']);
  assert.deepEqual(codes(linksSpec('w-u-abcdefgh', 'x', [{ title: 'a', url: 'https://example.org/?token=abc' }], 'M')), ['url $.sources[0].links[0].url']);
  const many = { ...links, sources: [{ id: 'links', kind: 'links', links: Array.from({ length: 13 }, (_, i) => ({ title: `L${i}`, url: `https://example.org/${i}` })) }] };
  assert.deepEqual(codes(many), ['range $.sources[0].links']);
  assert.match(userWidgetId(), /^w-u-[a-z0-9]{8}$/);
});

test('Links’ field: a line each, a title then its https address (or the address alone); other lines are counted, not kept', () => {
  const { links, skipped } = linksFromLines('Docs https://example.org/docs\n\nhttps://www.nodejs.org/api/\nStatus: https://status.example.org\nnot a link\nftp://example.org');
  assert.deepEqual(links, [
    { title: 'Docs', url: 'https://example.org/docs' },
    { title: 'nodejs.org', url: 'https://www.nodejs.org/api/' },
    { title: 'Status', url: 'https://status.example.org' },
  ]);
  assert.equal(skipped, 2);
  assert.equal(linesOfLinks(links), 'Docs https://example.org/docs\nnodejs.org https://www.nodejs.org/api/\nStatus https://status.example.org');
  assert.deepEqual(linksFromLines(linesOfLinks(links)).links, links);
});

test('the AI’s answer is made whole: Mozel’s id, the size chosen (the nearest its form is offered), no model, no alerts, the user’s words as its intent', () => {
  const prs = structuredClone(BUILT_IN.find((spec) => spec.id === 'w-prs')!) as unknown as Record<string, unknown>;
  const made = madeWidget({ widget: { ...prs, id: 'w-prs', layout: { size: 'S' }, model: { use: 'light' }, alerts: [{}], intent: 'theirs' } }, { id: 'w-u-12345678', size: 'S', words: 'my open pull requests', template: 'list' }) as Record<string, unknown>;
  assert.deepEqual([made['id'], made['layout'], made['model'], made['alerts'], made['intent']], ['w-u-12345678', { size: 'M' }, { use: 'none' }, [], 'my open pull requests']);
  assert.deepEqual(codes(made), []);
  // The widget itself, or an answer without the wrapper; what is not a widget is left to the check, which refuses it.
  assert.deepEqual(codes(madeWidget({ ...prs }, { id: 'w-u-12345678', size: 'L', words: 'x y z', template: 'any' })), []);
  assert.ok(codes(madeWidget('no', { id: 'w-u-12345678', size: 'L', words: 'x y z', template: 'any' })).length > 0);
  // What the AI is told: the user's words, the size and the kind, the grammar, never a model run.
  const prompt = makePrompt('  the newest releases of my projects  ', 'W', 'trend');
  assert.match(prompt, /^Make one widget/);
  assert.match(prompt, /the newest releases of my projects\n/);
  assert.match(prompt, /It stands at the size W\. It is a Trend \(a value day by day\): shape "series", form "columns"\./);
  assert.match(prompt, /Never: a model run/);
  // A list of the projects' packages needs a pick that puts the version in the title (without it the rows have no title and the widget says it found none).
  assert.match(prompt, /needs a pick that makes them, with the version in the title/);
  assert.match(prompt, /"title": "\{package\} \{version\}"/);
});
