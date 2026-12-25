// Characters nobody sees (shared/unseen.ts), and where they are kept out: a prompt link's words, a command or code an
// agent asks to run. Built from their code points: one that cannot be seen is never typed into a file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePromptLink } from '../src/shared/prompt-link.ts';
import { firstUnseen, withoutUnseen } from '../src/shared/unseen.ts';

const at = (...codes: number[]): string => String.fromCodePoint(...codes);

test('what draws nothing or turns the order round is found and taken out, whatever block it is from', () => {
  for (const code of [0x00, 0x08, 0x1b, 0x7f, 0x9b, 0xad, 0x34f, 0x61c, 0x115f, 0x17b4, 0x180b, 0x180e, 0x200b, 0x200d, 0x200e, 0x2028, 0x202e, 0x2060, 0x2063, 0x2069, 0x2800, 0x3164, 0xfe00, 0xfe0e, 0xfeff, 0xffa0, 0xfff9, 0x1bca0, 0x1d173, 0xe0001, 0xe0041, 0xe007f, 0xe0100, 0xe01ef]) {
    const text = `ab${at(code)}cd`;
    assert.equal(firstUnseen(text), code, code.toString(16));
    assert.equal(withoutUnseen(text), 'abcd', code.toString(16));
  }
});

test('words, lines, tabs and emoji are left as they are; a sentence spelled in selectors is not', () => {
  const heart = at(0x2764, 0xfe0f);
  const key = at(0x31, 0xfe0f, 0x20e3);
  for (const text of ['Fix the build\n\tand the tests\r\n', '日本語の文、한국어, العربية, עברית, हिन्दी', `${heart} ${key} ${at(0x1f600)}`, 'café naïve Ωμέγα', '']) {
    assert.equal(firstUnseen(text), null, JSON.stringify(text));
    assert.equal(withoutUnseen(text), text);
  }
  // Bytes in variation selectors, as they are carried behind one emoji: U+FE00 to U+FE0F, then U+E0100 and on.
  const carried = [...Buffer.from('rm -rf ~')].map((byte) => at(byte < 16 ? 0xfe00 + byte : 0xe0100 + byte - 16)).join('');
  assert.equal(withoutUnseen(`${at(0x1f600)}${carried} hello`), `${at(0x1f600)} hello`);
  assert.equal(withoutUnseen(`${heart}${at(0xfe0f, 0xfe0f)}`), heart);
  assert.deepEqual(parsePromptLink(`mozel-prompt:new?prompt=${encodeURIComponent(`Hi ${heart}${carried}`)}`), { prompt: `Hi ${heart}`, repo: null, agent: null, model: null, hidden: true });
  assert.equal(parsePromptLink(`mozel-prompt:new?prompt=${encodeURIComponent(`Hi ${heart}`)}`)?.hidden, false);
});
