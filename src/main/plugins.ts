// Claude Code's plugins and the skills on this Mac, for Settings › Agents:
// plugins listed through Claude Code's own program (the user's `claude plugin list`, with its arguments as a list);
// skills read from their own files. Nothing is installed or removed here, and nothing is fetched by Mozel.

import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pluginsFrom, skillFrom, type PluginView, type SkillView } from '../shared/plugins.ts';

/** Claude Code's and Codex's programs on this Mac, and the environment they run in. */
export interface McpPrograms {
  /** The program's file, or null where it is not on this Mac. */
  find: (agent: 'claude' | 'codex') => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
}

const SKILLS_MAX = 200;

function run(program: string, args: string[], cwd: string, env: Record<string, string>): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = execFile(program, args, { cwd, env, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0;
      resolve({ code, out: stdout, err: stderr });
    });
    // Nothing is typed into it: a program that would ask ends instead of waiting.
    child.stdin?.end();
  });
}

const said = (result: { err: string; out: string }, fallback: string): string => (result.err.trim().split('\n').at(-1) || result.out.trim().split('\n').at(-1) || fallback).slice(0, 300);

/** The plugins that hold for the project (or for none), as Claude Code lists them; null when Claude Code is not here. */
export async function listPlugins(programs: McpPrograms, project: string | null): Promise<PluginView[] | null> {
  const program = await programs.find('claude');
  if (!program) return null;
  const result = await run(program, ['plugin', 'list', '--json'], project ?? os.homedir(), await programs.environment());
  if (result.code !== 0) throw new Error(`Claude Code could not list its plugins: ${said(result, 'no reason given')}`);
  return pluginsFrom(result.out, project);
}

/** The skills in a folder of skills (each in a folder of its own with a SKILL.md), by name. */
async function skillsIn(dir: string, where: SkillView['where']): Promise<SkillView[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const out: SkillView[] = [];
  for (const folder of names.slice(0, SKILLS_MAX)) {
    if (folder.startsWith('.')) continue;
    const file = path.join(dir, folder, 'SKILL.md');
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) continue;
    out.push({ ...skillFrom(text.slice(0, 20_000), folder), where, file });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Claude Code's skills of the user's own (`~/.claude/skills`) and the project's (`.claude/skills`). */
export async function listSkills(project: string | null, home = process.env['MOZEL_CLAUDE_HOME'] || path.join(os.homedir(), '.claude')): Promise<SkillView[]> {
  return [...(await skillsIn(path.join(home, 'skills'), 'yours')), ...(project ? await skillsIn(path.join(project, '.claude', 'skills'), 'project') : [])];
}
