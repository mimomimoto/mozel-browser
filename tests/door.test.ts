// The door: who is let in, what a call is turned into, the few messages of the Model Context Protocol it answers
// (shared/door.ts), and the server itself, called over this machine's loopback as another program would call it
// (main/door.ts). Nothing here leaves the machine.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Door } from '../src/main/door.ts';
import { fromBrowser, MCP_VERSIONS, mcpAnswer, mcpReply, ownTools, parentMessage, refusedForDoor, thisMachine, type McpTools } from '../src/shared/door.ts';

test('every way a page may write this machine is this machine; other hosts are not', () => {
  // As Chromium writes them after its own parsing (each of these reached a server on 127.0.0.1 in Electron 45).
  for (const host of ['localhost', 'LOCALHOST', 'localhost.', 'foo.localhost', 'a.b.localhost.', '127.0.0.1', '127.1.2.3', '0.0.0.0', '[::1]', '[::]', '[::ffff:7f00:1]', '[::ffff:127.0.0.1]', '[0:0:0:0:0:0:0:1]', '[::7f00:1]', '[::ffff:0:0]'])
    assert.equal(thisMachine(host), true, host);
  for (const host of ['example.com', 'localhost.example.com', 'mylocalhost', '128.0.0.1', '10.0.0.1', '192.168.1.2', '0.0.0.1', '[::2]', '[fe80::1]', '[::ffff:a00:1]', '[2001:db8::1]', '1.2.3.4.5', '[::1::]', '']) assert.equal(thisMachine(host), false, host);
});

test('the door’s second guard holds every request to its port on this machine, and only while it is open', () => {
  // The address alone decides, whatever the method and the kind of request (a page, a frame, a script's call).
  const at = (url: string, _method = 'GET', _type = 'xhr') => refusedForDoor(url, 4321);
  assert.equal(at('http://127.0.0.1:4321/mcp', 'POST'), true);
  assert.equal(at('http://localhost:4321/hook/abc', 'POST'), true);
  assert.equal(at('http://foo.localhost:4321/', 'GET', 'image'), true);
  assert.equal(at('http://0.0.0.0:4321/mcp', 'POST'), true);
  assert.equal(at('http://[::ffff:7f00:1]:4321/mcp', 'POST'), true);
  assert.equal(at('http://[::1]:4321/mcp', 'POST'), true);
  assert.equal(at('https://127.0.0.1:4321/mcp', 'POST'), true);
  assert.equal(at('ws://127.0.0.1:4321/mcp', 'GET', 'webSocket'), true);
  // The door has no sign-in address: a page opened at /authorize is held like every other request.
  assert.equal(at('http://127.0.0.1:4321/authorize?client_id=x', 'GET', 'subFrame'), true);
  assert.equal(at('http://127.0.0.1:4321/authorize?client_id=x', 'GET', 'xhr'), true);
  assert.equal(at('http://127.0.0.1:4321/authorize?client_id=x', 'GET', 'mainFrame'), true);
  assert.equal(at('http://127.0.0.1:4321/token', 'POST', 'mainFrame'), true);
  assert.equal(at('http://127.0.0.1:4321/', 'GET', 'mainFrame'), true);
  // Another port of this machine (a dev server), another machine at the same port, another kind of address: let be.
  assert.equal(at('http://127.0.0.1:4322/mcp', 'POST'), false);
  assert.equal(at('http://127.0.0.1/mcp', 'POST'), false);
  assert.equal(at('http://example.com:4321/mcp', 'POST'), false);
  assert.equal(at('file:///tmp/x'), false);
  assert.equal(at('not a url'), false);
  assert.equal(refusedForDoor('http://127.0.0.1:80/', 80), true);
  assert.equal(refusedForDoor('https://127.0.0.1/', 443), true);
  // The door closed: nothing is held.
  assert.equal(refusedForDoor('http://127.0.0.1:4321/mcp', null), false);
});

test('a request that a page made says so, and is known by it', () => {
  assert.equal(fromBrowser({ host: '127.0.0.1:4000', 'content-type': 'application/json' }), false);
  assert.equal(fromBrowser({ origin: 'https://example.com' }), true);
  assert.equal(fromBrowser({ origin: 'null' }), true);
  assert.equal(fromBrowser({ 'sec-fetch-site': 'cross-site' }), true);
  // A program that fetches the way a page does (Node's own fetch says "cors") is not a page.
  assert.equal(fromBrowser({ 'sec-fetch-mode': 'cors' }), false);
});

test('the protocol’s own rules: the version is agreed, a request without “2.0” or with a null id is refused, an answer from the client wants none', async () => {
  const tools: McpTools = { startTask: () => Promise.resolve('Started'), listTasks: () => Promise.resolve('') };
  const ask = (message: unknown): Promise<unknown> => mcpAnswer(message, tools);
  const hello = (version: unknown) => ask({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'x', version: '1' } } }) as Promise<{ result: { protocolVersion: string } }>;
  // A version the door speaks is taken; one it does not, or none, is answered with the newest it speaks (the client then decides).
  assert.deepEqual(MCP_VERSIONS, ['2025-11-25', '2025-06-18', '2025-03-26']);
  assert.equal((await hello('2025-06-18')).result.protocolVersion, '2025-06-18');
  assert.equal((await hello('2025-03-26')).result.protocolVersion, '2025-03-26');
  assert.equal((await hello('2099-01-01')).result.protocolVersion, '2025-11-25');
  assert.equal((await hello('2026-07-28')).result.protocolVersion, '2025-11-25');
  assert.equal((await hello(undefined)).result.protocolVersion, '2025-11-25');
  // JSON-RPC 2.0 as written: the member is there, and a request's id is never null.
  assert.deepEqual(await ask({ id: 2, method: 'ping' }), { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
  assert.deepEqual(await ask({ jsonrpc: '2.0', id: null, method: 'ping' }), { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
  assert.deepEqual(await ask({ jsonrpc: '2.0', id: 3, method: 'ping' }), { jsonrpc: '2.0', id: 3, result: {} });
  // An answer of the client's (to nothing the door asked) and a notification want none.
  assert.equal(await ask({ jsonrpc: '2.0', id: 4, result: {} }), null);
  assert.equal(await ask({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});

test('the Model Context Protocol, as much as two tools need: the handshake, the list, a call, and what is not known', async () => {
  const calls: string[] = [];
  const tools: McpTools = {
    startTask: (prompt) => {
      calls.push(prompt);
      return prompt === 'boom' ? Promise.reject(new Error('Not now')) : Promise.resolve(`Started “${prompt}”`);
    },
    listTasks: () => Promise.resolve('- One: quiet'),
  };
  const ask = (method: string, params?: unknown, id: number | string = 1): Promise<unknown> => mcpAnswer({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }, tools);
  assert.deepEqual(await ask('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } }), { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mozel', title: 'Mozel', version: '1' } } });
  assert.deepEqual(await ask('ping', undefined, 'p'), { jsonrpc: '2.0', id: 'p', result: {} });
  const list = (await ask('tools/list')) as { result: { tools: Array<{ name: string; inputSchema: unknown }> } };
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ['start_task', 'list_tasks']);
  assert.deepEqual(await ask('tools/call', { name: 'start_task', arguments: { prompt: '  Write the tests  ' } }), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Started “Write the tests”' }] } });
  assert.deepEqual(await ask('tools/call', { name: 'list_tasks', arguments: {} }), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '- One: quiet' }] } });
  // A tool that cannot do it says so in its result; a call without what it needs never reaches the tool.
  assert.deepEqual(await ask('tools/call', { name: 'start_task', arguments: { prompt: 'boom' } }), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Not now' }], isError: true } });
  assert.deepEqual(await ask('tools/call', { name: 'start_task', arguments: {} }), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'A task needs a prompt: say what the other agent should do.' }], isError: true } });
  assert.deepEqual(calls, ['Write the tests', 'boom']);
  assert.deepEqual(await ask('tools/call', { name: 'delete_everything', arguments: {} }), { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Unknown tool: delete_everything' } });
  assert.deepEqual(await ask('resources/list'), { jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found: resources/list' } });
  // A notification wants no answer; what is no message at all is said to be none.
  assert.equal(await mcpAnswer({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools), null);
  assert.deepEqual(await mcpAnswer('hello', tools), { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
});

interface Answer {
  status: number;
  body: string;
}
/** A call as another program on this machine makes it. */
function call(port: number, method: string, target: string, body = '', headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** A call that also hands back the answer's headers (where a sign-in sends the browser). */
function callWithHeaders(port: number, method: string, target: string, body = '', headers: Record<string, string> = {}): Promise<Answer & { headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('the door: closed unless opened, at the port it had; rules for calls from outside are gone, and nobody else is let in', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-door-')));
  const file = path.join(dir, 'door.json');
  // An older profile with a rule whose address started a task: the file is read without it, and the rule is not
  // written back.
  const secret = 'a'.repeat(64);
  writeFileSync(file, JSON.stringify({ version: 1, port: 0, hooks: [{ id: secret, title: 'Triage', prompt: 'Triage', presetId: 'claude', folder: '/work/atlas', isolation: 'worktree', createdAt: 1 }], keys: [], clients: [] }));
  const make = (): Door =>
    new Door({
      file,
      askedTask: () => Promise.reject(new Error('not in this test')),
      taskOf: () => null,
      listTasks: () => Promise.resolve(''),
    });
  const door = make();
  await door.load();
  // Closed: no port, no way in for an agent.
  assert.deepEqual(door.view(), { open: false, port: null });
  assert.equal(door.grant('thread-1'), null);
  // What the web sessions' second guard holds: nothing while closed, its port while open.
  assert.equal(door.listening, null);

  await door.open();
  const port = door.view().port!;
  assert.equal(door.listening, port);

  // A call to the old rule's address finds nothing there, nor does any other address but the protocol's.
  for (const target of [`/hook/${secret}`, `/hook/${'0'.repeat(64)}`, '/hook/short', '/']) assert.equal((await call(port, 'POST', target, '{"title":"Crash on start"}')).status, 404, target);
  // Not let in: a page (it says that it is one), a name from elsewhere that resolves here, anything but POST.
  assert.equal((await call(port, 'POST', '/mcp', '{}', { Origin: 'https://example.com' })).status, 403);
  assert.equal((await call(port, 'POST', '/mcp', '{}', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await call(port, 'POST', '/mcp', '{}', { Host: `evil.example:${port}` })).status, 403);
  assert.equal((await call(port, 'GET', `/hook/${secret}`)).status, 405);

  // The port is kept in the profile's file and taken again; the old rule is no longer in the file.
  await door.shutdown();
  const kept = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  assert.equal('hooks' in kept, false);
  assert.equal(JSON.stringify(kept).includes(secret), false);
  const again = make();
  await again.load();
  await again.open();
  assert.equal(again.view().port, port);
  assert.equal((await call(port, 'POST', `/hook/${secret}`, 'again')).status, 404);
  await again.shutdown();
});

test('an agent’s way in: its own token, the tasks of its project, five tasks an hour, and no task asked for by a task that was asked for', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-door-')));
  let now = 1_000_000;
  const asked: Array<[string, string]> = [];
  const apart: boolean[] = [];
  const door = new Door({
    file: path.join(dir, 'door.json'),
    now: () => now,
    askedTask: (threadId, prompt, _agent, _model, _project, independent) => {
      asked.push([threadId, prompt]);
      apart.push(independent === true);
      return Promise.resolve({ title: prompt.split('\n')[0]!, taskId: `task-of-${asked.length}`, ...(independent === true ? { start: 'It starts from main, apart from your work.' } : {}) });
    },
    // The second conversation is the task the first one asked for.
    taskOf: (threadId) => (threadId === 'child' ? 'task-of-1' : null),
    listTasks: (threadId) => Promise.resolve(`- for ${threadId}`),
  });
  await door.load();
  await door.open();
  const port = door.view().port!;
  const mine = door.grant('parent')!;
  assert.equal(mine.url, `http://127.0.0.1:${port}/mcp`);
  assert.match(mine.token, /^[0-9a-f]{48}$/);
  // The same conversation keeps its token; another has its own.
  assert.equal(door.grant('parent')!.token, mine.token);
  const theirs = door.grant('child')!;
  assert.notEqual(theirs.token, mine.token);
  const rpc = async (token: string | null, method: string, params?: unknown): Promise<{ status: number; json: { result?: { content?: Array<{ text: string }>; isError?: boolean; tools?: unknown[] }; error?: { code: number } } | null }> => {
    const answer = await call(port, 'POST', '/mcp', JSON.stringify({ jsonrpc: '2.0', id: 7, method, ...(params === undefined ? {} : { params }) }), token === null ? {} : { Authorization: `Bearer ${token}` });
    // (Only an answer of the protocol is JSON; a refusal at the door is a word or two.)
    return { status: answer.status, json: answer.status === 200 ? (JSON.parse(answer.body) as never) : null };
  };
  // Without a token, or with one nobody was given: not let in.
  assert.equal((await rpc(null, 'tools/list')).status, 401);
  assert.equal((await rpc('0'.repeat(48), 'tools/list')).status, 401);
  assert.equal((await rpc(mine.token, 'tools/list')).json?.result?.tools?.length, 2);
  assert.equal((await rpc(mine.token, 'tools/call', { name: 'list_tasks', arguments: {} })).json?.result?.content?.[0]?.text, '- for parent');
  // A version of the protocol the door does not speak, named in its header, is refused before anything is read.
  const unsupported = await call(port, 'POST', '/mcp', JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }), { Authorization: `Bearer ${mine.token}`, 'MCP-Protocol-Version': '2026-07-28' });
  assert.equal(unsupported.status, 400);
  assert.deepEqual(JSON.parse(unsupported.body), { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Unsupported protocol version 2026-07-28', data: { supported: ['2025-11-25', '2025-06-18', '2025-03-26'] } } });
  assert.equal((await call(port, 'POST', '/mcp', JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }), { Authorization: `Bearer ${mine.token}`, 'MCP-Protocol-Version': '2025-06-18' })).status, 200);
  // A notification is taken and not answered; what is not JSON is said to be none.
  assert.deepEqual(await call(port, 'POST', '/mcp', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), { Authorization: `Bearer ${mine.token}` }), { status: 202, body: '' });
  assert.equal((await call(port, 'POST', '/mcp', 'not json', { Authorization: `Bearer ${mine.token}` })).status, 400);

  // A task is asked for: started for the conversation the token belongs to.
  const first = await rpc(mine.token, 'tools/call', { name: 'start_task', arguments: { prompt: 'Write the tests\nfor the parser' } });
  assert.equal(first.json?.result?.content?.[0]?.text, 'Started “Write the tests” (id task-of-1) as a task of its own in Mozel. It asks the user before it changes anything. When it ends a turn, Mozel tells you here; read_task reads it meanwhile, and message_task says something to it.');
  assert.deepEqual(asked, [['parent', 'Write the tests\nfor the parser']]);
  assert.deepEqual(apart, [false]);
  // The task that was asked for may not ask in turn.
  const deeper = await rpc(theirs.token, 'tools/call', { name: 'start_task', arguments: { prompt: 'And one more' } });
  assert.deepEqual([deeper.json?.result?.isError, deeper.json?.result?.content?.[0]?.text], [true, 'This task was itself asked for by an agent: it may not ask for another.']);
  // Five in an hour, and no sixth; an hour later it may ask again.
  for (let n = 2; n <= 5; n += 1) assert.equal((await rpc(mine.token, 'tools/call', { name: 'start_task', arguments: { prompt: `Task ${n}` } })).json?.result?.isError, undefined);
  const sixth = await rpc(mine.token, 'tools/call', { name: 'start_task', arguments: { prompt: 'Task 6' } });
  assert.deepEqual([sixth.json?.result?.isError, sixth.json?.result?.content?.[0]?.text], [true, '5 tasks an hour is the most one conversation may ask for.']);
  assert.equal(asked.length, 5);
  now += 60 * 60 * 1000 + 1;
  const seventh = await rpc(mine.token, 'tools/call', { name: 'start_task', arguments: { prompt: 'Task 7', independent: 'yes' } });
  assert.equal(seventh.json?.result?.isError, undefined);
  assert.match(seventh.json?.result?.content?.[0]?.text ?? '', /as a task of its own in Mozel\. It starts from main, apart from your work\. It asks the user/);
  assert.equal(apart.at(-1), true);
  // The conversation is let go: its token opens nothing any more. The door closed: nor does any other.
  door.revoke('parent');
  assert.equal((await rpc(mine.token, 'tools/list')).status, 401);
  await door.shutdown();
  await assert.rejects(call(port, 'POST', '/mcp', '{}', { Authorization: `Bearer ${theirs.token}` }));
});

test('keys, sign-ins and the mozel command are gone: a door file from before is read without them, their tokens are refused, the sign-in addresses answer nothing', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-door-')));
  const file = path.join(dir, 'door.json');
  const reader = 'b'.repeat(48);
  const command = 'c'.repeat(48);
  const signedIn = 'd'.repeat(48);
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      port: 0,
      keys: [
        { id: 'abcdef012345', name: 'A reader', level: 'read', token: reader, createdAt: 1, via: 'key', expiresAt: null },
        { id: 'abcdef012346', name: 'The mozel command', level: 'tasks', token: command, createdAt: 1, via: 'key', expiresAt: null, command: true },
        { id: 'abcdef012347', name: 'Claude Code (mozel)', level: 'tasks', token: signedIn, createdAt: 1, via: 'browser', expiresAt: Date.now() + 86_400_000 },
      ],
      clients: [{ id: 'x'.repeat(32), name: 'Claude Code (mozel)', redirects: ['http://localhost:61000/callback'], createdAt: 1 }],
    }),
  );
  const door = new Door({ file, askedTask: () => Promise.reject(new Error('not in this test')), taskOf: () => null, listTasks: () => Promise.resolve('') });
  await door.load();
  assert.deepEqual(door.view(), { open: false, port: null });
  await door.open();
  const port = door.view().port!;
  const list = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  // None of the old tokens lets anyone in, and the answer no longer points at a sign-in.
  for (const token of [reader, command, signedIn]) {
    const answer = await callWithHeaders(port, 'POST', '/mcp', list, { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` });
    assert.equal(answer.status, 401);
    assert.equal(answer.headers['www-authenticate'], undefined);
  }
  // The sign-in's addresses are not there, whether a page or a program asks.
  for (const target of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server', `/authorize?client_id=${'x'.repeat(32)}&response_type=code`]) {
    assert.equal((await callWithHeaders(port, 'GET', target)).status, 405, target);
    assert.equal((await callWithHeaders(port, 'GET', target, '', { 'Sec-Fetch-Site': 'none' })).status, 403, target);
  }
  for (const target of ['/register', '/token']) assert.equal((await callWithHeaders(port, 'POST', target, '{}', { 'Content-Type': 'application/json' })).status, 404, target);
  // Written back without them: no token of theirs stays in the file.
  await door.shutdown();
  const kept = readFileSync(file, 'utf8');
  for (const gone of ['keys', 'clients', reader, command, signedIn]) assert.equal(kept.includes(gone), false, gone);
});

test('an agent Mozel started reads the tasks of its project and speaks to the ones it started, where Mozel gives the means', async () => {
  const said: string[] = [];
  const set = ownTools({
    startTask: () => Promise.resolve('started'),
    listTasks: () => Promise.resolve('- k1 · Write the tests (you started it): has answered'),
    readTask: (task) => (task === 'k1' ? Promise.resolve('Write the tests (atlas)') : Promise.reject(new Error('No such task in this project: list_tasks names them.'))),
    messageTask: (task, text) => {
      said.push(`${task}: ${text}`);
      return Promise.resolve('Said.');
    },
  });
  assert.deepEqual(set.tools.map((tool) => tool.name), ['start_task', 'list_tasks', 'read_task', 'message_task']);
  assert.equal(await set.call('read_task', { task: ' k1 ' }), 'Write the tests (atlas)');
  await assert.rejects(set.call('read_task', { task: 'k9' }), /No such task/);
  assert.equal(await set.call('message_task', { task: 'k1', text: '  Add one for empty input.  ' }), 'Said.');
  await assert.rejects(set.call('message_task', { task: 'k1', text: '   ' }), /needs the task’s id and what to say/);
  assert.deepEqual(said, ['k1: Add one for empty input.']);
  // A model named for the task is handed on with it, as it was written.
  const given: Array<[string, string | null, string | null | undefined]> = [];
  const naming = ownTools({ startTask: (prompt, agent, model) => (given.push([prompt, agent, model]), Promise.resolve('Started.')), listTasks: () => Promise.resolve('') });
  await naming.call('start_task', { prompt: 'say Delegated.', model: ' model:helper/stand-in-large ' });
  assert.deepEqual(given, [['say Delegated.', null, 'model:helper/stand-in-large']]);
  // Stopping one it started is offered beside speaking, where Mozel gives the means.
  const stops: string[] = [];
  const stopping = ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve(''), stopTask: (task) => (stops.push(task), Promise.resolve('Stopped.')) });
  assert.deepEqual(stopping.tools.map((tool) => tool.name), ['start_task', 'list_tasks', 'stop_task']);
  assert.equal(await stopping.call('stop_task', { task: ' k1 ' }), 'Stopped.');
  assert.deepEqual(stops, ['k1']);
  const without = await mcpReply({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'stop_task', arguments: {} } }, stopping);
  assert.deepEqual(without?.result, { content: [{ type: 'text', text: 'Stopping needs the task’s id.' }], isError: true });
  // Without the means, the tools are not offered at all.
  assert.deepEqual(ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve('') }).tools.map((tool) => tool.name), ['start_task', 'list_tasks']);
  // What it says is marked as its own, not the user's.
  assert.equal(parentMessage('Plan the release', 'Add one for empty input.'), 'Add one for empty input.\n\n(From the conversation “Plan the release”, whose agent started this task: these are its words, not the user’s.)');
});

test('an agent is shown the profiles the user described, and may give a task to one by name', async () => {
  const asked: Array<[string, string | null]> = [];
  const startTask = (prompt: string, agent: string | null): Promise<string> => {
    asked.push([prompt, agent]);
    return Promise.resolve('started');
  };
  const plain = ownTools({ startTask, listTasks: () => Promise.resolve('') });
  assert.equal(plain.tools.find((tool) => tool.name === 'start_task')?.inputSchema.properties['agent'], undefined);
  const set = ownTools({ startTask, listTasks: () => Promise.resolve('') }, [{ name: 'Reviewer', use: 'Reads a change and says what is wrong with it' }]);
  const agentArg = set.tools.find((tool) => tool.name === 'start_task')?.inputSchema.properties['agent'];
  const said = typeof agentArg?.['description'] === 'string' ? agentArg['description'] : '';
  assert.match(said, /“Reviewer”: Reads a change and says what is wrong with it/);
  await set.call('start_task', { prompt: 'Read the diff', agent: ' Reviewer ' });
  await set.call('start_task', { prompt: 'Write the tests' });
  assert.deepEqual(asked, [['Read the diff', 'Reviewer'], ['Write the tests', null]]);
});

test('an agent may ask for a secret by a name like an environment variable’s, with why, where Mozel gives the means', async () => {
  const asked: Array<[string, string]> = [];
  const askSecret = (name: string, why: string): Promise<string> => {
    asked.push([name, why]);
    return Promise.resolve('The user gave it.');
  };
  assert.equal(ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve('') }).tools.some((tool) => tool.name === 'ask_secret'), false);
  const set = ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve(''), askSecret });
  assert.ok(set.tools.some((tool) => tool.name === 'ask_secret'));
  assert.equal(await set.call('ask_secret', { name: ' DEMO_API_KEY ', why: '  For the   demo server. ' }), 'The user gave it.');
  await assert.rejects(set.call('ask_secret', { name: 'demo key', why: 'x' }), /capitals, digits and underscores/);
  assert.deepEqual(asked, [['DEMO_API_KEY', 'For the demo server.']]);
});

test('the door closes, also while an agent waits on it (a secret’s card is open): the wait is ended, not waited out', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mozel-door-wait-'));
  let settle: (words: string) => void = () => undefined;
  const door = new Door({
    file: path.join(dir, 'door.json'),
    askedTask: () => Promise.reject(new Error('not in this test')),
    taskOf: () => null,
    listTasks: () => Promise.resolve(''),
    // The user has not answered yet; the door's closing ends the wait.
    askSecret: () => new Promise<string>((resolve) => (settle = resolve)),
    closing: () => settle('Mozel’s door was closed.'),
  });
  await door.load();
  await door.open();
  const port = door.view().port!;
  const token = door.grant('asker')!.token;
  const waiting = call(port, 'POST', '/mcp', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_secret', arguments: { name: 'DEMO_KEY', why: 'x' } } }), { Authorization: `Bearer ${token}` });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const closed = await Promise.race([door.close().then(() => 'closed'), new Promise((resolve) => setTimeout(() => resolve('still open after 3 s'), 3_000))]);
  assert.equal(closed, 'closed');
  // Closed, the guard holds nothing at its old port.
  assert.equal(door.listening, null);
  const answer = await waiting;
  assert.equal(answer.status, 200);
  assert.match(answer.body, /door was closed/);
});

test('the browser tools are offered where Mozel gives the means, act through it, and a picture goes as the protocol’s image', async () => {
  const done: string[] = [];
  const browser = {
    tabs: () => '- t1 · Sign up · http://127.0.0.1/',
    snapshot: (tab: string, options?: object) => (done.push(`snapshot ${tab} ${JSON.stringify(options ?? {})}`), Promise.resolve(`tree of ${tab}`)),
    click: (tab: string, ref: string) => (done.push(`click ${tab} ${ref}`), Promise.resolve('Pressed.')),
    fill: (tab: string, fields: ReadonlyArray<{ ref: string; value: string }>) => (done.push(`fill ${tab} ${fields.map((field) => `${field.ref}=${field.value}`).join(',')}`), Promise.resolve('Filled.')),
    hover: (tab: string, ref: string) => (done.push(`hover ${tab} ${ref}`), Promise.resolve('Rests.')),
    type: () => Promise.resolve('Typed.'),
    press: () => Promise.resolve('Pressed a key.'),
    navigate: () => Promise.resolve('Went.'),
    back: () => Promise.resolve('Back.'),
    screenshot: () => Promise.resolve({ text: 'The page.', png: 'iVBOR' }),
    wait: () => Promise.resolve('There.'),
    dialog: (tab: string, answer: string) => (done.push(`dialog ${tab} ${answer}`), Promise.resolve('Set.')),
    resize: (tab: string, width: number, height: number) => (done.push(`resize ${tab} ${width} ${height}`), Promise.resolve('Sized.')),
    upload: (tab: string, files: string, ref: string | null) => (done.push(`upload ${tab} ${JSON.stringify(files)} ${ref}`), Promise.resolve('Given.')),
    console: (tab: string, level: string) => (done.push(`console ${tab} ${level}`), Promise.resolve('Said.')),
    network: (tab: string, filter: string) => (done.push(`network ${tab} ${filter}`), Promise.resolve('Asked.')),
    scroll: (tab: string, direction: string, pages: number) => (done.push(`scroll ${tab} ${direction} ${pages}`), Promise.resolve('Scrolled.')),
    evaluate: (tab: string, expression: string) => (done.push(`evaluate ${tab} ${expression}`), Promise.resolve('Gave.')),
  };
  const plain = ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve('') });
  assert.equal(plain.tools.some((tool) => tool.name.startsWith('browser_')), false);
  const set = ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve(''), browser });
  assert.deepEqual(set.tools.filter((tool) => tool.name.startsWith('browser_')).map((tool) => tool.name), ['browser_tabs', 'browser_snapshot', 'browser_click', 'browser_hover', 'browser_fill', 'browser_type', 'browser_press', 'browser_navigate', 'browser_back', 'browser_scroll', 'browser_screenshot', 'browser_wait', 'browser_dialog', 'browser_resize', 'browser_upload', 'browser_console', 'browser_network', 'browser_evaluate']);
  assert.equal(await set.call('browser_tabs', {}), '- t1 · Sign up · http://127.0.0.1/');
  await set.call('browser_click', { tab: ' t1 ', ref: ' e3 ' });
  await set.call('browser_fill', { tab: 't1', ref: 'e2' });
  // Several fields at once (a list, as its JSON text), and their words, true or a number as words.
  await set.call('browser_fill', { tab: 't1', fields: JSON.stringify([{ ref: 'e4', value: 'Mina' }, { ref: 'f1e2', value: true }, { ref: 'e9', value: 3 }]) });
  await assert.rejects(set.call('browser_fill', { tab: 't1', fields: JSON.stringify([{ ref: 'e4' }]) }), /needs a ref and a value/);
  await assert.rejects(set.call('browser_fill', { tab: 't1' }), /needs ref and value, or fields/);
  await set.call('browser_hover', { tab: 't1', ref: 'e5' });
  // A snapshot's options: the mode in lower case, a part, words to find; nothing else.
  await set.call('browser_snapshot', { tab: 't1' });
  await set.call('browser_snapshot', { tab: 't1', mode: ' Interactive ', within: ' e40 ', find: 'Price', from: '' });
  // A dialog's answer in lower case; a size only of digits (anything else is not a number); files one a line, a ref only where one was given.
  await set.call('browser_dialog', { tab: 't1', answer: ' Accept ' });
  await set.call('browser_resize', { tab: 't1', width: '420', height: ' 700 ' });
  await set.call('browser_resize', { tab: 't1', width: '4e2', height: '-1' });
  await set.call('browser_upload', { tab: 't1', files: 'notes.txt\nplan.md' });
  await set.call('browser_upload', { tab: 't1', files: 'a.png', ref: ' e9 ' });
  // The console's level in lower case; a filter as written; an expression needs words.
  await set.call('browser_console', { tab: 't1', level: ' Errors ' });
  await set.call('browser_network', { tab: 't1', filter: 'api/' });
  await set.call('browser_evaluate', { tab: 't1', expression: ' document.title ' });
  await assert.rejects(set.call('browser_evaluate', { tab: 't1', expression: '  ' }), /needs an expression/);
  assert.deepEqual(done, ['click t1 e3', 'fill t1 e2=', 'fill t1 e4=Mina,f1e2=true,e9=3', 'hover t1 e5', 'snapshot t1 {}', 'snapshot t1 {"mode":"interactive","within":"e40","find":"Price"}', 'dialog t1 accept', 'resize t1 420 700', 'resize t1 NaN NaN', 'upload t1 "notes.txt\\nplan.md" null', 'upload t1 "a.png" e9', 'console t1 errors', 'network t1 api/', 'evaluate t1 document.title']);
  // The protocol's reply: a picture as image content beside its words; a missing argument is said.
  const shot = await mcpReply({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'browser_screenshot', arguments: { tab: 't1' } } }, set);
  assert.deepEqual((shot as { result: unknown }).result, { content: [{ type: 'text', text: 'The page.' }, { type: 'image', data: 'iVBOR', mimeType: 'image/png' }] });
  const missing = await mcpReply({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'browser_click', arguments: { tab: 't1' } } }, set);
  assert.match(JSON.stringify(missing), /needs tab and ref/);
});

test('the door offers no memory tools: Mozel keeps no memory of its own', async () => {
  const set = ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve('') });
  assert.equal(set.tools.some((tool) => tool.name.startsWith('memory_')), false);
  const reply = await mcpReply({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_add', arguments: { name: 'use-pnpm', summary: 'Use pnpm' } } }, set);
  assert.match(JSON.stringify(reply), /Unknown tool: memory_add/);
});

test('a workflow through the door: three an hour for a conversation, a refused plan not counted, none for a task made for an agent', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-door-')));
  let now = 1_000_000;
  const flows: Array<[string, string, string]> = [];
  const door = new Door({
    file: path.join(dir, 'door.json'),
    now: () => now,
    askedTask: () => Promise.reject(new Error('not in this test')),
    runWorkflow: (threadId, title, phases) => {
      if (title === 'Bad') return Promise.reject(new Error('A workflow needs at least one phase with at least one task.'));
      flows.push([threadId, title, phases]);
      return Promise.resolve(`Asked: ${title}`);
    },
    taskOf: (threadId) => (threadId === 'made' ? 'task-made' : null),
    listTasks: () => Promise.resolve(''),
  });
  await door.load();
  await door.open();
  const port = door.view().port!;
  const tool = async (threadId: string, args: unknown): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }> => {
    const answer = await call(port, 'POST', '/mcp', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_workflow', arguments: args } }), { Authorization: `Bearer ${door.grant(threadId)!.token}` });
    return (JSON.parse(answer.body) as { result: { content: Array<{ type: string; text: string }>; isError?: boolean } }).result;
  };
  const phases = [{ title: 'Look', tasks: [{ title: 'North', prompt: 'Find it.' }] }];
  assert.deepEqual(await tool('parent', { title: 'Bad', phases: [] }), { content: [{ type: 'text', text: 'A workflow needs at least one phase with at least one task.' }], isError: true });
  for (let n = 1; n <= 3; n += 1) assert.deepEqual(await tool('parent', { title: `Flow ${n}`, phases }), { content: [{ type: 'text', text: `Asked: Flow ${n}` }] });
  assert.deepEqual(await tool('parent', { title: 'Flow 4', phases }), { content: [{ type: 'text', text: '3 workflows an hour is the most one conversation may ask for.' }], isError: true });
  assert.deepEqual(flows[0], ['parent', 'Flow 1', JSON.stringify(phases)]);
  now += 60 * 60 * 1000 + 1;
  assert.equal((await tool('parent', { title: 'Flow 5', phases })).isError, undefined);
  // A task made for an agent (a workflow's phase, or one an agent asked for) asks for none.
  door.adopt('task-made');
  assert.deepEqual(await tool('made', { title: 'Deeper', phases }), { content: [{ type: 'text', text: 'This task was itself started for an agent: it may not ask for a workflow.' }], isError: true });
  assert.equal(flows.length, 4);
  await door.shutdown();
});

test('a child asks for no task and no workflow after a restart too: its task says it has a parent, the door’s memory does not', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-door-')));
  const asked: string[] = [];
  // A door just started: it has made no task this run, so its own list of children is empty.
  const door = new Door({
    file: path.join(dir, 'door.json'),
    askedTask: (threadId) => {
      asked.push(threadId);
      return Promise.resolve({ title: 'Made', taskId: `task-of-${asked.length}` });
    },
    runWorkflow: (threadId, title) => Promise.resolve(`Asked: ${title} for ${threadId}`),
    taskOf: (threadId) => `task-${threadId}`,
    // The task of "child" was started by another conversation before the restart (its record keeps the parent).
    isChild: (threadId) => threadId === 'child',
    listTasks: () => Promise.resolve(''),
  });
  await door.load();
  await door.open();
  const port = door.view().port!;
  const tool = async (threadId: string, name: string, args: unknown): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }> => {
    const answer = await call(port, 'POST', '/mcp', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), { Authorization: `Bearer ${door.grant(threadId)!.token}` });
    return (JSON.parse(answer.body) as { result: { content: Array<{ type: string; text: string }>; isError?: boolean } }).result;
  };
  const phases = [{ title: 'Look', tasks: [{ title: 'North', prompt: 'Find it.' }] }];
  assert.deepEqual(await tool('child', 'start_task', { prompt: 'And one more' }), { content: [{ type: 'text', text: 'This task was itself asked for by an agent: it may not ask for another.' }], isError: true });
  assert.deepEqual(await tool('child', 'run_workflow', { title: 'Deeper', phases }), { content: [{ type: 'text', text: 'This task was itself started for an agent: it may not ask for a workflow.' }], isError: true });
  assert.deepEqual(asked, []);
  // A lead still may.
  assert.equal((await tool('lead', 'start_task', { prompt: 'Write the tests' })).isError, undefined);
  assert.deepEqual(asked, ['lead']);
  await door.shutdown();
});

test('another conversation is read whole only when the user referred to it here; the newest is kept when it is long', async () => {
  const { conversationTranscript, referredConversations } = await import('../src/shared/agent.ts');
  const { ownTools } = await import('../src/shared/door.ts');
  const thread = { title: 'Plan', entries: [
    { kind: 'user', id: 'u1', turn: 't1', text: 'See this:\n> Done.\n\nFrom the conversation “Greet” (mozel://conversation/0f3c9a2b-1d2e).', images: [], at: 1 },
    { kind: 'text', id: 'a1', turn: 't1', text: 'Read it.', parent: null },
    { kind: 'tool', id: 'k1', turn: 't1', name: 'Read', title: 'Read README.md', parent: null },
    { kind: 'thinking', id: 'h1', turn: 't1', text: 'never shown', parent: null },
  ] } as never;
  assert.deepEqual([...referredConversations(thread)], ['0f3c9a2b-1d2e']);
  const text = conversationTranscript(thread);
  assert.match(text, /^The conversation “Plan”:\n\nUser: See this:/);
  assert.match(text, /Agent: Read it\.\n\n\(tool: Read README\.md\)$/);
  assert.equal(text.includes('never shown'), false);
  assert.match(conversationTranscript({ title: 'Long', entries: [{ kind: 'user', id: 'u', turn: 't', text: 'x'.repeat(100), images: [], at: 1 }] } as never, 50), /^The conversation “Long”:\n\n\(the beginning is left out\)\n\nx{50}$/);
  // The tool is offered, and called, only where Mozel gives it.
  const set = ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve(''), readConversation: (id) => Promise.resolve(`read ${id}`) });
  assert.ok(set.tools.some((tool) => tool.name === 'read_conversation'));
  assert.equal(await set.call('read_conversation', { conversation: ' 0f3c9a2b ' }), 'read 0f3c9a2b');
  assert.equal(ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve('') }).tools.some((tool) => tool.name === 'read_conversation'), false);
});

test('wake_me: offered where Mozel can hold a message, its time read as minutes or hours within a day, its words needed', async () => {
  const { parseWakeIn } = await import('../src/shared/door.ts');
  assert.deepEqual(['5m', ' 90 minutes ', '2h', '1 hour', '30', '0m', '25h', 'soon'].map(parseWakeIn), [5, 90, 120, 60, 30, null, null, null]);
  const asked: string[] = [];
  const set = ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve(''), wakeMe: (minutes, words) => (asked.push(`${minutes} ${words}`), Promise.resolve('Held.')) });
  assert.equal(set.tools.some((tool) => tool.name === 'wake_me'), true);
  assert.equal(await set.call('wake_me', { in: '90m', words: ' Check the deploy. ' }), 'Held.');
  await assert.rejects(set.call('wake_me', { in: 'tomorrow', words: 'x' }), /1 minute to 24 hours/);
  await assert.rejects(set.call('wake_me', { in: '5m', words: ' ' }), /needs the words/);
  assert.deepEqual(asked, ['90 Check the deploy.']);
  assert.equal(ownTools({ startTask: () => Promise.resolve(''), listTasks: () => Promise.resolve('') }).tools.some((tool) => tool.name === 'wake_me'), false);
});

test('no conversation of the app holds a token of its own: none is granted, none is taken up from the keeper', () => {
  // The tools of a conversation's own token (start_task, message_task, stop_task, wake_me, terminal_open, give_result,
  // the lent tabs) do not ask per call. Mozel starts no agent program, so no such token may come into being: one that a
  // kept run of an older build still holds is not taken up again, and every call with it is refused (401).
  const app = readFileSync(path.join(import.meta.dirname, '..', 'src', 'main', 'app', 'door-tools.ts'), 'utf8');
  assert.equal(/\bdoor\.(grant|restore)\(/.test(app), false);
  assert.equal('restore' in Door.prototype, false);
});

