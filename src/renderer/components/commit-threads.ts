// The team's threads beside a conversation (rows and lanes come from shared/commit-threads.ts through
// 'threads:commits'). One thread per agent and its worktree branch, newest at the top, showing where a thread left its
// parent and where it came back. Lead rows say what was done; a child's commits are beads without words. A press opens
// a row's details under it, and the score shows that commit and lights its turn. Interface words are git's own; a
// commit's message is the agent's. It is the History tab of the Git panel (components/tasks.ts, TaskReview), with no
// entry point of its own: the panel says when it is shown.

import type { CommitThreads, ThreadLane, ThreadRow } from '../../shared/commit-threads.ts';
import { figureOf, type Task } from '../../shared/tasks.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { agentBall } from '../lib/pixel-ball.ts';
import { HUES, hueOfTone, lastToneOf } from '../lib/team-hue.ts';
import { keyboardDriven } from '../lib/input.ts';
import { clockDelay, ORBIT } from '../lib/dots.ts';

const NS = 'http://www.w3.org/2000/svg';
/** The x of a column's thread, from the panel's left edge. */
const COL = (column: number): number => 18 + column * 20;
/** A thread's start and end bend through this many pixels. */
const BEND = 10;
/** Minimum time between two Git reads (a commit happens within a turn, and the turn's changes trigger a read). */
const READ_GAP_MS = 1_500;
/** While open and visible, read again this often: a child's commits happen in its own conversation, not this one. */
const WATCH_MS = 4_000;

export interface CommitPick {
  sha: string;
  at: number;
  threadId: string | null;
  turnId: string | null;
}

export interface CommitThreadsDeps {
  /** A commit was chosen here (null: none): the score scrolls to it and lights its turn; `animate` is false for a key. */
  chose: (pick: CommitPick | null, animate: boolean) => void;
  /** Hovering a commit lights its turn on the score; null clears it. */
  peek: (pick: CommitPick | null) => void;
  /** Opens the changes of one of the team's tasks (its review). */
  review: (threadId: string) => void;
  report: (error: unknown) => void;
}

/** A clock time as the score's ruler writes it. */
function clock(at: number): string {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** A branch name without Mozel's prefix (the same on every thread), for where room is short. */
function shortBranch(branch: string): string {
  return branch.replace(/^[a-z0-9-]+\//, '').replace(/-[0-9a-f]{6}$/, '');
}

/** A subject whose last word is a file name: the file shown as a chip. */
function subjectOf(text: string): HTMLElement {
  const found = /^(.*\s)(\S+\.[A-Za-z]{1,6})$/.exec(text);
  return h('span', { class: 'cvt-main' }, ...(found ? [found[1]!, h('span', { class: 'cvt-chip' }, found[2])] : [text]));
}

export class CommitThreadsPanel {
  readonly el = h('section', { class: 'cvt gp-embedded', attrs: { 'aria-label': 'Commits of this branch' } });
  private readonly headEl = h('div', { class: 'cvt-head' });
  private readonly scrollEl = h('div', { class: 'cvt-scroll' });
  private readonly rowsEl = h('div', { class: 'cvt-rows', attrs: { role: 'list' } });
  private data: CommitThreads | null = null;
  private tasks: readonly Task[] = [];
  private seq = 0;
  private lastRead = 0;
  private readTimer = 0;
  private readSig = '';
  private drawnSig = '';
  private chosen: string | null = null;
  private readonly rowEls = new Map<string, HTMLElement>();
  private threadsSvg: SVGSVGElement | null = null;
  private watch = 0;
  /** The result of the last press on a thread's line (a merge, a base brought in): kept, since the rows are redrawn after it. */
  private readonly said = new Map<string, string>();

  readonly threadId: string;
  private readonly deps: CommitThreadsDeps;
  /** Whether its Git panel tab is shown (the panel says so; its head names the branch). */
  private shown = false;
  /** A commit chosen on the score before the rows were read: selected once they are. */
  private pending: string | null = null;
  private onCount: (commits: number | null) => void = () => undefined;

  constructor(threadId: string, deps: CommitThreadsDeps) {
    this.threadId = threadId;
    this.deps = deps;
    this.scrollEl.append(this.rowsEl);
    this.el.append(this.headEl, this.scrollEl);
    this.rowsEl.addEventListener('mouseleave', () => this.deps.peek(null));
  }

  /** Its tab is shown (Git is read now, and again while it stays shown), or hidden (no more reads). */
  setShown(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    this.watching(on);
  }

  /** How many commits the branch has (null until read), for the panel's tab. */
  counted(listener: (commits: number | null) => void): void {
    this.onCount = listener;
  }

  private watching(open: boolean): void {
    window.clearInterval(this.watch);
    if (!open) return;
    this.read(true);
    this.watch = window.setInterval(() => {
      if (!this.el.isConnected) window.clearInterval(this.watch);
      else if (document.visibilityState === 'visible' && this.el.getClientRects().length > 0) this.read(false);
    }, WATCH_MS);
  }

  /** The store or the conversation changed: Git is read again when something a commit depends on changed. */
  update(tasks: readonly Task[], turnSig: string): void {
    this.tasks = tasks;
    const sig = `${turnSig}|${tasks.map((task) => `${task.id}:${task.phase}:${task.outcome?.how ?? ''}:${task.stackedOn ?? ''}:${task.archivedAt ?? ''}`).join(',')}`;
    if (sig === this.readSig && this.data !== null) return;
    this.readSig = sig;
    this.read(false);
  }

  /** Reads the team's threads, at most once in READ_GAP_MS; the last call wins. */
  private read(now: boolean): void {
    window.clearTimeout(this.readTimer);
    const wait = now ? 0 : Math.max(0, this.lastRead + READ_GAP_MS - Date.now());
    this.readTimer = window.setTimeout(() => {
      this.lastRead = Date.now();
      const seq = ++this.seq;
      api.invoke('threads:commits', { threadId: this.threadId }).then(
        (data) => {
          if (seq !== this.seq) return;
          this.data = data;
          this.draw();
        },
        (error: unknown) => this.deps.report(error),
      );
    }, wait);
  }

  /** A commit chosen elsewhere (on the score): opened here and scrolled into view. */
  choose(sha: string): boolean {
    const key = `commit:${sha}`;
    if (!this.rowEls.has(key)) {
      // Not read yet: selected when the rows arrive (a tab just shown reads at once).
      if (this.data === null) this.pending = sha;
      return false;
    }
    this.select(key, 'score');
    return true;
  }

  private laneOf(taskId: string): ThreadLane | undefined {
    return this.data?.lanes.find((lane) => lane.taskId === taskId);
  }

  private figure(lane: ThreadLane, size: number, state: 'works' | 'still'): HTMLElement {
    const task = this.tasks.find((one) => one.id === lane.taskId);
    const fig = task ? figureOf(task, this.tasks) : { level: lane.depth === 0 ? ('lead' as const) : ('child' as const) };
    return agentBall({ level: fig.level, tone: task ? lastToneOf(task, this.tasks) : null, state, size, key: lane.taskId });
  }

  private draw(): void {
    const data = this.data;
    const sig = JSON.stringify(data);
    if (sig === this.drawnSig) return;
    this.drawnSig = sig;
    this.rowEls.clear();
    this.headEl.replaceChildren();
    this.rowsEl.replaceChildren();
    const leadLane = data?.lanes.find((lane) => lane.depth === 0);
    this.onCount(data && leadLane ? leadLane.count : null);
    if (!data) this.headEl.append(h('span', { class: 'cvt-soft' }, 'Reading…'));
    else if (data.lanes.length === 0) this.headEl.append(h('span', { class: 'gp-history-none' }, 'No commits on this branch yet.'));
    if (!data || data.lanes.length === 0) {
      this.pending = null;
      return;
    }
    const lead = data.lanes.find((lane) => lane.depth === 0)!;
    // The threads in the hue of the lead's mark while it holds one (lib/team-hue.ts), in dark and light mode; else the ink.
    const leadTask = this.tasks.find((task) => task.id === lead.taskId);
    const held = leadTask ? lastToneOf(leadTask, this.tasks) : null;
    const tone = held !== null ? HUES[hueOfTone(held)] : undefined;
    if (tone) {
      this.el.style.setProperty('--cvt-night', tone.night);
      this.el.style.setProperty('--cvt-day', tone.day);
    } else {
      this.el.style.setProperty('--cvt-night', 'var(--fg-muted)');
      this.el.style.setProperty('--cvt-day', 'var(--fg-muted)');
    }
    const columns = Math.max(...data.lanes.map((lane) => lane.column));
    this.el.style.setProperty('--cvt-tx', `${COL(columns) + 22}px`);
    // How many commits the team's branch has, and where it stands against the branch it came from (the Git panel's head
    // names the branch).
    this.headEl.append(
      h('span', { class: 'cvt-soft' }, `${lead.count} ${lead.count === 1 ? 'commit' : 'commits'}${(data.upstream ?? lead.base) ? ` · ${data.upstream ?? lead.base}: ahead ${data.ahead}, behind ${data.behind}` : ''}`),
    );
    for (const row of data.rows) {
      const el = this.rowEl(row, lead);
      if (!el) continue;
      this.rowEls.set(row.key, el);
      this.rowsEl.append(el);
    }
    if (this.chosen && this.rowEls.has(this.chosen)) this.openDetails(this.chosen, false);
    else this.chosen = null;
    const pending = this.pending;
    this.pending = null;
    if (pending && this.rowEls.has(`commit:${pending}`) && this.chosen !== `commit:${pending}`) this.select(`commit:${pending}`, 'score');
    requestAnimationFrame(() => this.drawThreads());
  }

  private rowEl(row: ThreadRow, lead: ThreadLane): HTMLElement | null {
    const lane = this.laneOf(row.taskId);
    if (!lane) return null;
    const isLead = lane.depth === 0;
    const line = h('div', { class: 'cvt-line' });
    const el = h('div', { class: `cvt-row k-${row.kind}${isLead ? ' lead' : ' child'}`, dataset: { key: row.key, lane: lane.taskId }, attrs: { role: 'listitem' } }, line);
    if (row.kind === 'fork' && isLead) {
      el.classList.add('base');
      line.append(h('span', { class: 'cvt-main cvt-soft' }, lane.base ? `from ${lane.base}` : 'where it began'), h('span', { class: 'cvt-time' }, clock(row.at)));
      return el;
    }
    if (row.kind === 'fork') {
      // Where a thread leaves its parent: who, which branch, how many commits, merged or not, and what would conflict.
      el.classList.add('label');
      const said = lane.mergedAt !== null ? `merged ${clock(lane.mergedAt)}` : 'not merged';
      line.append(
        h(
          'span',
          { class: 'cvt-main cvt-stack' },
          h('span', { class: 'cvt-l1' }, this.figure(lane, 14, lane.mergedAt !== null ? 'still' : 'works'), h('span', { class: 'cvt-chip' }, `⑂ ${shortBranch(lane.branch)}`)),
          h('span', { class: `cvt-l2${lane.mergedAt === null ? ' on' : ''}` }, `${lane.count} ${lane.count === 1 ? 'commit' : 'commits'} · ${said}`),
          lane.conflicts.length > 0 ? h('span', { class: 'cvt-chip warn', title: lane.conflicts.join('\n') }, `conflicts with ${shortBranch(lead.branch)} in ${lane.conflicts[0]}${lane.conflicts.length > 1 ? ` and ${lane.conflicts.length - 1} more` : ''}`) : null,
        ),
      );
    } else if (row.kind === 'committing') {
      line.append(h('span', { class: 'cvt-main cvt-busy' }, 'Committing'));
    } else if (row.kind === 'local') {
      const overlap = lane.overlap;
      line.append(
        h(
          'span',
          { class: `cvt-main${overlap.length > 0 ? ' cvt-stack' : ''}` },
          h('span', { class: 'cvt-soft' }, `${row.files.length} changed ${row.files.length === 1 ? 'file' : 'files'}`),
          overlap.length > 0 ? h('span', {}, h('span', { class: 'cvt-chip warn', title: overlap.join('\n') }, `${overlap[0]} · also changed by the Lead`)) : null,
        ),
      );
      if (overlap.length > 0) el.classList.add('tall');
    } else if (isLead) {
      if (row.merged) {
        const from = this.laneOf(row.merged);
        line.append(h('span', { class: 'cvt-main' }, 'Merge branch ', h('span', { class: 'cvt-chip' }, `⑂ ${shortBranch(from?.branch ?? row.subject)}`)));
      } else if (row.byHand) {
        const subject = subjectOf(row.subject);
        subject.prepend(h('span', { class: 'cvt-soft' }, 'You · '));
        line.append(subject);
      } else line.append(subjectOf(row.subject));
      line.append(h('span', { class: 'cvt-time' }, clock(row.at)));
    }
    if (row.kind === 'commit') {
      const pick: CommitPick = { sha: row.sha, at: row.at, threadId: lane.threadId, turnId: row.turnId };
      el.title = `${row.subject}\n${row.sha.slice(0, 7)} · ${clock(row.at)}`;
      el.addEventListener('mouseenter', () => this.deps.peek(pick));
    }
    el.tabIndex = 0;
    el.setAttribute('aria-expanded', 'false');
    el.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('.cvt-detail')) return;
      this.select(row.key, 'pointer');
    });
    el.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && event.target === el) {
        event.preventDefault();
        this.select(row.key, 'key');
      }
    });
    return el;
  }

  /** One row open at a time: pressing it again closes it. */
  private select(key: string, by: 'pointer' | 'key' | 'score'): void {
    const again = this.chosen === key && by !== 'score';
    if (this.chosen) this.closeDetails(this.chosen);
    this.chosen = again ? null : key;
    const row = this.data?.rows.find((one) => one.key === key);
    if (!this.chosen || !row) {
      this.deps.chose(null, false);
      requestAnimationFrame(() => this.drawThreads());
      return;
    }
    this.openDetails(key, true);
    const lane = this.laneOf(row.taskId);
    if (row.kind === 'commit' && by !== 'score') this.deps.chose({ sha: row.sha, at: row.at, threadId: lane?.threadId ?? null, turnId: row.turnId }, by === 'pointer');
    const el = this.rowEls.get(key);
    if (el && by !== 'pointer') el.scrollIntoView({ block: 'nearest', behavior: by === 'score' && !keyboardDriven() ? 'smooth' : 'auto' });
  }

  private closeDetails(key: string): void {
    const el = this.rowEls.get(key);
    if (!el) return;
    el.classList.remove('sel');
    el.setAttribute('aria-expanded', 'false');
    el.querySelector('.cvt-detail')?.remove();
  }

  /** A row's details, opened under it: who, where, what it changed, and where to go from there. */
  private openDetails(key: string, fresh: boolean): void {
    const el = this.rowEls.get(key);
    const row = this.data?.rows.find((one) => one.key === key);
    const lane = row ? this.laneOf(row.taskId) : undefined;
    const lead = this.data?.lanes.find((one) => one.depth === 0);
    if (!el || !row || !lane || !lead) return;
    el.classList.add('sel');
    el.setAttribute('aria-expanded', 'true');
    const detail = h('div', { class: `cvt-detail${fresh && !keyboardDriven() ? ' fresh' : ''}` });
    const who = h('div', { class: 'cvt-who' }, this.figure(lane, 16, lane.mergedAt !== null ? 'still' : 'works'), h('span', { class: 'cvt-name' }, lane.title), h('span', { class: 'cvt-soft' }, lane.depth === 0 ? 'Lead' : lane.depth === 1 ? 'child' : 'child of a child'));
    detail.append(who, h('div', { class: 'cvt-where' }, `⑂ ${lane.branch}${lane.base ? ` · from ${lane.base}` : ''}`));
    const acts = h('div', { class: 'cvt-acts' });
    const status = h('div', { class: 'cvt-said', attrs: { role: 'status' } }, this.said.get(lane.taskId) ?? '');
    const say = (words: string): void => {
      this.said.set(lane.taskId, words);
      status.textContent = words;
    };
    if (lane.threadId) acts.append(h('button', { class: 'cvt-act', type: 'button', on: { click: () => this.deps.review(lane.threadId!) } }, 'Changes'));
    if (row.kind === 'commit') {
      const meta = h('div', { class: 'cvt-meta' }, h('code', {}, row.sha.slice(0, 7)), h('button', { class: 'cvt-copy', type: 'button', title: 'Copy SHA', on: { click: () => void navigator.clipboard.writeText(row.sha).then(() => (status.textContent = 'Copied'), () => undefined) } }, icon('copy', 12)), h('span', {}, clock(row.at)), row.byHand ? h('span', {}, 'by hand') : null);
      const files = h('div', { class: 'cvt-files' });
      detail.append(meta, files);
      if (row.kind === 'commit' && !row.merged && lane.depth > 0) detail.prepend(h('div', { class: 'cvt-subject' }, row.subject));
      void api.invoke('threads:commit', { threadId: this.threadId, sha: row.sha }).then(
        (facts) => {
          if (!files.isConnected) return;
          const added = facts.files.reduce((sum, file) => sum + file.added, 0);
          const removed = facts.files.reduce((sum, file) => sum + file.removed, 0);
          meta.append(h('span', {}, `${facts.files.length} ${facts.files.length === 1 ? 'file' : 'files'}`), h('span', { class: 'cvt-add' }, `+${added}`), h('span', { class: 'cvt-del' }, `−${removed}`));
          for (const file of facts.files.slice(0, 8)) files.append(h('div', {}, h('span', { class: 'cvt-path' }, file.path), h('span', { class: 'cvt-add' }, `+${file.added}`), h('span', { class: 'cvt-del' }, `−${file.removed}`)));
          if (facts.files.length > 8) files.append(h('div', { class: 'cvt-soft' }, `and ${facts.files.length - 8} more`));
          if (facts.body !== '') files.after(h('div', { class: 'cvt-body' }, facts.body));
          requestAnimationFrame(() => this.drawThreads());
        },
        () => undefined,
      );
      if (row.turnId && lane.threadId) acts.append(h('button', { class: 'cvt-act go', type: 'button', on: { click: () => this.deps.chose({ sha: row.sha, at: row.at, threadId: lane.threadId, turnId: row.turnId }, !keyboardDriven()) } }, 'Go to the turn'));
    } else if (row.kind === 'local') {
      detail.append(h('div', { class: 'cvt-files' }, ...row.files.slice(0, 8).map((file) => h('div', {}, h('span', { class: 'cvt-path' }, file)))));
    } else if (row.kind === 'fork' && lane.depth > 0 && lane.mergedAt === null) {
      // A child not merged yet: merge into its lead's branch with a press, one at a time; on a conflict, bring the lead's branch into it.
      const into = this.data?.lanes.find((one) => one.taskId === lane.parentTaskId);
      const act = (label: string, channel: 'task:merge' | 'task:bring-base', primary: boolean): HTMLElement =>
        h(
          'button',
          {
            class: `cvt-act${primary ? ' go' : ''}`,
            type: 'button',
            on: {
              click: () => {
                say('');
                void api.invoke(channel, { taskId: lane.taskId }).then(
                  (result) => {
                    say(result.message);
                    if (result.ok) this.read(true);
                  },
                  (error: unknown) => say(error instanceof Error ? error.message : String(error)),
                );
              },
            },
          },
          label,
        );
      if (into) acts.append(lane.conflicts.length > 0 ? act(`Bring ${shortBranch(into.branch)} in`, 'task:bring-base', true) : act(`Merge into ${shortBranch(into.branch)}`, 'task:merge', true));
    }
    detail.append(acts, status);
    el.append(detail);
  }

  /** Draws the threads over the rows where each row now stands (an open row is taller: they run on beside it). */
  private drawThreads(): void {
    const data = this.data;
    this.threadsSvg?.remove();
    this.threadsSvg = null;
    if (!data || !this.rowsEl.isConnected) return;
    const top = this.rowsEl.getBoundingClientRect().top;
    const yOf = new Map<string, number>();
    for (const [key, el] of this.rowEls) {
      const line = el.querySelector<HTMLElement>('.cvt-line');
      const box = (line ?? el).getBoundingClientRect();
      yOf.set(key, box.top - top + box.height / 2);
    }
    const height = this.rowsEl.scrollHeight;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'cvt-threads');
    svg.setAttribute('width', String(COL(Math.max(...data.lanes.map((lane) => lane.column))) + 12));
    svg.setAttribute('height', String(height));
    svg.setAttribute('aria-hidden', 'true');
    const path = (d: string, cls: string, lane: string): void => {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('class', cls);
      p.dataset['lane'] = lane;
      svg.appendChild(p);
    };
    for (const lane of data.lanes) {
      const x = COL(lane.column);
      const cls = `cvt-thread ${lane.depth === 0 ? 'lead' : 'child'}`;
      const start = yOf.get(`fork:${lane.taskId}`);
      if (start === undefined) continue;
      const own = data.rows.filter((row) => row.taskId === lane.taskId && row.kind !== 'fork').map((row) => yOf.get(row.key)).filter((y): y is number => y !== undefined);
      const parent = data.lanes.find((one) => one.taskId === lane.parentTaskId);
      const px = parent ? COL(parent.column) : x;
      // Out of its parent at its start (below: older), up its column.
      const y0 = parent ? start - BEND / 2 : start;
      if (parent) path(`M${px} ${start + BEND} C${px} ${start} ${x} ${start + BEND / 2} ${x} ${y0}`, cls, lane.taskId);
      if (lane.mergedBy) {
        const ym = yOf.get(`commit:${lane.mergedBy}`);
        if (ym !== undefined) path(`M${x} ${y0} L${x} ${ym + BEND + 2} C${x} ${ym + BEND / 2} ${px} ${ym + BEND} ${px} ${ym}`, cls, lane.taskId);
        continue;
      }
      const tip = own.length > 0 ? Math.min(...own) : y0;
      const local = yOf.get(`local:${lane.taskId}`);
      const lastCommit = data.rows.find((row) => row.taskId === lane.taskId && row.kind === 'commit');
      const lastY = lastCommit ? yOf.get(lastCommit.key) : undefined;
      if (local !== undefined && lastY !== undefined) {
        path(`M${x} ${y0} L${x} ${lastY}`, cls, lane.taskId);
        path(`M${x} ${lastY} L${x} ${tip}`, `${cls} open`, lane.taskId);
      } else path(`M${x} ${y0} L${x} ${tip}`, cls, lane.taskId);
    }
    // The beads: a lead's is square, a child's round; a merge is a ring with its bead inside; a manual commit an empty ring.
    for (const row of data.rows) {
      const lane = this.laneOf(row.taskId);
      const y = yOf.get(row.key);
      if (!lane || y === undefined || row.kind === 'fork') continue;
      const x = COL(lane.column);
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', `cvt-bead ${lane.depth === 0 ? 'lead' : 'child'}${this.chosen === row.key ? ' sel' : ''}`);
      g.dataset['lane'] = lane.taskId;
      const shape = (tag: string, attrs: Record<string, string | number>): void => {
        const s = document.createElementNS(NS, tag);
        for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, String(v));
        g.appendChild(s);
      };
      if (row.kind === 'commit') {
        if (row.byHand) shape('circle', { class: 'hand', cx: x, cy: y, r: 4.3 });
        else if (row.merged) {
          if (lane.depth === 0) shape('rect', { class: 'ring', x: x - 5.5, y: y - 5.5, width: 11, height: 11, rx: 3.2 });
          else shape('circle', { class: 'ring', cx: x, cy: y, r: 5.2 });
          shape('circle', { class: 'dot', cx: x, cy: y, r: 2.2 });
        } else if (lane.depth === 0) shape('rect', { class: 'dot', x: x - 4.5, y: y - 4.5, width: 9, height: 9, rx: 2.6 });
        else shape('circle', { class: 'dot', cx: x, cy: y, r: lane.depth > 1 ? 3.6 : 4.2 });
      } else if (row.kind === 'committing') {
        // Orbit: one lit cell runs round a ring of eight 3 px cells, a step at a time, in the bead's own colour, on the page's
        // clock (a redraw continues where it was).
        const now = performance.now();
        // On a ground of its own, so that the thread stops at the ring and does not run through its cells.
        shape('rect', { class: 'orb-ground', x: x - 5.5, y: y - 5.5, width: 11, height: 11 });
        ORBIT.forEach((cell, k) => shape('rect', { class: `orb${k === 1 ? ' rest' : ''}`, x: x - 5.5 + (cell % 3) * 4, y: y - 5.5 + Math.floor(cell / 3) * 4, width: 3, height: 3, style: `animation-delay: ${clockDelay(960, 0.96 - k * 0.12, now)}` }));
      } else shape('circle', { class: 'open', cx: x, cy: y, r: 4.4 });
      if (this.chosen === row.key) shape('circle', { class: 'selring', cx: x, cy: y, r: 8.5 });
      svg.appendChild(g);
    }
    this.rowsEl.prepend(svg);
    this.threadsSvg = svg;
  }
}
