// shared/refused.ts: the page on which Google refuses the browser, and what is handed to the default browser instead.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signInRefusedQuestion } from '../src/shared/ask.ts';
import { handOffFor, signInRefused } from '../src/shared/refused.ts';

test('the refusal is told from its address, on Google\'s own sign-in site and nowhere else', () => {
  assert.equal(signInRefused('https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Faccounts.google.com%2F&dsh=S1&epd=A'), true);
  assert.equal(signInRefused('https://accounts.google.com/signin/rejected'), true);
  assert.equal(signInRefused('https://accounts.google.com/v3/signin/identifier?continue=x'), false);
  assert.equal(signInRefused('https://accounts.google.com/v3/signin/rejectedly'), false);
  assert.equal(signInRefused('http://accounts.google.com/v3/signin/rejected'), false);
  assert.equal(signInRefused('https://accounts.google.com.evil.example/v3/signin/rejected'), false);
  assert.equal(signInRefused('https://example.com/v3/signin/rejected'), false);
  assert.equal(signInRefused('not an address'), false);
  assert.equal(signInRefused(''), false);
});

test('what goes to the default browser is the site that asked, else the page the sign-in was for, never the refused page', () => {
  const refused = 'https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F&dsh=S1';
  // A site's "Sign in with Google" opened it: that site.
  assert.equal(handOffFor(refused, 'https://shop.example/account'), 'https://shop.example/account');
  // Typed, or come to from Google itself: where the sign-in was to lead.
  assert.equal(handOffFor(refused, null), 'https://mail.google.com/mail/');
  assert.equal(handOffFor(refused, 'https://accounts.google.com/v3/signin/identifier'), 'https://mail.google.com/mail/');
  assert.equal(handOffFor(refused, ''), 'https://mail.google.com/mail/');
  // Nothing to lead to, or something that is not a secure page: Google's sign-in.
  for (const onward of ['', 'javascript:alert(1)', 'file:///etc/hosts', 'http://plain.example/', 'mozel://app/index.html', '%%%']) {
    assert.equal(handOffFor(`https://accounts.google.com/v3/signin/rejected?continue=${encodeURIComponent(onward)}`, null), 'https://accounts.google.com/', onward);
  }
  assert.equal(handOffFor('https://accounts.google.com/v3/signin/rejected', 'file:///Users/x/page.html'), 'https://accounts.google.com/');
  assert.equal(handOffFor('nonsense', null), 'https://accounts.google.com/');
});

test('the notice says who refuses and offers the default browser; its way out comes first', () => {
  const question = signInRefusedQuestion('mail.google.com');
  assert.equal(question.kind, 'notice');
  assert.deepEqual(question.actions.map((action) => [action.label, action.role]), [['Not Now', 'out'], ['Open in Default Browser', 'go']]);
  assert.deepEqual(question.title, ['Google turned this sign-in away']);
  assert.deepEqual(question.detail, ['It did not accept the browser this time. ', { site: 'mail.google.com' }, ' can be opened in your default browser instead.']);
});

test('in a tab of an agent’s the notice offers no other browser: a sign-in there would not reach the conversation’s tab', () => {
  const question = signInRefusedQuestion('x.com', { agents: true });
  assert.equal(question.kind, 'notice');
  assert.deepEqual(question.actions.map((action) => [action.id, action.label, action.role]), [['stay', 'OK', 'go']]);
  assert.deepEqual(question.title, ['Google turned this sign-in away']);
  assert.ok(!JSON.stringify(question.detail).includes('default browser'));
  assert.match(JSON.stringify(question.detail), /would not reach this conversation’s tab/);
});
