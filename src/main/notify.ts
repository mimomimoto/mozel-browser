// Notifier: tells the user when something they are not looking at needs them. Three sources: an agent session that
// finished a response (running → idle after a real streak of output), a shell command of at least twenty seconds that
// ended out of sight (shared/command-notice.ts), and a terminal bell. Each becomes a macOS notification (clicking it
// brings the item up). The Dock badge shows what each window's Inbox counts: the conversations listed in the right
// sidebar that wait on the user. Everything is local; nothing leaves the machine.

import { randomUUID } from 'node:crypto';
import { app, Notification } from 'electron';
import { NOTIFICATION_FIXED, type InboxEntry, type NotificationSettings, type PtySessionInfo } from '../shared/ipc.ts';
import { commandEnded, COMMAND_NOTICE_MS, tellsCommandEnd } from '../shared/command-notice.ts';
import { dockBadge } from '../shared/inbox-count.ts';

/** How many things the inbox keeps. */
const INBOX_MAX = 100;

export interface NotifierDeps {
  settings: () => NotificationSettings;
  /** Is this session on screen in a focused window? Then no notification is needed. */
  isWatched: (sessionId: string) => boolean;
  /** How long a command must have run to be told when it ends out of sight (shared/command-notice.ts); tests shorten it. */
  commandMs?: number;
  /** Bring the session's item to the front (notification click). */
  reveal: (sessionId: string) => void;
  /** The inbox changed (its entries, newest first). */
  inbox?: (entries: InboxEntry[]) => void;
}

export class Notifier {
  private statuses = new Map<string, PtySessionInfo['status']>();
  private phases = new Map<string, string>();
  /** Per session, the line sent to it whose end was already looked at (shared/command-notice.ts `commandEnded`). */
  private counted = new Map<string, number>();
  private open = new Map<string, Notification>();
  private readonly deps: NotifierDeps;
  /** What was told, newest first, with what it was about (a session's or a conversation's id). */
  private entries: Array<InboxEntry & { target: string }> = [];
  /** Each window's Inbox count, by its chrome page's id. */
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

  /** A conversation with an agent that is not being watched: it asks, it finished, it stopped (main/agent/engine.ts). */
  onThread(threadId: string, title: string, body: string, kind: 'done' | 'asks' | 'failed' = 'done'): void {
    this.tell(threadId, title, body, kind);
  }

  /** What was told, newest first (without what it was about). */
  inbox(): InboxEntry[] {
    return this.entries.map(({ target: _target, ...entry }) => entry);
  }

  /** An entry pressed: its session or conversation comes to the front, and it is read. */
  openEntry(id: string): void {
    const entry = this.entries.find((one) => one.id === id);
    if (!entry) return;
    entry.read = true;
    this.deps.reveal(entry.target);
    this.changed();
  }

  readAll(): void {
    for (const entry of this.entries) entry.read = true;
    this.changed();
  }

  clear(): void {
    this.entries = [];
    this.changed();
  }

  /** One of how a notification sounds, for the user to hear (Settings' Try). */
  tryOut(): void {
    this.show('mozel-try', 'Mozel', 'This is how Mozel tells you');
  }

  private changed(): void {
    this.deps.inbox?.(this.inbox());
  }

  /** Kept in the inbox always; shown as the system's notification where its trigger is on. */
  private tell(target: string, title: string, body: string, kind: InboxEntry['kind']): void {
    this.entries = [{ id: randomUUID(), at: Date.now(), kind, title: title || 'Mozel', body, read: false, target }, ...this.entries].slice(0, INBOX_MAX);
    this.changed();
    const settings = this.deps.settings();
    const on = kind === 'done' ? settings.agentDone : kind === 'asks' ? settings.agentAsks !== false : kind === 'failed' ? settings.agentFailed !== false : NOTIFICATION_FIXED.bell;
    if (on) this.show(target, title, body);
  }

  /**
   * Dock badge: a window's Inbox count (the renderer keeps the list). Every window lists the same conversations, so the
   * badge shows the highest of the counts the open windows told; a window that closes takes its count with it.
   */
  setBadge(windowId: number, count: number | null): void {
    if (count === null) this.badges.delete(windowId);
    else this.badges.set(windowId, count);
    const shown = NOTIFICATION_FIXED.dockBadge ? dockBadge(this.badges.values()) : 0;
    if (shown === this.badgeShown) return;
    this.badgeShown = shown;
    // On macOS this is the Dock's badge, empty at 0.
    app.setBadgeCount(shown);
  }

  private show(sessionId: string, title: string, body: string): void {
    if (!Notification.isSupported()) return;
    this.open.get(sessionId)?.close();
    const sound = this.deps.settings().sound ?? 'default';
    // macOS's own sounds by name; none, a notification that makes no sound.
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
