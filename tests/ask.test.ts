// How a question is asked (src/shared/ask.ts): who gets the keyboard, what Escape and ⌘⏎ answer, where the card stands
// beside its cause, and what the ask view covers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aboutSchema,
  deed,
  destroyQuestion,
  externalQuestion,
  firstFocus,
  holds,
  MARGIN,
  mergeQuestion,
  permissionQuestion,
  placeCard,
  questionSchema,
  resendQuestion,
  shareQuestion,
  systemRefusedQuestion,
  viewRect,
  wayOut,
  type Geometry,
  type Question,
} from '../src/shared/ask.ts';
import { plain } from './helpers/ask-words.ts';

const WINDOW = { width: 1280, height: 820 };
const SIDEBAR = { x: 0, y: 0, width: 280, height: 820 };
const CARD = { width: 340, height: 98 };
const at = (geometry: Partial<Geometry>): Geometry => ({ window: WINDOW, anchor: null, beside: null, over: false, ...geometry });

const offer: Question = {
  kind: 'offer',
  raised: 'you',
  icon: 'key',
  title: ['Save this password?'],
  detail: [{ site: 'mina' }, ' at ', { site: 'atlas.example' }],
  note: null,
  remember: null,
  actions: [
    { id: 'not-now', label: 'Not Now', role: 'out' },
    { id: 'save', label: 'Save', role: 'go' },
  ],
  start: null,
};
const camera = permissionQuestion({ origin: 'https://atlas.example', permission: 'media', detail: 'video', rememberable: true });
const close = destroyQuestion({ icon: 'folder', title: 'Close 5 tabs in “Research”?', deed: 'Close 5 Tabs' });

test('a pull request is merged in one way, the others a press away; the deed says which, and nothing of it can be taken back', () => {
  const squash = mergeQuestion('Fix the parser', 'main', 'squash', true);
  assert.deepEqual(squash.title, ['Merge “Fix the parser” into main on the host?']);
  assert.deepEqual(squash.actions.map((action) => [action.id, action.label, action.role]), [
    ['cancel', 'Cancel', 'out'],
    ['another', 'Another Way…', 'other'],
    ['squash', 'Squash and Merge', 'destroy'],
  ]);
  assert.deepEqual(squash.detail, ['Squashed: its commits become one. This cannot be taken back from here.']);
  assert.equal(questionSchema.parse(squash).kind, 'destroy');
  // A host that allows one merge method: that method only, nothing else to choose.
  const one = mergeQuestion('Fix the parser', null, 'rebase', false);
  assert.deepEqual(one.actions.map((action) => [action.id, action.label, action.role]), [['cancel', 'Cancel', 'out'], ['rebase', 'Rebase and Merge', 'destroy']]);
  assert.deepEqual(one.title, ['Merge “Fix the parser” into its base on the host?']);
  assert.deepEqual(one.detail, ['Rebased: its commits are put on top one by one. This cannot be taken back from here.']);
  // The keyboard starts on the way out, as for every irreversible action.
  assert.equal(firstFocus(squash, true), 'out');
});

test('what would be lost holds the window; an offer and a site’s request leave the page in use', () => {
  assert.equal(holds(close, { at: 'element', token: 'e1' }), true);
  assert.equal(holds(offer, { at: 'address', itemId: 'a' }), false);
  assert.equal(holds(camera, { at: 'address', itemId: 'a' }), false);
  // A question without a place goes to the middle, and the middle holds the window whatever is asked.
  assert.equal(holds(offer, { at: 'window' }), true);
});

test('the keyboard: on the way out before something is destroyed, left in the page for a site’s request', () => {
  assert.equal(firstFocus(close, true), 'out', 'a stray Enter keeps everything');
  assert.equal(firstFocus(offer, false), 'go');
  assert.equal(firstFocus(camera, false), null, 'what is being typed stays in the page');
  assert.equal(firstFocus(camera, true), 'out', 'a request that holds the window starts on Block');
  assert.equal(firstFocus({ ...offer, kind: 'guard', start: 'out' }, true), 'out', 'a question may say where it starts');
  assert.equal(firstFocus({ ...camera, kind: 'notice', start: 'out' }, false), 'out', 'a page’s question that says so takes it: the page waits on the user (a security key)');
});

test('Escape takes the way out, ⌘⏎ does the deed; a notice has one plain answer for both', () => {
  assert.equal(wayOut(close)?.label, 'Cancel');
  assert.equal(deed(close)?.label, 'Close 5 Tabs');
  assert.equal(deed(close)?.role, 'destroy');
  const notice: Question = { ...offer, kind: 'notice', raised: 'app', actions: [{ id: 'log', label: 'Show Log', role: 'other' }, { id: 'continue', label: 'Continue', role: 'go' }] };
  assert.equal(wayOut(notice)?.label, 'Continue', 'Escape on a notice never does the thing beside the point');
  assert.equal(deed(notice)?.label, 'Continue');
});

test('a site’s question begins with the site’s name; https is not said, http is', () => {
  assert.equal(plain(camera.title), 'atlas.example wants to use your camera or microphone (camera)');
  assert.deepEqual(camera.title[0], { site: 'atlas.example' });
  assert.equal(camera.remember, 'Remember');
  const plainHttp = permissionQuestion({ origin: 'http://127.0.0.1:8080', permission: 'popups', detail: null, rememberable: false });
  assert.equal(plain(plainHttp.title), 'http://127.0.0.1:8080 wants to open a new tab by itself');
  assert.equal(plainHttp.remember, null, 'an answer that cannot be kept offers no checkbox');
  const unknown = permissionQuestion({ origin: 'https://a.example', permission: 'something-new', detail: null, rememberable: true });
  assert.equal(plain(unknown.title), 'a.example wants to use “something-new”');
});

test('a link for another app: asked for the site that wants it, or for the user who typed it', () => {
  const site = externalQuestion({ url: 'mailto:someone@example.com', origin: 'https://atlas.example', rememberable: true });
  assert.equal(plain(site.title), 'atlas.example wants to open a link in another app');
  assert.equal(plain(site.detail ?? []), 'mailto:someone@example.com');
  assert.equal(site.remember, 'Always for mailto: from this site');
  assert.equal(site.raised, 'page');
  const typed = externalQuestion({ url: `zoommtg://${'x'.repeat(200)}`, origin: 'typed', rememberable: true });
  assert.equal(plain(typed.title), 'Open this link in another app?');
  assert.equal(typed.raised, 'you');
  assert.equal(typed.remember, 'Always for zoommtg:');
  assert.equal(plain(typed.detail ?? []).length, 81, 'a long link is cut');
});

test('beside the sidebar, level with its cause, when the cause is in the sidebar', () => {
  const row = { x: 12, y: 290, width: 256, height: 28 };
  const placed = placeCard(at({ anchor: row, beside: SIDEBAR }), CARD);
  assert.deepEqual(placed, { kind: 'at', x: 288, y: 277, notch: { side: 'left', at: 27 }, origin: { x: -8, y: 27 } });
  // A cause near the bottom: the card stays inside the window and its notch moves down to point at it.
  const low = placeCard(at({ anchor: { x: 12, y: 780, width: 256, height: 28 }, beside: SIDEBAR }), CARD);
  assert.equal(low.kind, 'at');
  if (low.kind !== 'at') return;
  assert.equal(low.y, 820 - 98 - 8);
  assert.deepEqual(low.notch, { side: 'left', at: 80 }, 'never on the rounded corner');
});

test('under a button anywhere else, above it where there is no room, in the middle when nothing fits', () => {
  const button = { x: 900, y: 300, width: 60, height: 24 };
  const under = placeCard(at({ anchor: button }), CARD);
  assert.deepEqual(under, { kind: 'at', x: 903, y: 334, notch: { side: 'up', at: 27 }, origin: { x: 27, y: -8 } });
  // At the right edge the card is pushed in and the notch still points at the button.
  const edge = placeCard(at({ anchor: { x: 1230, y: 300, width: 30, height: 24 } }), CARD);
  assert.equal(edge.kind, 'at');
  if (edge.kind === 'at') {
    assert.equal(edge.x, 1280 - 340 - 8);
    assert.equal(edge.notch?.at, 1245 - edge.x);
  }
  const above = placeCard(at({ anchor: { x: 900, y: 780, width: 60, height: 24 } }), CARD);
  assert.deepEqual(above, { kind: 'at', x: 903, y: 780 - 10 - 98, notch: { side: 'down', at: 27 }, origin: { x: 27, y: 106 } });
  assert.deepEqual(placeCard(at({}), CARD), { kind: 'mid' });
  assert.deepEqual(placeCard(at({ window: { width: 320, height: 200 }, anchor: button }), CARD), { kind: 'mid' }, 'a window too small for it');
  // A sidebar so wide that nothing fits beside it: the card hangs under its cause instead.
  const wide = placeCard(at({ window: { width: 700, height: 820 }, anchor: { x: 12, y: 290, width: 256, height: 28 }, beside: { x: 0, y: 0, width: 420, height: 820 } }), CARD);
  assert.equal(wide.kind === 'at' && wide.notch?.side, 'up');
});

test('over a pane: in its width, under its bar, pointing at nothing', () => {
  const pane = { x: 288, y: 8, width: 984, height: 804 };
  assert.deepEqual(placeCard(at({ anchor: pane, over: true }), CARD), { kind: 'at', x: 610, y: 60, notch: null, origin: { x: 170, y: 0 } });
});

test('the view covers the card and the room for its shadow, or the whole window while it holds it', () => {
  const placed = placeCard(at({ anchor: { x: 12, y: 290, width: 256, height: 28 }, beside: SIDEBAR }), CARD);
  assert.deepEqual(viewRect(placed, CARD, WINDOW, true), { x: 0, y: 0, width: 1280, height: 820 });
  assert.deepEqual(viewRect(placed, CARD, WINDOW, false), { x: 288 - MARGIN.left, y: 277 - MARGIN.top, width: 340 + MARGIN.left + MARGIN.right, height: 98 + MARGIN.top + MARGIN.bottom });
  assert.deepEqual(viewRect({ kind: 'mid' }, CARD, WINDOW, false), { x: 0, y: 0, width: 1280, height: 820 });
  // At the window's edge the view ends with the window.
  const corner = viewRect({ kind: 'at', x: 932, y: 714, notch: null, origin: { x: 0, y: 0 } }, CARD, WINDOW, false);
  assert.equal(corner.x + corner.width, 1280);
  assert.equal(corner.y + corner.height, 820);
});

test('what crosses between the processes is checked: a question of the right shape, a place by a plain name', () => {
  assert.deepEqual(questionSchema.parse(close), close);
  assert.deepEqual(questionSchema.parse(camera), camera);
  assert.throws(() => questionSchema.parse({ ...close, icon: 'skull' }));
  assert.throws(() => questionSchema.parse({ ...close, actions: [...close.actions, ...close.actions] }), 'three answers at most');
  assert.throws(() => questionSchema.parse({ ...close, extra: true }));
  const choose = { ...offer, choices: [{ id: 'account-0', label: 'Mina', detail: 'mina@atlas.example' }, { id: 'account-1', label: 'Ren' }] };
  assert.deepEqual(questionSchema.parse(choose), choose, 'rows to choose between');
  assert.throws(() => questionSchema.parse({ ...offer, choices: [{ id: 'a b', label: 'Mina' }] }), 'a row is answered by a plain name');
  assert.throws(() => questionSchema.parse({ ...offer, choices: [{ id: 'a', label: '' }] }));
  assert.deepEqual(aboutSchema.parse({ at: 'address', itemId: null }), { at: 'address', itemId: null });
  assert.throws(() => aboutSchema.parse({ at: 'element', token: 'a b' }));
  assert.throws(() => aboutSchema.parse({ at: 'element', token: '__proto__ ' }));
});

test('a form is sent again only on purpose: the card holds the window, and a stray Return sends nothing', () => {
  const question = resendQuestion('shop.example');
  assert.deepEqual(questionSchema.parse(question), question);
  assert.equal(holds(question, { at: 'address', itemId: 'a' }), true);
  assert.equal(firstFocus(question, true), 'out');
  assert.equal(wayOut(question)?.id, 'cancel');
  assert.equal(deed(question)?.id, 'send');
  assert.match(plain(question.detail!), /^shop\.example made this page from a form you sent\./);
  assert.match(plain(resendQuestion('').detail!), /^This page was made from a form you sent\./);
});

test('macOS keeps a device or the screen from Mozel: the card says where to allow it, and offers to open that pane', () => {
  const mic = systemRefusedQuestion('microphone');
  assert.deepEqual(mic.title, ['macOS does not let Mozel use the microphone']);
  assert.deepEqual(mic.detail, ['Allow Mozel under Privacy & Security › Microphone in System Settings, then try again.']);
  assert.deepEqual(mic.actions.map((a) => [a.id, a.label, a.role]), [['close', 'Not Now', 'out'], ['settings', 'Open System Settings', 'go']]);
  // A Screen Recording grant takes effect at the next start.
  assert.deepEqual(systemRefusedQuestion('screen').detail, ['Allow Mozel under Privacy & Security › Screen Recording in System Settings, then open Mozel again.']);
  for (const kind of ['microphone', 'camera', 'screen'] as const) assert.deepEqual(questionSchema.parse(systemRefusedQuestion(kind)), systemRefusedQuestion(kind));
});

test('what a page may see is chosen a row at a time; without macOS’s leave the card says where to give it', () => {
  const rows = [{ id: 'screen-0', label: 'Entire Screen' }, { id: 'window-0', label: 'Notes', detail: 'Groceries' }, { id: 'tab', label: 'This Tab', detail: 'Meet' }];
  const q = shareQuestion('http://127.0.0.1:4000/', rows, true);
  assert.deepEqual(q.title, ['Choose what ', { site: 'http://127.0.0.1:4000' }, ' may see']);
  assert.deepEqual(q.choices, rows);
  assert.deepEqual(q.actions.map((a) => a.id), ['cancel']);
  assert.equal(q.detail, null);
  assert.deepEqual(shareQuestion('https://meet.example', rows, true).title[1], { site: 'meet.example' });
  const without = shareQuestion('https://meet.example', [rows[2]!], false);
  assert.match(plain(without.detail ?? []), /Privacy & Security › Screen Recording in System Settings, then open Mozel again\.$/);
  assert.deepEqual(without.actions.map((a) => [a.id, a.role]), [['cancel', 'out'], ['settings', 'other']]);
  assert.deepEqual(questionSchema.parse(q), q);
  assert.deepEqual(questionSchema.parse(without), without);
});
