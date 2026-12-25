// What happened with each request for a security key, kept on this computer: why one went wrong shows only on the key and
// the site it happened with, which nobody else can try. How it was asked, what the keys plugged in said of themselves, who
// did the request, which cards came up and how it ended, a line for each, in `logs/security-keys.log` of the profile (its
// owner's only; it starts over when it grows large). Never a site, an account, an id, a challenge or a PIN, and nothing of
// a private window (docs/SECURITY.md, "Security keys").

import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CHROMIUMS_EXTENSIONS, OWN_EXTENSIONS, type KeyOptions, type Verification } from '../shared/webauthn-request.ts';

const MOST_BYTES = 100_000;
const LONGEST_LINE = 600;

interface Asked {
  kind: 'create' | 'get';
  uv: Verification;
  framed: boolean;
  /** The tab's page, where another site's frame in it asks. */
  topOrigin: string | null;
  /** Null when what the page wrote could not be read. */
  options: KeyOptions | null;
}

/** How a request was asked: its shape, never whose it is. `held`: the call waited for main's word first. */
export function howAsked({ kind, uv, framed, topOrigin, options }: Asked, held: boolean): string {
  const start = `${kind} ${topOrigin !== null ? 'in a frame of another site' : framed ? 'in a frame' : 'by the page'}: verification ${uv}`;
  if (!options) return `${start}; the rest could not be read`;
  const accounts = options.kind === 'get' ? options.allow : options.exclude;
  const on = [...new Set(accounts.flatMap((ref) => ref.transports))].sort().join('+') || 'anywhere';
  // (A name no browser knows is the site's own word: it is counted.)
  const known = options.extensions.filter((name) => OWN_EXTENSIONS.has(name) || CHROMIUMS_EXTENSIONS.has(name));
  const others = options.extensions.length - known.length;
  const extensions = [...known, ...(others > 0 ? [`${others} unknown`] : [])].join('+') || 'none';
  const parts = [start, `${accounts.length} accounts (${on})`, `extensions ${extensions}`, `challenge of ${options.challenge.length} bytes`, `timeout ${options.timeout ?? 'none'}`];
  if (options.kind === 'create') parts.push(`passkey ${options.residentKey}`, `attestation ${options.attestation}`, `attachment ${options.attachment ?? 'any'}`);
  if (!held) parts.push('not held');
  return parts.join(', ');
}

/** Appends a line to the log under `userData`; a line that cannot be written is let go. */
export function createKeyTrace(userData: string): (line: string) => void {
  const file = path.join(userData, 'logs', 'security-keys.log');
  let size = -1;
  return (line) => {
    try {
      if (size === -1) {
        mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      }
      const text = `${new Date().toISOString()} ${line.slice(0, LONGEST_LINE)}\n`;
      const over = size + text.length > MOST_BYTES;
      if (over) writeFileSync(file, text, { mode: 0o600 });
      else appendFileSync(file, text, { mode: 0o600 });
      size = (over ? 0 : size) + text.length;
    } catch {
      // The request goes on all the same.
    }
  };
}
