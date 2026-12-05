// A project's skills and MCP servers (shared/skills-mcp.ts, main/skills-mcp.ts):
// each provider's file read without the values of variables, an entry written in each provider's own syntax with
// references to the environment, a change shown before it is written, refused when a file changed meanwhile, and undone
// with nothing deleted.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { mcpFrom, mcpFromToml, sameServer, serverInProject, withMcp, withoutMcp, type KitServer, type McpEntry } from '../src/shared/skills-mcp.ts';
import { SkillsMcp } from '../src/main/skills-mcp.ts';

const SECRET = 'fixture-1234';

test('a server is read without the values of its variables or headers', () => {
  const claude = mcpFrom('claude', JSON.stringify({ mcpServers: { docs: { command: 'npx', args: ['-y', 'docs-mcp'], env: { DOCS_TOKEN: SECRET } }, web: { type: 'http', url: 'https://x.test/mcp', headers: { Authorization: `Bearer ${SECRET}` } } } }));
  assert.deepEqual(claude[0], { name: 'docs', transport: 'stdio', command: 'npx', args: ['-y', 'docs-mcp'], envKeys: ['DOCS_TOKEN'], headerKeys: [] });
  assert.deepEqual(claude[1], { name: 'web', transport: 'http', url: 'https://x.test/mcp', envKeys: [], headerKeys: ['Authorization'] });
  assert.ok(!JSON.stringify(claude).includes(SECRET));
  const codex = mcpFromToml(`model = "x"\n\n[mcp_servers.docs]\ncommand = "npx"\nargs = ["-y", "docs-mcp"]\n\n[mcp_servers.docs.env]\nDOCS_TOKEN = "${SECRET}"\n\n[mcp_servers.web]\nurl = "https://x.test/mcp"\nhttp_headers = { "Authorization" = "Bearer ${SECRET}" }\n\n[profiles.a]\nmodel = "y"\n`);
  assert.deepEqual(codex, [
    { name: 'docs', transport: 'stdio', command: 'npx', args: ['-y', 'docs-mcp'], envKeys: ['DOCS_TOKEN'], headerKeys: [] },
    { name: 'web', transport: 'http', url: 'https://x.test/mcp', envKeys: [], headerKeys: ['Authorization'] },
  ]);
  const opencode = mcpFrom('opencode', `{\n  // mine\n  "mcp": { "docs": { "type": "local", "command": ["npx", "docs-mcp"], "environment": { "DOCS_TOKEN": "${SECRET}" } } }\n}`);
  assert.deepEqual(opencode, [{ name: 'docs', transport: 'stdio', command: 'npx', args: ['docs-mcp'], envKeys: ['DOCS_TOKEN'], headerKeys: [] }]);
  const gemini = mcpFrom('gemini', JSON.stringify({ mcpServers: { a: { httpUrl: 'https://a.test' }, b: { url: 'https://b.test/sse' } } }));
  assert.deepEqual(gemini.map((one) => one.transport), ['http', 'sse']);
});

const docs: McpEntry = { name: 'docs', transport: 'stdio', command: 'npx', args: ['-y', 'docs-mcp'], envKeys: ['DOCS_TOKEN'], headerKeys: [] };
const web: McpEntry = { name: 'web', transport: 'http', url: 'https://x.test/mcp', envKeys: [], headerKeys: ['Authorization'] };

test('each provider is written in its own syntax, with references to the environment', () => {
  assert.deepEqual(JSON.parse(withMcp('claude', null, docs)), { mcpServers: { docs: { command: 'npx', args: ['-y', 'docs-mcp'], env: { DOCS_TOKEN: '${DOCS_TOKEN}' } } } });
  assert.deepEqual((JSON.parse(withMcp('claude', null, web)) as { mcpServers: Record<string, unknown> }).mcpServers['web'], { type: 'http', url: 'https://x.test/mcp', headers: { Authorization: '${MCP_WEB_AUTHORIZATION}' } });
  assert.deepEqual(JSON.parse(withMcp('gemini', '{"theme":"x"}', web)), { theme: 'x', mcpServers: { web: { httpUrl: 'https://x.test/mcp', headers: { Authorization: '${MCP_WEB_AUTHORIZATION}' } } } });
  assert.deepEqual((JSON.parse(withMcp('opencode', null, docs)) as { mcp: Record<string, unknown> }).mcp['docs'], { type: 'local', command: ['npx', '-y', 'docs-mcp'], environment: { DOCS_TOKEN: '{env:DOCS_TOKEN}' } });
  assert.equal(withMcp('codex', 'model = "x"\n', docs), 'model = "x"\n\n[mcp_servers.docs]\ncommand = "npx"\nargs = ["-y", "docs-mcp"]\nenv_vars = ["DOCS_TOKEN"]\n');
  assert.match(withMcp('codex', null, web), /env_http_headers = \{ "Authorization" = "MCP_WEB_AUTHORIZATION" \}/);
  // What was written reads back as the same server.
  for (const agent of ['claude', 'codex', 'gemini', 'opencode'] as const) assert.deepEqual(mcpFrom(agent, withMcp(agent, null, docs)), [docs], agent);
});

test('a server of yours is known in the project by what it runs or where it is, not by its name', () => {
  // Written into each provider's file, it reads back as the same server.
  for (const agent of ['claude', 'codex', 'gemini', 'opencode'] as const) {
    assert.ok(sameServer(mcpFrom(agent, withMcp(agent, null, docs))[0]!, docs), agent);
    assert.ok(sameServer(mcpFrom(agent, withMcp(agent, null, web))[0]!, web), agent);
  }
  // Another name, the same command: the same server. The same name, another command or address: another server.
  assert.ok(sameServer({ ...docs, name: 'documents', envKeys: [] }, docs));
  assert.ok(!sameServer({ ...docs, args: ['-y', 'docs-mcp@2'] }, docs));
  assert.ok(sameServer({ ...web, url: 'https://x.test/mcp/' }, web));
  assert.ok(!sameServer({ ...web, url: 'https://y.test/mcp' }, web));
  assert.ok(!sameServer({ ...web, transport: 'stdio', command: 'https://x.test/mcp' }, web));
  const project: KitServer[] = [
    { agent: 'claude', file: '.mcp.json', entry: { ...docs, name: 'documents' } },
    { agent: 'codex', file: '.codex/config.toml', entry: { ...web, name: 'docs' } },
  ];
  // Claude Code has docs under another name; Codex's "docs" is another server: Codex is still to be given it.
  assert.deepEqual(serverInProject(docs, project, ['claude', 'codex']), { has: ['claude'], missing: ['codex'] });
  assert.deepEqual(serverInProject(docs, project, ['claude']), { has: ['claude'], missing: [] });
  assert.deepEqual(serverInProject(web, project, ['claude', 'codex']), { has: ['codex'], missing: ['claude'] });
  // Not in the project at all; an SSE server is never missing for Codex, which cannot take it.
  assert.deepEqual(serverInProject({ ...web, url: 'https://z.test' }, project, ['claude', 'codex']), { has: [], missing: ['claude', 'codex'] });
  assert.deepEqual(serverInProject({ ...web, transport: 'sse', url: 'https://z.test' }, project, ['claude', 'codex']), { has: [], missing: ['claude'] });
});

test('a file with comments is not rewritten, and Codex is not given an SSE server', () => {
  assert.throws(() => withMcp('opencode', '{\n // mine\n "mcp": {}\n}', docs), /comments/);
  assert.throws(() => withMcp('codex', null, { ...web, transport: 'sse' }), /SSE/);
});

test('taking a server out leaves the rest of the file, its own tables included', () => {
  const toml = withMcp('codex', 'model = "x"\n\n[mcp_servers.keep]\ncommand = "a"\n', { ...docs, envKeys: [] });
  const withEnv = `${toml}\n[mcp_servers.docs.env]\nX = "1"\n\n[profiles.a]\nmodel = "y"\n`;
  const out = withoutMcp('codex', withEnv, 'docs');
  assert.ok(!out.includes('docs'));
  assert.match(out, /\[mcp_servers\.keep\]/);
  assert.match(out, /\[profiles\.a\]\nmodel = "y"/);
  const json = withoutMcp('claude', JSON.stringify({ mcpServers: { docs: {}, keep: { command: 'a' } }, other: 1 }), 'docs');
  assert.deepEqual(JSON.parse(json), { mcpServers: { keep: { command: 'a' } }, other: 1 });
});

async function scene(): Promise<{ home: string; root: string; aside: string; kit: SkillsMcp }> {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'skills-mcp-'));
  const home = path.join(base, 'home');
  const root = path.join(base, 'project');
  const aside = path.join(base, 'aside');
  await fs.mkdir(path.join(home, '.claude', 'skills', 'review'), { recursive: true });
  await fs.writeFile(path.join(home, '.claude', 'skills', 'review', 'SKILL.md'), '---\nname: review\ndescription: Reviews a diff\n---\nBody\n');
  await fs.mkdir(path.join(home, '.claude', 'skills', 'review', 'ref'));
  await fs.writeFile(path.join(home, '.claude', 'skills', 'review', 'ref', 'a.md'), 'A\n');
  await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'someone@example.com' }, mcpServers: { docs: { command: 'npx', args: ['docs-mcp'], env: { DOCS_TOKEN: SECRET } } } }));
  await fs.mkdir(path.join(home, '.codex'), { recursive: true });
  await fs.mkdir(root, { recursive: true });
  return { home, root, aside, kit: new SkillsMcp({ home, asideDir: aside }) };
}

test('the view lists yours and the project’s, and nothing of the account', async () => {
  const { root, kit } = await scene();
  const view = await kit.view(root);
  assert.deepEqual(view.present, ['claude', 'codex']);
  assert.deepEqual(view.yourSkills.map((one) => [one.name, one.description, one.dir]), [['review', 'Reviews a diff', '~/.claude/skills']]);
  assert.deepEqual(view.yourServers.map((one) => [one.entry.name, one.file]), [['docs', '~/.claude.json']]);
  assert.ok(!JSON.stringify(view).includes(SECRET));
  assert.ok(!JSON.stringify(view).includes('someone@example.com'));
});

test('a server is planned, written only on apply, and undone (a file it made moved aside, not deleted)', async () => {
  const { root, aside, kit } = await scene();
  const plan = await kit.plan(root, { kind: 'add-mcp', from: { agent: 'claude', name: 'docs' }, to: ['claude', 'codex'] });
  assert.deepEqual(plan.files.map((one) => [one.file, one.created]), [['.mcp.json', true], ['.codex/config.toml', true]]);
  assert.deepEqual(plan.variables, ['DOCS_TOKEN']);
  await assert.rejects(fs.stat(path.join(root, '.mcp.json')));
  const undo = await kit.apply(plan.id);
  const written = await fs.readFile(path.join(root, '.mcp.json'), 'utf8');
  assert.ok(!written.includes(SECRET));
  assert.match(written, /\$\{DOCS_TOKEN\}/);
  await kit.undo(undo);
  await assert.rejects(fs.stat(path.join(root, '.mcp.json')));
  const kept = await fs.readdir(aside, { recursive: true });
  assert.ok(kept.some((one) => one.endsWith('.mcp.json')), 'the file the change made is kept aside');
});

test('a file changed after the plan is not overwritten', async () => {
  const { root, kit } = await scene();
  await fs.writeFile(path.join(root, '.mcp.json'), '{"mcpServers":{}}\n');
  const plan = await kit.plan(root, { kind: 'add-mcp', from: { agent: 'claude', name: 'docs' }, to: ['claude'] });
  await fs.writeFile(path.join(root, '.mcp.json'), '{"mcpServers":{"mine":{"command":"a"}}}\n');
  await assert.rejects(kit.apply(plan.id), /changed since it was read/);
  assert.equal(await fs.readFile(path.join(root, '.mcp.json'), 'utf8'), '{"mcpServers":{"mine":{"command":"a"}}}\n');
});

test('a skill is copied with its files, taken out aside, and both undone', async () => {
  const { home, root, kit } = await scene();
  const from = path.join(home, '.claude', 'skills', 'review');
  const add = await kit.plan(root, { kind: 'add-skill', from, to: ['.claude/skills', '.agents/skills'] });
  assert.deepEqual(add.folders, [
    { folder: '.claude/skills/review', act: 'copy', files: 2 },
    { folder: '.agents/skills/review', act: 'copy', files: 2 },
  ]);
  const undoAdd = await kit.apply(add.id);
  assert.equal(await fs.readFile(path.join(root, '.agents/skills/review/ref/a.md'), 'utf8'), 'A\n');
  assert.deepEqual((await kit.view(root)).projectSkills.map((one) => [one.name, one.dir]), [['review', '.claude/skills'], ['review', '.agents/skills']]);
  await kit.undo(undoAdd);
  assert.deepEqual((await kit.view(root)).projectSkills, []);
  // Taken out of the project: moved aside, and put back by its undo.
  const again = await kit.apply((await kit.plan(root, { kind: 'add-skill', from, to: ['.claude/skills'] })).id);
  assert.ok(again);
  const out = await kit.plan(root, { kind: 'remove-skill', dir: '.claude/skills', name: 'review' });
  const undoOut = await kit.apply(out.id);
  await assert.rejects(fs.stat(path.join(root, '.claude/skills/review')));
  await kit.undo(undoOut);
  assert.ok((await fs.stat(path.join(root, '.claude/skills/review/SKILL.md'))).isFile());
});

test('a skill with a link in it is not copied', async () => {
  const { home, root, kit } = await scene();
  await fs.symlink('/etc/hosts', path.join(home, '.claude', 'skills', 'review', 'hosts'));
  await assert.rejects(kit.plan(root, { kind: 'add-skill', from: path.join(home, '.claude', 'skills', 'review'), to: ['.claude/skills'] }), /link/);
});
