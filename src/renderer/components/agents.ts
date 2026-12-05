// Sessions ("Agents" in the dock): every terminal and agent session Mozel owns. A session keeps
// running when its tab is closed and can be reopened here. Start a new one, the login shell or a
// command typed into it, in a chosen folder. It is a drawer beside the stage: the page stays in use,
// so the list is drawn again only when it changed and keeps the keyboard and every reply that
// is being typed.

import type { PtySessionInfo } from '../../shared/ipc.ts';
import { sessionStatus } from '../../shared/session-status.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { api } from '../lib/api.ts';
import { confirmed } from '../lib/ask.ts';
import { clear, h, icon, relativeTime, shortenPath } from '../lib/dom.ts';
import { emptyPlanet } from '../lib/dots.ts';
import { enter } from '../lib/motion.ts';
import type { Store } from '../store.ts';

export interface AgentsPanelDeps {
  onError: (message: string) => void;
  homeDir: () => string | undefined;
  /** Every live session at once, as tiles on the stage. */
  openWall: () => void;
}

export class AgentsPanel {
  private cwd: string | null = null;
  private readonly listEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private readonly starterGrid: HTMLElement;
  private readonly folderBtn: HTMLButtonElement;
  private readonly commandInput: HTMLInputElement;
  private renaming: string | null = null;
  /** What the list showed when it was last drawn (see `render`). */
  private drawn = '';
  private shown = new Set<string>();
  private fresh: (sessionId: string) => boolean = () => true;
  /** The Changes view for one session's repository, when open. */
  private changes: {
    sessionId: string;
    title: string;
    cwd: string;
    root: string | null;
    files: Array<{ path: string; status: string; untracked: boolean }>;
    /** Filters of the repository's own configuration that were not run to look at it. */
    unfiltered: string[];
    selected: string | null;
    diff: string;
    loading: boolean;
  } | null = null;
  private readonly store: Store;
  private readonly deps: AgentsPanelDeps;

  constructor(root: HTMLElement, store: Store, deps: AgentsPanelDeps) {
    this.store = store;
    this.deps = deps;
    root.classList.add('panel', 'agents');

    this.subEl = h('p', { class: 'sub' }, 'Terminals and AI agents running inside Mozel. A session keeps running when its tab is closed; reopen it from here.');
    // The login shell: a terminal always opens it (a command typed below is typed into it).
    this.starterGrid = h(
      'div',
      { class: 'starter-grid' },
      h(
        'button',
        { class: 'starter-tile', on: { click: () => void this.create('shell') } },
        h('span', { class: 'glyph' }, icon('terminal', 16)),
        h('span', { class: 'text' }, h('span', { class: 'name' }, 'Terminal'), h('span', { class: 'cmd' }, 'login shell')),
      ),
    );
    this.folderBtn = h('button', { class: 'btn folder', title: 'Folder the session starts in', on: { click: () => void this.pickFolder() } });
    // Short enough for the drawer's field (the examples, cut mid-word there, are in the tooltip).
    this.commandInput = h('input', { class: 'field', placeholder: 'Or type a command', title: 'Any command, for example claude --resume or npm run dev', spellcheck: false });
    this.commandInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && this.commandInput.value.trim()) {
        void this.create('custom', this.commandInput.value.trim());
        this.commandInput.value = '';
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.listEl.querySelector<HTMLElement>('.session')?.focus();
      }
    });
    root.addEventListener('keydown', (event) => {
      if (event.key === '/' && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault();
        this.commandInput.focus();
      }
    });
    this.listEl = h('div', { class: 'sessions' });

    root.append(
      h(
        'div',
        { class: 'head' },
        h('h1', {}, 'Sessions'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm ghost wall-open', title: 'Wall: every live session at once, as tiles', on: { click: () => this.deps.openWall() } }, icon('layout', 12), 'Wall'),
      ),
      this.subEl,
      h(
        'section',
        { class: 'starter' },
        h('div', { class: 'starter-head' }, h('h2', {}, 'Start a session'), h('span', { class: 'spacer' }), h('span', { class: 'sub small' }, 'in'), this.folderBtn),
        this.starterGrid,
        h(
          'div',
          { class: 'row' },
          this.commandInput,
          h('button', { class: 'btn primary', on: { click: () => this.runCustom() } }, icon('terminal', 14), 'Run'),
        ),
      ),
      this.listEl,
    );
    this.renderFolder();
  }

  /** The keyboard goes to the session that waits, else the first one, else the command field. */
  focus(): void {
    (this.listEl.querySelector<HTMLElement>('.session.attention') ?? this.listEl.querySelector<HTMLElement>('.session') ?? this.commandInput).focus();
  }

  /**
   * Called on every store change while Sessions is open. The list is drawn again only when
   * what it shows changed: Sessions stays open for minutes while its sessions work, and a card
   * that is rebuilt for nothing would lose the keyboard and what was typed into its reply field.
   */
  render(): void {
    const attention = new Set(this.store.state.attention);
    const key = JSON.stringify([
      this.store.state.sessions.map((s) => [s.id, s.title, s.status, s.exitCode, s.agent, s.attached, s.kind, s.command, s.args, s.cwd, s.ai, attention.has(s.id)]),
      Math.floor(Date.now() / 60_000), // the cards say "3m ago"
    ]);
    if (key === this.drawn) return;
    this.drawn = key;
    this.draw();
  }

  /** Rebuilds the list, keeping the keyboard where it was and every reply that is being typed. */
  private draw(): void {
    const sessions = this.store.state.sessions;
    const attention = new Set(this.store.state.attention);
    const active = document.activeElement instanceof HTMLElement && this.listEl.contains(document.activeElement) ? document.activeElement : null;
    const focusId = active?.closest<HTMLElement>('.session')?.dataset['id'] ?? null;
    const inReply = active instanceof HTMLInputElement && active.classList.contains('reply');
    const drafts = new Map<string, string>();
    for (const input of this.listEl.querySelectorAll<HTMLInputElement>('.session .reply')) {
      const id = input.closest<HTMLElement>('.session')?.dataset['id'];
      if (id && input.value) drafts.set(id, input.value);
    }
    const before = this.shown;
    this.shown = new Set(sessions.map((s) => s.id));
    this.fresh = (id) => !before.has(id);
    clear(this.listEl);
    if (this.changes) {
      this.listEl.appendChild(this.renderChanges(this.changes));
      return;
    }
    // After the cards are in place: drafts back into their fields, the keyboard back on its card.
    queueMicrotask(() => {
      for (const [id, text] of drafts) {
        const input = this.listEl.querySelector<HTMLInputElement>(`.session[data-id="${CSS.escape(id)}"] .reply`);
        if (input) input.value = text;
      }
      if (!focusId) return;
      const card = this.listEl.querySelector<HTMLElement>(`.session[data-id="${CSS.escape(focusId)}"]`);
      (inReply ? (card?.querySelector<HTMLElement>('.reply') ?? card) : card)?.focus({ preventScroll: true });
    });
    if (sessions.length === 0) {
      this.listEl.appendChild(
        h('div', { class: 'empty-list' }, emptyPlanet(), h('div', {}, 'No sessions yet.'), h('div', { class: 'small' }, 'Start one above.')),
      );
      return;
    }
    const groups: Array<[string, string, PtySessionInfo[]]> = [
      ['Waiting for you', 'Went quiet while you were elsewhere', sessions.filter((s) => attention.has(s.id) && s.status !== 'exited')],
      ['Running', '', sessions.filter((s) => !attention.has(s.id) && s.status === 'running')],
      ['Idle', 'At a prompt, nothing happening', sessions.filter((s) => !attention.has(s.id) && s.status === 'idle')],
      ['Ended', '', sessions.filter((s) => s.status === 'exited')],
    ];
    for (const [title, hint, list] of groups) {
      if (list.length === 0) continue;
      this.listEl.appendChild(h('div', { class: 'group-label' }, title, h('span', { class: 'count' }, String(list.length)), hint ? h('span', { class: 'hint' }, hint) : null));
      for (const session of list) this.listEl.appendChild(this.renderSession(session, attention.has(session.id)));
    }
  }

  // ----- starter -----------------------------------------------------------------

  private renderFolder(): void {
    clear(this.folderBtn);
    const label = this.cwd ? shortenPath(this.cwd, this.deps.homeDir()) : 'project folder or home';
    this.folderBtn.append(icon('folder', 13), h('span', {}, label));
    if (this.cwd) {
      this.folderBtn.appendChild(
        h('span', { class: 'clear', title: 'Use the default folder', on: { click: (e) => { e.stopPropagation(); this.cwd = null; this.renderFolder(); } } }, icon('x', 10)),
      );
    }
    this.folderBtn.classList.toggle('set', this.cwd !== null);
  }

  private async pickFolder(): Promise<void> {
    try {
      const { path } = await api.invoke('agent:pick-cwd');
      if (path) {
        this.cwd = path;
        this.renderFolder();
      }
    } catch (err) {
      this.report(err);
    }
  }

  private runCustom(): void {
    const command = this.commandInput.value.trim();
    if (!command) {
      this.commandInput.focus();
      return;
    }
    void this.create('custom', command);
    this.commandInput.value = '';
  }

  // ----- sessions ----------------------------------------------------------------

  private renderSession(session: PtySessionInfo, attention: boolean): HTMLElement {
    const exited = session.status === 'exited';
    const title =
      this.renaming === session.id
        ? this.renameField(session)
        : h('span', { class: 'title', title: 'Double-click to rename', on: { dblclick: () => this.startRename(session.id) } }, session.title);
    const agent = session.agent;
    const { text: statusText, tone: statusClass } = sessionStatus(session, attention);
    const card = h(
      'div',
      {
        class: `session${session.attached ? ' attached' : ''}${attention ? ' attention' : ''}`,
        dataset: { id: session.id },
        tabIndex: 0,
        on: {
          keydown: (event) => {
            if (event.target !== card) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              void (exited ? this.rerun(session) : this.open(session.id));
            } else if (event.key === 'Backspace' || event.key === 'Delete') {
              event.preventDefault();
              if (exited) void this.kill(session.id);
              else {
                // A key on a card may be a stray one: asked beside the card (drawn again while the question is up).
                const here = (): HTMLElement | null => this.listEl.querySelector<HTMLElement>(`.session[data-id="${CSS.escape(session.id)}"]`);
                void confirmed(destroyQuestion({ icon: 'power', title: `Kill “${session.title}”?`, detail: 'The program in it is stopped.', deed: 'Kill Session' }), here).then((yes) => {
                  if (yes) void this.kill(session.id);
                });
              }
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const cards = [...this.listEl.querySelectorAll<HTMLElement>('.session')];
              const index = cards.indexOf(card);
              cards[Math.max(0, Math.min(cards.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
            } else if (event.key === 'F2') {
              event.preventDefault();
              this.startRename(session.id);
            }
          },
        },
      },
      h('span', { class: 'glyph' }, icon(session.kind === 'agent' ? 'bot' : 'terminal', 15)),
      h(
        'div',
        { class: 'main' },
        h('div', { class: 'title-row' }, title, h('span', { class: `status ${statusClass}`, title: agent ? `From Claude Code's hooks · ${relativeTime(agent.at)} ago` : 'From output activity' }, h('span', { class: `dot ${statusClass}` }), statusText)),
        h(
          'div',
          { class: 'meta' },
          h('span', { class: 'cmd', title: session.command }, session.kind === 'agent' ? [session.command, ...session.args].join(' ') : 'shell'),
          h('span', { title: session.cwd }, icon('folder', 11), shortenPath(session.cwd, this.deps.homeDir())),
          h('span', {}, `${relativeTime(session.createdAt)} ago`),
          session.attached ? h('span', { class: 'open-tag' }, 'open in a tab') : null,
        ),
        this.tailEl(session),
        attention || (session.kind === 'agent' && session.status === 'idle') ? this.replyField(session) : null,
      ),
      h(
        'div',
        { class: 'actions' },
        exited
          ? h('button', { class: 'btn sm', on: { click: () => void this.rerun(session) } }, icon('reload', 12), 'Run again')
          : h('button', { class: 'btn sm primary', on: { click: () => void this.open(session.id) } }, 'Open'),
        h('button', { class: 'btn sm ghost', title: 'Changed files in this folder’s git repository (read-only)', on: { click: () => void this.openChanges(session) } }, icon('code', 12), 'Changes'),
        exited
          ? h('button', { class: 'btn sm ghost', on: { click: () => void this.kill(session.id) } }, 'Remove')
          : h('button', { class: 'btn sm ghost', title: 'Stop the process', on: { click: () => void this.kill(session.id) } }, 'Kill'),
      ),
    );
    // Only a card that is new comes in; the others were there.
    if (this.fresh(session.id)) enter(card, 0, 4);
    return card;
  }

  // ----- changes (git) -------------------------------------------------------------

  private async openChanges(session: Pick<PtySessionInfo, 'id' | 'title' | 'cwd'>): Promise<void> {
    this.changes = { sessionId: session.id, title: session.title, cwd: session.cwd, root: null, files: [], unfiltered: [], selected: null, diff: '', loading: true };
    this.draw();
    try {
      const { root, files, unfiltered } = await api.invoke('git:status', { cwd: session.cwd });
      if (!this.changes || this.changes.sessionId !== session.id) return;
      this.changes = { ...this.changes, root, files, unfiltered, loading: false };
      this.draw();
      if (files[0]) await this.selectChange(files[0].path);
    } catch (err) {
      this.changes = null;
      this.report(err);
      this.draw();
    }
  }

  private async selectChange(file: string): Promise<void> {
    const current = this.changes;
    if (!current) return;
    const entry = current.files.find((f) => f.path === file);
    if (!entry) return;
    this.changes = { ...current, selected: file, diff: '', loading: true };
    this.draw();
    try {
      const { diff } = await api.invoke('git:diff', { cwd: current.cwd, path: file, untracked: entry.untracked });
      if (!this.changes || this.changes.sessionId !== current.sessionId) return;
      this.changes = { ...this.changes, diff, loading: false };
    } catch (err) {
      this.report(err);
      if (this.changes) this.changes = { ...this.changes, loading: false };
    }
    this.draw();
  }

  private renderChanges(c: NonNullable<typeof this.changes>): HTMLElement {
    const head = h(
      'div',
      { class: 'changes-head' },
      h('button', { class: 'btn sm ghost', on: { click: () => { this.changes = null; this.draw(); } } }, icon('back', 12), 'Sessions'),
      h('span', { class: 'title' }, `Changes · ${c.title}`),
      h('span', { class: 'spacer' }),
      c.root ? h('span', { class: 'sub small', title: c.root }, shortenPath(c.root, this.deps.homeDir())) : null,
      h('button', { class: 'iconbtn sm', title: 'Refresh', on: { click: () => void this.openChanges({ id: c.sessionId, title: c.title, cwd: c.cwd }) } }, icon('reload', 12)),
    );
    if (!c.loading && !c.root) {
      return h('div', { class: 'changes' }, head, h('div', { class: 'empty-list' }, h('div', {}, 'Not a git repository.'), h('div', { class: 'small' }, shortenPath(c.cwd, this.deps.homeDir()))));
    }
    const files = h('div', { class: 'files' });
    if (!c.loading && c.files.length === 0) files.appendChild(h('div', { class: 'small none' }, 'Clean: nothing changed.'));
    for (const f of c.files) {
      files.appendChild(
        h(
          'button',
          { class: `file${c.selected === f.path ? ' selected' : ''}`, title: f.path, on: { click: () => void this.selectChange(f.path) } },
          h('span', { class: `st st-${f.untracked ? 'untracked' : f.status.trim()[0]?.toLowerCase() ?? 'm'}` }, f.untracked ? 'U' : f.status.trim()[0] ?? 'M'),
          h('span', { class: 'name' }, f.path),
        ),
      );
    }
    const diff = h('pre', { class: 'diff' });
    if (c.loading) diff.textContent = '…';
    else if (!c.selected) diff.textContent = c.files.length ? 'Pick a file.' : '';
    else {
      for (const line of c.diff.split('\n')) {
        const cls = line.startsWith('+++') || line.startsWith('---') ? 'meta' : line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('diff ') || line.startsWith('index ') ? 'meta' : '';
        diff.appendChild(h('span', { class: `ln${cls ? ` ${cls}` : ''}` }, `${line}\n`));
      }
    }
    // Looking runs nothing the repository names. Where that leaves a filter out, a file it rewrites can show as changed: said, not hidden.
    const note =
      c.unfiltered.length > 0
        ? h(
            'div',
            { class: 'small note' },
            `Not run here: ${c.unfiltered.length === 1 ? 'the filter' : 'the filters'} ${c.unfiltered.join(', ')} from this repository’s own configuration. Files ${c.unfiltered.length === 1 ? 'it rewrites' : 'they rewrite'} may show as changed.`,
          )
        : null;
    return h('div', { class: 'changes' }, head, note, h('div', { class: 'changes-body' }, files, diff));
  }

  /** Answer a waiting session from here: the text goes to its terminal, then Enter as a key of its own. */
  private replyField(session: PtySessionInfo): HTMLElement {
    const input = h('input', { class: 'reply', placeholder: `Reply to ${session.title}…`, spellcheck: false });
    input.addEventListener('keydown', (event) => {
      // The Enter that confirms an input-method conversion (Japanese, Chinese, …) is not a send.
      if (event.key !== 'Enter' || event.isComposing) return;
      const text = input.value;
      if (!text.trim()) return;
      event.preventDefault();
      input.value = '';
      void api.invoke('term:reply', { sessionId: session.id, text, ai: false }).catch(this.report);
    });
    input.addEventListener('keydown', (event) => event.stopPropagation(), { capture: false });
    return h('div', { class: 'reply-row' }, icon('forward', 12), input);
  }

  /** The last few output lines; updated in place by `onTail` while the page is open. */
  private tailEl(session: PtySessionInfo): HTMLElement | null {
    const lines = session.tail.length > 0 ? session.tail : session.lastLine ? [session.lastLine] : [];
    if (lines.length === 0) return null;
    const el = h('div', { class: 'last', dataset: { tail: session.id } });
    this.fillTail(el, lines, session.status === 'running');
    return el;
  }

  private fillTail(el: HTMLElement, lines: string[], live: boolean): void {
    clear(el);
    el.classList.toggle('live', live);
    for (const line of lines) el.appendChild(h('div', { class: 'tail-line', title: line }, line));
  }

  /** Streamed from main while the page is open: replace the lines without re-rendering the card. */
  onTail(sessionId: string, tail: string[]): void {
    const card = this.listEl.querySelector<HTMLElement>(`.session[data-id="${CSS.escape(sessionId)}"]`);
    if (!card) return;
    let el = card.querySelector<HTMLElement>('.last[data-tail]');
    if (!el) {
      el = h('div', { class: 'last', dataset: { tail: sessionId } });
      card.querySelector('.main')?.appendChild(el);
    }
    this.fillTail(el, tail, true);
  }

  private renameField(session: PtySessionInfo): HTMLElement {
    const input = h('input', { value: session.title, spellcheck: false });
    const finish = (commit: boolean) => {
      this.renaming = null;
      const title = input.value.trim();
      if (commit && title && title !== session.title) void api.invoke('agent:rename', { sessionId: session.id, title }).catch(this.report);
      else this.draw();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') finish(true);
      if (event.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
    return h('span', { class: 'title' }, input);
  }

  private startRename(sessionId: string): void {
    this.renaming = sessionId;
    this.draw();
  }

  private async create(presetId: string, command?: string): Promise<void> {
    try {
      await api.invoke('agent:create', {
        presetId,
        ...(command ? { command } : {}),
        ...(this.cwd ? { cwd: this.cwd } : {}),
      });
    } catch (err) {
      this.report(err);
    }
  }

  private async rerun(session: PtySessionInfo): Promise<void> {
    try {
      await api.invoke('term:kill', { sessionId: session.id });
      await api.invoke('agent:create', {
        presetId: session.presetId === 'custom' ? 'custom' : session.presetId,
        ...(session.presetId === 'custom' ? { command: [session.command, ...session.args].join(' ') } : {}),
        cwd: session.cwd,
        title: session.title,
      });
    } catch (err) {
      this.report(err);
    }
  }

  private async open(sessionId: string): Promise<void> {
    try {
      await api.invoke('item:create', { kind: 'terminal', sessionId });
    } catch (err) {
      this.report(err);
    }
  }

  private async kill(sessionId: string): Promise<void> {
    try {
      await api.invoke('term:kill', { sessionId });
    } catch (err) {
      this.report(err);
    }
  }

  private readonly report = (err: unknown): void => {
    const message = err instanceof Error ? err.message : String(err);
    this.deps.onError(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  };
}
