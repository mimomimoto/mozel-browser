// A session Claude Code or Codex kept on this Mac, brought back from the desk's Past sessions: it goes to a host the
// user linked, which takes it in its own way and goes on in the same session; Mozel's own engine makes nothing of it
// ("AI only through a host", docs/SECURITY.md). Which host takes it, and T3 Code's part of it as data: the project of
// T3's scan the session belongs to, and the thread T3 made of it. Knows nothing of sockets.

import type { AgentHost, AgentHostId } from '../shared/agent-hosts.ts';

/** The words of a pick with no host to take it: every host that can is named (T3 Code and Orca can). */
export const IMPORT_HOSTS_WORDS = 'Bringing a past session back needs a host: turn on T3 Code or Orca in Settings › Agents';

type ImportHost = Pick<AgentHost, 'id' | 'name' | 'on' | 'whyNot' | 'importSession' | 'projectOfRoot'>;

/**
 * The host a past session goes to: the one chosen on the desk's chip where it can take one in now, else one that knows
 * the session's folder as a project, else the first linked host that can; or, where none can now, why in words (the
 * host that could, off or away; or none that could at all).
 */
export function importHostFor<H extends ImportHost>(hosts: ReadonlyArray<H>, chosen: AgentHostId | null, roots: ReadonlyArray<string> = []): { host: H } | { why: string } {
  const able = hosts.filter((host) => typeof host.importSession === 'function');
  const ready = able.filter((host) => host.on && host.whyNot() === null);
  const picked = ready.find((host) => host.id === chosen) ?? ready.find((host) => roots.some((root) => host.projectOfRoot(root) !== null)) ?? ready[0];
  if (picked) return { host: picked };
  const waiting = able.find((host) => host.on);
  if (waiting) return { why: waiting.whyNot() ?? `${waiting.name} is not connected` };
  return { why: IMPORT_HOSTS_WORDS };
}

/** A folder as T3 compares them: no trailing separator. */
const bare = (folder: string): string => (folder.length > 1 ? folder.replace(/[\\/]+$/, '') : folder);
const within = (folder: string, root: string): boolean => folder === root || folder.startsWith(`${root}/`) || folder.startsWith(`${root}\\`);

/**
 * The project folder a session is taken in under: the folder T3's own scan (`agentSessions.scan`, which counts a linked
 * worktree's sessions toward its main checkout) lists for it, the session's own folders first; else the folder of the
 * nearest candidate that holds it; else its repository's main checkout (the last root), as Mozel found it.
 */
export function importRootOf(candidates: ReadonlyArray<{ path: string; projectId: string | null }>, roots: ReadonlyArray<string>): { root: string; projectId: string | null } {
  const listed = candidates.map((one) => ({ path: bare(one.path), projectId: one.projectId }));
  for (const root of roots.map(bare)) {
    const found = listed.find((one) => one.path === root);
    if (found) return { root: found.path, projectId: found.projectId };
  }
  const cwd = bare(roots[0] ?? '');
  const holding = listed.filter((one) => cwd !== '' && within(cwd, one.path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (holding) return { root: holding.path, projectId: holding.projectId };
  return { root: bare(roots.at(-1) ?? cwd), projectId: null };
}

/**
 * The id of the thread T3 made of a session (T3 Code's AgentSessionImporter: `import:<provider
 * instance>:<provider session id>`; Codex's provider session id is its thread id), among the threads T3 lists.
 */
export function importedThreadOf(ids: Iterable<string>, sessionId: string): string | null {
  for (const id of ids) if (id.startsWith('import:') && id.endsWith(`:${sessionId}`)) return id;
  return null;
}

/** How far back T3 Code takes sessions in (its scanner's `RECENT_THREAD_WINDOW_MS`: 30 days by a file's last write). */
export const T3_IMPORT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** Why T3 made no thread of the session, in words. */
export function notTakenWords(at: number, skipped: number, now = Date.now()): string {
  if (now - at > T3_IMPORT_WINDOW_MS) {
    const day = new Date(at).toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' });
    return `T3 Code takes in only sessions of the last 30 days, and this one was last written on ${day}`;
  }
  return skipped > 0 ? `T3 Code did not take this session in (it skipped ${skipped} ${skipped === 1 ? 'session' : 'sessions'} of this project)` : 'T3 Code did not take this session in';
}
