// A secret's card read from a password manager (decision 0009; shared/vaults.ts has the managers): the user's own
// program, found on the user's PATH, run once when the card is answered, with its arguments as a list (no shell). What
// the card sends is where the value is; a password the card takes (KeePassXC's database, Bitwarden's master password
// when it is locked) goes on the program's input or in its environment, never on a command line, and is forgotten
// when the call ends. 1Password keeps its own reader (main/one-password.ts). Programs may ask the user to unlock them
// (the Keychain's own question, 1Password's app): a read waits two minutes for that.

import { spawn } from 'node:child_process';
import os from 'node:os';
import { SECRET_VALUE_MAX } from '../shared/door.ts';
import { VAULTS, vaultAskProblem, vaultCall, vaultSaid, vaultSpec, vaultValue, type VaultAsk, type VaultId } from '../shared/vaults.ts';
import type { OnePassword } from './one-password.ts';

const READ_WAIT_MS = 120_000;

export type VaultRead = { ok: true; value: string } | { ok: false; message: string };

export interface VaultsDeps {
  /** A manager's program, as found on the user's PATH (null: not on this machine). */
  program: (name: string) => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
  onePassword: OnePassword;
  /** Runs a program (tests give their own). */
  run?: (program: string, args: string[], options: { env: Record<string, string>; input: string | null }) => Promise<{ code: number; stdout: string; stderr: string }>;
  platform?: string;
  home?: string;
}

const runFile: NonNullable<VaultsDeps['run']> = (program, args, options) =>
  new Promise((resolve) => {
    const child = spawn(program, args, { env: options.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGTERM');
    }, READ_WAIT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length <= SECRET_VALUE_MAX * 4) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 20_000) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout: '', stderr: error.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr: killed ? 'did not answer within two minutes' : stderr });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input ?? '');
  });

export class Vaults {
  private readonly deps: VaultsDeps;

  constructor(deps: VaultsDeps) {
    this.deps = deps;
  }

  /** The managers whose program is on this machine, in the card's order. */
  async available(): Promise<VaultId[]> {
    const platform = this.deps.platform ?? process.platform;
    const found: VaultId[] = [];
    for (const spec of VAULTS) {
      if (spec.platforms && !spec.platforms.includes(platform)) continue;
      const there = spec.id === 'op' ? await this.deps.onePassword.available() : (await this.deps.program(spec.program)) !== null;
      if (there) found.push(spec.id);
    }
    return found;
  }

  /** Reads the value once; what went wrong is said in a sentence for the card. */
  async read(ask: VaultAsk): Promise<VaultRead> {
    const problem = vaultAskProblem(ask);
    if (problem) return { ok: false, message: problem };
    if (ask.vault === 'op') return this.deps.onePassword.read(ask.reference);
    const spec = vaultSpec(ask.vault);
    const program = await this.deps.program(spec.program);
    if (!program) return { ok: false, message: `${spec.name}’s program (${spec.program}) is not on this Mac.` };
    const run = this.deps.run ?? runFile;
    const env = { ...(await this.deps.environment()) };
    // LastPass would bring up a window of its own for a password: it is asked in its terminal instead.
    if (ask.vault === 'lpass') env['LPASS_DISABLE_PINENTRY'] = '1';
    // Bitwarden locked: its master password opens a session for this one read (in the environment, not the arguments).
    if (ask.vault === 'bw' && ask.password) {
      const opened = await run(program, ['unlock', '--passwordenv', 'MOZEL_VAULT_PASSWORD', '--raw', '--nointeraction'], { env: { ...env, MOZEL_VAULT_PASSWORD: ask.password }, input: null });
      const session = opened.stdout.trim();
      if (opened.code !== 0 || session === '') return { ok: false, message: /invalid master password/i.test(opened.stderr) ? 'Bitwarden did not open with that master password' : vaultSaid('bw', opened.stderr) || 'Bitwarden could not be unlocked' };
      env['BW_SESSION'] = session;
    }
    const call = vaultCall(ask, this.deps.home ?? os.homedir());
    const result = await run(program, call.args, { env, input: call.input });
    if (result.code !== 0) return { ok: false, message: vaultSaid(ask.vault, result.stderr) || `${spec.name} could not read it.` };
    const value = vaultValue(result.stdout);
    if (value === '') return { ok: false, message: 'That holds nothing.' };
    if (value.length > SECRET_VALUE_MAX) return { ok: false, message: 'That value is longer than a secret Mozel keeps.' };
    return { ok: true, value };
  }
}
