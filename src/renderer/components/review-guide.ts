// A reviewed task's guide (components/task-review.ts): an agent's path through the changes, in stops; a stop shows its
// file and scrolls to its lines.

import { stopQuote, type GuideExcerpt, type GuideState } from '../../shared/guide.ts';
import { keyboardDriven } from '../lib/input.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import type { TaskReview } from './task-review.ts';

/** Whether a path a guide names and a listed path are one file (an agent may name it from further out). */
const sameFile = (listed: string, named: string): boolean => named === listed || named.endsWith(`/${listed}`);

/** What the part reads and calls on the review. */
type Host = Pick<TaskReview, 'changes' | 'deps' | 'diff' | 'diffEl' | 'diffRows' | 'draw' | 'drawn' | 'loadDiff' | 'row' | 'taskId' | 'turn'>;

export class ReviewGuide {
  private readonly host: Host;
  /** The review guide: an agent's path through the changes, in stops. */
  readonly guideEl = h('section', { class: 'task-guide', hidden: true, attrs: { 'aria-label': 'Review guide' } });
  guide: { taskId: string; state: GuideState | null } | null = null;
  /** The current stop. */
  private guideAt = 0;
  /** Where the diff should scroll once drawn (a stop's first excerpt). */
  private guideTarget: GuideExcerpt | null = null;

  constructor(host: Host) {
    this.host = host;
  }

  // ----- the review guide -----

  askGuide(): void {
    const taskId = this.host.taskId;
    if (!taskId) return;
    if (this.guide?.taskId !== taskId) {
      this.guide = { taskId, state: null };
      this.guideAt = 0;
    }
    void api
      .invoke('guide:state', { taskId })
      .then((state) => {
        if (this.host.taskId !== taskId) return;
        // A new guide starts at its first stop.
        if (this.guide?.state?.guide?.writtenAt !== state.guide?.writtenAt) this.guideAt = 0;
        this.guide = { taskId, state };
        this.host.draw();
      })
      .catch(() => undefined);
  }

  /** The guide's strip: the current stop with its arrows, what it says, where it is, and what can be done from it. */
  drawGuide(): void {
    const task = this.host.row?.task;
    const state = task && this.guide?.taskId === task.id ? this.guide.state : null;
    const key = JSON.stringify([task?.id, state, this.guideAt, this.host.turn !== null]);
    if (key === this.host.drawn.guide) return;
    this.host.drawn.guide = key;
    clear(this.guideEl);
    const add = (...parts: Array<Node | null>): void => {
      for (const part of parts) if (part) this.guideEl.appendChild(part);
    };
    // Hidden over a turn's own changes, and for a task whose agent cannot write a guide and has none.
    this.guideEl.hidden = !task || !state || this.host.turn !== null || (!state.can && !state.guide);
    if (this.guideEl.hidden || !task || !state) return;
    const write = (label: string, title: string): HTMLButtonElement =>
      h('button', { class: 'btn sm ghost task-guide-write', type: 'button', title, disabled: state.running, on: { click: () => void api.invoke('guide:write', { taskId: task.id }).catch((error: unknown) => this.host.deps.report(error)) } }, icon('list', 13), label);
    const guide = state.guide;
    if (!guide) {
      add(
        h(
          'div',
          { class: 'task-guide-bar' },
          state.running ? h('p', { class: 'task-guide-said', attrs: { role: 'status' } }, 'The agent is reading the changes and writing a guide…') : write('Guide', 'The task’s agent reads the changes, read-only, and writes a path through them in stops'),
        ),
        state.error ? h('p', { class: 'task-guide-error', attrs: { role: 'alert' } }, `The guide could not be written: ${state.error}`) : null,
      );
      return;
    }
    const at = Math.min(this.guideAt, guide.stops.length - 1);
    const stop = guide.stops[at]!;
    const go = (to: number): void => {
      this.guideAt = to;
      const next = guide.stops[to]!;
      this.guideTarget = next.excerpts[0] ?? null;
      this.drawGuide();
      this.openGuided();
    };
    const look = stop.attention;
    add(
      h(
        'div',
        { class: 'task-guide-bar' },
        h('button', { class: 'iconbtn sm', type: 'button', title: 'The stop before', disabled: at === 0, on: { click: () => go(at - 1) } }, icon('back', 13)),
        h('span', { class: 'task-guide-count' }, `${at + 1} of ${guide.stops.length}`),
        h('button', { class: 'iconbtn sm', type: 'button', title: 'The next stop', disabled: at === guide.stops.length - 1, on: { click: () => go(at + 1) } }, icon('forward', 13)),
        h('h3', { class: 'task-guide-title' }, stop.title),
        look ? h('span', { class: 'task-guide-look', title: look.note }, `Look closely · ${look.kind}`) : null,
      ),
      state.stale ? h('p', { class: 'task-guide-stale' }, h('span', {}, 'The changes moved on since this guide was written.'), write('Write it again', 'The task’s agent reads the changes as they are now and writes the guide again')) : null,
      state.running ? h('p', { class: 'task-guide-said', attrs: { role: 'status' } }, 'Writing it again…') : null,
      state.error ? h('p', { class: 'task-guide-error', attrs: { role: 'alert' } }, `It could not be written again: ${state.error}`) : null,
      stop.summary.trim() ? h('p', { class: 'task-guide-summary' }, stop.summary) : null,
      look ? h('p', { class: 'task-guide-note look' }, look.note) : null,
      stop.excerpts.length > 0
        ? h(
            'div',
            { class: 'task-guide-places' },
            ...stop.excerpts.map((excerpt) =>
              h(
                'button',
                {
                  class: 'task-guide-place',
                  type: 'button',
                  title: `Show ${excerpt.path}, ${excerpt.side === 'old' ? 'removed ' : ''}lines ${excerpt.start}–${excerpt.end}`,
                  on: {
                    click: () => {
                      this.guideTarget = excerpt;
                      this.openGuided();
                    },
                  },
                },
                h('span', { class: 'path' }, h('bdi', {}, excerpt.path)),
                h('span', { class: 'lines' }, `${excerpt.start}–${excerpt.end}`),
                excerpt.caption ? h('span', { class: 'caption' }, excerpt.caption) : null,
              ),
            ),
          )
        : null,
      ...stop.notes.map((note) => h('p', { class: 'task-guide-note' }, h('strong', {}, note.title), ` ${note.body}`)),
      stop.files.length > 0 ? h('p', { class: 'task-guide-files' }, `Also: ${stop.files.map((file) => (file.note ? `${file.path} (${file.note})` : file.path)).join(', ')}`) : null,
      ...stop.questions.map((question) => h('p', { class: 'task-guide-question' }, question)),
      h(
        'div',
        { class: 'task-guide-foot' },
        task.tabId && task.threadId
          ? h('button', { class: 'btn sm ghost', type: 'button', title: 'Puts this stop, quoted, into the conversation’s field, to ask about it', on: { click: () => this.host.deps.comment(task.tabId!, stopQuote(stop, at, guide.stops.length)) } }, 'Ask about this stop')
          : null,
        state.stale ? null : write('Write again', 'The task’s agent reads the changes and writes the guide again'),
      ),
    );
  }

  /** Shows the current excerpt's file and, once its diff is drawn, scrolls to the excerpt's lines. */
  private openGuided(): void {
    const target = this.guideTarget;
    const task = this.host.row?.task;
    const changes = task && this.host.changes?.taskId === task.id ? this.host.changes.value : null;
    if (!target || !task || !changes) return;
    const file = changes.files.find((entry) => sameFile(entry.path, target.path));
    if (!file) return;
    if (this.host.diff?.taskId === task.id && this.host.diff.path === file.path && this.host.diff.text !== null) this.markGuide();
    else void this.host.loadDiff(task.id, file.path, file.untracked);
  }

  /**
   * Marks the shown file's lines that guide stops cover: lightly for every stop, more for the current one, in the
   * attention colour where it asks for a close look; each stop's first line carries its number. Scrolls to the requested excerpt.
   */
  markGuide(): void {
    const task = this.host.row?.task;
    const guide = task && this.guide?.taskId === task.id ? this.guide.state?.guide : null;
    const path = this.host.diff?.taskId === task?.id ? this.host.diff?.path : null;
    for (const el of this.host.diffEl.querySelectorAll<HTMLElement>('.line.guided')) {
      el.classList.remove('guided', 'now', 'look', 'first');
      delete el.dataset['stop'];
    }
    if (!guide || !path || this.host.turn !== null) return;
    let target: HTMLElement | null = null;
    guide.stops.forEach((stop, index) => {
      for (const excerpt of stop.excerpts) {
        if (!sameFile(path, excerpt.path)) continue;
        let first = true;
        this.host.diffRows.forEach((row, i) => {
          if (row.line === null || row.was !== (excerpt.side === 'old') || row.line < excerpt.start || row.line > excerpt.end) return;
          const el = this.host.diffEl.querySelector<HTMLElement>(`[data-i="${i}"]`);
          if (!el) return;
          el.classList.add('guided');
          if (index === this.guideAt) el.classList.add('now');
          if (stop.attention) el.classList.add('look');
          if (first) {
            el.classList.add('first');
            el.dataset['stop'] = String(index + 1);
            if (excerpt === this.guideTarget) target = el;
            first = false;
          }
        });
      }
    });
    if (target) {
      // Without motion from the keyboard, smoothly from a press.
      (target as HTMLElement).scrollIntoView({ block: 'center', behavior: keyboardDriven() ? 'auto' : 'smooth' });
      this.guideTarget = null;
    }
  }
}
