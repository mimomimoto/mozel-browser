// Mozel's credential for Orca (docs/SECURITY.md "The link to Orca"): the access link the user copied once from Orca
// (its loopback endpoint, the per-device token, Orca's public key to pin), sealed whole with safeStorage in the profile
// (`orca-link.json`, 0600). Nothing of it is logged, sent anywhere but to Orca's socket on 127.0.0.1, or given to a page.

import { readJsonFile, writeJsonFileAtomic } from '../store.ts';
import type { Sealer } from '../host-kit/sealed-store.ts';
import type { OrcaAccessLink } from '../../shared/orca-wire.ts';

export interface OrcaCredential {
  link: OrcaAccessLink;
  /** Orca's own id of this device (its Runtime access grants list), where the link named it. */
  deviceId: string | null;
  /** When Mozel paired (epoch ms). */
  pairedAt: number;
}

export class OrcaCredentialStore {
  private readonly file: string;
  private readonly sealer: Sealer;
  private cached: OrcaCredential | null | undefined = undefined;

  constructor(file: string, sealer: Sealer) {
    this.file = file;
    this.sealer = sealer;
  }

  /** Whether one is kept, without opening it (no Keychain is asked). */
  async has(): Promise<boolean> {
    if (this.cached !== undefined) return this.cached !== null;
    const raw = await readJsonFile(this.file);
    return Boolean(raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>)['sealed'] === 'string');
  }

  async read(): Promise<OrcaCredential | null> {
    if (this.cached !== undefined) return this.cached;
    const raw = await readJsonFile(this.file);
    // A write while the file was being read (a pairing) is newer than what was read.
    if (this.cached !== undefined) return this.cached;
    const sealed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['sealed'] : null;
    if (typeof sealed !== 'string' || !this.sealer.available()) return (this.cached = null);
    try {
      const value = JSON.parse(this.sealer.open(sealed)) as Partial<OrcaCredential>;
      const link = value.link;
      if (!link || typeof link !== 'object' || typeof link.endpoint !== 'string' || typeof link.deviceToken !== 'string' || typeof link.publicKeyB64 !== 'string') return (this.cached = null);
      this.cached = { link: { endpoint: link.endpoint, deviceToken: link.deviceToken, publicKeyB64: link.publicKeyB64, pairedDeviceId: typeof link.pairedDeviceId === 'string' ? link.pairedDeviceId : null, scope: typeof link.scope === 'string' ? link.scope : 'runtime' }, deviceId: typeof value.deviceId === 'string' ? value.deviceId : null, pairedAt: Number(value.pairedAt) || 0 };
      return this.cached;
    } catch {
      return (this.cached = null);
    }
  }

  async write(credential: OrcaCredential | null): Promise<void> {
    this.cached = credential;
    if (credential === null) {
      await writeJsonFileAtomic(this.file, { version: 1 });
      return;
    }
    if (!this.sealer.available()) throw new Error('This Mac cannot seal the link to Orca (no Keychain): Mozel keeps no unsealed token');
    await writeJsonFileAtomic(this.file, { version: 1, sealed: this.sealer.seal(JSON.stringify(credential)) });
  }
}
