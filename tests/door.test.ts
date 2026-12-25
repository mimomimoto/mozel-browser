// The door: who is let in, what a call is turned into, the few messages of the Model Context Protocol it answers
// (shared/door.ts), and the server itself, called over this machine's loopback as another program would call it
// (main/door.ts). Nothing here leaves the machine.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Door } from '../src/main/door.ts';
import { BROWSER_TOOLS, browserCall, fromBrowser, MCP_VERSIONS, mcpReply, refusedForDoor, thisMachine, type McpToolSet } from '../src/shared/door.ts';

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

/** A made-up set of tools: "say" needs its words, any other needs nothing. */
function toolSet(does: Record<string, (args: Record<string, string>) => Promise<string>>): McpToolSet {
  return {
    tools: Object.keys(does).map((name) => ({
      name,
      description: `Made up for this test: ${name}.`,
      inputSchema: { type: 'object', properties: name === 'say' ? { words: { type: 'string', description: 'The words.' } } : {}, ...(name === 'say' ? { required: ['words'] } : {}), additionalProperties: false },
      ...(name === 'say' ? { missing: '“say” needs words.' } : {}),
    })),
    call: (name, args) => does[name]!(args),
  };
}

test('the protocol’s own rules: the version is agreed, a request without “2.0” or with a null id is refused, an answer from the client wants none', async () => {
  const ask = (message: unknown): Promise<unknown> => mcpReply(message, toolSet({}));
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
  const set = toolSet({
    say: (args) => {
      calls.push(args['words']!);
      return args['words'] === 'boom' ? Promise.reject(new Error('Not now')) : Promise.resolve(`Said “${args['words']}”`);
    },
    look: () => Promise.resolve('Nothing there'),
  });
  const ask = (method: string, params?: unknown, id: number | string = 1): Promise<unknown> => mcpReply({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }, set);
  assert.deepEqual(await ask('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } }), { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'mozel', title: 'Mozel', version: '1' } } });
  assert.deepEqual(await ask('ping', undefined, 'p'), { jsonrpc: '2.0', id: 'p', result: {} });
  const list = (await ask('tools/list')) as { result: { tools: Array<{ name: string; inputSchema: unknown }> } };
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ['say', 'look']);
  // What a tool answers without its words is Mozel's own: it is not listed.
  assert.equal(JSON.stringify(list).includes('“say” needs'), false);
  assert.deepEqual(await ask('tools/call', { name: 'say', arguments: { words: 'Hello', more: 'not asked for' } }), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Said “Hello”' }] } });
  assert.deepEqual(await ask('tools/call', { name: 'look', arguments: {} }), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Nothing there' }] } });
  // A tool that cannot do it says so in its result; a call without what it needs never reaches the tool.
  assert.deepEqual(await ask('tools/call', { name: 'say', arguments: { words: 'boom' } }), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'Not now' }], isError: true } });
  assert.deepEqual(await ask('tools/call', { name: 'say', arguments: {} }), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '“say” needs words.' }], isError: true } });
  assert.deepEqual(calls, ['Hello', 'boom']);
  assert.deepEqual(await ask('tools/call', { name: 'delete_everything', arguments: {} }), { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Unknown tool: delete_everything' } });
  assert.deepEqual(await ask('resources/list'), { jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found: resources/list' } });
  // A notification wants no answer; what is no message at all is said to be none.
  assert.equal(await mcpReply({ jsonrpc: '2.0', method: 'notifications/initialized' }, set), null);
  assert.deepEqual(await mcpReply('hello', set), { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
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

test('the door: closed unless opened, at the port it had; only its one address answers, only by POST, and no page is let in', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-door-')));
  const file = path.join(dir, 'door.json');
  // What else stands in its file is not read, and not written back.
  writeFileSync(file, JSON.stringify({ version: 1, port: 0, keys: [{ token: 'a'.repeat(48) }] }));
  const door = new Door({ file });
  await door.load();
  // Closed: no port. What the web sessions' second guard holds: nothing while closed, its port while open.
  assert.deepEqual(door.view(), { open: false, port: null });
  assert.equal(door.listening, null);

  await door.open();
  const port = door.view().port!;
  assert.equal(door.listening, port);
  for (const target of ['/', '/token', '/register', `/hook/${'0'.repeat(64)}`]) assert.equal((await call(port, 'POST', target, '{}')).status, 404, target);
  for (const target of ['/', '/mcp', '/authorize?client_id=x', '/.well-known/oauth-protected-resource']) assert.equal((await call(port, 'GET', target)).status, 405, target);
  // Not let in: a page (it says that it is one), a name from elsewhere that resolves here, whoever has no key or another one.
  assert.equal((await call(port, 'POST', '/mcp', '{}', { Origin: 'https://example.com' })).status, 403);
  assert.equal((await call(port, 'POST', '/mcp', '{}', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await call(port, 'POST', '/mcp', '{}', { Host: `evil.example:${port}` })).status, 403);
  assert.equal((await call(port, 'POST', '/mcp', '{}')).status, 401);
  assert.equal((await call(port, 'POST', '/mcp', '{}', { Authorization: `Bearer ${'a'.repeat(48)}` })).status, 401);

  // The port is kept in the profile's file and taken again.
  await door.shutdown();
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 1, port });
  const again = new Door({ file });
  await again.load();
  await again.open();
  assert.equal(again.view().port, port);
  await again.shutdown();
});

test('the door is as it was last told, also in a hurry: closed while it was still opening, or opened twice, nothing goes on listening', async () => {
  const listens = (port: number): Promise<boolean> =>
    new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port }, () => resolve(true));
      socket.once('error', () => resolve(false));
      socket.once('connect', () => socket.destroy());
    });
  const free = async (): Promise<number> => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
  };
  for (const twice of [false, true]) {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'mozel-door-hurry-')), 'door.json');
    const port = await free();
    writeFileSync(file, JSON.stringify({ version: 1, port }));
    const door = new Door({ file });
    await door.load();
    const opening = twice ? [door.open(), door.open()] : [door.open()];
    if (twice) await Promise.all(opening);
    assert.equal(door.isOpen, twice);
    await door.close();
    await Promise.all(opening);
    assert.equal(door.isOpen, false);
    assert.equal(await listens(port), false, twice ? 'opened twice, one goes on listening' : 'closed as it opened, it listens');
  }
});

test('the browser tools take their arguments as an agent writes them, and a picture goes as the protocol’s image', async () => {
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
    console: (tab: string, level: string) => (done.push(`console ${tab} ${level}`), Promise.resolve('Said.')),
    network: (tab: string, filter: string) => (done.push(`network ${tab} ${filter}`), Promise.resolve('Asked.')),
    scroll: (tab: string, direction: string, pages: number) => (done.push(`scroll ${tab} ${direction} ${pages}`), Promise.resolve('Scrolled.')),
    evaluate: (tab: string, expression: string) => (done.push(`evaluate ${tab} ${expression}`), Promise.resolve('Gave.')),
  };
  const set: McpToolSet = { tools: BROWSER_TOOLS, call: (name, args) => browserCall(browser, name, args) ?? Promise.reject(new Error(`No tool ${name}`)) };
  assert.deepEqual(set.tools.map((tool) => tool.name), ['browser_tabs', 'browser_snapshot', 'browser_click', 'browser_hover', 'browser_fill', 'browser_type', 'browser_press', 'browser_navigate', 'browser_back', 'browser_scroll', 'browser_screenshot', 'browser_wait', 'browser_dialog', 'browser_resize', 'browser_console', 'browser_network', 'browser_evaluate']);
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
  // A dialog's answer in lower case; a size only of digits (anything else is not a number).
  await set.call('browser_dialog', { tab: 't1', answer: ' Accept ' });
  await set.call('browser_resize', { tab: 't1', width: '420', height: ' 700 ' });
  await set.call('browser_resize', { tab: 't1', width: '4e2', height: '-1' });
  // The console's level in lower case; a filter as written; an expression needs words.
  await set.call('browser_console', { tab: 't1', level: ' Errors ' });
  await set.call('browser_network', { tab: 't1', filter: 'api/' });
  await set.call('browser_evaluate', { tab: 't1', expression: ' document.title ' });
  await assert.rejects(set.call('browser_evaluate', { tab: 't1', expression: '  ' }), /needs an expression/);
  assert.deepEqual(done, ['click t1 e3', 'fill t1 e2=', 'fill t1 e4=Mina,f1e2=true,e9=3', 'hover t1 e5', 'snapshot t1 {}', 'snapshot t1 {"mode":"interactive","within":"e40","find":"Price"}', 'dialog t1 accept', 'resize t1 420 700', 'resize t1 NaN NaN', 'console t1 errors', 'network t1 api/', 'evaluate t1 document.title']);
  // The protocol's reply: a picture as image content beside its words; a missing argument is said.
  const shot = await mcpReply({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'browser_screenshot', arguments: { tab: 't1' } } }, set);
  assert.deepEqual((shot as { result: unknown }).result, { content: [{ type: 'text', text: 'The page.' }, { type: 'image', data: 'iVBOR', mimeType: 'image/png' }] });
  const missing = await mcpReply({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'browser_click', arguments: { tab: 't1' } } }, set);
  assert.match(JSON.stringify(missing), /needs tab and ref/);
});
