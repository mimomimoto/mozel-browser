// A stand-in for an MCP client as an agent of T3 Code or Orca runs one (e2e/mozel-mcp.spec.ts; decision 0018): it starts
// Mozel's bridge as Claude Code or Codex start a configured stdio server (with T3CODE_THREAD_ID or
// ORCA_AGENT_SESSION_ID in its environment, as the host gives them), speaks the handshake, then sends each request in
// order and prints every answer as one JSON line: the handshake's result first, then { method, name?, result?, error? }.
// No model runs: the requests are the test's.
//
//   node mcp-client.mjs <bridge> '<JSON list of [method, params]>'

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const [bridge, list] = process.argv.slice(2);
const steps = JSON.parse(list ?? '[]');
const child = spawn('/bin/sh', [bridge], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env });
const waiting = new Map();
createInterface({ input: child.stdout }).on('line', (line) => {
  const message = JSON.parse(line);
  waiting.get(message.id)?.(message);
  waiting.delete(message.id);
});
let next = 0;
const ask = (method, params) =>
  new Promise((resolve) => {
    next += 1;
    waiting.set(next, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: next, method, params })}\n`);
  });

const hello = await ask('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'stand-in', version: '1' } });
child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
const answers = [{ method: 'initialize', ...(hello.error ? { error: hello.error } : { result: hello.result }) }];
for (const [method, params] of steps) {
  const reply = await ask(method, params ?? {});
  answers.push({ method, ...(params?.name ? { name: params.name } : {}), ...(reply.error ? { error: reply.error } : { result: reply.result }) });
}
child.stdin.end();
process.stdout.write(`${JSON.stringify(answers)}\n`);
