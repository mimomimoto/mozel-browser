// Which question a window shows, and what the ask view is told (src/main/asker.ts). The views and the chrome page are
// stand-ins that record what they receive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Asker, type AskSurface } from '../src/main/asker.ts';
import { destroyQuestion, permissionQuestion, type About, type AskPlace, type AskShow, type Geometry, type Rect } from '../src/shared/ask.ts';
import { accountQuestion, pinQuestion, waitingQuestion } from '../src/shared/webauthn.ts';

const WINDOW = { width: 1280, height: 820 };
const SIDEBAR = { x: 0, y: 0, width: 280, height: 820 };
const ADDRESS = { x: 12, y: 56, width: 256, height: 32 };
const beside = (anchor: Rect): Geometry => ({ window: WINDOW, anchor, beside: SIDEBAR, over: false });

class View implements AskSurface {
  readonly webContentsId: number;
  shows: AskShow[] = [];
  places: AskPlace[] = [];
  cleared = 0;
  focusAsked = 0;
  bounds: Rect | null = null;
  up = false;
  focused = false;
  constructor(id: number) {
    this.webContentsId = id;
  }
  send(channel: string, payload: unknown): void {
    if (channel === 'ask:show') this.shows.push(payload as AskShow);
    else if (channel === 'ask:place') this.places.push(payload as AskPlace);
    else if (channel === 'ask:focus') this.focusAsked += 1;
    else this.cleared += 1;
  }
  place(bounds: Rect): void {
    this.bounds = bounds;
    this.up = true;
  }
  raise(): void {}
  hide(): void {
    this.up = false;
  }
  focus(): void {
    this.focused = true;
  }
  isFocused(): boolean {
    return this.focused;
  }
  get last(): AskShow | undefined {
    return this.shows[this.shows.length - 1];
  }
}

function setup(options: { scale?: number } = {}) {
  const main = new View(1);
  const located: Array<{ id: string; about: About }> = [];
  const released: string[] = [];
  const inView = new Set<string>(['a']);
  const elsewhere = new Map<string, object>();
  const others = new Map<object, View>();
  const back: string[] = [];
  const held: boolean[] = [];
  const waiting: string[][] = [];
  const asker = new Asker<object>({
    main,
    locate: (id, about) => located.push({ id, about }),
    release: (id) => released.push(id),
    mainSize: () => WINDOW,
    scale: () => options.scale ?? 1,
    mainFocused: () => true,
    inView: (itemId) => inView.has(itemId),
    windowOf: (itemId) => elsewhere.get(itemId) ?? null,
    open: (win) => {
      const view = new View(100 + others.size);
      others.set(win, view);
      return { view, size: () => ({ width: 520, height: 720 }), focused: () => true, focusBack: () => back.push('other') };
    },
    focusBack: (to) => {
      main.focused = false;
      back.push(to);
    },
    raise: () => undefined,
    held: (holding) => held.push(holding),
    waiting: (itemIds) => waiting.push(itemIds),
  });
  /** The ask page's side: it measures the card it was told to draw. */
  const measure = (view: View = main): void => asker.measured(view.webContentsId, view.last!.id, { width: view.last!.shape === 'mid' ? 420 : 340, height: 98 });
  return { asker, main, located, released, inView, elsewhere, others, back, held, waiting, measure };
}

const close = destroyQuestion({ icon: 'folder', title: 'Close 5 tabs?', deed: 'Close 5 Tabs' });
const camera = (origin = 'https://atlas.example') => permissionQuestion({ origin, permission: 'media', detail: null, rememberable: true });
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test('a question is located, measured and placed beside its cause; its answer comes back', async () => {
  const t = setup();
  const answer = t.asker.ask(close, { at: 'element', token: 'e1' }, { id: 'one', still: false });
  assert.deepEqual(t.located, [{ id: 'one', about: { at: 'element', token: 'e1' } }]);
  assert.equal(t.main.shows.length, 0, 'nothing is drawn before its place is known');
  t.asker.located('one', beside({ x: 12, y: 290, width: 256, height: 28 }));
  assert.deepEqual({ shape: t.main.last?.shape, modal: t.main.last?.modal, light: t.main.last?.light, focus: t.main.last?.focus, still: t.main.last?.still }, { shape: 'at', modal: true, light: true, focus: 'out', still: false });
  assert.equal(t.main.up, false, 'not on screen before the card is measured');
  t.measure();
  assert.deepEqual(t.main.bounds, { x: 0, y: 0, width: 1280, height: 820 }, 'it holds the window: the view covers it');
  assert.deepEqual(t.main.places, [{ id: 'one', mid: false, x: 288, y: 277, notch: { side: 'left', at: 27 }, origin: { x: -8, y: 27 }, width: 1280, height: 820, arrive: true }]);
  assert.equal(t.main.focused, true, 'the keyboard goes to the question');
  // Its cause moves (the sidebar is resized): the card follows without arriving again.
  t.asker.located('one', { window: WINDOW, anchor: { x: 12, y: 290, width: 296, height: 28 }, beside: { ...SIDEBAR, width: 320 }, over: false });
  assert.deepEqual({ x: t.main.places[1]?.x, arrive: t.main.places[1]?.arrive }, { x: 328, arrive: false });
  // The app comes to the front: the question takes the keyboard it would have taken.
  t.main.focused = false;
  t.asker.windowFocused();
  assert.deepEqual([t.main.focused, t.main.focusAsked], [true, 1]);
  // Only answers the question offers, and only from the view it is shown in.
  t.asker.answered(1, 'one', 'format-disk', false, false);
  t.asker.answered(7, 'one', 'go', false, false);
  t.asker.answered(1, 'one', 'go', true, false);
  assert.deepEqual(await answer, { action: 'go', remember: false }, 'nothing is remembered where the question offers no such thing');
  assert.deepEqual(t.released, ['one']);
  assert.deepEqual(t.back, ['page'], 'the keyboard goes back');
});

test('a site’s request covers only its card, takes no keyboard, and shows while its page is in view', async () => {
  const t = setup();
  const answer = t.asker.ask(camera(), { at: 'address', itemId: 'a' }, { id: 'cam', still: false });
  t.asker.located('cam', beside(ADDRESS));
  assert.deepEqual({ modal: t.main.last?.modal, focus: t.main.last?.focus }, { modal: false, focus: null });
  t.measure();
  assert.deepEqual(t.main.bounds, { x: 264, y: 29, width: 398, height: 164 }, 'the page around the card stays in use');
  assert.deepEqual({ x: t.main.places[0]?.x, y: t.main.places[0]?.y, width: t.main.places[0]?.width, height: t.main.places[0]?.height }, { x: 24, y: 16, width: 398, height: 164 });
  assert.equal(t.main.focused, false, 'what is being typed stays in the page');
  // A command takes the keyboard there (F6).
  assert.equal(t.asker.goTo(), true);
  assert.deepEqual([t.main.focused, t.main.focusAsked], [true, 1]);
  t.main.focused = false;
  // Another tab comes to the front: the question waits and reappears, without the entry animation, when its page is back.
  // While it waits its tab's row is marked; not while it is shown.
  assert.deepEqual(t.waiting, []);
  t.inView.delete('a');
  t.asker.refresh();
  await tick();
  assert.equal(t.main.up, false);
  assert.deepEqual(t.waiting, [['a']]);
  t.inView.add('a');
  t.asker.refresh();
  assert.deepEqual(t.waiting, [['a'], []]);
  t.asker.located('cam', beside(ADDRESS));
  assert.equal(t.main.last?.still, true);
  t.measure();
  assert.equal(t.main.up, true);
  t.asker.answered(1, 'cam', 'allow', true, false);
  assert.deepEqual(await answer, { action: 'allow', remember: true });
});

test('what holds the window comes before a site’s request, which is back afterwards', async () => {
  const t = setup();
  void t.asker.ask(camera(), { at: 'address', itemId: 'a' }, { id: 'cam', still: false });
  t.asker.located('cam', beside(ADDRESS));
  t.measure();
  const closing = t.asker.ask(close, { at: 'element', token: 'e1' }, { id: 'close', still: true });
  assert.equal(t.located[t.located.length - 1]?.id, 'close');
  t.asker.located('close', beside({ x: 12, y: 290, width: 256, height: 28 }));
  assert.deepEqual({ id: t.main.last?.id, still: t.main.last?.still }, { id: 'close', still: true }, 'what the keyboard asked for does not move');
  t.measure();
  t.asker.answered(1, 'close', 'cancel', false, true);
  assert.deepEqual(await closing, { action: 'cancel', remember: false });
  // Whatever is above the page (the palette) is told when the window is held and released; a site's request holds nothing.
  assert.deepEqual(t.held, [true, false]);
  assert.equal(t.asker.holding(), false);
  assert.equal(t.located[t.located.length - 1]?.id, 'cam', 'the request that waited is located again');
  t.asker.located('cam', beside(ADDRESS));
  assert.equal(t.main.last?.id, 'cam');
  await tick();
  assert.equal(t.main.up, true, 'the view is not taken away between the two');
});

test('a question that went away unanswered resolves with nothing, and the next one shows', async () => {
  const t = setup();
  const first = t.asker.ask(camera(), { at: 'address', itemId: 'a' }, { id: 'one' });
  const second = t.asker.ask(camera('https://b.example'), { at: 'address', itemId: 'a' }, { id: 'two' });
  t.asker.located('one', beside(ADDRESS));
  t.measure();
  t.asker.cancel('one');
  assert.equal(await first, null);
  assert.equal(t.located[t.located.length - 1]?.id, 'two');
  // Its tab is gone, and so is the question.
  t.asker.cancelForItem('a');
  assert.equal(await second, null);
  await tick();
  assert.equal(t.main.up, false);
  assert.equal(t.main.cleared > 0, true);
});

test('what has no place, or no room beside its cause, comes to the middle and holds the window', () => {
  const t = setup();
  void t.asker.ask(camera(), { at: 'address', itemId: 'a' }, { id: 'cam' });
  t.asker.located('cam', { window: WINDOW, anchor: null, beside: null, over: false });
  assert.deepEqual({ shape: t.main.last?.shape, modal: t.main.last?.modal, focus: t.main.last?.focus }, { shape: 'mid', modal: true, focus: 'out' });
  t.measure();
  assert.deepEqual(t.main.places[0], { id: 'cam', mid: true, x: 0, y: 0, notch: null, origin: { x: 0, y: 0 }, width: 1280, height: 820, arrive: true });
  assert.deepEqual(t.main.bounds, { x: 0, y: 0, width: 1280, height: 820 });
  // The app's own notice needs no position.
  const u = setup({ scale: 1.25 });
  void u.asker.ask({ ...close, kind: 'notice', raised: 'app' }, { at: 'window' });
  assert.equal(u.located.length, 0);
  assert.equal(u.main.last?.shape, 'mid');
  u.measure();
  assert.deepEqual(u.main.bounds, { x: 0, y: 0, width: 1600, height: 1025 }, 'the chrome’s pixels are scaled to the window’s');
});

test('a tab in a window of its own is asked about there, in the middle', async () => {
  const t = setup();
  const win = {};
  t.elsewhere.set('p', win);
  const answer = t.asker.ask(camera(), { at: 'address', itemId: 'p' }, { id: 'pop' });
  const view = t.others.get(win)!;
  assert.equal(t.main.shows.length, 0);
  assert.deepEqual({ shape: view.last?.shape, modal: view.last?.modal }, { shape: 'mid', modal: true });
  t.measure(view);
  assert.deepEqual(view.bounds, { x: 0, y: 0, width: 520, height: 720 });
  t.asker.answered(view.webContentsId, 'pop', 'block', false, false);
  assert.deepEqual(await answer, { action: 'block', remember: false });
});

test('a chrome page that started anew: what it asked has nobody waiting', async () => {
  const t = setup();
  const own = t.asker.ask(close, { at: 'element', token: 'e1' }, { id: 'own', fromChrome: true });
  const site = t.asker.ask(camera(), { at: 'address', itemId: 'a' }, { id: 'cam' });
  t.asker.chromeRestarted();
  assert.equal(await own, null);
  assert.equal(t.located[t.located.length - 1]?.id, 'cam', 'what main asked is located again');
  void site;
});

test('a window that closes answers nothing: what was up and what waited resolve with no answer, and nothing shows', async () => {
  const { asker, main, inView, measure } = setup();
  const up = asker.ask(close, { at: 'window' });
  measure();
  const waits = asker.ask(camera(), { at: 'address', itemId: 'b' });
  assert.equal(inView.has('b'), false);
  const shown = main.shows.length;
  asker.closed();
  assert.equal(await Promise.race([up, tick().then(() => 'no answer')]), null);
  assert.equal(await Promise.race([waits, tick().then(() => 'no answer')]), null);
  inView.add('b');
  asker.refresh();
  assert.equal(main.shows.length, shown);
  assert.equal(asker.holding(), false);
});

test('a security key’s card takes the keyboard beside the address, and a row of its choices is an answer it has', async () => {
  const t = setup();
  const waiting = t.asker.ask(waitingQuestion({ kind: 'get', uv: 'preferred', discoverable: false, timeout: null }, 'https://atlas.example', { elsewhere: false, onKey: true, noKey: false }), { at: 'address', itemId: 'a' }, { id: 'webauthn-3', still: false });
  t.asker.located('webauthn-3', beside(ADDRESS));
  assert.deepEqual({ modal: t.main.last?.modal, focus: t.main.last?.focus }, { modal: false, focus: 'out' }, 'the page waits on the user, not on what is typed');
  t.measure();
  assert.equal(t.main.focused, true);
  // The key holds two accounts for the site: the same card asks which one, without the entry animation.
  const choosing = t.asker.ask(accountQuestion('https://atlas.example', [{ displayName: 'Mina' }, { displayName: 'Ren' }]), { at: 'address', itemId: 'a' }, { id: 'webauthn-3', still: true });
  assert.equal(await waiting, null, 'the waiting card gave way');
  t.asker.located('webauthn-3', beside(ADDRESS));
  assert.equal(t.main.last?.still, true);
  t.measure();
  t.asker.answered(1, 'webauthn-3', 'account-7', false, false);
  t.asker.answered(1, 'webauthn-3', 'account-1', false, true);
  assert.deepEqual(await choosing, { action: 'account-1', remember: false }, 'a row it has, not one it has not');
});

test('a field’s words go back with its go action only, and only within its bounds', async () => {
  const t = setup();
  const pin = pinQuestion('https://bank.example', { retries: null, wrong: false });
  const first = t.asker.ask(pin, { at: 'address', itemId: 'a' }, { id: 'pin1', still: false });
  t.asker.located('pin1', beside(ADDRESS));
  t.measure();
  t.asker.answered(1, 'pin1', 'pin', false, true, '123456');
  assert.deepEqual(await first, { action: 'pin', remember: false, value: '123456' });
  const short = t.asker.ask(pin, { at: 'address', itemId: 'a' }, { id: 'pin2', still: false });
  t.asker.located('pin2', beside(ADDRESS));
  t.measure();
  t.asker.answered(1, 'pin2', 'pin', false, true, '12');
  assert.deepEqual(await short, { action: 'pin', remember: false }, 'too short for the field: no words');
  const out = t.asker.ask(pin, { at: 'address', itemId: 'a' }, { id: 'pin3', still: false });
  t.asker.located('pin3', beside(ADDRESS));
  t.measure();
  t.asker.answered(1, 'pin3', 'cancel', false, true, '123456');
  assert.deepEqual(await out, { action: 'cancel', remember: false }, 'the way out carries nothing');
});
