// One MCP session through Mozel's real bridge, kept open across calls (e2e/agent-browsing*.spec.ts): what a stand-in
// agent uses where its next call depends on the answer before (e2e/fixtures/mcp-client.mjs sends a fixed list).
// It starts the bridge as Claude Code or Codex start a stdio server, with the conversation its host names in its
// environment, speaks the handshake, and then answers each call with its words, whether it failed, its size in bytes and
// how long it took. Every call is counted. No model runs: the calls are the test's.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/**
 * Opens a session: `bridge` is the profile's `door/mozel-mcp`; `who` names a T3 thread (`t3`) or an Orca chat (`orca`).
 * @param {string} bridge
 * @param {{ t3?: string; orca?: string }} who
 */
export async function openSession(bridge, who) {
  const env = { ...process.env };
  delete env['T3CODE_THREAD_ID'];
  delete env['ORCA_AGENT_SESSION_ID'];
  if (who.t3) env['T3CODE_THREAD_ID'] = who.t3;
  if (who.orca) env['ORCA_AGENT_SESSION_ID'] = who.orca;
  const child = spawn('/bin/sh', [bridge], { stdio: ['pipe', 'pipe', 'inherit'], env });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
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
  const listed = await ask('tools/list', {});
  const log = [];
  return {
    instructions: hello.result?.instructions ?? '',
    tools: (listed.result?.tools ?? []).map((tool) => tool.name),
    toolList: listed.result?.tools ?? [],
    log,
    /** Calls a tool: its words (and a picture's size), whether it failed, bytes, ms. */
    async call(name, args = {}) {
      const began = Date.now();
      const reply = await ask('tools/call', { name, arguments: args });
      const ms = Date.now() - began;
      const content = reply.result?.content ?? [];
      const text = content.filter((part) => part.type === 'text').map((part) => part.text).join('\n') || reply.error?.message || '';
      const bytes = Buffer.byteLength(JSON.stringify(reply.result ?? reply.error ?? {}));
      const failed = reply.result?.isError === true || reply.error !== undefined;
      const said = { name, args, text, failed, bytes, ms, picture: content.some((part) => part.type === 'image') };
      log.push(said);
      return said;
    },
    /** Reads a resource's text. */
    async read(uri) {
      const reply = await ask('resources/read', { uri });
      return reply.result?.contents?.[0]?.text ?? reply.error?.message ?? '';
    },
    close() {
      child.stdin.end();
    },
  };
}
