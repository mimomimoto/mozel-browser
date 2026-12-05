// shared/ai-cli.ts: which foreground command lines are an AI at the other end of a terminal.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiInForeground, aiNames, programName, stableTitle } from '../src/shared/ai-cli.ts';

test('the program of a command line is its first word that is not a launcher, a flag or a number', () => {
  assert.equal(programName('claude'), 'claude');
  assert.equal(programName('claude --resume'), 'claude');
  assert.equal(programName('node /Users/me/.nvm/versions/node/v22.3.0/bin/claude --dangerously-skip-permissions'), 'claude');
  assert.equal(programName('node --max-old-space-size 4096 /opt/bin/codex'), 'codex');
  assert.equal(programName('npm exec @openai/codex'), 'codex');
  assert.equal(programName('/opt/homebrew/Cellar/python@3.12/bin/python3.12 /opt/homebrew/bin/aider --model x'), 'aider');
  assert.equal(programName('python3 -m aider'), 'aider');
  assert.equal(programName('env FOO=1 uv run aider'), 'aider');
  assert.equal(programName('node /tmp/e2e/fake-agent.mjs'), 'fake-agent');
  assert.equal(programName('vim claude.md'), 'vim');
  assert.equal(programName('npm run dev'), 'dev');
  assert.equal(programName(''), null);
  assert.equal(programName('node'), null);
});

test('commands given add their programs to the known names', () => {
  const names = aiNames(['', 'claude', 'mytool --fast', 'node /opt/agents/helper.mjs']);
  assert.ok(names.has('claude'));
  assert.ok(names.has('codex'));
  assert.ok(names.has('mytool'));
  assert.ok(names.has('helper'));
  assert.ok(!names.has('vim'));
});

test('a terminal is the login shell: claude or codex typed into it by hand is known by the program, with no preset', () => {
  // What main gives the terminals now: the built-in names alone, no command of a preset's.
  const names = aiNames([]);
  for (const typed of ['claude', 'claude --resume', 'codex', 'codex --full-auto', 'node /Users/me/.local/bin/claude', 'npm exec @openai/codex', 'gemini', 'opencode']) {
    assert.equal(aiInForeground(typed, names, false, ''), programName(typed), typed);
  }
  // Back at the prompt, or another program: not an agent's.
  for (const typed of ['', 'vim notes.md', 'npm run dev', 'python3 -m http.server']) assert.equal(aiInForeground(typed, names, false, ''), null, typed);
});

test('who holds the terminal', () => {
  const names = aiNames([]);
  // The shell waits at its prompt: nobody, also in a session that was started as an agent.
  assert.equal(aiInForeground('', names, false, ''), null);
  assert.equal(aiInForeground('', names, true, 'claude'), null);
  // A known CLI, typed into a plain shell or started from a preset.
  assert.equal(aiInForeground('node /opt/bin/claude', names, false, ''), 'claude');
  assert.equal(aiInForeground('codex --full-auto', names, true, 'codex --full-auto'), 'codex');
  // Any other program in a plain shell is not an AI; in an agent session it is the agent.
  assert.equal(aiInForeground('vim notes.md', names, false, ''), null);
  assert.equal(aiInForeground('npm run dev', names, false, ''), null);
  assert.equal(aiInForeground('node /tmp/e2e/fake-agent.mjs', names, true, 'node /tmp/e2e/fake-agent.mjs'), 'fake-agent');
  // The foreground cannot be told (Windows): an agent session is taken at its word, a shell is not.
  assert.equal(aiInForeground(null, names, true, 'claude --resume'), 'claude');
  assert.equal(aiInForeground(null, names, false, ''), null);
});

test('a title loses what programs animate in front of it', () => {
  // Claude Code: a mark while it waits, a spinner while it works.
  assert.equal(stableTitle('✳ Claude Code'), 'Claude Code');
  assert.equal(stableTitle('⠂ Pong reply'), 'Pong reply');
  assert.equal(stableTitle('⠐ Pong reply'), 'Pong reply');
  // Codex: a mark that blinks while it waits for an approval.
  assert.equal(stableTitle('[ ! ] Action Required | Reply with pong | codex-probe'), 'Action Required | Reply with pong | codex-probe');
  assert.equal(stableTitle('[ . ] Action Required | Reply with pong | codex-probe'), 'Action Required | Reply with pong | codex-probe');
  // Ordinary titles stay as they are.
  assert.equal(stableTitle('zsh'), 'zsh');
  assert.equal(stableTitle('~/code/mozel'), '~/code/mozel');
  assert.equal(stableTitle('$ npm run dev'), '$ npm run dev');
  assert.equal(stableTitle('[main] mozel'), '[main] mozel');
  assert.equal(stableTitle('vim README.md'), 'vim README.md');
  // Nothing but decoration: kept, rather than an empty name.
  assert.equal(stableTitle('✳'), '✳');
});
