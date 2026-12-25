// The harness's history from git, for Agent setup (shared/harness-history.ts): the newest commits that touched this
// agent's harness files in the project, each with the files it touched, the files present after it, and the estimated
// tokens at start then (the same estimate as now, over the files as they were). Git runs through main/git.ts, which starts
// no program the repository names; nothing is written.

import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { estimateTokens, startTokens, type HarnessMap } from '../shared/harness.ts';
import { blobTexts, hardenedGit } from './git.ts';
import { dirsBetween } from './harness.ts';
import { countedAs, harnessPathspecs, headText, logFrom, relativeTo, VERSIONS_MAX, whoOf, type CommitRun, type HarnessHistory, type HarnessVersion } from '../shared/harness-history.ts';

/** A file larger than this is not read for its tokens. */
const TEXT_MAX = 2_000_000;

interface HistoryOptions {
  /** The program an ACP conversation runs ("gemini", "opencode"). */
  program?: string;
  /** When the project's agents ran `git commit`, from Mozel's record of who made a commit. */
  runs?: readonly CommitRun[];
  max?: number;
}

/** The history of a conversation's harness in its project, or null when there is none: no git, or no commit touching these files. */
export async function readHistory(map: HarnessMap, options: HistoryOptions = {}): Promise<HarnessHistory | null> {
  const root = map.root;
  const repo = await hardenedGit(root);
  if (!repo || path.resolve(repo.root) !== path.resolve(root)) return null;
  const { git } = repo;
  const specs = harnessPathspecs(map.driver, options.program ?? '', dirsBetween(root, map.cwd));
  if (specs.length === 0) return null;
  const max = options.max ?? VERSIONS_MAX;
  const log = await git(['log', `-n${max + 1}`, '--no-color', '--no-renames', '--format=%x1e%H%x1f%ct%x1f%an%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1d)', '--numstat', '--summary', '--', ...specs]);
  if (log.code !== 0) return null;
  const commits = logFrom(log.stdout);
  if (commits.length === 0) return null;
  const cut = commits.length > max;
  const kept = commits.slice(0, max).reverse();
  // Each version's harness files with their blobs: what was there, and what counted at start.
  const trees: Array<Map<string, string>> = [];
  for (const one of kept) {
    const tree = await git(['ls-tree', '-r', '-z', '--full-tree', one.commit, '--', ...specs]);
    const files = new Map<string, string>();
    for (const line of tree.stdout.split('\0')) {
      const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
      if (match && specs.some((spec) => match[2] === spec || match[2]!.startsWith(`${spec}/`))) files.set(match[2]!, match[1]!);
    }
    trees.push(files);
  }
  const counted = new Set<string>();
  for (const files of trees) for (const [file, blob] of files) if (countedAs(map.driver, file)) counted.add(blob);
  const texts = await blobTexts([...counted], root, TEXT_MAX);
  // Files outside the project count as they are now: the map's figure minus its counted parts inside the project.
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
      // A rule that names the paths it is for is read only when such a file is touched, as the reader does.
      if (/(^|\/)\.claude\/rules\//.test(file) && /^---\n[\s\S]*?^paths:/m.test(text.slice(0, 2000))) continue;
      sum += estimateTokens(kind === 'head' ? headText(text) : text);
    }
    return sum;
  };
  const versions: HarnessVersion[] = kept.map((one, index) => {
    const said = whoOf(one.trailers, one.at, options.runs ?? []);
    return { commit: one.commit, short: one.commit.slice(0, 7), at: one.at, subject: one.subject, author: one.author, who: said.who, whyWho: said.why, files: one.files, present: [...trees[index]!.keys()].sort(), tokens: tokensOf(trees[index]!) };
  });
  // Now: the working tree's harness files (tracked or new, and present), and those changed since the last commit.
  const listed = await git(['ls-files', '-z', '-c', '-o', '--exclude-standard', '--full-name', '--', ...specs]);
  const present: string[] = [];
  for (const file of new Set(listed.stdout.split('\0').filter(Boolean))) {
    try {
      if ((await lstat(path.join(root, file))).isFile()) present.push(file);
    } catch {
      /* deleted, not committed */
    }
  }
  const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...specs]);
  const changed = status.stdout
    .split('\0')
    .filter((entry) => /^.. ./.test(entry))
    .map((entry) => entry.slice(3));
  return { root, versions, now: { present: present.sort(), changed, tokens: now }, cut };
}
