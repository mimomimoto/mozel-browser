// A quick chat is a chat assistant that uses the web (shared/quick-chat.ts): its first message tells
// the agent so as hidden context after the user's words, and Mozel allows the agent's web search and fetch there by
// itself; everything else waits for the user.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentRequest, ToolKind } from '../src/shared/agent.ts';
import { quickChatLaunch } from '../src/shared/agent-hosts.ts';
import { CONTEXT_HREF, MOZEL_CONTEXT, shownWords } from '../src/shared/host-context.ts';
import { isQuickChat, QUICK_CHAT_INSTRUCTIONS, QUICK_CHAT_LABEL, QUICK_CHAT_TAG, quickChatAllows, quickChatMessage } from '../src/shared/quick-chat.ts';

const WORDS = 'orcabot では何ができるの';

test('a quick chat’s first message: the words as typed first, one record of Mozel’s after them; the bubble shows the words alone', () => {
  const message = quickChatMessage(WORDS);
  const record = message.context?.records[0];
  assert.equal(message.context?.records.length, 1);
  assert.equal(record?.kind, MOZEL_CONTEXT.quick);
  assert.equal(record?.label, QUICK_CHAT_LABEL);
  assert.equal(record?.payload.text, QUICK_CHAT_INSTRUCTIONS);
  // The words stand first, so that T3's title and its folder are named from them.
  assert.equal(message.text, `${WORDS}\n\n[${QUICK_CHAT_LABEL}](${CONTEXT_HREF}${MOZEL_CONTEXT.quick}/${record?.contextId})`);
  assert.equal(message.text.split('\n')[0], WORDS);
  assert.equal(shownWords(message.text), WORDS);
  // Several lines of the user's stay as they are.
  assert.equal(shownWords(quickChatMessage('One\n\nTwo').text), 'One\n\nTwo');
});

test('what the agent is told: a general chat with no project; search the web for what it does not know; the Mac left alone', () => {
  for (const said of [/quick chat/i, /no project/i, /search the web/i, /recently/i, /do not recognise/i, /Do not search or read files on this computer/, /run no commands unless the user asks/]) assert.match(QUICK_CHAT_INSTRUCTIONS, said);
});

test('the launch carries the tag and the context, and runs Supervised at the root', () => {
  const launch = quickChatLaunch({ text: WORDS });
  assert.deepEqual(launch.tags, [QUICK_CHAT_TAG]);
  assert.deepEqual(launch.context, quickChatMessage(WORDS).context);
  assert.equal(launch.text, quickChatMessage(WORDS).text);
  assert.equal(launch.access, 'supervised');
  assert.deepEqual(launch.workspace, { type: 'root' });
});

test('a quick chat is told by its tag (so after a restart), or by Mozel’s own note in this run', () => {
  assert.equal(isQuickChat({ tags: [QUICK_CHAT_TAG] }), true);
  assert.equal(isQuickChat({ tags: ['mozel:helper'] }), false);
  assert.equal(isQuickChat({ tags: [] }, true), true);
  assert.equal(isQuickChat(null), false);
});

test('Mozel allows in a quick chat only the web: a web search and a web fetch; a command, an edit, a read and the rest wait', () => {
  const permission = (tool: ToolKind): AgentRequest => ({ id: 'q1', kind: 'permission', entry: null, tool, name: 'X', title: 'x', detail: '', diff: '', choices: [], at: 0 });
  const allowed = (['read', 'edit', 'command', 'search', 'fetch', 'web', 'agent', 'todo', 'question', 'plan', 'mcp', 'other'] as const).filter((tool) => quickChatAllows(permission(tool)));
  assert.deepEqual(allowed, ['fetch', 'web']);
  assert.equal(quickChatAllows({ id: 'q2', kind: 'question', entry: null, questions: [], at: 0 }), false);
  assert.equal(quickChatAllows({ id: 'q3', kind: 'plan', entry: null, plan: 'x', at: 0 }), false);
});
