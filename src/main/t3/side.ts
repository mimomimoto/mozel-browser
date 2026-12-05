// Mozel's side store beside T3 Code's threads (docs/decisions/0015-engine-to-t3.md, decision 3 and "How the side store
// follows T3"): what Mozel keeps that T3 has no field for (Score notes, wiki pages, board columns, evals, project
// variables, team talk, issue rules, cron lines, Mozel's workflows, tag colours, viewed marks), one JSON file per kind
// under `<userData>/t3-side/`, every row keyed by T3's own thread id or project id (never Mozel's `t3-` prefix). The rows
// follow T3's shell stream: a thread settled, archived, deleted or re-homed in T3 marks or moves its rows the same way,
// so that both apps read one state. A thread deleted in T3 leaves its rows marked `gone` for 30 days, then they are
// dropped at the next load (data of a thread that no longer exists; no file is deleted).
//
// Pure of Electron: files through main/store.ts, and the shell's lines as shared/t3-shell.ts reads them.

import path from 'node:path';
import type { T3Line } from '../../shared/t3-shell.ts';
import { readJsonFile, writeJsonFileAtomic } from '../store.ts';

/** How long the rows of a thread deleted in T3 are kept (the Score names such a line "deleted in T3 Code"). */
export const GONE_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** A kind's name is its file's: letters, digits and dashes. */
const KIND = /^[a-z][a-z0-9-]{0,40}$/;

export interface SideRow<T = unknown> {
  /** T3's id of the thread or the project the row belongs to. */
  key: string;
  by: 'thread' | 'project';
  /** The project of a thread row, as T3 last said it (a re-home changes it). */
  projectId: string | null;
  data: T;
  updatedAt: number;
  /** T3's own states of the thread, as the shell last said them. */
  settled: boolean;
  archived: boolean;
  /** Deleted in T3: its last title and when it left; dropped after GONE_KEEP_MS. */
  gone: { title: string; at: number } | null;
  /** The project was removed in T3 (a project row; Settings › Automation offers Remove). */
  projectGone: number | null;
}

interface SideFile {
  version: 1;
  rows: SideRow[];
}

export class T3Side {
  private readonly dir: string;
  private readonly kinds = new Map<string, Map<string, SideRow>>();
  private readonly dirty = new Set<string>();
  private writing: Promise<void> | null = null;
  private readonly listeners = new Set<(kind: string) => void>();
  private readonly now: () => number;

  constructor(dir: string, now: () => number = Date.now) {
    this.dir = dir;
    this.now = now;
  }

  /** Reads one kind's file the first time it is asked for; rows of threads gone longer than 30 days are dropped. */
  private async kind(name: string): Promise<Map<string, SideRow>> {
    if (!KIND.test(name)) throw new Error(`Not a kind of the side store: ${name}`);
    const had = this.kinds.get(name);
    if (had) return had;
    const rows = new Map<string, SideRow>();
    const raw = (await readJsonFile(path.join(this.dir, `${name}.json`))) as Partial<SideFile> | null;
    const cutoff = this.now() - GONE_KEEP_MS;
    let dropped = false;
    for (const row of Array.isArray(raw?.rows) ? raw.rows : []) {
      if (!row || typeof row !== 'object' || typeof row.key !== 'string') continue;
      if (row.gone && row.gone.at < cutoff) {
        dropped = true;
        continue;
      }
      rows.set(`${row.by}:${row.key}`, { ...row, settled: row.settled === true, archived: row.archived === true, gone: row.gone ?? null, projectGone: row.projectGone ?? null, projectId: row.projectId ?? null });
    }
    this.kinds.set(name, rows);
    if (dropped) this.mark(name);
    return rows;
  }

  private mark(name: string): void {
    this.dirty.add(name);
    for (const listener of this.listeners) listener(name);
    this.writing ??= Promise.resolve().then(() => this.flush());
  }

  private async flush(): Promise<void> {
    try {
      while (this.dirty.size > 0) {
        const names = [...this.dirty];
        this.dirty.clear();
        for (const name of names) {
          const rows = this.kinds.get(name);
          if (!rows) continue;
          const file: SideFile = { version: 1, rows: [...rows.values()] };
          await writeJsonFileAtomic(path.join(this.dir, `${name}.json`), file).catch((error: unknown) => console.warn('[t3-side] a kind could not be written:', name, error instanceof Error ? error.message : error));
        }
      }
    } finally {
      this.writing = null;
    }
  }

  /** Waits until every change is on disk (quit, tests). */
  async settle(): Promise<void> {
    while (this.writing) await this.writing;
  }

  onChange(listener: (kind: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The rows of a kind: live ones unless asked for all (archived, gone and removed-project rows too). */
  async rows<T = unknown>(name: string, all = false): Promise<Array<SideRow<T>>> {
    const rows = [...(await this.kind(name)).values()] as Array<SideRow<T>>;
    return all ? rows : rows.filter((row) => row.gone === null && !row.archived && row.projectGone === null);
  }

  async get<T = unknown>(name: string, by: 'thread' | 'project', key: string): Promise<SideRow<T> | null> {
    return ((await this.kind(name)).get(`${by}:${key}`) as SideRow<T> | undefined) ?? null;
  }

  /** A row written (made or replaced): `projectId` for a thread's row says where the thread was when it was written. */
  async set<T>(name: string, by: 'thread' | 'project', key: string, data: T, projectId: string | null = null): Promise<SideRow<T>> {
    const rows = await this.kind(name);
    const id = `${by}:${key}`;
    const had = rows.get(id);
    const row: SideRow<T> = { key, by, projectId: by === 'project' ? key : (projectId ?? had?.projectId ?? null), data, updatedAt: this.now(), settled: had?.settled ?? false, archived: had?.archived ?? false, gone: had?.gone ?? null, projectGone: had?.projectGone ?? null };
    rows.set(id, row);
    this.mark(name);
    return row;
  }

  async remove(name: string, by: 'thread' | 'project', key: string): Promise<void> {
    const rows = await this.kind(name);
    if (rows.delete(`${by}:${key}`)) this.mark(name);
  }

  // ----- following T3 ---------------------------------------------------------------------------

  /** The names of every kind kept so far (its files), so that a change of T3's reaches each. */
  private loaded(): string[] {
    return [...this.kinds.keys()];
  }

  /**
   * A thread's line changed in T3's shell (`thread.updated`, or the archive learnt from `thread.removed`): its rows take
   * T3's settled and archived states, and move to its project where it was re-homed (`projects.createFromThread`).
   * Rows keyed by a project are not touched: what counted the thread there is re-counted from the shell.
   */
  heard(line: T3Line, before: T3Line | null): void {
    if (before && before.settled === line.settled && before.archived === line.archived && before.projectId === line.projectId && before.deleted === line.deleted) return;
    for (const name of this.loaded()) {
      const rows = this.kinds.get(name)!;
      const row = rows.get(`thread:${line.id}`);
      if (!row) continue;
      rows.set(`thread:${line.id}`, { ...row, settled: line.settled !== null, archived: line.archived, projectId: line.projectId, gone: line.deleted ? (row.gone ?? { title: line.title, at: this.now() }) : null });
      this.mark(name);
    }
  }

  /** A thread deleted in T3 (`thread.delete`: removed from its list, and T3 no longer has it): its rows are marked gone. */
  removed(threadId: string, title: string): void {
    for (const name of this.loaded()) {
      const rows = this.kinds.get(name)!;
      const row = rows.get(`thread:${threadId}`);
      if (!row || row.gone) continue;
      rows.set(`thread:${threadId}`, { ...row, gone: { title: title || (row.gone as { title: string } | null)?.title || 'Thread', at: this.now() } });
      this.mark(name);
    }
  }

  /** A project removed in T3 (`project.removed`): its rows are kept under its id and marked, for Settings to offer Remove. */
  projectRemoved(projectId: string): void {
    for (const name of this.loaded()) {
      const rows = this.kinds.get(name)!;
      const row = rows.get(`project:${projectId}`);
      if (!row || row.projectGone !== null) continue;
      rows.set(`project:${projectId}`, { ...row, projectGone: this.now() });
      this.mark(name);
    }
  }

  /**
   * A fresh snapshot after an absence: compared row by row with what the shell now lists (active and archived). A thread
   * no longer there is gone; one re-homed moves; one listed again after being marked gone comes back.
   */
  reconcile(lines: ReadonlyArray<T3Line>): void {
    const listed = new Map(lines.map((line) => [line.id, line] as const));
    for (const name of this.loaded()) {
      const rows = this.kinds.get(name)!;
      let changed = false;
      for (const [id, row] of rows) {
        if (row.by !== 'thread') continue;
        const line = listed.get(row.key);
        if (!line) {
          if (!row.gone) {
            rows.set(id, { ...row, gone: { title: 'Thread', at: this.now() } });
            changed = true;
          }
          continue;
        }
        const next = { ...row, settled: line.settled !== null, archived: line.archived, projectId: line.projectId, gone: null };
        if (JSON.stringify(next) !== JSON.stringify(row)) {
          rows.set(id, next);
          changed = true;
        }
      }
      if (changed) this.mark(name);
    }
  }

  /** Opens every kind file present (so that T3's changes reach rows no feature has asked for yet this session). */
  async open(names: ReadonlyArray<string>): Promise<void> {
    for (const name of names) await this.kind(name);
  }
}
