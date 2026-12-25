// 1Password through the user's own `op` program, signed in by the user (Mozel keeps no account and no token): a secret's
// card may be answered with a secret reference (`op://vault/item/field`, 1Password's "Copy Secret Reference"), read once
// when the user answers. `op` may ask the user to unlock 1Password first; when it cannot read, its message is shown on
// the card, which stays open.

import { execFile } from 'node:child_process';
import { OP_REFERENCE, SECRET_VALUE_MAX } from '../shared/door.ts';

interface OnePasswordDeps {
  /** The program on the user's PATH (null: not installed). */
  program: () => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
}

/** Long enough for the user to unlock 1Password when asked. */
const READ_WAIT_MS = 120_000;

type OnePasswordRead = { ok: true; value: string } | { ok: false; message: string };

export class OnePassword {
  private readonly deps: OnePasswordDeps;

  constructor(deps: OnePasswordDeps) {
    this.deps = deps;
  }

  async available(): Promise<boolean> {
    return (await this.deps.program()) !== null;
  }

  async read(reference: string): Promise<OnePasswordRead> {
    if (!OP_REFERENCE.test(reference)) return { ok: false, message: 'A secret reference reads op://vault/item/field (1Password’s “Copy Secret Reference”).' };
    const program = await this.deps.program();
    if (!program) return { ok: false, message: '1Password’s program (op) is not on this Mac.' };
    const env = await this.deps.environment();
    return new Promise((resolve) => {
      execFile(program, ['read', '--no-newline', reference], { env, timeout: READ_WAIT_MS, maxBuffer: SECRET_VALUE_MAX * 4, encoding: 'utf8' }, (error, stdout, stderr) => {
        if (error) {
          resolve({ ok: false, message: opSaid(stderr) || (error.killed ? '1Password did not answer within two minutes.' : '1Password could not read it.') });
          return;
        }
        if (stdout === '' || stdout.length > SECRET_VALUE_MAX) {
          resolve({ ok: false, message: stdout === '' ? 'That reference holds nothing.' : 'That value is longer than a secret Mozel keeps.' });
          return;
        }
        resolve({ ok: true, value: stdout });
      });
    });
  }
}

/** What `op` printed when it could not read: its last line, without the leading "[ERROR] date time". */
export function opSaid(stderr: string): string {
  const last = stderr.trim().split('\n').at(-1) ?? '';
  return last.replace(/^\[ERROR\]\s+\S+\s+\S+\s+/, '').trim().slice(0, 300);
}
