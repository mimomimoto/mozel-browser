// Web platform features that need a browser dialog Mozel does not have. A browser that exposes such an interface and
// cannot answer it breaks the pages that rely on it.
//
// - FedCM (`IdentityCredential`): the browser is expected to show an identity provider chooser. Without one, the request
//   fetches the provider's files and fails ("Error retrieving a token"), so a "Sign in with ..." button does nothing.
//   Without the interface, such buttons open the provider's window instead, which Mozel shows as a tab. FedCM is off.
// - WebAuthn (`PublicKeyCredential`) stays on. Removing the interface does not help: a page that calls
//   `navigator.credentials` still reaches a security key, which waits for a touch with nothing on screen. Mozel shows its
//   own "Touch your security key" card with Cancel (main/webauthn.ts). Passkeys kept by macOS or on a phone have no sheet
//   in Electron (`app.configureWebAuthn` needs a signed app and each site's association file), and a key's PIN cannot be
//   asked for; the card says both.
//
// Neither is a setting; a settings file's `securityKeys` or `browserSignIn` is ignored. These are Blink features, passed
// to Chromium before it starts. Pure.

/** The Blink features Chromium starts without. */
export const FEATURES_WITHOUT_DIALOG: readonly string[] = ['FedCm'];

/** A comma-separated switch value with `more` added (names a developer already passed stay). */
export function addToSwitch(present: string, more: readonly string[]): string {
  const names = present
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  for (const name of more) if (!names.includes(name)) names.push(name);
  return names.join(',');
}
