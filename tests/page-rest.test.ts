import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { placeScript, readPageRest, typesWords } from '../src/shared/page-rest.ts';

test('a page answers whether it holds words and where it stands, and nothing else is believed', () => {
  assert.deepEqual(readPageRest([true, 0, 900.4]), { words: true, x: 0, y: 900 });
  assert.deepEqual(readPageRest([false, -12, 0]), { words: false, x: -12, y: 0 });
  for (const other of [null, undefined, 'x', {}, [], [true, 0], [1, 0, 0], [true, '0', 0], [true, 0, Infinity], [true, 0, 1e9], [true, 0, 0, 0]]) assert.equal(readPageRest(other), null, JSON.stringify(other));
});

/** A page as far as the script sees it: `length` is how far down it goes. */
function page(length: number) {
  const it = {
    scrollX: 0,
    scrollY: 0,
    length,
    scrollTo({ left, top }: { left: number; top: number }) {
      it.scrollX = left;
      it.scrollY = Math.min(top, it.length);
    },
  };
  return it;
}

test('a page is put back where it stood as it grows, and left where the user takes it', () => {
  const it = page(300);
  const put = () => void runInNewContext(placeScript({ x: 0, y: 900 }), it);
  put();
  assert.equal(it.scrollY, 300); // not long enough yet
  it.length = 2000;
  put();
  assert.equal(it.scrollY, 900);
  it.scrollY = 1200; // the user reads on
  put();
  assert.equal(it.scrollY, 1200);
});

test('a page that went to a place of its own stays there', () => {
  const it = page(2000);
  it.scrollY = 400; // an address with a #place in it
  runInNewContext(placeScript({ x: 0, y: 900 }), it);
  assert.equal(it.scrollY, 400);
});

test('which keys type words', () => {
  const key = (name: string, more: Partial<{ meta: boolean; control: boolean; isComposing: boolean }> = {}) => ({ key: name, meta: false, control: false, isComposing: false, ...more });
  for (const one of [key('a'), key('あ'), key(' '), key('Process'), key('Enter', { isComposing: true }), key('v', { meta: true }), key('V', { control: true })]) assert.equal(typesWords(one), true, one.key);
  for (const one of [key('Enter'), key('Tab'), key('ArrowDown'), key('Escape'), key('Backspace'), key('c', { meta: true }), key('r', { control: true })]) assert.equal(typesWords(one), false, one.key);
});
