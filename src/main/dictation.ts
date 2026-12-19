// Dictation (shared/voice.ts): the I/O part.
//
// Microphone access: Mozel's own page may use the microphone only while a dictation the user began is under way. Main
// grants it when the page says "begin" (the user pressed the field's button and a program is named in Settings) and
// revokes it when the dictation ends, is cancelled, or runs too long. The camera is never included.
//
// The program: the recording arrives as one sound file, is written into a profile folder only the user can read, handed
// to the program the user named, and removed whatever the program does. The program is spawned directly with the file's
// path as one argument: no shell parses the user's command or the path. Its output is the transcript.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DICTATION_MAX_MS, dictationArgv, isDictationWav, transcriptOf } from '../shared/voice.ts';

/** How long the program may take for one dictation. */
const WRITE_MS = 120_000;
/** Access outlasts the longest dictation a little; the page stops by itself before that. */
const LEAVE_MS = DICTATION_MAX_MS + 15_000;
const PRINT_MAX = 1024 * 1024;

interface Deps {
  /** The user's command line for the transcription program; '' when none is named. */
  command: () => string;
  /** A profile folder for the current sound file. */
  dir: string;
  /** Resolves a program by name on the user's own PATH, as for agents. */
  find: (command: string) => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
  now?: () => number;
}

export class Dictation {
  private readonly deps: Deps;
  private readonly now: () => number;
  /** The microphone may be used until this time; 0 when no dictation is under way. */
  private until = 0;

  constructor(deps: Deps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** The program the user named, where it is there to be started. */
  private async program(file: string): Promise<{ program: string; args: string[] } | null> {
    const argv = dictationArgv(this.deps.command(), file, os.homedir());
    if (!argv) return null;
    const found = await this.deps.find(argv.program);
    return found ? { program: found, args: argv.args } : null;
  }

  /** At start, removes a recording that a crash left behind. */
  async tidy(): Promise<void> {
    await rm(this.deps.dir, { recursive: true, force: true }).catch(() => undefined);
  }

  /** The user began a dictation: the microphone may be used until it ends. Says why when it cannot begin. */
  async begin(): Promise<{ ok: boolean; message: string }> {
    if (this.deps.command().trim() === '') return { ok: false, message: 'No program is named for dictation: Settings › Agents, “Dictation”' };
    if (!(await this.program('sound.wav'))) return { ok: false, message: `The program for dictation was not found: ${dictationArgv(this.deps.command(), 'sound.wav', os.homedir())?.program ?? 'none is named'}` };
    this.until = this.now() + LEAVE_MS;
    return { ok: true, message: '' };
  }

  /** The dictation ended or was cancelled: microphone access ends with it. */
  end(): void {
    this.until = 0;
  }

  get listening(): boolean {
    return this.until > this.now();
  }

  /** The transcript from the user's program. The sound file is removed when this returns. */
  async write(wav: Uint8Array): Promise<string> {
    this.end();
    if (!isDictationWav(wav)) throw new Error('That is not a recording Mozel made');
    await mkdir(this.deps.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.deps.dir, `${randomBytes(8).toString('hex')}.wav`);
    try {
      const run = await this.program(file);
      if (!run) throw new Error('The program for dictation was not found');
      await writeFile(file, wav, { mode: 0o600 });
      const printed = await print(run.program, run.args, await this.deps.environment());
      return transcriptOf(printed);
    } finally {
      await rm(file, { force: true }).catch(() => undefined);
    }
  }
}

/** Runs a program to its end and returns its output; rejects with the program's own error text when it fails. */
function print(program: string, args: string[], env: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('The program for dictation took too long'));
    }, WRITE_MS);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (out.length < PRINT_MAX) out += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      if (err.length < 8192) err += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`The program for dictation could not be started: ${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve(out);
      const said = err.trim().split('\n').filter(Boolean).pop() ?? '';
      reject(new Error(`The program for dictation failed${said ? `: ${said.slice(0, 300)}` : ` (it ended with ${code ?? 'a signal'})`}`));
    });
  });
}
