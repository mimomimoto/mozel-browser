import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSuggestions, Suggester } from '../src/main/suggest.ts';
import { SEARCH_ENGINE } from '../src/shared/url.ts';
import { paletteAnswer } from '../src/main/palette.ts';

test('parseSuggestions reads the OpenSearch list shape, skips the query and duplicates', () => {
  assert.deepEqual(parseSuggestions(['rust', ['rust traits', 'rust', 'Rust traits', 'rust lifetimes']], 'rust'), ['rust traits', 'rust lifetimes']);
  assert.deepEqual(parseSuggestions({ suggestions: [{ phrase: 'a' }, { phrase: 'b' }] }, 'x'), ['a', 'b']);
  assert.deepEqual(parseSuggestions('garbage', 'x'), []);
  assert.equal(parseSuggestions(['q', Array.from({ length: 20 }, (_, i) => `s${i}`)], 'q').length, 6);
});

test('no key picks another search engine: the old built-in keys and site search keywords are words like any other', () => {
  // Google is the one engine, and there are no site search keywords.
  for (const words of ['g rust traits', 'ddg privacy', 'b news', 'br cats', 'k tea', 'sp tokyo', 'gh tokio']) {
    const first = paletteAnswer(words, 'new', { items: [], activeItemId: null, history: () => [], searchTemplate: SEARCH_ENGINE.template }).results[0];
    assert.deepEqual(first?.action, { kind: 'search', query: words }, words);
  }
});

test('suggestions are asked for through the fetch that is handed in, without cookies, once per query', async () => {
  const asked: Array<{ url: string; credentials: string; redirect: string }> = [];
  const suggester = new Suggester((url, init) => {
    asked.push({ url, credentials: init.credentials, redirect: init.redirect });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(['rust tr', ['rust traits', 'rust trait objects']]) });
  });
  const ddg = SEARCH_ENGINE;
  assert.deepEqual(await suggester.suggest(ddg, ' rust tr '), ['rust traits', 'rust trait objects']);
  assert.deepEqual(asked, [{ url: 'https://suggestqueries.google.com/complete/search?client=firefox&q=rust%20tr', credentials: 'omit', redirect: 'follow' }]);
  // The same words again (arrow keys through the list): the answer is remembered, nothing is sent.
  assert.deepEqual(await suggester.suggest(ddg, 'Rust TR'), ['rust traits', 'rust trait objects']);
  assert.equal(asked.length, 1);
  // One letter, no engine, an engine without suggestions: nothing is sent.
  assert.deepEqual(await suggester.suggest(ddg, 'r'), []);
  assert.deepEqual(await suggester.suggest(undefined, 'rust'), []);
  assert.deepEqual(await suggester.suggest({ ...ddg, id: 'elsewhere' }, 'rust'), []);
  assert.equal(asked.length, 1);
  assert.equal(suggester.supports(ddg), true);
  assert.equal(suggester.supports({ ...ddg, id: 'elsewhere' }), false);
});

test('a request that fails, or is overtaken by the next key, gives no suggestions and no error', async () => {
  const signals: AbortSignal[] = [];
  let answer: (value: { ok: boolean; json: () => Promise<unknown> }) => void = () => undefined;
  const slow = new Suggester((_url, init) => {
    signals.push(init.signal);
    return new Promise((resolve, reject) => {
      answer = resolve;
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
  const ddg = SEARCH_ENGINE;
  const first = slow.suggest(ddg, 'elec');
  const second = slow.suggest(ddg, 'electron');
  assert.equal(signals[0]?.aborted, true, 'the first request is dropped when the next key comes');
  assert.deepEqual(await first, []);
  answer({ ok: true, json: () => Promise.resolve(['electron', ['electron fuses']]) });
  assert.deepEqual(await second, ['electron fuses']);
  const failing = new Suggester(() => Promise.resolve({ ok: false, json: () => Promise.reject(new Error('no body')) }));
  assert.deepEqual(await failing.suggest(ddg, 'anything'), []);
  const throwing = new Suggester(() => Promise.reject(new Error('offline')));
  assert.deepEqual(await throwing.suggest(ddg, 'anything'), []);
});

test('an address is never sent for suggestions, whatever the page asks: only words go out', async () => {
  // The palette's page says whether to ask (`suggestable`); main does not take its word for it.
  const asked: string[] = [];
  const suggester = new Suggester((url) => {
    asked.push(url);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(['x', ['y']]) });
  });
  for (const address of ['example.com', 'https://example.com/a?token=1', 'localhost:3000', '192.168.1.2', 'mail.example.co.jp/inbox', 'file:///Users/me/x', 'about:blank']) {
    assert.deepEqual(await suggester.suggest(SEARCH_ENGINE, address), [], address);
  }
  assert.deepEqual(asked, []);
  assert.deepEqual(await suggester.suggest(SEARCH_ENGINE, 'rust traits'), ['y']);
  assert.equal(asked.length, 1);
});
