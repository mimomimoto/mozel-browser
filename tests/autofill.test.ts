// What the password manager does on its own (src/shared/autofill.ts, src/shared/autofill-page.ts): which fields are a
// login or a card, what a submitted form held, whether saving is offered, which frames a card may fill, where the list
// under a field goes, and how the page script's notes are read as data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { cardBrand, cardDigits, cardOffer, cardParts, expiryWords, fieldRole, listPlace, LIST_MARGIN, loginOffer, luhn, mayOffer, passwordKind, readCard, readExpiry, readIdentifier, readLogin, readMonth, readNotes, readYear, secureChain, type PageField } from '../src/shared/autofill.ts';
import { fillScript, readFilled, watchScript, waitScript } from '../src/shared/autofill-page.ts';

let token = 0;
const field = (part: Partial<PageField>): PageField => ({ token: (token += 1), tag: 'input', type: 'text', auto: '', hint: '', value: '', typed: false, visible: true, ...part });
const typedPassword = (value: string, part: Partial<PageField> = {}): PageField => field({ type: 'password', value, typed: true, ...part });

test('a field is read by its autocomplete first, then its type, then its words; a security code is always one', () => {
  assert.equal(fieldRole({ type: 'text', auto: 'cc-number', hint: 'cvc' }), 'card-number', 'autocomplete says it');
  assert.equal(fieldRole({ type: 'text', auto: 'shipping cc-csc', hint: 'number' }), 'card-csc');
  assert.equal(fieldRole({ type: 'tel', auto: '', hint: 'cvv' }), 'card-csc');
  assert.equal(fieldRole({ type: 'password', auto: '', hint: 'security code' }), 'card-csc', 'a code in a password field is still a code');
  assert.equal(fieldRole({ type: 'password', auto: '', hint: 'pass' }), 'password');
  assert.equal(fieldRole({ type: 'password', auto: '', hint: 'otp code' }), 'other', 'a one-time code in a password field is no password');
  assert.equal(fieldRole({ type: 'text', auto: '', hint: 'cardnumber' }), 'card-number');
  assert.equal(fieldRole({ type: 'text', auto: '', hint: 'name on card' }), 'card-name');
  assert.equal(fieldRole({ type: 'text', auto: '', hint: 'exp-date mm / yy' }), 'card-exp');
  assert.equal(fieldRole({ type: 'select', auto: '', hint: 'expmonth' }), 'card-exp-month');
  assert.equal(fieldRole({ type: 'select', auto: '', hint: 'exp_year' }), 'card-exp-year');
  assert.equal(fieldRole({ type: 'email', auto: '', hint: '' }), 'username');
  assert.equal(fieldRole({ type: 'text', auto: '', hint: 'login' }), 'username');
  assert.equal(fieldRole({ type: 'text', auto: 'one-time-code', hint: 'user' }), 'other');
  assert.equal(fieldRole({ type: 'text', auto: '', hint: 'search' }), 'other');
  assert.equal(passwordKind({ auto: 'new-password', hint: '' }), 'new');
  assert.equal(passwordKind({ auto: '', hint: 'current password' }), 'current');
  assert.equal(passwordKind({ auto: '', hint: 'confirm' }), 'new');
  assert.equal(passwordKind({ auto: '', hint: 'pw' }), 'unknown');
});

test('a sent login: the password the user typed, the name before it; a sign-up and a change of password keep the new one', () => {
  const email = field({ type: 'email', hint: 'email', value: 'me@example.com' });
  assert.deepEqual(readLogin([email, typedPassword('hunter2')]), { username: 'me@example.com', password: 'hunter2', account: '', previous: null });
  // A password the page filled itself (no user input) is not saved.
  assert.equal(readLogin([email, field({ type: 'password', value: 'from-a-script', typed: false })]), null);
  assert.equal(readLogin([email, field({ type: 'password', value: null, typed: false })]), null);
  assert.equal(readLogin([email]), null);
  // A sign-up: a new password and its confirmation.
  assert.deepEqual(readLogin([field({ hint: 'username', value: 'mina' }), typedPassword('n3w-one', { auto: 'new-password' }), typedPassword('n3w-one', { hint: 'confirm' })]), { username: 'mina', password: 'n3w-one', account: '', previous: null });
  // A change: the current one, then the new one twice.
  assert.deepEqual(readLogin([typedPassword('old-one', { hint: 'current' }), typedPassword('n3w-one'), typedPassword('n3w-one')]), { username: '', password: 'n3w-one', account: '', previous: 'old-one' });
  // Two that differ: the one marked current is the previous, the other the new one.
  assert.deepEqual(readLogin([typedPassword('n3w', { auto: 'new-password' }), typedPassword('old', { auto: 'current-password' })]), { username: '', password: 'n3w', account: '', previous: 'old' });
  // The name is the nearest non-empty field before the password, never the password itself.
  const nearest = readLogin([field({ hint: 'login', value: 'far' }), field({ hint: 'search', value: 'shoes' }), field({ hint: 'user', value: 'near' }), typedPassword('pw')]);
  assert.equal(nearest?.username, 'near');
  assert.equal(readLogin([field({ hint: 'user', value: 'pw' }), typedPassword('pw')])?.username, '');
  // Too long to be a password: nothing.
  assert.equal(readLogin([typedPassword('x'.repeat(501))]), null);
});

test('card numbers: the check digit, the network, the expiry as forms write it', () => {
  assert.equal(luhn('4242424242424242'), true);
  assert.equal(luhn('4242424242424241'), false);
  assert.equal(cardDigits('4242 4242 4242 4242'), '4242424242424242');
  assert.equal(cardDigits('4242-4242-4242-4242'), '4242424242424242');
  assert.equal(cardDigits('4242 4242 4242 4241'), null, 'a number that fails the check is no card');
  assert.equal(cardDigits('12345'), null);
  assert.equal(cardDigits('4242a4242424242424'), null);
  // Typed with a Japanese input method on: full-width digits, spaces, dashes and slashes.
  assert.equal(cardDigits('４２４２－４２４２　４２４２ 4242'), '4242424242424242');
  assert.deepEqual(readExpiry('１２／２８'), { month: 12, year: 2028 });
  assert.equal(cardBrand('4242424242424242'), 'Visa');
  assert.equal(cardBrand('5555555555554444'), 'Mastercard');
  assert.equal(cardBrand('2223003122003222'), 'Mastercard');
  assert.equal(cardBrand('378282246310005'), 'American Express');
  assert.equal(cardBrand('6011111111111117'), 'Discover');
  assert.equal(cardBrand('3566002020360505'), 'JCB');
  assert.equal(cardBrand('36227206271667'), 'Diners Club');
  assert.equal(cardBrand('6200000000000005'), 'UnionPay');
  assert.equal(cardBrand('9999999999999995'), 'Card');
  assert.deepEqual(readExpiry('12/28'), { month: 12, year: 2028 });
  assert.deepEqual(readExpiry('03 / 2031'), { month: 3, year: 2031 });
  assert.deepEqual(readExpiry('0429'), { month: 4, year: 2029 });
  assert.deepEqual(readExpiry('2030-07'), { month: 7, year: 2030 });
  assert.equal(readExpiry('13/28'), null);
  assert.equal(readExpiry('soon'), null);
  assert.equal(readMonth('08'), 8);
  assert.equal(readMonth('December'), 12);
  assert.equal(readMonth('Sep'), 9);
  assert.equal(readMonth('0'), 0);
  assert.equal(readYear('2031'), 2031);
  assert.equal(readYear('31'), 2031);
  assert.equal(readYear('31x'), 0);
  assert.equal(expiryWords(4, 2029), '04/29');
  assert.equal(expiryWords(0, 0), '');
});

test('a sent card: its typed number, name and expiry; never the security code, never a number a script put there', () => {
  const number = field({ auto: 'cc-number', value: '4242 4242 4242 4242', typed: true });
  const csc = field({ auto: 'cc-csc', value: '123', typed: true });
  const name = field({ auto: 'cc-name', value: 'Mina  Sato' });
  assert.deepEqual(readCard([number, name, field({ auto: 'cc-exp', value: '12/34' }), csc]), { number: '4242424242424242', name: 'Mina Sato', expMonth: 12, expYear: 2034 });
  // Month and year in separate selects.
  assert.deepEqual(readCard([number, field({ tag: 'select', type: 'select', hint: 'expmonth', value: '07' }), field({ tag: 'select', type: 'select', hint: 'expyear', value: '2030' })]), { number: '4242424242424242', name: '', expMonth: 7, expYear: 2030 });
  // No expiry: none kept.
  assert.deepEqual(readCard([number]), { number: '4242424242424242', name: '', expMonth: 0, expYear: 0 });
  // A number the page filled itself, or one that fails the card check: nothing.
  assert.equal(readCard([field({ auto: 'cc-number', value: '4242424242424242', typed: false })]), null);
  assert.equal(readCard([field({ auto: 'cc-number', value: '4242424242424241', typed: true })]), null);
  // The security code never appears in the output, whatever its field claims to be.
  assert.doesNotMatch(JSON.stringify(readCard([number, csc, field({ hint: 'cvv', value: '987', typed: true })])), /123|987/);
});

test('offered only in a safe place: not private, not an agent’s tab, https or this machine all the way up, not a site the user said Never for', () => {
  assert.equal(secureChain(['https://shop.example/pay']), true);
  assert.equal(secureChain(['http://127.0.0.1:8080/login', 'http://localhost:3000/']), true);
  assert.equal(secureChain(['http://shop.example/pay']), false);
  assert.equal(secureChain(['https://pay.example/frame', 'http://shop.example/']), false, 'a safe frame in a page anyone can rewrite is not safe');
  assert.equal(secureChain(['about:blank']), false);
  assert.equal(secureChain([]), false);
  const ok = { private: false, agent: false, secure: true, never: false };
  assert.equal(mayOffer(ok), true);
  for (const key of ['private', 'agent', 'never'] as const) assert.equal(mayOffer({ ...ok, [key]: true }), false, key);
  assert.equal(mayOffer({ ...ok, secure: false }), false);
});

test('save, update or nothing, against what is kept for the host', () => {
  const saved = [{ id: 'a', username: 'me@example.com', password: 'old' }];
  assert.deepEqual(loginOffer({ username: 'you@example.com', password: 'x', account: '', previous: null }, saved), { kind: 'save' });
  assert.deepEqual(loginOffer({ username: 'me@example.com', password: 'new', account: '', previous: null }, saved), { kind: 'update', id: 'a' });
  assert.equal(loginOffer({ username: 'me@example.com', password: 'old', account: '', previous: null }, saved), null, 'the same login again: nothing');
  // A password change (usually without a name field): the login whose password it replaces.
  assert.deepEqual(loginOffer({ username: '', password: 'new', account: '', previous: 'old' }, saved), { kind: 'update', id: 'a' });
  assert.deepEqual(loginOffer({ username: 'you@example.com', password: 'new', account: '', previous: 'old' }, saved), { kind: 'save' }, 'another name is another login');
  assert.deepEqual(loginOffer({ username: '', password: 'new', account: '', previous: 'other' }, saved), { kind: 'save' });
  assert.deepEqual(loginOffer({ username: '', password: 'new', account: '', previous: null }, []), { kind: 'save' });
  const card = { number: '4242424242424242', name: '', expMonth: 12, expYear: 2034 };
  assert.deepEqual(cardOffer(card, []), { kind: 'save' });
  assert.equal(cardOffer(card, [{ id: 'c', ...card }]), null);
  assert.deepEqual(cardOffer({ ...card, expYear: 2035 }, [{ id: 'c', ...card }]), { kind: 'update', id: 'c' });
  assert.deepEqual(cardOffer({ ...card, name: 'Mina' }, [{ id: 'c', ...card }]), { kind: 'update', id: 'c' });
  assert.equal(cardOffer({ ...card, expMonth: 0, expYear: 0 }, [{ id: 'c', ...card }]), null, 'a form without an expiry changes nothing');
});

test('a card goes into the field the user focused, the page’s own frames, and the focused provider’s other frames, never a third one', () => {
  const page = { origin: 'https://shop.example', secure: true };
  const stripe = 'https://js.stripe.com';
  assert.deepEqual(cardParts({ origin: stripe, secure: true, focused: true }, page, stripe), ['number', 'name', 'exp']);
  assert.deepEqual(cardParts({ origin: page.origin, secure: true, focused: false }, page, stripe), ['number', 'name', 'exp']);
  assert.deepEqual(cardParts({ origin: stripe, secure: true, focused: false }, page, stripe), ['name', 'exp'], 'the provider’s other frame gets no number');
  assert.deepEqual(cardParts({ origin: 'https://ads.example', secure: true, focused: false }, page, stripe), []);
  assert.deepEqual(cardParts({ origin: stripe, secure: true, focused: true }, { ...page, secure: false }, stripe), [], 'not on an http page');
  assert.deepEqual(cardParts({ origin: stripe, secure: false, focused: true }, page, stripe), []);
});

test('the list stands under its field, as wide as the field within bounds; over it where there is no room below; nowhere when neither fits', () => {
  const view = { x: 300, y: 50, width: 1000, height: 700 };
  const under = listPlace({ x: 100, y: 120, width: 280, height: 32 }, view, 2)!;
  assert.equal(under.above, false);
  assert.deepEqual(under.card, { x: LIST_MARGIN.left, y: LIST_MARGIN.top, width: 280, height: 5 * 2 + 2 * 40 + 33 });
  assert.deepEqual([under.bounds.x, under.bounds.y], [300 + 100 - LIST_MARGIN.left, 50 + 120 + 32 + 4 - LIST_MARGIN.top]);
  // A narrow field gets the list's minimum width, a wide one its maximum.
  assert.equal(listPlace({ x: 100, y: 120, width: 90, height: 32 }, view, 1)!.card.width, 248);
  assert.equal(listPlace({ x: 100, y: 120, width: 900, height: 32 }, view, 1)!.card.width, 340);
  // At the bottom of the view: above the field.
  const over = listPlace({ x: 100, y: 640, width: 280, height: 32 }, view, 2)!;
  assert.equal(over.above, true);
  assert.equal(over.bounds.y + LIST_MARGIN.top + over.card.height + 4, 50 + 640);
  // Outside the view, or a view too small: nowhere.
  assert.equal(listPlace({ x: 100, y: -80, width: 280, height: 32 }, view, 2), null);
  assert.equal(listPlace({ x: 100, y: 40, width: 280, height: 32 }, { ...view, height: 120 }, 5), null);
  // At most five rows are drawn.
  assert.equal(listPlace({ x: 0, y: 0, width: 280, height: 32 }, view, 9)!.card.height, 10 + 5 * 40 + 33);
});

test('what the page script says is data: checked, cut, and a security code’s value is dropped here too', () => {
  const notes = readNotes([
    { t: 'commit', url: 'https://shop.example/pay', fields: [{ token: 3, tag: 'input', type: 'tel', auto: 'cc-csc', hint: '', value: '123', typed: true, visible: true }, { token: 4, tag: 'input', type: 'text', auto: 'cc-number', hint: '', value: '4242424242424242', typed: true, visible: true }, { token: -1 }, 'x'] },
    { t: 'focus', url: 'https://a.example/', token: 2, kind: 'login', byKey: true, rect: { x: 'no', y: Infinity, width: -4, height: 30 }, vw: 800, vh: 600 },
    { t: 'focus', url: 'https://a.example/', token: 0, kind: 'login' },
    { t: 'focus', url: 'https://a.example/', token: 5, kind: 'other' },
    { t: 'unknown' },
    null,
  ]);
  assert.equal(notes.length, 2);
  const commit = notes[0]!;
  assert.equal(commit.t, 'commit');
  if (commit.t === 'commit') {
    assert.deepEqual(commit.fields.map((f) => f.value), [null, '4242424242424242']);
    assert.equal(commit.fields[0]!.typed, false);
  }
  assert.deepEqual(notes[1], { t: 'focus', url: 'https://a.example/', token: 2, kind: 'login', byKey: true, rect: { x: 0, y: 0, width: 0, height: 30 }, vw: 800, vh: 600 });
  assert.deepEqual(readNotes('not a list'), []);
  assert.equal(readNotes(Array.from({ length: 100 }, () => ({ t: 'gone', url: 'https://a.example/' }))).length, 60);
  assert.equal((readNotes([{ t: 'gone', url: 'u'.repeat(5000) }])[0] as { url: string }).url.length, 2048);
});

test('the page script compiles in both worlds, and what it fills goes in as one JSON literal, never as code', () => {
  for (const top of [true, false]) assert.doesNotThrow(() => new vm.Script(watchScript('__k', top)));
  assert.doesNotThrow(() => new vm.Script(waitScript('__k')));
  const sly = `"); globalThis.owned = 1; ("`;
  const script = fillScript('__k', 7, { username: sly, password: `'}); globalThis.owned = 2; ({'` });
  // Run against a stand-in watcher: it receives exactly what was given, and nothing else ran.
  const context: Record<string, unknown> = {};
  const seen: unknown[] = [];
  context['__k'] = { fill: (t: unknown, values: unknown) => (seen.push([t, values]), ['username', 'password', 'other']) };
  vm.createContext(context);
  const result: unknown = new vm.Script(script).runInContext(context);
  assert.equal(context['owned'], undefined);
  // The values come from another realm, so they are compared as JSON.
  assert.equal(JSON.stringify(seen), JSON.stringify([[7, { username: sly, password: `'}); globalThis.owned = 2; ({'` }]]));
  assert.deepEqual(readFilled(result), ['username', 'password']);
  // A card: number, name, expiry; nothing else is passed.
  const card = fillScript('__k', 0, { number: '4242424242424242', name: 'Mina', month: 12.7, year: 2034, ...({ cvc: '123' } as object) });
  assert.doesNotMatch(card, /123"|cvc/);
  assert.match(card, /"month":12,"year":2034/);
});

test('a frame on its way, whose document has no root element, does not end the watch of the page', () => {
  const watched: unknown[] = [];
  const page = (frames: unknown[], root: object | null): Record<string, unknown> => ({ documentElement: root, defaultView: null, location: { href: 'https://a.example/' }, addEventListener: () => undefined, querySelectorAll: () => frames });
  const inner = page([], null);
  const frame = { contentDocument: inner, addEventListener: () => undefined };
  const document = page([frame], {});
  // As the browser's: anything that is not there cannot be watched.
  class MutationObserver {
    observe(what: unknown): void {
      if (!what) throw new TypeError("parameter 1 is not of type 'Node'");
      watched.push(what);
    }
  }
  const result: unknown = new vm.Script(watchScript('__k', true)).runInContext(vm.createContext({ document, MutationObserver, setTimeout }));
  assert.equal(result, 'set');
  assert.deepEqual(watched, [inner, document], 'the frame and the page, each for the frames that come later');
});

test('who signs in: a hidden field marked as the username, an account beside the name, the name typed on the step before', () => {
  // A password page that shows the name as text and keeps it in a hidden field marked as the username.
  const hidden = field({ type: 'hidden', auto: 'username', value: 'me@example.com', visible: false });
  assert.equal(readLogin([hidden, typedPassword('pw')])?.username, 'me@example.com');
  // A cloud console's sign-in: an account id, the user name within it, the password.
  const account = field({ hint: 'account account id (12 digits) or account alias', value: '123456789012', typed: true });
  const user = field({ hint: 'username iam user name', value: 'deploy', typed: true });
  assert.deepEqual(readLogin([account, user, typedPassword('pw')]), { username: 'deploy', account: '123456789012', password: 'pw', previous: null });
  // An account field alone is the name (nothing else could be).
  assert.deepEqual(readLogin([field({ hint: 'account', value: 'mina' }), typedPassword('pw')]), { username: 'mina', account: '', password: 'pw', previous: null });
  // The first step: a name the user typed, no password.
  assert.deepEqual(readIdentifier([field({ type: 'email', value: 'me@example.com', typed: true })]), { username: 'me@example.com', account: '' });
  assert.equal(readIdentifier([field({ type: 'email', value: 'me@example.com', typed: false })]), null, 'a name the page put there is not the user’s step');
  assert.equal(readIdentifier([field({ type: 'email', value: 'me@example.com', typed: true }), typedPassword('pw')]), null, 'with a password it is a whole sign-in');
  assert.equal(readIdentifier([field({ hint: 'search', value: 'shoes', typed: true })]), null);
  assert.equal(readIdentifier([field({ hint: 'one-time code', auto: 'one-time-code', value: '123456', typed: true })]), null);
  // The page's note of such a step is read as data, like a submit.
  assert.deepEqual(readNotes([{ t: 'ident', url: 'https://a.example/', fields: [{ token: 1, tag: 'input', type: 'email', auto: '', hint: '', value: 'x@y.z', typed: true, visible: true }] }]).map((n) => n.t), ['ident']);
});

test('a login kept without a name is given one when the same password is sent with a name', () => {
  const saved = [{ id: 'a', username: '', password: 'pw' }];
  assert.deepEqual(loginOffer({ username: 'me@example.com', account: '', password: 'pw', previous: null }, saved), { kind: 'name', id: 'a' });
  assert.deepEqual(loginOffer({ username: 'me@example.com', account: '', password: 'other', previous: null }, saved), { kind: 'save' });
  // The same name in another account is another login.
  const accounts = [{ id: 'b', username: 'deploy', account: '111', password: 'pw' }];
  assert.deepEqual(loginOffer({ username: 'deploy', account: '222', password: 'pw', previous: null }, accounts), { kind: 'save' });
  assert.equal(loginOffer({ username: 'deploy', account: '111', password: 'pw', previous: null }, accounts), null);
});

test('a fill carries the account where the login has one', () => {
  assert.match(fillScript('__k', 3, { username: 'deploy', account: '123456789012', password: 'pw' }), /"account":"123456789012"/);
  assert.doesNotMatch(fillScript('__k', 3, { username: 'me', account: '', password: 'pw' }), /account/);
  assert.deepEqual(readFilled(['username', 'account', 'password', 'other']), ['username', 'account', 'password']);
});
