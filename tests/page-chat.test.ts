// A page's own conversation (shared/page-chat.ts): what may be asked about, the page attachment the agent gets (cut to
// a size), the line the conversation shows, the panel's width, and which agent and model answer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PageChat, ReaderArticle, WebItem } from '../src/shared/ipc.ts';
import { PageChats } from '../src/main/page-chat.ts';
import {
  articleText,
  canChatAbout,
  capText,
  chatWidth,
  documentOf,
  needsPage,
  PAGE_BESIDE_MIN,
  PAGE_CHAT_WIDTH,
} from '../src/shared/page-chat.ts';

test('only a page of the web or a file of the user’s is asked about: never Mozel’s own pages, the browser’s or an empty tab', () => {
  for (const url of ['https://example.com/a', 'http://127.0.0.1:8080/', 'file:///Users/me/notes.html']) assert.equal(canChatAbout(url), true, url);
  for (const url of ['', 'mozel://app/index.html', 'mozel://conversation/abc', 'chrome://settings', 'devtools://devtools/bundled/x.html', 'chrome-extension://abc/popup.html', 'about:blank', 'data:text/html,<p>x', 'javascript:alert(1)', 'view-source:https://example.com', 'not a url']) assert.equal(canChatAbout(url), false, url);
});

test('another document is told with the next question; a jump inside the page is the same page', () => {
  assert.equal(documentOf('https://a.example/x?q=1#part'), 'https://a.example/x?q=1');
  assert.equal(needsPage('', 'https://a.example/x'), true);
  assert.equal(needsPage('https://a.example/x', 'https://a.example/x#later'), false);
  assert.equal(needsPage('https://a.example/x#one', 'https://a.example/x'), false);
  assert.equal(needsPage('https://a.example/x', 'https://a.example/x?page=2'), true);
  assert.equal(needsPage('https://a.example/x', 'https://b.example/x'), true);
});

test('the reader’s article in plain text: headings, paragraphs, lists, quotes, code, pictures by their words', () => {
  const article: ReaderArticle = {
    title: 'T',
    byline: '',
    site: '',
    url: 'https://a.example/',
    words: 30,
    blocks: [
      { t: 'h', level: 2, text: 'A heading' },
      { t: 'p', runs: [{ text: 'One ' }, { text: 'bold', b: true }, { text: '  word.' }] },
      { t: 'ul', items: ['first', 'second'] },
      { t: 'ol', items: ['one', 'two'] },
      { t: 'quote', text: 'Said once.' },
      { t: 'pre', text: 'let x = 1;\n' },
      { t: 'img', src: 'https://a.example/i.png', alt: 'A map', caption: '' },
      { t: 'img', src: 'https://a.example/j.png', alt: '', caption: '' },
      { t: 'hr' },
    ],
  };
  assert.equal(articleText(article), '## A heading\n\nOne bold word.\n\n- first\n- second\n\n1. one\n2. two\n\n> Said once.\n\nlet x = 1;\n\n[Image: A map]\n\n---');
});

test('text is cut at its size, at a space near the cut, and says it was cut', () => {
  assert.deepEqual(capText('  short  ', 100), { text: 'short', cut: false });
  const long = `${'word '.repeat(30)}end`;
  const cut = capText(long, 52);
  assert.equal(cut.cut, true);
  assert.ok(cut.text.length <= 53, cut.text);
  assert.ok(cut.text.endsWith('word…'), cut.text);
  assert.equal(capText('x'.repeat(500), 300).text, `${'x'.repeat(300)}…`);
  assert.equal(capText('a\n\n\n\n\nb', 100).text, 'a\n\nb');
});

test('the panel’s width: as asked, within its least and most, narrower where the page would keep less than its share', () => {
  assert.deepEqual([PAGE_CHAT_WIDTH.min, PAGE_CHAT_WIDTH.default, PAGE_CHAT_WIDTH.max, PAGE_BESIDE_MIN], [280, 360, 640, 320]);
  assert.equal(chatWidth(360, 1000), 360);
  assert.equal(chatWidth(100, 1000), 280);
  assert.equal(chatWidth(900, 1400), 640);
  assert.equal(chatWidth(Number.NaN, 1000), 360);
  // A pane of 600: the page keeps 320, the panel 280.
  assert.equal(chatWidth(360, 600), 280);
  // Narrower panes: the panel keeps its least where the pane has the room for it in its 60 %.
  assert.equal(chatWidth(360, 468), 280);
  assert.equal(chatWidth(360, 400), 240);
  assert.equal(chatWidth(360, 0), 0);
});

test('a question that was refused brings the page again; once one went, only a new page or a selection goes with the next', async () => {
  let item = { kind: 'web', id: 'a', url: 'https://a.example/', title: 'A page', pageChat: { threadId: 't3-1', open: true, about: '' } } as unknown as WebItem;
  const never = (): never => assert.fail('not when a question goes');
  const chats = new PageChats({
    chats: () => [{ item, private: false }],
    item: (itemId) => (itemId === 'a' ? item : undefined),
    isPrivate: () => false,
    setChat: (_itemId, chat: PageChat | null) => void (item = { ...item, pageChat: chat }),
    hosted: () => true,
    thread: () => undefined,
    contents: () => null,
    make: never,
    quiet: never,
    letGo: never,
    keep: never,
    focus: never,
  });
  const first = await chats.forT3('t3-1');
  assert.match(first?.before ?? '', /https:\/\/a\.example\//);
  // Its host did not take it.
  const again = await chats.forT3('t3-1');
  assert.equal(again?.before, first?.before);
  again?.told();
  assert.equal(await chats.forT3('t3-1'), null);
  item = { ...item, url: 'https://b.example/' };
  assert.match((await chats.forT3('t3-1'))?.before ?? '', /https:\/\/b\.example\//);
});

test('at startup a page keeps the conversation a host holds, unnamed until the host is connected; one of Mozel’s own that is gone goes', () => {
  const items = new Map<string, WebItem>([['a', 't3-1'], ['b', 'gone']].map(([id, threadId]) => [id!, { kind: 'web', id, url: 'https://a.example/', pageChat: { threadId, open: true, about: '' } } as unknown as WebItem]));
  const never = (): never => assert.fail('not at startup');
  const chats = new PageChats({
    chats: () => [...items.values()].filter((item) => item.pageChat).map((item) => ({ item, private: false })),
    item: (itemId) => items.get(itemId),
    isPrivate: () => false,
    setChat: (itemId, chat: PageChat | null) => void items.set(itemId, { ...items.get(itemId)!, pageChat: chat }),
    hosted: (threadId) => threadId.startsWith('t3-'),
    thread: () => undefined,
    contents: () => null,
    make: never,
    quiet: never,
    letGo: never,
    keep: never,
    focus: never,
  });
  chats.startup();
  assert.equal(items.get('a')?.pageChat?.threadId, 't3-1');
  assert.equal(items.get('b')?.pageChat, null);
});
