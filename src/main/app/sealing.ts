// Whether a secret can be sealed for real now: the rule of main/seal-rule.ts, asked of Electron's safeStorage. Every store
// of secrets that bootstrap makes (the keeper's key, cards, the hosts' links, host keys) asks this one function.

import { safeStorage } from 'electron';
import { sealsForReal } from '../seal-rule.ts';

/** Whether a secret can be sealed for real now (seal-rule.ts): never with Linux's fixed fallback key. */
export function sealsNow(): boolean {
  return sealsForReal(process.platform, safeStorage.isEncryptionAvailable(), process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : null);
}
