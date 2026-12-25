// Read-only git helpers: what an agent or the user changed in a working directory, as `git status` and `git diff`
// report it. Nothing here writes to the repository, and nothing the repository names is run (see SAFE and `named`). The
// runner is also used through `hardenedGit` under the same rule, and every other reader of a repository goes through it.

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { plainName } from '../shared/diff-view.ts';
import { isPlainRef } from '../shared/tasks.ts';

const MAX_DIFF = 400_000;
/** Most of what one call prints when all of it is needed (a list of files, the lines a key is looked for in). */
const MAX_WHOLE = 32 * 1024 * 1024;

interface ChangedFile {
  path: string;
  /** Two-letter porcelain code (index + worktree), e.g. " M", "M ", "A ", "??", "D ". */
  status: string;
  untracked: boolean;
}

interface StatusResult {
  files: ChangedFile[];
  /** Filters of the repository's own configuration that were not run: files they rewrite may show as changed. */
  unfiltered: string[];
}

/**
 * Mozel only reads, and the folder may have come from anywhere (an archive with a `.git` inside). A repository's own
 * configuration can name programs for git to run while it reads, so for these calls:
 * - no file-system monitor (`core.fsmonitor`), no hooks, no external diff, no text converter;
 * - no signature is checked while commits are listed (`log.showSignature`): `gpg.program` is a program too;
 * - nothing is fetched: a repository that claims to be a partial clone names a remote to ask for what it lacks, and a
 *   remote can be a program (`ext::`);
 * - a folder that merely looks like a bare repository is not taken for one;
 * - a file's name is printed as it is written, not in octal where it is not ASCII;
 * - programs under names of the repository's own choosing are looked up and turned off one by one (`named`): filters,
 *   merge drivers and hooks set in the configuration, its submodules' among them. Those of the user's own configuration,
 *   such as Git LFS, stay.
 */
const SAFE = ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${os.devNull}`, '-c', 'log.showSignature=false', '-c', 'safe.bareRepository=explicit', '-c', 'core.quotePath=false'];
const SAFE_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'none', GIT_NO_LAZY_FETCH: '1' };
/** Variables that point git at another repository, set when Mozel itself was started from inside git. */
const ELSEWHERE = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_CONFIG_COUNT'];
/** Configuration through the environment (which takes any key name as is) came with git 2.31. */
const MIN_GIT = [2, 31] as const;

/** The environment of a call: nothing asked, nothing fetched, no other repository, and `config` over the repository's own. */
function safeEnv(config: ReadonlyArray<readonly [string, string]>, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...SAFE_ENV };
  for (const name of ELSEWHERE) delete env[name];
  for (const key of Object.keys(env)) if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) delete env[key];
  // Variables a caller sets on purpose (a scratch index for a checkpoint), after the inherited ones are removed.
  Object.assign(env, extra);
  if (config.length > 0) {
    env['GIT_CONFIG_COUNT'] = String(config.length);
    config.forEach(([key, value], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = key;
      env[`GIT_CONFIG_VALUE_${i}`] = value;
    });
  }
  return env;
}

function start(args: string[], cwd: string, env: NodeJS.ProcessEnv, maxBuffer: number): Promise<{ stdout: Buffer; code: number }> {
  return new Promise((resolve) => {
    execFile('git', [...SAFE, ...args], { cwd, maxBuffer, encoding: 'buffer', env }, (err, stdout) => {
      const code = err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as { code: number }).code ?? 1) : err ? 1 : 0;
      resolve({ stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0), code });
    });
  });
}

/**
 * Commands that start none of the programs `named` turns off: they read names, numbers, configuration and commits (`log`
 * and `show`: with SAFE, and PLAIN_DIFF where they print a diff). tests/git-programs.test.ts holds them to it.
 */
const RUNS_NOTHING: ReadonlySet<string> = new Set(['version', 'config', 'rev-parse', 'symbolic-ref', 'for-each-ref', 'rev-list', 'merge-base', 'remote', 'worktree', 'ls-tree', 'log', 'show', 'init']);

/**
 * What git printed, byte for byte (a patch: a file need not be UTF-8). Before any command that could start a program, the
 * repository's own programs are looked up and turned off.
 */
async function runBytes(args: string[], cwd: string, extra: Record<string, string> = {}, maxBuffer = MAX_WHOLE): Promise<{ stdout: Buffer; code: number }> {
  // (The command's own place: a caller may set something for it first, `-c key=value`.)
  const at = args.findIndex((arg, i) => arg !== '-c' && args[i - 1] !== '-c');
  const command = args[at] ?? '';
  if (RUNS_NOTHING.has(command)) return start(args, cwd, safeEnv([], extra), maxBuffer);
  const found = await named(cwd, extra['GIT_INDEX_FILE'] ?? null);
  // More submodules than are looked at: git is told to leave what is changed inside them alone, or is not asked.
  const leaving = found.whole ? args : command === 'status' || command === 'diff' ? args.toSpliced(at + 1, 0, '--ignore-submodules=dirty') : command === 'add' ? null : args;
  return leaving ? start(leaving, cwd, safeEnv(found.off, extra), maxBuffer) : { stdout: Buffer.alloc(0), code: 1 };
}

async function run(...asked: Parameters<typeof runBytes>): Promise<{ stdout: string; code: number }> {
  const { stdout, code } = await runBytes(...asked);
  return { stdout: stdout.toString('utf8'), code };
}

/** "git version 2.54.0 (Apple Git-157)" → whether it is new enough for what `run` relies on. */
export function gitIsRecent(versionLine: string): boolean {
  const match = /(\d+)\.(\d+)/.exec(versionLine);
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > MIN_GIT[0] || (major === MIN_GIT[0] && minor >= MIN_GIT[1]);
}

let recent: Promise<boolean> | null = null;
/** Asked once. With an older git the repository's filters cannot be kept from running, so git is not used at all. */
function usable(): Promise<boolean> {
  recent ??= run(['version'], os.homedir()).then(({ stdout, code }) => {
    const ok = code === 0 && gitIsRecent(stdout);
    if (code === 0 && !ok) console.warn(`[git] ${stdout.trim()} is older than ${MIN_GIT.join('.')}: the Changes view is off`);
    return ok;
  });
  return recent;
}

/** The repository root that contains `cwd`, or null when it is not inside a git work tree. */
export async function gitRoot(cwd: string): Promise<string | null> {
  if (!(await usable())) return null;
  const { stdout, code } = await run(['rev-parse', '--show-toplevel'], cwd);
  const root = stdout.trim();
  return code === 0 && root ? root : null;
}

/** Programs a configuration names, by what they are. */
interface OwnPrograms {
  filters: string[];
  /** Merge drivers (`merge.<name>.driver`). */
  drivers: string[];
  /** Hooks set in the configuration (`hook.<name>.command`, git 2.54): `core.hooksPath` says nothing of them. */
  hooks: string[];
}

/**
 * What a configuration gives a program to: from `git config --show-scope --name-only --get-regexp`, one
 * "scope<TAB>key" per line. Filters and merge drivers of the repository's own (`.git/config`, or a worktree's): the
 * user's stay. Hooks of any scope: no hook runs while Mozel looks.
 */
export function parseOwnPrograms(stdout: string): OwnPrograms {
  const found = { filters: new Set<string>(), drivers: new Set<string>(), hooks: new Set<string>() };
  for (const line of stdout.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab === -1) continue;
    const own = ['local', 'worktree'].includes(line.slice(0, tab));
    const key = line.slice(tab + 1);
    const filter = /^filter\.(.+)\.(?:clean|smudge|process)$/.exec(key)?.[1];
    const driver = /^merge\.(.+)\.driver$/.exec(key)?.[1];
    const hook = /^hook\.(.+)\.(?:command|event)$/.exec(key)?.[1];
    if (own && filter) found.filters.add(filter);
    if (own && driver) found.drivers.add(driver);
    if (hook) found.hooks.add(hook);
  }
  return { filters: [...found.filters].sort(), drivers: [...found.drivers].sort(), hooks: [...found.hooks].sort() };
}

/**
 * Configuration that leaves those without a program: a filter that changes nothing (and is not required), a merge done
 * as git does it for any file (one it cannot merge is a conflict), a hook that is off.
 */
function without({ filters, drivers, hooks }: OwnPrograms): Array<[string, string]> {
  return [
    ...filters.flatMap((name): Array<[string, string]> => [
      [`filter.${name}.clean`, ''],
      [`filter.${name}.smudge`, ''],
      [`filter.${name}.process`, ''],
      [`filter.${name}.required`, 'false'],
    ]),
    ...drivers.map((name): [string, string] => [`merge.${name}.driver`, 'git merge-file -q %A %O %B || false']),
    ...hooks.map((name): [string, string] => [`hook.${name}.enabled`, 'false']),
  ];
}

/** The most repositories inside a repository that are looked at. */
const INSIDE_MAX = 300;
/** How many of them at a time. */
const AT_ONCE = 8;

interface Named {
  /** The repository's own filters (not its submodules'), which the Changes view names. */
  filters: string[];
  off: Array<[string, string]>;
  /** Every repository inside it was looked at. */
  whole: boolean;
}

/** Lookups under way: the commands of one look at a folder, which start together, share one. */
const looking = new Map<string, Promise<Named>>();

/**
 * The programs a repository names, and the configuration that turns them off. `git status`, `git diff` and `git add` look
 * into its submodules with each one's own configuration, and what is set for the outer call holds in them: so theirs are
 * found too, however deep. `index`: the index the command works with, when it is not the checkout's own.
 */
function named(cwd: string, index: string | null = null): Promise<Named> {
  const key = `${cwd}\0${index ?? ''}`;
  const had = looking.get(key);
  if (had) return had;
  const found = lookUp(cwd, index).finally(() => looking.delete(key));
  looking.set(key, found);
  return found;
}

async function lookUp(cwd: string, index: string | null): Promise<Named> {
  const [own, inside] = await Promise.all([programsOf(cwd), repositoriesIn(cwd, index)]);
  const all: OwnPrograms = { filters: [...own.filters], drivers: [...own.drivers], hooks: [...own.hooks] };
  const seen = new Set<string>();
  let folders = inside;
  let whole = true;
  while (folders.length > 0) {
    const next: string[] = [];
    const fresh = [...new Set(folders)].filter((folder) => !seen.has(folder));
    const now = fresh.slice(0, INSIDE_MAX - seen.size);
    whole &&= now.length === fresh.length;
    for (const folder of now) seen.add(folder);
    for (let at = 0; at < now.length; at += AT_ONCE) {
      const looked = await Promise.all(now.slice(at, at + AT_ONCE).map((folder) => Promise.all([programsOf(folder), repositoriesIn(folder)])));
      for (const [theirs, deeper] of looked) {
        for (const kind of ['filters', 'drivers', 'hooks'] as const) all[kind].push(...theirs[kind]);
        next.push(...deeper);
      }
    }
    folders = next;
  }
  return { filters: own.filters, off: without({ filters: [...new Set(all.filters)], drivers: [...new Set(all.drivers)], hooks: [...new Set(all.hooks)] }), whole };
}

/** Where a checkout, given by its top folder, keeps its index and its configuration (a worktree shares the repository's); null for any other folder. */
async function gitDirs(folder: string): Promise<{ own: string; shared: string } | null> {
  const dot = path.join(folder, '.git');
  const facts = await fs.lstat(dot).catch(() => null);
  let own = dot;
  if (!facts?.isDirectory()) {
    if (!facts?.isFile() || facts.size > 8_192) return null;
    const elsewhere = /^gitdir: (.+)$/m.exec(await fs.readFile(dot, 'utf8').catch(() => ''))?.[1];
    if (!elsewhere) return null;
    own = path.resolve(folder, elsewhere.trim());
  }
  const shared = (await fs.readFile(path.join(own, 'commondir'), 'utf8').catch(() => '')).trim();
  return { own, shared: shared === '' ? own : path.resolve(own, shared) };
}

/**
 * How a file stands: another answer once it was written, whoever wrote it. (The time of its last change of any kind cannot
 * be set back, as the time of its content can.)
 */
async function stands(file: string): Promise<string> {
  const facts = await fs.stat(file).catch(() => null);
  return facts ? [facts.dev, facts.ino, facts.size, facts.mtimeMs, facts.ctimeMs].join(' ') : 'none';
}

/** What was read of a repository, for as long as the files it was read from stand as they did; the oldest go first. */
class Read<T> {
  private readonly kept = new Map<string, { stood: string; value: Promise<T> }>();
  of(key: string, stood: string, read: () => Promise<T>): Promise<T> {
    const had = this.kept.get(key);
    if (had?.stood === stood) return had.value;
    const value = read();
    this.kept.delete(key);
    this.kept.set(key, { stood, value });
    if (this.kept.size > 2 * INSIDE_MAX) this.kept.delete(this.kept.keys().next().value as string);
    return value;
  }
}

const configured = new Read<OwnPrograms>();
const indexed = new Read<string[]>();

/** The programs a repository's configuration names, read again when one of its files, or the user's, was written. */
async function programsOf(folder: string): Promise<OwnPrograms> {
  const dirs = await gitDirs(folder);
  if (!dirs) return readPrograms(folder);
  const own = [path.join(dirs.shared, 'config'), path.join(dirs.own, 'config.worktree')];
  const users = [process.env['GIT_CONFIG_GLOBAL'] ?? path.join(os.homedir(), '.gitconfig'), path.join(process.env['XDG_CONFIG_HOME'] ?? path.join(os.homedir(), '.config'), 'git', 'config')];
  const stood = (await Promise.all([...own, ...users].map(stands))).join('\n');
  // One that includes other files says nothing of when those are written: it is read each time.
  const texts = await Promise.all(own.map((file) => fs.readFile(file, 'utf8').catch(() => '')));
  if (texts.some((text) => /\[\s*include/i.test(text))) return readPrograms(folder);
  return configured.of(folder, stood, () => readPrograms(folder));
}

async function readPrograms(folder: string): Promise<OwnPrograms> {
  // Reading the configuration runs nothing. Exit 1: no such key.
  const { stdout, code } = await run(['config', '--show-scope', '--name-only', '--get-regexp', '^(filter\\..*\\.(clean|smudge|process)|merge\\..*\\.driver|hook\\..*\\.(command|event))$'], folder);
  return code === 0 ? parseOwnPrograms(stdout) : { filters: [], drivers: [], hooks: [] };
}

/** The repositories checked out inside a repository: its submodules, as an index names them, that have a `.git` of their own. */
async function repositoriesIn(folder: string, index: string | null = null): Promise<string[]> {
  const dirs = await gitDirs(folder);
  const file = index ?? (dirs && path.join(dirs.own, 'index'));
  const links = await (file ? indexed.of(file, await stands(file), () => listSubmodules(folder, index)) : listSubmodules(folder, index));
  if (links.length === 0) return [];
  const top = dirs ? folder : (await run(['rev-parse', '--show-toplevel'], folder)).stdout.trim();
  const inside = await Promise.all(links.map(async (link) => ((await fs.lstat(path.join(top, link, '.git')).catch(() => null)) ? path.join(top, link) : null)));
  return inside.filter((one): one is string => one !== null);
}

/** The paths an index gives to submodules, read as they come: an index can name a million files. */
function listSubmodules(folder: string, index: string | null): Promise<string[]> {
  return new Promise((resolve) => {
    const links: string[] = [];
    let rest = '';
    const child = spawn('git', [...SAFE, 'ls-files', '--stage', '-z', '--full-name', ':/'], { cwd: folder, env: safeEnv([], index === null ? {} : { GIT_INDEX_FILE: index }), stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text: string) => {
      const entries = (rest + text).split('\0');
      rest = entries.pop() ?? '';
      for (const entry of entries) if (entry.startsWith('160000 ')) links.push(entry.slice(entry.indexOf('\t') + 1));
    });
    child.on('error', () => resolve([]));
    child.on('close', () => resolve(links));
  });
}

/** A file's name as a pathspec that means that file alone: `[id].tsx` is a pattern to Git, `:x` a command, `-x` an option. */
export const exactly = (file: string): string => `:(literal)${file}`;

/** The uncommitted files of a checkout (changed, staged, new or gone; a renamed one by both names), by path; none when Git cannot tell. */
export async function uncommittedFiles(folder: string): Promise<string[]> {
  if (!(await usable())) return [];
  const out = await run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], folder);
  return out.code === 0 ? parsePorcelain(out.stdout).map((entry) => entry.path) : [];
}

/** The files with something staged in a checkout, by path. */
export async function stagedFiles(folder: string): Promise<string[]> {
  if (!(await usable())) return [];
  const out = await run(['diff', '--cached', '--name-only', '-z', '--no-renames'], folder);
  return out.code === 0 ? out.stdout.split('\0').filter(Boolean) : [];
}

/** A file with conflict marks in it is not looked for them beyond this size. */
const MARKED_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Why a commit must not be made in a checkout now, in words; null when it may. A merge whose files still have their
 * conflict marks would be committed with them. And in the middle of a merge only all of it can be committed: a commit of
 * some files (`some`) empties the index first, and the merge would end as if it had never begun.
 */
export async function whyNoCommit(root: string, some: boolean): Promise<string | null> {
  if (!(await usable())) return null;
  const unmerged = await run(['ls-files', '--unmerged', '-z'], root);
  const marked: string[] = [];
  for (const file of new Set(unmerged.stdout.split('\0').filter(Boolean).map((entry) => entry.slice(entry.indexOf('\t') + 1)))) {
    const full = path.resolve(root, file);
    const facts = await fs.lstat(full).catch(() => null);
    if (!facts?.isFile() || facts.size > MARKED_MAX_BYTES) continue;
    const text = await fs.readFile(full, 'latin1').catch(() => '');
    if (/^<{7}(?: |\r?$)/m.test(text) && /^>{7}(?: |\r?$)/m.test(text)) marked.push(file);
  }
  if (marked.length > 0) return `Not put together yet: ${marked.slice(0, 3).join(', ')}${marked.length > 3 ? ` and ${marked.length - 3} more` : ''} still ${marked.length === 1 ? 'has' : 'have'} conflict marks`;
  if (some && (await run(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], root)).code === 0) return 'A merge is under way here: commit all of it, or finish it first';
  return null;
}

/** Parses `git status --porcelain=v1 -z` output: NUL-separated "XY path" records (renames carry a second path). */
export function parsePorcelain(stdout: string): ChangedFile[] {
  const out: ChangedFile[] = [];
  const parts = stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]!;
    if (rec.length < 4) continue;
    const status = rec.slice(0, 2);
    const file = rec.slice(3);
    if (status[0] === 'R' || status[0] === 'C') i += 1; // the original name follows as its own record
    out.push({ path: file, status, untracked: status === '??' });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export async function gitStatus(root: string): Promise<StatusResult> {
  if (!(await usable())) return { files: [], unfiltered: [] };
  const [{ stdout, code }, found] = await Promise.all([run(['status', '--porcelain=v1', '-z', '--untracked-files=all'], root), named(root)]);
  return { files: code === 0 ? parsePorcelain(stdout).slice(0, FILES_LISTED) : [], unfiltered: found.filters };
}

/** git's own byte diff: no colours, no external diff program, no text converter. */
const PLAIN_DIFF = ['--no-color', '--no-ext-diff', '--no-textconv'];
/** One file's diff to show: read no further than it is cut (`clip`). */
const runShown = (args: string[], cwd: string): Promise<{ stdout: string; code: number }> => run(args, cwd, {}, MAX_DIFF * 2);

/** The diff of one file against HEAD (staged and unstaged together); untracked files show as all-added. */
export async function gitDiff(root: string, file: string, untracked: boolean): Promise<string> {
  const abs = path.resolve(root, file);
  if (!abs.startsWith(`${root}${path.sep}`) || !(await usable())) return '';
  if (untracked) {
    const { stdout } = await runShown(['diff', ...PLAIN_DIFF, '--no-index', '--', os.devNull, abs], root);
    return clip(stdout);
  }
  let { stdout } = await runShown(['diff', ...PLAIN_DIFF, 'HEAD', '--', exactly(file)], root);
  if (!stdout.trim()) ({ stdout } = await runShown(['diff', ...PLAIN_DIFF, '--cached', '--', exactly(file)], root));
  return clip(stdout);
}

function clip(text: string): string {
  return text.length > MAX_DIFF ? `${text.slice(0, MAX_DIFF)}\n… (diff truncated)` : text;
}

// ----- for tasks (shared/tasks.ts): what a checkout changed since its start point -----------

/**
 * Where a checkout left its base branch: the nearest commit it shares with the branch as it is here or with origin's
 * copy of it. Either may stand behind the other: a branch begun from origin's while the one here was not pulled would
 * otherwise seem to have made everybody's changes since.
 */
export async function leftBaseAt(git: (args: string[]) => Promise<{ stdout: string; code: number }>, base: string): Promise<string | null> {
  const both = await git(['merge-base', 'HEAD', base, `refs/remotes/origin/${base}`]);
  // (Origin has no such branch, or it is origin's that is named.)
  const found = both.code === 0 ? both : await git(['merge-base', 'HEAD', base]);
  const sha = found.stdout.trim();
  return found.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

interface RepoFacts {
  /** The checkout that contains the folder asked about. */
  root: string;
  /** The repository's main checkout (the same as `root` unless that is a worktree). */
  main: string;
  /** The branch checked out there; null on a detached HEAD. */
  branch: string | null;
  /** The HEAD commit; null in a repository without commits. */
  head: string | null;
}

/** Where a folder's repository stands. Null when the folder is in none, or git is too old to ask safely. */
export async function repoFacts(cwd: string): Promise<RepoFacts | null> {
  const root = await gitRoot(cwd);
  if (!root) return null;
  const [branch, head, worktrees] = await Promise.all([run(['symbolic-ref', '--quiet', '--short', 'HEAD'], root), run(['rev-parse', '--verify', '--quiet', 'HEAD'], root), run(['worktree', 'list', '--porcelain'], root)]);
  // The main checkout is the first one listed.
  const first = /^worktree (.+)$/m.exec(worktrees.stdout)?.[1]?.trim();
  return {
    root,
    main: worktrees.code === 0 && first ? first : root,
    branch: branch.code === 0 && branch.stdout.trim() ? branch.stdout.trim() : null,
    head: head.code === 0 && /^[0-9a-f]{40,64}$/.test(head.stdout.trim()) ? head.stdout.trim() : null,
  };
}

/**
 * The branches a task may start from: local ones, then remote-tracking ones, most recently changed first, forty at
 * most. Mozel's own task branches are left out (stacking a task on another goes through its menu).
 */
export async function listBranches(cwd: string, taskPrefix = 'mozel'): Promise<string[]> {
  const root = await gitRoot(cwd);
  if (!root) return [];
  const result = await run(['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'], root);
  if (result.code !== 0) return [];
  // A remote's own HEAD is listed as the remote's bare name (`origin`): not a branch to start from.
  const remotes = new Set((await run(['remote'], root)).stdout.split('\n').map((name) => name.trim()).filter(Boolean));
  const names = result.stdout.split('\n').map((name) => name.trim()).filter((name) => name !== '' && !name.endsWith('/HEAD') && !remotes.has(name) && !name.startsWith(`${taskPrefix}/`) && !name.startsWith('mozel/') && !/^[^/]+\/mozel\//.test(name));
  return [...new Set(names)].slice(0, 40);
}

/** The commit a branch or other ref names, or null. */
export async function commitOf(cwd: string, ref: string): Promise<string | null> {
  if (ref.startsWith('-')) return null;
  const result = await run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd);
  const sha = result.stdout.trim();
  return result.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}

/** Files listed of what a checkout changed (a folder Git does not ignore can hold a hundred thousand); the rest is counted. */
const FILES_LISTED = 2_000;

interface ChangesAgainst {
  ahead: number;
  /** The newest of those commits; absent when there is none. */
  head?: string;
  behind: number;
  dirty: number;
  /** Lines added and removed against the base, committed or not, new files counted whole. */
  added: number;
  removed: number;
  files: Array<{ path: string; status: string; untracked: boolean }>;
  /** How many more files changed than are listed; absent when all are. */
  more?: number;
  against: string | null;
  /** When the base has moved on: the files that merging it in would leave in conflict (its commits only); absent when none. */
  conflicts?: string[];
}

/** Parses `git diff --name-status -z --no-renames`: NUL-separated "X", "path" pairs. */
export function parseNameStatus(stdout: string): Array<{ path: string; status: string }> {
  const parts = stdout.split('\0');
  const out: Array<{ path: string; status: string }> = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i]!.trim();
    const file = parts[i + 1]!;
    if (status === '' || file === '') continue;
    out.push({ path: file, status: status[0]! });
  }
  return out;
}

/** Parses `git diff --shortstat`: " 3 files changed, 42 insertions(+), 7 deletions(-)" (either part may be missing). */
function parseShortstat(stdout: string): { added: number; removed: number } {
  return { added: Number(/(\d+) insertions?\(\+\)/.exec(stdout)?.[1] ?? 0), removed: Number(/(\d+) deletions?\(-\)/.exec(stdout)?.[1] ?? 0) };
}

/** Untracked new files count whole, as their diff shows them: at most this many, each at most this large. */
const NEW_FILES_COUNTED = 40;
const NEW_FILE_MAX_BYTES = 512 * 1024;

/** The line count of the new files (regular files inside `root` only; binary or large files count nothing). */
async function newFileLines(root: string, paths: string[]): Promise<number> {
  let lines = 0;
  for (const rel of paths.slice(0, NEW_FILES_COUNTED)) {
    const full = path.resolve(root, rel);
    if (!full.startsWith(path.resolve(root) + path.sep)) continue;
    try {
      const facts = await fs.lstat(full);
      if (!facts.isFile() || facts.size > NEW_FILE_MAX_BYTES) continue;
      const text = await fs.readFile(full, 'utf8');
      if (text.includes('\0') || text === '') continue;
      lines += text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    } catch {
      // Gone meanwhile or unreadable: it counts nothing.
    }
  }
  return lines;
}

const count = (stdout: string): number => {
  const n = Number(stdout.trim());
  return Number.isInteger(n) && n >= 0 ? n : 0;
};

/** The files merging `other` into HEAD would leave in conflict, a few at most; none when clean or unknown. */
async function wouldConflict(root: string, other: string): Promise<string[]> {
  const out = await run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', 'HEAD', other], root);
  if (out.code !== 1) return [];
  return out.stdout.split('\0').slice(1).filter(Boolean).slice(0, 20);
}

/**
 * What the checkout at `root` has that commit `base` does not: the commits since they diverged, every file that differs
 * from that point (committed or not), and untracked new files. `baseBranch`, when given, says how far that branch has
 * moved on. `base` and `baseBranch` are names the caller checked (`isPlainRef` in shared/tasks.ts).
 */
export async function changesAgainst(root: string, base: string, baseBranch: string | null): Promise<ChangesAgainst> {
  const nothing: ChangesAgainst = { ahead: 0, behind: 0, dirty: 0, added: 0, removed: 0, files: [], against: null };
  if (!(await usable())) return nothing;
  const merge = await run(['merge-base', 'HEAD', base], root);
  const against = merge.code === 0 && /^[0-9a-f]{40,64}$/.test(merge.stdout.trim()) ? merge.stdout.trim() : null;
  const [status, names, ahead, behind, size] = await Promise.all([
    run(['status', '--porcelain=v1', '-z', '--untracked-files=all'], root),
    against ? run(['diff', '--name-status', '-z', '--no-renames', against], root) : Promise.resolve({ stdout: '', code: 1 }),
    against ? run(['rev-list', `${against}..HEAD`], root) : Promise.resolve({ stdout: '', code: 0 }),
    baseBranch ? run(['rev-list', '--count', `HEAD..${baseBranch}`], root) : Promise.resolve({ stdout: '0', code: 0 }),
    against ? run(['diff', '--shortstat', '--no-renames', against], root) : Promise.resolve({ stdout: '', code: 1 }),
  ]);
  const porcelain = status.code === 0 ? parsePorcelain(status.stdout) : [];
  const tracked = size.code === 0 ? parseShortstat(size.stdout) : { added: 0, removed: 0 };
  // When the base has moved on: would merging it conflict? `merge-tree` writes only objects, never the worktree or a
  // branch; exit 1 means yes, with the files named.
  const behindCount = behind.code === 0 ? count(behind.stdout) : 0;
  const conflicts = baseBranch && behindCount > 0 ? await wouldConflict(root, baseBranch) : [];
  const fresh = await newFileLines(root, porcelain.filter((entry) => entry.untracked).map((entry) => entry.path));
  const files = new Map<string, { path: string; status: string; untracked: boolean }>();
  for (const entry of names.code === 0 ? parseNameStatus(names.stdout) : []) files.set(entry.path, { ...entry, untracked: false });
  for (const entry of porcelain) if (entry.untracked) files.set(entry.path, { path: entry.path, status: '?', untracked: true });
  const listed = [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
  const commits = ahead.stdout.split('\n').filter(Boolean);
  return {
    ahead: commits.length,
    ...(commits[0] ? { head: commits[0] } : {}),
    behind: behind.code === 0 ? count(behind.stdout) : 0,
    dirty: porcelain.length,
    added: tracked.added + fresh,
    removed: tracked.removed,
    files: listed.slice(0, FILES_LISTED),
    ...(listed.length > FILES_LISTED ? { more: listed.length - FILES_LISTED } : {}),
    against,
    ...(conflicts.length > 0 ? { conflicts } : {}),
  };
}

/**
 * The diff of one file against a commit (its working tree state); an untracked file shows as all added. With
 * `ignoreSpace`, whitespace-only changes are left out.
 */
export async function gitDiffAgainst(root: string, against: string, file: string, untracked: boolean, ignoreSpace = false): Promise<string> {
  if (untracked) return gitDiff(root, file, true);
  const abs = path.resolve(root, file);
  if (!abs.startsWith(`${root}${path.sep}`) || !/^[0-9a-f]{40,64}$/.test(against) || !(await usable())) return '';
  const { stdout } = await runShown(['diff', ...PLAIN_DIFF, ...(ignoreSpace ? ['--ignore-all-space'] : []), against, '--', exactly(file)], root);
  return clip(stdout);
}

/** One tracked file's change against a commit as a patch to apply: the file's own bytes, and nothing cut. */
export async function gitPatchAgainst(root: string, against: string, file: string): Promise<Buffer> {
  const abs = path.resolve(root, file);
  if (!abs.startsWith(`${root}${path.sep}`) || !/^[0-9a-f]{40,64}$/.test(against) || !(await usable())) return Buffer.alloc(0);
  const { stdout, code } = await runBytes(['diff', ...PLAIN_DIFF, against, '--', exactly(file)], root);
  return code === 0 ? stdout : Buffer.alloc(0);
}

/** Everything tracked that differs from a commit, as one diff (cut when it grows too large). */
export async function gitChangesText(root: string, against: string): Promise<string> {
  if (!/^[0-9a-f]{40,64}$/.test(against) || !(await usable())) return '';
  // (A diff longer than that ends the call with an error, and what was read of it is searched.)
  const { stdout } = await run(['diff', ...PLAIN_DIFF, '--no-renames', against], root, {}, MAX_DIFF * 10);
  return stdout;
}

/** The commits since `against`, newest first: hash, subject, time, and the files each changed with Git's status letters (A, M, D; a merge's are those it put together). All of it in one call. */
export async function gitCommitsSince(root: string, against: string, max = 50): Promise<Array<{ sha: string; subject: string; at: number; files: Array<{ path: string; status: string }> }>> {
  if (!/^[0-9a-f]{40,64}$/.test(against) || !(await usable())) return [];
  const out = await run(['log', '--no-decorate', '-n', String(max), '--no-renames', '--cc', '--name-status', '-z', '--format=%x1e%H%x1f%s%x1f%ct%x1f', `${against}..HEAD`], root);
  if (out.code !== 0) return [];
  return out.stdout
    .split('\x1e')
    .map((record) => record.split('\x1f'))
    .filter((fields) => fields.length === 4 && /^[0-9a-f]{40,64}$/.test(fields[0]!))
    // The files follow the format's own end: NUL, a line's end, then pairs of letter and path.
    .map(([sha, subject, at, files]) => ({ sha: sha!, subject: subject!.slice(0, 200), at: Number(at) * 1000 || 0, files: parseNameStatus(files!.replace(/^\0\n?/, '')) }));
}

/** One file's change in one commit; with `ignoreSpace`, whitespace-only changes are left out. */
export async function gitCommitDiff(root: string, sha: string, file: string, ignoreSpace = false): Promise<string> {
  const abs = path.resolve(root, file);
  if (!abs.startsWith(`${root}${path.sep}`) || !/^[0-9a-f]{40,64}$/.test(sha) || !(await usable())) return '';
  const { stdout } = await runShown(['show', ...PLAIN_DIFF, '--format=', '--no-renames', ...(ignoreSpace ? ['--ignore-all-space'] : []), sha, '--', exactly(file)], root);
  return clip(stdout);
}

/** The commits since `against`, one per line (`git log --oneline`), newest first; '' when none or Git failed. */
export async function gitLogSince(root: string, against: string, max = 50): Promise<string> {
  if (!/^[0-9a-f]{40,64}$/.test(against)) return '';
  const out = await run(['log', '--oneline', '--no-decorate', '-n', String(max), `${against}..HEAD`], root);
  return out.code === 0 ? out.stdout : '';
}

/** The commits on HEAD since a commit: ids, committer times (ms) and subjects, newest first. */
export async function commitsSince(root: string, against: string, max = 60): Promise<Array<{ sha: string; at: number; subject: string }>> {
  if (!/^[0-9a-f]{40,64}$/.test(against)) return [];
  const out = await run(['log', '--no-decorate', '-n', String(max), '--format=%H%x1f%ct%x1f%s', `${against}..HEAD`], root);
  if (out.code !== 0) return [];
  return out.stdout
    .split('\n')
    .map((line) => line.split('\x1f'))
    .filter((parts) => parts.length === 3 && /^[0-9a-f]{40,64}$/.test(parts[0]!) && /^\d+$/.test(parts[1]!))
    .map(([sha, at, subject]) => ({ sha: sha!, at: Number(at) * 1000, subject: subject!.slice(0, 200) }));
}

/**
 * One branch's own line since a commit (`--first-parent`: a merge counts as one commit, what it brought in stays on its
 * own branch): ids, parents, committer times (ms) and subjects, newest first.
 */
export async function branchLine(root: string, since: string, branch: string, max = 200): Promise<Array<{ sha: string; parents: string[]; at: number; subject: string }>> {
  if (!/^[0-9a-f]{40,64}$/.test(since) || !isPlainRef(branch)) return [];
  const out = await run(['log', '--first-parent', '--no-decorate', '-n', String(max), '--format=%H%x1f%P%x1f%ct%x1f%s', `${since}..refs/heads/${branch}`], root);
  if (out.code !== 0) return [];
  return out.stdout
    .split('\n')
    .map((line) => line.split('\x1f'))
    .filter((parts) => parts.length === 4 && /^[0-9a-f]{40,64}$/.test(parts[0]!) && /^\d+$/.test(parts[2]!))
    .map(([sha, parents, at, subject]) => ({ sha: sha!, parents: parents!.split(' ').filter((parent) => /^[0-9a-f]{40,64}$/.test(parent)), at: Number(at) * 1000, subject: subject!.slice(0, 200) }));
}

/** Commits a branch has that its base does not, and the other way round. */
export async function aheadBehind(root: string, base: string, branch: string): Promise<{ ahead: number; behind: number }> {
  if (!isPlainRef(base) || !isPlainRef(branch)) return { ahead: 0, behind: 0 };
  const out = await run(['rev-list', '--left-right', '--count', `refs/heads/${base}...refs/heads/${branch}`], root);
  const [behind, ahead] = out.stdout.trim().split(/\s+/).map(Number);
  return out.code === 0 && Number.isFinite(behind) && Number.isFinite(ahead) ? { ahead: ahead!, behind: behind! } : { ahead: 0, behind: 0 };
}

/**
 * How far a branch is from `origin/<branch>`: commits not pushed and commits not pulled. Null when the remote has no
 * such branch (never pushed, or no remote).
 */
export async function upstreamAheadBehind(root: string, branch: string, remote = 'origin'): Promise<{ upstream: string; ahead: number; behind: number } | null> {
  if (!isPlainRef(branch) || !isPlainRef(remote)) return null;
  const ref = `refs/remotes/${remote}/${branch}`;
  const known = await run(['rev-parse', '--verify', '--quiet', ref], root);
  if (known.code !== 0) return null;
  const out = await run(['rev-list', '--left-right', '--count', `${ref}...refs/heads/${branch}`], root);
  const [behind, ahead] = out.stdout.trim().split(/\s+/).map(Number);
  return out.code === 0 && Number.isFinite(behind) && Number.isFinite(ahead) ? { upstream: `${remote}/${branch}`, ahead: ahead!, behind: behind! } : null;
}

/** The files merging `theirs` into `ours` would leave in conflict (merge-tree exit code), a few at most; none when clean or unknown. */
export async function conflictsBetween(root: string, ours: string, theirs: string): Promise<string[]> {
  if (!isPlainRef(ours) || !isPlainRef(theirs)) return [];
  const out = await run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `refs/heads/${ours}`, `refs/heads/${theirs}`], root);
  if (out.code !== 1) return [];
  return out.stdout.split('\0').slice(1).filter(Boolean).slice(0, 20);
}

/** One commit's details for its expanded row: the message body and each changed file with lines added and removed. */
export async function commitFacts(root: string, sha: string): Promise<{ body: string; files: Array<{ path: string; added: number; removed: number }> } | null> {
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return null;
  const out = await run(['show', '--no-color', '--no-renames', '--numstat', '--format=%b%x1e', sha], root);
  if (out.code !== 0) return null;
  const [body = '', stat = ''] = out.stdout.split('\x1e');
  const files = stat
    .split('\n')
    .map((line) => line.split('\t'))
    .filter((parts) => parts.length >= 3 && parts[2]!.trim() !== '')
    .slice(0, 40)
    .map(([added, removed, file]) => ({ path: plainName(file!), added: Number(added) || 0, removed: Number(removed) || 0 }));
  return { body: body.trim().slice(0, 2000), files };
}

/** The HEAD commit; null when the folder is not a repository. */
export async function headCommit(root: string): Promise<string | null> {
  const out = await run(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], root);
  const sha = out.stdout.trim();
  return out.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
}
/** How many commits came after another one; null when Git cannot tell. */
export async function commitsAfter(root: string, against: string): Promise<number | null> {
  if (!/^[0-9a-f]{7,64}$/.test(against)) return null;
  const out = await run(['rev-list', '--count', `${against}..HEAD`], root);
  return out.code === 0 && /^\d+$/.test(out.stdout.trim()) ? Number(out.stdout.trim()) : null;
}

/**
 * Clones a repository into a folder that does not exist yet. Unlike every other call here it uses the network, so: only
 * https, ssh or git protocol (never `ext::` or `file`); no prompt for a password or host key (the user's credential
 * helper, keys and known hosts answer, or it fails); no hook; ten minutes at most. Returns git's last output on failure.
 */
export function gitClone(url: string, dest: string, timeoutMs = 10 * 60_000): Promise<{ code: number; said: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:ssh:git', GIT_OPTIONAL_LOCKS: '0' };
  for (const name of ELSEWHERE) delete env[name];
  for (const key of Object.keys(env)) if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) delete env[key];
  env['GIT_SSH_COMMAND'] ??= 'ssh -o BatchMode=yes';
  return new Promise((resolve) => {
    execFile('git', ['-c', `core.hooksPath=${os.devNull}`, '-c', 'core.fsmonitor=false', 'clone', '--', url, dest], { env, timeout: timeoutMs, maxBuffer: 1 << 20, encoding: 'utf8' }, (err, _stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve({ code, said: String(stderr ?? '').trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 400) });
    });
  });
}

/**
 * Makes a folder a repository on `main` with an empty first commit (a task's worktree starts from a commit; committing
 * the folder's files is the user's job). Refuses a folder already inside a repository.
 */
export async function gitStart(folder: string): Promise<void> {
  if ((await run(['rev-parse', '--git-dir'], folder)).code === 0) throw new Error('That folder is in a repository already.');
  if ((await run(['init', '-b', 'main'], folder)).code !== 0) throw new Error('Git could not make it a repository.');
  if ((await run(['commit', '--allow-empty', '-m', 'Start'], folder)).code !== 0) throw new Error('It is a repository now, without a first commit: Git does not know your name and email yet (git config --global user.name and user.email).');
}

/** Whether a folder is in a repository, and whether that repository has a remote called origin. */
export async function gitOrigin(folder: string): Promise<{ repository: boolean; origin: boolean }> {
  if ((await run(['rev-parse', '--git-dir'], folder)).code !== 0) return { repository: false, origin: false };
  const remotes = await run(['remote'], folder);
  return { repository: true, origin: remotes.stdout.split('\n').includes('origin') };
}

/**
 * What a commit would include (the chosen files, else every change) as a diff without context, for the secret scan
 * before it: changes to tracked files against HEAD, and each untracked file as all added (text files of source size).
 */
export async function addedForCommit(root: string, files: readonly string[] | null): Promise<string> {
  if (!(await usable())) return '';
  const only = files ? ['--', ...files.map(exactly)] : [];
  const tracked = await run(['diff', ...PLAIN_DIFF, '-U0', 'HEAD', ...only], root);
  let out = tracked.stdout;
  const others = await run(['ls-files', '--others', '--exclude-standard', '-z', ...only], root);
  for (const rel of others.stdout.split('\0').filter(Boolean)) {
    if (out.length > MAX_WHOLE) break;
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(`${root}${path.sep}`)) continue;
    const info = await fs.lstat(abs).catch(() => null);
    if (!info?.isFile() || info.size > 512_000) continue;
    const text = await fs.readFile(abs, 'utf8').catch(() => null);
    if (text === null || text.includes('\0')) continue;
    out += `\n+++ b/${rel}\n@@ -0,0 +1 @@\n${text.split('\n').map((line) => `+${line}`).join('\n')}\n`;
  }
  return out;
}

/** What a push would send: the changes of the commits after `since`, as a diff without context. */
export async function addedSince(root: string, since: string): Promise<string> {
  if (!/^[0-9a-f]{40,64}$/.test(since) || !(await usable())) return '';
  const { stdout } = await run(['diff', ...PLAIN_DIFF, '-U0', `${since}..HEAD`], root);
  return stdout;
}

/** The URL of the `origin` remote from the repository's configuration; null without one. */
export async function originUrl(root: string): Promise<string | null> {
  if (!(await usable())) return null;
  const { stdout, code } = await run(['config', '--get', 'remote.origin.url'], root);
  return code === 0 && stdout.trim() ? stdout.trim() : null;
}

/**
 * The untracked files of a checkout that the pathspecs match, ignored ones included (a `.env` is ignored on purpose,
 * which is why a new worktree lacks it).
 */
export async function untrackedMatching(root: string, pathspecs: readonly string[]): Promise<string[] | null> {
  if (pathspecs.length === 0) return [];
  if (!(await usable())) return null;
  // Null when Git failed or printed more than is read here (a pattern that matches tens of thousands of files).
  const { stdout, code } = await run(['ls-files', '--others', '-z', '--', ...pathspecs], root, {}, MAX_DIFF * 2);
  return code === 0 ? stdout.split('\0').filter(Boolean) : null;
}

/** The checkouts of a repository (its folder and its worktrees), as git lists them. */
export async function worktreeFolders(root: string): Promise<string[]> {
  const { stdout, code } = await run(['worktree', 'list', '--porcelain'], root);
  return code === 0 ? stdout.split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice('worktree '.length).trim()) : [];
}

/** The texts of blobs by id, from one `git cat-file --batch`; those missing or longer than `most` bytes are left out. */
export function blobTexts(ids: readonly string[], root: string, most: number): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    const out = new Map<string, string>();
    if (ids.length === 0) return resolve(out);
    const child = spawn('git', [...SAFE, 'cat-file', '--batch'], { cwd: root, env: safeEnv([]), stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill(), 15_000);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 64_000_000) child.kill();
      else chunks.push(chunk);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const all = Buffer.concat(chunks);
      let at = 0;
      for (const id of ids) {
        const end = all.indexOf(10, at);
        if (end < 0) break;
        const head = all.subarray(at, end).toString('utf8');
        at = end + 1;
        const match = /^([0-9a-f]+) blob (\d+)$/.exec(head);
        if (!match) continue;
        const length = Number(match[2]);
        if (length <= most) out.set(id, all.subarray(at, at + length).toString('utf8'));
        at += length + 1;
      }
      resolve(out);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(out);
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(`${ids.join('\n')}\n`);
  });
}

/**
 * The hardened runner for one checkout, for callers that must also keep a repository's own programs from running (the
 * checkpoints of an agent's turns, an agent's setup over time): no hooks, no file-system monitor, nothing fetched, the
 * programs the repository names turned off. Null when Git is older than 2.31 or the folder is not a work tree.
 */
export async function hardenedGit(cwd: string): Promise<{ root: string; git: (args: string[], env?: Record<string, string>) => Promise<{ stdout: string; code: number }>; bytes: (args: string[], env?: Record<string, string>) => Promise<{ stdout: Buffer; code: number }> } | null> {
  const root = await gitRoot(cwd);
  return root ? { root, git: (args, env = {}) => run(args, root, env), bytes: (args, env = {}) => runBytes(args, root, env) } : null;
}

/** `--no-color --no-ext-diff --no-textconv`: a diff as text, running nothing the repository names. */
export const PLAIN_DIFF_ARGS: readonly string[] = PLAIN_DIFF;
