// Tells the user when something out of sight needs them. Three sources: an agent session that finished a response
// (running → idle after real output), a shell command of at least twenty seconds that ended out of sight
// (shared/command-notice.ts), and a terminal bell. Each becomes a macOS notification (clicking it brings the item up).
// The Dock badge shows how many conversations in the right sidebar wait on the user. All local.

import { app, Notification } from 'electron';
import { NOTIFICATION_FIXED, type NotificationSettings, type PtySessionInfo } from '../shared/ipc.ts';
import { commandEnded, COMMAND_NOTICE_MS, tellsCommandEnd } from '../shared/command-notice.ts';
import { dockBadge } from '../shared/needs-you.ts';

interface NotifierDeps {
  settings: () => NotificationSettings;
  /** Whether this session is on screen in a focused window; then no notification is needed. */
  isWatched: (sessionId: string) => boolean;
  /** How long a command must have run to be reported when it ends out of sight (shared/command-notice.ts); tests shorten it. */
  commandMs?: number;
  /** Brings the session's item to the front (notification click). */
  reveal: (sessionId: string) => void;
}

export class Notifier {
  private statuses = new Map<string, PtySessionInfo['status']>();
  private phases = new Map<string, string>();
  /** Per session, the sent line whose end was already checked (`commandEnded` in shared/command-notice.ts). */
  private counted = new Map<string, number>();
  private open = new Map<string, Notification>();
  private readonly deps: NotifierDeps;
  /** Each window's count of what waits, by its chrome page's id. */
  private badges = new Map<number, number>();
  private badgeShown = 0;

  constructor(deps: NotifierDeps) {
    this.deps = deps;
  }

  /** Called with every session list; detects running → idle transitions. */
  onSessions(sessions: PtySessionInfo[]): void {
    const seen = new Set<string>();
    for (const session of sessions) {
      seen.add(session.id);
      const before = this.statuses.get(session.id);
      this.statuses.set(session.id, session.status);
      // With hook-based state the exact moment is known: notify when the agent starts waiting.
      if (session.agent) {
        const phaseBefore = this.phases.get(session.id);
        this.phases.set(session.id, session.agent.phase);
        if (session.agent.phase === 'waiting' && phaseBefore !== undefined && phaseBefore !== 'waiting' && !this.deps.isWatched(session.id)) {
          this.tell(session.id, session.title, session.agent.detail ? `Waiting for you · ${session.agent.detail.slice(0, 80)}` : 'Waiting for you', 'done');
        }
        continue;
      }
      if (session.kind === 'agent') {
        if (before !== 'running' || session.status !== 'idle' || this.deps.isWatched(session.id)) continue;
        const body = 'Finished and waiting for you';
        this.tell(session.id, session.title, session.lastLine ? `${body} · ${session.lastLine.slice(0, 80)}` : body, 'done');
        continue;
      }
      // A shell: a command it was given ended (back at its prompt), ran long enough, and its terminal is out of sight.
      const ended = commandEnded(before === undefined ? undefined : { status: before }, session, this.counted.get(session.id) ?? 0);
      if (!ended) continue;
      this.counted.set(session.id, ended.submitted);
      if (!tellsCommandEnd(ended, this.deps.isWatched(session.id), this.deps.commandMs ?? COMMAND_NOTICE_MS)) continue;
      const body = 'Command finished';
      this.tell(session.id, session.title, session.lastLine ? `${body} · ${session.lastLine.slice(0, 80)}` : body, 'done');
    }
    for (const id of [...this.statuses.keys()]) if (!seen.has(id)) this.statuses.delete(id);
    for (const id of [...this.phases.keys()]) if (!seen.has(id)) this.phases.delete(id);
    for (const id of [...this.counted.keys()]) if (!seen.has(id)) this.counted.delete(id);
  }

  /** Terminal bell (BEL) from a session that is not being watched. */
  onBell(session: PtySessionInfo): void {
    if (this.deps.isWatched(session.id)) return;
    this.tell(session.id, session.title, 'Bell', 'bell');
  }

  /** A conversation that is not being watched asks, finished or stopped (main/agent/kept-threads.ts). */
  onThread(threadId: string, title: string, body: string, kind: 'done' | 'asks' | 'failed' = 'done'): void {
    this.tell(threadId, title, body, kind);
  }

  /** Plays a sample notification (Settings' Try). */
  tryOut(): void {
    this.show('mozel-try', 'Mozel', 'This is how Mozel tells you');
  }

  /** A system notification, when its trigger is on. `target`: the session or conversation it is about. */
  private tell(target: string, title: string, body: string, kind: 'done' | 'asks' | 'failed' | 'bell'): void {
    const settings = this.deps.settings();
    const on = kind === 'done' ? settings.agentDone : kind === 'asks' ? settings.agentAsks !== false : kind === 'failed' ? settings.agentFailed !== false : NOTIFICATION_FIXED.bell;
    if (on) this.show(target, title, body);
  }

  /**
   * Dock badge from a window's count of what waits (the renderer keeps the list). Every window lists the same conversations, so
   * the badge shows the highest count the open windows reported; a closing window takes its count with it.
   */
  setBadge(windowId: number, count: number | null): void {
    if (count === null) this.badges.delete(windowId);
    else this.badges.set(windowId, count);
    const shown = NOTIFICATION_FIXED.dockBadge ? dockBadge(this.badges.values()) : 0;
    if (shown === this.badgeShown) return;
    this.badgeShown = shown;
    // On macOS this is the Dock badge, empty at 0.
    app.setBadgeCount(shown);
  }

  private show(sessionId: string, title: string, body: string): void {
    if (!Notification.isSupported()) return;
    this.open.get(sessionId)?.close();
    const sound = this.deps.settings().sound ?? 'default';
    // macOS sounds by name; 'none' makes a silent notification.
    const notification = new Notification({ title: title || 'Mozel', body, silent: sound === 'none', ...(sound !== 'default' && sound !== 'none' ? { sound } : {}) });
    notification.on('click', () => {
      this.deps.reveal(sessionId);
      this.open.delete(sessionId);
    });
    notification.on('close', () => this.open.delete(sessionId));
    this.open.set(sessionId, notification);
    notification.show();
  }
}
