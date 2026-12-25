// Which profile folder a build uses. A packaged build encrypts its cookies with a key from the system keychain (a fuse,
// scripts/package.mjs). A build without that fuse (run from source) cannot read them: every sign-in would be lost, and
// the plain cookies it writes would replace the encrypted ones. The other way round loses nothing: an encrypting build
// reads plain cookies and encrypts what it writes. So a non-encrypting build never opens a profile an encrypting build
// has used; it keeps its own folder beside it. Pure (the file system is passed in), so the rule is unit-tested.

import path from 'node:path';

/** The marker file an encrypting build leaves in a profile it used. */
export const SEALED_MARK = 'cookies-sealed';
export const SEALED_NOTE = 'A packaged Mozel has used this profile: its cookies are sealed with a key from the system keychain.\nA Mozel run from source cannot read them and keeps a profile of its own beside this folder.\n';

/** The marker file a build redirected to its own folder leaves there once it has explained why. */
export const BESIDE_MARK = 'profile-of-its-own';
export const BESIDE_NOTE = 'A Mozel run from source keeps its profile here: the profile beside this folder holds cookies sealed by a packaged Mozel, which this build cannot read.\n';

interface ProfileChoice {
  dir: string;
  /** The standard folder was skipped because its cookies are encrypted and this build cannot read them. */
  beside: boolean;
}

export function chooseProfile(input: { explicit: string | null; standard: string; sealsCookies: boolean; exists: (file: string) => boolean }): ProfileChoice {
  // An explicitly named folder is the caller's business (tests, a trial profile).
  if (input.explicit) return { dir: input.explicit, beside: false };
  if (!input.sealsCookies && input.exists(path.join(input.standard, SEALED_MARK))) return { dir: `${input.standard} Dev`, beside: true };
  return { dir: input.standard, beside: false };
}

/** Whether this build encrypts cookies, from the entry packaging wrote into package.json. A build from source has no such entry. */
export function buildSealsCookies(packageJson: string | null): boolean {
  if (packageJson === null) return false;
  try {
    return (JSON.parse(packageJson) as { mozel?: { sealsCookies?: unknown } } | null)?.mozel?.sealsCookies === true;
  } catch {
    return false;
  }
}

let chosen: ProfileChoice | null = null;
let seals = false;
/** Set once by the entry point before the app is ready; read by the bootstrap. */
export function setProfile(choice: ProfileChoice, sealsCookies: boolean): void {
  chosen = choice;
  seals = sealsCookies;
}
export function profileInUse(): { choice: ProfileChoice | null; sealsCookies: boolean } {
  return { choice: chosen, sealsCookies: seals };
}
