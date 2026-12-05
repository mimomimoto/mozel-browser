// The order in which sessions that need the user are offered in the reply strip (one at a time).
// Pure, so tests/notices.test.ts can hold the rules; the strip itself is renderer/components/replybar.ts.

export interface Notices {
  /** The session the strip is showing; null while the strip is away. */
  current: string | null;
  /** Sessions waiting for their turn, oldest first. */
  queue: string[];
}

export const NO_NOTICES: Notices = { current: null, queue: [] };

/** A session asks for the user: shown at once when the strip is free, queued otherwise, never twice. */
export function pushNotice(n: Notices, id: string): Notices {
  if (n.current === id || n.queue.includes(id)) return n;
  return n.current === null ? { current: id, queue: n.queue } : { current: n.current, queue: [...n.queue, id] };
}

/** The strip was dismissed or its time ran out: the next in line takes its place. */
export function advanceNotice(n: Notices): Notices {
  const [next, ...rest] = n.queue;
  return { current: next ?? null, queue: rest };
}

/** A session no longer needs the user (answered, looked at, ended): it leaves the strip and the line. */
export function dropNotice(n: Notices, id: string): Notices {
  if (n.current === id) return advanceNotice(n);
  return n.queue.includes(id) ? { current: n.current, queue: n.queue.filter((other) => other !== id) } : n;
}

/** Keeps only the sessions that still need the user. */
export function keepNotices(n: Notices, waiting: ReadonlySet<string>): Notices {
  let out = n;
  for (const id of [n.current, ...n.queue]) if (id !== null && !waiting.has(id)) out = dropNotice(out, id);
  return out;
}

/**
 * The keyboard asks for the strip: the session after the current one among those that need the
 * user, wrapping around; the first one when the strip is away. Nothing when nobody waits.
 */
export function cycleNotice(n: Notices, waiting: readonly string[]): Notices {
  if (waiting.length === 0) return NO_NOTICES;
  const at = n.current === null ? -1 : waiting.indexOf(n.current);
  const next = waiting[(at + 1) % waiting.length]!;
  return { current: next, queue: n.queue.filter((id) => id !== next && waiting.includes(id)) };
}
