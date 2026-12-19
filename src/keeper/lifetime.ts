// When the keeper ends by itself. Pure, so the rules are tested apart from timers and processes.
//
// - 60 s after it has no live run and no Mozel connected (a quick restart of Mozel still finds it).
// - On Mozel's `retire` (an update), as soon as it has no live run.
// - After 24 h without Mozel it ends the programs at rest (no turn at work, nothing asked) and exits when none is
//   left. It never cuts a turn at work or one waiting for the user.

export const IDLE_EXIT_MS = 60_000;
export const ALONE_MAX_MS = 24 * 60 * 60 * 1000;

interface RunAtRest {
  run: string;
  /** A turn is at work in it. */
  busy: boolean;
  /** Its program waits for the user's answer. */
  asking: boolean;
}

interface LifetimeState {
  now: number;
  /** Runs whose program is alive. */
  live: readonly RunAtRest[];
  /** An authenticated Mozel is connected. */
  mozel: boolean;
  /** When the last Mozel disconnected (or the keeper started, if none has connected yet). */
  mozelLeft: number;
  /** Since when nothing is live and no Mozel is connected; null while either is. */
  emptySince: number | null;
  /** Mozel asked it to exit once it holds no run. */
  retiring: boolean;
}

type LifetimeVerdict = { kind: 'stay' } | { kind: 'exit'; why: 'idle' | 'retired' } | { kind: 'stop-at-rest'; runs: string[] };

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
