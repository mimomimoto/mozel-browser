// Comments on lines of a reviewed task's diff (components/task-review.ts): lines picked by a press (more with Shift) or
// with the keyboard, and the comment put into the conversation's field or written on the pull request on the host.

import { lineComment } from '../../shared/tasks.ts';
import { api } from '../lib/api.ts';
import { h } from '../lib/dom.ts';
import type { TaskReview } from './task-review.ts';

/** What the part reads and calls on the review. */
type Host = Pick<TaskReview, 'deps' | 'diff' | 'diffEl' | 'diffRows' | 'pullRequest' | 'row'>;

export class LineComments {
  private readonly host: Host;
  /** The keyboard's line in the diff (an index of diffRows), for a comment chosen without the pointer. */
  cursor: number | null = null;
  /** The lines picked for a comment: from and to, in the review's numbered lines (its diffRows). */
  picked: { from: number; to: number } | null = null;
  /** Under the diff while lines are picked: where, the comment, and the press that puts it in the conversation's field. */
  private readonly commentWhereEl = h('span', { class: 'task-comment-where' });
  private readonly commentFieldEl = h('input', { class: 'field task-comment-field', type: 'text', placeholder: 'What should change here', spellcheck: true, attrs: { 'aria-label': 'Your comment on the lines picked', maxlength: '4000' } });
  readonly commentEl = h('div', { class: 'task-comment', hidden: true });
  /** Writes a comment on the picked lines on the host's pull request (beside the one for the conversation). */
  private readonly hostCommentBtn = h('button', { class: 'btn sm task-comment-host', type: 'button', title: 'Writes the comment on these lines of the pull request on the host; asks first, with the words', hidden: true }, 'Comment on GitHub');

  constructor(host: Host) {
    this.host = host;
    // Comments on diff lines: a press picks, Return or the button puts the comment in the conversation's field.
    this.commentEl.append(this.commentWhereEl, this.commentFieldEl, this.hostCommentBtn, h('button', { class: 'btn sm primary task-comment-conv', type: 'button', title: 'Puts the comment, with the lines, into the conversation’s field, to be sent or changed', on: { click: () => this.placeComment() } }, 'To the Conversation'));
    this.hostCommentBtn.addEventListener('click', () => void this.commentOnHost());
    this.commentFieldEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        this.placeComment();
      } else if (event.key === 'Escape') {
        event.stopPropagation();
        this.picked = null;
        this.drawPicked();
      }
    });
  }

  /** Marks the lines picked for a comment, and shows the comment bar under the diff while there are any. */
  drawPicked(): void {
    const picked = this.picked;
    for (const el of this.host.diffEl.querySelectorAll<HTMLElement>('.line')) {
      const at = Number(el.dataset['i']);
      const on = picked !== null && at >= picked.from && at <= picked.to;
      el.classList.toggle('picked', on);
      el.classList.toggle('cursor', at === this.cursor);
      if (el.getAttribute('role') === 'option') el.setAttribute('aria-selected', String(on));
    }
    if (this.cursor !== null) this.host.diffEl.setAttribute('aria-activedescendant', `task-diff-line-${this.cursor}`);
    else this.host.diffEl.removeAttribute('aria-activedescendant');
    this.commentEl.hidden = picked === null;
    if (!picked) return;
    // On the host too where the task has a pull request; to the conversation where it has one.
    this.hostCommentBtn.hidden = !this.host.row?.task.pull?.number;
    const conv = this.commentEl.querySelector<HTMLElement>('.task-comment-conv');
    if (conv) conv.hidden = !this.host.row?.task.threadId;
    const lines = this.host.diffRows.slice(picked.from, picked.to + 1);
    const numbers = lines.filter((line) => line.line !== null).map((line) => line.line!);
    this.commentWhereEl.textContent = numbers.length === 0 ? 'These lines' : numbers.length === 1 ? `Line ${numbers[0]}` : `Lines ${Math.min(...numbers)}–${Math.max(...numbers)}`;
  }

  /** A press on a diff line picks it (with Shift, the lines up to it as well). */
  pickLine(event: MouseEvent): void {
    const task = this.host.row?.task;
    const el = (event.target as HTMLElement).closest<HTMLElement>('.line');
    if (!(task?.threadId || task?.pull?.number) || !el || el.dataset['i'] === undefined || window.getSelection()?.toString()) return;
    const at = Number(el.dataset['i']);
    if (this.host.diffRows[at]?.line === null) return;
    // The keyboard continues from the pressed line.
    this.cursor = at;
    this.picked = event.shiftKey && this.picked ? { from: Math.min(this.picked.from, at), to: Math.max(this.picked.to, at) } : this.picked?.from === at && this.picked.to === at ? null : { from: at, to: at };
    this.drawPicked();
    if (this.picked) this.commentFieldEl.focus({ preventScroll: true });
  }

  /**
   * The diff by keyboard: arrows (and Home, End) move between numbered lines, with Shift extending the pick; Return or
   * Space picks the line (or keeps the pick) and goes to the comment; Escape clears. The line is kept in sight at once.
   */
  diffKey(event: KeyboardEvent): void {
    const task = this.host.row?.task;
    // Keys in a thread's reply field are text, not navigation.
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if (!(task?.threadId || task?.pull?.number) || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    const numbered = this.host.diffRows.flatMap((line, index) => (line.line !== null ? [index] : []));
    if (numbered.length === 0) return;
    const step = (to: number): void => {
      const from = this.cursor;
      this.cursor = to;
      if (event.shiftKey) {
        const anchor = this.picked ? (this.picked.from === from ? this.picked.to : this.picked.from) : (from ?? to);
        this.picked = { from: Math.min(anchor, to), to: Math.max(anchor, to) };
      }
      this.drawPicked();
      this.host.diffEl.querySelector<HTMLElement>(`[data-i="${to}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    const at = this.cursor === null ? -1 : numbered.indexOf(this.cursor);
    switch (event.key) {
      case 'ArrowDown':
        step(numbered[Math.min(numbered.length - 1, at + 1)]!);
        break;
      case 'ArrowUp':
        step(numbered[at === -1 ? numbered.length - 1 : Math.max(0, at - 1)]!);
        break;
      case 'Home':
        step(numbered[0]!);
        break;
      case 'End':
        step(numbered[numbered.length - 1]!);
        break;
      case 'Enter':
      case ' ': {
        if (this.cursor === null) step(numbered[0]!);
        const cursor = this.cursor!;
        if (!this.picked || cursor < this.picked.from || cursor > this.picked.to) this.picked = { from: cursor, to: cursor };
        this.drawPicked();
        this.commentFieldEl.focus({ preventScroll: true });
        break;
      }
      case 'Escape':
        if (!this.picked) return;
        this.picked = null;
        this.drawPicked();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  /** Puts the comment, with where and the quoted lines, into the task's conversation's field; nothing is sent. */
  private placeComment(): void {
    const task = this.host.row?.task;
    const picked = this.picked;
    const path = this.host.diff?.path;
    const words = this.commentFieldEl.value.trim();
    if (!task?.tabId || !task.threadId || !picked || !path || words === '') return;
    this.host.deps.comment(task.tabId, lineComment(path, this.host.diffRows.slice(picked.from, picked.to + 1), words));
    this.commentFieldEl.value = '';
    this.picked = null;
    this.drawPicked();
  }

  /** Writes the comment on the picked lines on the host's pull request: on the last line's side, from the first line of that side. */
  private async commentOnHost(): Promise<void> {
    const task = this.host.row?.task;
    const picked = this.picked;
    const path = this.host.diff?.path;
    const words = this.commentFieldEl.value.trim();
    if (!task?.pull?.number || !picked || !path || words === '') return;
    const rows = this.host.diffRows.slice(picked.from, picked.to + 1).filter((row) => row.line !== null);
    const last = rows.at(-1);
    if (!last || last.line === null) return;
    const first = rows.find((row) => row.was === last.was)!;
    try {
      const { ok, message } = await api.invoke('task:pull-comment', { taskId: task.id, path, line: last.line, startLine: first.line !== null && first.line < last.line ? first.line : null, side: last.was ? 'LEFT' : 'RIGHT', body: words });
      if (!ok) {
        if (message) this.host.deps.report(message);
        return;
      }
      this.commentFieldEl.value = '';
      this.picked = null;
      this.drawPicked();
      await this.host.pullRequest.readThreads();
    } catch (error) {
      this.host.deps.report(error);
    }
  }
}
