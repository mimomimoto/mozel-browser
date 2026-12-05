// Tasks kept for later (shared/tasks.ts TaskDraft): their words, agent and project, nothing started. Kept in the
// profile; the sidebar shows them in their project's folder until they are started or taken out. A kept task may carry
// why its agent was chosen and why it could not start. A file from an older build may also hold a list of projects on
// auto (no longer used); it is written back as it was, unread.

import { randomUUID } from 'node:crypto';
import { DRAFT_ERROR_MAX, DRAFT_WHY_MAX, DRAFTS_MAX, draftFromRecord, TASK_PROMPT_MAX, type TaskDraft } from '../shared/tasks.ts';
import { DebouncedSaver, readJsonFile, writeJsonFileAtomic } from './store.ts';

const VERSION = 2;

export class Drafts {
  private list: TaskDraft[] = [];
  /** An old file's list of projects on auto, kept as it was (never read, never changed). */
  private formerAuto: unknown = undefined;
  /** Kept tasks being started now: in memory only, so that a restart leaves none "starting" for ever. */
  private readonly starting = new Set<string>();
  private readonly saver = new DebouncedSaver(200);
  private readonly deps: { file: string; changed: (list: TaskDraft[]) => void; now?: () => number };

  constructor(deps: { file: string; changed: (list: TaskDraft[]) => void; now?: () => number }) {
    this.deps = deps;
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const kept = Array.isArray(record['drafts']) ? record['drafts'] : [];
    this.list = kept.map(draftFromRecord).filter((draft): draft is TaskDraft => draft !== null).slice(-DRAFTS_MAX);
    this.formerAuto = record['auto'];
  }

  async shutdown(): Promise<void> {
    await this.saver.flush();
  }

  all(): TaskDraft[] {
    return this.list.map((draft) => this.view(draft));
  }

  get(id: string): TaskDraft | undefined {
    const draft = this.list.find((one) => one.id === id);
    return draft ? this.view(draft) : undefined;
  }

  private view(draft: TaskDraft): TaskDraft {
    return { ...draft, ...(this.starting.has(draft.id) ? { starting: true } : {}) };
  }

  add(input: { prompt: string; presetId: string; folder: string; why?: string | undefined }): TaskDraft {
    const prompt = input.prompt.replace(/\r\n?/g, '\n').trim();
    if (prompt === '') throw new Error('A task kept for later needs its words');
    if (this.list.length >= DRAFTS_MAX) throw new Error(`${DRAFTS_MAX} tasks kept for later at most: start or take out one first`);
    const why = input.why?.replace(/\s+/g, ' ').trim().slice(0, DRAFT_WHY_MAX);
    const draft: TaskDraft = { id: randomUUID(), prompt: prompt.slice(0, TASK_PROMPT_MAX), presetId: input.presetId, folder: input.folder, createdAt: (this.deps.now ?? Date.now)(), ...(why ? { why } : {}) };
    this.list.push(draft);
    this.touch();
    return { ...draft };
  }

  remove(id: string): void {
    const before = this.list.length;
    this.list = this.list.filter((draft) => draft.id !== id);
    this.starting.delete(id);
    if (this.list.length !== before) this.touch();
  }

  /** It could not be started: the row says why until the user presses it again. */
  fail(id: string, error: string): void {
    const draft = this.list.find((one) => one.id === id);
    if (!draft) return;
    draft.error = error.replace(/\s+/g, ' ').trim().slice(0, DRAFT_ERROR_MAX) || 'could not be started';
    this.touch();
  }

  /** The user pressed it: what went wrong before is forgotten, and it may be tried again. */
  clearError(id: string): void {
    const draft = this.list.find((one) => one.id === id);
    if (!draft || (draft.error ?? null) === null) return;
    delete draft.error;
    this.touch();
  }

  /** Being started now (the row says "Starting"). Never written to disk. */
  setStarting(id: string, on: boolean): void {
    if (!this.list.some((one) => one.id === id)) return;
    const was = this.starting.has(id);
    if (on) this.starting.add(id);
    else this.starting.delete(id);
    if (was !== on) this.deps.changed(this.all());
  }

  private touch(): void {
    this.deps.changed(this.all());
    this.saver.schedule(() => writeJsonFileAtomic(this.deps.file, { version: VERSION, drafts: this.list, ...(this.formerAuto !== undefined ? { auto: this.formerAuto } : {}) }));
  }
}
