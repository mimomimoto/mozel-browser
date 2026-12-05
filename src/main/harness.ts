// The harness as layers (shared/harness.ts; decision 0010, H1): the files an agent is given in a conversation's
// folder, read from the disk as its own documents say it reads them, and a change asked for in words: the
// conversation's agent, asked once and read-only (agent/once.ts), proposes one edit of one of those files; Mozel shows
// it as a diff and writes it only when the user presses Apply, and only if the file is still as it was read.

import { createHash, randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentDriverId } from '../shared/agent.ts';
import type { LeaveRow } from '../shared/approval-reach.ts';
import {
  applyEdit,
  claudeProjectFolder,
  conflictsFrom,
  conflictsPrompt,
  HARNESS_CONFLICTS_SHAPE,
  type HarnessConflict,
  editDiff,
  estimateTokens,
  HARNESS_EDIT_SHAPE,
  harnessEditFrom,
  harnessPrompt,
  markMost,
  parseJsonc,
  settingsProblem,
  settingsWidens,
  sizeWords,
  startTokens,
  type HarnessLayer,
  type HarnessMap,
  type HarnessOrigin,
  type HarnessPart,
  type HarnessProposal,
  type HarnessSubagent,
} from '../shared/harness.ts';
import { conflictLines, placeOf, rulesOf, subagentFrom } from '../shared/harness-place.ts';
import { addablePath, HARNESS_RECOMMEND_SHAPE, recommendFrom, recommendPrompt, type HarnessRecommendation, type RecommendPart } from '../shared/harness-recommend.ts';
import { harnessPathspecs, relativeTo } from '../shared/harness-history.ts';
import { inRange, partUses, useWords, type HarnessUse } from '../shared/harness-use.ts';
import { askOnce, type OnceAgent } from './agent/once.ts';

export interface HarnessReadOptions {
  threadId: string;
  driver: AgentDriverId;
  cwd: string;
  home: string;
  /** The window as the program last reported it, where it has. */
  context?: { used: number; window: number } | null;
  /** The leave Mozel gives it, in words ("Asks before it changes anything"). */
  access: string;
  /** Mozel's own MCP server (the door) is given to this conversation. */
  door?: boolean;
  /** The program an ACP conversation runs ("gemini", "opencode"): which agent's own files to read. */
  program?: string;
  now?: number;
  /** What was allowed beyond once from this project's conversations with this agent (main/approvals.ts), listed under the leaves. */
  given?: LeaveRow[];
}

/** The part of the leaves that lists what was allowed from conversations, when anything was. */
function givenPart(given: LeaveRow[] | undefined): HarnessPart[] {
  if (!given || given.length === 0) return [];
  const own = given.filter((row) => row.by === 'mozel' || row.where === 'Mozel’s rule').length;
  return [{ ...part('mozel-given', `allowed from conversations · ${given.length}`, 'app', null, null, `Allowed beyond once from a conversation here${own > 0 ? ` (${own} as Mozel’s own rule for Codex)` : ''}; Forget takes one back`, false), given }];
}

/** Codex reads the project's instruction files up to this many bytes together, unless its config says otherwise. */
const CODEX_DOC_MAX = 32 * 1024;
/** A file larger than this is not read into a proposal. */
const PROPOSE_FILE_MAX = 200_000;

async function fileSize(file: string): Promise<number | null> {
  try {
    const facts = await fs.lstat(file);
    return facts.isFile() ? facts.size : null;
  } catch {
    return null;
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.lstat(file);
    return true;
  } catch {
    return false;
  }
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** A JSON file that may hold comments and trailing commas (OpenCode's opencode.jsonc, the Gemini CLI's settings). */
async function readJsonc(file: string): Promise<Record<string, unknown> | null> {
  const text = await readText(file);
  if (text === null) return null;
  const value = parseJsonc(text);
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  const text = await readText(file);
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The repository's root above `cwd` (a folder holding `.git`), else `cwd`. */
export async function projectRoot(cwd: string): Promise<string> {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (await exists(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return path.resolve(cwd);
  }
}

/** Every folder from the file system's root down to `cwd`. */
function ancestors(cwd: string): string[] {
  const out: string[] = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    out.unshift(dir);
    if (path.dirname(dir) === dir) return out;
  }
}

/** The folders from `root` down to `cwd` (only `cwd` when it is not inside `root`). */
function between(root: string, cwd: string): string[] {
  const all = ancestors(cwd);
  const at = all.indexOf(path.resolve(root));
  return at < 0 ? [path.resolve(cwd)] : all.slice(at);
}

const inside = (dir: string, root: string): boolean => dir === root || dir.startsWith(root + path.sep);

/** A file's name with its folder's, as the layers show it: "mozel/CLAUDE.md". */
const shortName = (file: string): string => `${path.basename(path.dirname(file))}/${path.basename(file)}`;

function part(id: string, name: string, origin: HarnessOrigin, file: string | null, bytes: number | null, detail: string, editable: boolean): HarnessPart {
  return { id, name, origin, path: file, bytes, detail, editable, mark: null };
}

/** The skills in a folder: each sub-folder that holds a SKILL.md. */
async function skillsIn(dir: string, origin: HarnessOrigin): Promise<HarnessPart[]> {
  let names: string[];
  try {
    names = (await fs.readdir(dir)).sort();
  } catch {
    return [];
  }
  const out: HarnessPart[] = [];
  for (const name of names) {
    const file = path.join(dir, name, 'SKILL.md');
    const bytes = await fileSize(file);
    if (bytes !== null) out.push(part(file, name, origin, file, bytes, file, true));
  }
  return out;
}

/** The Markdown files of a folder and its sub-folders (subagents, rules), sorted. */
async function markdownIn(dir: string, depth = 2): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
    else if (entry.isDirectory() && depth > 0) out.push(...(await markdownIn(full, depth - 1)));
  }
  return out;
}

/** The scripts a settings file's hooks run, each with the events it answers ("PreToolUse (Bash)"). */
export function hooksOf(settings: Record<string, unknown> | null, cwd: string, home: string): Array<{ command: string; script: string; file: string | null; events: string[] }> {
  const hooks = settings?.['hooks'];
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return [];
  const byCommand = new Map<string, { command: string; script: string; file: string | null; events: string[] }>();
  for (const [event, groups] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!group || typeof group !== 'object') continue;
      const matcher = typeof (group as Record<string, unknown>)['matcher'] === 'string' ? ((group as Record<string, unknown>)['matcher'] as string) : '';
      const handlers = (group as Record<string, unknown>)['hooks'];
      for (const handler of Array.isArray(handlers) ? handlers : []) {
        const command = handler && typeof handler === 'object' ? (handler as Record<string, unknown>)['command'] : undefined;
        if (typeof command !== 'string' || command.trim() === '') continue;
        // The script is the first word that names a file (its folder, or an ending such as .sh); else the first word.
        // Quotes go wherever they stand: the documents' own form is "$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh.
        const words = command.trim().split(/\s+/).map((word) => word.replace(/["']/g, ''));
        const named = words.find((word) => word.includes('/') || /\.(sh|py|js|mjs|ts|rb)$/.test(word)) ?? words[0]!;
        const resolved = named
          .replace(/^\$\{?(?:CLAUDE|GEMINI)_PROJECT_DIR\}?/, cwd)
          .replace(/^~(?=\/)/, home);
        const entry = byCommand.get(command) ?? { command, script: path.basename(named), file: path.isAbsolute(resolved) ? resolved : null, events: [] };
        entry.events.push(matcher && matcher !== '*' ? `${event} (${matcher})` : event);
        byCommand.set(command, entry);
      }
    }
  }
  return [...byCommand.values()];
}

/** A top-level `key = "value"` of a TOML file (Codex's config), before its first table; null where there is none. */
export function tomlString(text: string | null, key: string): string | null {
  if (!text) return null;
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) return null;
    const match = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`).exec(line);
    if (match) return match[1]!;
  }
  return null;
}

/**
 * MCP servers by name and kind only (never their env, headers or tokens): Claude Code's user ones (`mcpServers` of
 * ~/.claude.json), this folder's own (`projects[<path>].mcpServers` there), the project's `.mcp.json` (with whether it
 * was refused).
 */
function mcpKind(config: unknown): string {
  if (!config || typeof config !== 'object') return '';
  const r = config as Record<string, unknown>;
  if (typeof r['url'] === 'string') return r['type'] === 'sse' ? 'SSE' : 'HTTP';
  if (typeof r['command'] === 'string') return path.basename(r['command'].split(/\s+/)[0] ?? '');
  return '';
}

function mcpParts(servers: unknown, origin: HarnessOrigin, file: string | null, refused: ReadonlySet<string> = new Set()): HarnessPart[] {
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return [];
  return Object.entries(servers as Record<string, unknown>)
    .slice(0, 50)
    .map(([name, config]) => {
      const kind = mcpKind(config);
      const one = part(`${file ?? origin}#mcp:${name}`, kind ? `${name} · ${kind}` : name, origin, file, null, `${refused.has(name) ? 'Refused for this folder · ' : ''}${file ?? 'its settings'}`, false);
      return refused.has(name) ? { ...one, mark: 'cut' as const } : one;
    });
}

/** The names of a TOML file's `[mcp_servers.<name>]` tables (Codex's config), with the kind each says (url or command). */
export function tomlMcpServers(text: string | null): Array<{ name: string; kind: string }> {
  if (!text) return [];
  const out: Array<{ name: string; kind: string }> = [];
  let current: { name: string; kind: string } | null = null;
  for (const line of text.split('\n')) {
    // `[mcp_servers.<name>]` is a server; `[mcp_servers.<name>.env]` (and any table below it) is part of one.
    const table = /^\s*\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))(\.[^\]]+)?\]\s*$/.exec(line);
    if (table) {
      if (table[3]) {
        current = null;
        continue;
      }
      current = { name: table[1] ?? table[2]!, kind: '' };
      out.push(current);
      continue;
    }
    if (/^\s*\[/.test(line)) {
      current = null;
      continue;
    }
    if (!current || current.kind !== '') continue;
    if (/^\s*url\s*=/.test(line)) current.kind = 'HTTP';
    const command = /^\s*command\s*=\s*"([^"]+)"/.exec(line);
    if (command) current.kind = path.basename(command[1]!.split(/\s+/)[0] ?? '');
  }
  return out.slice(0, 50);
}

function layer(kind: HarnessLayer['kind'], when: HarnessLayer['when'], sum: string, parts: HarnessPart[]): HarnessLayer {
  return { kind, when, sum, parts };
}

const totalBytes = (parts: HarnessPart[]): number => parts.reduce((sum, one) => sum + (one.bytes ?? 0), 0);
const filesSum = (parts: HarnessPart[]): string => (parts.length === 0 ? 'none' : `${parts.length} ${parts.length === 1 ? 'file' : 'files'} · ${sizeWords(totalBytes(parts))}`);

/** The frontmatter of a SKILL.md (its name and description): what a session reads of a skill at start. */
function frontmatter(text: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  return match ? match[1]! : '';
}

/**
 * Each part's estimate of what it puts into the window at start: the memory's index as it is read (its first 200
 * lines or 25 KB), each instruction file that is read (not one past Codex's limit), and a skill's frontmatter (a
 * skill's body is read only when it is used). Files larger than 2 MB are not read for it.
 */
async function withCosts(layers: HarnessLayer[]): Promise<HarnessLayer[]> {
  const out: HarnessLayer[] = [];
  for (const one of layers) {
    if (one.kind !== 'memory' && one.kind !== 'instructions' && one.kind !== 'skills') {
      out.push(one);
      continue;
    }
    const parts: HarnessPart[] = [];
    for (const item of one.parts) {
      if (!item.path || item.mark === 'cut' || item.tokens !== undefined || (item.bytes ?? Infinity) > 2_000_000) {
        parts.push(item);
        continue;
      }
      const text = await readText(item.path);
      if (text === null) {
        parts.push(item);
        continue;
      }
      const read = one.kind === 'skills' ? frontmatter(text) : one.kind === 'memory' && path.basename(item.path) === 'MEMORY.md' ? Buffer.from(text.split('\n').slice(0, 200).join('\n')).subarray(0, 25_000).toString('utf8') : text;
      // Its own list items, for the setup page (shared/harness-place.ts): of the memory's index what is read, else the file.
      const { rules, total } = rulesOf(one.kind === 'memory' ? read : text);
      parts.push({ ...item, tokens: estimateTokens(read), ...(total > 0 ? { rules, ruleTotal: total } : {}) });
    }
    out.push({ ...one, parts });
  }
  return out;
}

async function hookParts(sources: Array<{ file: string; origin: HarnessOrigin }>, cwd: string, home: string): Promise<HarnessPart[]> {
  const out: HarnessPart[] = [];
  for (const source of sources) {
    for (const hook of hooksOf(await readJsonc(source.file), cwd, home)) {
      const file = hook.file && (await fileSize(hook.file)) !== null ? hook.file : null;
      // A script named by a whole path that is not there: the hook fails each time its event comes.
      const broken = hook.file !== null && file === null;
      out.push({ ...part(`${source.file}#${hook.command}`, hook.script, source.origin, file ?? source.file, null, `${hook.events.join(', ')} · in ${source.file}`, false), events: hook.events, ...(broken ? { broken } : {}) });
    }
  }
  return out;
}

/** A file of words read for the setup page: a regular file (lstat), at most this large. */
const WORDS_FILE_MAX = 512_000;

/** Subagents from their files (at most 50): each a regular file, read for its head and its list items. */
async function subagentsOf(files: string[], originOf: (file: string) => HarnessOrigin): Promise<HarnessSubagent[]> {
  const out: HarnessSubagent[] = [];
  for (const file of files.slice(0, 50)) {
    const bytes = await fileSize(file);
    if (bytes === null || bytes > WORDS_FILE_MAX) continue;
    const text = await readText(file);
    if (text !== null) out.push(subagentFrom(text, { id: file, name: path.basename(file, '.md'), origin: originOf(file), path: file, bytes }));
  }
  return out;
}

/** Slash commands from their files (at most 100), named as they are typed ("/ship"), each with its list items. */
async function commandsOf(files: string[], originOf: (file: string) => HarnessOrigin): Promise<HarnessPart[]> {
  const out: HarnessPart[] = [];
  for (const file of files.slice(0, 100)) {
    const bytes = await fileSize(file);
    if (bytes === null || bytes > WORDS_FILE_MAX) continue;
    const { rules, total } = rulesOf((await readText(file)) ?? '');
    out.push({ ...part(file, `/${path.basename(file, '.md')}`, originOf(file), file, bytes, `${file} · read when it is used`, false), ...(total > 0 ? { rules, ruleTotal: total } : {}) });
  }
  return out;
}

/** What a reader finds beside the layers: subagents and commands (shown on the setup page, not in the drawer). */
interface HarnessExtra {
  subagents?: HarnessSubagent[];
  commands?: HarnessPart[];
}

async function readClaude(options: HarnessReadOptions, root: string, extra: HarnessExtra): Promise<HarnessLayer[]> {
  const { cwd, home } = options;
  const claudeHome = path.join(home, '.claude');
  const originOf = (dir: string): HarnessOrigin => (inside(dir, root) ? 'project' : 'workspace');
  // Standing words: the auto memory's index (its first 200 lines or 25 KB).
  const memory: HarnessPart[] = [];
  const memoryDir = path.join(claudeHome, 'projects', claudeProjectFolder(root), 'memory');
  const index = path.join(memoryDir, 'MEMORY.md');
  const indexBytes = await fileSize(index);
  if (indexBytes !== null) {
    const notes = (await markdownIn(memoryDir, 0)).filter((file) => path.basename(file) !== 'MEMORY.md').length;
    memory.push(part(index, `auto memory · ${notes} ${notes === 1 ? 'note' : 'notes'}`, 'user', index, Math.min(indexBytes, 25_000), `${memoryDir} · the first 200 lines or 25 KB of MEMORY.md are read; a note when it is needed`, true));
  }
  // Instructions: the user's, then each folder from the root of the disk down to the working folder.
  const instructions: HarnessPart[] = [];
  const add = async (file: string, origin: HarnessOrigin): Promise<void> => {
    const bytes = await fileSize(file);
    if (bytes !== null) instructions.push(part(file, shortName(file), origin, file, bytes, file, true));
  };
  const rules = async (dir: string, origin: HarnessOrigin): Promise<void> => {
    for (const file of await markdownIn(dir)) {
      // A rule with `paths:` in its head is read only when such a file is touched.
      const head = (await readText(file))?.slice(0, 2000) ?? '';
      if (/^---\n[\s\S]*?^paths:/m.test(head)) continue;
      await add(file, origin);
    }
  };
  await add(path.join(claudeHome, 'CLAUDE.md'), 'user');
  await rules(path.join(claudeHome, 'rules'), 'user');
  for (const dir of ancestors(cwd)) {
    if (dir === claudeHome) continue;
    await add(path.join(dir, 'CLAUDE.md'), originOf(dir));
    await add(path.join(dir, 'CLAUDE.local.md'), originOf(dir));
    await add(path.join(dir, '.claude', 'CLAUDE.md'), originOf(dir));
    await rules(path.join(dir, '.claude', 'rules'), originOf(dir));
  }
  // Skills: the working folder's and each folder's above it up to the repository's root, then the user's.
  const skills: HarnessPart[] = [];
  for (const dir of between(root, cwd).reverse()) skills.push(...(await skillsIn(path.join(dir, '.claude', 'skills'), 'project')));
  skills.push(...(await skillsIn(path.join(claudeHome, 'skills'), 'user')));
  // Settings: the user's, the working folder's, and the local one at the repository's root.
  const settingsFiles = [
    { file: path.join(claudeHome, 'settings.json'), origin: 'user' as const },
    { file: path.join(cwd, '.claude', 'settings.json'), origin: 'project' as const },
    { file: path.join(root, '.claude', 'settings.local.json'), origin: 'project' as const },
  ];
  const hooks = await hookParts(settingsFiles, cwd, home);
  const leaves: HarnessPart[] = [part('mozel-access', options.access, 'app', null, null, 'The leave Mozel gives this conversation (the field’s menu)', false), ...givenPart(options.given)];
  let allow = 0;
  let ask = 0;
  let deny = 0;
  for (const source of settingsFiles) {
    const permissions = (await readJson(source.file))?.['permissions'];
    if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) continue;
    const count = (key: string): number => {
      const list = (permissions as Record<string, unknown>)[key];
      return Array.isArray(list) ? list.length : 0;
    };
    const [a, q, d] = [count('allow'), count('ask'), count('deny')];
    allow += a;
    ask += q;
    deny += d;
    const said = [a ? `${a} allow` : '', q ? `${q} ask` : '', d ? `${d} refuse` : ''].filter(Boolean).join(' · ');
    if (said !== '') leaves.push({ ...part(source.file, `${path.basename(source.file)} · ${said}`, source.origin, source.file, null, source.file, false), counts: { allow: a, ask: q, deny: d } });
  }
  // Subagents: every .claude/agents from the working folder up to the repository's root, and the user's.
  const agents: string[] = [];
  for (const dir of between(root, cwd).reverse()) agents.push(...(await markdownIn(path.join(dir, '.claude', 'agents'))));
  agents.push(...(await markdownIn(path.join(claudeHome, 'agents'))));
  if (agents.length > 0) leaves.push(part('subagents', `subagents · ${agents.length}`, 'project', null, null, agents.map((file) => path.basename(file, '.md')).join(', '), false));
  extra.subagents = await subagentsOf(agents, (file) => (inside(file, root) ? 'project' : 'user'));
  // Its own slash commands: each .claude/commands from the working folder up to the repository's root, and the user's.
  const commandFiles: string[] = [];
  for (const dir of between(root, cwd).reverse()) commandFiles.push(...(await markdownIn(path.join(dir, '.claude', 'commands'))));
  commandFiles.push(...(await markdownIn(path.join(claudeHome, 'commands'))));
  extra.commands = await commandsOf(commandFiles, (file) => (inside(file, root) ? 'project' : 'user'));
  const events = new Set(hooks.flatMap((hook) => hook.detail.split(' · in ')[0]!.split(', ').map((event) => event.replace(/ \(.*\)$/, ''))));
  // MCP servers: the user's, this folder's own, the project's file, and Mozel's door where it is given.
  const state = await readJson(path.join(home, '.claude.json'));
  const here = (state?.['projects'] as Record<string, Record<string, unknown>> | undefined)?.[root] ?? {};
  const refused = new Set(Array.isArray(here['disabledMcpjsonServers']) ? (here['disabledMcpjsonServers'] as unknown[]).filter((name): name is string => typeof name === 'string') : []);
  const mcp = [
    ...(options.door ? [part('mozel-door', 'Mozel · HTTP', 'app', null, null, 'Mozel’s own server (the door): tasks, memory, lent tabs', false)] : []),
    ...mcpParts(state?.['mcpServers'], 'user', null),
    ...mcpParts(here['mcpServers'], 'project', null),
    ...mcpParts((await readJson(path.join(root, '.mcp.json')))?.['mcpServers'], 'project', path.join(root, '.mcp.json'), refused),
  ];
  return [
    layer('memory', 'always', memory.length === 0 ? 'none' : sizeWords(totalBytes(memory)), memory),
    layer('instructions', 'start', filesSum(instructions), markMost(instructions)),
    layer('skills', 'used', skills.length === 0 ? 'none' : `${skills.length} · read when used`, skills),
    layer('mcp', 'start', mcp.length === 0 ? 'none' : `${mcp.length} ${mcp.length === 1 ? 'server' : 'servers'}`, mcp),
    layer('hooks', 'event', hooks.length === 0 ? 'none' : `${hooks.length} ${hooks.length === 1 ? 'script' : 'scripts'} · ${events.size} ${events.size === 1 ? 'event' : 'events'}`, hooks),
    layer('leaves', 'always', [`${allow} allow`, ask ? `${ask} ask` : '', `${deny} refuse`].filter(Boolean).join(' · '), leaves),
  ];
}

async function readCodex(options: HarnessReadOptions, root: string): Promise<HarnessLayer[]> {
  const { cwd, home } = options;
  const codexHome = path.join(home, '.codex');
  const memory: HarnessPart[] = [];
  for (const name of ['memories_v2', 'memories']) {
    const dir = path.join(codexHome, name);
    let files: string[];
    try {
      files = await fs.readdir(dir);
    } catch {
      continue;
    }
    if (files.length > 0) memory.push(part(dir, `Codex memories · ${files.length}`, 'user', null, null, `${dir} (made by Codex; off unless turned on)`, false));
    break;
  }
  // Instructions: in each folder the override if it has words, else AGENTS.md; the project's together up to the limit.
  const config = await readText(path.join(codexHome, 'config.toml'));
  const limit = Number(/^\s*project_doc_max_bytes\s*=\s*(\d+)/m.exec(config ?? '')?.[1] ?? CODEX_DOC_MAX);
  const instructions: HarnessPart[] = [];
  const firstOf = async (dir: string): Promise<{ file: string; bytes: number } | null> => {
    for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
      const file = path.join(dir, name);
      const bytes = await fileSize(file);
      if (bytes !== null && bytes > 0) return { file, bytes };
    }
    return null;
  };
  const global = await firstOf(codexHome);
  if (global) instructions.push(part(global.file, shortName(global.file), 'user', global.file, global.bytes, global.file, true));
  let taken = 0;
  for (const dir of between(root, cwd)) {
    const found = await firstOf(dir);
    if (!found) continue;
    const cut = taken >= limit;
    taken += found.bytes;
    const one = part(found.file, shortName(found.file), 'project', found.file, found.bytes, cut ? `${found.file} · past Codex's limit of ${sizeWords(limit)}: not read` : found.file, true);
    instructions.push(cut ? { ...one, mark: 'cut' } : one);
  }
  const skills: HarnessPart[] = [];
  for (const dir of between(root, cwd).reverse()) skills.push(...(await skillsIn(path.join(dir, '.agents', 'skills'), 'project')));
  skills.push(...(await skillsIn(path.join(home, '.agents', 'skills'), 'user')));
  const hooks = await hookParts(
    [
      { file: path.join(codexHome, 'hooks.json'), origin: 'user' },
      { file: path.join(root, '.codex', 'hooks.json'), origin: 'project' },
    ],
    cwd,
    home,
  );
  const leaves: HarnessPart[] = [part('mozel-access', options.access, 'app', null, null, 'The leave Mozel gives this conversation (the field’s menu)', false), ...givenPart(options.given)];
  for (const source of [
    { file: path.join(codexHome, 'config.toml'), origin: 'user' as const, text: config },
    { file: path.join(root, '.codex', 'config.toml'), origin: 'project' as const, text: await readText(path.join(root, '.codex', 'config.toml')) },
  ]) {
    const said = [tomlString(source.text, 'approval_policy'), tomlString(source.text, 'sandbox_mode')].filter((one): one is string => one !== null);
    if (said.length > 0) leaves.push(part(source.file, `${path.basename(source.file)} · ${said.join(' · ')}`, source.origin, null, null, `approval_policy, sandbox_mode in ${source.file}`, false));
  }
  const events = new Set(hooks.flatMap((hook) => hook.detail.split(' · in ')[0]!.split(', ').map((event) => event.replace(/ \(.*\)$/, ''))));
  const projectConfig = await readText(path.join(root, '.codex', 'config.toml'));
  const mcp = [
    ...(options.door ? [part('mozel-door', 'Mozel · HTTP', 'app', null, null, 'Mozel’s own server (the door), as this thread’s own configuration', false)] : []),
    ...tomlMcpServers(config).map((server) => part(`codex-user#${server.name}`, server.kind ? `${server.name} · ${server.kind}` : server.name, 'user', null, null, path.join(codexHome, 'config.toml'), false)),
    ...tomlMcpServers(projectConfig).map((server) => part(`codex-project#${server.name}`, server.kind ? `${server.name} · ${server.kind}` : server.name, 'project', null, null, path.join(root, '.codex', 'config.toml'), false)),
  ];
  return [
    layer('memory', 'always', memory.length === 0 ? 'none' : `${memory.length} ${memory.length === 1 ? 'source' : 'sources'}`, memory),
    layer('instructions', 'start', filesSum(instructions), markMost(instructions)),
    layer('skills', 'used', skills.length === 0 ? 'none' : `${skills.length} · read when used`, skills),
    layer('mcp', 'start', mcp.length === 0 ? 'none' : `${mcp.length} ${mcp.length === 1 ? 'server' : 'servers'}`, mcp),
    layer('hooks', 'event', hooks.length === 0 ? 'none' : `${hooks.length} ${hooks.length === 1 ? 'script' : 'scripts'} · ${events.size} ${events.size === 1 ? 'event' : 'events'}`, hooks),
    layer('leaves', 'always', leaves.length > 1 ? `${leaves.length - 1} ${leaves.length === 2 ? 'setting' : 'settings'}` : 'Mozel’s', leaves),
  ];
}

// ----- Gemini CLI (as its docs/cli/gemini-md.md, skills.md, hooks/index.md, reference/configuration.md and
// policy-engine.md describe it) ----------------------------------------------------------------------------------

/** Gemini's MCP servers by name and kind: `httpUrl` is streamable HTTP, `url` is SSE, `command` a program. */
function geminiMcpParts(servers: unknown, origin: HarnessOrigin, file: string): HarnessPart[] {
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return [];
  return Object.entries(servers as Record<string, unknown>)
    .slice(0, 50)
    .map(([name, config]) => {
      const r = config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
      const kind = typeof r['httpUrl'] === 'string' ? 'HTTP' : typeof r['url'] === 'string' ? 'SSE' : typeof r['command'] === 'string' ? path.basename(r['command'].split(/\s+/)[0] ?? '') : '';
      return part(`${file}#mcp:${name}`, kind ? `${name} · ${kind}` : name, origin, file, null, file, false);
    });
}

/** The folders below `cwd` the Gemini CLI scans for context files: at most `max`, past `node_modules` and hidden ones. */
async function foldersBelow(cwd: string, max: number): Promise<string[]> {
  const out: string[] = [];
  const queue = [cwd];
  while (queue.length > 0 && out.length < max) {
    const dir = queue.shift()!;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const sub = path.join(dir, entry.name);
      out.push(sub);
      queue.push(sub);
      if (out.length >= max) break;
    }
  }
  return out;
}

/** Skills of several folders, a name found first kept (the order is the agent's precedence, highest first). */
async function skillsByPrecedence(sources: Array<{ dir: string; origin: HarnessOrigin }>): Promise<HarnessPart[]> {
  const out: HarnessPart[] = [];
  for (const source of sources) for (const skill of await skillsIn(source.dir, source.origin)) if (!out.some((one) => one.name === skill.name)) out.push(skill);
  return out;
}

/** A policy file's rules counted by their decision (`decision = "allow" | "deny" | "ask_user"`). */
function policyDecisions(text: string): { allow: number; ask: number; deny: number } {
  const count = (word: string): number => (text.match(new RegExp(`^\\s*decision\\s*=\\s*"${word}"`, 'gm')) ?? []).length;
  return { allow: count('allow'), ask: count('ask_user'), deny: count('deny') };
}

function leavesSum(allow: number, ask: number, deny: number): string {
  return [`${allow} allow`, ask ? `${ask} ask` : '', `${deny} refuse`].filter(Boolean).join(' · ');
}

async function readGemini(options: HarnessReadOptions, root: string): Promise<HarnessLayer[]> {
  const { cwd, home } = options;
  const geminiHome = path.join(home, '.gemini');
  const originOf = (dir: string): HarnessOrigin => (inside(dir, root) ? 'project' : 'workspace');
  const settingsFiles = [
    { file: path.join(geminiHome, 'settings.json'), origin: 'user' as const },
    { file: path.join(root, '.gemini', 'settings.json'), origin: 'project' as const },
  ];
  const settings = await Promise.all(settingsFiles.map((source) => readJsonc(source.file)));
  const memory: HarnessPart[] = [];
  // The context files' name: `context.fileName` (the project's over the user's), GEMINI.md by default.
  const named = [...settings].reverse().map((one) => (one?.['context'] as Record<string, unknown> | undefined)?.['fileName']).find((value) => typeof value === 'string' || Array.isArray(value));
  const listed = (typeof named === 'string' ? [named] : Array.isArray(named) ? named : []).filter((name): name is string => typeof name === 'string' && name !== '' && !/[\\/]/.test(name)).slice(0, 8);
  const names = listed.length > 0 ? listed : ['GEMINI.md'];
  const instructions: HarnessPart[] = [];
  const add = async (file: string, origin: HarnessOrigin): Promise<void> => {
    const bytes = await fileSize(file);
    if (bytes !== null && !instructions.some((one) => one.path === file)) instructions.push(part(file, shortName(file), origin, file, bytes, file, true));
  };
  // The global file; then from the project's root (its .git), or the home folder, down to the working folder; then
  // the folders below it (at most 200).
  for (const name of names) await add(path.join(geminiHome, name), 'user');
  const top = (await exists(path.join(root, '.git'))) ? root : inside(cwd, home) ? home : cwd;
  for (const dir of between(top, cwd)) for (const name of names) await add(path.join(dir, name), originOf(dir));
  for (const dir of await foldersBelow(cwd, 200)) for (const name of names) await add(path.join(dir, name), originOf(dir));
  // Skills: the workspace's over the user's; in each, `.agents/skills` over `.gemini/skills`. Extensions by name.
  const skills = await skillsByPrecedence([
    { dir: path.join(root, '.agents', 'skills'), origin: 'project' },
    { dir: path.join(root, '.gemini', 'skills'), origin: 'project' },
    { dir: path.join(home, '.agents', 'skills'), origin: 'user' },
    { dir: path.join(geminiHome, 'skills'), origin: 'user' },
  ]);
  const extensions = await fs
    .readdir(path.join(geminiHome, 'extensions'), { withFileTypes: true })
    .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort())
    .catch((): string[] => []);
  if (extensions.length > 0) skills.push(part('gemini-extensions', `extensions · ${extensions.length}`, 'user', null, null, `${path.join(geminiHome, 'extensions')}: ${extensions.join(', ')} (each may bring context, skills and MCP servers)`, false));
  const hooks = await hookParts(settingsFiles, root, home);
  const events = new Set(hooks.flatMap((hook) => hook.events ?? []).map((event) => event.replace(/ \(.*\)$/, '')));
  const mcp = [
    ...(options.door ? [part('mozel-door', 'Mozel · HTTP', 'app', null, null, 'Mozel’s own server (the door)', false)] : []),
    ...settingsFiles.flatMap((source, index) => geminiMcpParts(settings[index]?.['mcpServers'], source.origin, source.file)),
  ];
  // Leaves: Mozel's, and the user's policy files (the Gemini CLI does not read the workspace's yet, per its docs).
  const leaves: HarnessPart[] = [part('mozel-access', options.access, 'app', null, null, 'The leave Mozel gives this conversation (the field’s menu)', false)];
  const totals = { allow: 0, ask: 0, deny: 0 };
  const policyDir = path.join(geminiHome, 'policies');
  const policyFiles = await fs
    .readdir(policyDir)
    .then((names) => names.filter((name) => name.endsWith('.toml')).sort().slice(0, 50))
    .catch((): string[] => []);
  for (const name of policyFiles) {
    const file = path.join(policyDir, name);
    if ((await fileSize(file)) === null) continue;
    const said = policyDecisions((await readText(file)) ?? '');
    totals.allow += said.allow;
    totals.ask += said.ask;
    totals.deny += said.deny;
    leaves.push({ ...part(file, `${name} · ${leavesSum(said.allow, said.ask, said.deny)}`, 'user', file, null, file, false), counts: said });
  }
  return [
    layer('memory', 'always', memory.length === 0 ? 'none' : sizeWords(totalBytes(memory)), memory),
    layer('instructions', 'start', filesSum(instructions), markMost(instructions)),
    layer('skills', 'used', skills.length === 0 ? 'none' : `${skills.length} · read when used`, skills),
    layer('mcp', 'start', mcp.length === 0 ? 'none' : `${mcp.length} ${mcp.length === 1 ? 'server' : 'servers'}`, mcp),
    layer('hooks', 'event', hooks.length === 0 ? 'none' : `${hooks.length} ${hooks.length === 1 ? 'script' : 'scripts'} · ${events.size} ${events.size === 1 ? 'event' : 'events'}`, hooks),
    layer('leaves', 'always', leavesSum(totals.allow, totals.ask, totals.deny), leaves),
  ];
}

// ----- OpenCode (as its docs instructions.mdx, skills.mdx, config.mdx, mcp-servers.mdx, permissions.mdx and
// agents.mdx describe it) ----------------------------------------------------------------------------------------

/** The files an `instructions` entry names: a path, or a path whose file name is a glob (`docs/*.md`). */
async function namedFiles(dir: string, entry: string): Promise<string[]> {
  const full = path.resolve(dir, entry);
  const base = path.basename(full);
  if (!base.includes('*') && !base.includes('?')) return (await fileSize(full)) !== null ? [full] : [];
  const pattern = new RegExp(`^${base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`);
  try {
    const names = (await fs.readdir(path.dirname(full))).filter((name) => pattern.test(name)).sort().slice(0, 50);
    const out: string[] = [];
    for (const name of names) if ((await fileSize(path.join(path.dirname(full), name))) !== null) out.push(path.join(path.dirname(full), name));
    return out;
  } catch {
    return [];
  }
}

/** OpenCode's MCP servers (`mcp.servers.<name>`, or the older `mcp.<name>`): remote is HTTP, local its program. */
function openCodeMcpParts(config: Record<string, unknown> | null, origin: HarnessOrigin, file: string): HarnessPart[] {
  const mcp = config?.['mcp'];
  if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) return [];
  const m = mcp as Record<string, unknown>;
  const servers = m['servers'] && typeof m['servers'] === 'object' && !Array.isArray(m['servers']) ? (m['servers'] as Record<string, unknown>) : m;
  return Object.entries(servers)
    .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value))
    .slice(0, 50)
    .map(([name, value]) => {
      const r = value as Record<string, unknown>;
      const command: unknown = Array.isArray(r['command']) ? (r['command'] as unknown[])[0] : r['command'];
      const kind = r['type'] === 'remote' || typeof r['url'] === 'string' ? 'HTTP' : typeof command === 'string' ? path.basename(command) : '';
      const off = r['enabled'] === false;
      const one = part(`${file}#mcp:${name}`, kind ? `${name} · ${kind}` : name, origin, file, null, `${off ? 'Turned off · ' : ''}${file}`, false);
      return off ? { ...one, mark: 'cut' as const } : one;
    });
}

/** OpenCode's permission rules counted: `permissions` (a list of rules with an effect) or the older `permission` map. */
function openCodeLeaves(config: Record<string, unknown> | null): { allow: number; ask: number; deny: number } {
  const totals = { allow: 0, ask: 0, deny: 0 };
  const tally = (value: unknown): void => {
    if (value === 'allow') totals.allow++;
    else if (value === 'ask') totals.ask++;
    else if (value === 'deny') totals.deny++;
    else if (value && typeof value === 'object' && !Array.isArray(value)) for (const inner of Object.values(value as Record<string, unknown>)) tally(inner);
  };
  const list = config?.['permissions'];
  if (Array.isArray(list)) for (const rule of list.slice(0, 500)) tally(rule && typeof rule === 'object' ? (rule as Record<string, unknown>)['effect'] : undefined);
  tally(config?.['permission']);
  return totals;
}

async function readOpenCode(options: HarnessReadOptions, root: string, extra: HarnessExtra): Promise<HarnessLayer[]> {
  const { cwd, home } = options;
  const configHome = path.join(home, '.config', 'opencode');
  const originOf = (dir: string): HarnessOrigin => (inside(dir, root) ? 'project' : 'workspace');
  const memory: HarnessPart[] = [];
  const instructions: HarnessPart[] = [];
  const add = async (file: string, origin: HarnessOrigin, detail = file): Promise<boolean> => {
    const bytes = await fileSize(file);
    if (bytes === null) return false;
    if (!instructions.some((one) => one.path === file)) instructions.push(part(file, shortName(file), origin, file, bytes, detail, true));
    return true;
  };
  // The global AGENTS.md, or Claude Code's CLAUDE.md without one; then each folder's AGENTS.md (or its CLAUDE.md) from
  // the working folder toward the home folder (to the project's root for a folder outside it).
  if (!(await add(path.join(configHome, 'AGENTS.md'), 'user'))) await add(path.join(home, '.claude', 'CLAUDE.md'), 'user', `${path.join(home, '.claude', 'CLAUDE.md')} (OpenCode reads Claude Code’s without an AGENTS.md of its own)`);
  const stop = inside(cwd, home) && cwd !== home ? home : root;
  const upward = between(stop, cwd).filter((dir) => dir !== home).reverse();
  for (const dir of upward) if (!(await add(path.join(dir, 'AGENTS.md'), originOf(dir)))) await add(path.join(dir, 'CLAUDE.md'), originOf(dir), `${path.join(dir, 'CLAUDE.md')} (read in place of an AGENTS.md)`);
  // The config files: the user's, then from the root of the disk down to the working folder (direct ones first,
  // then those inside .opencode folders, as OpenCode merges them).
  const configs: Array<{ file: string; origin: HarnessOrigin; dir: string }> = [];
  const config = async (dir: string, file: string, origin: HarnessOrigin): Promise<void> => {
    if ((await fileSize(file)) !== null) configs.push({ file, origin, dir });
  };
  for (const name of ['opencode.json', 'opencode.jsonc']) await config(configHome, path.join(configHome, name), 'user');
  for (const dir of ancestors(cwd)) for (const name of ['opencode.json', 'opencode.jsonc']) await config(dir, path.join(dir, name), originOf(dir));
  for (const dir of ancestors(cwd)) for (const name of ['opencode.json', 'opencode.jsonc']) await config(dir, path.join(dir, '.opencode', name), originOf(dir));
  const read = await Promise.all(configs.map((one) => readJsonc(one.file)));
  // Configured instructions, after the AGENTS.md files: a path from the working folder up to the project's root, from
  // the home folder, as written, or an address fetched when the config loads.
  for (const [index, source] of configs.entries()) {
    const entries = read[index]?.['instructions'];
    for (const entry of Array.isArray(entries) ? entries.slice(0, 50) : []) {
      if (typeof entry !== 'string' || entry.trim() === '') continue;
      if (/^https?:\/\//i.test(entry)) {
        instructions.push(part(`${source.file}#${entry}`, entry.replace(/^https?:\/\//i, '').slice(0, 60), source.origin, null, null, `${entry} · fetched when OpenCode loads ${source.file}`, false));
        continue;
      }
      const dirs = entry.startsWith('~/') ? [home] : path.isAbsolute(entry) ? ['/'] : between(root, cwd).reverse();
      const written = entry.startsWith('~/') ? entry.slice(2) : entry;
      for (const dir of dirs) for (const file of await namedFiles(dir, written)) await add(file, originOf(path.dirname(file)), `${file} · named in ${source.file}`);
    }
  }
  // Skills: the project's (.opencode, then the folders other tools use) over the user's.
  const projectSkills = between(root, cwd).reverse().flatMap((dir) => ['.opencode', '.claude', '.agents'].map((tool) => ({ dir: path.join(dir, tool, 'skills'), origin: 'project' as const })));
  const skills = await skillsByPrecedence([...projectSkills, { dir: path.join(configHome, 'skills'), origin: 'user' }, { dir: path.join(home, '.claude', 'skills'), origin: 'user' }, { dir: path.join(home, '.agents', 'skills'), origin: 'user' }]);
  // Plugins stand where hooks stand for the others: code of the user's that OpenCode runs on its events.
  const hooks: HarnessPart[] = [];
  for (const source of [
    { dir: path.join(root, '.opencode', 'plugins'), origin: 'project' as const },
    { dir: path.join(configHome, 'plugins'), origin: 'user' as const },
  ]) {
    const names = await fs
      .readdir(source.dir)
      .then((all) => all.filter((name) => /\.(ts|js|mjs)$/.test(name)).sort().slice(0, 50))
      .catch((): string[] => []);
    for (const name of names) hooks.push(part(path.join(source.dir, name), `${name} · plugin`, source.origin, path.join(source.dir, name), null, `${path.join(source.dir, name)} · runs on OpenCode’s events`, false));
  }
  const mcp = [
    ...(options.door ? [part('mozel-door', 'Mozel · HTTP', 'app', null, null, 'Mozel’s own server (the door)', false)] : []),
    ...configs.flatMap((source, index) => openCodeMcpParts(read[index] ?? null, source.origin, source.file)),
  ];
  const leaves: HarnessPart[] = [part('mozel-access', options.access, 'app', null, null, 'The leave Mozel gives this conversation (the field’s menu)', false)];
  const totals = { allow: 0, ask: 0, deny: 0 };
  for (const [index, source] of configs.entries()) {
    const said = openCodeLeaves(read[index] ?? null);
    if (said.allow + said.ask + said.deny === 0) continue;
    totals.allow += said.allow;
    totals.ask += said.ask;
    totals.deny += said.deny;
    leaves.push({ ...part(source.file, `${path.basename(source.file)} · ${leavesSum(said.allow, said.ask, said.deny)}`, source.origin, source.file, null, source.file, false), counts: said });
  }
  const agents: string[] = [];
  for (const dir of between(root, cwd).reverse()) agents.push(...(await markdownIn(path.join(dir, '.opencode', 'agents'), 0)));
  agents.push(...(await markdownIn(path.join(configHome, 'agents'), 0)));
  if (agents.length > 0) leaves.push(part('subagents', `subagents · ${agents.length}`, 'project', null, null, agents.map((file) => path.basename(file, '.md')).join(', '), false));
  extra.subagents = await subagentsOf(agents, (file) => (inside(file, root) ? 'project' : 'user'));
  return [
    layer('memory', 'always', memory.length === 0 ? 'none' : sizeWords(totalBytes(memory)), memory),
    layer('instructions', 'start', filesSum(instructions), markMost(instructions)),
    layer('skills', 'used', skills.length === 0 ? 'none' : `${skills.length} · read when used`, skills),
    layer('mcp', 'start', mcp.length === 0 ? 'none' : `${mcp.length} ${mcp.length === 1 ? 'server' : 'servers'}`, mcp),
    layer('hooks', 'event', hooks.length === 0 ? 'none' : `${hooks.length} ${hooks.length === 1 ? 'plugin' : 'plugins'}`, hooks),
    layer('leaves', 'always', leavesSum(totals.allow, totals.ask, totals.deny), leaves),
  ];
}

export async function readHarness(options: HarnessReadOptions): Promise<HarnessMap> {
  const root = await projectRoot(options.cwd);
  const acp = options.driver === 'acp' ? (options.program ?? '') : '';
  const known = options.driver === 'claude' || options.driver === 'codex' || acp === 'gemini' || acp === 'opencode';
  // Asked once, read-only: Claude Code and Codex by their own switches, an ACP agent in its planning mode.
  const canAsk = known;
  let layers: HarnessLayer[];
  const extra: HarnessExtra = {};
  if (options.driver === 'claude') layers = await readClaude(options, root, extra);
  else if (options.driver === 'codex') layers = await readCodex(options, root);
  else if (acp === 'gemini') layers = await readGemini(options, root);
  else if (acp === 'opencode') layers = await readOpenCode(options, root, extra);
  else {
    // An agent whose own files Mozel does not read yet: what Mozel gives it.
    layers = [layer('memory', 'always', 'none', []), layer('leaves', 'always', 'Mozel’s', [part('mozel-access', options.access, 'app', null, null, 'The leave Mozel gives this conversation', false)])];
  }
  return { threadId: options.threadId, driver: options.driver, cwd: options.cwd, root, layers: await withCosts(layers), known, canAsk, readAt: options.now ?? Date.now(), context: options.context ?? null, ...(extra.subagents ? { subagents: extra.subagents } : {}), ...(extra.commands ? { commands: extra.commands } : {}) };
}

/** The files a proposal may change: the words of the harness (instructions, skills, the memory's index, subagents). */
export async function editableFiles(map: HarnessMap, home: string, program = ''): Promise<Array<{ path: string; name: string; layer: string; absent?: boolean }>> {
  const out: Array<{ path: string; name: string; layer: string; absent?: boolean }> = [];
  for (const one of map.layers) for (const item of one.parts) if (item.editable && item.path) out.push({ path: item.path, name: item.name, layer: one.kind });
  if (map.driver === 'claude') {
    const dirs = [...between(map.root, map.cwd).map((dir) => path.join(dir, '.claude', 'agents')), path.join(home, '.claude', 'agents')];
    for (const dir of dirs) for (const file of await markdownIn(dir)) out.push({ path: file, name: path.basename(file, '.md'), layer: 'subagent' });
  }
  // Settings (permission rules included): the files each agent reads them from that exist, and the project's own file
  // even where it does not exist yet (a change may write it whole).
  for (const file of settingsFilesOf(map, home, program)) {
    const there = (await fileSize(file.path)) !== null;
    if (there || file.project) out.push({ path: file.path, name: shortName(file.path), layer: 'settings', ...(there ? {} : { absent: true }) });
  }
  return out;
}

/** The settings files of an agent, as its documents name them; `project` marks the one a change may make. */
function settingsFilesOf(map: HarnessMap, home: string, program: string): Array<{ path: string; project: boolean }> {
  if (map.driver === 'claude') return [{ path: path.join(home, '.claude', 'settings.json'), project: false }, { path: path.join(map.cwd, '.claude', 'settings.json'), project: true }, { path: path.join(map.root, '.claude', 'settings.local.json'), project: false }];
  if (map.driver === 'codex') return [{ path: path.join(home, '.codex', 'config.toml'), project: false }, { path: path.join(home, '.codex', 'hooks.json'), project: false }, { path: path.join(map.root, '.codex', 'config.toml'), project: true }, { path: path.join(map.root, '.codex', 'hooks.json'), project: false }];
  if (program === 'gemini') return [{ path: path.join(home, '.gemini', 'settings.json'), project: false }, { path: path.join(map.root, '.gemini', 'settings.json'), project: true }];
  if (program === 'opencode') {
    const configHome = path.join(home, '.config', 'opencode');
    return [{ path: path.join(configHome, 'opencode.json'), project: false }, { path: path.join(configHome, 'opencode.jsonc'), project: false }, { path: path.join(map.root, 'opencode.jsonc'), project: false }, { path: path.join(map.root, 'opencode.json'), project: true }];
  }
  return [];
}

export interface HarnessDeskDeps {
  /** The harness of a conversation, read now. */
  map: (threadId: string) => Promise<HarnessMap>;
  /** Who is asked about a conversation's harness (Mozel's own AI through its host); null when it cannot be asked. */
  program: (threadId: string) => Promise<OnceAgent | null>;
  home: string;
  /** The program an ACP conversation runs ("gemini", "opencode"): whose settings files are offered. */
  programName?: (threadId: string) => string;
  timeoutMs?: number;
  /** What Mozel recorded of the project's conversations with this agent, for a recommended setup. */
  use?: (threadId: string) => HarnessUse | null;
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The folders from the root down to the working folder, relative to the root ('' for the root). */
export function dirsBetween(root: string, cwd: string): string[] {
  const rel = path.relative(root, cwd);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return [''];
  const out = [''];
  let at = '';
  for (const piece of rel.split(path.sep).filter(Boolean)) {
    at = at === '' ? piece : `${at}/${piece}`;
    out.push(at);
  }
  return out;
}

/** A settings file by its name: what a proposal must keep valid, and whose widening is said before Apply. */
const SETTINGS_FILE = /(^|\/)(settings(\.local)?\.json|\.mcp\.json|config\.toml|hooks\.json|opencode\.jsonc?)$/;

/** Proposals asked for in words, kept until they are applied or dropped (the newest twenty). */
export class HarnessDesk {
  private readonly proposals = new Map<string, HarnessProposal>();
  /** What the last check for contradictions found, by conversation (in memory). */
  private readonly found = new Map<string, HarnessConflict[]>();
  private readonly deps: HarnessDeskDeps;

  constructor(deps: HarnessDeskDeps) {
    this.deps = deps;
  }

  /** The harness's files of words, read now (each at most `PROPOSE_FILE_MAX`); a settings file not made yet as empty. */
  private async words(map: HarnessMap): Promise<Array<{ path: string; name: string; layer: string; text: string }>> {
    const listed = (await editableFiles(map, this.deps.home, this.deps.programName?.(map.threadId) ?? '')).filter((file, index, all) => all.findIndex((other) => other.path === file.path) === index);
    const files: Array<{ path: string; name: string; layer: string; text: string }> = [];
    for (const file of listed) {
      if (file.absent) {
        files.push({ path: file.path, name: file.name, layer: file.layer, text: '' });
        continue;
      }
      const bytes = await fileSize(file.path);
      if (bytes === null || bytes > PROPOSE_FILE_MAX) continue;
      const text = await readText(file.path);
      if (text !== null) files.push({ ...file, text });
    }
    return files;
  }

  /**
   * Instructions that contradict each other, within a file or across files (Claude Code's /doctor prompt-audit): the
   * conversation's agent is asked once, read-only, and only what it quotes exactly from the files is kept.
   */
  async audit(threadId: string): Promise<HarnessConflict[]> {
    const map = await this.deps.map(threadId);
    const agent = await this.deps.program(threadId);
    if (!agent) throw new Error('The program of this conversation’s agent was not found.');
    const files = (await this.words(map)).filter((file) => file.layer === 'instructions' || file.layer === 'memory');
    if (files.length === 0) return [];
    const value = await askOnce(agent, { cwd: map.cwd, prompt: conflictsPrompt(files), shape: HARNESS_CONFLICTS_SHAPE, what: 'list', timeoutMs: this.deps.timeoutMs ?? 5 * 60_000 });
    const texts = new Map(files.map((file) => [file.path, file.text]));
    const found = conflictsFrom(value, texts);
    if (typeof found === 'string') throw new Error(found);
    // Where each quote stands in its file: the setup page links the two lines. Kept for a recommended setup.
    const lined = found.map((one) => conflictLines(one, texts));
    this.found.set(threadId, lined);
    return lined;
  }

  /** The paths a new file of the harness may take in this project (relative to its root), and its files there now. */
  private harnessPaths(map: HarnessMap, threadId: string): { specs: string[]; existing: Set<string> } {
    const specs = harnessPathspecs(map.driver, this.deps.programName?.(threadId) ?? '', dirsBetween(map.root, map.cwd));
    const existing = new Set<string>();
    for (const one of map.layers.flatMap((layer) => layer.parts)) {
      const rel = relativeTo(map.root, one.path);
      if (rel !== null) existing.add(rel);
    }
    for (const one of [...(map.subagents ?? []), ...(map.commands ?? [])]) {
      const rel = relativeTo(map.root, one.path);
      if (rel !== null) existing.add(rel);
    }
    return { specs, existing };
  }

  /**
   * A recommended setup: the conversation's agent asked once, read-only, with the harness's files, each part's weight
   * and use as Mozel recorded it (all of its record), and what the last check found. Only changes that name an
   * existing part, or a new file inside the harness's own paths that is not there yet, are kept; nothing is written.
   */
  async recommend(threadId: string): Promise<HarnessRecommendation> {
    const map = await this.deps.map(threadId);
    const agent = await this.deps.program(threadId);
    if (!agent) throw new Error('The program of this conversation’s agent was not found.');
    const files = await this.words(map);
    if (files.length === 0) throw new Error('This agent is given no file of words here to change.');
    const view = placeOf(map);
    const use = this.deps.use?.(threadId) ?? null;
    const ran = use ? inRange(use, 'all') : [];
    const uses = ran.length > 0 ? partUses(view, ran) : null;
    const parts: RecommendPart[] = [];
    const at = (file: string | null): string => relativeTo(map.root, file) ?? file ?? '';
    // Mozel's own parts (its leave, its memory, its door) are no file of the agent's: no edit can change them, so they
    // are not offered.
    for (const cluster of view.clusters) for (const one of cluster.parts.filter((part) => part.origin !== 'app')) parts.push({ ref: `P${parts.length + 1}`, id: one.id, cat: cluster.id, label: one.label, path: at(one.path), tokens: one.tokens, use: useWords(uses?.get(one.id)) });
    for (const one of view.agents) parts.push({ ref: `P${parts.length + 1}`, id: `agent:${one.id}`, cat: 'agents', label: one.name, path: at(one.path), tokens: one.tokens, use: useWords(uses?.get(`agent:${one.id}`)) });
    const { specs, existing } = this.harnessPaths(map, threadId);
    const value = await askOnce(agent, { cwd: map.cwd, prompt: recommendPrompt(parts, this.found.get(threadId) ?? [], specs, files), shape: HARNESS_RECOMMEND_SHAPE, what: 'recommendation', timeoutMs: this.deps.timeoutMs ?? 5 * 60_000 });
    const read = recommendFrom(value, parts, specs, existing);
    if (typeof read === 'string') throw new Error(read);
    // A file to add that is there after all (one the map does not show as a part) is no addition.
    const changes = [];
    let refused = read.refused;
    for (const one of read.changes) {
      if (one.path && (await exists(path.join(map.root, one.path)))) refused += 1;
      else changes.push(one);
    }
    const before = startTokens(map);
    return { changes, refused, before, after: before - changes.filter((one) => one.kind !== 'keep-question').reduce((sum, one) => sum + one.saves, 0) };
  }

  async propose(threadId: string, words: string, newFile?: string): Promise<HarnessProposal> {
    if (words.trim() === '') throw new Error('Say what should change.');
    const map = await this.deps.map(threadId);
    const agent = await this.deps.program(threadId);
    if (!agent) throw new Error('The program of this conversation’s agent was not found.');
    const files = await this.words(map);
    // A recommended part to add: a new file inside the harness's own paths, not there yet, offered empty to the edit.
    if (newFile !== undefined) {
      const { specs, existing } = this.harnessPaths(map, threadId);
      const full = path.join(map.root, newFile);
      if (!addablePath(newFile, specs, existing) || (await exists(full))) throw new Error('That file is not a new file of the harness.');
      files.push({ path: full, name: newFile, layer: SETTINGS_FILE.test(newFile) ? 'settings' : 'new', text: '' });
    }
    if (files.length === 0) throw new Error('This agent is given no file of words here to change.');
    const value = await askOnce(agent, { cwd: map.cwd, prompt: harnessPrompt(words, files), shape: HARNESS_EDIT_SHAPE, what: 'change', timeoutMs: this.deps.timeoutMs ?? 5 * 60_000 });
    const edit = harnessEditFrom(value, new Set(files.map((file) => file.path)));
    if (typeof edit === 'string') throw new Error(edit);
    const chosen = files.find((file) => file.path === edit.file)!;
    const before = chosen.text;
    const after = applyEdit(before, edit);
    if (typeof after !== 'string') throw new Error(after.problem);
    // A settings file must stay what its program reads, and what the change lets the agent do is said before Apply.
    const settings = chosen.layer === 'settings';
    const problem = settings ? settingsProblem(edit.file, after) : null;
    if (problem) throw new Error(problem);
    const proposal: HarnessProposal = { id: randomUUID(), threadId, edit, diff: editDiff(edit.file, before, after), hash: sha(before), widens: settings ? settingsWidens(edit.file, before, after) : [] };
    this.proposals.set(proposal.id, proposal);
    while (this.proposals.size > 20) this.proposals.delete(this.proposals.keys().next().value!);
    return proposal;
  }

  /** Writes a proposal into its file, if the file is still as it was read. */
  async apply(threadId: string, proposalId: string): Promise<{ file: string }> {
    const proposal = this.proposals.get(proposalId);
    if (!proposal || proposal.threadId !== threadId) throw new Error('That proposal is no longer here: ask again.');
    // A settings file the proposal makes is not there yet: it is read as empty, and made with its folder.
    const text = (await readText(proposal.edit.file)) ?? (proposal.hash === sha('') ? '' : null);
    if (text === null) throw new Error('The file is gone.');
    if (sha(text) !== proposal.hash) throw new Error('The file has changed since the proposal was made: ask again.');
    const after = applyEdit(text, proposal.edit);
    if (typeof after !== 'string') throw new Error(after.problem);
    await fs.mkdir(path.dirname(proposal.edit.file), { recursive: true });
    await fs.writeFile(proposal.edit.file, after, 'utf8');
    this.proposals.delete(proposalId);
    return { file: proposal.edit.file };
  }

  drop(proposalId: string): void {
    this.proposals.delete(proposalId);
  }
}
