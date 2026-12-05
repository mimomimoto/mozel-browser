import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generatePassword } from '../src/main/password-gen.ts';

test('generatePassword yields 20 chars with every class and no ambiguous glyphs', () => {
  for (let i = 0; i < 50; i += 1) {
    const pw = generatePassword();
    assert.equal(pw.length, 20);
    assert.match(pw, /[a-z]/);
    assert.match(pw, /[A-Z]/);
    assert.match(pw, /[2-9]/);
    assert.match(pw, /[!@#$%^&*\-_=+?]/);
    assert.doesNotMatch(pw, /[0O1lI]/);
  }
  assert.equal(generatePassword(32).length, 32);
});
