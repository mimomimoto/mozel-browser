// A project's own variables: kept in Mozel's settings for the project's folder,
// never in the project, and given to what Mozel starts there (a conversation's agent, an agent in a terminal, a `!`
// command, the dev server). A value may be where a password manager keeps it instead of the value itself: a secret
// reference (op://, pass://, dl://) or `keychain:`, `bw:` or `lpass:` and the item. It is read when the program starts,
// by the user's own program (main/vaults.ts), and kept nowhere but in that program's environment.

import { ENV_LINE } from './tasks.ts';
import type { VaultAsk, VaultId } from './vaults.ts';

/** Lines a project may have, and how many projects may have them. */
export const PROJECT_ENV_LINES_MAX = 50;
export const PROJECT_ENVS_MAX = 100;

export interface ProjectEnv {
  /** The project's folder. */
  root: string;
  /** `KEY=value`, one a line, as typed. */
  env: string[];
}

export type ProjectVariable = { name: string; value: string; from: null } | { name: string; value: null; from: VaultAsk };

/** The managers a value can name by a prefix of its own, besides the ones whose references are addresses. */
const PREFIXED: ReadonlyArray<{ prefix: string; vault: VaultId }> = [
  { prefix: 'keychain:', vault: 'keychain' },
  { prefix: 'bw:', vault: 'bw' },
  { prefix: 'lpass:', vault: 'lpass' },
];

/** Where a value says a password manager keeps it, or null for a value of its own. KeePassXC is not offered: it wants its database's password at every read. */
export function vaultOf(value: string): VaultAsk | null {
  const plain = value.trim();
  if (/^op:\/\//.test(plain)) return { vault: 'op', reference: plain, extra: null, password: null };
  if (/^pass:\/\//.test(plain)) return { vault: 'pass', reference: plain, extra: null, password: null };
  if (/^dl:\/\//.test(plain)) return { vault: 'dl', reference: plain, extra: null, password: null };
  for (const { prefix, vault } of PREFIXED) {
    if (plain.startsWith(prefix) && plain.length > prefix.length) return { vault, reference: plain.slice(prefix.length).trim(), extra: null, password: null };
  }
  return null;
}

/** The variables of some lines: a shell variable's names only, none of Mozel's own (MOZEL_ is the task's), the last of a name kept. */
export function projectVariables(lines: readonly string[]): ProjectVariable[] {
  const named = new Map<string, ProjectVariable>();
  for (const line of lines.slice(0, PROJECT_ENV_LINES_MAX)) {
    const match = ENV_LINE.exec(line.trim());
    if (!match || match[1]!.startsWith('MOZEL_')) continue;
    const name = match[1]!;
    const from = vaultOf(match[2]!);
    named.delete(name);
    named.set(name, from ? { name, value: null, from } : { name, value: match[2]!, from: null });
  }
  return [...named.values()];
}

/** The lines kept for a folder: the project's whose folder it is or lies in (the deepest such project), else none. */
export function projectEnvOf(kept: readonly ProjectEnv[], folder: string): string[] {
  const inside = (root: string): boolean => folder === root || folder.startsWith(root.endsWith('/') ? root : `${root}/`);
  const found = kept.filter((entry) => inside(entry.root)).sort((a, b) => b.root.length - a.root.length)[0];
  return found ? found.env : [];
}

/** The lines as kept: trimmed, only variables a project may set, at most PROJECT_ENV_LINES_MAX. */
export function cleanProjectEnv(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => ENV_LINE.test(line) && !line.startsWith('MOZEL_'))
    .slice(0, PROJECT_ENV_LINES_MAX);
}

/** What was kept, as it may be kept: absolute folders, one entry a folder (the later wins), clean lines, none empty. */
export function projectEnvFrom(raw: unknown): ProjectEnv[] {
  if (!Array.isArray(raw)) return [];
  const byRoot = new Map<string, ProjectEnv>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const { root, env } = entry as { root?: unknown; env?: unknown };
    if (typeof root !== 'string' || !root.startsWith('/') || root.length > 4096 || !Array.isArray(env)) continue;
    const lines = cleanProjectEnv(env.filter((line): line is string => typeof line === 'string' && line.length <= 5000).join('\n'));
    byRoot.delete(root);
    if (lines.length > 0) byRoot.set(root, { root, env: lines });
  }
  return [...byRoot.values()].slice(-PROJECT_ENVS_MAX);
}
