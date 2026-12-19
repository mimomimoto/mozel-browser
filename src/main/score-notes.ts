// Short notes a light model writes about a conversation's turns, for the score (shared/score.ts): a heading of a few
// words and one sentence of what was done. The conversation's own agent is asked once, beside the conversation, with
// the lightest model it lists, and only for turns the score is showing, so a project nobody looks at costs nothing. It
// is given only what a score card already holds of a turn (the user's text and the agent's last answer, cut; the files
// with their counts; the commands with their outcomes), in a folder of Mozel's own, so the agent reads no project for
// it. The notes are stored in the profile; the facts beside them are computed, never stored.

import { mkdir } from 'node:fs/promises';
import { NOTES_AT_ONCE, NOTES_SHAPE, noteworthy, notesFrom, notesPrompt, type ScoreNote, type ScoreTurn } from '../shared/score.ts';
import { askOnce, type OnceAgent } from './agent/once.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';

interface ScoreNotesDeps {
  file: string;
  /** Mozel's own folder to run the question in. */
  dir: string;
  /** Summaries are on (Settings › Agents). */
  on: () => boolean;
  /** The conversation's program with the model to ask, and the model's name as the card shows it. Null when it cannot be asked. */
  agent: (threadId: string) => Promise<(OnceAgent & { by: string }) | null>;
  /** Notes of a conversation were written. */
  changed: (threadId: string) => void;
  now?: (() => number) | undefined;
  timeoutMs?: number | undefined;
}

const VERSION = 1;
const TIMEOUT_MS = 2 * 60_000;
/** After this many failed attempts a turn is left without a note. */
const TRIES = 2;
/** After a failed question, its conversation is not asked again for this long. */
const REST_MS = 10 * 60_000;
/** How many notes are kept per conversation: its newest turns. */
const KEPT_A_THREAD = 400;

export class ScoreNotes {
  private readonly deps: ScoreNotesDeps;
  private readonly notes = new Map<string, Map<string, ScoreNote>>();
  private readonly asking = new Set<string>();
  private readonly tries = new Map<string, number>();
  private readonly rests = new Map<string, number>();
  private readonly saver = new DebouncedSaver(500);
  private line: Promise<void> = Promise.resolve();

  constructor(deps: ScoreNotesDeps) {
    this.deps = deps;
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const threads = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['threads'] : null;
    if (!threads || typeof threads !== 'object' || Array.isArray(threads)) return;
    for (const [threadId, value] of Object.entries(threads as Record<string, unknown>)) {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(threadId) || !value || typeof value !== 'object' || Array.isArray(value)) continue;
      const kept = new Map<string, ScoreNote>();
      for (const [turnId, note] of Object.entries(value as Record<string, unknown>)) {
        const record = note && typeof note === 'object' ? (note as Record<string, unknown>) : null;
        const title = record?.['title'];
        const did = record?.['did'];
        const by = record?.['by'];
        if (typeof title !== 'string' || typeof did !== 'string' || typeof by !== 'string' || title === '' || did === '') continue;
        kept.set(turnId.slice(0, 64), { title: title.slice(0, 200), did: did.slice(0, 600), by: by.slice(0, 120) });
      }
      if (kept.size > 0) this.notes.set(threadId, kept);
    }
  }

  async shutdown(): Promise<void> {
    await this.saver.flush();
  }

  /** A turn's note, if one was written. */
  of(threadId: string, turnId: string): ScoreNote | null {
    return this.notes.get(threadId)?.get(turnId) ?? null;
  }

  /**
   * The score shows these turns: the newest ended turns that said or did something and have no note yet are asked about
   * in one question. One question per conversation at a time, and one conversation after another.
   */
  want(threadId: string, turns: readonly ScoreTurn[]): void {
    if (!this.deps.on() || this.asking.has(threadId)) return;
    const now = (this.deps.now ?? Date.now)();
    if ((this.rests.get(threadId) ?? 0) > now) return;
    const have = this.notes.get(threadId);
    const missing = turns.filter((turn) => noteworthy(turn) && !have?.has(turn.id) && (this.tries.get(`${threadId}:${turn.id}`) ?? 0) < TRIES).slice(-NOTES_AT_ONCE);
    if (missing.length === 0) return;
    this.asking.add(threadId);
    this.line = this.line
      .then(() => this.ask(threadId, missing))
      .then(
        (written) => {
          this.asking.delete(threadId);
          if (written) this.deps.changed(threadId);
        },
        () => {
          this.asking.delete(threadId);
        },
      );
  }

  /** Resolves when nothing is queued or being asked (for tests and quitting). */
  async settled(): Promise<void> {
    await this.line;
  }

  private async ask(threadId: string, turns: readonly ScoreTurn[]): Promise<boolean> {
    const count = (turn: ScoreTurn): void => {
      const key = `${threadId}:${turn.id}`;
      this.tries.set(key, (this.tries.get(key) ?? 0) + 1);
    };
    const failed = (): boolean => {
      turns.forEach(count);
      this.rests.set(threadId, (this.deps.now ?? Date.now)() + REST_MS);
      return false;
    };
    // Turned off while queued: nothing is asked.
    if (!this.deps.on()) return false;
    const agent = await this.deps.agent(threadId).catch(() => null);
    if (!agent) return failed();
    let value: unknown;
    try {
      await mkdir(this.deps.dir, { recursive: true });
      value = await askOnce(agent, { cwd: this.deps.dir, prompt: notesPrompt(turns), shape: NOTES_SHAPE, what: 'summary', timeoutMs: this.deps.timeoutMs ?? TIMEOUT_MS });
    } catch {
      return failed();
    }
    const notes = notesFrom(value, new Set(turns.map((turn) => turn.id)));
    if (typeof notes === 'string') return failed();
    const kept = this.notes.get(threadId) ?? new Map<string, ScoreNote>();
    for (const turn of turns) {
      const note = notes.get(turn.id);
      if (note) kept.set(turn.id, { ...note, by: agent.by });
      else count(turn);
    }
    // Keep the newest so a conversation of thousands of turns does not grow the file forever.
    while (kept.size > KEPT_A_THREAD) kept.delete(kept.keys().next().value!);
    this.notes.set(threadId, kept);
    this.save();
    return true;
  }

  /** A conversation that took over another's turns (restored from what was set aside): their notes become its own. */
  adopt(from: string, to: string): void {
    const kept = this.notes.get(from);
    if (!kept || kept.size === 0) return;
    this.notes.set(to, new Map([...kept, ...(this.notes.get(to) ?? [])]));
    this.save();
  }

  /** The conversation is deleted: its notes go with it. */
  forget(threadId: string): void {
    if (this.notes.delete(threadId)) this.save();
    this.rests.delete(threadId);
  }

  private save(): void {
    this.saver.schedule(() =>
      writeJsonFileAtomic(this.deps.file, {
        version: VERSION,
        threads: Object.fromEntries([...this.notes].map(([threadId, kept]) => [threadId, Object.fromEntries(kept)])),
      }),
    );
  }
}
