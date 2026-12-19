// Quick tasks: a line typed into the home field becomes a task saved under its project, with the
// agent Mozel chose and why, started by a press. One row above the list shows what waits for the
// user, as shapes and counts. The pure rules live here; main/quick-tasks.ts starts a task and
// renderer/components/sidebar.ts draws the field, chips and row.

import type { AgentPreset } from './ipc.ts';
import type { TaskDraft } from './tasks.ts';

// ----- which agent -----

/** Which rule chose the agent (the chip's reason says it in words). */
type ChoiceRule = 'named' | 'use' | 'last' | 'default';

interface AgentChoice {
  presetId: string;
  /** Two to four words beside the chip: the matched words of its "when to use", how often it finished here. */
  why: string;
  rule: ChoiceRule;
}

/** What is known of a past task in this project, for the choice: its agent, whether it finished, when it was made. */
export interface TaskHistoryLine {
  presetId: string;
  root: string;
  finished: boolean;
  createdAt: number;
}

type ChoicePreset = Pick<AgentPreset, 'id' | 'name' | 'kind' | 'command' | 'use'>;

const STOP = new Set(['the', 'and', 'for', 'with', 'when', 'use', 'this', 'that', 'you', 'your', 'its', 'are', 'not', 'from', 'into', 'onto', 'about', 'what', 'which', 'then', 'than', 'also', 'any', 'all', 'our', 'can', 'should', 'would', 'make', 'made', 'one', 'two', 'an', 'at', 'by', 'do', 'go', 'if', 'in', 'is', 'it', 'me', 'my', 'no', 'of', 'on', 'or', 'so', 'to', 'up', 'us', 'we', 'be', 'as', 'am', 're', 'vs']);

/** Matchable words of a text, as written and lower-cased: two letters or more (CI, QA), no stop words, each once. */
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

/** Matchable words of a line: two letters or more, lower-cased, no stop words. */
export function choiceWords(text: string): string[] {
  return wordsOf(text).map((word) => word.low);
}

/** Two words match: equal, or one is the other's plural (tests, test). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return long.length - short.length === 1 && long.startsWith(short) && long.endsWith('s') && short.length >= 3;
}

/** A preset's name appears in the words as a whole word (Fixer, "claude code"), in any case. */
function namedIn(words: string, name: string): boolean {
  const clean = name.trim();
  if (clean.length < 2) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, 'iu').test(words);
}

/**
 * The agent for a line, by rules and no model: 1. a preset named in the words; 2. else the preset
 * whose "when to use" shares the most words with the line, plus how many of its tasks finished in
 * this project (ties go to the one last used here); 3. else the one last used in this project;
 * 4. else the project's default. Null when no preset can run a task.
 */
export function chooseAgent(words: string, presets: readonly ChoicePreset[], history: readonly TaskHistoryLine[], root: string | null, fallback: string | null): AgentChoice | null {
  const able = presets.filter((preset) => preset.kind === 'agent' && preset.command.trim() !== '');
  if (able.length === 0) return null;
  const here = root === null ? [] : history.filter((line) => line.root === root);
  const finished = (presetId: string): number => here.filter((line) => line.presetId === presetId && line.finished).length;
  const lastUsed = [...here].sort((a, b) => b.createdAt - a.createdAt)[0]?.presetId ?? null;
  const times = (n: number): string => (n > 0 ? ` · ${n}× here` : '');
  // 1. Named.
  const named = able.find((preset) => namedIn(words, preset.name));
  if (named) return { presetId: named.id, why: `named${times(finished(named.id))}`, rule: 'named' };
  // 2. Words of "when to use".
  const typed = choiceWords(words);
  const scored = able
    .map((preset) => {
      // Matched words in the preset's own spelling ("CI", not "ci") and order.
      const matched = wordsOf(preset.use ?? '')
        .filter((word) => typed.some((one) => sameWord(one, word.low)))
        .map((word) => word.raw);
      return { preset, matched, score: matched.length + (matched.length > 0 ? finished(preset.id) : 0) };
    })
    .filter((one) => one.matched.length > 0)
    .sort((a, b) => b.score - a.score || (b.preset.id === lastUsed ? 1 : 0) - (a.preset.id === lastUsed ? 1 : 0));
  const best = scored[0];
  if (best) return { presetId: best.preset.id, why: `${best.matched.slice(0, 2).join(', ')}${times(finished(best.preset.id))}`, rule: 'use' };
  // 3. Last used here.
  const last = lastUsed === null ? undefined : able.find((preset) => preset.id === lastUsed);
  if (last) return { presetId: last.id, why: `last used here${times(finished(last.id))}`, rule: 'last' };
  // 4. The default.
  const chosen = able.find((preset) => preset.id === fallback) ?? able[0]!;
  return { presetId: chosen.id, why: 'the default', rule: 'default' };
}

// ----- what waits -----

/** A saved task's second line: its state, with its agent's name. */
export function draftLine(draft: Pick<TaskDraft, 'error' | 'starting'>, agent: string): string {
  if ((draft.error ?? null) !== null) return `Could not start · ${draft.error}`;
  if (draft.starting) return `Starting · ${agent} · own worktree`;
  return `Waiting for you · ${agent}`;
}
