// Tasks: work given to an agent, on a branch and in a worktree of its own. A task has no page of its own: its agent's
// tab, in its project's folder in the sidebar, is the task. It is found, named, moved, split and closed like any tab;
// closing it archives the task.
//
// Two surfaces add what a tab lacks:
//
// - TaskComposer, the desk on the stage: a shelf of recent projects as cards, the field with the agent's chip (the
//   hosts' catalogs, components/start-field.ts) and Start, and one quiet line under it (where and how, Later or
//   again…, From an issue or PR…). Start makes the task and brings its tab to the front. The row for a clone or a new
//   project and the lists that open from the desk are its parts (components/composer-clone.ts, composer-lists.ts).
// - TaskReview, a drawer beside the stage: what the front task changed since it started, and what can be done with it
//   (commit, merge, push, archive). The agent stays on the stage meanwhile: its conversation (components/conversation.ts),
//   or its own screen in a terminal for a program Mozel has no driver for. Opened from a turn, it shows that turn's changes.
//   It is components/task-review.ts, exported from here too.
//
// Both redraw only what changed: fields the user types into (the prompt, the name, a commit message) are made once and
// never taken out of the page.

import { AGENT_ACCESS, type AgentAccess } from '../../shared/agent.ts';
import type { Settings, TaskContext } from '../../shared/ipc.ts';
import type { Task, TaskDraft, TaskIsolation } from '../../shared/tasks.ts';
import { keyboardDriven } from '../lib/input.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon, shortenPath, type IconName } from '../lib/dom.ts';
import { seaGround } from '../lib/sea-ground.ts';
import { AgentChip, StartField } from './start-field.ts';
import { choiceOfPreset, lastWords, presetFor } from '../../shared/start-agent.ts';
import { HOST_INFO, conversationWord, hostOfConversation, type AgentHostId } from '../../shared/agent-hosts.ts';
import { choosableByItself, projectsByHost, sectionFor } from '../../shared/project-sections.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import { projectMarkKey } from '../../shared/project-icons.ts';
import { taskStateIn, type UiState } from '../store.ts';
import { taskIssueFrom, type TaskIssue } from '../../shared/task-issue.ts';
import { withClips, type ClipKind, type ContextClip } from '../../shared/context-clip.ts';
import { pastePeek } from './paste-peek.ts';
import { whenWords } from '../lib/when-words.ts';
import { ComposerClone } from './composer-clone.ts';
import { ComposerLists } from './composer-lists.ts';

export { TaskReview } from './task-review.ts';

// ----- the composer -------------------------------------------------------------------------

interface ComposerDeps {
  report: (message: unknown) => void;
  /** Where the field stood when a task was started by a press: the new conversation's field glides from there. */
  glide: (from: DOMRect) => void;
  homeDir: () => string | undefined;
  /** The desk closes: `escape` when closed by Escape (back to where it was opened from); otherwise a task was made. */
  close: (escape?: boolean) => void;
  /** Saves a setting the bench changes, as Settings would. */
  save: (patch: { notifications?: Settings['notifications'] }) => void;
  /** New Project's card, opened from All projects…; `made` once a host took the project. */
  newProject?: (hostId: AgentHostId | null, made: (made: { root: string; added: AgentHostId[] }) => void) => void;
}

/** How many projects the shelf shows as cards, before All projects…. */
const SHELF_CARDS = 4;

/** The sign of each kind of chip a page or board hands the card (as a conversation's field draws them). */
const CLIP_SIGN: Record<ClipKind, IconName> = { page: 'globe', picture: 'image', selection: 'quote', element: 'inspect', board: 'board', terminal: 'terminal', window: 'monitor' };

export class TaskComposer {
  readonly deps: ComposerDeps;
  readonly promptEl = h('textarea', { class: 'task-prompt', placeholder: 'What should it do?', spellcheck: false, attrs: { rows: '2', 'aria-label': 'What should it do?' } });
  /** What a page or board handed the card: a chip above the words; pressing it opens what it holds. */
  private readonly clipsEl = h('div', { class: 'cv-pics task-clips', hidden: true });
  private clips: ContextClip[] = [];
  private clipOpen = false;
  private readonly whereEl = h('div', { class: 'segmented task-where', attrs: { role: 'radiogroup', 'aria-label': 'Where it works' } });
  private readonly startBtn = h('button', { class: 'btn task-start', type: 'submit' }, 'Start');
  /** Makes the task behind what is in front and keeps the card for the next one. */
  private readonly behindBtn = h('button', { class: 'desk-how-act task-behind', type: 'button', title: 'Start it behind what is in front, and keep this card for the next one' }, icon('layers', 13), h('span', {}, 'Start behind'));
  /** Keeps the words for later in the project's folder; nothing starts. */
  private readonly keepBtn = h('button', { class: 'desk-how-act task-keep', type: 'button', title: 'Keeps it for later in the project’s folder, starting nothing: press its row there to start it' }, icon('tray', 13), h('span', {}, 'Keep for Later'));
  /** The kept-for-later task the card was opened from; once started, it is no longer kept. */
  private fromDraftId: string | null = null;
  /** The issue chosen from the card's list, while its words are in the field: the task's own issue. */
  pickedIssue: TaskIssue | null = null;
  private readonly accessEl = h('select', { class: 'task-preset task-access', attrs: { 'aria-label': 'What it may do without asking' } });
  private readonly planBtn = h('button', { class: 'btn sm ghost task-plan', type: 'button', title: 'Have it plan first and wait for your word before it builds', attrs: { 'aria-pressed': 'false' } }, icon('list', 13), 'Plan first');
  /** When it begins: empty means now; with a time, its first message waits until then (while Mozel is open). */
  private readonly whenEl = h('input', { class: 'task-preset task-when', type: 'datetime-local', title: 'When it begins. Empty: now. The task is made at once, and its first message waits for that time while Mozel is open', attrs: { 'aria-label': 'When it begins (empty: now)' } });
  private plan = false;
  /** Whether the start-time row (Later…) is open. */
  private laterOpen = false;
  /** The open list under the desk: projects, where and how, an issue or PR, a branch, a past session. */
  openPop: 'project' | 'how' | 'pull' | 'branch' | 'past' | null = null;
  /** The ref the next task's worktree starts from, when other than the project's own branch. */
  fromBranch: string | null = null;
  /** The shelf: recent projects as cards, the chosen one lit, then All projects…. */
  private readonly shelfEl = h('div', { class: 'dshelf', attrs: { role: 'radiogroup', 'aria-label': 'The project it works in' } });
  private readonly allBtn = h('button', { class: 'dshelf-card dshelf-all', type: 'button', title: 'Every project of this space, another folder, a clone or a new project', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } }, h('span', {}, 'All projects…'));
  private readonly findEl = h('input', { class: 'desk-find', type: 'text', placeholder: 'Find a project', spellcheck: false, attrs: { 'aria-label': 'Find a project', autocomplete: 'off' } });
  private readonly projectsEl = h('div', { class: 'desk-chips desk-projects', attrs: { role: 'radiogroup', 'aria-label': 'The project the task is for' } });
  private readonly projectsPop = h('div', { class: 'desk-pop desk-projects-pop', hidden: true });
  /** Where it works and what it may do, in one button whose list holds the rest of the choices. */
  private readonly howBtn = h('button', { class: 'desk-quiet-btn desk-how', type: 'button', title: 'Where it works, what it may do without asking, and more ways to start', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } });
  private readonly howPop = h('div', { class: 'desk-pop desk-how-pop', hidden: true });
  private readonly laterBtn = h('button', { class: 'desk-quiet-btn task-later', type: 'button', title: 'When it begins: at a time of your choosing', attrs: { 'aria-expanded': 'false' } }, 'Later…');
  private readonly scheduleEl = h('div', { class: 'task-controls desk-schedule' });
  private readonly hintEl = h('p', { class: 'task-hint', attrs: { 'aria-live': 'polite' } });
  /** For a folder that is not a repository: git init and an empty first commit, so tasks can have worktrees. */
  private readonly repoBtn = h('button', { class: 'btn sm task-start-repo', type: 'button', hidden: true, title: 'git init, and a first commit that holds no file: what the folder holds stays yours to commit' }, 'Make It a Repository');
  /** The agent given the task: the same chip and menu as a quick chat's, from the hosts' catalogs. */
  readonly agentChip: AgentChip;
  /** What the shelf knows of each project folder: repository or not, and its branch (asked once per set of roots). */
  private readonly shelfFacts = new Map<string, { repository: boolean; branch: string | null }>();
  private shelfAsked = '';
  /** A task for no project (⌘T's ask in a new quick chat): it gets a folder made for it. */
  scratch = false;
  private deskDrawn = '';
  /** What the card knows of where the task would be made. */
  context: TaskContext | null = null;
  /** The request for it, under way since the desk opened. */
  private contextReady: Promise<void> = Promise.resolve();
  /** The newest request's number: an older answer arriving later is ignored. */
  private contextAsked = 0;
  /** The folder chosen on the desk, or the one a project's folder opened it for. */
  folder: string | null = null;
  private isolation: TaskIsolation = 'worktree';
  /**
   * The host whose project the task is for: a folder that is a project of both T3 Code and Orca is two choices, and a
   * task begins in the chosen one, on that host's agents. Undefined: not chosen yet (the first applies).
   */
  private projectHost: AgentHostId | null | undefined = undefined;
  /**
   * The host the desk was opened for without a folder, and the request whose answer picks its project. A newer request
   * (a project chosen meanwhile) is the user's, and this one is dropped.
   */
  private forHost: { hostId: AgentHostId; ask: number } | null = null;
  /** The task being made; its tab is waited for. */
  private pending: string | null = null;
  /** Whether the task being made has shown up in the list (if it then disappears, it is let go). */
  private seen = false;
  private last: UiState | null = null;
  failure = '';
  /** The task being made starts behind what is in front, and the card stays. */
  private behind = false;
  /** When the task being made begins, if not now. */
  private later: number | null = null;
  /** What the card says after a start that kept it (behind, at a time, a rule). */
  private note = '';
  /** A task this one stands on top of (from a prompt link), asked again each time the desk opens. */
  private onTop: { id: string; title: string } | null = null;
  /** Whether the last start's choices were applied to the card since it opened. */
  private applied = false;
  /** What the user changed on the card since it opened; the last start's choices do not override it. */
  private readonly touched = new Set<'agent' | 'isolation' | 'access' | 'plan'>();
  private drawn = '';

  /** Its parts: the row above the field for a project not here yet, and the lists that open from the desk. */
  private readonly cloneRow: ComposerClone;
  private readonly lists: ComposerLists;

  constructor(root: HTMLElement, deps: ComposerDeps) {
    this.deps = deps;
    this.cloneRow = new ComposerClone(this);
    this.lists = new ComposerLists(this);
    root.classList.add('task-new');
    this.agentChip = new AgentChip({
      choice: null,
      keptFor: 'Kept for your next agent',
      onChoose: () => {
        this.touched.add('agent');
        this.failure = '';
        this.draw();
      },
    });
    // The sea behind the desk: horizon at 86 %, a small planet, calm water around the shelf, the field and the line under
    // it. The horizon stays below the last of its words (a notice, the clone row), measured in the desk's own box.
    const words = (): HTMLElement[] => [...root.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.offsetParent !== null && child.getClientRects().length > 0);
    seaGround(
      root,
      () => {
        const top = root.getBoundingClientRect().top - root.scrollTop;
        let bottom = 0;
        for (const child of words()) bottom = Math.max(bottom, child.getBoundingClientRect().bottom - top);
        return bottom;
      },
      () => {
        const pane = root.getBoundingClientRect();
        const shown = words();
        // The new chat's sea (horizon 80 %, planet 7 % of its pane), in the desk's box, which is that pane's: the sea stands at
        // the same place and size on both screens.
        const horizon = 0.8;
        const radius = 0.07;
        if (pane.width < 40 || pane.height < 40 || shown.length === 0) return { horizon, radius };
        const box = shown.map((one) => one.getBoundingClientRect());
        const x = (v: number): number => (v - pane.left) / pane.width;
        const y = (v: number): number => (v - pane.top) / pane.height;
        return {
          horizon,
          radius,
          calm: [[x(Math.min(...box.map((one) => one.left))) - 0.03, y(Math.min(...box.map((one) => one.top))) - 0.07, x(Math.max(...box.map((one) => one.right))) + 0.03, y(Math.max(...box.map((one) => one.bottom))) + 0.12]],
        };
      },
    );
    const form = h('form', { class: 'task-composer', on: { submit: (event) => (event.preventDefault(), void this.start()) } }, this.clipsEl, this.promptEl);
    // The field's foot: the agent chip and Start.
    new StartField({ surface: form, chip: this.agentChip, action: this.startBtn });
    // Where and how: its list holds where it works, the branch, access, plan, and the other ways to start (a past session,
    // behind what is in front, kept for later).
    this.howPop.append(
      h('div', { class: 'desk-how-row' }, this.whereEl),
      h('div', { class: 'desk-how-row' }, this.accessEl, this.planBtn),
      h('div', { class: 'desk-how-acts' }, this.lists.branchBtn, this.lists.pastBtn, this.behindBtn, this.keepBtn),
    );
    const quiet = h(
      'div',
      { class: 'desk-quiet' },
      h('span', { class: 'desk-anchor' }, this.howBtn, this.howPop, this.lists.branchesPop, this.lists.pastPop),
      this.laterBtn,
      h('span', { class: 'desk-anchor' }, this.lists.pullBtn, this.lists.pullsPop),
    );
    this.howBtn.addEventListener('click', () => this.togglePop('how'));
    this.lists.branchBtn.addEventListener('click', () => this.togglePop('branch'));
    this.lists.pullBtn.addEventListener('click', () => this.togglePop('pull'));
    this.lists.pastBtn.addEventListener('click', () => this.togglePop('past'));
    this.allBtn.addEventListener('click', () => this.togglePop('project'));
    this.findEl.addEventListener('input', () => this.drawDesk(true));
    this.findEl.addEventListener('keydown', (event) => {
      // ↓ from the search goes into the list; Return takes the first project found.
      if (event.key === 'ArrowDown' || (event.key === 'Enter' && !event.isComposing)) {
        event.preventDefault();
        const first = this.projectsEl.querySelector<HTMLElement>('.desk-project:not([disabled])') ?? this.projectsEl.querySelector<HTMLElement>('button:not([disabled])');
        if (event.key === 'Enter') first?.click();
        else first?.focus({ preventScroll: true });
      }
    });
    this.shelfEl.addEventListener('keydown', (event) => this.shelfKey(event));
    this.scheduleEl.append(this.whenEl);
    this.laterBtn.addEventListener('click', () => {
      this.laterOpen = !this.laterOpen;
      this.draw(true);
      if (this.laterOpen) this.whenEl.focus({ preventScroll: true });
    });
    this.whenEl.addEventListener('input', () => this.draw());
    for (const entry of AGENT_ACCESS) this.accessEl.appendChild(h('option', { title: entry.says, attrs: { value: entry.id } }, entry.name));
    this.planBtn.addEventListener('click', () => {
      this.plan = !this.plan;
      this.touched.add('plan');
      this.draw();
    });
    this.accessEl.addEventListener('change', () => {
      this.touched.add('access');
      this.draw();
    });
    this.behindBtn.addEventListener('click', () => {
      this.closePop();
      void this.start(true);
    });
    this.keepBtn.addEventListener('click', () => {
      this.closePop();
      void this.keepForLater();
    });
    this.projectsPop.append(this.findEl, this.projectsEl, this.lists.foundEl);
    root.append(h('div', { class: 'desk-anchor desk-shelf-wrap' }, this.shelfEl, this.projectsPop), this.cloneRow.cloneEl, form, quiet, this.scheduleEl, this.hintEl, this.repoBtn);
    this.repoBtn.addEventListener('click', () => void this.startRepo());
    // An open list closes on Escape whatever has the keyboard (a press inside may have redrawn the focused row), and only
    // the list: caught before the app's handler, which closes a covering page on any Escape.
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || event.isComposing || this.openPop === null || root.offsetParent === null) return;
        event.preventDefault();
        event.stopPropagation();
        const { pick } = this.popOf(this.openPop);
        this.closePop();
        pick.focus({ preventScroll: true });
      },
      true,
    );
    // A list closes when a press lands elsewhere.
    root.addEventListener(
      'pointerdown',
      (event) => {
        if (this.openPop === null || !(event.target instanceof Node)) return;
        const { pop, pick } = this.popOf(this.openPop);
        if (!pop.contains(event.target) && !pick.contains(event.target)) this.closePop();
      },
      true,
    );
    // ⌘↩ (or ⌃↩) starts the task, with ⌥ behind what is in front; a plain Enter adds a line. Escape closes the page.
    this.promptEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
        event.preventDefault();
        void this.start(event.altKey);
      }
    });
    this.promptEl.addEventListener('input', () => {
      this.failure = '';
      this.note = '';
      this.draw();
    });
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        event.preventDefault();
        // The desk decides where Escape goes; the page's own Escape must not close it.
        event.stopPropagation();
        this.deps.close(true);
      }
    });
  }

  /**
   * The page has just opened: for `folder` when a project's folder asked (in `hostId`'s section: that host's project),
   * else for where the user is. A host without a folder (the + of a host's Agents in the right sidebar) opens on that
   * host's agents, in its project where the user is, else its project last at work.
   */
  opened(folder?: string, hostId?: AgentHostId): void {
    this.forHost = null;
    if (folder) {
      this.folder = folder;
      this.projectHost = hostId;
    } else if (hostId) {
      this.folder = null;
      this.projectHost = hostId;
      this.forHost = { hostId, ask: this.contextAsked + 1 };
    }
    this.failure = '';
    this.note = '';
    // A task on top of another is asked again each time (its draft says so after this).
    this.onTop = null;
    this.applied = false;
    this.touched.clear();
    // Where the task is for is asked each time the desk opens: where the user is now, not the last choice.
    this.scratch = false;
    // Folded parts fold again: a new task begins plain.
    this.laterOpen = false;
    this.openPop = null;
    this.lists.pullsAnswer = null;
    this.fromBranch = null;
    this.lists.branchesAnswer = null;
    this.findEl.value = '';
    this.agentChip.close(false);
    // Reread what the hosts offer: one may have been turned on or paired since the desk was last open.
    void this.agentChip.refresh();
    this.contextReady = this.refreshContext();
  }

  /** The projects the desk lists, in list order: folders with a root, not quick chats'. */
  private projectRoots(): string[] {
    const state = this.last;
    const space = state?.snapshot?.spaces.find((candidate) => candidate.id === state.snapshot?.activeSpaceId);
    const roots: string[] = [];
    for (const group of space?.groups ?? []) if (group.root !== null && group.root !== this.context?.scratch && group.name !== 'Quick chats' && !roots.includes(group.root)) roots.push(group.root);
    return roots;
  }

  /**
   * Whether the next task is for no project: chosen so on the desk, or the front tab is itself such a task (the next one
   * still gets its own folder, never the one the others stand in).
   */
  withoutProject(): boolean {
    return this.scratch || (this.context?.folder != null && this.context.folder === this.context.scratch);
  }

  /** Settings changed: the desk is drawn again where what it shows changed meanwhile (it keeps no setting of its own). */
  setSettings(_settings: Settings): void {
    this.drawDesk();
  }

  focus(): void {
    this.promptEl.focus({ preventScroll: true });
  }

  /**
   * ⌘T's "Ask in a new Quick Chat": a task for no project, started at once with the words as its first message, on the
   * agent the desk would choose (once the context requested at opening has arrived).
   */
  async ask(words: string): Promise<void> {
    await this.contextReady;
    this.scratch = true;
    this.failure = '';
    this.promptEl.value = words;
    this.promptEl.dispatchEvent(new Event('input'));
    this.draw(true);
    await this.start();
  }

  /**
   * What a page or board hands the card when its space has no conversation: one chip above the field saying what and
   * from where, the field left for the user's words. It is sent with them, as a block after them.
   */
  withClip(clip: ContextClip): void {
    this.clips = [clip];
    this.clipOpen = false;
    this.drawClips();
    this.draw();
    this.promptEl.focus({ preventScroll: true });
  }

  /** The prompt as sent: the words, then the chips' blocks. */
  private prompt(): string {
    return withClips(this.promptEl.value.trim(), this.clips).trim();
  }

  private drawClips(): void {
    clear(this.clipsEl);
    this.clipsEl.hidden = this.clips.length === 0;
    const boxes: HTMLElement[] = [];
    this.clips.forEach((clip, index) => {
      const peek = pastePeek(clip.text, {
        open: this.clipOpen,
        label: clip.label,
        region: `What it holds: ${clip.label}`,
        wordsClass: 'cv-paste-words',
        keepKeyboard: true,
        toggled: (open) => void (this.clipOpen = open),
      });
      boxes.push(peek.box);
      const drop = (): void => {
        this.clips.splice(index, 1);
        this.clipOpen = false;
        this.drawClips();
        this.draw();
        this.promptEl.focus({ preventScroll: true });
      };
      this.clipsEl.append(
        h(
          'span',
          { class: 'cv-paste cv-clip', dataset: { clip: clip.kind } },
          icon(CLIP_SIGN[clip.kind], 12),
          peek.words,
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Take it out', attrs: { 'aria-label': `Take it out: ${clip.label}` }, on: { click: drop } }, icon('x', 11)),
        ),
      );
    });
    this.clipsEl.append(...boxes);
  }

  /** Words typed into the home field, carried to the desk (the field's chevron) to continue. */
  withWords(words: string): void {
    // Words of their own: drop an earlier chip (a page's comes after them, `withClip`).
    if (this.clips.length > 0) {
      this.clips = [];
      this.drawClips();
    }
    this.promptEl.value = words;
    this.promptEl.dispatchEvent(new Event('input'));
    this.promptEl.focus({ preventScroll: true });
  }

  /** Follows the task being made: it has its tab (the page's part is done), or could not be made (says why, keeps the words). */
  render(state: UiState): void {
    this.last = state;
    this.drawDesk();
    if (this.pending === null) return;
    const task = state.tasks.find((candidate) => candidate.id === this.pending);
    if (!task) {
      if (this.seen) {
        this.pending = null;
        this.draw();
      }
      return;
    }
    this.seen = true;
    if (task.phase === 'preparing') return;
    const made = task.phase === 'ready';
    if (!made) {
      this.failure = task.error ?? 'It could not be made.';
      // A task that was never made has no tab: archive it here.
      api.invoke('task:archive', { taskId: task.id }).catch(() => undefined);
    }
    this.pending = null;
    if (made && this.behind) {
      // Started behind: the card stays for the next one, with the words selected, to write over or give to another agent or model.
      this.note =
        this.later !== null
          ? `“${task.title}” is made, and begins at ${whenWords(this.later)} while Mozel is open. Its first message waits above its field until then.`
          : `“${task.title}” is at work behind. Write the next task over these words, or give the same words to another agent.`;
      this.whenEl.value = '';
      this.promptEl.focus({ preventScroll: true });
      this.promptEl.select();
    } else if (made) {
      this.promptEl.value = '';
      this.clips = [];
      this.drawClips();
      this.deps.close();
    }
    this.draw();
  }

  async refreshContext(): Promise<void> {
    // Asked again before the last answer came (the desk opens and a project chip is pressed at once): only the newest
    // answer counts, or the older one would undo the choice.
    const asked = (this.contextAsked += 1);
    try {
      const context = await api.invoke('task:context', this.folder ? { cwd: this.folder } : {});
      if (asked !== this.contextAsked) return;
      // Opened for a host: its project where the user is, else its project last at work.
      const forHost = this.forHost !== null && this.forHost.ask === asked ? this.forHost.hostId : null;
      if (forHost !== null) {
        this.forHost = null;
        const own = this.spaceProjects().filter((one) => one.hostId === forHost);
        // (Opened from that host's +, any of its projects will do; one it may choose by itself comes first.)
        const latest = [...own].sort((a, b) => b.at - a.at);
        const pick = own.find((one) => one.root === context.folder) ?? latest.find((one) => choosableByItself(one.root, context.scratch)) ?? latest[0];
        if (pick && pick.root !== context.folder) {
          this.folder = pick.root;
          return this.refreshContext();
        }
        if (pick) this.folder = pick.root;
      }
      // The desk always works in a project: a quick chat in front gives no folder, so it takes the project last at work
      // (keeping one already chosen), among those it may choose by itself (`choosableByItself`); only with none, the list's first.
      if (!this.folder && context.folder != null && (!this.projectRoots().includes(context.folder) || !choosableByItself(context.folder, context.scratch))) {
        const listed = this.folderProjects().filter((one) => one.root !== context.scratch);
        const first = [...listed].filter((one) => choosableByItself(one.root, context.scratch)).sort((a, b) => b.at - a.at)[0]?.root ?? (context.folder !== null && this.projectRoots().includes(context.folder) ? context.folder : this.projectRoots()[0]);
        if (first) {
          this.folder = first;
          return this.refreshContext();
        }
        // No project at all: the front folder (a terminal at home) is not one either. The desk asks for a folder rather than
        // set an agent to work in a guessed one (such as the home folder, not a Git repository).
        this.context = { ...context, folder: null, repository: false, branch: null, canIsolate: false };
      } else this.context = context;
    } catch (error) {
      if (asked !== this.contextAsked) return;
      this.deps.report(error);
    }
    // The card starts with the last task's choices, once when it opens (later choices are the user's).
    const last = this.context?.last;
    if (last && !this.applied) {
      this.applied = true;
      // Its agent: the one chosen on the chip last time; with none kept, the host's default.
      if (!this.touched.has('agent')) {
        this.limitAgents();
        this.agentChip.set(last.agent ?? null);
      }
      if (!this.touched.has('isolation')) this.isolation = last.isolation;
      if (last.access && !this.touched.has('access')) this.accessEl.value = last.access;
      if (!this.touched.has('plan')) this.plan = last.plan;
    }
    this.draw(true);
  }

  /** From an issue in the project's Open issues: its words in the field, as the card's own pick puts them. */
  fromIssue(issue: { number: number; name?: string; title: string; body: string; url: string }): void {
    const name = issue.name ?? `#${issue.number}`;
    const body = issue.body.trim();
    this.promptEl.value = `Issue ${name}: ${issue.title}\n${issue.url}${body ? `\n\n${body}` : ''}\n\n`;
    this.pickedIssue = taskIssueFrom({ name, title: issue.title, url: issue.url });
    this.draw(true);
    this.promptEl.focus({ preventScroll: true });
    this.promptEl.setSelectionRange(this.promptEl.value.length, this.promptEl.value.length);
  }

  draft(link: { prompt: string; presetId: string | null; model: string | null; hidden: boolean; repo: string | null; repoFound: boolean; onTop?: { id: string; title: string } | null }): void {
    this.promptEl.value = link.prompt;
    this.onTop = link.onTop ?? null;
    // Its agent and model as the chip's choice, once the desk knows the presets the link names.
    if (link.presetId || link.model) {
      this.touched.add('agent');
      void this.contextReady.then(() => {
        const choice = choiceOfPreset(this.context?.presets ?? [], link.presetId, link.model);
        if (choice) this.agentChip.set(choice);
        this.draw(true);
      });
    }
    this.note = this.onTop ? `On top of “${this.onTop.title}”: its branch begins from that task’s as it stands, and its pull request goes onto it.` : [
      'From a prompt link: read it before you start it. Nothing runs until you do.',
      link.hidden ? 'It held characters you cannot see; they were taken out (they can hide instructions).' : '',
      link.repo && !link.repoFound ? `No open project is ${link.repo}: it is for the one you are in.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    this.draw(true);
    this.promptEl.focus({ preventScroll: true });
  }

  /** A kept-for-later task pressed in its project's folder: its words and agent in the card, to start or change first. */
  fromDraft(draft: TaskDraft): void {
    this.promptEl.value = draft.prompt;
    this.touched.add('agent');
    void this.contextReady.then(() => {
      const choice = choiceOfPreset(this.context?.presets ?? [], draft.presetId, null);
      if (choice) this.agentChip.set(choice);
      this.draw(true);
    });
    this.fromDraftId = draft.id;
    this.note = `Kept for later ${whenWords(draft.createdAt)}: start it, or change it first. Started, it leaves the project’s folder as a draft.`;
    this.draw(true);
    this.promptEl.focus({ preventScroll: true });
  }

  /** Later: keeps the words, agent and project as a row in the project's folder; nothing starts. */
  private async keepForLater(): Promise<void> {
    const folder = this.context?.folder ?? null;
    const words = this.prompt();
    const presetId = presetFor(this.context?.presets ?? [], this.agentChip.value);
    if (!folder || words === '') return;
    try {
      await api.invoke('draft:add', { prompt: words, presetId, folder });
      // The draft it was opened from is replaced by this one.
      if (this.fromDraftId) await api.invoke('draft:remove', { id: this.fromDraftId });
      this.fromDraftId = null;
      const project = folder.split('/').filter(Boolean).pop() ?? folder;
      this.note = `Kept for later in ${project}: it stands in the project’s folder, not started, until you press it.`;
      this.promptEl.value = '';
      this.clips = [];
      this.drawClips();
      this.failure = '';
    } catch (error) {
      this.failure = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
    }
    this.draw();
    this.promptEl.focus({ preventScroll: true });
  }

  /** Makes this task's folder a repository (an empty first commit), so it can have worktrees and a review. */
  private async startRepo(): Promise<void> {
    const folder = this.context?.folder;
    if (!folder) return;
    try {
      await api.invoke('project:start-repo', { folder });
      await this.refreshContext();
    } catch (error) {
      this.failure = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      this.draw(true);
    }
  }

  private async pickFolder(): Promise<void> {
    try {
      const { path: chosen } = await api.invoke('agent:pick-cwd');
      if (!chosen) return;
      this.scratch = false;
      this.folder = chosen;
      this.failure = '';
      await this.refreshContext();
    } catch (error) {
      this.deps.report(error);
    }
  }

  /** Whether the start time applies: the Later… row is open. */
  private get scheduling(): boolean {
    return this.laterOpen;
  }

  draw(force = false): void {
    const context = this.context;
    const scratch = this.withoutProject();
    const canIsolate = context?.canIsolate === true && !scratch && this.hostMakesWorktrees();
    const isolation: TaskIsolation = canIsolate ? (this.fromBranch !== null ? 'worktree' : this.isolation) : 'local';
    const busy = this.pending !== null;
    // A task that begins at a time needs words, and is always made behind what is in front.
    const later = this.laterAt();
    this.whenEl.hidden = !this.laterOpen;
    this.scheduleEl.hidden = !this.laterOpen;
    this.laterBtn.setAttribute('aria-expanded', String(this.laterOpen));
    this.laterBtn.classList.toggle('on', this.laterOpen);
    this.startBtn.disabled = busy || (context?.folder == null && !scratch) || (later !== null && this.prompt() === '');
    this.startBtn.textContent = busy ? 'Starting…' : later !== null ? `Start at ${whenWords(later)}` : 'Start';
    this.behindBtn.disabled = this.startBtn.disabled;
    this.behindBtn.hidden = later !== null;
    this.keepBtn.disabled = busy || context?.folder == null || this.prompt() === '' || this.scheduling;
    // The hint under the line: what went wrong, what was done, or what is missing. Where and how is the button's label,
    // and the project's state is on its card.
    this.hintEl.textContent =
      this.failure !== ''
        ? this.failure
        : this.note !== ''
          ? this.note
          : context !== null && context.folder === null && !scratch
            ? 'Choose the folder this task is for.'
            : '';
    this.hintEl.classList.toggle('bad', this.failure !== '');
    this.hintEl.hidden = this.hintEl.textContent === '';
    this.repoBtn.hidden = busy || scratch || context === null || context.folder === null || context.repository;
    // The one button for where and how, e.g. "Own worktree from main · Ask first".
    const access = AGENT_ACCESS.find((entry) => entry.id === this.accessEl.value)?.name ?? AGENT_ACCESS[0]!.name;
    const where = scratch ? 'In a folder of its own' : context?.folder == null ? '' : !context.repository ? 'In the folder' : !canIsolate ? 'In the project' : isolation === 'worktree' ? `Own worktree from ${this.fromBranch ?? context.branch ?? 'HEAD'}` : `In the project${context.branch ? `, on ${context.branch}` : ''}`;
    clear(this.howBtn);
    this.howBtn.append(h('span', { class: 'desk-how-words' }, [where, access, this.plan ? 'Plan first' : ''].filter(Boolean).join(' · ')), icon('chevron', 12));
    this.howBtn.disabled = busy;
    this.planBtn.classList.toggle('on', this.plan);
    this.planBtn.setAttribute('aria-pressed', String(this.plan));
    const key = JSON.stringify([context?.folder, context?.branch, context?.repository, canIsolate, this.chosenHost(), isolation, busy, this.plan]);
    if (!force && key === this.drawn) {
      this.drawDesk();
      return;
    }
    this.drawn = key;
    clear(this.whereEl);
    const option = (value: TaskIsolation, label: string, title: string): HTMLElement =>
      h(
        'button',
        {
          class: `seg${isolation === value ? ' on' : ''}`,
          type: 'button',
          title,
          disabled: busy || (value === 'worktree' && !canIsolate),
          attrs: { role: 'radio', 'aria-checked': String(isolation === value) },
          on: {
            click: () => {
              this.isolation = value;
              this.touched.add('isolation');
              this.draw();
              this.whereEl.querySelector<HTMLElement>('.seg.on')?.focus({ preventScroll: true });
            },
          },
        },
        label,
      );
    // A host that makes no worktree for a chat (Orca) says so in its own words where the choice is refused.
    const noTrees = this.hostMakesWorktrees() ? null : this.chosenHost();
    const treeTitle = noTrees ? `${HOST_INFO[noTrees].name} begins its ${conversationWord(noTrees, 2)} in the project’s own folder, on the branch it is on` : 'A branch and a folder of its own: the project’s files are left alone';
    this.whereEl.append(option('worktree', 'Own worktree', treeTitle), option('local', 'In the project', 'In the project’s own folder, on the branch it is on'));
    this.drawDesk(true);
  }

  /** The host of the chosen folder: the one chosen with it where it is that host's project, else its first. */
  private chosenHost(): AgentHostId | null {
    const folder = this.context?.folder ?? null;
    if (folder === null || this.withoutProject()) return null;
    return sectionFor(this.spaceProjects(), folder, this.projectHost);
  }

  /**
   * Whether the chosen project's host makes a worktree for a chat. Orca begins every chat in a worktree it already has
   * (the project's own checkout), so an Orca task is "In the project", said so, never a worktree asked for and silently
   * not made (it would write into a checkout another host's agent may be working in).
   */
  hostMakesWorktrees(): boolean {
    const host = this.chosenHost();
    return host === null || (this.last?.hosts.find((card) => card.hostId === host)?.capabilities.worktree ?? true);
  }

  /** The agent chip follows the chosen project: a host's project takes that host's agents only. */
  private limitAgents(): void {
    const folder = this.context?.folder ?? null;
    const host = this.chosenHost();
    const name = this.spaceProjects().find((one) => one.root === folder && one.hostId === host)?.name ?? (folder ?? '').split(/[\\/]/).filter(Boolean).pop() ?? 'This project';
    this.agentChip.limitTo(host, name);
  }

  /**
   * The open space's projects the desk can work in: one per folder (a project may have folders in several places), and
   * one per host whose project it is.
   */
  private spaceProjects(): Array<{ root: string; name: string; at: number; working: number; hostId: AgentHostId | null }> {
    return projectsByHost(this.folderProjects(), (this.last?.hosts ?? []).filter((card) => card.kind === 'connected')).map((one) => ({
      ...one,
      // Counts only work in that host's conversations.
      working: one.hostId === null ? one.working : one.tasks.filter((task) => task.threadId !== null && hostOfConversation(task.threadId)?.hostId === one.hostId).length,
    }));
  }

  /** The open space's folders the desk can work in, each once, with their working tasks. */
  private folderProjects(): Array<{ root: string; name: string; at: number; working: number; tasks: Task[] }> {
    const state = this.last;
    const context = this.context;
    const space = state?.snapshot?.spaces.find((candidate) => candidate.id === state.snapshot?.activeSpaceId);
    const settled = new Set((state?.threads ?? []).filter((thread) => thread.settled !== null).map((thread) => thread.id));
    const lastActive = state?.snapshot?.lastActive ?? {};
    const projects: Array<{ root: string; name: string; at: number; working: number; tasks: Task[] }> = [];
    for (const group of space?.groups ?? []) {
      // The no-project tasks' folder is not a project to choose, nor a legacy "Quick chats" folder: quick chats have their
      // own way in, and the desk always works in a project.
      if (group.root === null || group.root === context?.scratch || group.name === 'Quick chats') continue;
      const root = group.root;
      const tasks = (state?.tasks ?? []).filter((task) => task.root === root);
      const items = Object.entries(space?.groupOf ?? {}).filter(([, groupId]) => groupId === group.id).map(([itemId]) => lastActive[itemId] ?? 0);
      const at = Math.max(0, ...tasks.map((task) => task.createdAt), ...items);
      const busy = tasks.filter((task) => task.phase === 'ready' && !(task.threadId !== null && settled.has(task.threadId)) && taskStateIn(state!, task).bead === 'works');
      const had = projects.find((project) => project.root === root);
      if (had) {
        had.at = Math.max(had.at, at);
        continue;
      }
      projects.push({ root, name: group.name, at, working: busy.length, tasks: busy });
    }
    return projects;
  }

  /**
   * The desk around the field: the shelf of projects (the recent four as cards, the chosen one lit, then All projects…,
   * whose list has every project of the space, a search, another folder, a clone and a new project), and the lists
   * under the field. Redrawn only when something it shows changed.
   */
  private drawDesk(force = false): void {
    const state = this.last;
    const context = this.context;
    const projects = this.spaceProjects();
    const folder = context?.folder ?? null;
    const scratch = this.withoutProject();
    const icons = state?.projectIcons ?? {};
    // The chosen project's host: a folder in two hosts gets one card each, and the chosen one is lit.
    const host = this.chosenHost();
    const same = (project: { root: string; hostId: AgentHostId | null }): boolean => project.root === folder && project.hostId === host;
    const hostMark = (hostId: AgentHostId | null): HTMLElement | null => {
      const card = hostId !== null ? state?.hosts.find((one) => one.hostId === hostId) : undefined;
      return card?.mark ? h('img', { class: 'desk-host', attrs: { alt: '', src: card.mark, width: '12', height: '12', draggable: 'false' } }) : null;
    };
    this.limitAgents();
    const whose = (hostId: AgentHostId | null): string => (hostId !== null ? ` · ${state?.hosts.find((one) => one.hostId === hostId)?.name ?? hostId}’s project` : '');
    // The recent four, by when each was last at work (a task begun, a tab of its folder brought forward), list order among
    // equals; the chosen one is always among them (taking the last place otherwise).
    const recent = [...projects].sort((a, b) => b.at - a.at).slice(0, SHELF_CARDS);
    const chosen = folder !== null && !scratch ? (projects.find(same) ?? { root: folder, name: folder.split(/[\\/]/).filter(Boolean).pop() ?? folder, at: 0, working: 0, hostId: host }) : null;
    if (chosen && !recent.some(same)) recent.splice(Math.min(recent.length, SHELF_CARDS - 1), 1, chosen);
    const roots = [...new Set(recent.map((project) => project.root))];
    if (roots.join('\n') !== this.shelfAsked) {
      this.shelfAsked = roots.join('\n');
      if (roots.length > 0)
        void api.invoke('task:shelf', { roots }).then((facts) => {
          for (const one of facts) this.shelfFacts.set(one.root, { repository: one.repository, branch: one.branch });
          this.drawDesk(true);
        }, () => undefined);
    }
    const busy = this.pending !== null;
    const find = this.findEl.value.trim().toLowerCase();
    const key = JSON.stringify([recent, projects.map((one) => [one.root, one.name, one.hostId]), folder, host, scratch, roots.map((root) => [this.shelfFacts.get(root) ?? null, projectMarkKey(icons[root])]), busy, this.openPop, find, context?.repository ?? null, context?.branch ?? null]);
    if (!force && key === this.deskDrawn) return;
    this.deskDrawn = key;

    // The shelf. The focused card keeps the keyboard when the cards are redrawn.
    const focused = this.shelfEl.contains(document.activeElement) ? ((document.activeElement as HTMLElement).dataset['root'] !== undefined ? `${(document.activeElement as HTMLElement).dataset['host'] ?? ''}|${(document.activeElement as HTMLElement).dataset['root']}` : 'all') : null;
    clear(this.shelfEl);
    const choose = (root: string, hostId: AgentHostId | null): void => {
      this.scratch = false;
      this.folder = root;
      this.projectHost = hostId;
      this.fromBranch = null;
      this.failure = '';
      this.closePop();
      void this.refreshContext();
    };
    for (const project of recent) {
      const on = same(project) && !scratch;
      // What the shelf knows of the folder; the desk's own context answers for the chosen one first.
      const facts = on && context ? { repository: context.repository, branch: context.branch } : this.shelfFacts.get(project.root);
      const branch = facts === undefined ? '' : facts.repository ? (facts.branch ?? 'detached') : 'No Git';
      const line = facts !== undefined && !facts.repository ? 'Works in the folder' : project.working > 0 ? `${project.working} ${project.working === 1 ? 'agent' : 'agents'} at work` : project.at > 0 ? lastWords(project.at) : '';
      this.shelfEl.append(
        h(
          'button',
          {
            class: `dshelf-card${on ? ' on' : ''}`,
            type: 'button',
            disabled: busy,
            title: `${shortenPath(project.root, this.deps.homeDir())}${whose(project.hostId)}`,
            tabIndex: on || (folder === null && project === recent[0]) ? 0 : -1,
            attrs: { role: 'radio', 'aria-checked': String(on) },
            dataset: { root: project.root, host: project.hostId ?? '' },
            on: { click: () => choose(project.root, project.hostId) },
          },
          h('span', { class: 'dshelf-top' }, projectMarkOf(icons, project.root, 16), h('span', { class: 'dshelf-name' }, project.name), hostMark(project.hostId)),
          h('span', { class: 'dshelf-br' }, branch),
          h('span', { class: 'dshelf-ln' }, line),
        ),
      );
    }
    // No project at all: the shelf asks for a folder (the desk never sets an agent to work in a guessed folder).
    if (recent.length === 0)
      this.shelfEl.append(
        h(
          'button',
          { class: 'dshelf-card dshelf-all dshelf-choose', type: 'button', disabled: busy, title: 'Choose the folder this task is for', on: { click: () => void this.pickFolder() } },
          icon('folderPlus', 15),
          h('span', {}, 'Choose a folder…'),
        ),
      );
    this.allBtn.disabled = busy;
    this.allBtn.setAttribute('aria-expanded', String(this.openPop === 'project'));
    this.shelfEl.append(this.allBtn);
    if (focused !== null) (focused === 'all' ? this.allBtn : this.shelfEl.querySelector<HTMLElement>(`[data-host="${CSS.escape(focused.slice(0, focused.indexOf('|')))}"][data-root="${CSS.escape(focused.slice(focused.indexOf('|') + 1))}"]`))?.focus({ preventScroll: true });

    // The list of every project (All projects…): a search, then another folder, a clone, a new project.
    clear(this.projectsEl);
    const projectChip = (root: string, name: string, hostId: AgentHostId | null): HTMLElement => {
      const on = same({ root, hostId }) && !scratch;
      return h(
        'button',
        { class: `desk-chip desk-project${on ? ' on' : ''}`, type: 'button', disabled: busy, title: `${shortenPath(root, this.deps.homeDir())}${whose(hostId)}`, attrs: { role: 'radio', 'aria-checked': String(on) }, dataset: { root, host: hostId ?? '' }, on: { click: () => choose(root, hostId) } },
        projectMarkOf(icons, root, 14),
        h('span', { class: 'desk-name' }, name),
        hostMark(hostId),
      );
    };
    const listed = [...projects];
    if (chosen && !listed.some(same)) listed.push(chosen);
    for (const project of listed) if (find === '' || project.name.toLowerCase().includes(find)) this.projectsEl.append(projectChip(project.root, project.name, project.hostId));
    const rowOpen = (rowFor: 'clone' | 'new'): void => {
      this.closePop();
      this.cloneRow.open(rowFor);
    };
    this.projectsEl.append(
      h(
        'button',
        { class: 'desk-chip dashed desk-folder-add', type: 'button', disabled: busy, title: 'Choose another folder for this task', on: { click: () => (this.closePop(), void this.pickFolder()) } },
        icon('plus', 13),
        h('span', { class: 'desk-name' }, 'Another folder…'),
      ),
      h(
        'button',
        { class: 'desk-chip dashed desk-clone', type: 'button', disabled: busy, title: 'Clone a repository from its address, and give this task to it', on: { click: () => rowOpen('clone') } },
        icon('download', 13),
        h('span', { class: 'desk-name' }, 'Clone a repository…'),
      ),
      h(
        'button',
        {
          class: 'desk-chip dashed desk-new-project',
          type: 'button',
          disabled: busy,
          title: 'Make a new project: a folder of its own or one that is there, added to T3 Code or Orca, and give this task to it',
          on: {
            click: () => {
              const newProject = this.deps.newProject;
              // With no host linked, just the folder, made here for this task.
              if (!newProject || !(this.last?.hosts.some((card) => card.enabled) ?? false)) return rowOpen('new');
              this.closePop();
              // Once a host took it, it becomes this task's project, under the host the desk was on.
              newProject(host, (made) => choose(made.root, host !== null && made.added.includes(host) ? host : (made.added[0] ?? null)));
            },
          },
        },
        icon('folderPlus', 13),
        h('span', { class: 'desk-name' }, 'New project…'),
      ),
    );
    this.projectsPop.hidden = this.openPop !== 'project';
    this.howPop.hidden = this.openPop !== 'how';
    this.howBtn.setAttribute('aria-expanded', String(this.openPop === 'how'));
    this.lists.drawPulls();
    this.lists.drawBranches();
    this.lists.drawPast();
  }

  /** ← → ↑ ↓ move through the shelf's projects and choose the one they land on (a radio group); Home and End go to the ends. */
  private shelfKey(event: KeyboardEvent): void {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key) || event.metaKey || event.altKey || event.ctrlKey) return;
    const cards = [...this.shelfEl.querySelectorAll<HTMLElement>('.dshelf-card[data-root]:not([disabled])')];
    const at = event.target instanceof HTMLElement ? cards.indexOf(event.target) : -1;
    if (at === -1 || cards.length === 0) return;
    event.preventDefault();
    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const next = event.key === 'Home' ? cards[0] : event.key === 'End' ? cards.at(-1) : cards[(at + (forward ? 1 : cards.length - 1)) % cards.length];
    next?.focus({ preventScroll: true });
    next?.click();
  }

  /** Each list's element and the button that opens it. */
  private popOf(which: 'project' | 'how' | 'pull' | 'branch' | 'past'): { pop: HTMLElement; pick: HTMLElement } {
    if (which === 'project') return { pop: this.projectsPop, pick: this.allBtn };
    if (which === 'past') return { pop: this.lists.pastPop, pick: this.howBtn };
    if (which === 'pull') return { pop: this.lists.pullsPop, pick: this.lists.pullBtn };
    if (which === 'branch') return { pop: this.lists.branchesPop, pick: this.howBtn };
    return { pop: this.howPop, pick: this.howBtn };
  }

  private togglePop(which: 'project' | 'how' | 'pull' | 'branch' | 'past'): void {
    this.openPop = this.openPop === which ? null : which;
    this.drawDesk(true);
    if (this.openPop === null) return;
    if (which === 'pull') void this.lists.askPulls();
    if (which === 'branch') void this.lists.askBranches();
    if (which === 'past') void this.lists.askPast();
    if (which === 'project') {
      void this.lists.askFound();
      this.findEl.focus({ preventScroll: true });
      return;
    }
    const { pop } = this.popOf(which);
    (pop.querySelector<HTMLElement>('.on:not([disabled])') ?? pop.querySelector<HTMLElement>('button:not([disabled]), select:not([disabled])'))?.focus({ preventScroll: true });
  }

  closePop(): void {
    if (this.openPop === null) return;
    this.openPop = null;
    this.drawDesk(true);
  }

  /** The card's start time, when it lies ahead and the agent's conversation can hold a message; else null. */
  private laterAt(): number | null {
    if (!this.scheduling || this.whenEl.value === '') return null;
    const at = new Date(this.whenEl.value).getTime();
    return Number.isFinite(at) && at > Date.now() ? at : null;
  }

  private async start(behind = false): Promise<void> {
    const context = this.context;
    // The agent is the chip's; a preset is named only where a draft keeps one.
    const agent = this.agentChip.value;
    const presetId = presetFor(context?.presets ?? [], agent);
    const scratch = this.withoutProject();
    if (this.pending !== null || !context || (!context.folder && !scratch)) return;
    // No project: an empty folder of its own is made now.
    let folder = context.folder ?? '';
    if (scratch) {
      try {
        folder = (await api.invoke('task:scratch')).folder;
      } catch (error) {
        this.failure = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
        this.draw();
        return;
      }
    }
    const isolation: TaskIsolation = !scratch && context.canIsolate && this.hostMakesWorktrees() ? (this.fromBranch !== null ? 'worktree' : this.isolation) : 'local';
    const from = isolation === 'worktree' && this.fromBranch !== null ? this.fromBranch : null;
    const after = this.laterAt();
    if (after !== null) behind = true;
    this.later = after;
    this.failure = '';
    // Set before the answer: the list may report the task before the call returns.
    this.pending = '';
    this.seen = false;
    this.behind = behind;
    // Started by a press and in front: the conversation's field glides from here (nothing moves for a key).
    const form = this.promptEl.closest('form');
    if (!behind && !keyboardDriven() && form) this.deps.glide(form.getBoundingClientRect());
    this.note = '';
    this.draw();
    try {
      // Access and plan-first; its host, provider, model and effort are the chip's.
      const start = { access: this.accessEl.value as AgentAccess, plan: this.plan, ...(behind ? { behind: true } : {}), ...(after !== null ? { after } : {}) };
      // On top of another task: in its own worktree, from that task's branch.
      const onTop = this.onTop;
      // The chosen issue counts only while its address is still in the words.
      const picked = this.pickedIssue;
      const issue = picked && this.promptEl.value.includes(picked.url) ? { issue: picked } : {};
      // In the chosen host's project, never another host's project of the same folder.
      const host = scratch ? null : this.chosenHost();
      const { taskId, note } = await api.invoke('task:create', { prompt: this.prompt(), presetId, cwd: folder, isolation: onTop ? 'worktree' : isolation, start, ...(agent ? { agent } : {}), ...(host !== null ? { host } : {}), ...(onTop ? { onTop: onTop.id } : {}), ...(from && !onTop ? { from } : {}), ...issue });
      this.pickedIssue = null;
      this.onTop = null;
      this.pending = taskId;
      // Not a listed task (T3 Code's scheduled task, run once at its time): reported here, and the card is free again.
      if (note !== undefined) {
        this.pending = null;
        this.note = note;
        this.later = null;
        this.whenEl.value = '';
        if (this.fromDraftId) void api.invoke('draft:remove', { id: this.fromDraftId }).catch(() => undefined);
        this.fromDraftId = null;
        this.draw();
        return;
      }
      // Started from a kept-for-later task: it is no longer kept.
      if (this.fromDraftId) void api.invoke('draft:remove', { id: this.fromDraftId }).catch(() => undefined);
      this.fromDraftId = null;
      if (this.last) this.render(this.last);
    } catch (error) {
      this.pending = null;
      this.failure = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error);
    }
    this.draw();
  }
}
