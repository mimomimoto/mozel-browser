// A tab lent to an agent never gets a saved login and never gives one (docs/SECURITY.md): the rule
// (src/main/password-match.ts `holdsLogins`) and that every way in from main asks it before a password moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { holdsLogins } from '../src/main/password-match.ts';

const APP = readFileSync(path.join(import.meta.dirname, '..', 'src', 'main', 'app', 'logins.ts'), 'utf8');
const AUTOFILL = readFileSync(path.join(import.meta.dirname, '..', 'src', 'main', 'autofill.ts'), 'utf8');

/** The text of `source` from `start` to the first `end` after it. */
function slice(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `${start} is in the file`);
  const to = source.indexOf(end, from);
  assert.notEqual(to, -1, `${end} follows ${start}`);
  return source.slice(from, to);
}

test('only a web tab of the user’s own holds logins: not one lent to an agent, not another kind', () => {
  assert.equal(holdsLogins({ kind: 'web', agent: null }), true);
  assert.equal(holdsLogins({ kind: 'web' }), true);
  assert.equal(holdsLogins({ kind: 'web', agent: { threadId: 't1', lent: true } }), false);
  assert.equal(holdsLogins({ kind: 'web', agent: { threadId: 't1', lent: false } }), false);
  assert.equal(holdsLogins({ kind: 'terminal' }), false);
  assert.equal(holdsLogins(undefined), false);
});

test('a fill (pw:fill, the key’s menu, the palette) asks the rule before the password is opened', () => {
  assert.match(slice(APP, 'const fillPassword = async', 'passwords.fill('), /holdsLogins\(state\.webItem\(itemId\)\)/);
});

test('“Save Password from This Page” asks the rule before the form is read', () => {
  assert.match(slice(APP, 'const savePasswordFromPage = async', 'passwords.capture('), /holdsLogins\(item\)/);
});

test('autofill watches only such tabs, and asks again at the pick, before a login or a card is opened', () => {
  assert.match(slice(APP, 'autofill = new Autofill', 'isPrivate:'), /allowed: \(itemId\) => holdsLogins\(state\.webItem\(itemId\)\)/);
  assert.match(slice(AUTOFILL, 'private async pick(', 'this.deps.logins.reveal('), /this\.deps\.allowed\(watch\.itemId\)/);
});
