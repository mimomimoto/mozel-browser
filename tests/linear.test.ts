// Linear's issues (a conversation's `#`), asked with the user's key (main/linear.ts, shared/linear.ts;
// docs/decisions/0009-the-remaining-gaps.md). The answers are made from Linear's public GraphQL schema, not recorded
// from a workspace: they show that Mozel speaks it, no more.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINEAR_API, LINEAR_ISSUES, LINEAR_OPEN_ISSUES, linearIssuesFrom, linearNumber, linearProblem } from '../src/shared/linear.ts';
import { LinearIssues } from '../src/main/linear.ts';
import type { HostCall } from '../src/main/host-fetch.ts';

const NODE = { id: '0f6c1b2a-9d3e-4c5f-8a7b-112233445566', identifier: 'ENG-12', title: 'Keep the query string', description: 'Please keep `?q=`.', url: 'https://linear.app/acme/issue/ENG-12/keep-the-query-string' };

test('Linear’s issues are read with a number that is the same every time (its numbers are per team) and named as Linear names them', () => {
  assert.equal(linearNumber(NODE.id), 0x0f6c1b2a9d3e);
  assert.equal(linearNumber('not-an-id'), null);
  const other = { ...NODE, id: '7a000000-0000-4000-8000-000000000000', identifier: 'OPS-12' };
  const list = linearIssuesFrom({ data: { issues: { nodes: [NODE, other, { id: NODE.id, identifier: 'nope', title: 'x' }] } } });
  assert.deepEqual(list, [
    { number: 0x0f6c1b2a9d3e, name: 'ENG-12', title: 'Keep the query string', body: 'Please keep `?q=`.', url: 'https://linear.app/acme/issue/ENG-12/keep-the-query-string', branch: null },
    { number: 0x7a0000000000, name: 'OPS-12', title: 'Keep the query string', body: 'Please keep `?q=`.', url: 'https://linear.app/acme/issue/ENG-12/keep-the-query-string', branch: null },
  ]);
});

test('the label goes in as a variable of the query, the key alone in the header, to Linear’s API only', async () => {
  const calls: HostCall[] = [];
  const linear = new LinearIssues({
    key: () => ({ key: 'lin_api_0123456789abcdef' }),
    send: (call) => {
      calls.push(call);
      return Promise.resolve({ status: 200, text: JSON.stringify({ data: { issues: { nodes: [NODE] } } }) });
    },
  });
  const found = await linear.issues('needs "quotes" } {');
  assert.deepEqual(found.ok && found.list.map((issue) => issue.name), ['ENG-12']);
  assert.equal(calls[0]!.url, LINEAR_API);
  assert.equal(calls[0]!.method, 'POST');
  assert.equal(calls[0]!.headers['Authorization'], 'lin_api_0123456789abcdef');
  assert.deepEqual(JSON.parse(calls[0]!.body!), { query: LINEAR_ISSUES, variables: { label: 'needs "quotes" } {', first: 30 } });
  assert.doesNotMatch(LINEAR_ISSUES, /needs/);
  // No label (the home's "From an issue or PR…"): the open issues, whatever their labels.
  await linear.issues('');
  assert.deepEqual(JSON.parse(calls[1]!.body!), { query: LINEAR_OPEN_ISSUES, variables: { first: 30 } });
  assert.doesNotMatch(LINEAR_OPEN_ISSUES, /labels/);
  assert.match(LINEAR_OPEN_ISSUES, /nin: \["completed", "canceled"\]/);
});

test('what goes wrong is said: no key, a refused key, Linear’s own error', async () => {
  const none = new LinearIssues({ key: () => null, send: () => Promise.reject(new Error('never asked')) });
  assert.deepEqual(await none.issues('mozel'), { ok: false, message: 'Linear needs a personal API key: enter it in Settings › Agents' });
  const refused = JSON.stringify({ errors: [{ message: 'Authentication required, not authenticated', extensions: { type: 'authentication error', userPresentableMessage: 'You need to authenticate to access this operation.' } }] });
  assert.equal(linearProblem(400, refused), 'Linear refused the key: enter it again in Settings › Agents');
  // A refused key is told back, so that one read from a password manager is read again next time.
  let told = 0;
  const once = new LinearIssues({ key: () => Promise.resolve({ key: 'lin_api_0123456789abcdef' }), refused: () => (told += 1), send: () => Promise.resolve({ status: 400, text: refused }) });
  assert.match(((await once.issues('mozel')) as { message: string }).message, /^Linear refused the key/);
  assert.equal(told, 1);
  assert.equal(linearProblem(200, JSON.stringify({ errors: [{ message: 'Field "nope" is not defined', extensions: { type: 'graphql error' } }] })), 'Linear: Field "nope" is not defined');
  assert.equal(linearProblem(502, '<html>'), 'Linear answered 502');
  assert.equal(linearProblem(200, JSON.stringify({ data: { issues: { nodes: [] } } })), null);
  const keychain = new LinearIssues({
    key: () => {
      throw new Error('Encryption is not available (Keychain access was denied)');
    },
    send: () => Promise.reject(new Error('never asked')),
  });
  assert.deepEqual(await keychain.issues('mozel'), { ok: false, message: 'Encryption is not available (Keychain access was denied)' });
});
