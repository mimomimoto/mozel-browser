// The security-key card: what is said while a page waits for a key and after
// (src/shared/webauthn.ts), and the page's part that notes the request (src/shared/webauthn-page.ts),
// run here against a stand-in of the page's world.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { firstFocus, plain, questionSchema } from '../src/shared/ask.ts';
import { accountQuestion, chosenAccount, keyAskId, MOST_ACCOUNTS, needsVerification, noticeQuestion, outcome, secureOrigin, timedOut, waitingQuestion, type KeyRequest } from '../src/shared/webauthn.ts';
import { cancelScript, readNotes, waitScript, watchScript } from '../src/shared/webauthn-page.ts';

const SITE = 'https://bank.example';
const signIn: KeyRequest = { kind: 'get', uv: 'preferred', discoverable: false, timeout: 60_000 };
const passkey: KeyRequest = { kind: 'get', uv: 'preferred', discoverable: true, timeout: null };
const register: KeyRequest = { kind: 'create', uv: 'discouraged', discoverable: false, timeout: 60_000 };
const savePasskey: KeyRequest = { kind: 'create', uv: 'preferred', discoverable: true, timeout: 60_000 };

test('a request needs the key to verify its user where Chromium asks that of it: a passkey on the key, or the page requires it', () => {
  assert.equal(needsVerification(signIn), false, 'a key after a password: a touch');
  assert.equal(needsVerification({ ...signIn, uv: 'required' }), true);
  assert.equal(needsVerification(passkey), true, 'a sign-in with no list of keys, whatever the page says');
  assert.equal(needsVerification(register), false);
  assert.equal(needsVerification(savePasskey), true);
});

test('time ran out when the request ended as Chromium’s clock for it did: the page’s own time, or Chromium’s bounds of it', () => {
  assert.equal(timedOut(2_000, 2_010), true, 'the testing API keeps the page’s time');
  assert.equal(timedOut(60_000, 180_040), true, 'a real key waits three minutes at least');
  assert.equal(timedOut(60_000, 70_000), false, 'a key that answered between the two');
  assert.equal(timedOut(null, 300_000), false, 'no time named: twenty hours');
  assert.equal(timedOut(60_000, 400), false);
});

test('what follows the end of a request: a word where the user should hear of it, nothing where it went through or the user ended it', () => {
  const end = (over: Partial<Parameters<typeof outcome>[0]>) => outcome({ request: signIn, how: 'error', name: 'NotAllowedError', elapsedMs: 4_000, shown: true, needsPin: false, byUser: false, ...over });
  assert.equal(end({ how: 'ok', name: null }), null);
  assert.equal(end({ byUser: true }), null, 'Cancel on the card');
  assert.equal(end({ how: 'cancelled', name: null }), null);
  assert.equal(end({ shown: false }), null, 'its card never was on screen: the page says what it says');
  assert.equal(end({ name: 'AbortError' }), null, 'the page ended it itself');
  assert.equal(end({ name: 'SecurityError' }), null);
  assert.equal(end({ needsPin: true }), 'pin', 'Electron said the key wants its PIN');
  assert.equal(end({ needsPin: true, elapsedMs: 60_000 }), 'pin', 'the PIN is said, not the time');
  assert.equal(end({ elapsedMs: 60_100 }), 'timeout');
  assert.equal(end({ request: passkey }), 'unverified', 'a key with a PIN only fails after the touch');
  assert.equal(end({}), 'unknown-key');
  assert.equal(end({ request: register }), 'not-registered');
  assert.equal(end({ request: register, name: 'InvalidStateError' }), 'registered');
  assert.equal(end({ name: 'InvalidStateError' }), null, 'a sign-in has no such end');
});

test('while the key waits: the card says what the site asks and how, takes the keyboard to Cancel, and offers the default browser where that is another app', () => {
  const words = (request: KeyRequest) => plain(waitingQuestion(request, SITE, { elsewhere: false }).detail ?? []);
  assert.equal(words(signIn), 'bank.example asks for your security key. Insert it and touch it when it blinks.');
  assert.equal(words(passkey), 'bank.example asks for a passkey on your security key. Insert it and touch it when it blinks.');
  assert.equal(words(register), 'bank.example wants to register your security key. Insert it and touch it when it blinks.');
  assert.equal(words(savePasskey), 'bank.example wants to save a passkey on your security key. Insert it and touch it when it blinks.');
  assert.equal(plain(waitingQuestion(signIn, 'http://localhost:4100', { elsewhere: false }).detail ?? []).startsWith('http://localhost:4100 asks'), true, 'http is said');
  const q = waitingQuestion(passkey, SITE, { elsewhere: true });
  assert.deepEqual(q.title, ['Touch your security key']);
  assert.equal(q.note, 'Keys that ask for a PIN, and passkeys on this Mac or a phone, can’t be used in Mozel yet.');
  assert.equal(waitingQuestion(signIn, SITE, { elsewhere: true }).note, null, 'a touch is all it needs');
  assert.deepEqual(q.actions.map((a) => [a.label, a.role]), [['Cancel', 'out'], ['Open in Default Browser', 'other']]);
  assert.deepEqual(waitingQuestion(signIn, SITE, { elsewhere: false }).actions.map((a) => a.label), ['Cancel']);
  assert.equal(firstFocus(q, false), 'out', 'the page waits on the user: Escape cancels');
  assert.deepEqual(questionSchema.parse(q), q);
});

test('a key with several accounts for the site: a row for each, its own name under the name it shows, twelve at most', () => {
  const q = accountQuestion(SITE, [{ name: 'mina@bank.example', displayName: 'Mina' }, { name: 'ren@bank.example', displayName: 'ren@bank.example' }, {}]);
  assert.deepEqual(q.choices, [
    { id: 'account-0', label: 'Mina', detail: 'mina@bank.example' },
    { id: 'account-1', label: 'ren@bank.example' },
    { id: 'account-2', label: 'Account 3' },
  ]);
  assert.equal(plain(q.detail ?? []), 'Your security key keeps more than one for bank.example.');
  // The key's own order is its own (random for a virtual key): the rows go by name, each keeping its place in the list as its id.
  assert.deepEqual(accountQuestion(SITE, [{}, { displayName: 'ren' }, { displayName: 'Mina' }]).choices?.map((c) => [c.id, c.label]), [['account-2', 'Mina'], ['account-1', 'ren'], ['account-0', 'Account 1']]);
  assert.deepEqual(q.actions.map((a) => a.id), ['cancel']);
  assert.deepEqual(questionSchema.parse(q), q);
  const many = accountQuestion(SITE, Array.from({ length: 20 }, (_, n) => ({ name: `u${n}` })));
  assert.equal(many.choices?.length, MOST_ACCOUNTS);
  assert.deepEqual(questionSchema.parse(many), many);
  assert.throws(() => questionSchema.parse({ ...q, choices: [...(many.choices ?? []), { id: 'account-12', label: 'x' }] }), 'no more rows than the card holds');
  assert.equal(chosenAccount('account-1', 3), 1);
  assert.equal(chosenAccount('account-3', 3), null, 'no such account');
  assert.equal(chosenAccount('cancel', 3), null);
  assert.equal(chosenAccount('account-01x', 3), null);
});

test('after the end: a PIN or a key that could not verify is said with the default browser, the rest with OK', () => {
  const q = noticeQuestion('pin', SITE, { elsewhere: true });
  assert.deepEqual(q.title, ['This security key needs its PIN']);
  assert.equal(plain(q.detail ?? []), 'Mozel can’t ask for a security key’s PIN yet, so bank.example got no answer. Sign in another way, or open the page in your default browser.');
  assert.deepEqual(q.actions.map((a) => [a.label, a.role]), [['Not Now', 'out'], ['Open in Default Browser', 'go']]);
  assert.equal(firstFocus(q, false), 'out');
  const here = noticeQuestion('unverified', SITE, { elsewhere: false });
  assert.equal(plain(here.detail ?? []), 'It may need its PIN, which Mozel can’t ask for yet, or it isn’t registered with bank.example. Sign in another way.');
  assert.deepEqual(here.actions.map((a) => a.label), ['OK'], 'Mozel is the default browser: nowhere else to go');
  assert.deepEqual(noticeQuestion('timeout', SITE, { elsewhere: true }).actions.map((a) => a.label), ['OK']);
  assert.equal(plain(noticeQuestion('timeout', SITE, { elsewhere: true }).detail ?? []), 'bank.example stopped waiting for your security key.');
  for (const notice of ['pin', 'unverified', 'unknown-key', 'not-registered', 'timeout', 'registered'] as const) {
    const each = noticeQuestion(notice, SITE, { elsewhere: true });
    assert.deepEqual(questionSchema.parse(each), each, notice);
    assert.equal(each.kind, 'notice');
  }
  assert.equal(keyAskId(17), 'webauthn-17');
});

test('the watcher runs where WebAuthn runs: https, or this machine', () => {
  assert.equal(secureOrigin('https://bank.example'), true);
  assert.equal(secureOrigin('http://localhost:4100'), true);
  assert.equal(secureOrigin('http://127.0.0.1'), true);
  assert.equal(secureOrigin('http://bank.example'), false);
  assert.equal(secureOrigin('null'), false);
  assert.equal(secureOrigin('file://'), false);
  assert.equal(secureOrigin('https://bank.example/path'), false);
});

test('what the page’s world sends is taken only in its shape', () => {
  const start = { t: 'start', id: 1, kind: 'get', uv: 'required', discoverable: true, timeout: 30_000 };
  assert.deepEqual(readNotes([start, { t: 'end', id: 1, how: 'error', name: 'NotAllowedError' }]), [start, { t: 'end', id: 1, how: 'error', name: 'NotAllowedError' }]);
  assert.deepEqual(readNotes(null), []);
  assert.deepEqual(readNotes({ 0: start }), []);
  assert.deepEqual(readNotes([{ ...start, kind: 'delete' }, { ...start, id: 0 }, { ...start, id: 1.5 }, { ...start, uv: 'always' }, { ...start, timeout: -1 }, { ...start, discoverable: 'yes' }]), []);
  assert.deepEqual(readNotes([{ t: 'end', id: 2, how: 'error', name: '<img src=x>' }, { t: 'end', id: 2, how: 'later', name: null }]), []);
  assert.equal(readNotes(Array.from({ length: 500 }, () => start)).length, 20, 'a page cannot send main more than a handful at once');
  assert.deepEqual(readNotes([{ ...start, timeout: null, extra: 'x' }]), [{ ...start, timeout: null }], 'only what main reads is kept');
});

// ----- the page's part, in a stand-in of a page's world --------------------------------------------

interface World {
  run: (code: string) => unknown;
  calls: Array<{ name: string; options: Record<string, unknown> }>;
  settle: (index: number, how: 'ok' | Error) => void;
  context: Record<string, unknown>;
}

function world(): World {
  const calls: World['calls'] = [];
  const pending: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
  class CredentialsContainer {
    create(options: Record<string, unknown>): Promise<unknown> {
      return this.call('create', options);
    }
    get(options: Record<string, unknown>): Promise<unknown> {
      return this.call('get', options);
    }
    call(name: string, options: Record<string, unknown>): Promise<unknown> {
      calls.push({ name, options });
      return new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
        const signal = options['signal'] as AbortSignal | undefined;
        signal?.addEventListener('abort', () => reject(new DOMException('signal is aborted without reason', 'AbortError')));
      });
    }
  }
  const document = new EventTarget();
  const context: Record<string, unknown> = { document, CustomEvent, CredentialsContainer, PublicKeyCredential: function PublicKeyCredential() {}, AbortController, AbortSignal, DOMException, Reflect, Object, Proxy, Promise, Map, Math, Array };
  context['globalThis'] = context;
  context['credentials'] = new CredentialsContainer();
  vm.createContext(context);
  return {
    run: (code) => vm.runInContext(code, context) as unknown,
    calls,
    settle: (index, how) => (how === 'ok' ? pending[index]!.resolve('credential') : pending[index]!.reject(how)),
    context,
  };
}

const NONCE = 'mozel-test';
/** What came out of the stand-in world, in this world's objects (its prototypes are its own). */
const here = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

test('the watcher in a page: notes a modal request and its end, passes the page’s call through, and is put once', async () => {
  const w = world();
  assert.equal(w.run(watchScript(NONCE, 'doc1')), 'set');
  assert.equal(w.run(watchScript(NONCE, 'doc2')), 'again', 'a second time in the same document changes nothing');
  const asked = w.run(waitScript(NONCE, 'doc1')) as Promise<unknown>;
  const result = w.run(`credentials.get({ publicKey: { challenge: 1, userVerification: 'required', allowCredentials: [{ id: 1 }], timeout: 9000 }, extra: 'kept' })`) as Promise<unknown>;
  assert.deepEqual(here(await asked), [{ t: 'start', id: 1, kind: 'get', uv: 'required', discoverable: false, timeout: 9000 }]);
  const passed = w.calls[0]!.options;
  assert.equal(passed['extra'], 'kept', 'what the page passed goes through');
  assert.ok(passed['signal'] instanceof AbortSignal, 'with Mozel’s signal beside it');
  w.settle(0, 'ok');
  assert.equal(await result, 'credential');
  assert.deepEqual(here(await (w.run(waitScript(NONCE, 'doc1')) as Promise<unknown>)), [{ t: 'end', id: 1, how: 'ok', name: null }]);
  assert.equal(w.run(waitScript(NONCE, 'another-document')), null, 'a poll for another document ends');
});

test('the watcher: Cancel aborts the request and the page is told it was not allowed; the page’s own errors and a quiet request pass by', async () => {
  const w = world();
  w.run(watchScript(NONCE, 'doc'));
  const result = w.run(`credentials.create({ publicKey: { authenticatorSelection: { residentKey: 'required' } } })`) as Promise<unknown>;
  assert.equal(w.run(cancelScript(NONCE, 'other', 1)), false, 'only with this document’s mark');
  assert.equal(w.run(cancelScript(NONCE, 'doc', 1)), true);
  await assert.rejects(result, (error: Error) => error.name === 'NotAllowedError');
  assert.deepEqual(here(await (w.run(waitScript(NONCE, 'doc')) as Promise<unknown>)), [
    { t: 'start', id: 1, kind: 'create', uv: 'preferred', discoverable: true, timeout: null },
    { t: 'end', id: 1, how: 'cancelled', name: null },
  ]);
  assert.equal(w.run(cancelScript(NONCE, 'doc', 1)), false, 'it is over');
  const failed = w.run(`credentials.get({ publicKey: {} })`) as Promise<unknown>;
  w.settle(1, Object.assign(new Error('x'), { name: 'NotAllowedError' }));
  await assert.rejects(failed, (error: Error) => error.name === 'NotAllowedError');
  const quiet = w.run(`credentials.get({ mediation: 'conditional', publicKey: {} })`);
  w.run(`credentials.get({ password: true })`);
  assert.ok(quiet instanceof Promise);
  assert.equal(w.calls.length, 4, 'every call reaches the browser');
  assert.equal(w.calls[2]!.options['signal'], undefined, 'a quiet request is left as the page made it');
  assert.deepEqual(here(await (w.run(waitScript(NONCE, 'doc')) as Promise<unknown>)), [
    { t: 'start', id: 2, kind: 'get', uv: 'preferred', discoverable: true, timeout: null },
    { t: 'end', id: 2, how: 'error', name: 'NotAllowedError' },
  ]);
});

test('the watcher stays out of a page without WebAuthn, and keeps the page’s own abort', async () => {
  const w = world();
  delete w.context['PublicKeyCredential'];
  assert.equal(w.run(watchScript(NONCE, 'doc')), 'none');
  const v = world();
  v.run(watchScript(NONCE, 'doc'));
  v.run(`globalThis.own = new AbortController(); globalThis.r = credentials.get({ publicKey: {}, signal: own.signal }); null`);
  v.run(`own.abort()`);
  await assert.rejects(v.context['r'] as Promise<unknown>, (error: Error) => error.name === 'AbortError', 'the page’s abort stays the page’s');
});
