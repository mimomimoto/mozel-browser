// An agent's program on this machine (the line that installs it).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installLine } from '../src/shared/agent-setup.ts';

test('the line that installs an agent Mozel knows by name', () => {
  assert.equal(installLine('claude'), 'npm install -g @anthropic-ai/claude-code');
  assert.equal(installLine('codex'), 'npm install -g @openai/codex');
  assert.equal(installLine('opencode'), 'npm install -g @opencode/cli');
  assert.equal(installLine('nope'), null);
});
