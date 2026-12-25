// How a diff is read in the review: both numbers of a line, the two sides beside each other, and a search through every
// file a task changed. Pure: the review draws what these say, and main searches with them.

import { numberedDiffLines, type DiffLineKind } from './tasks.ts';

export type DiffRow = ReturnType<typeof numberedDiffLines>[number];

/** Each row's number in the file as it was and as it is now; null where the row has none (a hunk, or the other side). */
export function rowNumbers(rows: readonly DiffRow[]): Array<{ old: number | null; now: number | null }> {
  let old = 0;
  let now = 0;
  return rows.map((row) => {
    if (row.kind === 'hunk') {
      const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row.text);
      old = at ? Number(at[1]) : 0;
      now = at ? Number(at[2]) : 0;
      return { old: null, now: null };
    }
    // "\ No newline at end of file" belongs to the line before it: no number of its own.
    if (row.text.startsWith('\\')) return { old: null, now: null };
    if (row.kind === 'add') return { old: null, now: now++ };
    if (row.kind === 'del') return { old: old++, now: null };
    if (row.kind === 'same') return { old: old++, now: now++ };
    return { old: null, now: null };
  });
}

/**
 * The rows side by side: a hunk's head across both; each removed line beside the line added in its place (in the order
 * they come), the lines that stayed on both sides. The numbers are indexes of `rows`.
 */
type SplitRow = { kind: 'hunk'; at: number } | { kind: 'pair'; left: number | null; right: number | null };

export function splitRows(rows: readonly DiffRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let removed: number[] = [];
  let added: number[] = [];
  const flush = (): void => {
    const n = Math.max(removed.length, added.length);
    for (let i = 0; i < n; i += 1) out.push({ kind: 'pair', left: removed[i] ?? null, right: added[i] ?? null });
    removed = [];
    added = [];
  };
  rows.forEach((row, index) => {
    if (row.kind === 'del') {
      // A removal after additions begins a change of its own.
      if (added.length > 0) flush();
      removed.push(index);
    } else if (row.kind === 'add') added.push(index);
    else {
      flush();
      if (row.kind === 'hunk') out.push({ kind: 'hunk', at: index });
      // "\ No newline at end of file" belongs to the line before it, and is said by the one-column view only.
      else if (row.kind === 'same' && !row.text.startsWith('\\')) out.push({ kind: 'pair', left: index, right: index });
    }
  });
  flush();
  return out;
}

/**
 * A patch of a file's diff without the changes left out (a commit of some changes): its header and every hunk whose
 * head is not in `leave`. Null when no hunk is kept; undefined when a head left out is not in the diff (the file changed
 * since it was shown).
 */
export function hunksPatch(diff: string, leave: readonly string[]): string | null | undefined {
  const lines = diff.split('\n');
  const first = lines.findIndex((line) => line.startsWith('@@'));
  if (first === -1) return leave.length === 0 ? null : undefined;
  const heads = lines.flatMap((line, index) => (line.startsWith('@@') ? [index] : []));
  if (!leave.every((header) => lines.includes(header))) return undefined;
  const kept: string[] = [];
  heads.forEach((at, i) => {
    if (leave.includes(lines[at]!)) return;
    const body = lines.slice(at, i + 1 < heads.length ? heads[i + 1]! : lines.length);
    while (body.length > 1 && body[body.length - 1] === '') body.pop();
    kept.push(...body);
  });
  return kept.length === 0 ? null : [...lines.slice(0, first), ...kept, ''].join('\n');
}

/** A patch of one hunk: the diff's header lines and the hunk that starts with `header`; null when there is none. */
export function hunkPatch(diff: string, header: string): string | null {
  const lines = diff.split('\n');
  const first = lines.findIndex((line) => line.startsWith('@@'));
  if (first === -1 || !header.startsWith('@@')) return null;
  const at = lines.indexOf(header, first);
  if (at === -1) return null;
  let end = at + 1;
  while (end < lines.length && !lines[end]!.startsWith('@@') && !lines[end]!.startsWith('diff --git ')) end += 1;
  const body = lines.slice(at, end);
  while (body.length > 1 && body[body.length - 1] === '') body.pop();
  return [...lines.slice(0, first), ...body, ''].join('\n');
}

const ESCAPED: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };

/** A file's name as Git writes it in a diff's head or a stat, as it is: a tab follows one with a space in it, and one with a quote, a backslash or a control character stands in quotes. */
export function plainName(name: string): string {
  const said = name.replace(/\t$/, '');
  return /^".*"$/.test(said) ? said.slice(1, -1).replace(/\\(?:([0-7]{3})|(.))/g, (_all, octal: string | undefined, one: string) => (octal ? String.fromCharCode(parseInt(octal, 8)) : (ESCAPED[one] ?? one))) : said;
}

/** A `git diff` split into its files, each with its path and its own part of the diff. */
export function filesOfDiff(diff: string): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = [];
  const parts = diff.split(/^(?=diff --git )/m).filter((part) => part.startsWith('diff --git '));
  for (const text of parts) {
    const side = (mark: RegExp, prefix: string): string | undefined => {
      const name = plainName(mark.exec(text)?.[1] ?? '');
      return name.startsWith(prefix) ? name.slice(prefix.length) : undefined;
    };
    const named = /^diff --git a\/(.+?) b\/(.+)$/m.exec(text)?.[2];
    const file = side(/^\+\+\+ (.+)$/m, 'b/') ?? side(/^--- (.+)$/m, 'a/') ?? named;
    if (file) out.push({ path: file, text });
  }
  return out;
}

/** A line of the changes that holds what was looked for. */
export interface DiffHit {
  path: string;
  untracked: boolean;
  kind: Extract<DiffLineKind, 'add' | 'del' | 'same'>;
  /** Its number: in the file as it is now, or as it was for a removed line. */
  line: number;
  /** The line without its mark (+, -, space), cut to a length that reads in a row. */
  text: string;
}

export const SEARCH_HITS_MAX = 200;

/** The lines of one file's diff that hold `query` (any case), in the order they come: added, removed and those around. */
export function searchFileDiff(file: { path: string; text: string; untracked: boolean }, query: string, max: number): DiffHit[] {
  const needle = query.toLocaleLowerCase();
  if (needle.trim() === '') return [];
  const hits: DiffHit[] = [];
  for (const row of numberedDiffLines(file.text)) {
    if (hits.length >= max) break;
    if ((row.kind !== 'add' && row.kind !== 'del' && row.kind !== 'same') || row.line === null || row.text.startsWith('\\')) continue;
    const body = row.text.slice(1);
    if (!body.toLocaleLowerCase().includes(needle)) continue;
    hits.push({ path: file.path, untracked: file.untracked, kind: row.kind, line: row.line, text: body.length > 240 ? `${body.slice(0, 240)}…` : body });
  }
  return hits;
}
