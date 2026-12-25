// What T3's own chat shows of a tool's result and Mozel drew as a bare call: the words of
// send_to_user, the page of html_render, a picture the agent looked at, and what the context was compacted to. Fed into
// the thread recorded from the real T3 Code 0.1.11 (run3), as T3 streams a turn item.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent } from '../src/shared/agent.ts';
import { T3Thread, toolData } from '../src/shared/t3-thread.ts';
import { streamOf } from './t3-fixtures.ts';

function recorded(): { t3: T3Thread; item: (payload: Record<string, unknown>) => Record<string, unknown> } {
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
    return { kind: 'event', sequence, event: { ...last.event, type: 'turn-item.updated', payload: { threadId: last.event['threadId'], runId: last.event['runId'], parentItemId: null, ...payload } } };
  };
  return { t3, item };
}

const texts = (events: AgentEvent[]): string[] => events.flatMap((event) => (event.type === 'text' ? [event.text] : []));
const tools = (events: AgentEvent[]): string[] => events.flatMap((event) => (event.type === 'tool' ? [event.name] : []));

test('send_to_user: its words are said, not drawn as a call', () => {
  const { t3, item } = recorded();
  const events = t3.take(item({ id: 'turn-item:s1', type: 'dynamic_tool', toolName: 'mcp__t3-code__send_to_user', status: 'completed', input: { message: 'Draft' }, output: { sentMessage: 'Here is the draft.' } }));
  assert.deepEqual(texts(events), ['Here is the draft.']);
  assert.deepEqual(tools(events), []);
});

test('html_render: its title and a link that opens the page; the page is read by its attachment id', () => {
  const { t3, item } = recorded();
  const events = t3.take(item({ id: 'turn-item:h1', type: 'dynamic_tool', toolName: 'mcp__t3-code__html_render', status: 'completed', input: { title: 'Eight marks' }, output: [{ type: 'text', text: JSON.stringify({ htmlRender: { attachmentId: 'abc-123-html', title: 'Eight *marks*', height: 900 } }) }] }));
  assert.deepEqual(texts(events), ['**Eight marks**\n\n[Open in Mozel](mozel-frame:abc-123-html#900)']);
  assert.deepEqual(tools(events), []);
  // An id that is not one T3 makes is no page.
  const odd = t3.take(item({ id: 'turn-item:h2', type: 'dynamic_tool', toolName: 'mcp__t3-code__html_render', status: 'completed', input: {}, output: { htmlRender: { attachmentId: '../etc/passwd' } } }));
  assert.deepEqual(texts(odd), []);
});

test('a picture the agent looked at is drawn after its call', () => {
  const { t3, item } = recorded();
  const events = t3.take(item({ id: 'turn-item:v1', type: 'dynamic_tool', toolName: 'view_image', status: 'completed', input: { path: '/tmp/shot one.png' }, viewedImagePath: '/tmp/shot one.png', output: {} }));
  assert.deepEqual(tools(events), ['view_image']);
  assert.deepEqual(texts(events), ['![](/tmp/shot%20one.png)']);
  // A bracket in the name does not end the picture's address early.
  const odd = t3.take(item({ id: 'turn-item:v2', type: 'dynamic_tool', toolName: 'view_image', status: 'completed', input: {}, viewedImagePath: '/tmp/a) b(1).png', output: {} }));
  assert.deepEqual(texts(odd), ['![](/tmp/a%29%20b%281%29.png)']);
});

test('compaction says what the context was compacted to, where T3 has it', () => {
  const { t3, item } = recorded();
  const events = t3.take(item({ id: 'turn-item:c1', type: 'compaction', status: 'completed', beforeTokenCount: 90000, afterTokenCount: 12000, summary: 'Worked on the parser; tests pass.' }));
  const notice = events.find((event) => event.type === 'notice');
  assert.equal(notice?.type === 'notice' ? notice.text : '', 'The context was compacted (90000 to 12000 tokens): Worked on the parser; tests pass.');
});

test('a tool’s output is read as T3’s client reads it: an object, or MCP content blocks of JSON', () => {
  assert.deepEqual(toolData({ sentMessage: 'x' }), { sentMessage: 'x' });
  assert.deepEqual(toolData({ content: [{ type: 'text', text: '{"a":1}' }, { type: 'text', text: 'words' }] }), { a: 1 });
  assert.deepEqual(toolData(null), {});
  // T3's readResult (packages/shared/src/toolOutput.ts) besides: JSON written as a string, structuredContent before
  // content, a block's text that is an object with its own text, and what a command printed after its marker.
  assert.deepEqual(toolData('{"sentMessage":"as a string"}'), { sentMessage: 'as a string' });
  assert.deepEqual(toolData({ structuredContent: { htmlRender: { attachmentId: 'a1' } }, content: [{ type: 'text', text: 'Shown.' }] }), { htmlRender: { attachmentId: 'a1' } });
  assert.deepEqual(toolData({ content: [{ type: 'text', text: { text: '{"b":2}' } }] }), { b: 2 });
  assert.deepEqual(toolData({ output: 'ran\nCommand output:\n{"c":3}' }), { c: 3 });
  // The first block that holds an object is the answer, as T3's is.
  assert.deepEqual(toolData([{ text: '{"a":1}' }, { text: '{"z":9}' }]), { a: 1 });
  assert.deepEqual(toolData('not json'), {});
});
