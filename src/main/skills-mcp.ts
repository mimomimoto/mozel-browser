// A project's skills and MCP servers (shared/skills-mcp.ts), read from every provider's own files. A change is planned
// as the exact text each file will hold, shown, then written only when the user presses Apply and only if every file is
// unchanged since it was read. Writes go into the project only, never into the user's own settings files;
// `~/.claude.json` is read only for its `mcpServers` (as Claude Code reads it) and never written. A removed skill, or a
// file an undo reverts, is moved aside into Mozel's profile, never deleted.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { skillFrom } from '../shared/plugins.ts';
import {
  foldDiff,
  KIT_AGENTS,
  KitWriteError,
  lineDiff,
  MCP_NAME,
  mcpFrom,
  PROJECT_MCP_FILE,
  variablesOf,
  withMcp,
  withoutMcp,
  SKILLS_DIRS,
  type KitAgent,
  type KitChange,
  type KitPlan,
  type KitServer,
  type KitSkill,
  type KitView,
} from '../shared/skills-mcp.ts';
import { parseJsonc } from '../shared/harness.ts';

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SKILL_FILES_MAX = 300;
const SKILL_BYTES_MAX = 8 * 1024 * 1024;
const FILE_BYTES_MAX = 1024 * 1024;

interface Pending {
  root: string;
  writes: Array<{ abs: string; before: string | null; after: string }>;
  copies: Array<{ from: string; to: string }>;
  asides: Array<{ from: string }>;
}

interface Done {
  root: string;
  writes: Array<{ abs: string; before: string | null; after: string }>;
  copies: Array<{ to: string; aside: string }>;
  asides: Array<{ from: string; to: string }>;
}

const HOME_SKILLS: Array<{ rel: string; readBy: KitAgent[] }> = [
  { rel: '.claude/skills', readBy: ['claude', 'opencode'] },
  { rel: '.agents/skills', readBy: ['codex', 'gemini', 'opencode'] },
  { rel: '.gemini/skills', readBy: ['gemini'] },
  { rel: '.config/opencode/skills', readBy: ['opencode'] },
];

const HOME_DIR: Record<KitAgent, string> = { claude: '.claude', codex: '.codex', gemini: '.gemini', opencode: '.config/opencode' };

async function readText(file: string): Promise<string | null> {
  try {
    const facts = await fs.lstat(file);
    if (!facts.isFile() || facts.size > FILE_BYTES_MAX) return null;
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

async function isDir(dir: string): Promise<boolean> {
  try {
    return (await fs.lstat(dir)).isDirectory();
  } catch {
    return false;
  }
}

async function skillsIn(dir: string, readBy: KitAgent[]): Promise<KitSkill[]> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const out: KitSkill[] = [];
  for (const name of names.sort().slice(0, 200)) {
    if (!SKILL_NAME.test(name)) continue;
    // Only a real skill folder, never a symlink (a link may lead out of the folder).
    if (!(await isDir(path.join(dir, name)))) continue;
    const text = await readText(path.join(dir, name, 'SKILL.md'));
    if (text === null) continue;
    out.push({ name, description: skillFrom(text.slice(0, 20_000), name).description, path: path.join(dir, name), dir, readBy });
  }
  return out;
}

const shown = (home: string, file: string): string => (file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file);

function fileState(text: string | null, agent: KitAgent): 'absent' | 'ok' | 'comments' | 'broken' {
  if (text === null) return 'absent';
  if (agent === 'codex' || text.trim() === '') return 'ok';
  try {
    JSON.parse(text);
    return 'ok';
  } catch {
    return parseJsonc(text) === null ? 'broken' : 'comments';
  }
}

export class SkillsMcp {
  private pending = new Map<string, Pending>();
  private done = new Map<string, Done>();

  private readonly deps: { home: string; asideDir: string; now?: () => number };

  constructor(deps: { home: string; asideDir: string; now?: () => number }) {
    this.deps = deps;
  }

  /** The user's own MCP servers per provider, from their own files (variable values are never kept). */
  private async yourServers(): Promise<KitServer[]> {
    const { home } = this.deps;
    const out: KitServer[] = [];
    // Claude Code's user servers live in ~/.claude.json beside the account data: only `mcpServers` is read.
    const claude = await readText(path.join(home, '.claude.json'));
    if (claude !== null) {
      let servers: unknown;
      try {
        servers = (JSON.parse(claude) as Record<string, unknown>)['mcpServers'];
      } catch {
        servers = null;
      }
      for (const entry of mcpFrom('claude', JSON.stringify({ mcpServers: servers ?? {} }))) out.push({ entry, agent: 'claude', file: '~/.claude.json' });
    }
    const sources: Array<{ agent: KitAgent; files: string[] }> = [
      { agent: 'codex', files: ['.codex/config.toml'] },
      { agent: 'gemini', files: ['.gemini/settings.json'] },
      { agent: 'opencode', files: ['.config/opencode/opencode.json', '.config/opencode/opencode.jsonc'] },
    ];
    for (const source of sources) {
      for (const rel of source.files) {
        const text = await readText(path.join(home, rel));
        for (const entry of mcpFrom(source.agent, text)) out.push({ entry, agent: source.agent, file: `~/${rel}` });
      }
    }
    return out;
  }

  private async yourSkills(): Promise<KitSkill[]> {
    const out: KitSkill[] = [];
    for (const one of HOME_SKILLS) out.push(...(await skillsIn(path.join(this.deps.home, one.rel), one.readBy)));
    return out;
  }

  async view(root: string): Promise<KitView> {
    const { home } = this.deps;
    const present: KitAgent[] = [];
    for (const agent of KIT_AGENTS) if (await isDir(path.join(home, HOME_DIR[agent]))) present.push(agent);
    const files: KitView['files'] = [];
    const projectServers: KitServer[] = [];
    for (const agent of KIT_AGENTS) {
      const file = PROJECT_MCP_FILE[agent];
      const text = await readText(path.join(root, file));
      files.push({ agent, file, state: fileState(text, agent) });
      for (const entry of mcpFrom(agent, text)) projectServers.push({ entry, agent, file });
    }
    const projectSkills: KitSkill[] = [];
    for (const dir of SKILLS_DIRS) projectSkills.push(...(await skillsIn(path.join(root, dir), dir === '.claude/skills' ? ['claude', 'opencode'] : ['codex', 'gemini', 'opencode'])).map((skill) => ({ ...skill, dir })));
    const yourSkills = (await this.yourSkills()).map((skill) => ({ ...skill, dir: shown(home, skill.dir) }));
    return { root, present, files, projectSkills, projectServers, yourSkills, yourServers: await this.yourServers() };
  }

  /** Computes the exact change from the files as they are now; nothing is written until `apply`. */
  async plan(root: string, change: KitChange): Promise<KitPlan> {
    const id = randomUUID();
    const pending: Pending = { root, writes: [], copies: [], asides: [] };
    const plan: KitPlan = { id, says: '', files: [], folders: [], variables: [], skipped: [] };
    const write = async (agent: KitAgent, make: (text: string | null) => string): Promise<void> => {
      const rel = PROJECT_MCP_FILE[agent];
      const abs = path.join(root, rel);
      const before = await readText(abs);
      let after: string;
      try {
        after = make(before);
      } catch (error) {
        if (error instanceof KitWriteError) {
          plan.skipped.push({ agent, why: `${rel}: ${error.message}` });
          return;
        }
        throw error;
      }
      if (after === before) return;
      pending.writes.push({ abs, before, after });
      plan.files.push({ file: rel, created: before === null, diff: foldDiff(lineDiff(before, after)) });
    };
    if (change.kind === 'add-mcp') {
      if (!MCP_NAME.test(change.from.name)) throw new Error('Not a server’s name');
      const source = (await this.yourServers()).find((one) => one.agent === change.from.agent && one.entry.name === change.from.name);
      if (!source) throw new Error('That server is no longer in your settings');
      for (const agent of change.to) await write(agent, (text) => withMcp(agent, text, source.entry));
      plan.variables = variablesOf(source.entry);
      plan.says = `Add ${source.entry.name}`;
    } else if (change.kind === 'remove-mcp') {
      if (!MCP_NAME.test(change.name)) throw new Error('Not a server’s name');
      for (const agent of change.agents)
        await write(agent, (text) => {
          if (text === null) throw new KitWriteError('the file is not there');
          return withoutMcp(agent, text, change.name);
        });
      plan.says = `Take ${change.name} out`;
    } else if (change.kind === 'add-skill') {
      const source = (await this.yourSkills()).find((skill) => skill.path === change.from);
      if (!source) throw new Error('That skill is no longer among yours');
      for (const dir of change.to) {
        const to = path.join(root, dir, source.name);
        if (await isDir(to)) {
          plan.skipped.push({ agent: dir === '.claude/skills' ? 'claude' : 'codex', why: `${dir}/${source.name} is there already` });
          continue;
        }
        const count = await countFiles(change.from);
        pending.copies.push({ from: change.from, to });
        plan.folders.push({ folder: `${dir}/${source.name}`, act: 'copy', files: count });
      }
      plan.says = `Add the skill ${source.name}`;
    } else {
      if (!SKILL_NAME.test(change.name)) throw new Error('Not a skill’s name');
      const from = path.join(root, change.dir, change.name);
      if (!(await isDir(from))) throw new Error('That skill is not in the project');
      pending.asides.push({ from });
      plan.folders.push({ folder: `${change.dir}/${change.name}`, act: 'aside', files: await countFiles(from).catch(() => 0) });
      plan.says = `Take the skill ${change.name} out`;
    }
    this.pending.set(id, pending);
    return plan;
  }

  /** Writes a plan if every file is unchanged since it was read; returns the id that undoes it. */
  async apply(id: string): Promise<string> {
    const pending = this.pending.get(id);
    if (!pending) throw new Error('That change was not offered, or is done');
    for (const one of pending.writes) if ((await readText(one.abs)) !== one.before) throw new Error(`${path.relative(pending.root, one.abs)} changed since it was read: look again`);
    this.pending.delete(id);
    const done: Done = { root: pending.root, writes: [], copies: [], asides: [] };
    for (const one of pending.writes) {
      await fs.mkdir(path.dirname(one.abs), { recursive: true });
      await fs.writeFile(one.abs, one.after, 'utf8');
      done.writes.push(one);
    }
    for (const one of pending.copies) {
      await copySkill(one.from, one.to);
      done.copies.push({ to: one.to, aside: '' });
    }
    for (const one of pending.asides) {
      const to = this.asidePath(pending.root, one.from);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.rename(one.from, to);
      done.asides.push({ from: one.from, to });
    }
    const undo = randomUUID();
    this.done.set(undo, done);
    return undo;
  }

  /** Reverts a change: files restored (a file the change created is moved aside), folders moved back. */
  async undo(id: string): Promise<void> {
    const done = this.done.get(id);
    if (!done) throw new Error('Nothing to undo');
    for (const one of done.writes) if ((await readText(one.abs)) !== one.after) throw new Error(`${path.relative(done.root, one.abs)} changed since: undo it in the file`);
    this.done.delete(id);
    for (const one of done.writes) {
      if (one.before === null) {
        const to = this.asidePath(done.root, one.abs);
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.rename(one.abs, to);
      } else await fs.writeFile(one.abs, one.before, 'utf8');
    }
    for (const one of done.copies) {
      const to = this.asidePath(done.root, one.to);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.rename(one.to, to);
    }
    for (const one of done.asides) {
      if (await isDir(one.from)) throw new Error(`${path.relative(done.root, one.from)} is there again: nothing moved back`);
      await fs.mkdir(path.dirname(one.from), { recursive: true });
      await fs.rename(one.to, one.from);
    }
  }

  private asidePath(root: string, abs: string): string {
    const stamp = new Date(this.deps.now?.() ?? Date.now()).toISOString().replace(/[:.]/g, '-');
    return path.join(this.deps.asideDir, `${path.basename(root)}-${stamp}-${randomUUID().slice(0, 6)}`, path.relative(root, abs));
  }
}

/** The files in a skill's folder within the limits; symlinks and anything other than files and folders are refused. */
async function walk(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const name = path.join(rel, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`${name} is a link: a skill is copied without links`);
    if (entry.isDirectory()) out.push(...(await walk(dir, name)));
    else if (entry.isFile()) out.push(name);
    if (out.length > SKILL_FILES_MAX) throw new Error(`More than ${SKILL_FILES_MAX} files: copy it by hand`);
  }
  return out;
}

async function countFiles(dir: string): Promise<number> {
  return (await walk(dir)).length;
}

async function copySkill(from: string, to: string): Promise<void> {
  const files = await walk(from);
  let bytes = 0;
  for (const rel of files) bytes += (await fs.lstat(path.join(from, rel))).size;
  if (bytes > SKILL_BYTES_MAX) throw new Error('The skill is larger than 8 MB: copy it by hand');
  for (const rel of files) {
    await fs.mkdir(path.dirname(path.join(to, rel)), { recursive: true });
    await fs.copyFile(path.join(from, rel), path.join(to, rel), fs.constants.COPYFILE_EXCL);
  }
}
