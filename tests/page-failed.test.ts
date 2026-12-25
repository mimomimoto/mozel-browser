import test from 'node:test';
import assert from 'node:assert/strict';
import { deed, firstFocus, questionSchema, wayOut } from '../src/shared/ask.ts';
import { plain } from './helpers/ask-words.ts';
import { describeError, pageFailedQuestion } from '../src/shared/page-failed.ts';

test('a page that failed in a window of its own: who, why and the engine’s own word, with Retry', () => {
  const failed = pageFailedQuestion({ url: 'http://127.0.0.1:9/', error: { code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://127.0.0.1:9/x' } });
  assert.deepEqual(questionSchema.parse(failed), failed);
  assert.equal(plain(failed.title), 'Can’t reach http://127.0.0.1:9');
  assert.equal(plain(failed.detail!), describeError(-102, 'ERR_CONNECTION_REFUSED'));
  assert.equal(failed.note, 'ERR_CONNECTION_REFUSED');
  assert.equal(deed(failed)?.id, 'again');
  assert.equal(wayOut(failed)?.id, 'leave');
  assert.equal(firstFocus(failed, true), 'go');
});

test('a page that crashed there: the same card, with Reload', () => {
  const crashed = pageFailedQuestion({ url: 'https://example.com/', error: null });
  assert.deepEqual(questionSchema.parse(crashed), crashed);
  assert.equal(plain(crashed.title), 'This page crashed');
  assert.deepEqual(crashed.actions.map((one) => one.label), ['OK', 'Reload']);
});
