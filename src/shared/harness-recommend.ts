// A recommended setup, on Agent setup (stage ④): on the user's press, the conversation's own agent is asked once and
// read-only (main/agent/once.ts, as for a proposal or the check for contradictions) for changes to its harness, given the
// harness's files, the facts Mozel recorded of its use, and what the last check found. Each change names an existing
// part (by the id it was given) or, to add one, a new file inside the harness's own paths; anything else is refused.
// Nothing is written here: a change is applied through the proposal (a diff, then Apply). Pure: the prompt, the shape,
// the reading of the answer, the picture's marks, the Markdown.

import type { HarnessConflict } from './harness.ts';
import type { PlaceCat } from './harness-place.ts';

export type ChangeKind = 'remove' | 'add' | 'change' | 'keep-question';
export const CHANGES_MAX = 12;

/** A part as the agent is shown it: a short id, where it stands, its name and file, its weight and use. */
export interface RecommendPart {
  /** "P1", "P2", … */
  ref: string;
  /** The part's own id in the picture (a file's path, `agent:<path>` for a sub-agent). */
  id: string;
  cat: PlaceCat | 'agents';
  label: string;
  /** Its file relative to the project's root, or as it is (outside the project); '' when it has none. */
  path: string;
  tokens: number | null;
  use: string;
}

/** One change as Mozel shows it. */
export interface HarnessChange {
  kind: ChangeKind;
  /** The part it names (its id in the picture); null for one to add. */
  partId: string | null;
  /** For one to add: its new file, relative to the project's root. */
  path: string | null;
  label: string;
  cat: PlaceCat | 'agents';
  why: string;
  /** About how many tokens at start it saves (negative: it adds). */
  saves: number;
  evidence: string;
}

export interface HarnessRecommendation {
  changes: HarnessChange[];
  /** Changes the agent named that were left out: a part that does not exist, or a path outside the harness's files. */
  refused: number;
  /** Tokens at start now, and after the changes (≈, the agent's own figures). */
  before: number;
  after: number;
}

export const HARNESS_RECOMMEND_SHAPE = {
  type: 'object',
  additionalProperties: false,
  required: ['changes'],
  properties: {
    changes: {
      type: 'array',
      maxItems: CHANGES_MAX,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'part', 'why', 'saves', 'evidence'],
        properties: {
          kind: { type: 'string', enum: ['remove', 'add', 'change', 'keep-question'] },
          part: { type: 'string', description: 'The id of an existing part as listed ("P3"); for add, the new file’s path relative to the project’s root, inside the harness’s own paths.' },
          why: { type: 'string', description: 'One or two sentences: what the change does and why.' },
          saves: { type: 'number', description: 'About how many tokens at start it saves; 0 if none; negative if it adds.' },
          evidence: { type: 'string', description: 'The fact listed below, or the file’s words, that it rests on.' },
        },
      },
    },
  },
} as const;

/** The prompt that asks for a recommended setup: the parts with their facts, the last check's findings, the paths a new file may take, the files. */
export function recommendPrompt(parts: readonly RecommendPart[], conflicts: readonly HarnessConflict[], newPaths: readonly string[], files: ReadonlyArray<{ path: string; name: string; layer: string; text: string }>): string {
  const listed = parts.map((one) => `${one.ref} · ${one.cat} · ${one.label} · ${one.path || '(no file)'} · ${one.tokens === null ? '—' : `≈${one.tokens}`} at start · ${one.use || 'no count'}`).join('\n');
  const found = conflicts.length === 0 ? 'None (the check was not run, or found none).' : conflicts.map((one) => `“${one.quoteA}” (${one.fileA}) conflicts with “${one.quoteB}” (${one.fileB}): ${one.why}`).join('\n');
  const written = files.map((file) => `=== ${file.path} (${file.layer}: ${file.name}) ===\n${file.text}`).join('\n\n');
  return [
    'Recommend a better setup of how you, the agent, are set up in this folder: parts of your harness to remove, to add or to change, and questions for the user where the facts cannot decide (keep-question).',
    'Rest every change on a fact listed below or on the files’ own words, and name it in "evidence". Do not invent how often anything was used: the use of each part is listed as Mozel recorded it, and "not in the record" means it is not known.',
    `Answer only in the shape asked for, at most ${CHANGES_MAX} changes: kind (remove, add, change or keep-question), part (the id of an existing part as listed, such as "P3"; for add, the path of a new file relative to the project’s root, under one of the paths listed for new files), why (one or two sentences), saves (about how many tokens at start the change saves; 0 if none; negative if it adds), evidence. An empty list is a good answer when nothing should change.`,
    `The parts (id · where · name · file · tokens at start · use in Mozel’s record):\n${listed}`,
    `Contradictions found by the last check:\n${found}`,
    `Paths a new file may take (relative to the project’s root):\n${newPaths.join('\n')}`,
    `The files:\n\n${written}`,
  ].join('\n\n');
}

/** A new file's path may be added when it is relative, plain, and inside one of the harness's paths (a folder's, or the file itself). */
export function addablePath(file: string, newPaths: readonly string[], existing: ReadonlySet<string>): boolean {
  if (file === '' || file.length > 300 || file.startsWith('/') || file.includes('\\') || file.split('/').some((part) => part === '' || part === '.' || part === '..')) return false;
  if (!/^[\w.@/ -]+$/.test(file) || existing.has(file)) return false;
  return newPaths.some((spec) => file === spec || file.startsWith(`${spec}/`));
}

/** The changes in the agent's answer that name an existing part or an addable path; others are counted as refused. */
export function recommendFrom(value: unknown, parts: readonly RecommendPart[], newPaths: readonly string[], existing: ReadonlySet<string>): { changes: HarnessChange[]; refused: number } | string {
  const list = value && typeof value === 'object' && !Array.isArray(value) && Array.isArray((value as Record<string, unknown>)['changes']) ? ((value as Record<string, unknown>)['changes'] as unknown[]) : null;
  if (!list) return 'The agent gave no list in its shape.';
  const out: HarnessChange[] = [];
  let refused = 0;
  for (const raw of list.slice(0, CHANGES_MAX * 2)) {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    const [kind, part, why, saves, evidence] = [r?.['kind'], r?.['part'], r?.['why'], r?.['saves'], r?.['evidence']];
    if (!r || (kind !== 'remove' && kind !== 'add' && kind !== 'change' && kind !== 'keep-question') || typeof part !== 'string' || typeof why !== 'string' || typeof saves !== 'number' || !Number.isFinite(saves) || typeof evidence !== 'string' || why.trim() === '') {
      refused += 1;
      continue;
    }
    const said = { why: why.trim().slice(0, 400), saves: Math.max(-100_000, Math.min(100_000, Math.round(saves))), evidence: evidence.trim().slice(0, 300) };
    if (kind === 'add') {
      const file = part.trim().replace(/^\.\//, '');
      if (!addablePath(file, newPaths, existing)) {
        refused += 1;
        continue;
      }
      const name = file.split('/').pop() ?? file;
      const skill = /skills\/([^/]+)\/SKILL\.md$/.exec(file)?.[1];
      const cat: HarnessChange['cat'] = skill ? 'skills' : /\/agents\//.test(file) ? 'agents' : /\/commands\//.test(file) ? 'commands' : /(^|\/)\.claude\/hooks\//.test(file) ? 'hooks' : 'context';
      out.push({ kind, partId: null, path: file, label: skill ?? (cat === 'commands' ? `/${name.replace(/\.md$/, '')}` : name), cat, ...said });
    } else {
      const found = parts.find((one) => one.ref === part.trim());
      if (!found) {
        refused += 1;
        continue;
      }
      out.push({ kind, partId: found.id, path: null, label: found.label, cat: found.cat, ...said });
    }
    if (out.length >= CHANGES_MAX) break;
  }
  return { changes: out, refused };
}

/** The picture's marks for a recommendation: each named part's, and the parts to add (drawn where their kind stands). */
export function recommendMarks(changes: readonly HarnessChange[]): { marks: Map<string, 'removed' | 'changed' | 'kept'>; adds: Array<{ id: string; label: string; cat: HarnessChange['cat']; path: string }> } {
  const marks = new Map<string, 'removed' | 'changed' | 'kept'>();
  const adds: Array<{ id: string; label: string; cat: HarnessChange['cat']; path: string }> = [];
  for (const one of changes) {
    if (one.kind === 'add' && one.path) adds.push({ id: `add:${one.path}`, label: one.label, cat: one.cat, path: one.path });
    else if (one.partId) {
      const mark = one.kind === 'remove' ? 'removed' : one.kind === 'change' ? 'changed' : 'kept';
      // A part named twice keeps the weightier mark: removed over changed over kept.
      const had = marks.get(one.partId);
      if (!had || (mark === 'removed' && had !== 'removed') || (mark === 'changed' && had === 'kept')) marks.set(one.partId, mark);
    }
  }
  return { marks, adds };
}

const KIND_WORDS: Record<ChangeKind, string> = { remove: 'Remove', add: 'Add', change: 'Change', 'keep-question': 'For you to decide' };

/** The recommendation as Markdown, to copy: the tokens before and after, then each group with its changes. */
export function recommendMarkdown(rec: HarnessRecommendation, project: string): string {
  const out = [`# Recommended setup: ${project}`, '', `Tokens at start: ≈${rec.before} → ≈${rec.after} (as the agent estimates each change).`, ''];
  for (const kind of ['remove', 'add', 'change', 'keep-question'] as const) {
    const these = rec.changes.filter((one) => one.kind === kind);
    if (these.length === 0) continue;
    out.push(`## ${KIND_WORDS[kind]} (${these.length})`, '');
    for (const one of these) {
      out.push(`### ${one.label}${one.path ? ` (${one.path})` : ''}${one.saves !== 0 ? ` · ≈${one.saves > 0 ? '−' : '+'}${Math.abs(one.saves)} at start` : ''}`, '', one.why, '', `*Evidence: ${one.evidence || 'none given'}*`, '');
    }
  }
  if (rec.refused > 0) out.push(`${rec.refused} more ${rec.refused === 1 ? 'change was' : 'changes were'} left out: ${rec.refused === 1 ? 'it named' : 'they named'} a part that does not exist or a file outside the harness.`, '');
  return out.join('\n');
}

/** The words a change is drafted from, through the proposal (the agent writes the one edit; Apply writes it). */
export function changeWords(change: HarnessChange): string {
  if (change.kind === 'add') return `Add ${change.path}: ${change.why}`;
  if (change.kind === 'remove') return `Remove ${change.label} from the harness (its entry, or its words): ${change.why}`;
  return `Change ${change.label}: ${change.why}`;
}
