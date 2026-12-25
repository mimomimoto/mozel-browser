// The conversations on the windows' stages (main/conversation-views.ts) against stand-ins for their pages: which are on
// screen and where, which pages are kept and what the others leave, who is told what, and the keyboard.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import type { BrowserWindow, Rectangle, WebContents } from 'electron';
import { ConversationViews, type OpenStage, type ViewPage } from '../src/main/conversation-views.ts';
import { chatItemId, ownerOfPane, pagesToLetGo, type ConversationPane } from '../src/shared/conversation-pane.ts';

/** A page that writes down what it is told, and where its view stands. */
class FakePage {
  static made: FakePage[] = [];
  readonly id = 100 + FakePage.made.length;
  told: Array<[string, unknown]> = [];
  bounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 };
  visible = false;
  gone = false;
  focused = 0;
  readonly lost: () => void;
  readonly view = {
    webContents: { id: this.id, on: () => undefined, isDestroyed: () => this.gone, isFocused: () => false, focus: () => (this.focused += 1), setZoomFactor: () => undefined },
    getBounds: () => this.bounds,
    setBounds: (bounds: Rectangle) => (this.bounds = bounds),
    setVisible: (on: boolean) => (this.visible = on),
  };
  constructor(lost: () => void) {
    this.lost = lost;
    FakePage.made.push(this);
  }
  get there() {
    return this.gone ? null : this.view;
  }
  owns(sender: { id: number }): boolean {
    return sender.id === this.id;
  }
  markReady(): void {}
  send(channel: string, payload: unknown): void {
    this.told.push([channel, payload]);
  }
  rest(): void {}
  destroy(): void {
    this.gone = true;
  }
  /** What it was told on a channel. */
  of(channel: string): unknown[] {
    return this.told.filter(([one]) => one === channel).map(([, payload]) => payload);
  }
}

const AT: Rectangle = { x: 280, y: 40, width: 900, height: 700 };
/** The world the views ask about: the tabs with their threads, and what each window's stage shows. */
let tabs: Map<string, string>;
let stages: Map<string, OpenStage | null>;
let children: unknown[];
let views: ConversationViews;

const paneOf = (id: string): ConversationPane | null => {
  const threadId = tabs.get(id);
  return threadId === undefined ? null : { id, threadId, presetId: 't3', page: null, front: false };
};
const show = (...items: string[]): void => {
  stages.set('w1', { items: new Set(items), alone: null });
};
const place = (...ids: string[]): void => views.place('w1', ids.map((id) => ({ id, ...AT })));
/** Shows one tab alone, as a press on its row does. */
const front = (id: string): void => {
  show(ownerOfPane(id));
  place(id);
};
/** The page a conversation is on: the last told that it draws it. */
const pageOf = (id: string): FakePage => FakePage.made.filter((page) => !page.gone && (page.of('conversation:pane').at(-1) as { pane: { id: string } } | undefined)?.pane.id === id).at(-1)!;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  FakePage.made = [];
  tabs = new Map(['a', 'b', 'c', 'd', 'e'].map((id) => [id, `t3-${id}`]));
  stages = new Map();
  children = [];
  const win = { isFocused: () => true, contentView: { addChildView: (view: unknown) => children.push(view), removeChildView: (view: unknown) => (children = children.filter((one) => one !== view)) } } as unknown as BrowserWindow;
  views = new ConversationViews({
    newPage: (lost) => new FakePage(lost) as unknown as ViewPage,
    scheme: () => ({ seed: null }),
    scale: () => 1,
    windows: () => ['w1'],
    window: (key) => (key === 'w1' ? win : null),
    windowFor: () => 'w1',
    stage: (key) => stages.get(key) ?? null,
    describe: paneOf,
    known: (threadId) => [...tabs.values()].includes(threadId),
    claim: () => undefined,
    raise: () => undefined,
    wire: () => undefined,
  });
});

test('a conversation stands where the window’s page says while its tab is on the stage, and nowhere else', () => {
  front('a');
  const a = pageOf('a');
  assert.deepEqual([a.visible, a.bounds], [true, AT]);
  assert.deepEqual(a.of('conversation:shown'), [{ on: true, focused: true }]);
  // Another tab in front, before the window's page has said a word: it goes at once.
  show('web');
  views.stagesChanged();
  assert.equal(a.visible, false);
  assert.deepEqual(a.of('conversation:shown').at(-1), { on: false, focused: true });
});

test('a tab alone on the stage is shown at once, where one alone stands; the window’s page may move it after', () => {
  stages.set('w1', { items: new Set(['b']), alone: { itemId: 'b', bounds: AT } });
  views.stagesChanged();
  assert.deepEqual([pageOf('b').visible, pageOf('b').bounds], [true, AT]);
  // (A web page alone there has no conversation to show.)
  stages.set('w1', { items: new Set(['web']), alone: { itemId: 'web', bounds: AT } });
  views.stagesChanged();
  assert.equal(pageOf('b').visible, false);
  assert.equal(FakePage.made.length, 1);
});

test('what covers the stage takes its conversations out of sight; they are back where they stood', () => {
  front('a');
  stages.set('w1', null);
  views.stagesChanged();
  assert.equal(pageOf('a').visible, false);
  show('a');
  views.stagesChanged();
  assert.deepEqual([pageOf('a').visible, pageOf('a').bounds], [true, AT]);
});

test('the panel beside a page goes with that page', () => {
  tabs.set(chatItemId('web'), 't3-page');
  front(chatItemId('web'));
  assert.equal(pageOf(chatItemId('web')).visible, true);
  show('other');
  views.stagesChanged();
  assert.equal(pageOf(chatItemId('web')).visible, false);
});

test('the two shown last keep their pages; one let go is drawn again from what it left, once', () => {
  for (const id of ['a', 'b', 'c', 'd']) {
    front(id);
    // What it would leave, told as it goes out of sight.
    show('web');
    views.stagesChanged();
    views.keep(pageOf(id).view.webContents as unknown as WebContents, { words: id }, false);
    mock.timers.tick(10);
  }
  assert.deepEqual(FakePage.made.filter((page) => !page.gone).map((page) => (page.of('conversation:pane')[0] as { pane: { id: string } }).pane.id), ['c', 'd']);
  front('a');
  const again = pageOf('a').of('conversation:pane') as Array<{ memo: unknown }>;
  assert.deepEqual(again.map((one) => one.memo), [{ words: 'a' }]);
  // One that never left its page is given nothing back: its page has it.
  front('d');
  assert.equal(pageOf('d').of('conversation:pane').length, 1);
});

test('a page that holds something unsent stays, however many were shown since', () => {
  front('a');
  const a = pageOf('a');
  show('web');
  views.stagesChanged();
  views.keep(a.view.webContents as unknown as WebContents, {}, true);
  for (const id of ['b', 'c', 'd', 'e']) {
    front(id);
    mock.timers.tick(3_000);
  }
  assert.equal(a.gone, false);
  // It was sent: the page may go.
  views.keep(a.view.webContents as unknown as WebContents, {}, false);
  assert.equal(a.gone, true);
});

test('a page that went out of sight is not let go before it has said what it holds; one that says nothing goes after a while', () => {
  for (const id of ['a', 'b', 'c', 'd']) {
    front(id);
    mock.timers.tick(10);
  }
  // Four tabs in a blink: nobody has said a word yet, and what was typed in the first is still on its page alone.
  const [a, b, c] = [pageOf('a'), pageOf('b'), pageOf('c')];
  assert.equal(a.gone, false);
  views.keep(b.view.webContents as unknown as WebContents, {}, false);
  views.keep(c.view.webContents as unknown as WebContents, {}, false);
  assert.equal(a.gone, false, 'still waited for');
  views.keep(a.view.webContents as unknown as WebContents, { words: 'typed a moment ago' }, false);
  assert.deepEqual([a.gone, b.gone, c.gone], [true, false, false]);
  front('a');
  assert.deepEqual((pageOf('a').of('conversation:pane')[0] as { memo: unknown }).memo, { words: 'typed a moment ago' });
  // Without a word (its page hangs, or draws nothing yet) it is waited for no longer than some seconds.
  const d = pageOf('d');
  views.stagesChanged();
  assert.deepEqual([b.gone, c.gone, d.gone], [false, false, false]);
  mock.timers.tick(3_000);
  views.stagesChanged();
  assert.deepEqual([b.gone, c.gone, d.gone], [true, false, false]);
});

test('which pages go: neither those on screen nor those that hold something, and of the rest all but the last two', () => {
  const page = (id: string, hiddenAt: number, more: { shown?: boolean; busy?: boolean } = {}) => ({ id, hiddenAt, shown: false, busy: false, ...more });
  assert.deepEqual(pagesToLetGo([page('a', 1), page('b', 4), page('c', 3), page('d', 2), page('e', 0, { shown: true }), page('f', 0, { busy: true })]), ['d', 'a']);
  assert.deepEqual(pagesToLetGo([page('a', 1), page('b', 2)]), []);
});

test('an event of one conversation reaches its page alone, on screen or not; the lists reach those on screen', () => {
  front('a');
  front('b');
  const [a, b] = [pageOf('a'), pageOf('b')];
  views.hear('agent:event', { threadId: 't3-a', seq: 1, event: { type: 'reread' } });
  assert.deepEqual([a.of('agent:event').length, b.of('agent:event').length], [1, 0]);
  views.hear('agents:update', []);
  views.hearState('w1', { on: 1, rev: 2, items: {}, parts: {} });
  views.hearState('w2', { on: 1, rev: 2, items: {}, parts: {} });
  assert.deepEqual([a.of('agents:update').length, b.of('agents:update').length, a.of('state:update').length, b.of('state:update').length], [0, 1, 0, 1]);
  // What is for the window's own page alone reaches neither.
  views.hear('toast', { message: 'x' });
  assert.deepEqual([a.of('toast').length, b.of('toast').length], [0, 0]);
});

test('something asked of a conversation that is not drawn makes its page out of sight, which draws it first', async () => {
  const asked = views.ask('c', 'insert', ['For later', false]);
  const c = pageOf('c');
  assert.equal(c.visible, false);
  assert.deepEqual(c.told.map(([channel]) => channel).filter((channel) => channel !== 'scheme:changed'), ['conversation:pane', 'conversation:act']);
  const { call } = c.of('conversation:act')[0] as { call: number };
  // (Another conversation's page cannot answer for it.)
  front('a');
  views.answered(pageOf('a').view.webContents as unknown as WebContents, call, 'forged');
  views.answered(c.view.webContents as unknown as WebContents, call, 'done');
  assert.equal(await asked, 'done');
  // No answer comes: nothing waits for ever. And a conversation that is no more is asked nothing.
  const late = views.ask('c', 'find', ['x', true, false]);
  mock.timers.tick(8_000);
  assert.equal(await late, undefined);
  assert.equal(await views.ask('nobody', 'endFind', []), undefined);
});

test('the keyboard waits for a conversation on its way to the screen, and not for ever', () => {
  views.focus('a');
  front('a');
  assert.deepEqual([pageOf('a').focused, pageOf('a').of('conversation:keyboard').length], [1, 1]);
  views.focus('b');
  mock.timers.tick(6_000);
  front('b');
  assert.equal(pageOf('b').focused, 0);
  // Another window has it: the field is ready, and nothing is taken from there.
  views.focus('b', false);
  assert.deepEqual([pageOf('b').focused, pageOf('b').of('conversation:keyboard').length], [0, 1]);
});

test('a tab whose chat was begun is told its new conversation; one that was closed takes its page along', () => {
  tabs.set('a', 'draft-1');
  front('a');
  const a = pageOf('a');
  tabs.set('a', 't3-begun');
  views.follow();
  assert.deepEqual((a.of('conversation:pane') as Array<{ pane: ConversationPane }>).map((one) => one.pane.threadId), ['draft-1', 't3-begun']);
  views.follow();
  assert.equal(a.of('conversation:pane').length, 2, 'said once');
  tabs.delete('a');
  views.follow();
  assert.deepEqual([a.gone, children.length], [true, 0]);
});

test('a page whose renderer died is told again what it stood for', () => {
  front('a');
  const a = pageOf('a');
  a.told = [];
  a.lost();
  assert.deepEqual(a.told.map(([channel]) => channel), ['conversation:pane', 'conversation:shown']);
});

test('the next conversation is given the page that stands ready', () => {
  front('a');
  mock.timers.tick(1_500);
  assert.equal(FakePage.made.length, 2);
  const [, ready] = FakePage.made;
  front('b');
  assert.equal(pageOf('b'), ready);
});

test('begun from the home by a press, its field comes from where the home’s stood, once', () => {
  views.begunAt('w1', { left: 500, top: 300 });
  front('a');
  front('b');
  assert.deepEqual((pageOf('a').of('conversation:pane')[0] as { from: unknown }).from, { left: 220, top: 260 });
  assert.equal((pageOf('b').of('conversation:pane')[0] as { from: unknown }).from, null);
});

test('a window that closes takes its conversations’ pages along', () => {
  front('a');
  front('b');
  views.leave('w1');
  assert.deepEqual([pageOf('a'), pageOf('b')], [undefined, undefined]);
  assert.equal(children.length, 0);
});
