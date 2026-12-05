// Whether Mozel's stores can seal a secret for real. On Linux with no keyring running (GNOME Keyring, KWallet),
// Electron's safeStorage still says it can encrypt, but with a key fixed in Chromium (its backend is then
// "basic_text"): a secret sealed so is as good as plain. Mozel then saves no password, card or link secret, and says
// why. macOS and Windows seal with a key of the user's own (Keychain, DPAPI).
export function sealsForReal(platform: NodeJS.Platform, available: boolean, backend: string | null): boolean {
  if (!available) return false;
  if (platform !== 'linux') return true;
  return backend !== null && backend !== 'basic_text' && backend !== 'unknown';
}
