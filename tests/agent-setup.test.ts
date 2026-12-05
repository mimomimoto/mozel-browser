// An agent's program on this machine (its version, where it came from, the lines that install and update it). The
// Agent Client Protocol's agent list was removed with Settings' agents: its tests are in archive/tests/agent-setup.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installLine, installSource, updateLine, versionFrom } from '../src/shared/agent-setup.ts';

test('a version is read from what each program really prints', () => {
  // The first four are what the programs on a Mac print for --version.
  assert.equal(versionFrom('2.1.319 (Claude Code)'), '2.1.319');
  assert.equal(versionFrom('codex-cli 0.169.0'), '0.169.0');
  assert.equal(versionFrom('opencode v2.3.0'), '2.3.0');
  assert.equal(versionFrom('0.68.0\n'), '0.68.0');
  assert.equal(versionFrom('goose 1.60.1-beta.2'), '1.60.1-beta.2');
  assert.equal(versionFrom('tool 3.4'), '3.4');
  assert.equal(versionFrom(''), null);
  assert.equal(versionFrom('zsh: command not found: goose'), null);
  // A whole number is no version, and neither is an address.
  assert.equal(versionFrom('v10'), null);
  assert.equal(versionFrom('127.0.0.1 is not a version'), null);
});

test('where a program came from is read from where it really lies', () => {
  assert.deepEqual(installSource('/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe'), { kind: 'npm', pkg: '@anthropic-ai/claude-code' });
  assert.deepEqual(installSource('/usr/local/lib/node_modules/opencode-ai/bin/opencode'), { kind: 'npm', pkg: 'opencode-ai' });
  assert.deepEqual(installSource('C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'), { kind: 'npm', pkg: '@openai/codex' });
  assert.deepEqual(installSource('/opt/homebrew/Cellar/codex/0.169.0/bin/codex'), { kind: 'brew', name: 'codex' });
  assert.deepEqual(installSource('/opt/homebrew/Caskroom/claude-code/2.1.0/claude'), { kind: 'cask', name: 'claude-code' });
  assert.deepEqual(installSource('/Users/me/.local/bin/claude'), { kind: 'unknown' });
  // A package of one project is not the machine's: updating it for the whole machine would be the wrong act.
  assert.deepEqual(installSource('/Users/me/work/app/node_modules/pkg/bin/x'), { kind: 'unknown' });
  assert.deepEqual(installSource('/Users/me/work/app/node_modules/.bin/thing'), { kind: 'unknown' });
});

test('the line that updates is the program’s own word where Mozel knows one, else the installer’s', () => {
  assert.equal(updateLine('/opt/homebrew/bin/claude', 'claude', { kind: 'npm', pkg: '@anthropic-ai/claude-code' }), '/opt/homebrew/bin/claude update');
  assert.equal(updateLine('/opt/homebrew/bin/codex', 'codex', { kind: 'unknown' }), '/opt/homebrew/bin/codex update');
  // A path with a blank in it is one word for the shell.
  assert.equal(updateLine('/Users/me/my tools/opencode', 'opencode', { kind: 'unknown' }), "'/Users/me/my tools/opencode' upgrade");
  assert.equal(updateLine('/opt/homebrew/bin/gemini', null, { kind: 'npm', pkg: '@google/gemini-cli' }), 'npm install -g @google/gemini-cli@latest');
  assert.equal(updateLine('/opt/homebrew/bin/goose', null, { kind: 'brew', name: 'block-goose-cli' }), 'brew upgrade block-goose-cli');
  assert.equal(updateLine('/x/y', null, { kind: 'cask', name: 'some-agent' }), 'brew upgrade --cask some-agent');
  assert.equal(updateLine('/x/y', null, { kind: 'unknown' }), null);
  assert.equal(installLine('claude'), 'npm install -g @anthropic-ai/claude-code');
  assert.equal(installLine('codex'), 'npm install -g @openai/codex');
  assert.equal(installLine('opencode'), 'npm install -g @opencode/cli');
  assert.equal(installLine('nope'), null);
});
