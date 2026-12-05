// A secret an agent asks the user for (T3 Code's "secret request card"): asked through Mozel's door, answered in a
// card of the conversation's own, never in the chat. The value is not put in the conversation and not told to the
// agent: it is written to a file only the user's own programs can read (0600, in the profile), for 24 hours, and the
// agent is told the file's path, to use in its commands. Declining, or leaving the card for 15 minutes, tells it so.

import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SECRET_KEEP_MS, SECRET_NAME, SECRET_VALUE_MAX, SECRET_WAIT_MS } from '../../shared/door.ts';
import type { SecretAsk } from '../../shared/agent.ts';

export interface SecretAsksDeps {
  /** The folder in the profile that holds the files, one folder per conversation. */
  dir: string;
  /** What a conversation asks for changed. */
  told: (threadId: string, asks: SecretAsk[]) => void;
  now?: () => number;
  waitMs?: number;
  keepMs?: number;
}

interface Open extends SecretAsk {
  settle: (reply: string) => void;
  timer: NodeJS.Timeout;
}

/** A conversation's id as a folder's name: what the engine makes, nothing that could climb out. */
const SAFE_ID = /^[A-Za-z0-9-]{1,64}$/;

export class SecretAsks {
  private readonly deps: SecretAsksDeps;
  private readonly open = new Map<string, Open>();

  constructor(deps: SecretAsksDeps) {
    this.deps = deps;
  }

  /** What a conversation asks for now, oldest first. */
  pending(threadId: string): SecretAsk[] {
    return [...this.open.values()].filter((ask) => ask.threadId === threadId).map(({ id, threadId: thread, name, why, at }) => ({ id, threadId: thread, name, why, at }));
  }

  /** Shows the card and waits for the user: the reply is what the agent is told (never the value). */
  ask(threadId: string, name: string, why: string): Promise<string> {
    if (!SAFE_ID.test(threadId)) return Promise.reject(new Error('Unknown conversation'));
    if (!SECRET_NAME.test(name)) return Promise.reject(new Error('A secret’s name is capitals, digits and underscores, as an environment variable’s is (STRIPE_API_KEY).'));
    if (this.pending(threadId).some((ask) => ask.name === name)) return Promise.reject(new Error(`${name} is asked for already: the card is open.`));
    return new Promise((resolve) => {
      const id = randomUUID();
      const settle = (reply: string): void => {
        const open = this.open.get(id);
        if (!open) return;
        clearTimeout(open.timer);
        this.open.delete(id);
        this.deps.told(threadId, this.pending(threadId));
        resolve(reply);
      };
      const wait = this.deps.waitMs ?? SECRET_WAIT_MS;
      const timer = setTimeout(() => settle(`The user did not answer within ${Math.round(wait / 60_000)} minutes. Ask again if ${name} is still needed.`), wait);
      timer.unref();
      this.open.set(id, { id, threadId, name, why, at: this.now(), settle, timer });
      this.deps.told(threadId, this.pending(threadId));
    });
  }

  /** The user's answer: the value (written to its file) or null (declined). */
  async answer(threadId: string, id: string, value: string | null): Promise<void> {
    const open = this.open.get(id);
    if (!open || open.threadId !== threadId) throw new Error('That request is no longer open');
    if (value === null) return open.settle(`The user declined to give ${open.name}.`);
    if (value === '' || value.length > SECRET_VALUE_MAX) throw new Error('Nothing to save');
    const folder = path.join(this.deps.dir, threadId);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await chmod(folder, 0o700);
    const file = path.join(folder, open.name);
    // Written for its owner only, also where a file of that name was there before.
    await writeFile(file, value, { mode: 0o600 });
    await chmod(file, 0o600);
    // The wait ended while it was written: the agent was told there was no answer, so the file does not stay.
    if (!this.open.has(id)) {
      await rm(file, { force: true });
      throw new Error('The request ended while it was being saved');
    }
    const until = new Date(this.now() + (this.deps.keepMs ?? SECRET_KEEP_MS));
    open.settle(
      // In code spans: an agent copies them exactly, and Markdown does not take a name's underscores for emphasis.
      `The user gave \`${open.name}\`. It is not in this conversation and not told to you: it is in the file \`${file}\`, which only the user's own programs can read, until ${until.toLocaleString()}. ` +
        `Use it in a command as \`"$(cat '${file}')"\`. Never print it, write it into the project, or send it anywhere but where it is needed.`,
    );
  }

  /** The door closes (with Mozel, or in Settings): every open card is ended, and its agent told why. */
  closeAll(reply: string): void {
    for (const open of [...this.open.values()]) open.settle(reply);
  }

  /** The conversation is gone: what it asks for is declined, and its files go with it. */
  async gone(threadId: string): Promise<void> {
    for (const open of [...this.open.values()]) if (open.threadId === threadId) open.settle('The conversation was closed.');
    if (SAFE_ID.test(threadId)) await rm(path.join(this.deps.dir, threadId), { recursive: true, force: true });
  }

  /** Files older than they may be kept are removed (at start, and every hour). */
  async sweep(): Promise<void> {
    const keep = this.deps.keepMs ?? SECRET_KEEP_MS;
    const now = this.now();
    const folders = await readdir(this.deps.dir).catch(() => [] as string[]);
    for (const folder of folders) {
      if (!SAFE_ID.test(folder)) continue;
      const within = path.join(this.deps.dir, folder);
      const files = await readdir(within).catch(() => [] as string[]);
      for (const name of files) {
        const file = path.join(within, name);
        const info = await stat(file).catch(() => null);
        if (info && now - info.mtimeMs > keep) await rm(file, { force: true });
      }
      if ((await readdir(within).catch(() => ['?'])).length === 0) await rm(within, { recursive: true, force: true });
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
