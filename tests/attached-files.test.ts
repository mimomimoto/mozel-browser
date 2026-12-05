// Text files that go with a message whole (shared/agent.ts withFiles; T3 Code's attachments).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksLikeText, withFiles } from '../src/shared/agent.ts';

test('a dropped text file goes after the words, named, in a fence longer than its own backticks', () => {
  assert.equal(withFiles('Look at this', [{ name: 'notes.txt', text: 'one\ntwo\n' }]), 'Look at this\n\nThe file “notes.txt”:\n```\none\ntwo\n```');
  assert.equal(withFiles('', [{ name: 'a.md', text: 'x ``` y' }]), 'The file “a.md”:\n````\nx ``` y\n````');
  assert.equal(withFiles('Words', []), 'Words');
  assert.equal(looksLikeText('plain words'), true);
  assert.equal(looksLikeText('bin\u0000ary'), false);
  assert.equal(looksLikeText('�'.repeat(10)), false);
});
