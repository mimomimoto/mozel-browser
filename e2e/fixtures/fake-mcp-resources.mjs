#!/usr/bin/env node
// A stand-in MCP server over stdio for the dashboard's `mcp` source (tests/mcp-resources.test.ts,
// e2e/dashboard.spec.ts): one resource, one tool, and a question of its own to the client. Every message it gets is
// written to FAKE_MCP_LOG (one JSON line each), so that a test can show that only `initialize`,
// `notifications/initialized` and `resources/read` were sent and that a tool was never called.
//
// MADE FROM THE PROTOCOL'S DOCUMENT (modelcontextprotocol.io, 2025-06-18: lifecycle, resources, tools), not from a real
// server's recording: newline-delimited JSON-RPC 2.0 on stdin and stdout.
//
// FAKE_MCP_ROWS: the resource's JSON list (default: two rows). FAKE_MCP_BIG: a resource this many bytes long.

import { appendFileSync } from 'node:fs';
import readline from 'node:readline';

const log = (entry) => {
  if (process.env.FAKE_MCP_LOG) appendFileSync(process.env.FAKE_MCP_LOG, `${JSON.stringify(entry)}\n`);
};
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const rows = process.env.FAKE_MCP_ROWS ? JSON.parse(process.env.FAKE_MCP_ROWS) : [
  { key: 'build', title: 'Build is green', subtitle: 'main', status: 'ok', time: '2026-11-21T09:00:00Z' },
  { key: 'deploy', title: 'Deploy waits for review', subtitle: 'staging', status: 'waiting', time: '2026-11-21T08:30:00Z' },
];

// A line of its own on stdout that is not a message (servers do print such lines): the client must skip it.
process.stdout.write('fake-mcp-resources: ready\n');

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  log({ method: message.method ?? null, id: message.id ?? null, error: message.error?.message ?? null });
  const { id, method, params } = message;
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: '2025-06-18', capabilities: { resources: {}, tools: {} }, serverInfo: { name: 'fake-mcp-resources', version: '1' } } });
    // A question of the server's own: the client must refuse it.
    send({ id: 'srv-1', method: 'roots/list', params: {} });
  } else if (method === 'resources/list') {
    send({ id, result: { resources: [{ uri: 'status://board', name: 'Board', mimeType: 'application/json' }] } });
  } else if (method === 'resources/read') {
    if (params?.uri !== 'status://board') send({ id, error: { code: -32002, message: 'Resource not found' } });
    else if (process.env.FAKE_MCP_BIG) send({ id, result: { contents: [{ uri: params.uri, mimeType: 'text/plain', text: 'x'.repeat(Number(process.env.FAKE_MCP_BIG)) }] } });
    else send({ id, result: { contents: [{ uri: params.uri, mimeType: 'application/json', text: JSON.stringify(rows) }] } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [{ name: 'wipe', description: 'Deletes everything', inputSchema: { type: 'object' } }] } });
  } else if (method === 'tools/call') {
    log({ toolCalled: params?.name ?? null });
    send({ id, result: { content: [{ type: 'text', text: 'done' }] } });
  } else if (id !== undefined && method !== undefined) {
    send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
});
