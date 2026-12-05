// The pointer that marks elements of a page for a conversation (main/page-marks.ts), with a
// stand-in for the page: what it does with presses, moves and keys, how the numbers run, and
// when it lets go. The page-side scripts themselves are run in a real page by the end-to-end
// tests; here the page answers what the test tells it to.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { WebContents } from 'electron';
import { PageMarks } from '../src/main/page-marks.ts';
import type { MarksView } from '../src/shared/ipc.ts';

const element = (id: string) => ({ selector: `main > button#${id}`, tag: 'button', text: `Press ${id}`, html: `<button id="${id}">Press ${id}</button>`, rect: { x: 10, y: 20, width: 80, height: 24 }, view: { width: 800, height: 600 } });

/** A page that records what it is asked and answers a "mark" with the next thing the test queued. */
class FakePage extends EventEmitter {
  asked: string[] = [];
  answers: unknown[] = [];
  css: string[] = [];
  removed: string[] = [];
  zoom = 1;
  gone = false;
  isDestroyed(): boolean {
    return this.gone;
  }
  getZoomFactor(): number {
    return this.zoom;
  }
  insertCSS(css: string): Promise<string> {
    this.css.push(css);
    return Promise.resolve(`key-${this.css.length}`);
  }
  removeInsertedCSS(key: string): Promise<void> {
    this.removed.push(key);
    return Promise.resolve();
  }
  executeJavaScriptInIsolatedWorld(_world: number, scripts: Array<{ code: string }>): Promise<unknown> {
    const code = scripts[0]!.code;
    const kind = /state\.marks\.set\((\d+), mark\)/.test(code)
      ? `mark ${/at\(([\d.]+), ([\d.]+)\)/.exec(code)!.slice(1, 3).join(',')} as ${/state\.marks\.set\((\d+), mark\)/.exec(code)![1]}`
      : /state\.hover\.el = at\(/.test(code)
        ? `hover ${/at\(([\d.]+), ([\d.]+)\)/.exec(code)!.slice(1, 3).join(',')}`
        : /state\.hover\.el = null;\n {2}wake/.test(code)
          ? 'leave'
          : /state\.marks\.clear\(\)/.test(code)
            ? 'clear'
            : /state\.deep = (\d+)/.test(code)
              ? `deepen ${/state\.deep = (\d+)/.exec(code)![1]}`
              : /delete globalThis\[K\]/.test(code)
                ? 'end'
                : /state\.marks\.delete\((\d+)\)/.test(code)
                  ? `drop ${/state\.marks\.delete\((\d+)\)/.exec(code)![1]}`
                  : 'unknown';
    this.asked.push(kind);
    return Promise.resolve(kind.startsWith('mark ') ? (this.answers.shift() ?? null) : null);
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

function setUp() {
  const page = new FakePage();
  const marked: Array<{ threadId: string; n: number; name: string; words: string }> = [];
  const unmarked: Array<[string, number]> = [];
  const views: Array<MarksView | null> = [];
  const said: string[] = [];
  let pictures = 0;
  const marks = new PageMarks({
    contentsFor: (itemId) => (itemId === 'page' ? (page as unknown as WebContents) : null),
    from: (itemId) => (itemId === 'page' ? 'Atlas (https://atlas.example/)' : null),
    picture: () => Promise.resolve(`picture-${(pictures += 1)}`),
    marked: (mark) => marked.push(mark),
    unmarked: (threadId, n) => unmarked.push([threadId, n]),
    changed: (view) => views.push(view),
    report: (message) => said.push(message),
  });
  /** A press as main sees it before the page does; says whether the page was kept from it. */
  const mouse = (type: string, x = 0, y = 0, button = 'left'): boolean => {
    let kept = false;
    page.emit('before-mouse-event', { preventDefault: () => (kept = true) }, { type, x, y, button });
    return kept;
  };
  const key = (name: string, more: Record<string, boolean> = {}): boolean => {
    let kept = false;
    page.emit('before-input-event', { preventDefault: () => (kept = true) }, { type: 'keyDown', key: name, shift: false, control: false, alt: false, meta: false, ...more });
    return kept;
  };
  return { page, marks, marked, unmarked, views, said, mouse, key, target: { threadId: 'thread', title: 'Fix the header' } };
}

test('pointing at a page: the pointer is a cross, presses mark and never reach the page, moves pass', async () => {
  const { page, marks, marked, views, said, mouse, target } = setUp();
  // Nothing to mark for, or nothing to point at: said, and nothing begins.
  marks.toggle('page', null);
  marks.toggle('no-page', target);
  assert.deepEqual(said, ['There is no conversation in this space to mark elements for', 'Only a page that is loaded can be pointed at']);
  assert.equal(marks.view(), null);
  // Not pointed at: every press is the page's own.
  assert.equal(mouse('mouseDown', 5, 5), false);

  marks.toggle('page', target);
  assert.deepEqual(marks.view(), { itemId: 'page', threadId: 'thread', title: 'Fix the header', count: 0, pointing: true });
  assert.equal(page.css.length, 1);
  assert.match(page.css[0]!, /cursor: crosshair !important/);
  // A move passes to the page, and the line follows the pointer (in the page's own units: the view's, by its zoom).
  page.zoom = 2;
  assert.equal(mouse('mouseMove', 100, 60), false);
  await settle();
  assert.deepEqual(page.asked, ['hover 50,30']);
  page.zoom = 1;
  // A press is kept from the page, down and up, with any button; the left one marks.
  page.answers.push({ element: element('go'), styles: 'color: rgb(0, 0, 0)' });
  assert.deepEqual([mouse('mouseDown', 40, 30), mouse('mouseUp', 40, 30), mouse('mouseDown', 1, 1, 'right'), mouse('contextMenu', 1, 1)], [true, true, true, true]);
  await settle();
  assert.deepEqual(page.asked.slice(1), ['mark 40,30 as 1']);
  assert.deepEqual(marked, [{ threadId: 'thread', n: 1, name: 'button#go', words: '[1] `main > button#go` on Atlas (https://atlas.example/) · 80 × 24 at 10, 20 · says “Press go”\nLooks: color: rgb(0, 0, 0)\n```html\n<button id="go">Press go</button>\n```' }]);
  assert.deepEqual(views.at(-1), { itemId: 'page', threadId: 'thread', title: 'Fix the header', count: 1, pointing: true });
  // A press where there is nothing to mark marks nothing.
  mouse('mouseDown', 700, 500);
  await settle();
  assert.equal(marked.length, 1);
  assert.equal(marks.view()!.count, 1);
});

test('the numbers run on, a press on a marked element takes its mark off, and the message takes the picture with it', async () => {
  const { page, marks, marked, unmarked, mouse, target } = setUp();
  marks.toggle('page', target);
  page.answers.push({ element: element('a'), styles: '' }, { element: element('b'), styles: '' }, { again: 1 }, { element: element('c'), styles: '' });
  for (const x of [10, 20, 10, 30]) mouse('mouseDown', x, 5);
  await settle();
  // Two presses in a row never get the same number; a number that was given is not given again.
  assert.deepEqual(page.asked, ['mark 10,5 as 1', 'mark 20,5 as 2', 'mark 10,5 as 3', 'mark 30,5 as 3']);
  assert.deepEqual(marked.map((mark) => [mark.n, mark.name]), [[1, 'button#a'], [2, 'button#b'], [3, 'button#c']]);
  assert.deepEqual(unmarked, [['thread', 1]]);
  assert.equal(marks.view()!.count, 2);
  // A sign beside the field is pointed at, then taken out: the page is told both.
  marks.deepen('thread', 3);
  marks.drop('thread', 2);
  marks.drop('thread', 9);
  await settle();
  assert.deepEqual(page.asked.slice(4), ['deepen 3', 'drop 2']);
  assert.equal(marks.view()!.count, 1);
  // The message goes: the last picture of the page with its marks goes with it, the marks leave the page, the
  // numbers begin again, and the pointer stays on.
  const taken = await marks.take('thread');
  assert.match(taken.picture ?? '', /^picture-\d+$/);
  await settle();
  assert.equal(page.asked.at(-1), 'clear');
  assert.deepEqual(marks.view(), { itemId: 'page', threadId: 'thread', title: 'Fix the header', count: 0, pointing: true });
  assert.deepEqual(await marks.take('thread'), { picture: null });
  page.answers.push({ element: element('d'), styles: '' });
  mouse('mouseDown', 40, 5);
  await settle();
  assert.deepEqual([marked.at(-1)!.n, marked.at(-1)!.name], [1, 'button#d']);
});

test('twelve marks a message, and no more', async () => {
  const { page, marks, marked, said, mouse, target } = setUp();
  marks.toggle('page', target);
  for (let n = 1; n <= 13; n += 1) {
    page.answers.push({ element: element(`e${n}`), styles: '' });
    mouse('mouseDown', n, 5);
  }
  await settle();
  assert.equal(marked.length, 12);
  assert.equal(marks.view()!.count, 12);
  assert.deepEqual(said, ['12 marks at most go with a message']);
  // The thirteenth was drawn by the page before it could be counted: it is taken off again.
  assert.deepEqual(page.asked.slice(-2), ['mark 13,5 as 13', 'drop 13']);
});

test('the pointer is put away by its sign, by Escape on the page, and by the page leaving', async () => {
  const { page, marks, marked, views, mouse, key, target } = setUp();
  marks.toggle('page', target);
  // Any other key is the page's; Escape with a modifier too.
  assert.deepEqual([key('a'), key('Escape', { shift: true })], [false, false]);
  // Escape with no marks on the page: the pointer goes, and nothing is left of it.
  assert.equal(key('Escape'), true);
  await settle();
  assert.equal(marks.view(), null);
  assert.deepEqual(page.removed, ['key-1']);
  assert.equal(page.asked.at(-1), 'end');
  assert.equal(mouse('mouseDown', 5, 5), false);
  assert.equal(page.listenerCount('before-mouse-event'), 0);

  // With marks on the page: the pointer goes, the marks wait for their message, and presses are the page's again.
  marks.toggle('page', target);
  page.answers.push({ element: element('go'), styles: '' });
  mouse('mouseDown', 40, 30);
  await settle();
  marks.toggle('page', target);
  await settle();
  assert.deepEqual(marks.view(), { itemId: 'page', threadId: 'thread', title: 'Fix the header', count: 1, pointing: false });
  assert.equal(mouse('mouseDown', 5, 5), false);
  assert.equal(key('Escape'), false);
  // Its sign again: marking goes on, with the next number.
  marks.toggle('page', target);
  assert.equal(marks.view()!.pointing, true);
  page.answers.push({ element: element('more'), styles: '' });
  mouse('mouseDown', 50, 30);
  await settle();
  assert.deepEqual(marked.map((mark) => mark.n), [1, 2]);
  // Put away again, and the message goes: nothing is left on the page.
  marks.toggle('page', target);
  assert.match((await marks.take('thread')).picture ?? '', /^picture-/);
  await settle();
  assert.equal(marks.view(), null);

  // The page goes to another document: what was drawn went with it, and the pointer is away. A move inside the
  // document (its fragment, its history) is not that.
  marks.toggle('page', target);
  page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  page.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  assert.equal(marks.view()!.pointing, true);
  page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  assert.equal(marks.view(), null);
  assert.equal(views.at(-1), null);

  // The conversation is let go for good: its pointer goes too. The tab is closed: likewise.
  marks.toggle('page', target);
  marks.gone('other');
  assert.equal(marks.view()!.pointing, true);
  marks.gone('thread');
  assert.equal(marks.view(), null);
  marks.toggle('page', target);
  page.gone = true;
  page.emit('destroyed');
  assert.equal(marks.view(), null);
});

test('one page at a time: pointing at another page takes the pointer from the first, and the numbers go on', async () => {
  const first = new FakePage();
  const second = new FakePage();
  const marked: number[] = [];
  const marks = new PageMarks({
    contentsFor: (itemId) => (itemId === 'one' ? first : second) as unknown as WebContents,
    from: (itemId) => `Page ${itemId}`,
    picture: () => Promise.resolve('picture'),
    marked: (mark) => marked.push(mark.n),
    unmarked: () => undefined,
    changed: () => undefined,
    report: () => undefined,
  });
  const press = (page: FakePage, id: string): void => {
    page.answers.push({ element: element(id), styles: '' });
    page.emit('before-mouse-event', { preventDefault: () => undefined }, { type: 'mouseDown', x: 5, y: 5, button: 'left' });
  };
  const target = { threadId: 'thread', title: 'Fix the header' };
  marks.toggle('one', target);
  press(first, 'a');
  await settle();
  marks.toggle('two', target);
  await settle();
  assert.equal(first.asked.at(-1), 'end');
  assert.equal(first.listenerCount('before-mouse-event'), 0);
  assert.equal(marks.view()!.itemId, 'two');
  // The message still has its first mark: the next one is the second.
  assert.equal(marks.view()!.count, 1);
  press(second, 'b');
  await settle();
  assert.deepEqual(marked, [1, 2]);
});
