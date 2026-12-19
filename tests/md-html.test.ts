// A Markdown file as a page (shared/md-html.ts): its blocks and marks as HTML, every character of the file escaped,
// no address that runs code.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inlineHtml, markdownHtml, markdownPage, textPage } from '../src/shared/md-html.ts';

test('blocks: headings, paragraphs, a rule, a quote, fenced code, a table', () => {
  const html = markdownHtml('# Title\n\nOne line\nanother\n\n---\n\n> quoted\n\n```ts\nconst a = 1 < 2;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |');
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<p>One line<br>\nanother<\/p>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<blockquote><p>quoted<\/p><\/blockquote>/);
  assert.match(html, /<pre><code class="language-ts">const a = 1 &lt; 2;<\/code><\/pre>/);
  assert.match(html, /<table><thead><tr><th>a<\/th><th>b<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
});

test('lists: bullets, numbers, nesting by indent, tasks', () => {
  assert.equal(markdownHtml('- one\n- two\n  - deep\n- three'), '<ul><li>one</li><li>two<ul><li>deep</li></ul></li><li>three</li></ul>');
  assert.equal(markdownHtml('1. a\n2. b'), '<ol><li>a</li><li>b</li></ol>');
  assert.match(markdownHtml('- [x] done\n- [ ] not'), /<input type="checkbox" disabled checked> done.*<input type="checkbox" disabled> not/);
});

test('inline marks, and nothing of the file is taken as HTML', () => {
  assert.equal(inlineHtml('**b** *i* `<x>` ~~d~~'), '<strong>b</strong> <em>i</em> <code>&lt;x&gt;</code> <del>d</del>');
  assert.equal(inlineHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(inlineHtml('[site](https://example.com)'), '<a href="https://example.com">site</a>');
  // An address that would run code is no link; a picture of one is its words.
  assert.equal(inlineHtml('[x](javascript:void)'), 'x');
  assert.equal(inlineHtml('![alt](data:text/html,hi)'), 'alt');
  assert.equal(inlineHtml('![plan](shots/a.png)'), '<img alt="plan" src="shots/a.png">');
  assert.equal(inlineHtml('a "quote" & <tag>'), 'a &quot;quote&quot; &amp; &lt;tag&gt;');
});

test('the pages: a title escaped, text kept as it is', () => {
  assert.match(markdownPage('# Hi', 'a <b> file.md'), /<title>a &lt;b&gt; file.md<\/title>/);
  assert.match(textPage('{"a": "<b>"}', 'x.json'), /<pre><code>\{&quot;a&quot;: &quot;&lt;b&gt;&quot;\}<\/code><\/pre>/);
});
