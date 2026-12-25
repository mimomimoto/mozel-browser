import test from 'node:test';
import assert from 'node:assert/strict';
import { firstFocus, questionSchema, wayOut } from '../src/shared/ask.ts';
import { plain } from './helpers/ask-words.ts';
import { httpAskOf, httpNameQuestion, httpPasswordQuestion } from '../src/shared/http-sign-in.ts';

const basic = { isProxy: false, scheme: 'basic', host: 'staging.example', port: 443 };
const first = (url: string) => ({ url, firstAuthAttempt: true });

test('the user is asked for the site a tab is at or on its way to, and for a proxy; never for another site a page draws from', () => {
  const page = 'https://staging.example/shop';
  assert.deepEqual(httpAskOf(first('https://staging.example/shop'), basic, page), { who: 'staging.example', proxy: false, again: false, open: false });
  assert.deepEqual(httpAskOf({ url: 'https://staging.example/api', firstAuthAttempt: false }, basic, page)?.again, true);
  for (const url of ['https://evil.example/pixel.png', 'https://sub.staging.example/a', 'https://staging.example:8443/a', 'not an address']) assert.equal(httpAskOf(first(url), basic, page), null, url);
  assert.equal(httpAskOf(first(page), basic, ''), null);
  const proxy = httpAskOf(first('https://evil.example/pixel.png'), { isProxy: true, scheme: 'basic', host: 'proxy.office', port: 3128 }, page);
  assert.equal(proxy?.who, 'proxy.office:3128');
});

test('what crosses the network in the clear is said so: Basic over http, not to this machine, not Digest', () => {
  const open = (url: string, scheme = 'basic') => httpAskOf(first(url), { ...basic, scheme }, url)?.open;
  assert.equal(open('http://router.example/'), true);
  assert.equal(open('http://router.example/', 'Basic'), true);
  assert.equal(open('http://router.example/', 'digest'), false);
  assert.equal(open('https://router.example/'), false);
  assert.equal(open('http://127.0.0.1:8080/'), false);
  assert.match(httpNameQuestion({ who: 'http://router.example', proxy: false, again: false, open: true }).note ?? '', /not encrypted/);
});

test('two cards: the name, then the password, which is not shown; Escape is Cancel in both', () => {
  const ask = { who: 'staging.example', proxy: false, again: true, open: false };
  const name = httpNameQuestion(ask);
  const password = httpPasswordQuestion(ask, 'mina');
  for (const question of [name, password]) {
    assert.deepEqual(questionSchema.parse(question), question);
    assert.equal(plain(question.title), 'Sign in to staging.example');
    assert.equal(wayOut(question)?.id, 'cancel');
    assert.equal(firstFocus(question, false), 'go');
  }
  assert.deepEqual([name.field?.secret, password.field?.secret], [false, true]);
  assert.deepEqual([name.field?.error, password.field?.error], ['That name or password was not accepted.', null]);
  assert.equal(plain(password.detail!), 'The password of mina.');
  // The longest name the first card takes fits the second.
  const long = httpPasswordQuestion(ask, 'n'.repeat(name.field!.maxLength));
  assert.deepEqual(questionSchema.parse(long), long);
});
