// Quick tasks: a line typed into the home field
// becomes a task kept for later under its project, with the agent Mozel chose and why, started by a press; one row
// above the list says what waits for the user, in shapes and counts. The rules are here,
// pure, so that tests/quick-tasks.test.ts can hold them; main/quick-tasks.ts starts a kept task on a press and
// renderer/components/sidebar.ts draws the field, the chips and the row.

import type { AgentPreset } from './ipc.ts';
import type { Bead } from './agent.ts';
import type { TaskDraft } from './tasks.ts';

// ----- which agent -------------------------------------------------------------------------------------------------

/** Which rule chose the agent (the chip's why says it in words). */
export type ChoiceRule = 'named' | 'use' | 'last' | 'default';

export interface AgentChoice {
  presetId: string;
  /** Two to four words beside the chip: the matched words of its "when to use", how often it finished here. */
  why: string;
  rule: ChoiceRule;
}

/** What is known of a task of this project, for the choice: whose it was, whether it finished, when it was made. */
export interface TaskHistoryLine {
  presetId: string;
  root: string;
  finished: boolean;
  createdAt: number;
}

type ChoicePreset = Pick<AgentPreset, 'id' | 'name' | 'kind' | 'command' | 'use'>;

const STOP = new Set(['the', 'and', 'for', 'with', 'when', 'use', 'this', 'that', 'you', 'your', 'its', 'are', 'not', 'from', 'into', 'onto', 'about', 'what', 'which', 'then', 'than', 'also', 'any', 'all', 'our', 'can', 'should', 'would', 'make', 'made', 'one', 'two', 'an', 'at', 'by', 'do', 'go', 'if', 'in', 'is', 'it', 'me', 'my', 'no', 'of', 'on', 'or', 'so', 'to', 'up', 'us', 'we', 'be', 'as', 'am', 're', 'vs']);

/** The words of a text that can match, as written and lower-cased: two letters or more (CI, QA), without the small words, each once. */
function wordsOf(text: string): Array<{ raw: string; low: string }> {
  const out: Array<{ raw: string; low: string }> = [];
  for (const piece of text.split(/[^\p{L}\p{N}+#]+/u)) {
    const raw = piece.replace(/^[+#]+|[+#]+$/g, '');
    const low = raw.toLowerCase();
    if (low.length < 2 || STOP.has(low) || out.some((one) => one.low === low)) continue;
    out.push({ raw, low });
  }
  return out;
}

/** The words of a line that can match: two letters or more, lower-cased, without the small words. */
export function choiceWords(text: string): string[] {
  return wordsOf(text).map((word) => word.low);
}

/** Two words are the same for the choice: equal, or one the other's plural (tests, test). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.length - short.length === 1 && long.startsWith(short) && long.endsWith('s') && short.length >= 3;
}

/** A preset's name stands in the words as a word of its own (Fixer, "claude code"), in any case. */
function namedIn(words: string, name: string): boolean {
  const clean = name.trim();
  if (clean.length < 2) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu').test(words);
}

/**
 * The agent for a line, by rules and no model: ① a preset named in the words; ② else the preset
 * whose "when to use" shares the most words with the line, plus how many tasks of it finished in this project (ties
 * go to the one last used here); ③ else the one last used in this project; ④ else the project's default (what the
 * desk would begin with). Null when no preset can run a task.
 */
export function chooseAgent(words: string, presets: readonly ChoicePreset[], history: readonly TaskHistoryLine[], root: string | null, fallback: string | null): AgentChoice | null {
  const able = presets.filter((preset) => preset.kind === 'agent' && preset.command.trim() !== '');
  if (able.length === 0) return null;
  const here = root === null ? [] : history.filter((line) => line.root === root);
  const finished = (presetId: string): number => here.filter((line) => line.presetId === presetId && line.finished).length;
  const lastUsed = [...here].sort((a, b) => b.createdAt - a.createdAt)[0]?.presetId ?? null;
  const times = (n: number): string => (n > 0 ? ` · ${n}× here` : '');
  // ① Named.
  const named = able.find((preset) => namedIn(words, preset.name));
  if (named) return { presetId: named.id, why: `named${times(finished(named.id))}`, rule: 'named' };
  // ② The words of "when to use".
  const typed = choiceWords(words);
  const scored = able
    .map((preset) => {
      // The matched words in the preset's own spelling ("CI", not "ci"), in its own order.
      const matched = wordsOf(preset.use ?? '')
        .filter((word) => typed.some((one) => sameWord(one, word.low)))
        .map((word) => word.raw);
      return { preset, matched, score: matched.length + (matched.length > 0 ? finished(preset.id) : 0) };
    })
    .filter((one) => one.matched.length > 0)
    .sort((a, b) => b.score - a.score || (b.preset.id === lastUsed ? 1 : 0) - (a.preset.id === lastUsed ? 1 : 0));
  const best = scored[0];
  if (best) return { presetId: best.preset.id, why: `${best.matched.slice(0, 2).join(', ')}${times(finished(best.preset.id))}`, rule: 'use' };
  // ③ Last used here.
  const last = lastUsed === null ? undefined : able.find((preset) => preset.id === lastUsed);
  if (last) return { presetId: last.id, why: `last used here${times(finished(last.id))}`, rule: 'last' };
  // ④ The default.
  const chosen = able.find((preset) => preset.id === fallback) ?? able[0]!;
  return { presetId: chosen.id, why: 'the default', rule: 'default' };
}

// ----- what waits ---------------------------------------------------------------------------------------------------

/** The kinds of what waits for the user, in the order the row says them. */
export type WaitKind = 'asks' | 'press' | 'failed' | 'review' | 'told';
export const WAIT_ORDER: readonly WaitKind[] = ['asks', 'press', 'failed', 'review', 'told'];

export interface WaitCount {
  kind: WaitKind;
  count: number;
}

/**
 * What waits for the user, counted: tasks that ask, kept tasks that wait for a press (every one: a kept task starts only
 * by a press), tasks that stopped, tasks with changes to read, and what was told while the user looked
 * elsewhere. Kinds with nothing are left out; an empty list means the row is not drawn.
 */
export function waitsCounts(input: { drafts: ReadonlyArray<Pick<TaskDraft, 'folder' | 'error'>>; beads: readonly Bead[]; unread: number }): WaitCount[] {
  const press = input.drafts.length;
  const of = (bead: Bead): number => input.beads.filter((one) => one === bead).length;
  const counts: Record<WaitKind, number> = { asks: of('waits'), press, failed: of('failed'), review: of('review'), told: Math.max(0, input.unread) };
  return WAIT_ORDER.filter((kind) => counts[kind] > 0).map((kind) => ({ kind, count: counts[kind] }));
}

/** A kept task's second line: where it stands, with its agent's name. */
export function draftLine(draft: Pick<TaskDraft, 'error' | 'starting'>, agent: string): string {
  if ((draft.error ?? null) !== null) return `Could not start · ${draft.error}`;
  if (draft.starting) return `Starting · ${agent} · own worktree`;
  return `Waiting for you · ${agent}`;
}
