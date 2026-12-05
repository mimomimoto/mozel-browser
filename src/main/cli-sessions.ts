// The sessions Claude Code and Codex keep of their own, on this Mac (as T3 Code, Conductor and Zed import them): listed
// when the user asks (newest first, each with its folder, its title and when), and one read back to be brought into
// Mozel as a conversation that goes on in the same session. Only read, never written, and only from the programs' own
// folders.
//
// Claude Code: `~/.claude/projects/<folder>/<session id>.jsonl`, lines of `user` and `assistant` messages (each with its
// `cwd`), and an `ai-title`. Codex: `~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-…-<id>.jsonl`, a `session_meta` (its id
// and cwd), then `response_item` messages. (`MOZEL_CLAUDE_HOME` and `MOZEL_CODEX_HOME` name other folders: the tests'.)

import { open, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type CliProgram = 'claude' | 'codex';

/** A session as the list shows it. */
export interface CliSession {
  program: CliProgram;
  id: string;
  /** The folder it worked in. */
  cwd: string;
  title: string;
  /** When it was last written. */
  at: number;
  /** Its file, for reading it back (never shown). */
  file: string;
}

/** What was said in a session, as Mozel shows it: the user's words and the agent's answers, in order. */
export interface CliSaid {
  role: 'user' | 'agent';
  text: string;
  at: number;
}

const SESSIONS_MAX = 60;
const HEAD_BYTES = 256 * 1024;
const FILE_MAX = 64 * 1024 * 1024;
const SAID_MAX = 400;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const claudeHome = (): string => process.env['MOZEL_CLAUDE_HOME'] || path.join(os.homedir(), '.claude');
const codexHome = (): string => process.env['MOZEL_CODEX_HOME'] || path.join(os.homedir(), '.codex');

/** The first bytes of a file, as lines (the last one, cut, left out). */
async function headLines(file: string, bytes = HEAD_BYTES): Promise<string[]> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const lines = text.split('\n');
    if (bytesRead === bytes) lines.pop();
    return lines;
  } finally {
    await handle.close();
  }
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The words of a message's content: a string, or its text blocks (tool calls, results and pictures left out). */
function wordsOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (block && typeof block === 'object' ? (block as Record<string, unknown>) : {}))
    .filter((block) => block['type'] === 'text' || block['type'] === 'input_text' || block['type'] === 'output_text')
    .map((block) => str(block['text']))
    .join('\n')
    .trim();
}

/** Words a program puts in front of a session that the user did not write (instructions, the environment, commands). */
function isOwnWords(text: string): boolean {
  const t = text.trimStart();
  return t === '' || t.startsWith('<') || t.startsWith('# AGENTS.md') || t.startsWith('Caveat:');
}

const firstLine = (text: string): string => (text.trim().split('\n')[0] ?? '').replace(/\s+/g, ' ').slice(0, 120);

/** The newest files under a folder that match, at most `max`, newest first. */
async function newest(files: string[], max: number): Promise<Array<{ file: string; at: number }>> {
  const dated = await Promise.all(files.map(async (file) => ({ file, at: (await stat(file).catch(() => null))?.mtimeMs ?? 0 })));
  return dated.filter((one) => one.at > 0).sort((a, b) => b.at - a.at).slice(0, max);
}

async function claudeSessions(): Promise<CliSession[]> {
  const projects = path.join(claudeHome(), 'projects');
  const folders = await readdir(projects).catch(() => [] as string[]);
  const files: string[] = [];
  for (const folder of folders) {
    for (const name of await readdir(path.join(projects, folder)).catch(() => [] as string[])) if (ID.test(name.replace(/\.jsonl$/, '')) && name.endsWith('.jsonl')) files.push(path.join(projects, folder, name));
  }
  const out: CliSession[] = [];
  for (const { file, at } of await newest(files, SESSIONS_MAX * 2)) {
    let cwd = '';
    let title = '';
    let first = '';
    for (const line of await headLines(file).catch(() => [] as string[])) {
      const o = parse(line);
      if (!o) continue;
      if (o['type'] === 'ai-title' && str(o['aiTitle'])) title = str(o['aiTitle']);
      if (o['type'] !== 'user' || o['isMeta'] === true || o['isSidechain'] === true) continue;
      if (!cwd && path.isAbsolute(str(o['cwd']))) cwd = str(o['cwd']);
      const words = wordsOf((o['message'] as Record<string, unknown> | undefined)?.['content']);
      if (!first && !isOwnWords(words)) first = firstLine(words);
    }
    if (!cwd || (!title && !first)) continue;
    out.push({ program: 'claude', id: path.basename(file, '.jsonl'), cwd, title: title || first, at, file });
  }
  return out;
}

async function codexSessions(): Promise<CliSession[]> {
  const root = path.join(codexHome(), 'sessions');
  const files: string[] = [];
  // Its folders by date, the newest first, until there are enough.
  const years = (await readdir(root).catch(() => [] as string[])).filter((name) => /^\d{4}$/.test(name)).sort().reverse();
  outer: for (const year of years) {
    for (const month of (await readdir(path.join(root, year)).catch(() => [] as string[])).filter((name) => /^\d{2}$/.test(name)).sort().reverse()) {
      for (const day of (await readdir(path.join(root, year, month)).catch(() => [] as string[])).filter((name) => /^\d{2}$/.test(name)).sort().reverse()) {
        for (const name of await readdir(path.join(root, year, month, day)).catch(() => [] as string[])) if (/^rollout-.*\.jsonl$/.test(name)) files.push(path.join(root, year, month, day, name));
        if (files.length >= SESSIONS_MAX * 2) break outer;
      }
    }
  }
  const out: CliSession[] = [];
  for (const { file, at } of await newest(files, SESSIONS_MAX * 2)) {
    let id = '';
    let cwd = '';
    let first = '';
    for (const line of await headLines(file).catch(() => [] as string[])) {
      const o = parse(line);
      const payload = (o?.['payload'] ?? {}) as Record<string, unknown>;
      if (o?.['type'] === 'session_meta') {
        id = str(payload['id']);
        cwd = str(payload['cwd']);
      } else if (o?.['type'] === 'response_item' && payload['type'] === 'message' && payload['role'] === 'user' && !first) {
        const words = wordsOf(payload['content']);
        if (!isOwnWords(words)) first = firstLine(words);
      }
    }
    if (!ID.test(id) || !path.isAbsolute(cwd) || !first) continue;
    out.push({ program: 'codex', id, cwd, title: first, at, file });
  }
  return out;
}

/**
 * A folder the agents worked in, as the desk offers it: its project's main checkout, by which programs (their ids:
 * `claude`, `codex`, and every program whose logs Mozel reads, main/agent-logs.ts), how often, when last.
 */
export interface CliFolder {
  folder: string;
  programs: string[];
  sessions: number;
  at: number;
}

/** A session, or a program's sessions in one folder (`count` of them, from its logs), as `cliFolders` takes them. */
export interface WorkedIn {
  program: string;
  cwd: string;
  at: number;
  count?: number;
}

/**
 * The projects the sessions worked in: each session's folder taken to its project's main checkout (a worktree's sessions
 * count for the repository it belongs to), what `skip` says is not to be offered left out (before and after), the one
 * worked in last first, `max` at most.
 */
export async function cliFolders(sessions: ReadonlyArray<WorkedIn>, rootOf: (cwd: string) => Promise<string | null>, skip: (folder: string) => boolean, max = 6): Promise<CliFolder[]> {
  const roots = new Map<string, string | null>();
  const found = new Map<string, CliFolder>();
  for (const session of sessions) {
    if (skip(session.cwd)) continue;
    if (!roots.has(session.cwd)) roots.set(session.cwd, await rootOf(session.cwd));
    const root = roots.get(session.cwd);
    if (!root || skip(root)) continue;
    const entry = found.get(root) ?? { folder: root, programs: [], sessions: 0, at: 0 };
    entry.sessions += Math.max(1, session.count ?? 1);
    entry.at = Math.max(entry.at, session.at);
    if (!entry.programs.includes(session.program)) entry.programs.push(session.program);
    found.set(root, entry);
  }
  return [...found.values()].sort((a, b) => b.at - a.at).slice(0, max);
}

/** The sessions of both programs on this Mac, newest first, a few dozen at most. */
export async function listCliSessions(): Promise<CliSession[]> {
  const [claude, codex] = await Promise.all([claudeSessions().catch(() => []), codexSessions().catch(() => [])]);
  return [...claude, ...codex].sort((a, b) => b.at - a.at).slice(0, SESSIONS_MAX);
}

/** What was said in a session of the list (found again by its program and id), oldest first, a few hundred at most. */
export async function readCliSession(program: CliProgram, id: string): Promise<{ session: CliSession; said: CliSaid[] } | null> {
  if (!ID.test(id)) return null;
  const session = (await listCliSessions()).find((one) => one.program === program && one.id === id);
  if (!session) return null;
  const size = (await stat(session.file).catch(() => null))?.size ?? 0;
  if (size === 0 || size > FILE_MAX) return null;
  const said: CliSaid[] = [];
  for (const line of await headLines(session.file, size)) {
    const o = parse(line);
    if (!o) continue;
    const at = Date.parse(str(o['timestamp'])) || session.at;
    if (program === 'claude') {
      if ((o['type'] !== 'user' && o['type'] !== 'assistant') || o['isMeta'] === true || o['isSidechain'] === true) continue;
      const words = wordsOf((o['message'] as Record<string, unknown> | undefined)?.['content']);
      if (o['type'] === 'user' && isOwnWords(words)) continue;
      if (words !== '') said.push({ role: o['type'] === 'user' ? 'user' : 'agent', text: words, at });
    } else {
      const payload = (o['payload'] ?? {}) as Record<string, unknown>;
      if (o['type'] !== 'response_item' || payload['type'] !== 'message') continue;
      const words = wordsOf(payload['content']);
      if (payload['role'] === 'user' && !isOwnWords(words)) said.push({ role: 'user', text: words, at });
      else if (payload['role'] === 'assistant' && words !== '') said.push({ role: 'agent', text: words, at });
    }
  }
  // A long session keeps its beginning and its end; an answer in several pieces stays as it came.
  return { session, said: said.length > SAID_MAX ? [...said.slice(0, 20), ...said.slice(said.length - (SAID_MAX - 20))] : said };
}
