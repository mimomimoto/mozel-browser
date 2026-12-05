// What an agent did in the tabs lent to it, kept as it went: after each step that drives a lent tab (a press, words
// filled, a key, an address, back), a picture of the tab and the step in words, one folder per turn in the profile
// (never in the project). A turn's recording is shown under it in the conversation and saved as an animated PNG
// (shared/apng.ts) on a press.

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { apng } from '../shared/apng.ts';

export interface RecordedStep {
  n: number;
  words: string;
  at: number;
}

/** At most this many steps a turn are kept (a long run of steps keeps its first ones). */
export const RECORDING_STEPS_MAX = 120;
/** How long each step stands in a saved animation. */
export const RECORDING_STEP_MS = 1200;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

interface Deps {
  dir: string;
  /** A JPEG as a PNG, at the given size (the first step's) or its own. */
  toPng: (jpeg: Buffer, size: { width: number; height: number } | null) => { png: Buffer; width: number; height: number };
}

export class Recordings {
  private readonly deps: Deps;
  /** One write at a time a turn. */
  private readonly writing = new Map<string, Promise<unknown>>();

  constructor(deps: Deps) {
    this.deps = deps;
  }

  private folder(threadId: string, turnId?: string): string {
    if (!ID.test(threadId) || (turnId !== undefined && !ID.test(turnId))) throw new Error('Not a recording');
    return turnId === undefined ? path.join(this.deps.dir, threadId) : path.join(this.deps.dir, threadId, turnId);
  }

  /** A step of a turn: its picture (a JPEG) and its words. The number of steps the turn has now. */
  async add(threadId: string, turnId: string, jpeg: Buffer, words: string, at: number): Promise<number> {
    const folder = this.folder(threadId, turnId);
    const key = `${threadId}/${turnId}`;
    const step = async (): Promise<number> => {
      const steps = await this.steps(threadId, turnId);
      if (steps.length >= RECORDING_STEPS_MAX) return steps.length;
      const n = steps.length + 1;
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(path.join(folder, `${n}.jpg`), jpeg, { mode: 0o600 });
      await writeFile(path.join(folder, 'steps.json'), JSON.stringify([...steps, { n, words: words.replace(/\s+/g, ' ').trim().slice(0, 300), at }]), { mode: 0o600 });
      return n;
    };
    const done = (this.writing.get(key) ?? Promise.resolve()).then(step, step);
    this.writing.set(key, done.catch(() => undefined));
    return done;
  }

  /** A turn's steps, in order. */
  async steps(threadId: string, turnId: string): Promise<RecordedStep[]> {
    const raw = await readFile(path.join(this.folder(threadId, turnId), 'steps.json'), 'utf8').then((text) => JSON.parse(text) as unknown, () => []);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((step): step is RecordedStep => typeof step === 'object' && step !== null && Number.isInteger((step as RecordedStep).n) && typeof (step as RecordedStep).words === 'string' && typeof (step as RecordedStep).at === 'number')
      .slice(0, RECORDING_STEPS_MAX);
  }

  /** How many steps each recorded turn of a conversation has. */
  async counts(threadId: string): Promise<Record<string, number>> {
    const turns = await readdir(this.folder(threadId)).catch(() => [] as string[]);
    const counts: Record<string, number> = {};
    for (const turnId of turns.filter((name) => ID.test(name))) {
      const steps = await this.steps(threadId, turnId);
      if (steps.length > 0) counts[turnId] = steps.length;
    }
    return counts;
  }

  /** One step: its picture (base64 JPEG) and words. */
  async step(threadId: string, turnId: string, n: number): Promise<{ data: string; words: string; at: number } | null> {
    const step = (await this.steps(threadId, turnId)).find((one) => one.n === n);
    if (!step) return null;
    const jpeg = await readFile(path.join(this.folder(threadId, turnId), `${n}.jpg`)).catch(() => null);
    return jpeg ? { data: jpeg.toString('base64'), words: step.words, at: step.at } : null;
  }

  /** A turn's recording as one animated PNG, every step at the first one's size. */
  async animation(threadId: string, turnId: string): Promise<Buffer> {
    const steps = await this.steps(threadId, turnId);
    if (steps.length === 0) throw new Error('Nothing was recorded in that turn');
    let size: { width: number; height: number } | null = null;
    const pngs: Buffer[] = [];
    for (const step of steps) {
      const jpeg = await readFile(path.join(this.folder(threadId, turnId), `${step.n}.jpg`));
      const made = this.deps.toPng(jpeg, size);
      size ??= { width: made.width, height: made.height };
      pngs.push(made.png);
    }
    return Buffer.from(apng(pngs, RECORDING_STEP_MS));
  }

  /** The conversation is gone: its recordings go with it. */
  async forget(threadId: string): Promise<void> {
    if (!ID.test(threadId)) return;
    await rm(this.folder(threadId), { recursive: true, force: true });
  }
}
