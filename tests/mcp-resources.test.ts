// An MCP server's resource as a widget's source (main/mcp-resources.ts), against a stand-in server that offers one
// resource and one tool and asks a question of its own (e2e/fixtures/fake-mcp-resources.mjs): the client sends only
// `initialize`, `notifications/initialized` and `resources/read`, refuses the server's question, never lists or calls a
// tool, stops the server after the read, and keeps to its limits.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { MCP_ALLOWED, readResource, resourceRecords, serverCommand } from '../src/main/mcp-resources.ts';

const SERVER = path.join(import.meta.dirname, '..', 'e2e', 'fixtures', 'fake-mcp-resources.mjs');
const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-mcp-')));
const logOf = (file: string): Array<Record<string, unknown>> => readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

test('one resource read: only the three methods, the server’s own question refused, never a tool', async () => {
  const log = path.join(base, 'calls.jsonl');
  const sent: string[] = [];
  const { contents } = await readResource({ command: process.execPath, args: [SERVER], env: { FAKE_MCP_LOG: log } }, 'status://board', { environment: { PATH: process.env['PATH'] ?? '' }, log: (method) => sent.push(method) });
  assert.deepEqual(sent, ['initialize', 'notifications/initialized', 'resources/read']);
  const got = logOf(log);
  // What the server got: the three, and the answer to its own question (in whichever order the two crossed).
  assert.deepEqual(got.map((entry) => entry['method'] ?? 'an answer').sort(), ['an answer', 'initialize', 'notifications/initialized', 'resources/read']);
  // The server's `roots/list` was answered with an error, and nothing of tools was ever asked.
  assert.match(String(got.find((entry) => entry['method'] === null)!['error']), /does not answer “roots\/list”/);
  assert.equal(got.some((entry) => String(entry['method']).startsWith('tools/') || 'toolCalled' in entry), false);
  assert.deepEqual(resourceRecords(contents).map((row) => [row['title'], row['status']]), [['Build is green', 'ok'], ['Deploy waits for review', 'waiting']]);
});

test('the client cannot send anything else: a tool, a prompt or a list of tools is refused before it leaves', () => {
  assert.deepEqual([...MCP_ALLOWED].sort(), ['initialize', 'notifications/initialized', 'resources/list', 'resources/read']);
  for (const method of ['tools/call', 'tools/list', 'prompts/get', 'sampling/createMessage']) assert.equal(MCP_ALLOWED.has(method), false);
});

test('limits: a resource larger than the cap ends the server, and one that does not answer in time is let go', async () => {
  await assert.rejects(readResource({ command: process.execPath, args: [SERVER], env: { FAKE_MCP_BIG: String(300_000) } }, 'status://board', { environment: {}, maxBytes: 100_000 }), /more than/);
  await assert.rejects(readResource({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], env: {} }, 'status://board', { environment: {}, timeoutMs: 300 }), /did not answer/);
  await assert.rejects(readResource({ command: process.execPath, args: [SERVER], env: {} }, 'status://other', { environment: {} }), /Resource not found/);
});

test('only a server the user configured for Claude Code, started by its own command; an address-only server not yet', async () => {
  const file = path.join(base, 'claude.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { docs: { command: 'node', args: [SERVER], env: { A: '1' } }, remote: { type: 'http', url: 'https://mcp.example.org/mcp' } } }));
  process.env['MOZEL_CLAUDE_JSON'] = file;
  try {
    assert.deepEqual(await serverCommand('docs'), { command: 'node', args: [SERVER], env: { A: '1' } });
    await assert.rejects(serverCommand('remote'), /over HTTP is not in this version/);
    await assert.rejects(serverCommand('nothere'), /no MCP server called “nothere”/);
    await assert.rejects(serverCommand('__proto__'), /no MCP server/);
  } finally {
    delete process.env['MOZEL_CLAUDE_JSON'];
  }
});
