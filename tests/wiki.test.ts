// A project's wiki (src/shared/wiki.ts): what is asked, what of the answer is kept, which paths a section may name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WIKI_BODY_MAX, WIKI_FILES_MAX, WIKI_PAGES_MAX, wikiAnchor, wikiAnswerFrom, wikiAskPrompt, wikiFromRecord, wikiIndex, wikiPagesFrom, wikiPath, wikiPrompt } from '../src/shared/wiki.ts';

test('the agent is asked to read only, an overview with a diagram first, and in the shape kept; the project’s own wish goes with it', () => {
  const plain = wikiPrompt('atlas', null);
  assert.match(plain, /^Write a wiki of the project “atlas”/);
  assert.match(plain, /read and search only, change nothing and run nothing/);
  assert.match(plain, /The overview says what the project is for and how it is put together, with one Mermaid diagram/);
  assert.doesNotMatch(plain, /The project asks for these sections/);
  assert.match(plain, /Answer with \{"pages": \[\{"title": "…", "body": "…", "files": \["…"\]\}\]\}\.$/);
  const steered = wikiPrompt('atlas', `{"pages": [{"title": "Parser"}]}${'x'.repeat(5000)}`);
  assert.match(steered, /The project asks for these sections \(its own \.mozel\/wiki\.json; follow it where the files allow\):\n\{"pages": \[\{"title": "Parser"\}\]\}/);
  assert.ok(steered.length < plain.length + 4200, 'the wish is cut at four thousand characters');
});

test('a section names files inside the project only, as plain relative paths', () => {
  assert.equal(wikiPath('src/parser.ts'), 'src/parser.ts');
  assert.equal(wikiPath('./README.md'), 'README.md');
  assert.equal(wikiPath('src/parser.ts:12'), 'src/parser.ts');
  assert.equal(wikiPath('src/parser.ts#L3-L9'), 'src/parser.ts');
  for (const bad of ['', '/etc/hosts', '../outside.txt', 'src/../../x', 'a//b', 'C:/x', 'src\\x.ts', 'a/./b', 7, null, 'x'.repeat(501)]) assert.equal(wikiPath(bad), null, String(bad).slice(0, 40));
});

test('of the answer, sections with a title and words are kept, within their limits; nothing kept says why', () => {
  const pages = wikiPagesFrom({
    pages: [
      { title: '  The   overview ', body: 'What it is.\r\nAnd more.', files: ['README.md', './README.md', '../x', 'src/a.ts'] },
      { title: '', body: 'No title' },
      { title: 'No words', body: '   ' },
      'not a page',
      { title: 'x'.repeat(200), body: 'y'.repeat(WIKI_BODY_MAX + 50), files: Array.from({ length: 40 }, (_, n) => `f${n}.ts`) },
    ],
  });
  assert.ok(Array.isArray(pages));
  assert.deepEqual(pages[0], { title: 'The overview', body: 'What it is.\nAnd more.', files: ['README.md', 'src/a.ts'] });
  assert.equal(pages.length, 2);
  assert.equal(pages[1]!.title.length, 80);
  assert.equal(pages[1]!.body.length, WIKI_BODY_MAX);
  assert.equal(pages[1]!.files.length, WIKI_FILES_MAX);
  const many = wikiPagesFrom({ pages: Array.from({ length: 30 }, (_, n) => ({ title: `S${n}`, body: 'b', files: [] })) });
  assert.ok(Array.isArray(many) && many.length === WIKI_PAGES_MAX);
  assert.equal(wikiPagesFrom({ pages: [] }), 'The agent wrote no section.');
  assert.equal(wikiPagesFrom({ nope: 1 }), 'The agent did not answer with sections.');
  assert.equal(wikiPagesFrom(null), 'The agent did not answer with sections.');
});

test('a kept wiki is read back only whole: its time, its agent, its commit (or none) and its sections', () => {
  const pages = [{ title: 'Overview', body: 'Words.', files: ['README.md'] }];
  assert.deepEqual(wikiFromRecord({ version: 1, folder: '/p', at: 5, by: 'Claude Code', head: 'a'.repeat(40), pages }), { at: 5, by: 'Claude Code', head: 'a'.repeat(40), pages });
  assert.equal(wikiFromRecord({ at: 5, by: 'Claude Code', head: 'not a commit; rm', pages })!.head, null);
  assert.equal(wikiFromRecord({ at: 5, by: 'Claude Code', head: null, pages: [] }), null);
  assert.equal(wikiFromRecord({ at: '5', by: 'Claude Code', pages }), null);
  assert.equal(wikiFromRecord([pages]), null);
  assert.equal(wikiAnchor(0), 'wiki-1');
});

test('a question to the wiki: asked with the wiki as a map, in the question’s language; the answer kept to the project’s own files', () => {
  const wiki = { at: 0, by: 'Claude Code', head: 'abcdef1234', pages: [{ title: 'Overview', body: 'What it is.', files: ['README.md'] }, { title: 'The parser', body: 'How it reads.', files: ['src/parser.ts'] }] };
  const asked = wikiAskPrompt('atlas', 'Where are lines split?', wiki);
  assert.match(asked, /^Answer a question about the project “atlas”/);
  assert.match(asked, /written at commit abcdef1, is below/);
  assert.match(asked, /The question:\nWhere are lines split\?\n\nThe wiki:\n## Overview\nWhat it is\.\n## The parser\nHow it reads\./);
  assert.match(wikiAskPrompt('atlas', 'Why?', null), /It has no wiki yet: read the files\./);
  assert.doesNotMatch(wikiAskPrompt('atlas', 'Why?', null), /The wiki:/);
  assert.deepEqual(wikiAnswerFrom({ answer: ' In `split`. ', files: ['src/parser.ts', '../outside', '/etc/passwd', 'src/parser.ts', './README.md#L3'] }), { answer: 'In `split`.', files: ['src/parser.ts', 'README.md'] });
  assert.equal(wikiAnswerFrom({ answer: '  ', files: [] }), 'The agent answered with nothing');
  assert.equal(wikiAnswerFrom(null), 'The agent did not answer with an answer');
});

test('the wiki’s index: every file a section names, by path, with the sections that name it', () => {
  const pages = [
    { title: 'Overview', body: '', files: ['README.md', 'src/parser.ts'] },
    { title: 'The parser', body: '', files: ['src/parser.ts', 'src/lines.ts'] },
    { title: 'Tests', body: '', files: [] },
  ];
  assert.deepEqual(wikiIndex(pages), [
    { file: 'README.md', sections: [0] },
    { file: 'src/lines.ts', sections: [1] },
    { file: 'src/parser.ts', sections: [0, 1] },
  ]);
  assert.deepEqual(wikiIndex([]), []);
});
