// A stand-in for an agent that T3 Code runs, as far as Mozel's door sees one (e2e/door-t3.spec.ts): it starts Mozel's
// bridge as Claude Code or Codex start a stdio MCP server (with T3CODE_THREAD_ID in its environment when it has one),
// speaks the protocol's handshake, calls the tools it is given in order, and prints what each answered as one JSON line.
//
//   node t3-agent.mjs <bridge> '<JSON list of [tool, arguments]>'
//
// Each answer is { tool, text, isError } (the first text of the result), or { tool, error } for a JSON-RPC error.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const [bridge, list] = process.argv.slice(2);
const calls = JSON.parse(list ?? '[]');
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

const hello = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stand-in', version: '1' } });
child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
const listed = await ask('tools/list', {});
const answers = [{ tool: 'initialize', text: hello.result?.serverInfo?.name ?? '', isError: hello.error !== undefined }, { tool: 'tools/list', text: (listed.result?.tools ?? []).map((one) => one.name).join(','), isError: listed.error !== undefined }];
for (const [name, args] of calls) {
  const reply = await ask('tools/call', { name, arguments: args ?? {} });
  answers.push(reply.error ? { tool: name, error: reply.error.message } : { tool: name, text: reply.result.content.find((part) => part.type === 'text')?.text ?? '', isError: reply.result.isError === true });
}
child.stdin.end();
process.stdout.write(`${JSON.stringify(answers)}\n`);
