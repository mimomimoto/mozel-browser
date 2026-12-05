// The runs the hosts' thread lines named as they began: the dashboard's turns by project and by day.
// A host's shell says only each thread's latest run; Mozel notes each new one as it hears it, and keeps the list in
// `<userData>/host-runs.json` for 31 days, so that a week's turns survive a restart. Runs that began and were followed
// by another while Mozel was not running are not there: what was not heard is not counted.

import { noteRun, runsOf, type RunEntry } from '../shared/host-usage.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

export class RunLedger {
  private runs: RunEntry[] = [];
  private loaded: Promise<void>;
  private saving: ReturnType<typeof setTimeout> | null = null;

  private readonly file: string;
  private readonly now: () => number;

  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
    this.loaded = readJsonFile(file).then((raw) => {
      // Runs heard before the file was read are kept beside the ones read back.
      const heard = this.runs;
      this.runs = runsOf(raw, this.now());
      for (const run of heard) this.add(run);
    });
  }

  /** A host's line was heard: its latest run is noted when it is new. */
  heard(line: Parameters<typeof noteRun>[1]): boolean {
    const next = noteRun(this.runs, line, this.now());
    if (!next) return false;
    this.runs = next;
    this.save();
    return true;
  }

  private add(run: RunEntry): void {
    const next = noteRun(this.runs, { threadId: run.threadId, projectId: run.projectId, model: run.model, latestRun: { id: run.id, at: run.at } }, this.now());
    if (next) this.runs = next;
  }

  private save(): void {
    if (this.saving) return;
    this.saving = setTimeout(() => {
      this.saving = null;
      // Never before the file was read: a save then would write over the runs kept there.
      void this.loaded.then(() => writeJsonFileAtomic(this.file, { version: 1, runs: this.runs })).catch((error: unknown) => console.warn('[runs] the ledger could not be saved:', error instanceof Error ? error.message : error));
    }, 2_000);
  }

  /** The runs that began since `since`, once the file was read. */
  async since(since: number): Promise<RunEntry[]> {
    await this.loaded;
    return this.runs.filter((run) => run.at >= since);
  }

  /** Saves at once (Mozel quits). */
  async flush(): Promise<void> {
    if (!this.saving) return;
    clearTimeout(this.saving);
    this.saving = null;
    await this.loaded;
    await writeJsonFileAtomic(this.file, { version: 1, runs: this.runs });
  }
}
