// Skills and MCP servers of a project, as each provider's own files hold them: a setting Mozel offers is one every
// provider has, written into the provider's own documented place, shown before it is written and undone after. Pure:
// reading a file's text into entries and writing an entry into a file's text. The values of an entry's variables and
// headers are never read into an entry: what a project's file gets is a reference to a variable of the user's
// environment, in the provider's own syntax, so that no secret lands in a file git keeps.

import { parseJsonc } from './harness.ts';

export type KitAgent = 'claude' | 'codex' | 'gemini' | 'opencode';
export const KIT_AGENT_IDS = ['claude', 'codex', 'gemini', 'opencode'] as const;
export const KIT_AGENTS: readonly KitAgent[] = KIT_AGENT_IDS;
export const KIT_AGENT_NAME: Record<KitAgent, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode' };

/** Where a project's MCP servers are kept, per provider (relative to the project's root). */
export const PROJECT_MCP_FILE: Record<KitAgent, string> = {
  claude: '.mcp.json',
  codex: '.codex/config.toml',
  gemini: '.gemini/settings.json',
  opencode: 'opencode.json',
};


export type SkillsDir = '.claude/skills' | '.agents/skills';
export const SKILLS_DIRS: readonly SkillsDir[] = ['.claude/skills', '.agents/skills'];

export interface KitSkill {
  name: string;
  description: string;
  /** The skill's own folder (absolute): what a change names it by. */
  path: string;
  /** Where it stands: a project's skills folder, or the user's own (an absolute folder). */
  dir: string;
  /** Which providers read it there. */
  readBy: KitAgent[];
}

export interface KitServer {
  entry: McpEntry;
  agent: KitAgent;
  /** The file it is in, as the user knows it (`~/.codex/config.toml`, `.mcp.json`). */
  file: string;
}

export interface KitView {
  root: string;
  /** Providers whose folder of settings is on this Mac. */
  present: KitAgent[];
  /** Per provider, the state of its project file (absent, fine, or why Mozel will not rewrite it). */
  files: Array<{ agent: KitAgent; file: string; state: 'absent' | 'ok' | 'comments' | 'broken' }>;
  projectSkills: KitSkill[];
  projectServers: KitServer[];
  yourSkills: KitSkill[];
  yourServers: KitServer[];
}

export type KitChange =
  | { kind: 'add-mcp'; from: { agent: KitAgent; name: string }; to: KitAgent[] }
  | { kind: 'remove-mcp'; agents: KitAgent[]; name: string }
  | { kind: 'add-skill'; from: string; to: SkillsDir[] }
  | { kind: 'remove-skill'; dir: SkillsDir; name: string };

export interface KitPlan {
  id: string;
  /** In words, for the card ("Add docs to Claude Code and Codex"). */
  says: string;
  files: Array<{ file: string; created: boolean; diff: Array<{ kind: ' ' | '+' | '-' | '…'; text: string }> }>;
  /** Folders copied in or moved aside, relative to the project. */
  folders: Array<{ folder: string; act: 'copy' | 'aside'; files: number }>;
  /** Variables the providers will read from the user's environment (their values are never written). */
  variables: string[];
  /** Providers left out, and why. */
  skipped: Array<{ agent: KitAgent; why: string }>;
}

export type McpTransport = 'stdio' | 'http' | 'sse';

/** An MCP server as a file says it, without the values of its variables or headers (only their names). */
export interface McpEntry {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  /** The names of the variables it is given; their values never leave the file they are in. */
  envKeys: string[];
  /** The names of the headers it sends; their values never leave the file they are in. */
  headerKeys: string[];
}

export const MCP_NAME = /^[A-Za-z0-9_-]{1,64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string').slice(0, 64) : []);
const keysOf = (value: unknown): string[] => (isRecord(value) ? Object.keys(value).slice(0, 64) : []);

/** One server of a JSON file (Claude Code's `mcpServers`, Gemini's `mcpServers`, OpenCode's `mcp`), or null if not one. */
function entryFromJson(name: string, raw: unknown, agent: KitAgent): McpEntry | null {
  if (!MCP_NAME.test(name) || !isRecord(raw)) return null;
  if (agent === 'opencode') {
    if (raw['type'] === 'remote' && typeof raw['url'] === 'string') return { name, transport: 'http', url: raw['url'], envKeys: [], headerKeys: keysOf(raw['headers']) };
    const command = strings(raw['command']);
    if (command.length === 0) return null;
    return { name, transport: 'stdio', command: command[0]!, args: command.slice(1), envKeys: keysOf(raw['environment']), headerKeys: [] };
  }
  if (agent === 'gemini' && typeof raw['httpUrl'] === 'string') return { name, transport: 'http', url: raw['httpUrl'], envKeys: [], headerKeys: keysOf(raw['headers']) };
  if (typeof raw['url'] === 'string') {
    // Gemini's `url` is SSE; Claude Code's `type` says it.
    const transport: McpTransport = agent === 'gemini' || raw['type'] === 'sse' ? 'sse' : 'http';
    return { name, transport, url: raw['url'], envKeys: [], headerKeys: keysOf(raw['headers']) };
  }
  if (typeof raw['command'] !== 'string') return null;
  return { name, transport: 'stdio', command: raw['command'], args: strings(raw['args']), envKeys: keysOf(raw['env']), headerKeys: [] };
}

/** The key a JSON file keeps its servers under. */
const JSON_KEY: Record<Exclude<KitAgent, 'codex'>, string> = { claude: 'mcpServers', gemini: 'mcpServers', opencode: 'mcp' };

/** A JSON file's servers (comments allowed, as OpenCode's and Gemini's files allow them). */
export function mcpFromJson(text: string | null, agent: Exclude<KitAgent, 'codex'>): McpEntry[] {
  if (!text) return [];
  const value = parseJsonc(text);
  if (!isRecord(value)) return [];
  const servers = value[JSON_KEY[agent]];
  if (!isRecord(servers)) return [];
  return Object.entries(servers)
    .slice(0, 100)
    .flatMap(([name, raw]) => entryFromJson(name, raw, agent) ?? []);
}

/** A TOML basic string's contents, or null. */
function tomlValueString(raw: string): string | null {
  const match = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(raw.trim());
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return null;
  }
}

/** A TOML array of basic strings on one line, or null. */
function tomlValueStrings(raw: string): string[] | null {
  const match = /^\[(.*)\]\s*(?:#.*)?$/.exec(raw.trim());
  if (!match) return null;
  const out: string[] = [];
  for (const one of match[1]!.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    try {
      out.push(JSON.parse(`"${one[1]}"`) as string);
    } catch {
      return null;
    }
  }
  return out;
}

/** The table head of a line, as its dotted parts (`[mcp_servers.docs.env]` → ['mcp_servers', 'docs', 'env']), or null. */
function tableOf(line: string): string[] | null {
  const match = /^\s*\[([^[\]]+)\]\s*(?:#.*)?$/.exec(line);
  if (!match) return null;
  return [...match[1]!.matchAll(/"([^"]+)"|([A-Za-z0-9_-]+)/g)].map((one) => one[1] ?? one[2]!);
}

/** Codex's `[mcp_servers.<name>]` tables, with their sub-tables (`.env`, `.http_headers`, `.env_http_headers`). */
export function mcpFromToml(text: string | null): McpEntry[] {
  if (!text) return [];
  const out = new Map<string, McpEntry>();
  let current: McpEntry | null = null;
  let sub = '';
  for (const line of text.split('\n')) {
    const table = tableOf(line);
    if (table) {
      if (table[0] === 'mcp_servers' && table[1] && MCP_NAME.test(table[1])) {
        current = out.get(table[1]) ?? { name: table[1], transport: 'stdio', envKeys: [], headerKeys: [] };
        out.set(table[1], current);
        sub = table.slice(2).join('.');
      } else current = null;
      continue;
    }
    if (!current) continue;
    const pair = /^\s*("?[A-Za-z0-9_-]+"?)\s*=\s*(.*)$/.exec(line);
    if (!pair) continue;
    const key = pair[1]!.replace(/"/g, '');
    const raw = pair[2]!;
    if (sub === 'env') current.envKeys.push(key);
    else if (sub === 'http_headers' || sub === 'env_http_headers') current.headerKeys.push(key);
    else if (sub !== '') continue;
    else if (key === 'command') {
      const command = tomlValueString(raw);
      if (command !== null) current.command = command;
    }
    else if (key === 'args') current.args = tomlValueStrings(raw) ?? [];
    else if (key === 'url') {
      const url = tomlValueString(raw);
      if (url !== null) current.url = url;
      current.transport = 'http';
    } else if (key === 'env_vars') current.envKeys.push(...(tomlValueStrings(raw) ?? []));
    else if (key === 'env' || key === 'http_headers' || key === 'env_http_headers') {
      // An inline table: only its keys.
      const keys = [...raw.matchAll(/"?([A-Za-z0-9_-]+)"?\s*=/g)].map((one) => one[1]!);
      if (key === 'env') current.envKeys.push(...keys);
      else current.headerKeys.push(...keys);
    }
  }
  return [...out.values()].filter((one) => one.command !== undefined || one.url !== undefined).slice(0, 100);
}

export function mcpFrom(agent: KitAgent, text: string | null): McpEntry[] {
  return agent === 'codex' ? mcpFromToml(text) : mcpFromJson(text, agent);
}

/** An address as two files may write it for one server: the same, with or without its last slash. */
const sameAddress = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

/**
 * Whether two entries are one server: what it runs (its command and arguments) or where it is (its address), whatever
 * each file names it. A name alone tells nothing: a project may hold yours under another name, and another server under
 * yours (so a server just added is not offered again in the list of yours).
 */
export function sameServer(a: McpEntry, b: McpEntry): boolean {
  if ((a.transport === 'stdio') !== (b.transport === 'stdio')) return false;
  if (a.transport === 'stdio') return a.command === b.command && JSON.stringify(a.args ?? []) === JSON.stringify(b.args ?? []);
  return sameAddress(a.url, b.url);
}

/**
 * One of your servers as the project holds it: the providers that have it already (by `sameServer`), and those of the
 * providers on this Mac that could be given it and have not been.
 */
export function serverInProject(entry: McpEntry, projectServers: readonly KitServer[], present: readonly KitAgent[]): { has: KitAgent[]; missing: KitAgent[] } {
  const has = KIT_AGENTS.filter((agent) => projectServers.some((one) => one.agent === agent && sameServer(one.entry, entry)));
  const missing = present.filter((agent) => !has.includes(agent) && cannotWrite(agent, entry) === null);
  return { has, missing };
}

/** The variable a header's value is read from: `MCP_<SERVER>_<HEADER>`, upper case. */
export function headerVariable(server: string, header: string): string {
  return `MCP_${server}_${header}`.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
}

/** Why an entry cannot be written for this provider, or null when it can. */
export function cannotWrite(agent: KitAgent, entry: McpEntry): string | null {
  if (!MCP_NAME.test(entry.name)) return 'Its name has characters a provider’s file does not take';
  if (entry.transport === 'stdio' && !entry.command) return 'It names no command';
  if (entry.transport !== 'stdio' && !entry.url) return 'It names no address';
  if (agent === 'codex' && entry.transport === 'sse') return 'Codex does not connect to SSE servers';
  if (agent === 'opencode' && entry.transport === 'sse') return 'OpenCode connects to an address over HTTP only';
  return null;
}

/** An entry as a JSON file of this provider writes it, its variables and headers as references to the environment. */
function jsonEntry(agent: Exclude<KitAgent, 'codex'>, entry: McpEntry): Record<string, unknown> {
  const ref = (name: string): string => (agent === 'opencode' ? `{env:${name}}` : `\${${name}}`);
  const env = Object.fromEntries(entry.envKeys.map((key) => [key, ref(key)]));
  const headers = Object.fromEntries(entry.headerKeys.map((key) => [key, ref(headerVariable(entry.name, key))]));
  if (agent === 'opencode') {
    if (entry.transport === 'stdio') return { type: 'local', command: [entry.command!, ...(entry.args ?? [])], ...(entry.envKeys.length ? { environment: env } : {}) };
    return { type: 'remote', url: entry.url!, ...(entry.headerKeys.length ? { headers } : {}) };
  }
  if (entry.transport === 'stdio') return { command: entry.command!, args: entry.args ?? [], ...(entry.envKeys.length ? { env } : {}) };
  if (agent === 'gemini') return { [entry.transport === 'sse' ? 'url' : 'httpUrl']: entry.url!, ...(entry.headerKeys.length ? { headers } : {}) };
  return { type: entry.transport, url: entry.url!, ...(entry.headerKeys.length ? { headers } : {}) };
}

const tomlString = (value: string): string => JSON.stringify(value);

/** An entry as a table of Codex's config: variables passed through by name, headers read from variables. */
function tomlEntry(entry: McpEntry): string {
  const lines = [`[mcp_servers.${entry.name}]`];
  if (entry.transport === 'stdio') {
    lines.push(`command = ${tomlString(entry.command!)}`);
    if (entry.args && entry.args.length) lines.push(`args = [${entry.args.map(tomlString).join(', ')}]`);
    if (entry.envKeys.length) lines.push(`env_vars = [${entry.envKeys.map(tomlString).join(', ')}]`);
  } else {
    lines.push(`url = ${tomlString(entry.url!)}`);
    if (entry.headerKeys.length) lines.push(`env_http_headers = { ${entry.headerKeys.map((key) => `${tomlString(key)} = ${tomlString(headerVariable(entry.name, key))}`).join(', ')} }`);
  }
  return lines.join('\n');
}

/** The variables an entry will read from the user's environment once written (to say so before it is). */
export function variablesOf(entry: McpEntry): string[] {
  return [...entry.envKeys, ...entry.headerKeys.map((key) => headerVariable(entry.name, key))];
}

export class KitWriteError extends Error {}

/** A JSON file's text that Mozel may rewrite: absent, or plain JSON (a file with comments would lose them). */
function jsonToRewrite(text: string | null): Record<string, unknown> {
  if (text === null || text.trim() === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new KitWriteError(parseJsonc(text) === null ? 'The file is not JSON: fix it first' : 'The file holds comments, which a rewrite would lose: change it in the file itself');
  }
  if (!isRecord(value)) throw new KitWriteError('The file is not a JSON object');
  return value;
}

/** The text with the entry added (or put in place of one with its name). */
export function withMcp(agent: KitAgent, text: string | null, entry: McpEntry): string {
  const why = cannotWrite(agent, entry);
  if (why) throw new KitWriteError(why);
  if (agent === 'codex') {
    const rest = text === null ? '' : withoutMcp('codex', text, entry.name);
    const head = rest.replace(/\s+$/, '');
    return `${head ? `${head}\n\n` : ''}${tomlEntry(entry)}\n`;
  }
  const value = jsonToRewrite(text);
  const key = JSON_KEY[agent];
  const servers = isRecord(value[key]) ? { ...(value[key]) } : {};
  servers[entry.name] = jsonEntry(agent, entry);
  const next = agent === 'opencode' && !('$schema' in value) && text === null ? { $schema: 'https://opencode.ai/config.json', ...value, [key]: servers } : { ...value, [key]: servers };
  return `${JSON.stringify(next, null, 2)}\n`;
}

/** The text without the named server (unchanged if it has none). */
export function withoutMcp(agent: KitAgent, text: string, name: string): string {
  if (agent === 'codex') {
    const out: string[] = [];
    let skipping = false;
    for (const line of text.split('\n')) {
      const table = tableOf(line);
      if (table) skipping = table[0] === 'mcp_servers' && table[1] === name;
      if (!skipping) out.push(line);
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n');
  }
  const value = jsonToRewrite(text);
  const key = JSON_KEY[agent];
  if (!isRecord(value[key]) || !(name in (value[key]))) return text;
  const servers = { ...(value[key]) };
  delete servers[name];
  return `${JSON.stringify({ ...value, [key]: servers }, null, 2)}\n`;
}

/** A unified diff of two texts, line by line, for the preview (small files: a plain longest common subsequence). */
export function lineDiff(before: string | null, after: string): Array<{ kind: ' ' | '+' | '-'; text: string }> {
  const a = before === null ? [] : before.replace(/\n$/, '').split('\n');
  const b = after.replace(/\n$/, '').split('\n');
  if (a.length * b.length > 4_000_000) return [...a.map((text) => ({ kind: '-' as const, text })), ...b.map((text) => ({ kind: '+' as const, text }))];
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const out: Array<{ kind: ' ' | '+' | '-'; text: string }> = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: ' ', text: a[i]! });
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) out.push({ kind: '-', text: a[i++]! });
    else out.push({ kind: '+', text: b[j++]! });
  }
  while (i < a.length) out.push({ kind: '-', text: a[i++]! });
  while (j < b.length) out.push({ kind: '+', text: b[j++]! });
  return out;
}

/** The diff with unchanged lines beyond `context` of a change folded into one `…` line. */
export function foldDiff(diff: Array<{ kind: ' ' | '+' | '-'; text: string }>, context = 2): Array<{ kind: ' ' | '+' | '-' | '…'; text: string }> {
  const near = diff.map((_, index) => diff.slice(Math.max(0, index - context), index + context + 1).some((one) => one.kind !== ' '));
  const out: Array<{ kind: ' ' | '+' | '-' | '…'; text: string }> = [];
  diff.forEach((one, index) => {
    if (near[index]) out.push(one);
    else if (out.at(-1)?.kind !== '…') out.push({ kind: '…', text: '' });
  });
  return out;
}
