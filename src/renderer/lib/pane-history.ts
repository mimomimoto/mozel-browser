// The rows the screen readers read (the reply strip, its sheet, the Wall's reply line: shared/excerpt.ts) for a session
// that runs in Mozel's tmux. The terminal in the window holds only the screen tmux draws, so what has scrolled away (the
// user's line above a long answer) is asked of tmux (main/pane-capture.ts) once the session has gone quiet, and kept
// until it prints again. Outside tmux, and while a session is at work, the terminal's own rows are read as before.
//
// Nothing is asked on a frame or on a keystroke: one question per session and quiet spell, made the first time its rows
// are wanted (or before a notice, `ready`), and the readers are told to look again when the answer has come.

import type { PtySessionInfo } from '../../shared/ipc.ts';

export interface Shot {
  rows: string[];
  cols: number;
  wrapped: boolean[];
}

export interface PaneHistoryDeps {
  session: (sessionId: string) => PtySessionInfo | undefined;
  /** The rows of the terminal in the window (xterm's buffer); null when no terminal holds the session. */
  local: (sessionId: string, max: number) => Shot | null;
  /** Asks main for the pane's last `rows` rows (null outside tmux, or when tmux did not answer). */
  ask: (sessionId: string, rows: number) => Promise<Shot | null>;
  /** The pane's rows have come for a session that is still as quiet as when they were asked for: read it again. */
  arrived: (sessionId: string) => void;
}

/** As many rows as the deepest reader wants (the sheet's turn). */
const ROWS = 600;

/** What the pane's rows hold, for a session that runs in tmux and is quiet; null when they are not to be asked for. */
function stampOf(session: PtySessionInfo | undefined): string | null {
  return session?.tmux && session.status === 'idle' ? `${session.tmux}@${session.lastOutputAt}` : null;
}

const lastRows = (shot: Shot, max: number): Shot => (shot.rows.length <= max ? shot : { rows: shot.rows.slice(-max), cols: shot.cols, wrapped: shot.wrapped.slice(-max) });

export class PaneHistory {
  private readonly kept = new Map<string, { stamp: string; shot: Shot | null }>();
  private readonly asking = new Map<string, { stamp: string; done: Promise<void> }>();

  private readonly deps: PaneHistoryDeps;

  constructor(deps: PaneHistoryDeps) {
    this.deps = deps;
  }

  /** The session's last `max` rows down to the bottom of its screen, and which were wrapped; null without any. */
  transcript(sessionId: string, max: number): Shot | null {
    const stamp = stampOf(this.deps.session(sessionId));
    if (stamp === null) return this.deps.local(sessionId, max);
    const kept = this.kept.get(sessionId);
    if (kept?.stamp === stamp) return kept.shot ? lastRows(kept.shot, max) : this.deps.local(sessionId, max);
    // Until tmux answers, the screen; `arrived` has the readers look again.
    void this.fetch(sessionId, stamp);
    return this.deps.local(sessionId, max);
  }

  /** Settles when the pane's rows of this quiet spell are in hand; null when there is nothing to wait for. */
  ready(sessionId: string): Promise<void> | null {
    const stamp = stampOf(this.deps.session(sessionId));
    if (stamp === null || this.kept.get(sessionId)?.stamp === stamp) return null;
    return this.fetch(sessionId, stamp);
  }

  private fetch(sessionId: string, stamp: string): Promise<void> {
    const asking = this.asking.get(sessionId);
    if (asking?.stamp === stamp) return asking.done;
    for (const id of this.kept.keys()) if (!this.deps.session(id)) this.kept.delete(id);
    const done: Promise<void> = this.deps
      .ask(sessionId, ROWS)
      .catch(() => null)
      .then((shot) => {
        if (this.asking.get(sessionId)?.done === done) this.asking.delete(sessionId);
        this.kept.set(sessionId, { stamp, shot });
        // It printed again meanwhile: these rows are already old, and the next reading asks anew.
        if (stampOf(this.deps.session(sessionId)) === stamp) this.deps.arrived(sessionId);
      });
    this.asking.set(sessionId, { stamp, done });
    return done;
  }
}
