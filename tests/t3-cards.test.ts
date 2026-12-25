// What only the user answers, asked through T3 Code: a secret, a link to another machine, a report
// for the T3 team. The items are in T3's own shapes (contracts' orchestrationV2.ts, as its server records them in
// Orchestrator.ts: status `waiting`, the card's own status `pending`), played into the thread recorded from the real T3
// Code 0.1.11 (run3), and the answers are checked against the contracts' SecretRequestAnswerInput.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newThread, reduceThread, reduceThreadAll, summaryOf, type AgentRequest } from '../src/shared/agent.ts';
import { cardFailureWords, cardState, feedbackCard, secretAnswer, secretCard, secretFields, secretPage, secretPrivacyNote } from '../src/shared/t3-cards.ts';
import { T3Thread } from '../src/shared/t3-thread.ts';
import { invokeSchemas } from '../src/shared/ipc.ts';
import { streamOf } from './t3-fixtures.ts';

/** run3 played into a T3Thread, and a way to put an item of its last run on the stream. */
function recorded(): { t3: T3Thread; item: (payload: Record<string, unknown>) => ReturnType<T3Thread['take']> } {
  const t3 = new T3Thread();
  const values = streamOf('run3', 'orchestration.subscribeThread') as Array<Record<string, unknown>>;
  for (const value of values) {
    if (value['kind'] === 'snapshot') t3.snapshot(value['projection'], Number(value['snapshotSequence']));
    else t3.take(value);
  }
  const last = values.filter((one) => one['kind'] === 'event').at(-1) as { sequence: number; event: Record<string, unknown> };
  let sequence = last.sequence;
  const item = (payload: Record<string, unknown>) => {
    sequence += 1;
    return t3.take({ kind: 'event', sequence, event: { ...last.event, type: 'turn-item.updated', payload: { threadId: last.event['threadId'], runId: last.event['runId'], nodeId: null, providerThreadId: null, providerTurnId: null, nativeItemRef: null, parentItemId: null, ordinal: 900, startedAt: '2026-11-29T09:00:00.000Z', completedAt: null, updatedAt: '2026-11-29T09:00:00.000Z', ...payload } } });
  };
  return { t3, item };
}

const SECRET = { id: 'turn-item:secret-request:1', type: 'secret_request', status: 'waiting', title: 'Cloudflare API token', label: 'Cloudflare API token', reason: 'To deploy the site, create a token at https://dash.cloudflare.com/profile/api-tokens.', secretStatus: 'pending' };

test('a waiting secret request becomes a card with its label, reason, page and one masked field; answered, the card goes and a line says how it ended', () => {
  const { t3, item } = recorded();
  const shown = item(SECRET);
  const asked = shown.find((event) => event.type === 'request');
  assert.ok(asked && asked.type === 'request');
  const request = asked.request as Extract<AgentRequest, { kind: 'secret' }>;
  assert.equal(request.kind, 'secret');
  assert.equal(request.label, 'Cloudflare API token');
  assert.equal(request.page, 'https://dash.cloudflare.com/profile/api-tokens');
  // A page named in the reason is already shown there: no second line for it.
  assert.equal(request.pageShown, null);
  assert.deepEqual(request.fields, [{ key: '', label: 'Cloudflare API token', placeholder: 'Paste the secret', secret: true }]);
  assert.ok(t3.cardOf(request.id));
  // No notice says "answer it in T3 Code".
  assert.equal(shown.some((event) => event.type === 'notice'), false);
  assert.deepEqual(item(SECRET), []);
  const done = item({ ...SECRET, status: 'completed', completedAt: '2026-11-29T09:01:00.000Z', secretStatus: 'saved' });
  assert.deepEqual(done.map((event) => event.type), ['request-gone', 'notice']);
  assert.deepEqual(done[0], { type: 'request-gone', id: request.id });
  assert.equal(done[1]?.type === 'notice' && done[1].text, 'Cloudflare API token · Saved securely and kept private');
  assert.equal(t3.cardOf(request.id), null);
});

test('a card a fork inherited is not answerable there: it says it waits in the original thread', () => {
  assert.deepEqual(cardState({ type: 'secret_request', secretStatus: 'pending' }, true), { kind: 'elsewhere', words: 'Waiting for an answer in the original thread' });
  assert.deepEqual(cardState({ type: 'feedback_request', feedbackStatus: 'pending' }, true), { kind: 'elsewhere', words: 'Waiting in the original thread' });
  assert.deepEqual(cardState({ type: 'link_request', linkStatus: 'linked', linkedLabel: 'vps', linkedAccess: 'approval-required' }, false), { kind: 'answered', words: 'Linked vps · Supervised' });
  assert.deepEqual(cardState({ type: 'secret_request', secretStatus: 'declined' }, false), { kind: 'answered', words: 'Declined' });
});

test('the answer is T3’s SecretRequestAnswerInput: one value as `secret`, fields as `values` by name, trimmed; nothing until every field has a value', () => {
  const one = secretFields({ label: 'Token' });
  assert.deepEqual(secretAnswer(one, [{ key: '', value: '  abc  ' }]), { type: 'save', secret: 'abc' });
  assert.equal(secretAnswer(one, [{ key: '', value: '   ' }]), null);
  assert.equal(secretAnswer(one, [{ key: 'other', value: 'x' }]), null);
  assert.deepEqual(secretAnswer(one, null), { type: 'decline' });
  const two = secretFields({ label: 'Login', fields: [{ name: 'email', label: 'Email', secret: false }, { name: 'password', label: 'Password' }] });
  assert.deepEqual(two.map((field) => field.secret), [false, true]);
  assert.deepEqual(secretAnswer(two, [{ key: 'email', value: 'a@b.c' }, { key: 'password', value: 'p' }]), { type: 'save', values: { email: 'a@b.c', password: 'p' } });
  assert.equal(secretAnswer(two, [{ key: 'email', value: 'a@b.c' }]), null);
  assert.equal(secretAnswer(two, [{ key: 'email', value: 'a' }, { key: 'email', value: 'b' }, { key: 'password', value: 'p' }]), null);
});

test('only an http(s) page is offered; the privacy note promises no more than a file request keeps', () => {
  assert.equal(secretPage({ url: 'javascript:alert(1)', reason: '' }), null);
  assert.equal(secretPage({ url: 'file:///etc/passwd', reason: '' }), null);
  assert.equal(secretPage({ reason: 'see https://a.dev and https://b.dev' }), null);
  assert.equal(secretPage({ reason: 'Make one at <https://a.dev/tokens>.' }), 'https://a.dev/tokens');
  const card = secretCard('h1', { label: 'Key', reason: '', url: 'https://a.dev/keys', delivery: 'file' }, 0);
  assert.equal(card.pageShown, 'https://a.dev/keys');
  assert.equal(secretPrivacyNote(card), 'Kept out of chat by T3 Code, in a private file this agent’s commands can read for 24 hours');
  assert.equal(secretPrivacyNote(secretCard('h2', { label: 'Key', reason: '' }, 0)), 'Stored securely by T3 Code, never shown to the agent');
});

test('a failed answer says only T3’s known words, never what the failure carried (which may quote the request and its value)', () => {
  assert.equal(cardFailureWords({ _tag: 'Fail', error: { _tag: 'SecretRequestError', reason: 'already_answered' } }), 'This secret request was already answered.');
  assert.equal(cardFailureWords({ _tag: 'Fail', error: { _tag: 'EnvironmentAuthorizationError', message: 'nope' } }), 'T3 Code did not let Mozel answer this: answer it in T3 Code');
  const leaky = { _tag: 'Die', defect: { message: 'Expected string, actual {"secret":"sk-live-123"}' } };
  assert.equal(cardFailureWords(leaky), 'Could not answer the request. Try again.');
  assert.equal(cardFailureWords(null), 'Could not answer the request. Try again.');
  assert.equal(cardFailureWords({ _tag: 'Fail', error: { _tag: 'SecretRequestError', reason: 'invented', message: 'sk-live-123' } }), 'Could not answer the request. Try again.');
});

test('a report shows exactly its preview’s fields, its outline, and the conversation’s when it may be included', () => {
  const card = feedbackCard('h3', { preview: { kind: 'bug', subject: 'The tool hangs', expected: 'It ends', actual: 'It hangs', workaround: '', trace: { turns: 2, textTurns: 0, truncated: false, entries: [{ turn: 1, type: 'tool', tool: 'Bash', outcome: 'error', durationMs: 1500 }] } }, conversationTrace: { turns: 2, textTurns: 1, truncated: false, entries: [{ turn: 2, type: 'user', length: 5, text: 'hello' }] } }, 0);
  assert.deepEqual(card.fields, [
    { label: 'Kind', value: 'Bug' },
    { label: 'About', value: 'The tool hangs' },
    { label: 'Expected', value: 'It ends' },
    { label: 'Happened', value: 'It hangs' },
  ]);
  assert.equal(card.outline?.summary, 'Outline of 2 recent turns, no message text');
  assert.deepEqual(card.outline?.lines, [{ line: 'Turn 1 · Bash · error · 1.5 s' }]);
  assert.deepEqual(card.conversation?.lines, [{ line: 'Turn 2 · You · 5 characters', text: 'hello' }]);
  assert.equal(card.hint, 'Adds the text of your messages and the agent’s replies in the last turn.');
});

test('a link request is answerable only where T3 granted access:write; its summary says what it asks', () => {
  const { t3, item } = recorded();
  const asked = item({ id: 'turn-item:link-request:1', type: 'link_request', status: 'waiting', title: null, url: 'https://box.tailnet.ts.net/path', reason: 'To run on the box', requestedAccess: 'full-access', linkStatus: 'pending' }).find((event) => event.type === 'request');
  assert.ok(asked && asked.type === 'request' && asked.request.kind === 'link');
  assert.equal(asked.request.answerable, false);
  assert.equal(asked.request.target, 'https://box.tailnet.ts.net');
  assert.equal(asked.request.access, 'Full access');
  t3.linksAnswerable = true;
  const again = recorded();
  again.t3.linksAnswerable = true;
  const answerable = again.item({ id: 'turn-item:link-request:2', type: 'link_request', status: 'waiting', title: null, reason: '', linkStatus: 'pending' }).find((event) => event.type === 'request');
  assert.ok(answerable && answerable.type === 'request' && answerable.request.kind === 'link' && answerable.request.answerable);
});

test('a card that waits when its turn ends goes on waiting, as it does in the thread read anew', () => {
  const values = streamOf('run3', 'orchestration.subscribeThread') as Array<Record<string, unknown>>;
  const ends = values.findIndex((one) => {
    const event = (one['event'] ?? {}) as Record<string, unknown>;
    return event['type'] === 'run.updated' && ((event['payload'] ?? {}) as Record<string, unknown>)['status'] === 'completed';
  });
  const last = values[ends] as { sequence: number; event: Record<string, unknown> };
  const card: Record<string, unknown> = { ...last, sequence: last.sequence - 0.5, event: { ...last.event, type: 'turn-item.updated', payload: { ...SECRET, threadId: last.event['threadId'], runId: last.event['runId'], nodeId: null, parentItemId: null, ordinal: 900, startedAt: '2026-11-29T09:00:00.000Z', completedAt: null, updatedAt: '2026-11-29T09:00:00.000Z' } } };
  const blank = () => newThread({ id: 't3-a', presetId: 't3', driver: 'claude', cwd: '/tmp', title: 'A', access: 'full' }, 0);
  const t3 = new T3Thread();
  let live = blank();
  for (const value of [...values.slice(0, ends), card, ...values.slice(ends)]) for (const event of value['kind'] === 'snapshot' ? t3.snapshot(value['projection'], Number(value['snapshotSequence'])) : t3.take(value)) live = reduceThread(live, event, 1);
  const anew = reduceThreadAll(blank(), t3.again(), 1);
  assert.equal(live.turns.at(-1)?.status, 'completed');
  assert.deepEqual([live.requests.map((request) => request.kind), live.status], [['secret'], 'waiting']);
  assert.deepEqual([anew.requests.map((request) => request.kind), anew.status], [['secret'], 'waiting']);
});

test('the secret channel takes values by key and refuses anything else; its summary never holds a value', () => {
  const schema = invokeSchemas['t3:secret-answer'];
  assert.deepEqual(schema.parse({ threadId: 't3-a', requestId: 'h1', values: [{ key: '', value: 'x' }] }), { threadId: 't3-a', requestId: 'h1', values: [{ key: '', value: 'x' }] });
  assert.deepEqual(schema.parse({ threadId: 't3-a', requestId: 'h1', values: null }), { threadId: 't3-a', requestId: 'h1', values: null });
  assert.throws(() => schema.parse({ threadId: 't3-a', requestId: 'h1', values: [{ key: '', value: '' }] }));
  assert.throws(() => schema.parse({ threadId: 't3-a', requestId: 'h1', values: [{ key: '', value: 'x', extra: 1 }] }));
  // A message of a refused value names the path, never the value.
  try {
    schema.parse({ threadId: 't3-a', requestId: 'h1', values: [{ key: '', value: 'sk-live-123'.repeat(1000) }] });
    assert.fail('a value that long is refused');
  } catch (error) {
    assert.equal(String(error).includes('sk-live-123'), false);
  }
  const card = secretCard('h1', { label: 'Token', reason: 'why' }, 5);
  assert.equal(JSON.stringify(card).includes('sk-'), false);
  const thread = reduceThread(newThread({ id: 't3-a', presetId: 't3', driver: 'claude', cwd: '/tmp', title: 'A', access: 'full' }, 0), { type: 'request', request: card }, 1);
  const summary = summaryOf(thread);
  assert.deepEqual(summary.ask, { id: 'h1', kind: 'secret', title: 'Asks for Token', detail: '' });
});
