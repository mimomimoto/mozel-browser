// Which profile folder a build uses. A packaged build seals its cookies with a key from the
// system's keychain (a fuse, scripts/package.mjs). A build without that fuse (one run from
// source) cannot read them: every sign-in is gone there, and the cookies it is then given take
// the place of the sealed ones. (The other way round nothing is lost: a sealing build reads
// plain cookies and seals what it writes.) So a build that does not seal never opens a profile
// that a sealing build has used: it keeps a folder of its own beside it. Pure (the file system
// is handed in), so the rule is unit-tested.

import path from 'node:path';

/** The file a sealing build leaves in the profile it has used. */
export const SEALED_MARK = 'cookies-sealed';
export const SEALED_NOTE = 'A packaged Mozel has used this profile: its cookies are sealed with a key from the system keychain.\nA Mozel run from source cannot read them and keeps a profile of its own beside this folder.\n';

/** The file a build that was sent to a folder of its own leaves there once it has said so. */
export const BESIDE_MARK = 'profile-of-its-own';
export const BESIDE_NOTE = 'A Mozel run from source keeps its profile here: the profile beside this folder holds cookies sealed by a packaged Mozel, which this build cannot read.\n';

export interface ProfileChoice {
  dir: string;
  /** The standard folder was left alone: its cookies are sealed and this build could not read them. */
  beside: boolean;
}

export function chooseProfile(input: { explicit: string | null; standard: string; sealsCookies: boolean; exists: (file: string) => boolean }): ProfileChoice {
  // A folder that was named is the caller's business (tests, a trial beside the real profile).
  if (input.explicit) return { dir: input.explicit, beside: false };
  if (!input.sealsCookies && input.exists(path.join(input.standard, SEALED_MARK))) return { dir: `${input.standard} Dev`, beside: true };
  return { dir: input.standard, beside: false };
}

/**
 * The names the app had, the latest first (docs/decisions/0003-name.md, 0005-name-mozel.md).
 */
export const FORMER_NAMES: readonly string[] = ['Muv', 'MIMO'];

export interface CarryOver {
  from: string;
  to: string;
}

/**
 * The profile folders left under a former name (`…/Muv`, and `…/Muv Dev` beside it) that
 * move to the current name before a profile is chosen, so that history, settings and sign-ins
 * come along. Where folders of two former names are left, the one of the later name moves and
 * the older stays. Not one whose new folder holds anything (carried over before, or a profile of
 * the new name's own; Electron makes the standard folder, empty, before the app's first line);
 * not one whose cookies a packaged build sealed (their key is kept in the keychain under the
 * former name: the renamed app could not read them, so the folder stays for the former app);
 * and not one that a running copy of the former app holds (it would lose its files under it).
 * For the standard folder, `waiting` then names it: this run uses it as it is, and the
 * single-instance lock hands over to the copy that holds it.
 */
export function carryOver(input: { standard: string; exists: (file: string) => boolean; holds: (dir: string) => boolean; held: (dir: string) => boolean }): { moves: CarryOver[]; waiting: string | null } {
  const moves: CarryOver[] = [];
  let waiting: string | null = null;
  for (const [to, suffix] of [
    [input.standard, ''],
    [`${input.standard} Dev`, ' Dev'],
  ] as const) {
    if (input.holds(to)) continue;
    // The folder of the latest former name that is there and can be read by this build.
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

/** Every string in `value` that is a path inside `from` (or `from` itself), moved to `to`. Other values as they are. */
export function rebase(value: unknown, from: string, to: string): unknown {
  if (typeof value === 'string') return value === from ? to : value.startsWith(from + path.sep) ? to + value.slice(from.length) : value;
  if (Array.isArray(value)) return value.map((item) => rebase(item, from, to));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rebase(item, from, to)]));
  return value;
}

/** What the packaging wrote into the app's package.json: whether this build seals cookies. A build from source has no such entry. */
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
/** Set once by the entry point, before the app is ready; read by the bootstrap. */
export function setProfile(choice: ProfileChoice, sealsCookies: boolean): void {
  chosen = choice;
  seals = sealsCookies;
}
export function profileInUse(): { choice: ProfileChoice | null; sealsCookies: boolean } {
  return { choice: chosen, sealsCookies: seals };
}
