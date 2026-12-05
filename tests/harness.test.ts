// The harness as layers (shared/harness.ts, main/harness.ts; docs/decisions/0010-the-agent-made-visible.md): the files
// Claude Code and Codex are given, read from a home and a project made here, as their documents say they read them; and
// a change asked for in words, proposed by the agent (a stand-in), shown as a diff and written only when it is applied.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HarnessDesk, hooksOf, readHarness, tomlString } from '../src/main/harness.ts';
import { applyEdit, claudeProjectFolder, editDiff, harnessEditFrom, sizeWords } from '../src/shared/harness.ts';

/** Mozel's own AI through its host (`via`, main/mozel-ai.ts `hostAgent`): each ask goes to `answer`, never to a program. */
const hostAsk = (answer: (prompt: string) => unknown) => Promise.resolve({ driver: 'claude' as const, model: null, via: (ask: { prompt: string }) => Promise.resolve(answer(ask.prompt)) });

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function world() {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-harness-')));
  const home = path.join(base, 'home');
  const ws = path.join(base, 'ws');
  const proj = path.join(ws, 'proj');
  mkdirSync(path.join(proj, '.git'), { recursive: true });
  return { base, home, ws, proj };
}

const parts = (map: Awaited<ReturnType<typeof readHarness>>, kind: string) => map.layers.find((layer) => layer.kind === kind)!.parts;

test('Claude Code: memory, instructions from every folder above, skills up to the root, hooks, leaves', async () => {
  const { home, ws, proj } = world();
  write(path.join(home, '.claude', 'CLAUDE.md'), 'user words\n');
  write(path.join(home, '.claude', 'skills', 'lolo', 'SKILL.md'), '---\nname: lolo\n---\n');
  write(path.join(home, '.claude', 'skills', 'synced', 'README'), 'not a skill');
  write(path.join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Read'], deny: ['Bash(rm *)', 'Read(./.env)'] } }));
  write(path.join(ws, 'CLAUDE.md'), 'w'.repeat(5000));
  write(path.join(proj, 'CLAUDE.md'), 'project words\n');
  write(path.join(proj, '.claude', 'rules', 'always.md'), 'always\n');
  write(path.join(proj, '.claude', 'rules', 'scoped.md'), '---\npaths:\n  - src/**\n---\nonly there\n');
  write(path.join(proj, '.claude', 'skills', 'ui-craft', 'SKILL.md'), 'ui\n');
  write(path.join(proj, '.claude', 'agents', 'reviewer.md'), 'review\n');
  write(path.join(proj, '.claude', 'hooks', 'guard.sh'), '#!/bin/sh\n');
  write(
    path.join(proj, '.claude', 'settings.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '"$CLAUDE_PROJECT_DIR"/.claude/hooks/guard.sh' }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'bash .claude/hooks/log-event.sh stop' }] }],
        SessionStart: [{ hooks: [{ type: 'command', command: 'bash .claude/hooks/log-event.sh stop' }] }],
      },
      permissions: { allow: ['Bash(npm test)', 'Bash(git status)'], ask: ['Bash(git push)'] },
    }),
  );
  // MCP servers: the user's and this folder's own in ~/.claude.json (with a secret that is never read out), the project's file.
  write(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { notion: { type: 'http', url: 'https://mcp.example.com', headers: { Authorization: 'Bearer s3cret' } } }, projects: { [proj]: { mcpServers: { local: { type: 'stdio', command: '/usr/local/bin/local-mcp', env: { TOKEN: 's3cret' } } }, disabledMcpjsonServers: ['refused'] } } }));
  write(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { shared: { command: 'npx', args: ['x'] }, refused: { type: 'sse', url: 'https://sse.example.com' } } }));
  const memoryDir = path.join(home, '.claude', 'projects', claudeProjectFolder(proj), 'memory');
  write(path.join(memoryDir, 'MEMORY.md'), '- [a](a.md)\n- [b](b.md)\n');
  write(path.join(memoryDir, 'a.md'), 'a');
  write(path.join(memoryDir, 'b.md'), 'b');

  const map = await readHarness({ threadId: 't1', driver: 'claude', cwd: proj, home, access: 'Asks before it changes anything', door: true, now: 5 });
  assert.equal(map.root, proj);
  assert.equal(map.known, true);
  assert.deepEqual(map.layers.map((layer) => [layer.kind, layer.when, layer.sum]), [
    ['memory', 'always', '24 B'],
    ['instructions', 'start', '4 files · 5 kB'],
    ['skills', 'used', '2 · read when used'],
    ['mcp', 'start', '5 servers'],
    ['hooks', 'event', '2 scripts · 3 events'],
    ['leaves', 'always', '3 allow · 1 ask · 2 refuse'],
  ]);
  // Claude Code's own auto memory only: Mozel keeps no memory of its own.
  assert.deepEqual(parts(map, 'memory').map((one) => [one.name, one.origin]), [['auto memory · 2 notes', 'user']]);
  // The user's first, then each folder from the top down; a rule scoped to paths is read only there, so it is not here.
  assert.deepEqual(parts(map, 'instructions').map((one) => [one.name, one.origin, one.mark]), [
    ['.claude/CLAUDE.md', 'user', null],
    ['ws/CLAUDE.md', 'workspace', 'most'],
    ['proj/CLAUDE.md', 'project', null],
    ['rules/always.md', 'project', null],
  ]);
  assert.deepEqual(parts(map, 'skills').map((one) => [one.name, one.origin]), [['ui-craft', 'project'], ['lolo', 'user']]);
  // Names and kinds only: nothing of a server's headers or env is in the map.
  assert.deepEqual(parts(map, 'mcp').map((one) => [one.name, one.origin, one.mark]), [['Mozel · HTTP', 'app', null], ['notion · HTTP', 'user', null], ['local · local-mcp', 'project', null], ['shared · npx', 'project', null], ['refused · SSE', 'project', 'cut']]);
  assert.equal(JSON.stringify(map).includes('s3cret'), false);
  assert.deepEqual(parts(map, 'hooks').map((one) => [one.name, one.detail.split(' · in ')[0], one.path]), [
    ['guard.sh', 'PreToolUse (Bash)', path.join(proj, '.claude', 'hooks', 'guard.sh')],
    ['log-event.sh', 'Stop, SessionStart', path.join(proj, '.claude', 'settings.json')],
  ]);
  assert.deepEqual(parts(map, 'leaves').map((one) => one.name), ['Asks before it changes anything', 'settings.json · 1 allow · 2 refuse', 'settings.json · 2 allow · 1 ask', 'subagents · 1']);
});

test('Codex: the override first in each folder, the project’s files up to its limit, skills in .agents, its config', async () => {
  const { home, proj } = world();
  const sub = path.join(proj, 'sub');
  write(path.join(home, '.codex', 'AGENTS.md'), 'global\n');
  write(path.join(home, '.codex', 'config.toml'), 'approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n[features]\nmemories = true\n[mcp_servers.docs]\nurl = "https://docs.example.com/mcp"\n[mcp_servers."local-tool"]\ncommand = "/opt/bin/tool"\n[mcp_servers."local-tool".env]\nKEY = "s3cret"\n');
  write(path.join(home, '.codex', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/opt/guard.sh' }] }] } }));
  write(path.join(proj, 'AGENTS.md'), 'p'.repeat(40_000));
  write(path.join(proj, 'AGENTS.override.md'), '');
  write(path.join(sub, 'AGENTS.md'), 'plain\n');
  write(path.join(sub, 'AGENTS.override.md'), 'override\n');
  write(path.join(proj, '.agents', 'skills', 'deploy', 'SKILL.md'), 'deploy\n');
  write(path.join(proj, '.claude', 'skills', 'not-codex', 'SKILL.md'), 'no\n');
  const map = await readHarness({ threadId: 't2', driver: 'codex', cwd: sub, home, access: 'Works in its folder' });
  // An empty override does not count; past 32 KiB together, the next file is not read.
  assert.deepEqual(parts(map, 'instructions').map((one) => [one.name, one.origin, one.mark]), [
    ['.codex/AGENTS.md', 'user', null],
    ['proj/AGENTS.md', 'project', 'most'],
    ['sub/AGENTS.override.md', 'project', 'cut'],
  ]);
  assert.deepEqual(parts(map, 'skills').map((one) => one.name), ['deploy']);
  assert.deepEqual(parts(map, 'hooks').map((one) => [one.name, one.detail.split(' · in ')[0]]), [['guard.sh', 'PreToolUse (Bash)']]);
  assert.deepEqual(parts(map, 'leaves').map((one) => one.name), ['Works in its folder', 'config.toml · on-request · workspace-write']);
  assert.deepEqual(parts(map, 'mcp').map((one) => one.name), ['docs · HTTP', 'local-tool · tool']);
  assert.deepEqual(parts(map, 'memory'), []);
});

test('an agent whose files Mozel does not read: only what Mozel gives it', async () => {
  const { home, proj } = world();
  const map = await readHarness({ threadId: 't3', driver: 'acp', cwd: proj, home, access: 'Asks' });
  assert.equal(map.known, false);
  assert.deepEqual(map.layers.map((layer) => layer.kind), ['memory', 'leaves']);
});

test('the pieces: a project folder’s name, sizes, hooks, TOML, edits and their diff', () => {
  assert.equal(claudeProjectFolder('/Users/x/my_work/apps/mozel'), '-Users-x-my-work-apps-mozel');
  assert.deepEqual([sizeWords(812), sizeWords(71_400), sizeWords(1_250_000)], ['812 B', '71 kB', '1.3 MB']);
  assert.deepEqual(hooksOf({ hooks: { PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: '~/bin/fmt.py --quiet' }] }] } }, '/p', '/h'), [{ command: '~/bin/fmt.py --quiet', script: 'fmt.py', file: '/h/bin/fmt.py', events: ['PostToolUse'] }]);
  assert.equal(tomlString('model = "x"\n[a]\napproval_policy = "never"\n', 'approval_policy'), null);
  assert.equal(applyEdit('a\nb\n', { find: 'b', replace: 'c' }), 'a\nc\n');
  assert.equal(applyEdit('a', { find: '', replace: 'z\n' }), 'a\nz\n');
  assert.deepEqual(applyEdit('b b', { find: 'b', replace: 'c' }), { problem: 'The text to change is in the file more than once.' });
  assert.deepEqual(applyEdit('a', { find: 'q', replace: 'c' }), { problem: 'The text to change is not in the file (it may have changed since).' });
  assert.equal(editDiff('f', 'one\ntwo\nthree\nfour\n', 'one\ntwo\n2b\nthree\nfour\n', 1), '--- f\n+++ f\n@@ -2,2 +2,3 @@\n two\n+2b\n three');
  // A long line around the change is cut; the change is not.
  const long = 'x'.repeat(500);
  assert.equal(editDiff('f', `${long}\n`, `${long}\n${long}\n`, 1), `--- f\n+++ f\n@@ -1,2 +1,3 @@\n ${'x'.repeat(160)}…\n+${long}\n `);
  assert.equal(harnessEditFrom({ file: '/x', find: 'a', replace: 'b', why: 'w' }, new Set(['/y'])), 'The agent proposed a file that is not one of the harness’s.');
});

test('words become one proposed edit; it is written only when applied, and only onto the file it was made for', async () => {
  const { home, proj } = world();
  const file = path.join(proj, 'CLAUDE.md');
  write(file, '# Build loop\n- Typecheck.\n');
  let asked = '';
  const desk = new HarnessDesk({
    home,
    map: (threadId) => readHarness({ threadId, driver: 'claude', cwd: proj, home, access: 'Asks' }),
    program: () =>
      hostAsk((prompt) => {
        asked = prompt;
        return { file, find: '- Typecheck.\n', replace: '- Typecheck.\n- Run `npm test` before every commit.\n', why: 'Tests run before each commit.' };
      }),
  });
  const proposal = await desk.propose('t1', 'Run the tests before each commit');
  assert.match(asked, /Run the tests before each commit/);
  assert.match(asked, new RegExp(`=== ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(instructions: proj/CLAUDE.md\\) ===`));
  assert.match(proposal.diff, /^\+- Run `npm test` before every commit\.$/m);
  assert.equal(readFileSync(file, 'utf8'), '# Build loop\n- Typecheck.\n');
  // Changed meanwhile: refused.
  write(file, '# Build loop\n- Typecheck.\n- Lint.\n');
  await assert.rejects(desk.apply('t1', proposal.id), /changed since the proposal/);
  write(file, '# Build loop\n- Typecheck.\n');
  await assert.rejects(desk.apply('t2', proposal.id), /no longer here/);
  assert.deepEqual(await desk.apply('t1', proposal.id), { file });
  assert.equal(readFileSync(file, 'utf8'), '# Build loop\n- Typecheck.\n- Run `npm test` before every commit.\n');
  await assert.rejects(desk.apply('t1', proposal.id), /no longer here/);
});

test('contradictions: only what the agent quotes exactly from the files is kept, and the check reads the instruction files', async () => {
  const { conflictsFrom } = await import('../src/shared/harness.ts');
  const texts = new Map([['/a/CLAUDE.md', '- Always answer in English.\n'], ['/b/CLAUDE.md', '- Never answer in English.\n']]);
  const one = { fileA: '/a/CLAUDE.md', quoteA: 'Always answer in English.', fileB: '/b/CLAUDE.md', quoteB: 'Never answer in English.', why: 'They cannot both hold.' };
  assert.deepEqual(conflictsFrom({ conflicts: [one, { ...one, quoteB: 'Words the file never said' }, { ...one, fileA: '/elsewhere' }, 'nope'] }, texts), [one]);
  assert.equal(conflictsFrom({ list: [] }, texts), 'The agent gave no list in its shape.');
  const { home, proj } = world();
  write(path.join(home, '.claude', 'CLAUDE.md'), '- Always answer in English.\n');
  write(path.join(proj, 'CLAUDE.md'), '- Never answer in English.\n');
  let asked = '';
  const desk = new HarnessDesk({
    home,
    map: (threadId) => readHarness({ threadId, driver: 'claude', cwd: proj, home, access: 'Asks' }),
    program: () =>
      hostAsk((prompt) => {
        asked = prompt;
        return { conflicts: [{ fileA: path.join(home, '.claude', 'CLAUDE.md'), quoteA: 'Always answer in English.', fileB: path.join(proj, 'CLAUDE.md'), quoteB: 'Never answer in English.', why: 'One forbids what the other asks.' }] };
      }),
  });
  assert.deepEqual((await desk.audit('t1')).map((found) => [path.basename(path.dirname(found.fileA)), found.quoteB]), [['.claude', 'Never answer in English.']]);
  assert.match(asked, /^Read the instruction files below/);
});

test('what the harness puts into the window at start: estimated from the text that is read, and the program’s own report beside it', async () => {
  const { estimateTokens, startTokens, tokenWords } = await import('../src/shared/harness.ts');
  // Four characters of Latin text a token, a Japanese character one.
  assert.equal(estimateTokens('a'.repeat(400)), 100);
  assert.equal(estimateTokens('日本語で答える'), 7);
  assert.deepEqual([640, 2_400, 2_000, 18_400].map(tokenWords), ['640', '2.4k', '2k', '18k']);
  const { home, proj } = world();
  write(path.join(proj, 'CLAUDE.md'), 'x'.repeat(4_000));
  // A skill's body is read when it is used; at start only its frontmatter.
  write(path.join(proj, '.claude', 'skills', 'big', 'SKILL.md'), `---\nname: big\ndescription: ${'d'.repeat(68)}\n---\n${'b'.repeat(40_000)}\n`);
  // The memory's index is read up to its 200th line.
  write(path.join(home, '.claude', 'projects', claudeProjectFolder(proj), 'memory', 'MEMORY.md'), Array.from({ length: 300 }, () => 'm'.repeat(19)).join('\n'));
  const map = await readHarness({ threadId: 't1', driver: 'claude', cwd: proj, home, access: 'Asks', context: { used: 46_000, window: 200_000 } });
  assert.deepEqual(parts(map, 'instructions').map((one) => one.tokens), [1_000]);
  assert.deepEqual(parts(map, 'skills').map((one) => one.tokens), [Math.round('name: big\ndescription: '.length / 4 + 68 / 4)]);
  assert.deepEqual(parts(map, 'memory').map((one) => one.tokens), [Math.round((200 * 20 - 1) / 4)]);
  assert.equal(parts(map, 'hooks').every((one) => one.tokens === undefined), true);
  assert.equal(startTokens(map), 1_000 + 23 + 1_000);
  assert.deepEqual(map.context, { used: 46_000, window: 200_000 });
});

test('JSON with comments and trailing commas is read as JSON; strings keep what looks like a comment', async () => {
  const { parseJsonc } = await import('../src/shared/harness.ts');
  assert.deepEqual(parseJsonc('{\n  // a note\n  "url": "https://x.example/a//b", /* block */ "list": [1, 2,],\n}'), { url: 'https://x.example/a//b', list: [1, 2] });
  assert.deepEqual(parseJsonc('{"q": "a \\" // b"}'), { q: 'a " // b' });
  assert.equal(parseJsonc('{ broken'), null);
});

test('the Gemini CLI’s harness: GEMINI.md up to the repository’s root and below, the configured name, skills by precedence, hooks, MCP servers, policies', async () => {
  const { home, proj } = world();
  const sub = path.join(proj, 'packages', 'web');
  mkdirSync(sub, { recursive: true });
  write(path.join(home, '.gemini', 'GEMINI.md'), '- Answer in English.\n');
  write(path.join(proj, 'GEMINI.md'), '# Build\n');
  write(path.join(proj, 'CONTEXT.md'), '# Context\n');
  write(path.join(sub, 'GEMINI.md'), '# Web\n');
  write(path.join(proj, 'node_modules', 'x', 'GEMINI.md'), 'never read\n');
  // The project's settings name the context files; a comment is allowed in them.
  write(path.join(proj, '.gemini', 'settings.json'), `{\n  // the project's own\n  "context": { "fileName": ["CONTEXT.md", "GEMINI.md"] },\n  "mcpServers": { "docs": { "httpUrl": "https://docs.example/mcp", "headers": { "Authorization": "Bearer s3cret" } }, "old": { "url": "https://sse.example" } },\n  "hooks": { "BeforeTool": [{ "matcher": "write_file|replace", "hooks": [{ "type": "command", "command": "$GEMINI_PROJECT_DIR/.gemini/hooks/security.sh" }] }] },\n}`);
  write(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { local: { command: '/opt/bin/local-mcp', env: { KEY: 's3cret' } } } }));
  write(path.join(proj, '.agents', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Reviews.\n---\n');
  write(path.join(proj, '.gemini', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Shadowed.\n---\n');
  write(path.join(home, '.gemini', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Deploys.\n---\n');
  mkdirSync(path.join(home, '.gemini', 'extensions', 'conductor'), { recursive: true });
  write(path.join(home, '.gemini', 'policies', 'mine.toml'), '[[rule]]\ntoolName = "run_shell_command"\ndecision = "ask_user"\n\n[[rule]]\ntoolName = "read_file"\ndecision = "allow"\n');
  const map = await readHarness({ threadId: 't1', driver: 'acp', program: 'gemini', cwd: proj, home, access: 'Asks' });
  assert.equal(map.known, true);
  // Asked once, through the host of Mozel’s own AI (main/agent/once.ts).
  assert.equal(map.canAsk, true);
  assert.deepEqual(parts(map, 'instructions').map((one) => [one.name, one.origin]), [['.gemini/CONTEXT.md', 'user'], ['.gemini/GEMINI.md', 'user'], ['proj/CONTEXT.md', 'project'], ['proj/GEMINI.md', 'project'], ['web/GEMINI.md', 'project']].filter(([name]) => name !== '.gemini/CONTEXT.md'));
  assert.deepEqual(parts(map, 'skills').map((one) => [one.name, one.path?.includes('.agents') ?? false]), [['review', true], ['deploy', false], ['extensions · 1', false]]);
  assert.deepEqual(parts(map, 'hooks').map((one) => [one.name, one.events]), [['security.sh', ['BeforeTool (write_file|replace)']]]);
  assert.equal(parts(map, 'hooks')[0]!.path, path.join(proj, '.gemini', 'settings.json'));
  assert.deepEqual(parts(map, 'mcp').map((one) => one.name), ['local · local-mcp', 'docs · HTTP', 'old · SSE']);
  assert.deepEqual(parts(map, 'leaves').map((one) => one.name), ['Asks', 'mine.toml · 1 allow · 1 ask · 0 refuse']);
  assert.equal(JSON.stringify(map).includes('s3cret'), false);
});

test('OpenCode’s harness: AGENTS.md (or CLAUDE.md in its place) toward home, configured instructions, skills, plugins, MCP servers, permissions', async () => {
  const { home, proj } = world();
  const sub = path.join(proj, 'packages', 'web');
  mkdirSync(sub, { recursive: true });
  // Without a global AGENTS.md of its own, Claude Code's is read.
  write(path.join(home, '.claude', 'CLAUDE.md'), '- Global.\n');
  write(path.join(proj, 'CLAUDE.md'), '# Root\n');
  write(path.join(sub, 'AGENTS.md'), '# Web\n');
  write(path.join(sub, 'CLAUDE.md'), '# Not read: AGENTS.md wins\n');
  write(path.join(proj, 'docs', 'guidelines', 'style.md'), '# Style\n');
  write(path.join(proj, 'docs', 'guidelines', 'naming.md'), '# Naming\n');
  write(path.join(proj, 'opencode.jsonc'), `{\n  "$schema": "https://opencode.ai/config.json",\n  // instructions beside AGENTS.md\n  "instructions": ["docs/guidelines/*.md", "https://example.com/instructions.md",],\n  "mcp": { "servers": { "local": { "type": "local", "command": ["npx", "-y", "example-mcp"], "environment": { "KEY": "s3cret" } }, "off": { "type": "remote", "url": "https://x.example", "enabled": false } } },\n  "permissions": [{ "action": "shell", "resource": "*", "effect": "ask" }, { "action": "shell", "resource": "git status *", "effect": "allow" }, { "action": "shell", "resource": "git push *", "effect": "deny" }],\n}`);
  write(path.join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ mcp: { remote: { type: 'remote', url: 'https://r.example', headers: { Authorization: 'Bearer s3cret' } } }, permission: { edit: 'ask', bash: { '*': 'ask', 'git status': 'allow' } } }));
  write(path.join(proj, '.opencode', 'skills', 'release', 'SKILL.md'), '---\nname: release\ndescription: Releases.\n---\n');
  write(path.join(proj, '.claude', 'skills', 'release', 'SKILL.md'), '---\nname: release\ndescription: Shadowed.\n---\n');
  write(path.join(home, '.agents', 'skills', 'notes', 'SKILL.md'), '---\nname: notes\ndescription: Notes.\n---\n');
  write(path.join(proj, '.opencode', 'plugins', 'notify.ts'), 'export default {}\n');
  write(path.join(proj, '.opencode', 'agents', 'review.md'), '---\ndescription: Reviews\n---\n');
  const map = await readHarness({ threadId: 't1', driver: 'acp', program: 'opencode', cwd: sub, home, access: 'Asks' });
  assert.equal(map.known, true);
  // Asked once, through the host of Mozel’s own AI (main/agent/once.ts).
  assert.equal(map.canAsk, true);
  assert.deepEqual(parts(map, 'instructions').map((one) => one.name), ['.claude/CLAUDE.md', 'web/AGENTS.md', 'proj/CLAUDE.md', 'guidelines/naming.md', 'guidelines/style.md', 'example.com/instructions.md']);
  assert.deepEqual(parts(map, 'skills').map((one) => [one.name, one.path?.includes('.opencode') ?? false]), [['release', true], ['notes', false]]);
  assert.deepEqual(parts(map, 'hooks').map((one) => one.name), ['notify.ts · plugin']);
  assert.deepEqual(parts(map, 'mcp').map((one) => [one.name, one.mark]), [['remote · HTTP', null], ['local · npx', null], ['off · HTTP', 'cut']]);
  assert.deepEqual(parts(map, 'leaves').map((one) => one.name), ['Asks', 'opencode.json · 1 allow · 2 ask · 0 refuse', 'opencode.jsonc · 1 allow · 1 ask · 1 refuse', 'subagents · 1']);
  assert.equal(JSON.stringify(map).includes('s3cret'), false);
});

test('an ACP agent Mozel does not know the files of shows only what Mozel gives it', async () => {
  const { home, proj } = world();
  const map = await readHarness({ threadId: 't1', driver: 'acp', program: 'goose', cwd: proj, home, access: 'Asks' });
  assert.equal(map.known, false);
  assert.equal(map.canAsk, false);
  assert.deepEqual(map.layers.map((layer) => layer.kind), ['memory', 'leaves']);
});

test('an answer’s JSON is found whole, in a fenced block, or between its outer braces', async () => {
  const { jsonIn } = await import('../src/main/agent/once.ts');
  assert.deepEqual(jsonIn('{"a":1}'), { a: 1 });
  assert.deepEqual(jsonIn('Here it is:\n\n```json\n{"a":2}\n```\n'), { a: 2 });
  assert.deepEqual(jsonIn('Sure. {"a":3} Done.'), { a: 3 });
  assert.equal(jsonIn('no object here'), undefined);
});

test('a settings change says what it lets the agent do that it could not before; one that breaks the file is refused', async () => {
  const { settingsWidens, settingsProblem } = await import('../src/shared/harness.ts');
  const before = JSON.stringify({ permissions: { allow: ['Bash(npm test)'], deny: ['Read(./.env)'], ask: ['Bash(git push *)'] } });
  const after = JSON.stringify({
    permissions: { allow: ['Bash(npm test)', 'Bash(git status)'], deny: [], ask: [], defaultMode: 'acceptEdits', additionalDirectories: ['../shared'] },
    hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'npm run lint' }] }] },
    mcpServers: { docs: { url: 'https://docs.example', trust: true } },
  });
  assert.deepEqual(settingsWidens('/p/.claude/settings.json', before, after), [
    'Allowed without asking: Bash(git status)',
    'No longer refused: Read(./.env)',
    'No longer asked about: Bash(git push *)',
    'May work in another folder: ../shared',
    'Its default mode becomes “acceptEdits”',
    'Runs on its events: npm run lint',
    'A new MCP server: docs',
    'Its tools run without asking: docs',
  ]);
  // Narrowing says nothing.
  assert.deepEqual(settingsWidens('/p/.claude/settings.json', after, before), []);
  // Codex's TOML, OpenCode's rules.
  assert.deepEqual(settingsWidens('/h/.codex/config.toml', 'approval_policy = "on-request"\n', 'approval_policy = "never"\n[mcp_servers.docs]\nurl = "x"\n'), ['approval_policy becomes “never” (was “on-request”)', 'A new MCP server: docs']);
  assert.deepEqual(
    settingsWidens('/p/opencode.json', JSON.stringify({ permissions: [{ action: 'shell', resource: '*', effect: 'ask' }, { action: 'shell', resource: 'git push *', effect: 'deny' }] }), JSON.stringify({ permissions: [{ action: 'shell', resource: '*', effect: 'allow' }] })),
    ['Allowed without asking: shell *', 'No longer refused: shell git push *'],
  );
  assert.match(settingsProblem('/p/.claude/settings.json', '{"permissions": {') ?? '', /no longer valid JSON/);
  assert.equal(settingsProblem('/p/opencode.json', '{ // a note\n "a": 1, }'), null);
  assert.equal(settingsProblem('/h/.codex/config.toml', 'anything'), null);
});

test('a change to the settings is proposed with what it allows, and a project without a settings file gets one on Apply', async () => {
  const { home, proj } = world();
  write(path.join(proj, 'CLAUDE.md'), '# Rules\n');
  const file = path.join(proj, '.claude', 'settings.json');
  let listed = '';
  const desk = new HarnessDesk({
    home,
    map: (threadId) => readHarness({ threadId, driver: 'claude', cwd: proj, home, access: 'Asks' }),
    program: () =>
      hostAsk((prompt) => {
        listed = prompt;
        return { file, find: '', replace: '{\n  "permissions": { "allow": ["Bash(npm test)"] }\n}\n', why: 'Lets the tests run without asking.' };
      }),
  });
  const proposal = await desk.propose('t1', 'Let it run the tests without asking.');
  // The file was offered although it is not there yet: empty, as its own block.
  assert.ok(listed.includes(`=== ${file} (settings: .claude/settings.json) ===\n`));
  assert.deepEqual(proposal.widens, ['Allowed without asking: Bash(npm test)']);
  await desk.apply('t1', proposal.id);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { permissions: { allow: ['Bash(npm test)'] } });
  // A change that leaves the file broken is not offered.
  const broken = new HarnessDesk({
    home,
    map: (threadId) => readHarness({ threadId, driver: 'claude', cwd: proj, home, access: 'Asks' }),
    program: () => hostAsk(() => ({ file, find: '}\n}', replace: '}', why: 'Breaks it.' })),
  });
  await assert.rejects(broken.propose('t1', 'Break it.'), /no longer valid JSON/);
});
