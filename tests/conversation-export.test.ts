// A conversation saved as Markdown from its menu (shared/agent.ts `conversationMarkdown`), and the name of its file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conversationMarkdown, exportFileName, newThread, type AgentThread, type Entry } from '../src/shared/agent.ts';

const AT = Date.UTC(2026, 10, 18, 9, 30);

function thread(): AgentThread {
  const base = newThread({ id: 't1', presetId: 'claude', driver: 'claude', cwd: '/p', title: 'Fix the parser', access: 'supervised' }, AT);
  const turn = (id: string, status: AgentThread['turns'][number]['status'], extra: Partial<AgentThread['turns'][number]> = {}) => ({ id, startedAt: AT, endedAt: AT, status, error: null, usage: null, cost: null, before: null, after: null, files: null, anchor: null, ...extra });
  const tool = (id: string, turnId: string, extra: Partial<Extract<Entry, { kind: 'tool' }>>): Entry => ({ kind: 'tool', id, turn: turnId, name: 'Bash', tool: 'run', title: 'npm test', detail: '', status: 'done', output: '', diff: '', path: null, exitCode: 0, startedAt: AT, endedAt: AT, parent: null, ...extra }) as Entry;
  return {
    ...base,
    turns: [turn('a', 'completed'), turn('b', 'interrupted', { closed: true })],
    entries: [
      { kind: 'user', id: 'u1', turn: 'a', text: 'Fix the parser, please.', images: [], at: AT },
      { kind: 'thinking', id: 'k1', turn: 'a', text: 'Hidden thoughts', streaming: false, parent: null },
      tool('x1', 'a', { output: 'ok ```quoted``` here', detail: 'npm test' }),
      tool('x2', 'a', { title: 'Edit src/parser.ts', diff: '-a\n+b', parent: null }),
      tool('x3', 'a', { title: 'Inside a helper', parent: 'x1' }),
      { kind: 'text', id: 'm1', turn: 'a', text: 'Done: the parser splits on commas.', streaming: false, parent: null },
      { kind: 'user', id: 'u2', turn: 'b', text: 'And the tests?', images: [], at: AT },
    ],
  };
}

test('a conversation as Markdown: who said what, what was done folded away, nothing only thought, and a turn cut off said so', () => {
  const text = conversationMarkdown(thread(), 'Claude Code', 'sonnet');
  assert.match(text, /^# Fix the parser\n\nClaude Code · sonnet · 2026-11-18 09:30 UTC\n/);
  assert.match(text, /\*\*You\*\*\n\nFix the parser, please\./);
  assert.match(text, /Done: the parser splits on commas\./);
  assert.doesNotMatch(text, /Hidden thoughts/);
  assert.doesNotMatch(text, /Inside a helper/);
  // The output's own backticks do not close its fence early; a diff is fenced as one.
  assert.match(text, /<details><summary>npm test<\/summary>\n\n```\nnpm test\n```\n\n````\nok ```quoted``` here\n````\n\n<\/details>/);
  assert.match(text, /<summary>Edit src\/parser\.ts<\/summary>\n\n```diff\n-a\n\+b\n```/);
  assert.match(text, /And the tests\?\n\n_Cut off when Mozel closed\._\n$/);
});

test('a title becomes a file name without what a file name cannot hold', () => {
  assert.equal(exportFileName('Fix: a/b <c>?', 'md'), 'Fix a b c.md');
  assert.equal(exportFileName('..hidden', 'json'), 'hidden.json');
  assert.equal(exportFileName('\n\t', 'md'), 'Conversation.md');
  assert.equal(exportFileName('x'.repeat(200), 'md').length, 83);
});
