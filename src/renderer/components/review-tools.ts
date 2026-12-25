// Above a reviewed task's files (components/task-review.ts): the commit to read by itself, the search through the
// changes (its hits listed in place of the files), and how many files were viewed.

import type { Task } from '../../shared/tasks.ts';
import type { DiffHit } from '../../shared/diff-view.ts';
import { keyboardDriven } from '../lib/input.ts';
import { api } from '../lib/api.ts';
import { clear, h } from '../lib/dom.ts';
import type { TaskReview } from './task-review.ts';

/** What the part reads and calls on the review. */
type Host = Pick<TaskReview, 'changes' | 'commits' | 'deps' | 'diff' | 'diffEl' | 'diffRows' | 'draw' | 'drawn' | 'filesEl' | 'loadDiff' | 'row' | 'scope' | 'taskId' | 'turn'>;

export class ReviewTools {
  private readonly host: Host;
  /** Above the files: the commit to read, the search, and how many files were looked at. */
  readonly toolsEl = h('div', { class: 'task-tools' });
  private readonly searchEl = h('input', { class: 'field task-search', type: 'search', placeholder: 'Find in the changes', spellcheck: false, attrs: { 'aria-label': 'Find in what the task changed' } });
  search: { taskId: string; query: string; hits: DiffHit[] | null; more: boolean } | null = null;
  private searchTimer: number | null = null;
  /** A line to bring into sight once its file's diff is drawn (a search hit). */
  found: { path: string; line: number; was: boolean } | null = null;

  constructor(host: Host) {
    this.host = host;
    // The search runs shortly after typing stops, at once on Return; Escape empties it before closing anything.
    this.searchEl.addEventListener('input', () => {
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => this.runSearch(), 250);
    });
    this.searchEl.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        this.runSearch();
      } else if (event.key === 'Escape' && this.searchEl.value !== '') {
        event.preventDefault();
        event.stopPropagation();
        this.searchEl.value = '';
        this.runSearch();
      }
    });
  }

  /** Another task is shown: drop what was being read of the last one. */
  forgetReading(): void {
    this.host.scope = null;
    this.search = null;
    this.found = null;
    this.searchEl.value = '';
  }

  private runSearch(): void {
    const taskId = this.host.taskId;
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    this.searchTimer = null;
    if (!taskId) return;
    const query = this.searchEl.value.trim();
    if (query === '') {
      this.search = null;
      this.host.draw();
      return;
    }
    this.search = { taskId, query, hits: null, more: false };
    this.host.draw();
    void api
      .invoke('task:search', { taskId, query: query.slice(0, 200) })
      .then(({ hits, more }) => {
        if (this.search?.taskId !== taskId || this.search.query !== query) return;
        this.search = { taskId, query, hits, more };
        this.host.draw();
      })
      .catch((error: unknown) => this.host.deps.report(error));
  }

  /** The commit to read by itself, the search, and how many files were viewed. */
  drawTools(): void {
    const { task } = this.host.row!;
    const changes = this.host.changes?.taskId === task.id ? this.host.changes.value : undefined;
    // Its commits are asked for once there are any, and again when the newest is another (one more, one amended); those
    // known stand until the answer. None left: none listed.
    const head = changes?.head;
    if (changes && !head && this.host.commits?.taskId === task.id) this.listed(task.id, null);
    if (task.branch && head && (this.host.commits?.taskId !== task.id || this.host.commits.head !== head)) {
      const taskId = task.id;
      this.host.commits = { taskId, head, list: this.host.commits?.taskId === taskId ? this.host.commits.list : null };
      void api
        .invoke('task:commits', { taskId })
        .then((list) => {
          if (this.host.commits?.taskId !== taskId || this.host.commits.head !== head) return;
          this.listed(taskId, { taskId, head, list });
          this.host.draw();
        })
        .catch(() => undefined);
    }
    const list = this.host.commits?.taskId === task.id ? this.host.commits.list : null;
    const scope = this.host.scope?.taskId === task.id ? this.host.scope.sha : null;
    const files = changes?.files ?? [];
    const seen = files.filter((file) => file.hash !== undefined && task.viewed?.[file.path] === file.hash).length;
    const key = JSON.stringify([task.id, task.repository, this.host.turn !== null, list?.map((one) => [one.sha, one.subject]) ?? null, scope, files.length, seen]);
    if (key === this.host.drawn.tools) return;
    this.host.drawn.tools = key;
    clear(this.toolsEl);
    this.toolsEl.hidden = !task.repository || this.host.turn !== null;
    if (this.toolsEl.hidden) return;
    if (list && list.length > 0) {
      const pick = h(
        'select',
        { class: 'field task-scope-pick', attrs: { 'aria-label': 'Which changes are listed: all of them, or one commit’s' } },
        h('option', { attrs: { value: '' } }, 'All changes'),
        ...list.map((one) => h('option', { attrs: { value: one.sha } }, `${one.sha.slice(0, 7)} ${one.subject}`)),
      );
      pick.value = scope ?? '';
      pick.addEventListener('change', () => {
        this.host.scope = { taskId: task.id, sha: pick.value === '' ? null : pick.value };
        this.host.diff = null;
        this.host.draw();
      });
      this.toolsEl.append(pick);
    }
    this.toolsEl.append(this.searchEl);
    if (scope === null && files.length > 0 && seen > 0) this.toolsEl.append(h('span', { class: 'task-viewed-count' }, `${seen} of ${files.length} viewed`));
  }

  /** The task's commits as they are now; one read by itself that is no longer among them gives way to all of its changes. */
  private listed(taskId: string, commits: TaskReview['commits']): void {
    this.host.commits = commits;
    const sha = this.host.scope?.taskId === taskId ? this.host.scope.sha : null;
    if (sha === null || commits?.list?.some((one) => one.sha === sha)) return;
    this.host.scope = null;
    if (this.host.diff?.sha === sha) this.host.diff = null;
  }

  /** The lines matching the search: where each is, with the words marked. */
  drawHits(task: Task, search: { query: string; hits: DiffHit[] | null; more: boolean }): void {
    if (search.hits === null) {
      this.host.filesEl.append(h('p', { class: 'task-nothing' }, 'Looking…'));
      return;
    }
    const n = search.hits.length;
    this.host.filesEl.append(h('p', { class: 'task-count', attrs: { role: 'status' } }, n === 0 ? `No changed line holds “${search.query}”` : `${search.more ? `The first ${n}` : n} ${n === 1 ? 'line holds' : 'lines hold'} “${search.query}”`));
    const needle = search.query.toLocaleLowerCase();
    for (const hit of search.hits) {
      const at = hit.text.toLocaleLowerCase().indexOf(needle);
      const words = at < 0 ? [hit.text] : [hit.text.slice(0, at), h('mark', {}, hit.text.slice(at, at + search.query.length)), hit.text.slice(at + search.query.length)];
      this.host.filesEl.append(
        h(
          'button',
          { class: `task-hit ${hit.kind}`, type: 'button', title: `${hit.path}, ${hit.kind === 'del' ? 'was line' : 'line'} ${hit.line}`, on: { click: () => this.openHit(task.id, hit) } },
          h('span', { class: 'task-hit-where' }, h('bdi', {}, hit.path), `:${hit.line}${hit.kind === 'del' ? ' (removed)' : hit.kind === 'add' ? ' (added)' : ''}`),
          h('span', { class: 'task-hit-text' }, ...words),
        ),
      );
    }
  }

  /** A pressed hit: its file's change is shown (all of the task's), with the line scrolled into sight and marked. */
  private openHit(taskId: string, hit: DiffHit): void {
    this.found = { path: hit.path, line: hit.line, was: hit.kind === 'del' };
    if (this.host.diff?.taskId === taskId && this.host.diff.path === hit.path && !this.host.diff.sha && this.host.diff.text !== null) {
      this.host.drawn.diff = '';
      this.host.draw();
    } else void this.host.loadDiff(taskId, hit.path, hit.untracked);
  }

  /** Marks a hit's line and scrolls it into sight (at once from the keyboard, smoothly from a press). */
  bringFound(path: string): void {
    const found = this.found;
    if (!found || found.path !== path) return;
    this.found = null;
    const index = this.host.diffRows.findIndex((row) => row.line === found.line && row.was === found.was && row.kind !== 'hunk');
    const el = index < 0 ? null : this.host.diffEl.querySelector<HTMLElement>(`[data-i="${index}"]`);
    if (!el) return;
    for (const one of this.host.diffEl.querySelectorAll<HTMLElement>(`[data-i="${index}"]`)) one.classList.add('found');
    el.scrollIntoView({ block: 'center', behavior: keyboardDriven() ? 'auto' : 'smooth' });
  }
}
