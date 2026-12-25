// Review guides (shape and prompt in shared/guide.ts). On the user's press, the model for small jobs reads a task's
// changes read-only (main/agent/once.ts: a short thread of the host the user chose, never a program of Mozel's own) and
// writes a tour of them in stops. Kept per task with the state it was written for: when the changes move on, it is
// marked stale.

import { createHash } from 'node:crypto';
import { GUIDE_DIFF_MAX, GUIDE_SHAPE, guideFromRecord, guidePrompt, guideStopsFrom, type Guide, type GuideState } from '../shared/guide.ts';
import { askOnce, type OnceAgent } from './agent/once.ts';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PR_TEMPLATE_PATHS, WORDS_SHAPE, wordsFrom, wordsPrompt, type TaskWords } from '../shared/task-words.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';

export interface GuidesDeps {
  file: string;
  /** What a task changed: folder, base commit (and its name), title, files. Null when nothing can be compared. */
  changes: (taskId: string) => Promise<{ dir: string; against: string; base: string; title: string; files: Array<{ path: string; untracked: boolean; status: string }> } | null>;
  diff: (taskId: string, file: string, untracked: boolean) => Promise<string>;
  /** The commits since `against` in a folder, one per line ('' when none). */
  log: (dir: string, against: string) => Promise<string>;
  /** Who is asked about the task (the model for small jobs through its host); null when it cannot be asked. */
  program: (taskId: string) => Promise<OnceAgent | null>;
  /** The user's own instructions for guides (Settings › Agents). */
  instructions: () => string;
  /** A task's guide changed: the review asks again. */
  changed: (taskId: string) => void;
  now?: () => number;
}

const VERSION = 1;
/** How many guides are kept, newest first. */
const KEPT = 50;
/** How long a run may take. */
const TIMEOUT_MS = 10 * 60_000;
/**
 * Makes a file's diff header name it as the change list does. Git names an untracked file by the path it was given (an
 * absolute one in a diff against nothing), and the agent would then return that path for its excerpts.
 */
export function namedAsListed(diff: string, file: string): string {
  return diff
    .replace(/^diff --git a\/.*? b\/.*$/m, `diff --git a/${file} b/${file}`)
    .replace(/^\+\+\+ b\/.*$/m, `+++ b/${file}`)
    .replace(/^--- a\/.*$/m, `--- a/${file}`);
}

export class Guides {
  private readonly deps: GuidesDeps;
  private readonly guides = new Map<string, Guide>();
  private readonly running = new Set<string>();
  private readonly errors = new Map<string, string>();
  private readonly saver = new DebouncedSaver(200);

  constructor(deps: GuidesDeps) {
    this.deps = deps;
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const list = raw && typeof raw === 'object' && Array.isArray((raw as { guides?: unknown }).guides) ? (raw as { guides: unknown[] }).guides : [];
    for (const record of list) {
      const guide = guideFromRecord(record);
      if (guide) this.guides.set(guide.taskId, guide);
    }
  }

  async shutdown(): Promise<void> {
    await this.saver.flush();
  }

  /** Where a task's guide stands; staleness is checked against the current changes. */
  async state(taskId: string): Promise<GuideState> {
    const guide = this.guides.get(taskId) ?? null;
    const [material, program] = await Promise.all([this.material(taskId), this.deps.program(taskId)]);
    const can = material !== null && material.files > 0 && program !== null;
    return { guide, running: this.running.has(taskId), error: this.errors.get(taskId) ?? null, stale: guide !== null && material !== null && guide.key !== material.key, can };
  }

  /** Writes a task's guide (again) in the background; the review is told when it ends. */
  write(taskId: string): void {
    if (this.running.has(taskId)) return;
    this.running.add(taskId);
    this.errors.delete(taskId);
    this.deps.changed(taskId);
    void this.compose(taskId)
      .then(
        (guide) => {
          this.guides.set(taskId, guide);
          this.save();
        },
        (error: unknown) => this.errors.set(taskId, error instanceof Error ? error.message : String(error)),
      )
      .finally(() => {
        this.running.delete(taskId);
        this.deps.changed(taskId);
      });
  }

  /**
   * The text a task's changes are merged with (a commit message, a pull request's title and body), written by its agent
   * from the current changes, following the repository's pull request template when it has one. Asked on a press; as for
   * a guide, the agent may only read and search files.
   */
  async words(taskId: string): Promise<TaskWords> {
    const material = await this.material(taskId);
    if (!material || material.files === 0) throw new Error('The task has changed nothing yet.');
    const agent = await this.deps.program(taskId);
    if (!agent) throw new Error('Nothing can be asked about the task’s changes.');
    let template = '';
    for (const name of PR_TEMPLATE_PATHS) {
      template = await readFile(path.join(material.dir, name), 'utf8').catch(() => '');
      if (template.trim() !== '') break;
    }
    const prompt = wordsPrompt({ title: material.title, base: material.base, stat: material.stat, log: material.log, diff: material.diff, template });
    const value = await askOnce(agent, { cwd: material.dir, prompt, shape: WORDS_SHAPE, what: 'words', timeoutMs: TIMEOUT_MS });
    const words = wordsFrom(value);
    if (typeof words === 'string') throw new Error(words);
    return words;
  }

  /** What a guide (or a review, main/reviews.ts) is written from: the changes, and the key that tells whether it still matches them. */
  async material(taskId: string): Promise<{ key: string; dir: string; title: string; base: string; stat: string; log: string; diff: string; files: number } | null> {
    const changes = await this.deps.changes(taskId).catch(() => null);
    if (!changes) return null;
    let diff = '';
    for (const file of changes.files) {
      if (diff.length > GUIDE_DIFF_MAX * 2) break;
      diff += namedAsListed(await this.deps.diff(taskId, file.path, file.untracked).catch(() => ''), file.path);
    }
    const stat = changes.files.map((file) => `${file.untracked ? 'A' : file.status} ${file.path}`).join('\n');
    const log = await this.deps.log(changes.dir, changes.against);
    const key = createHash('sha256').update(`${changes.against}\n${diff}`).digest('hex').slice(0, 32);
    return { key, dir: changes.dir, title: changes.title, base: changes.base, stat, log, diff, files: changes.files.length };
  }

  private async compose(taskId: string): Promise<Guide> {
    const material = await this.material(taskId);
    if (!material || material.files === 0) throw new Error('The task has changed nothing to read yet.');
    const agent = await this.deps.program(taskId);
    if (!agent) throw new Error('Nothing can be asked about the task’s changes.');
    const prompt = guidePrompt({ title: material.title, base: material.base, stat: material.stat, log: material.log, diff: material.diff, instructions: this.deps.instructions() });
    // It may read and search files, nothing else (no shell, no edits, no user MCP server): asking for a guide must start
    // nothing of the user's.
    const value = await askOnce(agent, { cwd: material.dir, prompt, shape: GUIDE_SHAPE, what: 'guide', timeoutMs: TIMEOUT_MS });
    const stops = guideStopsFrom(value);
    if (typeof stops === 'string') throw new Error(stops);
    return { taskId, key: material.key, writtenAt: (this.deps.now ?? Date.now)(), agent: agent.driver === 'codex' ? 'codex' : 'claude', stops };
  }

  private save(): void {
    const kept = [...this.guides.values()].sort((a, b) => b.writtenAt - a.writtenAt).slice(0, KEPT);
    this.saver.schedule(() => writeJsonFileAtomic(this.deps.file, { version: VERSION, guides: kept }));
  }
}
