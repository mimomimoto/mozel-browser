// A site that asks for a certificate of the user's (src/shared/client-certificate.ts, src/main/client-certificate.ts):
// what the card says, that nothing is handed over without a choice, and that one card answers a page's connections.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { Certificate, WebContents } from 'electron';
import { certificateChooser } from '../src/main/client-certificate.ts';
import { questionSchema, type Answer, type Question } from '../src/shared/ask.ts';
import { askingHost, certificateQuestion, chosenCertificate } from '../src/shared/client-certificate.ts';

const NOW = Date.UTC(2026, 11, 23);
const seconds = (year: number, month: number): number => Date.UTC(year, month, 1) / 1000;
const certificate = (subjectName: string, over: Partial<Certificate> = {}): Certificate => ({ subjectName, issuerName: 'Example Corp CA', validExpiry: seconds(2027, 5), fingerprint: `sha256/${subjectName}`, ...over }) as Certificate;
const [old, ana, spare] = [certificate('Ana (2025)', { validExpiry: seconds(2025, 5) }), certificate('Ana'), certificate('Spare', { issuerName: '' })];

test('the card: who asks, a row for each certificate with its last day and its issuer, the ones that are over last', () => {
  const q = certificateQuestion('intranet.example:443', [old, ana, spare], NOW);
  assert.deepEqual(q.title, ['Choose a certificate']);
  assert.deepEqual(q.detail, [{ site: 'intranet.example' }, ' asks who you are. It sees the certificate you choose, with your name in it.']);
  assert.deepEqual(q.choices, [
    { id: 'certificate-1', label: 'Ana', detail: 'Until 1 Jun 2027, from Example Corp CA' },
    { id: 'certificate-2', label: 'Spare', detail: 'Until 1 Jun 2027' },
    { id: 'certificate-0', label: 'Ana (2025)', detail: 'Expired 1 Jun 2025, from Example Corp CA' },
  ]);
  assert.deepEqual(q.actions.map((one) => one.label), ['Cancel']);
  assert.doesNotThrow(() => questionSchema.parse(q), 'the ask card takes it');
  assert.doesNotThrow(() => questionSchema.parse(certificateQuestion('x'.repeat(500), Array.from({ length: 30 }, () => certificate('n'.repeat(400), { issuerName: 'i'.repeat(400) })), NOW)));
  assert.equal(askingHost('intranet.example:8443'), 'intranet.example:8443', 'another port is said');
  assert.equal(askingHost('https://intranet.example/path'), 'intranet.example');
});

test('a choice names a certificate of the list, and nothing else does', () => {
  assert.equal(chosenCertificate('certificate-1', 3), 1);
  for (const action of ['none', 'certificate-3', 'certificate--1', 'certificate-x', 'certificate-0 ', '']) assert.equal(chosenCertificate(action, 3), null, action);
});

interface Asked {
  question: Question;
  answer: (said: Answer | null) => void;
}
function setting(itemId: string | null = 'tab'): { choose: ReturnType<typeof certificateChooser>; asked: Asked[]; contents: WebContents & EventEmitter } {
  const asked: Asked[] = [];
  const contents = Object.assign(new EventEmitter(), { id: 5, isDestroyed: () => false }) as unknown as WebContents & EventEmitter;
  const choose = certificateChooser({
    itemIdFor: () => itemId,
    ask: (question) => new Promise((resolve) => asked.push({ question, answer: resolve })),
    cancel: () => asked.at(-1)?.answer(null),
  });
  return { choose, asked, contents };
}
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('the certificate the user picks goes to every connection of the page that asked for it; Cancel and a closed tab give none', async () => {
  const { choose, asked, contents } = setting();
  const given: Array<string | undefined> = [];
  const take = (one?: Certificate): void => void given.push(one?.subjectName);
  choose(contents, 'intranet.example:443', [old, ana, spare], take);
  choose(contents, 'intranet.example:443', [ana, spare], take);
  assert.equal(asked.length, 1, 'one card');
  assert.deepEqual(given, [], 'nothing before the choice');
  asked[0]!.answer({ action: 'certificate-1', remember: false });
  await turn();
  assert.deepEqual(given, ['Ana', 'Ana'], 'by what it is, not by its place in either list');
  choose(contents, 'other.example:443', [ana], take);
  asked[1]!.answer({ action: 'none', remember: false });
  await turn();
  choose(contents, 'other.example:443', [ana], take);
  contents.emit('destroyed');
  await turn();
  assert.deepEqual(given.slice(2), [undefined, undefined]);
  assert.equal(contents.listenerCount('destroyed'), 0);
});

test('nobody to ask, or nothing to choose: none, at once', () => {
  const given: unknown[] = [];
  const nobody = setting(null);
  nobody.choose(nobody.contents, 'a.example:443', [ana], (one) => given.push(one));
  const nothing = setting();
  nothing.choose(nothing.contents, 'a.example:443', [], (one) => given.push(one));
  assert.deepEqual(given, [undefined, undefined]);
  assert.equal(nobody.asked.length + nothing.asked.length, 0);
});
