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

/** The app's former names, latest first. */
export const FORMER_NAMES: readonly string[] = ['Muv', 'MIMO'];

interface CarryOver {
  from: string;
  to: string;
}

/**
 * The profile folders left under a former name (`<former>` and `<former> Dev` beside it) that move to the current name
 * before a profile is chosen, so history, settings and sign-ins come along. If folders of two former names exist, the
 * later name's folder moves and the older one stays. A folder is not moved when the new folder holds anything (already
 * carried over, or the new name's own profile; Electron creates the standard folder empty before the app's first line),
 * when a packaged build encrypted its cookies (the key is in the keychain under the former name, so the renamed app
 * could not read them), or when a running copy of the former app holds it. For the standard folder, `waiting` then
 * names it: this run uses it as is, and the single-instance lock hands over to the copy that holds it.
 */
export function carryOver(input: { standard: string; exists: (file: string) => boolean; holds: (dir: string) => boolean; held: (dir: string) => boolean }): { moves: CarryOver[]; waiting: string | null } {
  const moves: CarryOver[] = [];
  let waiting: string | null = null;
  for (const [to, suffix] of [
    [input.standard, ''],
    [`${input.standard} Dev`, ' Dev'],
  ] as const) {
    if (input.holds(to)) continue;
    // The latest former name's folder that exists and this build can read.
    const from = FORMER_NAMES.map((name) => `${path.join(path.dirname(input.standard), name)}${suffix}`).find((dir) => input.exists(dir) && !input.exists(path.join(dir, SEALED_MARK)));
    if (from === undefined) continue;
    if (input.held(from)) {
      if (to === input.standard) waiting = from;
      continue;
    }
    moves.push({ from, to });
  }
  return { moves, waiting };
}

/** Whether a Chromium profile lock (`SingletonLock`, a link to "host-pid") names a process that is alive. */
export function lockIsLive(target: string | null, alive: (pid: number) => boolean): boolean {
  const pid = Number(/-(\d+)$/.exec(target ?? '')?.[1]);
  return Number.isInteger(pid) && pid > 0 && alive(pid);
}

/** Every string in `value` that is `from` or a path inside it, rebased onto `to`. Other values are unchanged. */
export function rebase(value: unknown, from: string, to: string): unknown {
  if (typeof value === 'string') return value === from ? to : value.startsWith(from + path.sep) ? to + value.slice(from.length) : value;
  if (Array.isArray(value)) return value.map((item) => rebase(item, from, to));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rebase(item, from, to)]));
  return value;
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
