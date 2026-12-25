// The door for T3 Code's agents: the bridge's key and its
// switch, who a call says it is and what it is let do (only the tabs lent to its thread), the bridge itself run as
// Claude Code or Codex run it (sh, curl and plutil against a stand-in for the door), the lines written into an agent's
// settings, and which lent tabs read as driven. Nothing here leaves the machine.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AgentBrowser } from '../src/main/agent-browser.ts';
import { Door } from '../src/main/door.ts';
import { Driving } from '../src/main/driving.ts';
import { BRIDGE_MARK, BRIDGE_SCRIPT, bridgePaths, installBridge } from '../src/main/mozel-bridge.ts';
import { BROWSER_TOOLS, type BrowserTools } from '../src/shared/door.ts';
import { claudeEntry, codexLines, NO_THREAD, orcaOfHeader, threadOfHeader, withClaudeEntry, withCodexEntry, type T3Caller } from '../src/shared/t3-door.ts';
import { WINDOW_TOOL_LIST, type MozelOps } from '../src/shared/mozel-mcp.ts';

interface Answer {
  status: number;
  body: string;
}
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
const rpc = (method: string, params: unknown = {}, id: number | string = 1): string => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const tool = (name: string, args: Record<string, string> = {}): string => rpc('tools/call', { name, arguments: args });
const words = (answer: Answer): { text: string; isError: boolean } => {
  const result = (JSON.parse(answer.body) as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
  return { text: result.content[0]!.text, isError: result.isError === true };
};

/** A Door with nothing but what the bridge needs; `callers` says who each T3 thread is. */
function makeDoor(file: string, caller: (thread: string | null, over: AbortSignal) => T3Caller, orca?: (session: string) => T3Caller): Door {
  return new Door({
    file,
    t3Caller: caller,
    ...(orca ? { orcaCaller: orca } : {}),
  });
}

/** Browser tools that answer from a list of lent tabs, as AgentBrowser would, with every call kept. */
function fakeBrowser(lent: string[], calls: string[]): BrowserTools {
  const act = (name: string) => (tab: string): Promise<string> => {
    if (!lent.includes(tab)) return Promise.reject(new Error('That tab is not lent to you: browser_tabs names the ones that are.'));
    calls.push(`${name} ${tab}`);
    return Promise.resolve(`${name} done on ${tab}`);
  };
  return {
    tabs: () => lent.map((tab) => `- ${tab} · Page · http://127.0.0.1/`).join('\n'),
    snapshot: act('snapshot'),
    click: act('click'),
    hover: act('hover'),
    fill: act('fill'),
    type: act('type'),
    press: act('press'),
    navigate: act('navigate'),
    back: act('back'),
    screenshot: act('screenshot'),
    wait: act('wait'),
    dialog: act('dialog'),
    resize: act('resize'),
    console: act('console'),
    network: act('network'),
    scroll: act('scroll'),
    evaluate: act('evaluate'),
  };
}

test('the bridge has a key of its own, made when it is first asked for with the door open and the bridge on, and kept', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-door-')));
  const file = path.join(dir, 'door.json');
  const door = makeDoor(file, () => ({ refused: 'x' }));
  await door.load();
  door.setReach({ bridge: true });
  // Closed: nothing to reach.
  assert.equal(door.bridgeAccess(), null);
  await door.open();
  const access = door.bridgeAccess()!;
  assert.equal(access.url, `http://127.0.0.1:${door.view().port}/mcp`);
  assert.match(access.token, /^[0-9a-f]{48}$/);
  assert.equal(door.bridgeAccess()!.token, access.token);
  // Off: no access is handed out (and its calls are refused, below).
  door.setReach({ bridge: false });
  assert.equal(door.bridgeAccess(), null);
  await door.shutdown();
  // Never told to the page, and kept in the door's file for the next start.
  assert.equal(JSON.stringify(door.view()).includes(access.token), false);
  assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { bridge: string }).bridge, access.token);
  const again = makeDoor(file, () => ({ refused: 'x' }));
  await again.load();
  again.setReach({ bridge: true });
  await again.open();
  assert.equal(again.bridgeAccess()!.token, access.token);
  await again.shutdown();
});

test('a call through the bridge: refused off, from a page, without a thread or for one Mozel does not know; else only the tabs lent to its thread', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-t3-door-')));
  const calls: string[] = [];
  const asked: Array<string | null> = [];
  const door = makeDoor(path.join(dir, 'door.json'), (thread) => {
    asked.push(thread);
    if (thread === null) return { refused: NO_THREAD };
    if (thread !== 'thread-a') return { refused: `Mozel knows no T3 Code thread “${thread}”.` };
    return { threadId: 't3-thread-a', title: 'Crawl', browser: fakeBrowser(['tab-1'], calls) };
  });
  await door.load();
  door.setReach({ bridge: true });
  await door.open();
  const port = door.view().port!;
  const token = door.bridgeAccess()!.token;
  const auth = { Authorization: `Bearer ${token}` };
  const as = (thread: string): Record<string, string> => ({ ...auth, 'X-Mozel-Thread': thread });

  // The handshake and the list, without a thread too: the tools are listed, so that the agent knows them and is told why not.
  const hello = await call(port, 'POST', '/mcp', rpc('initialize', { protocolVersion: '2025-06-18' }), auth);
  assert.equal(hello.status, 200);
  const listed = (JSON.parse((await call(port, 'POST', '/mcp', rpc('tools/list'), auth)).body) as { result: { tools: Array<{ name: string; description: string }> } }).result.tools;
  // The browser tools, then Mozel's window tools.
  assert.deepEqual(listed.map((one) => one.name), [...BROWSER_TOOLS.map((one) => one.name), ...WINDOW_TOOL_LIST.map((one) => one.name)]);
  // browser_evaluate asks in Mozel's card.
  assert.match(listed.find((one) => one.name === 'browser_evaluate')!.description, /^Run a JavaScript expression/);
  // No thread, a thread Mozel does not know, a header that is no id: refused in words.
  assert.deepEqual(words(await call(port, 'POST', '/mcp', tool('browser_tabs'), auth)), { text: NO_THREAD, isError: true });
  assert.deepEqual(words(await call(port, 'POST', '/mcp', tool('browser_tabs'), as('thread-b'))), { text: 'Mozel knows no T3 Code thread “thread-b”.', isError: true });
  assert.deepEqual(words(await call(port, 'POST', '/mcp', tool('browser_tabs'), as('a b; rm'))), { text: NO_THREAD, isError: true });
  // Its own thread: the tabs lent to it, and a tool on one of them; a tab not lent is refused, as AgentBrowser refuses it.
  assert.equal(words(await call(port, 'POST', '/mcp', tool('browser_tabs'), as('thread-a'))).text, '- tab-1 · Page · http://127.0.0.1/');
  assert.deepEqual(words(await call(port, 'POST', '/mcp', tool('browser_snapshot', { tab: 'tab-1' }), as('thread-a'))), { text: 'snapshot done on tab-1', isError: false });
  assert.deepEqual(words(await call(port, 'POST', '/mcp', tool('browser_snapshot', { tab: 'tab-2' }), as('thread-a'))), { text: 'That tab is not lent to you: browser_tabs names the ones that are.', isError: true });
  // What would ask the user is never done unasked: code with no card to ask in (no window tools here) is refused.
  const evaluated = words(await call(port, 'POST', '/mcp', tool('browser_evaluate', { tab: 'tab-1', expression: 'document.title' }), as('thread-a')));
  assert.equal(evaluated.isError, true);
  assert.equal(evaluated.text, 'Mozel’s window tools are not given here.');
  assert.deepEqual(calls, ['snapshot tab-1']);

  // A page is not let in, with the key or without; another key is not the bridge's (a token the door does not know:
  // 401); no other way in is there.
  assert.equal((await call(port, 'POST', '/mcp', tool('browser_tabs'), { ...as('thread-a'), Origin: 'https://example.com' })).status, 403);
  assert.equal((await call(port, 'POST', '/mcp', tool('browser_tabs'), { ...as('thread-a'), 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await call(port, 'POST', '/mcp', tool('browser_tabs'), { Authorization: `Bearer ${'0'.repeat(48)}`, 'X-Mozel-Thread': 'thread-a' })).status, 401);
  assert.equal((await call(port, 'POST', `/hook/${'0'.repeat(64)}`, '{}')).status, 404);
  assert.equal((await call(port, 'GET', '/.well-known/oauth-protected-resource')).status, 405);
  assert.equal(words(await call(port, 'POST', '/mcp', tool('browser_tabs'), as('thread-a'))).isError, false);
  // The bridge off, the door open: the bridge's key is refused, in words.
  door.setReach({ bridge: false });
  const off = await call(port, 'POST', '/mcp', tool('browser_tabs'), as('thread-a'));
  assert.equal(off.status, 403);
  assert.match(off.body, /Mozel’s tools for agents are off/);
  await door.shutdown();
  assert.ok(asked.includes(null) && asked.includes('thread-a'));
});

test('a card goes with whoever asked: the agent’s program ended, the tools turned off, the door closed; a later change is asked anew', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-door-over-')));
  const asked: string[] = [];
  const opened: string[] = [];
  /** Main's card: it stands until it is answered, or its call is over. */
  let answer: (words: 'once' | 'conversation' | 'late') => void = () => undefined;
  const door = makeDoor(path.join(dir, 'door.json'), (thread, over) => ({
    threadId: `t3-${thread}`,
    title: 'Fix login',
    browser: fakeBrowser([], []),
    mozel: {
      state: () => ({ window: { private: false } }),
      openTab: (url: string) => Promise.resolve(opened.push(url)).then(() => `Opened ${url}`),
      ask: () =>
        new Promise((resolve) => {
          asked.push(thread!);
          answer = resolve;
          over?.addEventListener('abort', () => resolve('late'));
        }),
      log: () => undefined,
    } as unknown as MozelOps,
  }));
  await door.load();
  await door.open();
  door.setReach({ bridge: true });
  const port = door.view().port!;
  const headers = { Authorization: `Bearer ${door.bridgeAccess()!.token}`, 'X-Mozel-Thread': 'th-1' };
  const until = async (test: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !test(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(test());
  };
  // The agent's program ends while its card is up: the connection breaks off.
  const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/mcp', headers: { 'Content-Type': 'application/json', ...headers } });
  req.on('error', () => undefined);
  req.end(tool('tab_open', { url: 'https://one.example/' }));
  await until(() => asked.length === 1);
  req.destroy();
  // Its card is gone: the conversation's next change is asked, not refused for one that still waits.
  await new Promise((resolve) => setTimeout(resolve, 150));
  const second = call(port, 'POST', '/mcp', tool('tab_open', { url: 'https://two.example/' }), headers);
  await until(() => asked.length === 2);
  // The tools are turned off while that one is up: it ends, and no answer to it is an allowance for later.
  door.setReach({ bridge: false });
  answer('conversation');
  assert.match(words(await second).text, /did not answer Mozel’s card in time: nothing was changed/);
  door.setReach({ bridge: true });
  const third = call(port, 'POST', '/mcp', tool('tab_open', { url: 'https://three.example/' }), headers);
  await until(() => asked.length === 3);
  // The door is closed while the third is up: it hears so before its connection ends.
  const closing = door.close();
  assert.match(words(await third).text, /nothing was changed/);
  await closing;
  assert.deepEqual(opened, []);
});

test('an Orca chat is named as Orca writes its session ids, and nothing else is taken for one', () => {
  assert.equal(orcaOfHeader('ab12-CD_34.x'), 'ab12-CD_34.x');
  assert.equal(orcaOfHeader(['s1', 's2']), 's1');
  for (const bad of ['', '.leading-dot', 'a b', 'a;b', 'x'.repeat(201), undefined]) assert.equal(orcaOfHeader(bad), null);
});

test('a thread is named as T3 writes its ids, and nothing else is taken for one', () => {
  assert.equal(threadOfHeader('2f1e5a7c-1d6e-4b7a-9d3e-2a4b5c6d7e8f'), '2f1e5a7c-1d6e-4b7a-9d3e-2a4b5c6d7e8f');
  assert.equal(threadOfHeader(['abc', 'def']), 'abc');
  for (const bad of [undefined, '', ' ', 'a b', 'a/b', 'x'.repeat(101), '$(id)']) assert.equal(threadOfHeader(bad), null, String(bad));
});

test('Mozel’s own guard holds: a tool on a tab not lent to the thread is refused before any page is touched', async () => {
  let touched = 0;
  const touch = () => {
    touched += 1;
    return null;
  };
  const browser = new AgentBrowser({
    lent: (threadId) => (threadId === 't3-a' ? [{ id: 'tab-1', title: 'Lent', url: 'http://127.0.0.1/' }] : []),
    contents: touch,
    wake: touch,
    load: () => Promise.resolve(),
    back: () => undefined,
    askingToLeave: () => false,
  });
  assert.equal(browser.tabs('t3-a'), '- tab-1 · Lent · http://127.0.0.1/');
  assert.match(browser.tabs('t3-b'), /^No tab is lent to you/);
  await assert.rejects(browser.snapshot('t3-b', 'tab-1'), /That tab is not lent to you/);
  await assert.rejects(browser.navigate('t3-a', 'tab-2', 'http://127.0.0.1/'), /That tab is not lent to you/);
  assert.equal(touched, 0);
});

// ----- the bridge, run as an agent runs it -----------------------------------------------------------------------------

interface Seen {
  body: string;
  auth: string | undefined;
  thread: string | undefined;
  orca: string | undefined;
}

/** A stand-in for the door: answers each request with its id, a notification with 202; `status` other than 200 refuses. */
async function standInDoor(status = 200): Promise<{ port: number; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      seen.push({ body, auth: req.headers.authorization, thread: req.headers['x-mozel-thread'] as string | undefined, orca: req.headers['x-mozel-orca-session'] as string | undefined });
      if (status !== 200) return void res.writeHead(status).end('Not let in');
      const message = JSON.parse(body) as { id?: unknown; method: string };
      if (message.id === undefined) return void res.writeHead(202).end();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { said: message.method } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return { port: typeof address === 'object' && address ? address.port : 0, seen, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/**
 * Runs the bridge with these lines on stdin; what it wrote on stdout, a line each. Its parent is a shell with `env` (the
 * `: ` after it keeps the shell from handing itself over), so that no parent's environment it might read is this
 * process's (which may hold a real T3 thread). `clean` starts it from a program that hands on an environment without it.
 */
function runBridge(script: string, lines: string[], env: Record<string, string | undefined>, clean = false): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const given = Object.fromEntries(Object.entries({ PATH: process.env['PATH'], HOME: process.env['HOME'], ...env }).filter((entry): entry is [string, string] => entry[1] !== undefined));
    // A program between (as Node is, which Claude Code is too) that hands on an environment without the thread: its own
    // environment is what the bridge reads back. (macOS shows no environment of a system program such as /bin/sh to `ps -E`.)
    const between = "const env = { ...process.env }; delete env.T3CODE_THREAD_ID; delete env.ORCA_AGENT_SESSION_ID; require('node:child_process').spawn('/bin/sh', [process.argv[1]], { stdio: 'inherit', env }).on('exit', (code) => process.exit(code ?? 0));";
    const child = clean ? spawn(process.execPath, ['-e', between, script], { env: given }) : spawn('/bin/sh', ['-c', '/bin/sh "$0"; :', script], { env: given });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', () => resolve(out.split('\n').filter((line) => line !== '')));
    child.stdin.end(lines.map((line) => `${line}\n`).join(''));
  });
}

test('the bridge relays each line to the door with its key and its thread, and answers what the door does not', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-bridge-')));
  const where = bridgePaths(dir);
  const door = await standInDoor();
  const token = 'c'.repeat(48);
  await installBridge({ url: `http://127.0.0.1:${door.port}/mcp`, token }, where);
  // Written for the user only, and marked as Mozel's; the key is beside it, never in it.
  assert.equal(statSync(where.dir).mode & 0o777, 0o700);
  assert.equal(statSync(where.config).mode & 0o777, 0o600);
  assert.equal(statSync(where.script).mode & 0o777, 0o700);
  assert.equal(readFileSync(where.script, 'utf8').split('\n')[1], BRIDGE_MARK);
  assert.equal(BRIDGE_SCRIPT.includes(token), false);

  const out = await runBridge(where.script, [rpc('initialize', {}, 1), '', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), rpc('tools/list', {}, 'two "quoted"')], { T3CODE_THREAD_ID: 'thread-a' });
  assert.deepEqual(out.map((line) => JSON.parse(line) as unknown), [
    { jsonrpc: '2.0', id: 1, result: { said: 'initialize' } },
    { jsonrpc: '2.0', id: 'two "quoted"', result: { said: 'tools/list' } },
  ]);
  assert.equal(door.seen.length, 3);
  assert.ok(door.seen.every((one) => one.auth === `Bearer ${token}` && one.thread === 'thread-a'));
  assert.deepEqual(JSON.parse(door.seen[0]!.body), { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });

  // Started by a program that hands on a clean environment: the thread is read from the parent's.
  door.seen.length = 0;
  await runBridge(where.script, [rpc('ping', {}, 3)], { T3CODE_THREAD_ID: 'thread-p' }, true);
  assert.equal(door.seen[0]?.thread, 'thread-p');
  // Neither: no thread is named (the door refuses its tools in words).
  door.seen.length = 0;
  await runBridge(where.script, [rpc('ping', {}, 4)], {});
  assert.equal(door.seen[0]?.thread ?? '', '');
  // A thread that is no id is not sent.
  door.seen.length = 0;
  await runBridge(where.script, [rpc('ping', {}, 5)], { T3CODE_THREAD_ID: 'a b;$(id)' });
  assert.equal(door.seen[0]?.thread ?? '', '');
  // An agent of Orca's: the chat Orca injected, from its own environment or its parent's; never one that is no id.
  door.seen.length = 0;
  await runBridge(where.script, [rpc('ping', {}, 9)], { ORCA_AGENT_SESSION_ID: 'sess_42.a' });
  assert.equal(door.seen[0]?.orca, 'sess_42.a');
  assert.equal(door.seen[0]?.thread ?? '', '');
  door.seen.length = 0;
  await runBridge(where.script, [rpc('ping', {}, 10)], { ORCA_AGENT_SESSION_ID: 'sess-p' }, true);
  assert.equal(door.seen[0]?.orca, 'sess-p');
  door.seen.length = 0;
  await runBridge(where.script, [rpc('ping', {}, 11)], { ORCA_AGENT_SESSION_ID: 'x;$(id)' });
  assert.equal(door.seen[0]?.orca ?? '', '');
  await door.close();

  // The door refuses, or is not there, or the key is missing: each request gets an error in words; a notification nothing.
  const shut = await standInDoor(403);
  writeFileSync(where.config, JSON.stringify({ url: `http://127.0.0.1:${shut.port}/mcp`, token }));
  const refused = (await runBridge(where.script, [rpc('tools/list', {}, 6), JSON.stringify({ jsonrpc: '2.0', method: 'x' })], { T3CODE_THREAD_ID: 'thread-a' })).map((line) => JSON.parse(line) as { id: number; error: { message: string } });
  assert.deepEqual(refused, [{ jsonrpc: '2.0', id: 6, error: { code: -32000, message: 'Not let in' } }]);
  await shut.close();
  const gone = (await runBridge(where.script, [rpc('tools/list', {}, 7)], {})).map((line) => JSON.parse(line) as { error: { message: string } });
  assert.match(gone[0]!.error.message, /^Mozel does not answer at its door/);
  const none = (await runBridge(where.script, [rpc('tools/list', {}, 8)], { MOZEL_BRIDGE_CONFIG: path.join(dir, 'nothing.json') })).map((line) => JSON.parse(line) as { error: { message: string } });
  assert.match(none[0]!.error.message, /^Mozel's tools are not set up here/);
});

// ----- the lines in an agent's settings ----------------------------------------------------------------------------------

test('Claude Code’s settings get the bridge under mcpServers, all else kept; another program’s mozel is left alone', () => {
  const bridge = '/Users/u/Library/Application Support/Mozel/door/mozel-mcp';
  const made = withClaudeEntry(null, bridge);
  assert.equal(made.change, 'added');
  assert.deepEqual(JSON.parse(made.text), { mcpServers: { mozel: claudeEntry(bridge) } });
  const before = JSON.stringify({ numStartups: 3, projects: { '/x': { a: 1 } }, mcpServers: { other: { command: 'x' } } }, null, 2);
  const added = withClaudeEntry(before, bridge);
  assert.deepEqual(JSON.parse(added.text), { numStartups: 3, projects: { '/x': { a: 1 } }, mcpServers: { other: { command: 'x' }, mozel: claudeEntry(bridge) } });
  assert.deepEqual(withClaudeEntry(added.text, bridge), { text: added.text, change: 'same' });
  // An older bridge of Mozel's (another profile) is put in its place; another program's is not touched.
  assert.equal(withClaudeEntry(withClaudeEntry(null, '/old/door/mozel-mcp').text, bridge).change, 'replaced');
  assert.throws(() => withClaudeEntry(JSON.stringify({ mcpServers: { mozel: { command: 'npx', args: ['mozel-server'] } } }), bridge), /another program/);
  assert.throws(() => withClaudeEntry('{ not json', bridge), /not JSON/);
  assert.throws(() => withClaudeEntry('[1]', bridge), /does not hold/);
});

test('Codex’s config.toml gets [mcp_servers.mozel] appended, the rest byte for byte; an older one of Mozel’s is replaced', () => {
  const bridge = '/Users/u/Library/Application Support/Mozel/door/mozel-mcp';
  assert.deepEqual(withCodexEntry(null, bridge), { text: codexLines(bridge), change: 'added' });
  // Codex waits for a tool as long as Mozel's card may wait for the user, and more.
  assert.equal(codexLines(bridge), '[mcp_servers.mozel]\ncommand = "/Users/u/Library/Application Support/Mozel/door/mozel-mcp"\nargs = []\ntool_timeout_sec = 600\n');
  const before = 'model = "o3"\n\n[mcp_servers.other]\ncommand = "x"\n';
  const added = withCodexEntry(before, bridge);
  assert.equal(added.text, `${before}\n${codexLines(bridge)}`);
  assert.equal(withCodexEntry(added.text, bridge).change, 'same');
  assert.equal(withCodexEntry('model = "o3"', bridge).text, `model = "o3"\n\n${codexLines(bridge)}`);
  // An older one of Mozel's in the middle of the file: replaced where it stands, what follows it kept.
  const old = `model = "o3"\n\n[mcp_servers.mozel]\ncommand = "/old/door/mozel-mcp"\nargs = []\n\n[profiles.x]\nmodel = "o4"\n`;
  const replaced = withCodexEntry(old, bridge);
  assert.equal(replaced.change, 'replaced');
  assert.equal(replaced.text, `model = "o3"\n\n${codexLines(bridge)}\n[profiles.x]\nmodel = "o4"\n`);
  assert.throws(() => withCodexEntry('[mcp_servers.mozel]\ncommand = "npx"\n', bridge), /another program/);
});

// ----- which tabs read as driven -------------------------------------------------------------------------------------------

test('a lent tab is driven from a tool until seconds after the last one, or while the turn that used it is at work; taken back, at once not', () => {
  let now = 1_000_000;
  const lent = new Set(['tab-1', 'tab-2']);
  let working: number | null = null;
  const told: string[] = [];
  const driving = new Driving({
    lent: (itemId, threadId) => lent.has(itemId) && threadId === 't3-a',
    workingSince: () => working,
    changed: (list) => told.push(list.map((one) => one.itemId).join(',')),
    now: () => now,
  });
  // A tab not lent to that conversation is not marked.
  driving.note('tab-9', 't3-a');
  driving.note('tab-1', 't3-b');
  assert.deepEqual(driving.list(), []);
  driving.note('tab-1', 't3-a');
  assert.deepEqual(driving.list(), [{ itemId: 'tab-1', threadId: 't3-a' }]);
  now += 7_000;
  driving.check();
  assert.equal(driving.list().length, 1);
  now += 2_000;
  driving.check();
  assert.deepEqual(driving.list(), []);
  // Within a turn at work: held for as long as it goes on, not by a turn that began after the tool.
  working = now - 100;
  driving.note('tab-2', 't3-a');
  now += 60_000;
  driving.check();
  assert.deepEqual(driving.list(), [{ itemId: 'tab-2', threadId: 't3-a' }]);
  working = null;
  driving.check();
  assert.deepEqual(driving.list(), []);
  driving.note('tab-2', 't3-a');
  driving.end('tab-2');
  assert.deepEqual(driving.list(), []);
  // Taken back (no longer lent) while marked: gone at the next look.
  driving.note('tab-1', 't3-a');
  lent.delete('tab-1');
  driving.check();
  assert.deepEqual(driving.list(), []);
  driving.stop();
  assert.deepEqual(told, ['tab-1', '', 'tab-2', '', 'tab-2', '', 'tab-1', '']);
});
