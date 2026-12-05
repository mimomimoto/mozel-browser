// The harness's history from git, for Agent setup (shared/harness-history.ts): the newest commits that touched the
// project's files of this agent's harness, each with the files it touched, the files there
// after it and the tokens at start then (≈, the same estimate as now, over the files as they stood). Git is run with its
// arguments as a list, in the project's folder, each call bounded in time and size; nothing is written.

import { execFile, spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { estimateTokens, startTokens, type HarnessMap } from '../shared/harness.ts';
import { dirsBetween } from './harness.ts';
import { countedAs, harnessPathspecs, headText, logFrom, relativeTo, VERSIONS_MAX, whoOf, type CommitRun, type HarnessHistory, type HarnessVersion } from '../shared/harness-history.ts';

/** What names another repository than the folder asked about, when Mozel itself was started from inside Git. */
const ELSEWHERE = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE'];
/** A file larger than this is not read for its tokens. */
const TEXT_MAX = 2_000_000;

function env(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
  for (const name of ELSEWHERE) delete out[name];
  return out;
}

function git(args: string[], cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('git', ['-c', 'core.quotePath=false', ...args], { cwd, env: env(), encoding: 'utf8', maxBuffer: 8_000_000, timeout: 15_000 }, (err, stdout) => {
      resolve({ code: err ? 1 : 0, out: typeof stdout === 'string' ? stdout : '' });
    });
  });
}

/** Blobs' texts by their ids, in one `git cat-file --batch` (missing or too large ones left out). */
function blobs(ids: readonly string[], cwd: string): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    const out = new Map<string, string>();
    if (ids.length === 0) {
      resolve(out);
      return;
    }
    const child = spawn('git', ['cat-file', '--batch'], { cwd, env: env(), stdio: ['pipe', 'pipe', 'ignore'] });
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
        if (length <= TEXT_MAX) out.set(id, all.subarray(at, at + length).toString('utf8'));
        at += length + 1;
      }
      resolve(out);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve(out);
    });
    child.stdin.end(`${ids.join('\n')}\n`);
  });
}

export interface HistoryOptions {
  /** The program an ACP conversation runs ("gemini", "opencode"). */
  program?: string;
  /** When the project's agents ran `git commit`, from Mozel's record (who made a commit). */
  runs?: readonly CommitRun[];
  max?: number;
}

/**
 * The history of a conversation's harness in its project, or null where there is none to show: no git, or no commit
 * that touched these files.
 */
export async function readHistory(map: HarnessMap, options: HistoryOptions = {}): Promise<HarnessHistory | null> {
  const root = map.root;
  const top = await git(['rev-parse', '--show-toplevel'], root);
  if (top.code !== 0 || path.resolve(top.out.trim()) !== path.resolve(root)) return null;
  const specs = harnessPathspecs(map.driver, options.program ?? '', dirsBetween(root, map.cwd));
  if (specs.length === 0) return null;
  const max = options.max ?? VERSIONS_MAX;
  const log = await git(['log', `-n${max + 1}`, '--no-color', '--no-renames', '--format=%x1e%H%x1f%ct%x1f%an%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1d)', '--numstat', '--summary', '--', ...specs], root);
  if (log.code !== 0) return null;
  const commits = logFrom(log.out);
  if (commits.length === 0) return null;
  const cut = commits.length > max;
  const kept = commits.slice(0, max).reverse();
  // Each version's files of the harness, with their blobs: what was there, and what counted at start.
  const trees: Array<Map<string, string>> = [];
  for (const one of kept) {
    const tree = await git(['ls-tree', '-r', '-z', '--full-tree', one.commit, '--', ...specs], root);
    const files = new Map<string, string>();
    for (const line of tree.out.split('\0')) {
      const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
      if (match && specs.some((spec) => match[2] === spec || match[2]!.startsWith(`${spec}/`))) files.set(match[2]!, match[1]!);
    }
    trees.push(files);
  }
  const counted = new Set<string>();
  for (const files of trees) for (const [file, blob] of files) if (countedAs(map.driver, file)) counted.add(blob);
  const texts = await blobs([...counted], root);
  // What lies outside the project counts as it is now: the map's figure less its parts inside the project that count.
  const inside = map.layers.flatMap((layer) => layer.parts).filter((part) => {
    const rel = relativeTo(root, part.path);
    return rel !== null && countedAs(map.driver, rel) !== null;
  });
  const now = startTokens(map);
  const outside = now - inside.reduce((sum, part) => sum + (part.tokens ?? 0), 0);
  const tokensOf = (files: Map<string, string>): number => {
    let sum = outside;
    for (const [file, blob] of files) {
      const kind = countedAs(map.driver, file);
      const text = texts.get(blob);
      if (!kind || text === undefined) continue;
      // A rule that says which paths it is for is read only when such a file is touched (as the reader has it).
      if (/(^|\/)\.claude\/rules\//.test(file) && /^---\n[\s\S]*?^paths:/m.test(text.slice(0, 2000))) continue;
      sum += estimateTokens(kind === 'head' ? headText(text) : text);
    }
    return sum;
  };
  const versions: HarnessVersion[] = kept.map((one, index) => {
    const said = whoOf(one.trailers, one.at, options.runs ?? []);
    return { commit: one.commit, short: one.commit.slice(0, 7), at: one.at, subject: one.subject, author: one.author, who: said.who, whyWho: said.why, files: one.files, present: [...trees[index]!.keys()].sort(), tokens: tokensOf(trees[index]!) };
  });
  // Now: the working tree's files of the harness (tracked or new, and there), and those changed since the last commit.
  const listed = await git(['ls-files', '-z', '-c', '-o', '--exclude-standard', '--full-name', '--', ...specs], root);
  const present: string[] = [];
  for (const file of new Set(listed.out.split('\0').filter(Boolean))) {
    try {
      if ((await lstat(path.join(root, file))).isFile()) present.push(file);
    } catch {
      /* deleted, not committed */
    }
  }
  const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...specs], root);
  const changed = status.out
    .split('\0')
    .filter((entry) => /^.. ./.test(entry))
    .map((entry) => entry.slice(3));
  return { root, versions, now: { present: present.sort(), changed, tokens: now }, cut };
}
