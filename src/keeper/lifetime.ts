// When the keeper ends by itself (docs/decisions/0012-agent-keeper.md, section 1, "When it ends by itself"). Pure, so
// that the rules are tested apart from timers and processes (tests/keeper-lifetime.test.ts).
//
// - 60 s after it has no live run and no Mozel connected (a quick restart of Mozel finds it).
// - On Mozel's `retire`, as soon as it has no live run (an update).
// - After 24 h without Mozel it ends the programs at rest (no turn at work, nothing asked); it exits when none is
//   left. A turn at work or waiting for the user is never cut by the keeper.

export const IDLE_EXIT_MS = 60_000;
export const ALONE_MAX_MS = 24 * 60 * 60 * 1000;

export interface RunAtRest {
  run: string;
  /** A turn is at work in it. */
  busy: boolean;
  /** Its program waits for an answer of the user's. */
  asking: boolean;
}

export interface LifetimeState {
  now: number;
  /** Runs whose program is alive. */
  live: readonly RunAtRest[];
  /** An authenticated Mozel is connected. */
  mozel: boolean;
  /** When the last Mozel went (or the keeper began, when none came yet). */
  mozelLeft: number;
  /** Since when nothing is live and no Mozel is there (null while either is). */
  emptySince: number | null;
  /** Mozel asked it to go once it holds no run. */
  retiring: boolean;
}

export type LifetimeVerdict = { kind: 'stay' } | { kind: 'exit'; why: 'idle' | 'retired' } | { kind: 'stop-at-rest'; runs: string[] };

export function lifetime(state: LifetimeState): LifetimeVerdict {
  if (state.live.length === 0) {
    if (state.retiring) return { kind: 'exit', why: 'retired' };
    if (!state.mozel && state.emptySince !== null && state.now - state.emptySince >= IDLE_EXIT_MS) return { kind: 'exit', why: 'idle' };
    return { kind: 'stay' };
  }
  if (!state.mozel && state.now - state.mozelLeft >= ALONE_MAX_MS) {
    const rest = state.live.filter((run) => !run.busy && !run.asking).map((run) => run.run);
    if (rest.length > 0) return { kind: 'stop-at-rest', runs: rest };
  }
  return { kind: 'stay' };
}
