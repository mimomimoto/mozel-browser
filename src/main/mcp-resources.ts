// An MCP server's read-only resources as a widget's source. Only a server the user has configured for their agents
// (Claude Code's `mcpServers` in ~/.claude.json, as main/mcp-servers.ts lists them), started only after the user
// allowed it on the widget's face, and asked only `initialize`, `resources/list` and `resources/read`: never a tool,
// never a prompt (the client cannot send any other method). What the server asks of Mozel (sampling, roots,
// elicitation) is refused. A time limit and a size limit end it, and the server is stopped after each read: nothing
// stays running.

import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { methodNotFound, RpcPeer } from './agent/rpc.ts';

/** The methods this client may send, and no other. */
export const MCP_ALLOWED = new Set(['initialize', 'notifications/initialized', 'resources/list', 'resources/read']);
export const MCP_PROTOCOL = '2025-06-18';
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;

export interface McpCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}

const claudeJson = (): string => process.env['MOZEL_CLAUDE_JSON'] || path.join(os.homedir(), '.claude.json');

/** How the user's server of this name is started, as Claude Code keeps it (everywhere); an address-only server, or none, says why. */
export async function serverCommand(name: string): Promise<McpCommand> {
  let state: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(await readFile(claudeJson(), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) state = parsed as Record<string, unknown>;
  } catch {
    /* no file: no server */
  }
  const servers = state['mcpServers'] && typeof state['mcpServers'] === 'object' ? (state['mcpServers'] as Record<string, unknown>) : {};
  const config = Object.prototype.hasOwnProperty.call(servers, name) ? servers[name] : undefined;
  if (!config || typeof config !== 'object') throw new Error(`You have no MCP server called “${name}”`);
  const r = config as Record<string, unknown>;
  if (typeof r['url'] === 'string') throw new Error('Reading an MCP server over HTTP is not in this version of Mozel yet');
  if (typeof r['command'] !== 'string' || r['command'].trim() === '') throw new Error(`The server “${name}” has no command`);
  const args = Array.isArray(r['args']) ? r['args'].filter((arg): arg is string => typeof arg === 'string') : [];
  const env: Record<string, string> = {};
  if (r['env'] && typeof r['env'] === 'object') for (const [key, value] of Object.entries(r['env'] as Record<string, unknown>)) if (typeof value === 'string') env[key] = value;
  return { command: r['command'], args, env };
}

export interface ResourceContent {
  uri: string;
  mimeType: string | null;
  text: string | null;
}

/** Starts the server, reads one resource (`resources/read`), and stops it. `log`: each method sent, for the tests. */
export async function readResource(server: McpCommand, uri: string, options: { environment: Record<string, string>; timeoutMs?: number; maxBytes?: number; log?: (method: string) => void }): Promise<{ contents: ResourceContent[]; bytes: number }> {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const child = spawn(server.command, server.args, { env: { ...options.environment, ...server.env }, stdio: ['pipe', 'pipe', 'ignore'] });
  let bytes = 0;
  let buffered = '';
  let failed: Error | null = null;
  const peer = new RpcPeer({
    version: true,
    write: (line) => child.stdin.writable && child.stdin.write(line),
    // What the server asks of Mozel (sampling, roots, elicitation) is never answered with anything.
    onRequest: (method) => {
      throw methodNotFound(method);
    },
    onNotify: () => undefined,
  });
  const send = (method: string, params: unknown): Promise<unknown> => {
    if (!MCP_ALLOWED.has(method)) return Promise.reject(new Error(`Mozel does not ask an MCP server “${method}”`));
    options.log?.(method);
    return peer.request(method, params, timeoutMs);
  };
  const ended = new Promise<never>((_resolve, reject) => {
    child.on('error', (error) => reject(new Error(`The server could not be started: ${error.message}`)));
    child.on('exit', () => reject(failed ?? new Error('The server ended before it answered')));
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    bytes += Buffer.byteLength(chunk);
    if (bytes > maxBytes) {
      failed = new Error(`The server sent more than ${Math.round(maxBytes / 1024 / 1024)} MB`);
      child.kill('SIGTERM');
      return;
    }
    buffered += chunk;
    let at = buffered.indexOf('\n');
    while (at !== -1) {
      const line = buffered.slice(0, at).trim();
      buffered = buffered.slice(at + 1);
      if (line !== '') {
        try {
          peer.feed(JSON.parse(line));
        } catch {
          /* a line that is not JSON (a server's own log on stdout) is not a message */
        }
      }
      at = buffered.indexOf('\n');
    }
  });
  const timer = setTimeout(() => {
    failed = new Error('The server did not answer in time');
    child.kill('SIGTERM');
  }, timeoutMs + 2_000);
  try {
    const talk = async (): Promise<{ contents: ResourceContent[]; bytes: number }> => {
      const hello = (await send('initialize', { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: 'Mozel', version: '1' } })) as Record<string, unknown> | null;
      const capabilities = hello && typeof hello['capabilities'] === 'object' && hello['capabilities'] !== null ? (hello['capabilities'] as Record<string, unknown>) : {};
      if (!capabilities['resources']) throw new Error('The server offers no resources');
      options.log?.('notifications/initialized');
      peer.notify('notifications/initialized', {});
      const read = (await send('resources/read', { uri })) as Record<string, unknown> | null;
      const list = Array.isArray(read?.['contents']) ? (read['contents'] as unknown[]) : [];
      const contents: ResourceContent[] = list.slice(0, 20).flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const e = entry as Record<string, unknown>;
        return [{ uri: typeof e['uri'] === 'string' ? e['uri'].slice(0, 400) : uri, mimeType: typeof e['mimeType'] === 'string' ? e['mimeType'].slice(0, 100) : null, text: typeof e['text'] === 'string' ? e['text'] : null }];
      });
      return { contents, bytes };
    };
    return await Promise.race([talk(), ended]);
  } finally {
    clearTimeout(timer);
    peer.close();
    child.stdin.end();
    if (child.exitCode === null) child.kill('SIGTERM');
  }
}

/**
 * What a resource holds, as records: a JSON list of objects one record each (their plain fields), a JSON object one
 * record, any other text one record (`key` its address, `title` its first line, `text`). Binary contents are not read.
 */
export function resourceRecords(contents: readonly ResourceContent[]): Array<Record<string, unknown>> {
  const plain = (value: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value).slice(0, 40)) {
      if (!/^[A-Za-z][A-Za-z0-9_.-]{0,39}$/.test(key)) continue;
      if (typeof field === 'string') out[key] = field.slice(0, 2_000);
      else if (typeof field === 'number' || typeof field === 'boolean') out[key] = field;
    }
    return out;
  };
  const rows: Array<Record<string, unknown>> = [];
  for (const content of contents) {
    if (content.text === null) continue;
    let parsed: unknown;
    try {
      parsed = content.mimeType?.includes('json') || /^\s*[[{]/.test(content.text) ? JSON.parse(content.text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (Array.isArray(parsed)) {
      for (const entry of parsed.slice(0, 500)) if (entry && typeof entry === 'object' && !Array.isArray(entry)) rows.push(plain(entry as Record<string, unknown>));
    } else if (parsed && typeof parsed === 'object') rows.push(plain(parsed as Record<string, unknown>));
    else rows.push({ key: content.uri, title: content.text.split('\n')[0]!.slice(0, 120), text: content.text.slice(0, 2_000) });
  }
  return rows;
}
