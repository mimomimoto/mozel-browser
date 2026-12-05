// What every host's credential is kept with (docs/decisions/0016-host-kit.md, the host kit): a file of the profile written
// atomically (0600, as every store file), `{ version: 1, sealed }` with safeStorage, a cache, `has()` without opening
// the Keychain, and nothing ever kept unsealed. Each host says what it seals (`encode`) and how it reads it back
// (`decode`). The file names and their shapes are the ones each host wrote before the kit, so existing profiles still
// read.

import { readJsonFile, writeJsonFileAtomic } from '../store.ts';

/** What seals and opens the credential: safeStorage in the app, a stand-in in a unit test. */
export interface Sealer {
  available(): boolean;
  seal(plain: string): string;
  open(sealed: string): string;
}

/** How one host's credential becomes the sealed text and back. */
export interface SealedCodec<T> {
  /** The plain text sealed for a value. */
  encode(value: T): string;
  /** The value of an opened text; null where it is none or not the host's shape (a throw counts as none). */
  decode(plain: string): T | null;
  /** The host's words when this Mac cannot seal (no Keychain): nothing is kept unsealed. */
  cannotSeal: string;
}

export class SealedStore<T> {
  private readonly file: string;
  private readonly sealer: Sealer;
  private readonly codec: SealedCodec<T>;
  private cached: T | null | undefined = undefined;

  constructor(file: string, sealer: Sealer, codec: SealedCodec<T>) {
    this.file = file;
    this.sealer = sealer;
    this.codec = codec;
  }

  /** Whether one is kept, without opening it (no Keychain is asked). */
  async has(): Promise<boolean> {
    if (this.cached !== undefined) return this.cached !== null;
    const raw = await readJsonFile(this.file);
    return Boolean(raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>)['sealed'] === 'string');
  }

  async read(): Promise<T | null> {
    if (this.cached !== undefined) return this.cached;
    const raw = await readJsonFile(this.file);
    // A write while the file was being read (a pairing, a forget) is newer than what was read: it is kept.
    if (this.cached !== undefined) return this.cached;
    const sealed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['sealed'] : null;
    if (typeof sealed !== 'string' || !this.sealer.available()) return (this.cached = null);
    try {
      return (this.cached = this.codec.decode(this.sealer.open(sealed)));
    } catch {
      return (this.cached = null);
    }
  }

  async write(value: T | null): Promise<void> {
    this.cached = value;
    if (value === null) {
      await writeJsonFileAtomic(this.file, { version: 1 });
      return;
    }
    if (!this.sealer.available()) throw new Error(this.codec.cannotSeal);
    await writeJsonFileAtomic(this.file, { version: 1, sealed: this.sealer.seal(this.codec.encode(value)) });
  }
}
