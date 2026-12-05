// The door against the Model Context Protocol's own rules (specification 2025-11-25, the handshake era every client of
// today speaks; docs/PROTOCOLS.md), over HTTP as a client meets it, for each kind of caller: an agent of a T3 thread and
// of an Orca chat through the bridge, and a caller the bridge cannot name. The official
// suite (`@modelcontextprotocol/conformance`) comes through npx and is not run here; this checks the same message shapes.

import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Door } from '../src/main/door.ts';
import { MCP_VERSIONS, RESOURCE_NOT_FOUND, type BrowserTools } from '../src/shared/door.ts';
import { GUIDE_URI, GUIDE_VERSION, MOZEL_INSTRUCTIONS, STATE_URI, type MozelOps, type MozelState } from '../src/shared/mozel-mcp.ts';
import { NO_THREAD, type T3Caller } from '../src/shared/t3-door.ts';

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  body: string;
  json: Json | null;
}

function post(port: number, body: string, headers: Record<string, string>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/mcp', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let json: Json | null;
        try {
          json = JSON.parse(text) as Json;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, body: text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const STATE: MozelState = {
  mozel: { version: '0.1.0', guide: GUIDE_VERSION },
  you: { conversation: 't3-a', title: 'Fix login', host: 'T3 Code', project: null, tab: null, lentTabs: [] },
  window: { private: false, space: { id: 's1', name: 'Work' }, spaces: [{ id: 's1', name: 'Work', front: true, tabs: 1 }], sidebars: { left: 'shown', right: 'shown' } },
  front: { tab: 't1', kind: 'web', title: 'Atlas' },
  tabs: [{ id: 't1', kind: 'web', title: 'Atlas', address: 'https://atlas.example/', front: true }],
  splits: [],
  projects: [],
  dashboard: { widgets: [], addable: [] },
};

const nothing = (): Promise<string> => Promise.reject(new Error('not in this test'));
const browser: BrowserTools = { tabs: () => 'No tab is lent to you.', snapshot: nothing, click: nothing, hover: nothing, fill: nothing, type: nothing, press: nothing, navigate: nothing, back: nothing, screenshot: nothing, wait: nothing, dialog: nothing, resize: nothing, upload: nothing, console: nothing, network: nothing, scroll: nothing, evaluate: nothing };
const ops: MozelOps = {
  state: () => STATE,
  tab: (id) => (id === 't1' ? { title: 'Atlas', kind: 'web' } : null),
  project: () => null,
  ownFolder: () => null,
  pageText: nothing,
  lent: () => null,
  lentCount: () => 0,
  lentOpen: nothing,
  lentClose: nothing,
  palette: () => 'Nothing in the window matches.',
  boardRead: nothing,
  openTab: () => Promise.resolve('Opened.'),
  activate: () => Promise.resolve('In front.'),
  close: nothing,
  split: nothing,
  sidebar: nothing,
  boardOpen: nothing,
  boardEdit: nothing,
  widgetAdd: nothing,
  projectOpen: nothing,
  terminalRun: nothing,
  ask: () => Promise.resolve('once'),
  log: () => undefined,
};

async function openDoor(): Promise<{ door: Door; port: number; bridge: string }> {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-mcp-conf-')));
  const door = new Door({
    file: path.join(dir, 'door.json'),
    askedTask: () => Promise.reject(new Error('not in this test')),
    taskOf: () => null,
    listTasks: () => Promise.resolve(''),
    t3Caller: (thread): T3Caller => (thread === 'thread-a' ? { threadId: 't3-thread-a', title: 'Fix login', browser, host: 'T3 Code', mozel: ops } : { refused: NO_THREAD }),
    orcaCaller: (session): T3Caller => (session === 'sess-1' ? { threadId: 'orca-sess-1', title: 'Orca chat', browser, host: 'Orca', mozel: ops } : { refused: `Mozel knows no Orca chat “${session}”.` }),
  });
  await door.load();
  door.setReach({ bridge: true });
  await door.open();
  return { door, port: door.view().port!, bridge: door.bridgeAccess()!.token };
}

/** The JSON-RPC 2.0 envelope of a reply to a request with `id`. */
function envelope(reply: Reply, id: unknown): Json {
  assert.equal(reply.status, 200, reply.body);
  assert.ok(reply.json, 'a JSON body');
  assert.equal(reply.json['jsonrpc'], '2.0');
  assert.deepEqual(reply.json['id'], id);
  assert.ok(('result' in reply.json) !== ('error' in reply.json), 'a result or an error, never both');
  return reply.json;
}
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const JSON_TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];

/** A Tool as the schema has it: name (1–128 of A–Z a–z 0–9 _ - .), description, inputSchema of type object, title, annotations. */
function checkTool(tool: unknown): void {
  assert.ok(isObject(tool));
  assert.match(String(tool['name']), /^[A-Za-z0-9_.-]{1,128}$/);
  assert.equal(typeof tool['description'], 'string');
  if ('title' in tool) assert.equal(typeof tool['title'], 'string');
  const schema = tool['inputSchema'];
  assert.ok(isObject(schema));
  assert.equal(schema['type'], 'object');
  const properties = schema['properties'];
  assert.ok(isObject(properties));
  for (const [name, property] of Object.entries(properties)) {
    assert.ok(isObject(property), `${String(tool['name'])}.${name}`);
    assert.ok(JSON_TYPES.includes(property['type'] as string), `${String(tool['name'])}.${name} has a JSON Schema type`);
  }
  if ('required' in schema) {
    assert.ok(Array.isArray(schema['required']));
    for (const name of schema['required'] as unknown[]) assert.ok(typeof name === 'string' && name in properties, `${String(tool['name'])} requires ${String(name)}`);
  }
  // Nothing of the door's own (the words for a missing argument, the arguments handed on as JSON).
  for (const own of ['missing', 'json', 'policy', 'verb', 'icon', 'yes']) assert.ok(!(own in tool), `${String(tool['name'])} lists no ${own}`);
  assert.ok(isObject(tool['annotations']), `${String(tool['name'])} has annotations`);
  for (const [hint, value] of Object.entries(tool['annotations'])) {
    assert.ok(['title', 'readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'].includes(hint), `${String(tool['name'])}: ${hint} is an annotation of the schema`);
    assert.equal(typeof value, hint === 'title' ? 'string' : 'boolean');
  }
}

/** The whole conversation a client has with the door, as one kind of caller; what that caller is offered. */
async function converse(port: number, headers: Record<string, string>): Promise<{ instructions: unknown; capabilities: Json; tools: Json[] }> {
  // The handshake: the version agreed, the capabilities, who the server is, its instructions.
  const hello = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'checker', version: '1' } } }), headers), 1);
  const result = hello['result'] as Json;
  assert.ok((MCP_VERSIONS as readonly string[]).includes(result['protocolVersion'] as string));
  assert.equal(result['protocolVersion'], '2025-11-25');
  assert.ok(isObject(result['capabilities']));
  const capabilities = result['capabilities'];
  assert.ok(isObject(capabilities['tools']), 'tools are offered');
  const info = result['serverInfo'];
  assert.ok(isObject(info));
  assert.equal(typeof info['name'], 'string');
  assert.equal(typeof info['version'], 'string');
  if ('instructions' in result) assert.equal(typeof result['instructions'], 'string');
  // The client's notification: taken, answered by nothing (202, no body).
  const noted = await post(port, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), { ...headers, 'MCP-Protocol-Version': '2025-11-25' });
  assert.equal(noted.status, 202);
  assert.equal(noted.body, '');
  const h = { ...headers, 'MCP-Protocol-Version': '2025-11-25' };
  assert.deepEqual(envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 'ping', method: 'ping' }), h), 'ping')['result'], {});
  // The tools.
  const listed = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }), h), 2)['result'] as Json;
  assert.ok(Array.isArray(listed['tools']));
  const tools = listed['tools'] as Json[];
  assert.ok(!('nextCursor' in listed) || typeof listed['nextCursor'] === 'string');
  for (const tool of tools) checkTool(tool);
  assert.equal(new Set(tools.map((tool) => tool['name'])).size, tools.length, 'every tool once');
  // An unknown tool is a protocol error; a method not offered is "method not found".
  const unknown = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'no_such_tool', arguments: {} } }), h), 3);
  assert.equal((unknown['error'] as Json)['code'], -32602);
  assert.equal(((envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'prompts/list' }), h), 4)['error'] as Json)['code']), -32601);
  // Resources, where the capability says so; else "method not found".
  const resources = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'resources/list', params: {} }), h), 5);
  if (!isObject(capabilities['resources'])) assert.equal((resources['error'] as Json)['code'], -32601);
  else {
    const list = (resources['result'] as Json)['resources'] as Json[];
    assert.ok(Array.isArray(list) && list.length > 0);
    for (const resource of list) {
      assert.ok(typeof resource['uri'] === 'string' && /^[a-z][a-z0-9+.-]*:/.test(resource['uri']), 'a URI');
      assert.equal(typeof resource['name'], 'string');
      assert.equal(typeof resource['mimeType'], 'string');
    }
    assert.deepEqual((envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'resources/templates/list', params: {} }), h), 6)['result'] as Json)['resourceTemplates'], []);
    const missing = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'resources/read', params: { uri: 'mozel://nothing' } }), h), 7);
    assert.equal((missing['error'] as Json)['code'], RESOURCE_NOT_FOUND);
    const guide = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'resources/read', params: { uri: GUIDE_URI } }), h), 8);
    const contents = (guide['result'] as Json)['contents'] as Json[];
    assert.equal(contents.length, 1);
    assert.equal(contents[0]!['uri'], GUIDE_URI);
    assert.equal(contents[0]!['mimeType'], 'text/markdown');
    assert.equal(typeof contents[0]!['text'], 'string');
  }
  // A version the door does not speak, named in the header after the handshake: 400.
  assert.equal((await post(port, JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }), { ...headers, 'MCP-Protocol-Version': '1999-01-01' })).status, 400);
  // Not JSON-RPC: refused as the envelope says.
  assert.equal(((await post(port, 'not json', h)).json!['error'] as Json)['code'], -32700);
  assert.equal(((await post(port, JSON.stringify({ id: 10, method: 'ping' }), h)).json!['error'] as Json)['code'], -32600);
  return { instructions: result['instructions'], capabilities, tools };
}

test('conformance: an agent of a T3 thread through the bridge (instructions, tools with annotations, the guide and the state)', async () => {
  const { door, port, bridge } = await openDoor();
  const headers = { Authorization: `Bearer ${bridge}`, 'X-Mozel-Thread': 'thread-a' };
  const met = await converse(port, headers);
  assert.equal(met.instructions, MOZEL_INSTRUCTIONS);
  assert.ok(isObject(met.capabilities['resources']));
  assert.ok(met.tools.some((tool) => tool['name'] === 'state_read') && met.tools.some((tool) => tool['name'] === 'browser_snapshot'));
  const h = { ...headers, 'MCP-Protocol-Version': '2025-11-25' };
  const state = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: STATE_URI } }), h), 1);
  const content = ((state['result'] as Json)['contents'] as Json[])[0]!;
  assert.equal(content['mimeType'], 'application/json');
  assert.deepEqual(JSON.parse(content['text'] as string), STATE);
  // A tool's result: content of text; a failure says so with isError, never as a protocol error.
  const call = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'tabs_list', arguments: {} } }), h), 2)['result'] as Json;
  assert.deepEqual(call['content'], [{ type: 'text', text: 'Space “Work”, 1 tab:\n- t1 · web · Atlas · https://atlas.example/ (in front)' }]);
  assert.ok(!('isError' in call));
  const failed = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'tab_activate', arguments: { tab: 'nope' } } }), h), 3)['result'] as Json;
  assert.equal(failed['isError'], true);
  assert.equal(((failed['content'] as Json[])[0]!)['type'], 'text');
  // Real JSON types are taken: a boolean, a list.
  const opened = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'tab_open', arguments: { url: 'https://example.com/', background: true } } }), h), 4)['result'] as Json;
  assert.deepEqual(opened['content'], [{ type: 'text', text: 'Opened.' }]);
  await door.shutdown();
});

test('conformance: an agent of an Orca chat through the bridge; a T3 thread wins where both are named', async () => {
  const { door, port, bridge } = await openDoor();
  const met = await converse(port, { Authorization: `Bearer ${bridge}`, 'X-Mozel-Orca-Session': 'sess-1' });
  assert.equal(met.instructions, MOZEL_INSTRUCTIONS);
  const h = { Authorization: `Bearer ${bridge}`, 'MCP-Protocol-Version': '2025-11-25' };
  const read = async (extra: Record<string, string>): Promise<Json> => envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'state_read', arguments: {} } }), { ...h, ...extra }), 1)['result'] as Json;
  assert.ok(!('isError' in (await read({ 'X-Mozel-Orca-Session': 'sess-1' }))));
  assert.deepEqual(await read({ 'X-Mozel-Orca-Session': 'sess-2' }), { content: [{ type: 'text', text: 'Mozel knows no Orca chat “sess-2”.' }], isError: true });
  // Both named: the T3 thread's (an unknown one is refused as T3's).
  assert.deepEqual(await read({ 'X-Mozel-Orca-Session': 'sess-1', 'X-Mozel-Thread': 'thread-x' }), { content: [{ type: 'text', text: NO_THREAD }], isError: true });
  await door.shutdown();
});

test('conformance: a caller the bridge cannot name is told why for each tool, may read the guide, not the state', async () => {
  const { door, port, bridge } = await openDoor();
  const headers = { Authorization: `Bearer ${bridge}` };
  const met = await converse(port, headers);
  assert.equal(met.instructions, MOZEL_INSTRUCTIONS);
  const h = { ...headers, 'MCP-Protocol-Version': '2025-11-25' };
  const state = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: STATE_URI } }), h), 1);
  assert.deepEqual(state['error'], { code: -32000, message: NO_THREAD });
  const call = envelope(await post(port, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'state_read', arguments: {} } }), h), 2)['result'] as Json;
  assert.deepEqual(call, { content: [{ type: 'text', text: NO_THREAD }], isError: true });
  await door.shutdown();
});
