import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePromptLink, promptLink, repoOf, stripHidden } from '../src/shared/prompt-link.ts';

// Built from their codes: a character that cannot be seen is never typed into a file.
const ZERO_WIDTH = String.fromCharCode(0x200b);
const TAG_A = String.fromCodePoint(0xe0041);

test('a prompt link is read: its words (what cannot be seen taken out and said), its repository, agent and model', () => {
  const link = parsePromptLink(`mozel-prompt:new?prompt=${encodeURIComponent(`Fix the build${ZERO_WIDTH} now${TAG_A}`)}&repo=https://github.com/Acme/Atlas.git&provider=codex&model=gpt-5.5`);
  assert.deepEqual(link, { prompt: 'Fix the build now', repo: 'acme/atlas', agent: 'codex', model: 'gpt-5.5', hidden: true });
  assert.equal(parsePromptLink('mozel-prompt://new?prompt=Hello&agent=Claude%20Code')?.agent, 'Claude Code');
  assert.equal(parsePromptLink('mozel-prompt:new?prompt=Hello')?.hidden, false);
  // No words, another path, another scheme: no link.
  assert.equal(parsePromptLink('mozel-prompt:new?prompt=%20'), null);
  assert.equal(parsePromptLink('mozel-prompt:run?prompt=rm'), null);
  assert.equal(parsePromptLink('https://app.t3.codes/new?prompt=Hi'), null);
  assert.deepEqual(['acme/atlas', 'git@github.com:acme/atlas.git', 'https://github.com/acme/atlas', 'nope'].map(repoOf), ['acme/atlas', 'acme/atlas', 'acme/atlas', null]);
  assert.deepEqual(stripHidden(`a${ZERO_WIDTH}b`), { text: 'ab', hidden: true });
});

test('a prompt link made from a message opens the same words again', () => {
  const words = 'Rename the routes & keep the old ones as redirects\n(see #12)';
  const made = promptLink({ prompt: words, agent: 'claude', model: 'opus' });
  assert.match(made, /^mozel-prompt:new\?prompt=/);
  assert.deepEqual(parsePromptLink(made), { prompt: words, repo: null, agent: 'claude', model: 'opus', hidden: false });
});
