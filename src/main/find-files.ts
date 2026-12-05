// The files of a folder a conversation's composer offers to name with `@` (like T3 Code's "Files and folders"): every
// file and folder under it, indexed once in a while and matched by a few letters. Names only; nothing is read.

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { FileMatch } from '../shared/ipc.ts';

const MAX_INDEX_FILES = 20_000;
const INDEX_TTL_MS = 30_000;
const SKIPPED_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'target', '.cache', 'coverage', '.venv', '__pycache__']);

interface FileIndex {
  builtAt: number;
  files: string[]; // relative, '/'-separated
  /** The folders, each with a trailing slash: named with `@` as files are. */
  dirs: string[];
}

/**
 * Subsequence match with bonuses for basename hits, word starts, and runs; higher is better,
 * -1 = no match. Tries the match anchored at the basename as well as from the start, so
 * "app" prefers `src/main/app.ts` over `src/apparatus/x.ts`.
 */
export function fuzzyScore(query: string, candidate: string): number {
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  if (q === '') return 0;
  const base = c.lastIndexOf('/') + 1;
  const scoreFrom = (start: number): number => {
    let score = 0;
    let ci = start;
    let streak = 0;
    for (let qi = 0; qi < q.length; qi++) {
      const found = c.indexOf(q[qi]!, ci);
      if (found === -1) return -1;
      streak = found === ci && qi > 0 ? streak + 1 : 0;
      score += 1 + streak * 2;
      if (found >= base) score += 3;
      if (found === 0 || found === base || c[found - 1] === '/' || c[found - 1] === '-' || c[found - 1] === '_' || c[found - 1] === '.') score += 4;
      ci = found + 1;
    }
    return score;
  };
  const best = Math.max(scoreFrom(0), base > 0 ? scoreFrom(base) : -1);
  return best < 0 ? -1 : best - Math.floor(c.length / 20);
}

const indexes = new Map<string, FileIndex>();

async function indexFor(root: string): Promise<FileIndex> {
  const cached = indexes.get(root);
  if (cached && Date.now() - cached.builtAt < INDEX_TTL_MS) return cached;
  const files: string[] = [];
  const dirs: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    if (files.length >= MAX_INDEX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= MAX_INDEX_FILES) return;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        dirs.push(`${childRel}/`);
        await walk(path.join(dir, entry.name), childRel);
      } else if (entry.isFile()) {
        files.push(childRel);
      }
    }
  };
  await walk(root, '');
  const index = { builtAt: Date.now(), files, dirs };
  indexes.set(root, index);
  return index;
}

/** The files and folders under `root` that `query` matches, best first, at most `limit`. */
export async function findFilesIn(root: string, query: string, limit: number): Promise<FileMatch[]> {
  const index = await indexFor(root);
  const scored: Array<{ path: string; score: number }> = [];
  for (const rel of index.files) {
    const score = fuzzyScore(query, rel);
    if (score >= 0) scored.push({ path: rel, score });
  }
  // Folders after files of the same score: a name is more often a file's.
  for (const rel of index.dirs) {
    const score = fuzzyScore(query, rel);
    if (score >= 0) scored.push({ path: rel, score: score - 0.5 });
  }
  scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
  return scored.slice(0, limit).map(({ path: rel }) => ({ path: rel, name: rel.endsWith('/') ? `${path.posix.basename(rel.slice(0, -1))}/` : path.posix.basename(rel) }));
}
