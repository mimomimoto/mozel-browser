// Whether Mozel's stores can really encrypt a secret. On Linux with no keyring running (GNOME Keyring, KWallet),
// Electron's safeStorage still reports that it can encrypt, but with a key fixed in Chromium (backend "basic_text"), so
// the secret is effectively plain. Mozel then saves no password, card or link secret, and says why. macOS and Windows
// encrypt with a per-user key (Keychain, DPAPI).
export function sealsForReal(platform: NodeJS.Platform, available: boolean, backend: string | null): boolean {
  if (!available) return false;
  if (platform !== 'linux') return true;
  return backend !== null && backend !== 'basic_text' && backend !== 'unknown';
}
