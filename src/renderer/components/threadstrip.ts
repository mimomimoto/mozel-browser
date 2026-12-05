// The strip for conversations: when a conversation that is not on the stage asks for permission, asks a question, or
// has answered, a row rises under the stage with what it is and a way to deal with it in place: Allow or Deny for a
// permission, a field to reply to an answer, and a way to the conversation itself. It is the conversation counterpart
// of the terminal sessions' reply strip (components/replybar.ts), and yields to it: one strip at a time.
//
// A request stays until it is dealt with or dismissed (the agent waits on it); an answer leaves by itself after the
// time set for the reply strip in Settings. The mark on the task's row and the Dock's count stay either way.

import type { ThreadSummary } from '../../shared/agent.ts';
import { NOTIFICATION_FIXED, type NotificationSettings } from '../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { composingKey } from '../lib/composing.ts';
import { keyboardDriven } from '../lib/input.ts';
import { taskStateIn, type UiState } from '../store.ts';
import { agentBall, type BallState } from '../lib/pixel-ball.ts';
import { toneOf } from '../lib/team-hue.ts';
import { figureOf } from '../../shared/tasks.ts';
import { plainLines } from '../../shared/notify-words.ts';

export interface ThreadStripDeps {
  settings: () => NotificationSettings;
  /** Is it one of the right sidebar's own rows? A page's, a board's or a widget's conversation is not offered here. */
  listed: (threadId: string) => boolean;
  /** Is the conversation on the stage? Then nothing needs to be offered here. */
  inView: (threadId: string) => boolean;
  /** Brings the conversation's tab to the front. */
  open: (threadId: string) => void;
  /** The strip takes its row under the stage, or gives it back. */
  room: (open: boolean, animate: boolean, height: number) => void;
  /** The name of the agent a preset starts ("Claude Code", "Codex"), or '' when unknown. */
  agentName: (presetId: string) => string;
  /** The terminal sessions' strip is up: this one waits. */
  taken: () => boolean;
  /** A drag is under way: the layout must not move under the pointer. */
  busy: () => boolean;
  report: (error: unknown) => void;
}

const BAR = 44;

/** Not snoozed: a snoozed conversation has no news until it wakes. */
const awake = (thread: ThreadSummary, now = Date.now()): boolean => !(thread.snooze !== null && thread.snooze > now);

export class ThreadStrip {
  readonly el = h('div', { class: 'threadbar', attrs: { role: 'region', 'aria-label': 'A conversation that waits for you', 'aria-live': 'polite' } });
  private readonly deps: ThreadStripDeps;
  /** The conversations to report, oldest first; the first is the one shown. */
  private queue: string[] = [];
  private before = new Map<string, { waiting: number; status: ThreadSummary['status']; ask: string | null }>();
  private shown: string | null = null;
  private drawn = '';
  private leave = 0;
  private last: UiState | null = null;
  private readonly replyEl = h('input', { class: 'reply', type: 'text', placeholder: 'Reply', spellcheck: false, attrs: { 'aria-label': 'Reply to the agent' } });

  constructor(deps: ThreadStripDeps) {
    this.deps = deps;
    this.replyEl.addEventListener('keydown', (event) => {
      if (composingKey(event)) return;
      if (event.key === 'Enter' && this.shown && this.replyEl.value.trim() !== '') {
        event.preventDefault();
        const threadId = this.shown;
        api.invoke('agent:send', { threadId, text: this.replyEl.value }).catch((error: unknown) => this.deps.report(error));
        this.replyEl.value = '';
        this.done(threadId);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (this.shown) this.done(this.shown);
      }
    });
    // While the pointer or focus is in the strip it does not leave by itself.
    this.el.addEventListener('pointerenter', () => window.clearTimeout(this.leave));
    this.el.addEventListener('pointerleave', () => this.arm());
    this.el.addEventListener('focusin', () => window.clearTimeout(this.leave));
    this.el.addEventListener('focusout', () => this.arm());
  }

  /** Tracks the conversations: one out of view that starts asking or has answered is queued; one dealt with leaves. */
  render(state: UiState): void {
    this.last = state;
    const threads = state.threads;
    for (const thread of threads) {
      const was = this.before.get(thread.id);
      const ask = thread.ask?.id ?? null;
      // News: a request that was not there before, or a turn that has just ended (an answer, or why it stopped). Whether
      // the host counts it as read does not matter: T3 Code's own app marks a conversation read the moment it ends while
      // showing it, which would keep the strip from ever rising. The strip is for whoever is not looking at it here.
      const rested = thread.status === 'idle' || thread.status === 'failed';
      const said = thread.lastSaid.trim() !== '' || thread.status === 'failed';
      const news = was !== undefined && ((ask !== null && ask !== was.ask) || (rested && said && (was.status === 'working' || was.status === 'waiting')));
      this.before.set(thread.id, { waiting: thread.waiting, status: thread.status, ask });
      // (A snoozed conversation has no news for anyone until it wakes.)
      if (news && awake(thread) && this.deps.listed(thread.id) && !this.deps.inView(thread.id) && this.deps.settings().replyBar && !this.queue.includes(thread.id)) this.queue.push(thread.id);
    }
    for (const id of [...this.before.keys()]) if (!threads.some((thread) => thread.id === id)) this.before.delete(id);
    // Dealt with (answered or resumed here or in the host's own app, opened here, gone): nothing left to offer.
    this.queue = this.queue.filter((id) => {
      const thread = threads.find((t) => t.id === id);
      return thread !== undefined && awake(thread) && thread.status !== 'working' && thread.status !== 'starting' && !this.deps.inView(id);
    });
    const next = this.deps.taken() ? null : (this.queue[0] ?? null);
    const thread = next ? threads.find((t) => t.id === next) : undefined;
    if (!thread) {
      this.hide();
      return;
    }
    this.draw(thread);
    if (this.shown !== thread.id) {
      this.shown = thread.id;
      this.replyEl.value = '';
      this.show();
    }
  }

  private draw(thread: ThreadSummary): void {
    const ask = thread.ask;
    const failed = thread.status === 'failed';
    // Whose it is, so it is plain which agent answered: its own figure, as its sidebar row draws it, and its agent and
    // project in small text under its title.
    const state = this.last;
    const task = state?.tasks.find((one) => one.threadId === thread.id) ?? null;
    const shape = task && state ? figureOf(task, state.tasks) : { level: 'lead' as const, team: 0, face: 0 };
    const look: BallState = ask ? 'asks' : failed ? 'failed' : task && state && taskStateIn(state, task).bead === 'works' ? 'works' : 'ready';
    const folder = (task?.root ?? thread.cwd).replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
    const whose = [this.deps.agentName(thread.presetId), folder].filter(Boolean).join(' · ');
    // What it said last, as plain text: Markdown marks removed (a link becomes its label), on one line.
    const line = ask ? `${ask.title}${ask.kind === 'permission' && ask.detail && !ask.title.includes(ask.detail) ? ` · ${ask.detail.split('\n')[0]}` : ''}` : failed ? `Stopped${thread.statusText ? ` · ${thread.statusText}` : ''}` : (plainLines(thread.lastSaid).at(-1) ?? '');
    const key = JSON.stringify([thread.id, thread.title, ask, line, thread.statusText, failed, shape, look, whose]);
    if (key === this.drawn) return;
    this.drawn = key;
    const typed = document.activeElement === this.replyEl;
    clear(this.el);
    const answer = (choice: 'allow' | 'deny'): void => {
      if (!ask) return;
      api.invoke('agent:answer', { threadId: thread.id, requestId: ask.id, choice }).catch((error: unknown) => this.deps.report(error));
      this.done(thread.id);
    };
    this.el.append(
      agentBall({ level: shape.level, tone: task && state ? toneOf(state, task) : null, state: look, size: 24, key: task?.id ?? thread.id, toned: true }),
      h(
        'span',
        { class: 'msg' },
        h('span', { class: 'who-block' }, h('span', { class: 'who' }, thread.title), whose ? h('span', { class: 'whose' }, whose) : null),
        h('span', { class: 'line' }, line),
      ),
    );
    if (ask?.kind === 'permission') {
      this.el.append(
        h('button', { class: 'btn sm primary', type: 'button', dataset: { choice: 'allow' }, on: { click: () => answer('allow') } }, 'Allow'),
        h('button', { class: 'btn sm ghost', type: 'button', dataset: { choice: 'deny' }, on: { click: () => answer('deny') } }, 'Deny'),
      );
    } else if (!ask) this.el.append(this.replyEl);
    this.el.append(
      h('button', { class: 'btn sm open-thread', type: 'button', title: 'Show the conversation', on: { click: () => (this.deps.open(thread.id), this.done(thread.id)) } }, 'Open'),
      h('button', { class: 'iconbtn sm dismiss', type: 'button', title: 'Not now', on: { click: () => this.done(thread.id) } }, icon('x', 12)),
    );
    if (typed) this.replyEl.focus({ preventScroll: true });
  }

  private show(): void {
    const animate = !keyboardDriven() && !this.deps.busy();
    this.el.classList.toggle('instant', !animate);
    this.el.classList.add('open');
    this.deps.room(true, animate, BAR);
    this.arm();
  }

  private hide(): void {
    window.clearTimeout(this.leave);
    if (this.shown === null) return;
    this.shown = null;
    this.drawn = '';
    const animate = !keyboardDriven() && !this.deps.busy();
    this.el.classList.toggle('instant', !animate);
    this.el.classList.remove('open');
    // The terminal sessions' strip may have taken the row meanwhile: then the room is its own.
    if (!this.deps.taken()) this.deps.room(false, animate, BAR);
  }

  /** Dealt with from here, or dismissed: the next one, if any, takes its place. */
  private done(threadId: string): void {
    this.queue = this.queue.filter((id) => id !== threadId);
    const next = this.queue[0];
    if (next === undefined || this.deps.taken()) {
      this.hide();
      return;
    }
    // The next one takes the row in place: no leaving and coming back.
    if (this.last) this.render(this.last);
  }

  /** An answer leaves by itself after a while; a request stays until dealt with. */
  private arm(): void {
    window.clearTimeout(this.leave);
    const threadId = this.shown;
    if (!threadId) return;
    const seconds = NOTIFICATION_FIXED.replySeconds;
    this.leave = window.setTimeout(() => {
      if (this.shown !== threadId || this.el.matches(':hover') || this.el.contains(document.activeElement)) return;
      // Still asking: it stays.
      if ((this.before.get(threadId)?.waiting ?? 0) > 0) return;
      this.done(threadId);
    }, Math.max(3, seconds) * 1000);
  }
}
