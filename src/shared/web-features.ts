// Parts of the web platform that need a dialog of the browser's own, which Mozel does not have.
// A browser that announces such an interface and cannot answer it breaks the pages that trust
// the announcement:
//
// - FedCM (`IdentityCredential`): a page asks the browser to sign the user in with an identity
//   provider, and the browser shows a chooser. Without a chooser the request fetches the
//   provider's files and then fails at once ("Error retrieving a token"), and a "Sign in with …"
//   button that chose this way does nothing. Without the interface such a button opens the
//   provider's window instead, which Mozel shows as a tab.
// - WebAuthn (`PublicKeyCredential`): passkeys and security keys. The engine shows nothing while
//   a request waits, and leaving the interface out does not help: a page that calls
//   `navigator.credentials` anyway still reaches a security key, which waits for its touch with
//   nothing on screen. So it is offered, and while a page waits for a key, Mozel's own card says
//   "Touch your security key" beside the page's address, with Cancel (main/webauthn.ts). Passkeys
//   kept by macOS or on a phone still have no sheet in Electron (`app.configureWebAuthn` asks for
//   a signed app and each site's association file), and a key's PIN cannot be asked for: the card
//   says both.
//
// Neither is a setting, and a settings file's `securityKeys` or `browserSignIn` is not read:
// FedCM stays off until Mozel has a chooser for the browser's sign-in, and WebAuthn is on,
// always, since it has its card.
//
// These are Blink features: they are named to Chromium before it starts. Pure.

/** The Blink features Mozel starts Chromium without: the browser's own sign-in (WebAuthn has Mozel's card). */
export const FEATURES_WITHOUT_DIALOG: readonly string[] = ['FedCm'];

/** A comma-separated switch value with `more` added to what it already names (a developer's own switch stays). */
export function addToSwitch(present: string, more: readonly string[]): string {
  const names = present
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  for (const name of more) if (!names.includes(name)) names.push(name);
  return names.join(',');
}
