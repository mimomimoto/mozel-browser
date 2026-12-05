// What a host's conversation runs on, in words for its row (shared/host-words.ts): the ids T3 and Orca give,
// shortened as the user reads them; an id nobody knows shown as it is.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentWords, modelWords, runsOnWords } from '../src/shared/host-words.ts';

test('the agent’s program by its instance id', () => {
  assert.equal(agentWords('claudeAgent'), 'Claude');
  assert.equal(agentWords('claude'), 'Claude');
  assert.equal(agentWords('claude-code'), 'Claude');
  assert.equal(agentWords('codex'), 'Codex');
  assert.equal(agentWords('codexAgent'), 'Codex');
  assert.equal(agentWords('gemini'), 'Gemini');
  assert.equal(agentWords('opencode'), 'OpenCode');
  assert.equal(agentWords('cursor'), 'Cursor');
  assert.equal(agentWords('amp'), 'Amp');
  // Not known here: as it is, with a capital; nothing is hidden.
  assert.equal(agentWords('kiro'), 'Kiro');
  assert.equal(agentWords('Claude Code'), 'Claude');
  assert.equal(agentWords(''), '');
  assert.equal(agentWords('  '), '');
});

test('a model by its short name: the maker’s prefix, a date and a path go; two numbers are one version', () => {
  assert.equal(modelWords('claude-haiku-5-5', 'Claude'), 'Haiku 5.5');
  assert.equal(modelWords('claude-haiku-5-5'), 'Haiku 5.5');
  assert.equal(modelWords('claude-sonnet-5', 'Claude'), 'Sonnet 5');
  assert.equal(modelWords('claude-opus-5-5-20261101', 'Claude'), 'Opus 5.5');
  assert.equal(modelWords('anthropic/claude-opus-5-5-20261101', 'OpenCode'), 'Opus 5.5');
  assert.equal(modelWords('claude-3-5-haiku-latest'), '3.5 Haiku');
  assert.equal(modelWords('gpt-5.5-codex', 'Codex'), 'GPT-5.5 Codex');
  assert.equal(modelWords('gpt-5.5', 'Codex'), 'GPT-5.5');
  assert.equal(modelWords('gpt-5-5-codex'), 'GPT-5.5 Codex');
  assert.equal(modelWords('o4-mini', 'Codex'), 'o4 Mini');
  // Gemini's own name is the agent's already: "Gemini · 3 Pro", not "Gemini · Gemini 3 Pro".
  assert.equal(modelWords('gemini-3-pro', 'Gemini'), '3 Pro');
  assert.equal(modelWords('gemini-3-pro'), '3 Pro');
  assert.equal(modelWords('google/gemini-3-flash', 'Gemini'), '3 Flash');
  assert.equal(modelWords('kimi-k3', 'OpenCode'), 'Kimi K3');
  assert.equal(modelWords(null), '');
  assert.equal(modelWords(undefined), '');
  assert.equal(modelWords(''), '');
});

test('the one line a row says', () => {
  assert.equal(runsOnWords({ agent: 'claudeAgent', model: 'claude-haiku-5-5' }), 'Claude · Haiku 5.5');
  assert.equal(runsOnWords({ agent: 'codex', model: 'gpt-5.5-codex' }), 'Codex · GPT-5.5 Codex');
  assert.equal(runsOnWords({ agent: 'claudeAgent', model: null }), 'Claude', 'the agent alone where the host named no model');
  assert.equal(runsOnWords({ agent: '', model: 'claude-haiku-5-5' }), 'Haiku 5.5');
  assert.equal(runsOnWords(null), '');
  assert.equal(runsOnWords(undefined), '');
});
