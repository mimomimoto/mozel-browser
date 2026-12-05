// Tasks (docs/decisions/0006-ade.md): work given to an agent, on a branch and in a worktree of its own. A task has
// no page or list of its own: its agent's tab, in its project's folder in the sidebar, is the task. It is found,
// named, moved, split and closed like any tab; closing it puts the task away.
//
// Two small surfaces add what a tab lacks:
//
// - TaskComposer, the desk on the stage: a shelf of the recent projects as cards, the field with the agent's chip
//   (the hosts' catalogs, components/start-field.ts) and Start, and one quiet line under it: where and how in one
//   button, Later or again…, From an issue or PR…. Start makes the task and brings its tab to the front.
// - TaskReview, a drawer beside the stage: what the task in front changed since it started, and what can be done
//   with that (commit, merge, push, put away). The agent stays on the stage meanwhile: its conversation, drawn by
//   Mozel (components/conversation.ts), or its own screen in a terminal for a program Mozel has no driver for. From
//   a turn of a conversation, the drawer shows what that one turn changed.
//
// Both redraw only where something they show has changed: the fields the user types into (the prompt, the name, a
// commit message) are made once and never taken out of the page.

import { AGENT_ACCESS, type AgentAccess, type ThreadSummary } from '../../shared/agent.ts';
import { agentWords } from '../../shared/host-words.ts';
import type { AgentPreset, PtySessionInfo, Settings, TaskContext, TaskPullRequest } from '../../shared/ipc.ts';
import { lineComment, type PullRequestLine, numberedDiffLines, pullRequestWords, taskStatus, type Task, type TaskChanges, type TaskCommit, type TaskDraft, type TaskFile, type TaskIsolation, type TaskStatus } from '../../shared/tasks.ts';
import { stopQuote, type GuideExcerpt, type GuideState } from '../../shared/guide.ts';
import { WEIGHT_WORDS, type FindingsState } from '../../shared/findings.ts';
import { rowNumbers, splitRows, type DiffHit } from '../../shared/diff-view.ts';
import { colourRows } from './diff-colours.ts';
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
import { taskOfItem, taskStateIn, type UiState } from '../store.ts';
import { confirmed } from '../lib/ask.ts';
import { destroyQuestion } from '../../shared/ask.ts';
import { taskIssueFrom, withClosingLine, type TaskIssue } from '../../shared/task-issue.ts';
import { projectNameFrom } from '../../shared/repos.ts';
import type { ReviewThread } from '../../shared/review-threads.ts';
import { T3_PRESET } from '../../shared/t3-wire.ts';
import { CommitThreadsPanel, type CommitPick } from './commit-threads.ts';
import { withClips, type ClipKind, type ContextClip } from '../../shared/context-clip.ts';
import { pastePeek } from './paste-peek.ts';

// ----- the composer -------------------------------------------------------------------------

export interface ComposerDeps {
  report: (message: unknown) => void;
  /** Where the field stood when a task was started from it by a press: the new conversation's field glides from there. */
  glide: (from: DOMRect) => void;
  homeDir: () => string | undefined;
  /** The desk is put away: `escape` when closed by Escape (back to where it was opened from); else a task was made. */
  close: (escape?: boolean) => void;
  /** One of the things the bench sets, kept as Settings would keep it. */
  save: (patch: { notifications?: Settings['notifications'] }) => void;
  /** New Project's card, opened from All projects…; `made` once a host took the project. */
  newProject?: (hostId: AgentHostId | null, made: (made: { root: string; added: AgentHostId[] }) => void) => void;
}

/** A time of the clock, as this machine writes one. */
export function clockWords(hour: number, minute: number): string {
  return new Date(2000, 0, 1, hour, minute).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** A time as a clock says it; with its day when that is not today. */
export function whenWords(ms: number): string {
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** How many projects the shelf shows as cards, before All projects…. */
const SHELF_CARDS = 4;

/** The sign of each kind of chip a page or a board hands the card (as a conversation's field draws them). */
const CLIP_SIGN: Record<ClipKind, IconName> = { page: 'globe', picture: 'image', selection: 'quote', element: 'inspect', board: 'board', terminal: 'terminal', window: 'monitor' };

export class TaskComposer {
  private readonly deps: ComposerDeps;
  private readonly promptEl = h('textarea', { class: 'task-prompt', placeholder: 'What should it do?', spellcheck: false, attrs: { rows: '2', 'aria-label': 'What should it do?' } });
  /** What a page or a board handed the card: a chip above the words; pressing it opens what it holds. */
  private readonly clipsEl = h('div', { class: 'cv-pics task-clips', hidden: true });
  private clips: ContextClip[] = [];
  private clipOpen = false;
  private readonly whereEl = h('div', { class: 'segmented task-where', attrs: { role: 'radiogroup', 'aria-label': 'Where it works' } });
  private readonly startBtn = h('button', { class: 'btn task-start', type: 'submit' }, 'Start');
  /** Makes the task and leaves the card as it is, for the next one: the new tab stays behind what is in front. */
  private readonly behindBtn = h('button', { class: 'desk-how-act task-behind', type: 'button', title: 'Start it behind what is in front, and keep this card for the next one' }, icon('layers', 13), h('span', {}, 'Start behind'));
  /** Keeps the words for later in the project's folder: nothing starts. */
  private readonly keepBtn = h('button', { class: 'desk-how-act task-keep', type: 'button', title: 'Keeps it for later in the project’s folder, starting nothing: press its row there to start it' }, icon('tray', 13), h('span', {}, 'Keep for Later'));
  /** The task kept for later the card was opened from: started, it is not kept any more. */
  private fromDraftId: string | null = null;
  /** The issue chosen from the card's list, while its words are in the field: the task's own issue. */
  private pickedIssue: TaskIssue | null = null;
  private readonly accessEl = h('select', { class: 'task-preset task-access', attrs: { 'aria-label': 'What it may do without asking' } });
  private readonly planBtn = h('button', { class: 'btn sm ghost task-plan', type: 'button', title: 'Have it plan first and wait for your word before it builds', attrs: { 'aria-pressed': 'false' } }, icon('list', 13), 'Plan first');
  /** When it begins: empty, now; a time, its first message waits until then (while Mozel is open). */
  private readonly whenEl = h('input', { class: 'task-preset task-when', type: 'datetime-local', title: 'When it begins. Empty: now. The task is made at once, and its first message waits for that time while Mozel is open', attrs: { 'aria-label': 'When it begins (empty: now)' } });
  private plan = false;
  /** Whether the row of when it begins is open (Later…). */
  private laterOpen = false;
  /** The list under the desk that is open: the projects, where and how it works, an issue or PR, a branch, a past session. */
  private openPop: 'project' | 'how' | 'pull' | 'branch' | 'past' | null = null;
  /** The ref the next task's worktree starts from, where another than the project's own branch was chosen. */
  private fromBranch: string | null = null;
  private branchesAnswer: { folder: string; list: string[] } | 'asking' | null = null;
  private readonly branchBtn = h('button', { class: 'desk-how-act desk-from-branch', type: 'button', title: 'The branch it starts from, in a worktree of its own', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } });
  private readonly branchesPop = h('div', { class: 'desk-pop desk-branches-pop', hidden: true });
  private pullsAnswer: { folder: string; list: PullRequestLine[]; message: string; issues: Array<{ number: number; name?: string; title: string; body: string; url: string }>; issueMessage: string } | 'asking' | null = null;
  private readonly pullBtn = h('button', { class: 'desk-quiet-btn desk-from-pull', type: 'button', title: 'Begin from an issue or a pull request of the project: it goes into the field, for the agent to read', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } }, 'From an issue or PR…');
  private readonly pullsPop = h('div', { class: 'desk-pop desk-pulls-pop', hidden: true });
  /** The folders the agents' own programs worked in that are no project here, under the projects in their list. */
  private readonly foundEl = h('div', { class: 'desk-chips desk-found-list', attrs: { role: 'group', 'aria-label': 'Folders your agents worked in' } });
  private pastAnswer: Array<{ program: 'claude' | 'codex'; id: string; cwd: string; title: string; at: number }> | 'asking' | null = null;
  /** The host a past session goes to, or why none can take it (asked with the list). */
  private pastTo: { hostId: AgentHostId | null; name: string | null; why: string | null } | null = null;
  /** The session a host is taking in now: the list waits. */
  private pastBusy: string | null = null;
  private readonly pastBtn = h('button', { class: 'desk-how-act desk-from-past', type: 'button', title: 'A session of Claude Code or Codex from their own history on this Mac, brought in to go on with', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } }, icon('history', 13), h('span', {}, 'Past sessions…'));
  private readonly pastPop = h('div', { class: 'desk-pop desk-past-pop', hidden: true });
  /** The shelf: the recent projects as cards, the chosen one lit, then All projects…. */
  private readonly shelfEl = h('div', { class: 'dshelf', attrs: { role: 'radiogroup', 'aria-label': 'The project it works in' } });
  private readonly allBtn = h('button', { class: 'dshelf-card dshelf-all', type: 'button', title: 'Every project of this space, another folder, a clone or a new project', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } }, h('span', {}, 'All projects…'));
  private readonly findEl = h('input', { class: 'desk-find', type: 'text', placeholder: 'Find a project', spellcheck: false, attrs: { 'aria-label': 'Find a project', autocomplete: 'off' } });
  private readonly projectsEl = h('div', { class: 'desk-chips desk-projects', attrs: { role: 'radiogroup', 'aria-label': 'The project the task is for' } });
  private readonly projectsPop = h('div', { class: 'desk-pop desk-projects-pop', hidden: true });
  /** Where it works and what it may do, gathered in one button: its list holds the rest of the choices. */
  private readonly howBtn = h('button', { class: 'desk-quiet-btn desk-how', type: 'button', title: 'Where it works, what it may do without asking, and more ways to start', attrs: { 'aria-haspopup': 'true', 'aria-expanded': 'false' } });
  private readonly howPop = h('div', { class: 'desk-pop desk-how-pop', hidden: true });
  private readonly laterBtn = h('button', { class: 'desk-quiet-btn task-later', type: 'button', title: 'When it begins: at a time of your choosing', attrs: { 'aria-expanded': 'false' } }, 'Later…');
  private readonly scheduleEl = h('div', { class: 'task-controls desk-schedule' });
  private readonly hintEl = h('p', { class: 'task-hint', attrs: { 'aria-live': 'polite' } });
  /** For a folder that is no repository: git init and an empty first commit, so that tasks can have worktrees. */
  private readonly repoBtn = h('button', { class: 'btn sm task-start-repo', type: 'button', hidden: true, title: 'git init, and a first commit that holds no file: what the folder holds stays yours to commit' }, 'Make It a Repository');
  /** The agent given the task: the same chip and menu as a quick chat's, read from the hosts' catalogs. */
  private readonly agentChip: AgentChip;
  /** A repository from elsewhere: its address and the folder it goes into, above the field while it is open. */
  private readonly cloneField = h('input', { class: 'task-clone-field', type: 'text', spellcheck: false, placeholder: 'https://…, git@host:owner/repo, or owner/repo', attrs: { 'aria-label': 'The address of the repository to clone' } });
  private readonly cloneIntoBtn = h('button', { class: 'btn sm ghost task-clone-into', type: 'button', title: 'The folder the clone goes into' });
  private readonly cloneBtn = h('button', { class: 'btn sm primary task-clone-go', type: 'button' }, 'Clone');
  private readonly cloneSaysEl = h('p', { class: 'task-clone-says', attrs: { role: 'status' } });
  private readonly cloneEl = h('div', { class: 'task-clone', hidden: true }, h('div', { class: 'task-clone-row' }, this.cloneField, this.cloneIntoBtn, this.cloneBtn), this.cloneSaysEl);
  private cloneOpen = false;
  /** What the row above the field makes: a clone of an address, or a new project of a name. */
  private rowFor: 'clone' | 'new' = 'clone';
  private cloneInto: string | null = null;
  private cloning = false;
  private cloneSays = '';
  /** What the shelf knows of each project's folder: a repository or not, and its branch (asked once per set of roots). */
  private readonly shelfFacts = new Map<string, { repository: boolean; branch: string | null }>();
  private shelfAsked = '';
  /** A task for no project (⌘T's ask in a new quick chat): a folder of its own, made for it. */
  private scratch = false;
  private settings: Settings | null = null;
  private deskDrawn = '';
  /** What the card knows of where the task would be made. */
  private context: TaskContext | null = null;
  /** The question for that, under way since the desk opened. */
  private contextReady: Promise<void> = Promise.resolve();
  /** The newest question asked: an older answer that comes after it is not taken. */
  private contextAsked = 0;
  /** The folder chosen on the desk, or the one a project's own folder opened it for. */
  private folder: string | null = null;
  private isolation: TaskIsolation = 'worktree';
  /**
   * The host whose project the task is for: a folder that is a project of both T3 Code and Orca is two choices, and a
   * task begins in the one chosen, on that host's agents, never the other's. Undefined: not chosen yet (the first).
   */
  private projectHost: AgentHostId | null | undefined = undefined;
  /**
   * The host the desk was opened for without a folder, with the question about where the user is that the choice of its
   * project waits for: a newer question (a project chosen meanwhile) is the user's, and this one is let go.
   */
  private forHost: { hostId: AgentHostId; ask: number } | null = null;
  /** The task being made: its tab is waited for. */
  private pending: string | null = null;
  /** Whether the task being made has shown up in the list (one gone from it after that was let go). */
  private seen = false;
  private last: UiState | null = null;
  private failure = '';
  /** The task being made is made behind what is in front, and the card stays. */
  private behind = false;
  /** The time the task being made begins, when not now. */
  private later: number | null = null;
  /** What the card says after a start that kept it (behind, at a time, a rule). */
  private note = '';
  /** A task this one stands on top of (a prompt link's), asked anew each time the desk opens. */
  private onTop: { id: string; title: string } | null = null;
  /** Whether the last start's choices were put on the card since it opened. */
  private applied = false;
  /** What the user changed on the card since it opened: the last start's choices do not undo it. */
  private readonly touched = new Set<'agent' | 'isolation' | 'access' | 'plan'>();
  private drawn = '';

  constructor(root: HTMLElement, deps: ComposerDeps) {
    this.deps = deps;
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
    // The sea behind the desk: the horizon at 86 %, a small planet, calm water around the shelf, the field and the line
    // under it. The horizon stays below the last of its words (a notice, the clone row), measured in the desk's own box.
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
        // The new chat's sea (horizon at 80 %, planet 7 % of its pane), in the desk's own box, which is that pane's: the sea
        // stands at the same place and size on both screens.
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
    // The field's foot: the agent (the chip), and Start.
    new StartField({ surface: form, chip: this.agentChip, action: this.startBtn });
    // Where and how, gathered: its list holds where it works, the branch, its access, its plan, and the other ways to
    // start (a past session, behind what is in front, kept for later).
    this.howPop.append(
      h('div', { class: 'desk-how-row' }, this.whereEl),
      h('div', { class: 'desk-how-row' }, this.accessEl, this.planBtn),
      h('div', { class: 'desk-how-acts' }, this.branchBtn, this.pastBtn, this.behindBtn, this.keepBtn),
    );
    const quiet = h(
      'div',
      { class: 'desk-quiet' },
      h('span', { class: 'desk-anchor' }, this.howBtn, this.howPop, this.branchesPop, this.pastPop),
      this.laterBtn,
      h('span', { class: 'desk-anchor' }, this.pullBtn, this.pullsPop),
    );
    this.howBtn.addEventListener('click', () => this.togglePop('how'));
    this.branchBtn.addEventListener('click', () => this.togglePop('branch'));
    this.pullBtn.addEventListener('click', () => this.togglePop('pull'));
    this.pastBtn.addEventListener('click', () => this.togglePop('past'));
    this.allBtn.addEventListener('click', () => this.togglePop('project'));
    this.findEl.addEventListener('input', () => this.drawDesk(true));
    this.findEl.addEventListener('keydown', (event) => {
      // ↓ from the search goes into the list; Return takes the first project it finds.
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
    this.projectsPop.append(this.findEl, this.projectsEl, this.foundEl);
    root.append(h('div', { class: 'desk-anchor desk-shelf-wrap' }, this.shelfEl, this.projectsPop), this.cloneEl, form, quiet, this.scheduleEl, this.hintEl, this.repoBtn);
    this.repoBtn.addEventListener('click', () => void this.startRepo());
    this.cloneBtn.addEventListener('click', () => void (this.rowFor === 'new' ? this.createHere() : this.cloneHere()));
    this.cloneField.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        void (this.rowFor === 'new' ? this.createHere() : this.cloneHere());
      }
    });
    this.cloneIntoBtn.addEventListener('click', () => {
      void api.invoke('agent:pick-cwd').then(({ path: chosen }) => {
        if (chosen) this.cloneInto = chosen;
        this.drawClone();
      }, this.deps.report);
    });
    // An open list closes on Escape, whatever has the keyboard (a press inside it may have redrawn the row that had
    // it), and only the list: caught before the app's own handler, which closes a covering page on any Escape.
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
    // A list closes when the press lands elsewhere.
    root.addEventListener(
      'pointerdown',
      (event) => {
        if (this.openPop === null || !(event.target instanceof Node)) return;
        const { pop, pick } = this.popOf(this.openPop);
        if (!pop.contains(event.target) && !pick.contains(event.target)) this.closePop();
      },
      true,
    );
    // ⌘↩ (or ⌃↩) starts the task, with ⌥ behind what is in front; a plain Enter is a line of the prompt. Escape closes the page.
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
        // The desk decides where Escape goes (back to the dashboard it came from): the page's own Escape must not close that.
        event.stopPropagation();
        this.deps.close(true);
      }
    });
  }

  /**
   * The page has just been opened: for `folder` when a project's own folder asked (in `hostId`'s section: that host's
   * project), else for where the user is. A host without a folder (the + of a host's Agents in the right sidebar) opens
   * on that host's agents, in its project where the user is, else in its project last at work.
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
    // A task on top of another is asked for anew each time (its draft says so after this).
    this.onTop = null;
    this.applied = false;
    this.touched.clear();
    // Where the task is for is asked anew each time the desk opens: it is where the user is now, not what was chosen last time.
    this.scratch = false;
    // What the desk folds is folded again: a new task begins plain.
    this.laterOpen = false;
    this.openPop = null;
    this.pullsAnswer = null;
    this.fromBranch = null;
    this.branchesAnswer = null;
    this.findEl.value = '';
    this.agentChip.close(false);
    // What the hosts offer is read again: one may have been turned on, or paired, since the desk was last open.
    void this.agentChip.refresh();
    this.contextReady = this.refreshContext();
  }

  /** The projects the desk lists, in the list's order: folders with a root, not the quick chats'. */
  private projectRoots(): string[] {
    const state = this.last;
    const space = state?.snapshot?.spaces.find((candidate) => candidate.id === state.snapshot?.activeSpaceId);
    const roots: string[] = [];
    for (const group of space?.groups ?? []) if (group.root !== null && group.root !== this.context?.scratch && group.name !== 'Quick chats' && !roots.includes(group.root)) roots.push(group.root);
    return roots;
  }

  /**
   * Whether the next task is for no project: chosen so on the desk, or the tab in front is itself such a task (the
   * next one gets a folder of its own all the same: never the folder the others stand in).
   */
  private withoutProject(): boolean {
    return this.scratch || (this.context?.folder != null && this.context.folder === this.context.scratch);
  }

  /** The settings as they are now: the bench shows three of them and changes them in place. */
  setSettings(settings: Settings): void {
    this.settings = settings;
    this.drawDesk();
  }

  focus(): void {
    this.promptEl.focus({ preventScroll: true });
  }

  /** The desk for a quick chat (the sidebar's menu of new things): the task is for no project. */
  withoutAProject(): void {
    this.scratch = true;
    this.failure = '';
    this.draw(true);
  }

  /**
   * ⌘T's "Ask in a new Quick Chat": a task for no project, started at once with the words as its first message, on the
   * agent the desk would start it with (once the desk knows where it is: the context asked for when it opened).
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
   * What a page or a board hands the card where its space has no conversation: one chip above the field that says what
   * and from where, the field left for the user's own words. It goes with them, in a block after them.
   */
  withClip(clip: ContextClip): void {
    this.clips = [clip];
    this.clipOpen = false;
    this.drawClips();
    this.draw();
    this.promptEl.focus({ preventScroll: true });
  }

  /** The prompt as it goes: the words, then the chips' blocks. */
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

  /** Words typed into the home field, brought along to the desk (the field's chevron): they stand in the prompt, to go on with. */
  withWords(words: string): void {
    // Words of their own: a chip that stood here from before goes (a page's comes after them, `withClip`).
    if (this.clips.length > 0) {
      this.clips = [];
      this.drawClips();
    }
    this.promptEl.value = words;
    this.promptEl.dispatchEvent(new Event('input'));
    this.promptEl.focus({ preventScroll: true });
  }

  /** The task that is being made has its tab (the page has done its part) or could not be made (it says why, and keeps the words). */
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
      // A task that was never made has no tab: it is let go here.
      api.invoke('task:archive', { taskId: task.id }).catch(() => undefined);
    }
    this.pending = null;
    if (made && this.behind) {
      // Started behind: the card stays for the next one. The words stay too, selected: written over for another
      // task, or left as they are and given to another agent or model.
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

  private async refreshContext(): Promise<void> {
    // Asked again before the last answer came (the desk opens, and a project's chip is pressed at once): only the
    // newest question's answer counts, or the older one would undo the choice.
    const asked = (this.contextAsked += 1);
    try {
      const context = await api.invoke('task:context', this.folder ? { cwd: this.folder } : {});
      if (asked !== this.contextAsked) return;
      // Opened for a host: its project where the user is, else its project last at work.
      const forHost = this.forHost !== null && this.forHost.ask === asked ? this.forHost.hostId : null;
      if (forHost !== null) {
        this.forHost = null;
        const own = this.spaceProjects().filter((one) => one.hostId === forHost);
        // (Asked for by a press on that host's +, any project of its own will do; one it may choose by itself comes first.)
        const latest = [...own].sort((a, b) => b.at - a.at);
        const pick = own.find((one) => one.root === context.folder) ?? latest.find((one) => choosableByItself(one.root, context.scratch)) ?? latest[0];
        if (pick && pick.root !== context.folder) {
          this.folder = pick.root;
          return this.refreshContext();
        }
        if (pick) this.folder = pick.root;
      }
      // The desk always works in a project: a quick chat in front gives it no folder, so it takes the project last at work
      // instead (a project already chosen stays), among those it may choose by itself (`choosableByItself`). Only when there is
      // no other does it take the first of the list.
      if (!this.folder && context.folder != null && (!this.projectRoots().includes(context.folder) || !choosableByItself(context.folder, context.scratch))) {
        const listed = this.folderProjects().filter((one) => one.root !== context.scratch);
        const first = [...listed].filter((one) => choosableByItself(one.root, context.scratch)).sort((a, b) => b.at - a.at)[0]?.root ?? (context.folder !== null && this.projectRoots().includes(context.folder) ? context.folder : this.projectRoots()[0]);
        if (first) {
          this.folder = first;
          return this.refreshContext();
        }
        // No project at all: the folder of whatever is in front (a terminal at home) is not one either; the desk asks for a
        // folder instead of setting an agent to work in one it guessed (such as the home folder, not a Git repository).
        this.context = { ...context, folder: null, repository: false, branch: null, canIsolate: false };
      } else this.context = context;
    } catch (error) {
      if (asked !== this.contextAsked) return;
      this.deps.report(error);
    }
    // The card begins with what the last task was started with: once, when it opens (what is chosen after that is the user's).
    const last = this.context?.last;
    if (last && !this.applied) {
      this.applied = true;
      // Its agent: the one chosen on the chip last time; with none kept, the host's own default.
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

  /** A task kept for later, pressed in its project's folder: its words and its agent in the card, to start or change first. */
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

  /** Later: the words, the agent and the project kept as a row in the project's folder; nothing starts. */
  private async keepForLater(): Promise<void> {
    const folder = this.context?.folder ?? null;
    const words = this.prompt();
    const presetId = presetFor(this.context?.presets ?? [], this.agentChip.value);
    if (!folder || words === '') return;
    try {
      await api.invoke('draft:add', { prompt: words, presetId, folder });
      // The one it was opened from, if any, is this one now.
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

  /** Clones the address in the clone row into the folder chosen for it, and makes the clone this task's folder. */
  private async cloneHere(): Promise<void> {
    const url = this.cloneField.value.trim();
    const parent = this.cloneInto;
    if (url === '' || parent === null || this.cloning) return;
    this.cloning = true;
    this.cloneSays = `Cloning into ${shortenPath(parent, this.deps.homeDir())}…`;
    this.drawClone();
    try {
      const { folder } = await api.invoke('project:clone', { url, parent });
      this.cloneOpen = false;
      this.cloneField.value = '';
      this.cloneSays = '';
      this.scratch = false;
      this.folder = folder;
      this.failure = '';
      await this.refreshContext();
    } catch (error) {
      this.cloneSays = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      this.cloning = false;
      this.drawClone();
    }
  }

  /** Makes a new project of the name in the row, in the folder chosen for it (a repository with a first commit), and makes it this task's folder. */
  private async createHere(): Promise<void> {
    const name = this.cloneField.value.trim();
    const parent = this.cloneInto;
    if (name === '' || parent === null || this.cloning) return;
    this.cloning = true;
    this.drawClone();
    try {
      const { folder } = await api.invoke('project:create', { name, parent });
      this.cloneOpen = false;
      this.cloneField.value = '';
      this.cloneSays = '';
      this.scratch = false;
      this.folder = folder;
      this.failure = '';
      await this.refreshContext();
    } catch (error) {
      this.cloneSays = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      this.cloning = false;
      this.drawClone();
    }
  }

  /** The clone row: an address, the folder it goes into (another on a press), and Clone; what happens, under it. */
  private drawClone(): void {
    this.cloneEl.hidden = !this.cloneOpen;
    if (!this.cloneOpen) return;
    clear(this.cloneIntoBtn);
    this.cloneIntoBtn.append(icon('folder', 12), h('span', {}, this.cloneInto ? `into ${shortenPath(this.cloneInto, this.deps.homeDir())}` : 'Choose where…'));
    this.cloneBtn.disabled = this.cloning || this.cloneInto === null;
    const fresh = this.rowFor === 'new';
    this.cloneBtn.textContent = this.cloning ? (fresh ? 'Creating…' : 'Cloning…') : fresh ? 'Create' : 'Clone';
    this.cloneField.placeholder = fresh ? 'The new project’s name' : 'https://…, git@host:owner/repo, or owner/repo';
    this.cloneField.setAttribute('aria-label', fresh ? 'The new project’s name' : 'The address of the repository to clone');
    this.cloneIntoBtn.title = fresh ? 'The folder the new project goes into' : 'The folder the clone goes into';
    this.cloneSaysEl.textContent = this.cloneSays;
    this.cloneSaysEl.hidden = this.cloneSays === '';
  }

  /** The folder this task is for, made a repository (an empty first commit), so that it can have worktrees and a review. */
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

  /** Whether when it begins applies: the row was opened (Later…). */
  private get scheduling(): boolean {
    return this.laterOpen;
  }

  private draw(force = false): void {
    const context = this.context;
    const scratch = this.withoutProject();
    const canIsolate = context?.canIsolate === true && !scratch && this.hostMakesWorktrees();
    const isolation: TaskIsolation = canIsolate ? (this.fromBranch !== null ? 'worktree' : this.isolation) : 'local';
    const busy = this.pending !== null;
    // A task that begins at a time needs words to begin with, and is always made behind what is in front.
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
    // What the card says under its line: what went wrong, what was done, or what is missing. Where it works and how is
    // the button's own label, and the project's state is on its card.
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
    // A host that makes no worktree for a chat (Orca) says so in its own words where the choice is offered and refused.
    const noTrees = this.hostMakesWorktrees() ? null : this.chosenHost();
    const treeTitle = noTrees ? `${HOST_INFO[noTrees].name} begins its ${conversationWord(noTrees, 2)} in the project’s own folder, on the branch it is on` : 'A branch and a folder of its own: the project’s files are left alone';
    this.whereEl.append(option('worktree', 'Own worktree', treeTitle), option('local', 'In the project', 'In the project’s own folder, on the branch it is on'));
    this.drawDesk(true);
  }

  /** The host of the folder chosen now: the host chosen with it where it is that host's project, else its first. */
  private chosenHost(): AgentHostId | null {
    const folder = this.context?.folder ?? null;
    if (folder === null || this.withoutProject()) return null;
    return sectionFor(this.spaceProjects(), folder, this.projectHost);
  }

  /**
   * Whether the host of the chosen project makes a worktree for a chat: Orca begins every chat in a worktree it already
   * has (the project's own checkout), so a task of an Orca project is "In the project", said so, never a worktree asked
   * for and quietly not made (it would write into the checkout another host's agent may be working in).
   */
  private hostMakesWorktrees(): boolean {
    const host = this.chosenHost();
    return host === null || (this.last?.hosts.find((card) => card.hostId === host)?.capabilities.worktree ?? true);
  }

  /** The chip of agents follows the chosen project: a host's project takes that host's agents only. */
  private limitAgents(): void {
    const folder = this.context?.folder ?? null;
    const host = this.chosenHost();
    const name = this.spaceProjects().find((one) => one.root === folder && one.hostId === host)?.name ?? (folder ?? '').split(/[\\/]/).filter(Boolean).pop() ?? 'This project';
    this.agentChip.limitTo(host, name);
  }

  /**
   * The projects of the open space the desk can work in: one each (a project may have a folder in more than one place),
   * and one for each host whose project it is.
   */
  private spaceProjects(): Array<{ root: string; name: string; at: number; working: number; hostId: AgentHostId | null }> {
    return projectsByHost(this.folderProjects(), (this.last?.hosts ?? []).filter((card) => card.kind === 'connected')).map((one) => ({
      ...one,
      // At work in that host's conversations alone.
      working: one.hostId === null ? one.working : one.tasks.filter((task) => task.threadId !== null && hostOfConversation(task.threadId)?.hostId === one.hostId).length,
    }));
  }

  /** The folders of the open space the desk can work in, each once, with their tasks at work. */
  private folderProjects(): Array<{ root: string; name: string; at: number; working: number; tasks: Task[] }> {
    const state = this.last;
    const context = this.context;
    const space = state?.snapshot?.spaces.find((candidate) => candidate.id === state.snapshot?.activeSpaceId);
    const settled = new Set((state?.threads ?? []).filter((thread) => thread.settled !== null).map((thread) => thread.id));
    const lastActive = state?.snapshot?.lastActive ?? {};
    const projects: Array<{ root: string; name: string; at: number; working: number; tasks: Task[] }> = [];
    for (const group of space?.groups ?? []) {
      // (The folder of the tasks without a project is no project to choose, nor a legacy "Quick chats" folder: quick chats
      // have their own way in, and the desk always works in a project.)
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
   * under the field. Drawn again only when something it shows has changed.
   */
  private drawDesk(force = false): void {
    const state = this.last;
    const context = this.context;
    const projects = this.spaceProjects();
    const folder = context?.folder ?? null;
    const scratch = this.withoutProject();
    const icons = state?.projectIcons ?? {};
    // The host of the chosen project: a folder in two hosts gets one card each, and the chosen one is lit.
    const host = this.chosenHost();
    const same = (project: { root: string; hostId: AgentHostId | null }): boolean => project.root === folder && project.hostId === host;
    const hostMark = (hostId: AgentHostId | null): HTMLElement | null => {
      const card = hostId !== null ? state?.hosts.find((one) => one.hostId === hostId) : undefined;
      return card?.mark ? h('img', { class: 'desk-host', attrs: { alt: '', src: card.mark, width: '12', height: '12', draggable: 'false' } }) : null;
    };
    this.limitAgents();
    const whose = (hostId: AgentHostId | null): string => (hostId !== null ? ` · ${state?.hosts.find((one) => one.hostId === hostId)?.name ?? hostId}’s project` : '');
    // The recent four: by when each was last at work (a task begun, a tab of its folder brought to the front), the
    // list's order among equals; the chosen one always among them (in the last place where it would not be).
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

    // The shelf. The card under the keyboard keeps it when the cards are drawn anew.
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
      // What the shelf knows of the folder; the desk's own question answers for the chosen one first.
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
    // No project at all: the shelf asks for a folder (the desk never sets an agent to work in a folder it guessed).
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

    // The list of every project (All projects…): searched by a word, then another folder, a clone, a new project.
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
      this.cloneOpen = true;
      this.rowFor = rowFor;
      this.cloneSays = '';
      const here = this.context?.folder ?? null;
      this.cloneInto ??= here ? here.replace(/\/[^/]+\/?$/, '') || null : (this.deps.homeDir() ?? null);
      this.drawClone();
      this.cloneField.focus();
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
              // Once a host took it, it is this task's project, under the host the desk was on when that one took it.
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
    this.drawPulls();
    this.drawBranches();
    this.drawPast();
  }

  /** ← → ↑ ↓ walk the shelf's projects and choose the one they land on (a radio group); Home and End go to its ends. */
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
    if (which === 'past') return { pop: this.pastPop, pick: this.howBtn };
    if (which === 'pull') return { pop: this.pullsPop, pick: this.pullBtn };
    if (which === 'branch') return { pop: this.branchesPop, pick: this.howBtn };
    return { pop: this.howPop, pick: this.howBtn };
  }

  private togglePop(which: 'project' | 'how' | 'pull' | 'branch' | 'past'): void {
    this.openPop = this.openPop === which ? null : which;
    this.drawDesk(true);
    if (this.openPop === null) return;
    if (which === 'pull') void this.askPulls();
    if (which === 'branch') void this.askBranches();
    if (which === 'past') void this.askPast();
    if (which === 'project') {
      void this.askFound();
      this.findEl.focus({ preventScroll: true });
      return;
    }
    const { pop } = this.popOf(which);
    (pop.querySelector<HTMLElement>('.on:not([disabled])') ?? pop.querySelector<HTMLElement>('button:not([disabled]), select:not([disabled])'))?.focus({ preventScroll: true });
  }

  /**
   * The projects the agents worked in, from their own history, that are not open: a chip each under the open projects,
   * its folder chosen on a press as Another folder… would. Drawn in a list of its own, so that the chips above (and the
   * keyboard on one of them) stay as they are when the answer comes.
   */
  private async askFound(): Promise<void> {
    const found = await api.invoke('agent:cli-folders').catch(() => []);
    clear(this.foundEl);
    if (this.openPop !== 'project') return;
    for (const one of found) {
      const name = one.folder.split(/[\\/]/).filter(Boolean).pop() ?? one.folder;
      const by = [...new Set(one.programs.map((program) => agentWords(program)))].join(', ');
      this.foundEl.append(
        h(
          'button',
          {
            class: 'desk-chip desk-found',
            type: 'button',
            title: `${shortenPath(one.folder, this.deps.homeDir())}: ${by} worked here (${one.sessions} ${one.sessions === 1 ? 'session' : 'sessions'}), not open in Mozel`,
            dataset: { folder: one.folder },
            on: {
              click: () => {
                this.scratch = false;
                this.folder = one.folder;
                this.failure = '';
                this.closePop();
                void this.refreshContext();
              },
            },
          },
          icon('history', 13),
          h('span', { class: 'desk-name' }, name),
          h('span', { class: 'desk-sub' }, `${by} · ${one.sessions}`),
        ),
      );
    }
  }

  /** The sessions the agents' own programs kept, asked when the list opens. */
  private async askPast(): Promise<void> {
    this.pastAnswer = 'asking';
    this.pastTo = null;
    this.drawPast();
    const [sessions, to] = await Promise.all([
      api.invoke('agent:cli-sessions').catch(() => []),
      api.invoke('agent:cli-import-to', { hostId: this.agentChip.value?.hostId ?? null }).catch((error: unknown) => ({ hostId: null, name: null, why: error instanceof Error ? error.message : String(error) })),
    ]);
    this.pastAnswer = sessions;
    this.pastTo = to;
    this.drawPast();
  }

  /** The list of past sessions: each by its words, its program, its folder and when; a press brings it in. */
  private drawPast(): void {
    this.pastPop.hidden = this.openPop !== 'past';
    this.pastBtn.setAttribute('aria-expanded', String(this.openPop === 'past'));
    if (this.openPop !== 'past') return;
    clear(this.pastPop);
    const answer = this.pastAnswer;
    if (answer === null || answer === 'asking') {
      this.pastPop.append(h('p', { class: 'desk-pop-note' }, 'Reading their history…'));
      return;
    }
    if (answer.length === 0) {
      this.pastPop.append(h('p', { class: 'desk-pop-note' }, 'Neither Claude Code nor Codex has kept a session on this Mac.'));
      return;
    }
    // Where a pick goes: a host the user linked takes the session in, or nothing can yet.
    const to = this.pastTo;
    const host = to?.hostId ? to.name : null;
    const busy = this.pastBusy !== null;
    this.pastPop.append(h('p', { class: 'desk-pop-note desk-past-to', attrs: { role: 'status' } }, busy ? `${host ?? 'The host'} is taking it in…` : host ? `Goes on in ${host}, which takes the session in itself` : (to?.why ?? '')));
    const list = h('div', { class: 'desk-past-list', attrs: { role: 'listbox', 'aria-label': 'Past sessions' } });
    for (const session of answer) {
      const folder = session.cwd.split(/[\\/]/).filter(Boolean).pop() ?? session.cwd;
      list.append(
        h(
          'button',
          {
            class: 'desk-past',
            type: 'button',
            title: `${session.title}\n${session.cwd}`,
            dataset: { id: session.id },
            disabled: host === null || busy,
            attrs: { role: 'option', 'aria-selected': String(this.pastBusy === session.id), 'aria-disabled': String(host === null || busy) },
            on: {
              click: () => {
                if (host === null || this.pastBusy !== null) return;
                this.pastBusy = session.id;
                this.drawPast();
                void api
                  .invoke('agent:cli-import', { program: session.program, id: session.id, hostId: to?.hostId ?? null })
                  .then(() => {
                    this.pastBusy = null;
                    this.closePop();
                    this.deps.close();
                  })
                  .catch((error: unknown) => {
                    this.pastBusy = null;
                    this.drawPast();
                    this.deps.report(error);
                  });
              },
            },
          },
          h('span', { class: 'desk-past-title' }, session.title),
          h('span', { class: 'desk-past-where' }, `${agentWords(session.program)} · ${folder} · ${new Date(session.at).toLocaleDateString([], { month: 'short', day: 'numeric' })}`),
        ),
      );
    }
    this.pastPop.append(list);
  }

  /** The project's branches, asked when the list opens (local first, then remote, the newest first). */
  private async askBranches(): Promise<void> {
    const folder = this.withoutProject() ? null : (this.context?.folder ?? null);
    if (folder === null) return;
    this.branchesAnswer = 'asking';
    this.drawBranches();
    const { list } = await api.invoke('task:branches', { folder }).catch(() => ({ list: [] as string[] }));
    this.branchesAnswer = { folder, list };
    this.drawBranches();
  }

  /** A pull request's branch, fetched from origin, is where the next task starts. */
  private async startFromPull(branch: string): Promise<void> {
    const folder = this.withoutProject() ? null : (this.context?.folder ?? null);
    if (folder === null || this.context?.canIsolate !== true || !this.hostMakesWorktrees()) return;
    const fetched = await api.invoke('task:fetch-branch', { folder, branch }).catch((error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) }));
    if (!fetched.ok) {
      this.failure = fetched.message;
      this.draw(true);
      return;
    }
    this.fromBranch = fetched.ref;
    this.draw(true);
  }

  /** "from …" on the line under the field, and its list: the project's own branch first, then the others. */
  private drawBranches(): void {
    const context = this.context;
    // A branch to begin from is a worktree's: not offered where the project's host makes none for a chat (Orca), whose
    // chat begins in the project's own checkout on the branch it is on (a branch chosen here would go nowhere).
    const shown = context !== null && !this.withoutProject() && context.canIsolate === true && context.repository === true && this.hostMakesWorktrees();
    this.branchBtn.hidden = !shown;
    this.branchesPop.hidden = this.openPop !== 'branch';
    this.branchBtn.setAttribute('aria-expanded', String(this.openPop === 'branch'));
    const current = context?.branch ?? null;
    this.branchBtn.replaceChildren(icon('branch', 13), h('span', {}, `from ${this.fromBranch ?? current ?? 'HEAD'}`), icon('chevron', 11));
    if (this.openPop !== 'branch') return;
    clear(this.branchesPop);
    const answer = this.branchesAnswer;
    if (answer === null || answer === 'asking') {
      this.branchesPop.append(h('p', { class: 'desk-pop-note' }, 'Reading the branches…'));
      return;
    }
    const names = [...new Set([...(current ? [current] : []), ...answer.list])].slice(0, 30);
    const list = h('div', { class: 'desk-chips', attrs: { role: 'listbox', 'aria-label': 'Branches' } });
    for (const name of names) {
      const on = (this.fromBranch ?? current) === name;
      list.append(
        h(
          'button',
          {
            class: `desk-chip desk-branch${on ? ' on' : ''}`,
            type: 'button',
            dataset: { branch: name },
            attrs: { role: 'option', 'aria-selected': String(on) },
            on: {
              click: () => {
                this.fromBranch = name === current ? null : name;
                this.closePop();
                this.draw(true);
              },
            },
          },
          icon('branch', 12),
          h('span', { class: 'desk-name' }, name),
          name === current ? h('span', { class: 'desk-sub' }, 'the project’s') : null,
        ),
      );
    }
    this.branchesPop.append(names.length > 0 ? list : h('p', { class: 'desk-pop-note' }, 'No branch to start from.'));
  }

  /** Asks the host's program for the project's pull requests (kept a minute by main), then draws the list. */
  private async askPulls(): Promise<void> {
    const folder = this.withoutProject() ? null : (this.context?.folder ?? null);
    if (folder === null) return;
    if (this.pullsAnswer !== null && this.pullsAnswer !== 'asking' && this.pullsAnswer.folder === folder) return this.drawPulls();
    this.pullsAnswer = 'asking';
    this.drawPulls();
    const failed = (error: unknown): { list: never[]; message: string } => ({ list: [], message: error instanceof Error ? error.message : String(error) });
    const [pullsFound, issuesFound] = await Promise.all([api.invoke('task:pulls', { folder }).catch(failed), api.invoke('task:issues', { folder }).catch(failed)]);
    this.pullsAnswer = { folder, ...pullsFound, issues: issuesFound.list, issueMessage: issuesFound.message };
    this.drawPulls();
  }

  /** The list of pull requests: the open ones first; one chosen goes into the field, above what is there. */
  private drawPulls(): void {
    const scratch = this.withoutProject();
    this.pullBtn.hidden = scratch || this.context?.repository !== true;
    this.drawPast();
    this.pullBtn.setAttribute('aria-expanded', String(this.openPop === 'pull'));
    this.pullsPop.hidden = this.openPop !== 'pull';
    if (this.openPop !== 'pull') return;
    clear(this.pullsPop);
    const answer = this.pullsAnswer;
    if (answer === null || answer === 'asking') {
      this.pullsPop.append(h('p', { class: 'desk-pop-note' }, 'Asking the host…'));
      return;
    }
    // The open issues first (what is still to be done), each with its words; then the pull requests.
    const issues = h('div', { class: 'desk-chips', attrs: { role: 'listbox', 'aria-label': 'Issues' } });
    for (const issue of answer.issues.slice(0, 12)) {
      const name = issue.name ?? `#${issue.number}`;
      issues.append(
        h(
          'button',
          {
            class: 'desk-chip desk-issue',
            type: 'button',
            title: issue.url,
            dataset: { number: String(issue.number) },
            on: {
              click: () => {
                const body = issue.body.trim();
                this.promptEl.value = `Issue ${name}: ${issue.title}\n${issue.url}${body ? `\n\n${body}` : ''}\n\n` + this.promptEl.value;
                this.pickedIssue = taskIssueFrom({ name, title: issue.title, url: issue.url });
                this.closePop();
                this.promptEl.dispatchEvent(new Event('input'));
                this.promptEl.focus({ preventScroll: true });
              },
            },
          },
          icon('circle', 12),
          h('span', { class: 'desk-sub' }, name),
          h('span', { class: 'desk-name' }, issue.title),
        ),
      );
    }
    this.pullsPop.append(answer.issues.length > 0 ? issues : h('p', { class: 'desk-pop-note desk-issues-note' }, answer.issueMessage || 'No open issue.'));
    if (answer.list.length === 0) {
      this.pullsPop.append(h('p', { class: 'desk-pop-note desk-pulls-note' }, answer.message || 'No pull request.'));
      return;
    }
    const rank = { open: 0, merged: 1, closed: 2 } as const;
    const list = h('div', { class: 'desk-chips desk-pulls-list', attrs: { role: 'listbox', 'aria-label': 'Pull requests' } });
    for (const pull of [...answer.list].sort((a, b) => rank[a.state] - rank[b.state]).slice(0, 12)) {
      list.append(
        h(
          'button',
          {
            class: 'desk-chip desk-pull',
            type: 'button',
            title: `${pull.head} → ${pull.base}`,
            dataset: { number: String(pull.number) },
            on: {
              click: () => {
                const words = `Pull request #${pull.number}: ${pull.title} (${pull.head} → ${pull.base})\n${pull.url}\n\n`;
                this.promptEl.value = words + this.promptEl.value;
                this.closePop();
                // It starts from the pull request's branch, fetched now (the press asked for it).
                if (pull.state === 'open') void this.startFromPull(pull.head);
                this.promptEl.dispatchEvent(new Event('input'));
                this.promptEl.focus({ preventScroll: true });
              },
            },
          },
          icon('branch', 12),
          h('span', { class: 'desk-sub' }, `#${pull.number}`),
          h('span', { class: 'desk-name' }, pull.title),
          h('span', { class: 'desk-sub' }, pull.draft ? 'draft' : pull.state),
        ),
      );
    }
    this.pullsPop.append(list);
  }

  private closePop(): void {
    if (this.openPop === null) return;
    this.openPop = null;
    this.drawDesk(true);
  }

  /** The time the card names for the task to begin, when it lies ahead and the agent has a conversation that can hold a message; else null. */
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
    // No project: a folder of its own is made for it now, empty.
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
    // Held from before the answer: the list may say "made" before the call has come back.
    this.pending = '';
    this.seen = false;
    this.behind = behind;
    // Started by a press and in front: the conversation's field comes from here (by a key, nothing moves).
    const form = this.promptEl.closest('form');
    if (!behind && !keyboardDriven() && form) this.deps.glide(form.getBoundingClientRect());
    this.note = '';
    this.draw();
    try {
      // What it may do and whether it plans first; its host, provider, model and effort are the chip's.
      const start = { access: this.accessEl.value as AgentAccess, plan: this.plan, ...(behind ? { behind: true } : {}), ...(after !== null ? { after } : {}) };
      // On top of another task: in a worktree of its own, from that task's branch.
      const onTop = this.onTop;
      // The issue chosen from the list, while its address is still in the words (taken out, it is not this task's).
      const picked = this.pickedIssue;
      const issue = picked && this.promptEl.value.includes(picked.url) ? { issue: picked } : {};
      // In the host whose project was chosen: never another host's project of the same folder.
      const host = scratch ? null : this.chosenHost();
      const { taskId, note } = await api.invoke('task:create', { prompt: this.prompt(), presetId, cwd: folder, isolation: onTop ? 'worktree' : isolation, start, ...(agent ? { agent } : {}), ...(host !== null ? { host } : {}), ...(onTop ? { onTop: onTop.id } : {}), ...(from && !onTop ? { from } : {}), ...issue });
      this.pickedIssue = null;
      this.onTop = null;
      this.pending = taskId;
      // Not a task of the list (T3 Code's scheduled task, run once at its time): said here, and the card is free again.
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
      // Started from a task kept for later: it is not kept any more.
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

// ----- the review ---------------------------------------------------------------------------

export interface ReviewDeps {
  report: (message: unknown) => void;
  homeDir: () => string | undefined;
  /** Brings a tab to the front. */
  activate: (itemId: string) => void;
  /** Words for a conversation's field: its tab comes to the front with them in the field, to be sent or changed. */
  comment: (itemId: string, text: string) => void;
  newTask: () => void;
  close: () => void;
  /** In a window of its own (renderer/review-window.ts): the one task it was opened for, whatever tab is in front. */
  solo?: boolean;
  /** The review of the task shown, in a window of its own (the drawer offers it; a review's own window does not). */
  popOut?: (taskId: string) => void;
  /** The History tab's commits and the score: a commit chosen there, or rested on. */
  history?: { chose: (pick: CommitPick | null, animate: boolean) => void; peek: (pick: CommitPick | null) => void };
}

/** A path a guide names, and a path the list of changes holds, are one file (an agent may name it from further out). */
const sameFile = (listed: string, named: string): boolean => named === listed || named.endsWith(`/${listed}`);
/**
 * A conversation held by T3 Code, shown here as a task of its own checkout (docs/decisions/0015-engine-to-t3.md,
 * main/t3/branch.ts): a commit, a push, a pull request and its review go through T3 Code's own commands, so that T3's
 * thread shows them; T3's git status tells the review what T3's other clients did.
 */
const hosted = (task: Pick<Task, 'presetId'>): boolean => task.presetId === T3_PRESET;
/** shared/orca-wire.ts's `ORCA_PRESET` (that module needs Node's crypto and stays out of the chrome page). */
const ORCA_PRESET = 'orca';
/**
 * A chat held by Orca, shown the same way (main/orca/branch.ts): read with Mozel's git, committed and pushed through
 * Orca's own commands; its pull requests and worktrees are Orca's, said so. Never T3 Code's words.
 */
const ofOrca = (task: Pick<Task, 'presetId'>): boolean => task.presetId === ORCA_PRESET;
/** "origin/feat: ahead 2, behind 1" as `git branch -vv` says it, where the host says where the branch stands against its remote. */
const remoteWords = (changes: TaskChanges | null | undefined): string => {
  const remote = changes?.remote;
  if (!remote) return '';
  if (!remote.hasRemote) return 'no remote';
  if (!remote.upstream) return 'not pushed yet';
  return `${remote.upstream}: ahead ${remote.ahead}, behind ${remote.behind}`;
};

/** How often what the task changed is read again while the drawer is open. */
const REFRESH_MS = 4_000;

export class TaskReview {
  private readonly deps: ReviewDeps;
  private readonly bodyEl = h('div', { class: 'task-review-body' });
  private readonly emptyEl = h('div', { class: 'task-empty' });
  /** The task's name: a field, so that it can be given a better one in place (its tab follows). */
  private readonly titleEl = h('input', { class: 'task-title', type: 'text', spellcheck: false, attrs: { 'aria-label': 'The task’s name', maxlength: '72' } });
  private readonly metaEl = h('p', { class: 'task-meta' });
  /** Where the branch stands against its remote, as the host of the conversation says it (a T3 thread). */
  private readonly remoteEl = h('p', { class: 'task-remote', hidden: true });
  /** The issue it was started from, as a way back to it (opens as a tab). */
  private readonly issueEl = h('button', {
    class: 'btn sm ghost task-from-issue',
    type: 'button',
    hidden: true,
    on: {
      click: () => {
        const issue = this.row?.task.issue;
        if (issue) void api.invoke('item:open-url', { input: issue.url, background: false }).catch((error: unknown) => this.deps.report(error));
      },
    },
  });
  private readonly statusEl = h('span', { class: 'task-status' });
  private readonly tabBtn = h('button', { class: 'btn sm ghost task-tab', type: 'button' });
  private readonly noteEl = h('p', { class: 'task-note' });
  /** The tasks given the same words by other agents (a race): side by side, one to keep. */
  private readonly raceEl = h('section', { class: 'task-race', hidden: true, attrs: { 'aria-label': 'The same words, given to other agents too' } });
  /**
   * A quick chat's way to a project of its own: a name, the folder it goes into, and the press. Made once and kept: a
   * redraw never takes what was typed.
   */
  private readonly promoteName = h('input', { class: 'task-promote-name', type: 'text', spellcheck: false, attrs: { 'aria-label': 'The new project’s name', maxlength: '100' } });
  private readonly promoteInto = h('button', { class: 'btn sm ghost task-promote-into', type: 'button', title: 'The folder the project goes into' });
  private readonly promoteGo = h('button', { class: 'btn sm primary task-promote-go', type: 'button' }, 'Make Project');
  private readonly promoteSays = h('p', { class: 'task-promote-says', hidden: true, attrs: { role: 'status' } });
  private readonly promoteEl = h('section', { class: 'task-promote', hidden: true, attrs: { 'aria-label': 'Make it a project' } });
  private promoteFor: string | null = null;
  private promoteParent: string | null = null;
  private promoting = false;
  /** Where quick chats have their folders (a task whose project is this folder has none of its own yet). */
  private scratchDir: string | null = null;
  private readonly filesEl = h('div', { class: 'task-files' });
  private readonly diffEl = h('pre', { class: 'task-diff', attrs: { 'aria-label': 'What changed in the file' } });
  /** How a diff is shown (kept in Settings): the two sides beside each other; changes of whitespace alone left out. */
  private look = { split: false, ignoreSpace: false };
  /** Which of the task's changes are listed: everything it changed (null), or one of its commits. */
  private scope: { taskId: string; sha: string | null } | null = null;
  private commits: { taskId: string; ahead: number; list: TaskCommit[] | null } | null = null;
  /** Above the files: the commit to read, the search, and how many files were looked at. */
  private readonly toolsEl = h('div', { class: 'task-tools' });
  private readonly searchEl = h('input', { class: 'field task-search', type: 'search', placeholder: 'Find in the changes', spellcheck: false, attrs: { 'aria-label': 'Find in what the task changed' } });
  private search: { taskId: string; query: string; hits: DiffHit[] | null; more: boolean } | null = null;
  private searchTimer: number | null = null;
  /** The shown file's own bar: its path, Viewed, one column or two, whitespace. */
  private readonly diffHeadEl = h('div', { class: 'task-diff-head', hidden: true });
  /** A line to bring into sight once its file's diff is drawn (a hit of the search). */
  private found: { path: string; line: number; was: boolean } | null = null;
  /** The review guide (docs/decisions/0009-the-remaining-gaps.md): an agent's path through the changes, in stops. */
  private readonly guideEl = h('section', { class: 'task-guide', hidden: true, attrs: { 'aria-label': 'Review guide' } });
  private guide: { taskId: string; state: GuideState | null } | null = null;
  /** A review of the task's changes by a chosen agent: what is wrong, by weight. */
  private readonly findingsEl = h('section', { class: 'task-findings', hidden: true, attrs: { 'aria-label': 'What a review found' } });
  private findings: { taskId: string; state: FindingsState | null } | null = null;
  /** The findings put aside are shown too. */
  private showAside = false;
  /** The stop in front. */
  private guideAt = 0;
  /** Where the diff is to be brought once it is drawn (a stop's first excerpt). */
  private guideTarget: GuideExcerpt | null = null;
  /** The lines of the diff shown, with their numbers; and those picked for a comment (from and to, in that list). */
  private diffRows: ReturnType<typeof numberedDiffLines> = [];
  /** The line the keyboard is at in the diff (an index of diffRows), for a comment chosen without the pointer. */
  private cursor: number | null = null;
  private picked: { from: number; to: number } | null = null;
  /** Under the diff while lines are picked: where, the comment, and the press that puts it in the conversation's field. */
  private readonly commentWhereEl = h('span', { class: 'task-comment-where' });
  private readonly commentFieldEl = h('input', { class: 'field task-comment-field', type: 'text', placeholder: 'What should change here', spellcheck: true, attrs: { 'aria-label': 'Your comment on the lines picked', maxlength: '4000' } });
  private readonly commentEl = h('div', { class: 'task-comment', hidden: true });
  private readonly messageEl = h('input', { class: 'task-message', type: 'text', placeholder: 'Commit message', spellcheck: false, attrs: { 'aria-label': 'Commit message' } });
  private readonly actionsEl = h('div', { class: 'task-actions' });
  /** Its work tried in the project's own folder, and back; the folder's own changes brought into the task. */
  private readonly handEl = h('div', { class: 'task-hand', hidden: true });
  /** The task's pull request on its host, or the two fields it is opened with. */
  private readonly pullEl = h('div', { class: 'task-pr', hidden: true });
  private readonly pullTitleEl = h('input', { class: 'task-message task-pr-title', type: 'text', placeholder: 'Title of the pull request', spellcheck: false, attrs: { 'aria-label': 'Title of the pull request', maxlength: '256' } });
  /** The files left out of the commit being made (the boxes beside the files, while committing). */
  private readonly leftOut = new Set<string>();
  /** The task whose landing words its agent is writing now (one ask fills the commit message and the pull request). */
  private wordsFor: string | null = null;
  private readonly pullBodyEl = h('textarea', { class: 'task-pr-body', spellcheck: false, placeholder: 'What changed, and why', attrs: { rows: '3', 'aria-label': 'What the pull request says' } });

  private open = false;
  private timer: number | null = null;
  private last: UiState | null = null;
  /** The task that is shown: the one whose tab is in front, else the one that was shown last. */
  private taskId: string | null = null;
  private row: { task: Task; session: PtySessionInfo | null; thread: ThreadSummary | null; status: TaskStatus; front: boolean } | null = null;
  /** One turn of the task's conversation is being read instead of everything the task changed. */
  private turn: { threadId: string; turnId: string; files: Array<{ path: string; status: string }> | null } | null = null;
  private changes: { taskId: string; value: TaskChanges | null; said: string } | null = null;
  /** The file shown; `head` while a commit is chosen: its diff since the branch's last commit, what the commit would take. */
  private diff: { taskId: string; path: string; untracked: boolean; text: string | null; sha?: string; head?: boolean } | null = null;
  /** While a commit is chosen: the changes of a file left out of it, by their hunk headers. */
  private readonly leftOutHunks = new Map<string, Set<string>>();
  private busy: string | null = null;
  private committing = false;
  /** What the host's program said of the task's pull request (null while it is being asked), for the task it was asked for. */
  private pull: { taskId: string; value: TaskPullRequest | null } | null = null;
  /** The pull request's review threads, as last read from the host on a press. */
  private threads: { taskId: string; list: ReviewThread[] | null; message: string } | null = null;
  /** Replies being written, by thread (kept over a redraw); resolved threads opened to be read. */
  private readonly replies = new Map<string, string>();
  private readonly unfolded = new Set<string>();
  /** A comment on the lines picked, written on the pull request on the host (beside the one to the conversation). */
  private readonly hostCommentBtn = h('button', { class: 'btn sm task-comment-host', type: 'button', title: 'Writes the comment on these lines of the pull request on the host; asks first, with the words', hidden: true }, 'Comment on GitHub');
  /** A pull request is being written: its title and what it says, before it is opened. */
  private proposing = false;
  /** A review of the pull request is being written (a T3 thread: submitted through T3 Code): its words, then the verdict. */
  private reviewing = false;
  private readonly verdictFieldEl = h('input', { class: 'field task-pr-verdict-field', type: 'text', placeholder: 'What you would say in the review (optional)', spellcheck: true, attrs: { 'aria-label': 'What the review says', maxlength: '60000' } });
  private pullDraft = true;
  private presets: AgentPreset[] = [];
  private drawn = { head: '', files: '', diff: '', actions: '', pull: '', guide: '', tools: '', diffHead: '', findings: '', race: '', hand: '', sync: '', tabs: '', fallback: '' };

  // ----- the Git panel's head and its two tabs -----
  /** Under the name: the branch, where it stands against its remote in git's words, and Push and Pull request at hand. */
  private readonly syncEl = h('div', { class: 'gp-sync', hidden: true });
  private readonly branchEl = h('p', { class: 'gp-branch' });
  private readonly pushBtn = h('button', { class: 'btn sm gp-push', type: 'button' }, icon('arrowup', 13), h('span', {}, 'Push'));
  private readonly proposeBtn = h('button', { class: 'btn sm ghost gp-propose', type: 'button' }, icon('branch', 13), h('span', {}, 'Pull request…'));
  private readonly tabsEl = h('div', { class: 'gp-tabs', attrs: { role: 'tablist', 'aria-label': 'What the panel shows' } });
  private readonly changesTab = h('button', { class: 'gp-tab', type: 'button', id: 'gp-tab-changes', attrs: { role: 'tab', 'aria-controls': 'gp-panel-changes' } });
  private readonly historyTab = h('button', { class: 'gp-tab', type: 'button', id: 'gp-tab-history', attrs: { role: 'tab', 'aria-controls': 'gp-panel-history' } });
  private readonly changesEl = h('div', { class: 'gp-changes', id: 'gp-panel-changes', attrs: { role: 'tabpanel', 'aria-labelledby': 'gp-tab-changes' } });
  private readonly historyEl = h('div', { class: 'gp-history', id: 'gp-panel-history', hidden: true, attrs: { role: 'tabpanel', 'aria-labelledby': 'gp-tab-history' } });
  /** A task without a conversation has no team's threads: its own commits, each read under Changes on a press. */
  private readonly fallbackEl = h('div', { class: 'gp-fallback', hidden: true, attrs: { role: 'list' } });
  private tab: 'changes' | 'history' = 'changes';
  /** The History tab's lanes (components/commit-threads.ts), for the conversation of the task shown. */
  private history: CommitThreadsPanel | null = null;
  private historyCount: number | null = null;
  /** A commit the score chose before the History tab was made for its task. */
  private pendingPick: string | null = null;

  constructor(root: HTMLElement, deps: ReviewDeps) {
    this.deps = deps;
    root.classList.add('task-review');
    root.classList.toggle('solo', deps.solo === true);
    const popOut = deps.popOut;
    const windowBtn = popOut
      ? h('button', { class: 'iconbtn sm task-window', type: 'button', title: 'Open in New Window', attrs: { 'aria-label': 'Open the review in a new window' }, on: { click: () => this.taskId && popOut(this.taskId) } }, icon('external', 12))
      : null;
    this.syncEl.append(h('div', { class: 'gp-where' }, this.branchEl, this.remoteEl), h('div', { class: 'gp-sync-acts' }, this.pushBtn, this.proposeBtn));
    this.changesTab.append(h('span', {}, 'Changes'), h('span', { class: 'gp-tab-n' }));
    this.historyTab.append(h('span', {}, 'History'), h('span', { class: 'gp-tab-n' }));
    // In the order of the chip that opens them: the branch's name, then its lines.
    this.tabsEl.append(this.historyTab, this.changesTab);
    this.changesEl.append(this.raceEl, this.promoteEl, this.toolsEl, this.filesEl, this.guideEl, this.findingsEl, this.diffHeadEl, this.diffEl, this.commentEl);
    this.historyEl.append(this.fallbackEl);
    this.bodyEl.append(
      h('header', { class: 'task-head' + (windowBtn ? ' has-window' : '') }, windowBtn, this.titleEl, this.metaEl, this.syncEl, this.issueEl, h('p', { class: 'task-state' }, this.statusEl, this.tabBtn), this.noteEl),
      this.pullEl,
      this.tabsEl,
      this.changesEl,
      this.historyEl,
      h('footer', { class: 'task-foot' }, this.messageEl, this.handEl, this.actionsEl),
    );
    // The tabs: a press, or the arrows (Home, End) along them; the one shown keeps the keyboard's stop (APG tabs).
    this.changesTab.addEventListener('click', () => this.setTab('changes'));
    this.historyTab.addEventListener('click', () => this.setTab('history'));
    this.tabsEl.addEventListener('keydown', (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const to = event.key === 'ArrowLeft' || event.key === 'Home' ? 'history' : event.key === 'ArrowRight' || event.key === 'End' ? 'changes' : null;
      if (!to) return;
      event.preventDefault();
      this.setTab(to);
      (to === 'changes' ? this.changesTab : this.historyTab).focus();
    });
    this.pushBtn.addEventListener('click', () => {
      const task = this.row?.task;
      if (task) void this.act('push', () => api.invoke('task:push', { taskId: task.id }));
    });
    this.proposeBtn.addEventListener('click', () => {
      const task = this.row?.task;
      if (!task) return;
      this.proposing = true;
      if (this.pullTitleEl.value === '') this.pullTitleEl.value = task.title.replace(/…$/, '');
      // Started from an issue: the body closes it on merge, in words the user sees and may take out.
      if (task.issue) this.pullBodyEl.value = withClosingLine(this.pullBodyEl.value, task.issue);
      this.draw();
      this.pullTitleEl.focus();
      this.pullTitleEl.select();
    });
    this.emptyEl.append(h('p', {}, 'The tab in front is not a task.'), h('button', { class: 'btn sm', type: 'button', on: { click: () => this.deps.newTask() } }, icon('plus', 13), 'New Task'));
    root.append(this.bodyEl, this.emptyEl);

    // A new name holds when the field is left or Enter is pressed; Escape puts the old one back.
    // Comments on lines of the diff: a press picks, Return or the button puts the comment in the conversation's field.
    this.commentEl.append(this.commentWhereEl, this.commentFieldEl, this.hostCommentBtn, h('button', { class: 'btn sm primary task-comment-conv', type: 'button', title: 'Puts the comment, with the lines, into the conversation’s field, to be sent or changed', on: { click: () => this.placeComment() } }, 'To the Conversation'));
    this.hostCommentBtn.addEventListener('click', () => void this.commentOnHost());
    this.diffEl.addEventListener('click', (event) => this.pickLine(event));
    this.promoteEl.append(
      h('p', { class: 'task-promote-what' }, icon('folderPlus', 14), h('span', {}, 'No project: it works in a folder of Mozel’s. As a project of its own, what it made can be committed, branched and reviewed.')),
      h('div', { class: 'task-promote-row' }, this.promoteName, this.promoteInto, this.promoteGo),
      this.promoteSays,
    );
    this.promoteName.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        void this.promote();
      }
    });
    this.promoteGo.addEventListener('click', () => void this.promote());
    this.promoteInto.addEventListener('click', () => {
      void api.invoke('agent:pick-cwd').then(({ path: chosen }) => {
        if (chosen) this.promoteParent = chosen;
        this.drawPromote();
      }, this.deps.report);
    });
    // The search: asked a moment after the typing stops, at once on Return; Escape empties it before it closes anything.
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
    // A guide written or failed meanwhile: asked again for the task in front.
    api.on('guide:update', ({ taskId }) => {
      if (taskId === this.taskId) this.askGuide();
    });
    // A review begun, ended or marked: asked again for the task in front.
    api.on('review:update', ({ taskId }) => {
      if (taskId === this.taskId) this.askFindings();
    });
    // The host of the conversation says its branch, its working tree or its pull request moved (a commit, a push, a merge made
    // in T3 Code's own client): read again now, not at the next tick.
    api.on('task:t3-vcs', ({ taskId }) => {
      if (taskId !== this.taskId || !this.open) return;
      this.refresh(true);
      this.askPull();
    });
    this.diffEl.addEventListener('keydown', (event) => this.diffKey(event));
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
    this.titleEl.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        this.titleEl.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.titleEl.value = this.row?.task.title ?? '';
        this.titleEl.blur();
      }
    });
    this.titleEl.addEventListener('change', () => {
      const task = this.row?.task;
      const title = this.titleEl.value.trim();
      if (!task || title === '' || title === task.title) {
        this.titleEl.value = task?.title ?? '';
        return;
      }
      api.invoke('task:rename', { taskId: task.id, title }).catch((error: unknown) => this.deps.report(error));
    });
    this.tabBtn.addEventListener('click', () => {
      const row = this.row;
      if (!row) return;
      // An agent that is gone is started again, in its tab; a tab that is not in front is brought there.
      if (!this.agentThere(row)) api.invoke('task:restart', { taskId: row.task.id }).catch((error: unknown) => this.deps.report(error));
      else if (row.task.tabId) this.deps.activate(row.task.tabId);
    });
    this.messageEl.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.commit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.committing = false;
        this.draw();
      }
    });
    // Escape with the keyboard in the drawer closes it, as in every drawer (a field has put its own words back first).
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        event.preventDefault();
        this.deps.close();
      }
    });
  }

  /** The drawer has just been opened: what the task changed is read, and read again while it stays open. */
  opened(): void {
    this.open = true;
    if (this.scratchDir === null)
      void api.invoke('task:context', {}).then((context) => {
        this.scratchDir = context.scratch;
        this.draw();
      }, () => undefined);
    void api
      .invoke('agent:presets')
      .then((presets) => {
        this.presets = presets;
        this.draw();
      })
      .catch(() => undefined);
    this.refresh(true);
    if (this.timer === null) this.timer = window.setInterval(() => this.refresh(false), REFRESH_MS);
  }

  closed(): void {
    this.open = false;
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.history?.setShown(false);
  }

  // ----- the two tabs: Changes and History ---------------------------------

  /** The tab in front. */
  shownTab(): 'changes' | 'history' {
    return this.tab;
  }

  /** One of the two tabs, from outside (the branch chip's two parts). */
  showTab(tab: 'changes' | 'history'): void {
    if (this.tab !== tab) this.setTab(tab);
  }

  /** Shows one tab (no motion: a tab is pressed many times a day); History reads its commits while it is shown. */
  private setTab(tab: 'changes' | 'history'): void {
    this.tab = tab;
    this.drawn.tabs = '';
    if (this.row) this.draw();
  }

  /** The tabs' state and counts: how many files changed, how many commits the branch has. */
  private drawTabs(): void {
    const { task } = this.row!;
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    const files = changes?.files.length ?? 0;
    const shown = task.repository && !this.isQuick(task);
    const key = JSON.stringify([this.tab, files, this.historyCount, shown]);
    this.tabsEl.hidden = !shown;
    // Without a repository there is no history: only what Changes says.
    const tab = shown ? this.tab : 'changes';
    this.changesEl.hidden = tab !== 'changes';
    this.historyEl.hidden = tab !== 'history';
    if (key === this.drawn.tabs) return;
    this.drawn.tabs = key;
    for (const [el, on, n] of [
      [this.changesTab, tab === 'changes', files],
      [this.historyTab, tab === 'history', this.historyCount ?? 0],
    ] as const) {
      el.setAttribute('aria-selected', String(on));
      el.tabIndex = on ? 0 : -1;
      el.classList.toggle('on', on);
      el.querySelector('.gp-tab-n')!.textContent = n > 0 ? String(n) : '';
    }
  }

  /** The History tab: the lanes of the task's conversation's team, made once per conversation and told of every change. */
  private drawHistory(): void {
    const row = this.row!;
    const { task } = row;
    const threadId = task.repository && !this.isQuick(task) ? task.threadId : null;
    if (this.history && this.history.threadId !== threadId) {
      this.history.setShown(false);
      this.history.el.remove();
      this.history = null;
      this.historyCount = null;
    }
    if (!this.history && threadId) {
      const panel = new CommitThreadsPanel(
        threadId,
        {
          chose: (pick, animate) => this.deps.history?.chose(pick, animate),
          peek: (pick) => this.deps.history?.peek(pick),
          // A row's Changes: that conversation's task, read under Changes (its tab comes to the front).
          review: (one) => this.reviewThread(one),
          report: this.deps.report,
        },
      );
      panel.counted((n) => {
        if (n === this.historyCount) return;
        this.historyCount = n;
        if (this.row) this.drawTabs();
      });
      this.historyEl.prepend(panel.el);
      this.history = panel;
    }
    const changes = this.changes?.taskId === task.id ? this.changes.value : null;
    if (this.history && this.last) this.history.update(this.last.tasks, JSON.stringify([row.thread?.status ?? '', row.thread?.updatedAt ?? 0, changes?.ahead ?? 0, changes?.dirty ?? 0, changes?.remote ?? null]));
    this.history?.setShown(this.open && this.tab === 'history' && !this.historyEl.hidden);
    if (this.history && this.pendingPick) {
      this.history.choose(this.pendingPick);
      this.pendingPick = null;
    }
    this.drawFallback(task, threadId === null);
  }

  /** A task without a conversation: its own commits (git's log since its base), each opening its files under Changes. */
  private drawFallback(task: Task, on: boolean): void {
    const list = on && this.commits?.taskId === task.id ? this.commits.list : null;
    const key = JSON.stringify([task.id, on, list?.map((one) => one.sha) ?? null]);
    this.fallbackEl.hidden = !on;
    if (key === this.drawn.fallback) return;
    this.drawn.fallback = key;
    clear(this.fallbackEl);
    if (!on) return;
    if (!list || list.length === 0) {
      this.fallbackEl.append(h('p', { class: 'gp-history-none' }, 'No commits on this branch yet.'));
      return;
    }
    for (const one of list)
      this.fallbackEl.append(
        h(
          'button',
          { class: 'gp-commit', type: 'button', title: `${one.subject}\n${one.sha.slice(0, 7)}`, attrs: { role: 'listitem' }, on: { click: () => ((this.scope = { taskId: task.id, sha: one.sha }), (this.diff = null), this.setTab('changes')) } },
          h('code', {}, one.sha.slice(0, 7)),
          h('span', { class: 'gp-commit-subject' }, one.subject),
        ),
      );
  }

  /** The task of another conversation of the team (a History row's Changes): its tab to the front, its changes here. */
  private reviewThread(threadId: string): void {
    const task = this.last?.tasks.find((one) => one.threadId === threadId);
    const item = Object.values(this.last?.snapshot?.items ?? {}).find((one) => one.kind === 'agent' && one.threadId === threadId);
    if (item && task?.id !== this.taskId) this.deps.activate(item.id);
    if (task && task.id !== this.taskId) this.show(task.id);
    this.setTab('changes');
  }

  /** A commit chosen on the score: the task's History shows it (its tab is made first when it is not there yet). */
  pickCommit(taskId: string, sha: string): void {
    if (taskId !== this.taskId) this.show(taskId);
    this.tab = 'history';
    this.drawn.tabs = '';
    if (this.history) {
      if (this.row) this.draw();
      this.history.choose(sha);
    } else {
      this.pendingPick = sha;
      if (this.row) this.draw();
    }
  }

  /** The head's sync row: the branch, where it stands against its remote, Push, Pull request…. */
  private drawSync(): void {
    const { task } = this.row!;
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    const pull = this.pull?.taskId === task.id ? this.pull.value : null;
    const t3 = hosted(task);
    const remote = changes?.remote ?? null;
    const words = remoteWords(changes);
    const shown = task.branch !== null && task.repository && !this.isQuick(task);
    const key = JSON.stringify([task.id, task.branch, task.base, task.phase, shown, words, changes ? [changes.ahead, changes.dirty] : null, this.busy, this.committing, pull?.available ?? null, pull?.pr?.number ?? null, this.proposing, t3]);
    this.syncEl.hidden = !shown;
    if (key === this.drawn.sync) return;
    this.drawn.sync = key;
    if (!shown) return;
    clear(this.branchEl);
    this.branchEl.append(icon('branch', 12), h('bdi', { class: 'gp-branch-name' }, task.branch));
    // A space between, for whoever reads the words (a flex row drops it from the layout).
    if (task.base) this.branchEl.append(' ', h('span', { class: 'gp-from' }, `from ${task.base}`));
    this.branchEl.title = task.branch!;
    this.remoteEl.textContent = words;
    this.remoteEl.hidden = words === '';
    const ready = task.phase === 'ready';
    const dirty = (changes?.dirty ?? 0) > 0;
    const ahead = changes?.ahead ?? 0;
    // Something to push: commits the remote's copy lacks; with no copy there yet, the branch's own commits.
    const toPush = remote?.upstream ? remote.ahead : remote && !remote.hasRemote ? 0 : ahead;
    this.pushBtn.disabled = this.busy !== null || this.committing || !ready || dirty || toPush === 0;
    this.pushBtn.title = dirty
      ? 'Commit first'
      : remote && !remote.hasRemote
        ? 'The repository has no remote to push to'
        : toPush === 0
          ? remote?.upstream
            ? `Nothing to push: ${remote.upstream} has every commit`
            : 'No commit to push'
          : `${t3 ? 'Pushes the branch through T3 Code' : ofOrca(task) ? 'Pushes the branch through Orca' : 'Pushes the branch to origin and opens the page where it can be proposed'} (${toPush} ${toPush === 1 ? 'commit' : 'commits'})`;
    this.pushBtn.classList.toggle('primary', !this.pushBtn.disabled);
    this.pushBtn.querySelector('span')!.textContent = this.busy === 'push' ? 'Pushing…' : 'Push';
    // Where the host's own program is on this machine (GitHub's), a pull request is opened from here; without it Push opens the host's page.
    this.proposeBtn.hidden = !(ready && !this.committing && pull?.available === true && pull.pr === null && !this.proposing);
    this.proposeBtn.disabled = this.busy !== null || !task.base || dirty || ahead === 0;
    this.proposeBtn.title = !task.base ? (t3 ? 'T3 Code has not said which branch this one came from' : 'The project was on no branch when the task was made') : dirty ? 'Commit first' : ahead > 0 ? (t3 ? 'Pushes the branch and opens a pull request for it through T3 Code' : 'Pushes the branch and opens a pull request for it on the host') : 'No commit to propose';
  }

  /** Shows this task, whatever tab is in front (its own tab's menu asked). */
  show(taskId: string): void {
    if (taskId !== this.taskId) this.forgetReading();
    this.taskId = taskId;
    this.diff = null;
    this.turn = null;
    this.committing = false;
    this.proposing = false;
    if (this.last) this.render(this.last);
    this.refresh(true);
  }

  // ----- a quick chat made a project -------------------------------------------------------

  /** A task without a project of its own: its folder is one of Mozel's quick chats'. */
  private isQuick(task: Task): boolean {
    return this.scratchDir !== null && task.root === this.scratchDir && !task.repository;
  }

  /** The row that makes a quick chat a project: shown for such a task only, its name begun from the task's title. */
  private drawPromote(): void {
    const task = this.row?.task;
    const quick = task !== undefined && this.isQuick(task);
    this.promoteEl.hidden = !quick;
    if (!quick) return;
    if (this.promoteFor !== task.id) {
      this.promoteFor = task.id;
      this.promoteName.value = projectNameFrom(task.title);
      this.promoteSays.hidden = true;
    }
    this.promoteParent ??= this.deps.homeDir() ?? null;
    clear(this.promoteInto);
    this.promoteInto.append(icon('folder', 12), h('span', {}, this.promoteParent ? `into ${shortenPath(this.promoteParent, this.deps.homeDir())}` : 'Choose where…'));
    this.promoteGo.disabled = this.promoting || this.promoteParent === null;
    this.promoteGo.textContent = this.promoting ? 'Making…' : 'Make Project';
  }

  /** Moves the quick chat's folder to a project of the name given, in the folder chosen; its conversation goes on there. */
  private async promote(): Promise<void> {
    const task = this.row?.task;
    const parent = this.promoteParent;
    if (!task || parent === null || this.promoting) return;
    this.promoting = true;
    this.drawPromote();
    try {
      await api.invoke('task:promote', { taskId: task.id, name: this.promoteName.value, parent });
      this.promoteSays.hidden = true;
      // What it made is read as soon as the list says it is a project's.
      window.setTimeout(() => this.refresh(true), 300);
    } catch (error) {
      this.promoteSays.textContent = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      this.promoteSays.hidden = false;
    } finally {
      this.promoting = false;
      this.drawPromote();
    }
  }

  // ----- the task's pull request ----------------------------------------------------------

  /**
   * What is known of the task's pull request. When a task comes to be shown that is what was last
   * heard, read from the task itself (no host is asked by opening the review); with `ask`, a
   * press, the host's program is asked where it stands now.
   */
  private askPull(ask = false): void {
    const task = this.row?.task;
    if (!task || !task.branch || task.phase !== 'ready') return;
    const taskId = task.id;
    if (this.pull?.taskId !== taskId) this.pull = { taskId, value: null };
    void api
      .invoke('task:pr', { taskId, ask })
      .then((value) => {
        if (this.pull?.taskId !== taskId) return;
        if (ask && !value.ok && value.message) this.deps.report(value.message);
        this.pull = { taskId, value };
        this.draw();
      })
      .catch(() => undefined);
  }

  /** One of the things done to a pull request: the host's answer is what is shown from then on. */
  private async pullAct(run: (taskId: string) => Promise<TaskPullRequest>): Promise<void> {
    const task = this.row?.task;
    if (!task || this.busy !== null) return;
    this.busy = 'pr';
    this.draw();
    try {
      const value = await run(task.id);
      if (!value.ok && value.message) this.deps.report(value.message);
      if (value.ok) {
        this.pull = { taskId: task.id, value };
        this.proposing = false;
      }
    } catch (error) {
      this.deps.report(error);
    }
    this.busy = null;
    this.refresh(true);
    this.draw();
  }

  /**
   * Asks the task's agent for the words its changes are landed with, once for both: the commit message's subject goes
   * into the commit field, the title and the body into the pull request's fields. What is there is written over only
   * when the answer comes for the task still shown.
   */
  private async writeWords(): Promise<void> {
    const task = this.row?.task;
    if (!task || this.wordsFor !== null) return;
    this.wordsFor = task.id;
    this.draw();
    const answer = await api.invoke('task:words', { taskId: task.id }).catch((error: unknown) => ({ ok: false as const, message: error instanceof Error ? error.message : String(error) }));
    this.wordsFor = null;
    if (this.row?.task.id === task.id) {
      if (answer.ok) {
        this.messageEl.value = answer.commit.split('\n')[0]!.trim();
        this.pullTitleEl.value = answer.title;
        this.pullBodyEl.value = this.row.task.issue ? withClosingLine(answer.body, this.row.task.issue) : answer.body;
      } else this.deps.report(answer.message);
    }
    this.draw();
  }

  private drawPull(): void {
    const task = this.row!.task;
    const value = this.pull?.taskId === task.id ? this.pull.value : null;
    const pr = value?.pr ?? null;
    const orca = ofOrca(task) && task.branch !== null && task.repository;
    const shown = orca || (value !== null && value.available && task.branch !== null && task.phase === 'ready' && (this.proposing || pr !== null));
    const t3 = hosted(task);
    const key = JSON.stringify([task.id, shown, this.proposing, this.pullDraft, pr, this.busy, this.wordsFor, this.threadsWords(task.id), t3, this.reviewing]);
    this.pullEl.hidden = !shown;
    if (key === this.drawn.pull) return;
    this.drawn.pull = key;
    clear(this.pullEl);
    if (!shown) return;
    // An Orca chat's pull requests are Orca's (its own window opens, merges and reviews them): said, with the way there.
    if (orca) {
      this.pullEl.append(
        h(
          'div',
          { class: 'task-pr-line task-pr-orca' },
          h('span', { class: 'task-pr-words' }, 'Pull requests of this chat are opened and merged in Orca.'),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn sm ghost task-open-orca', type: 'button', title: 'Opens Orca, where this chat’s pull request is opened, reviewed and merged', on: { click: () => void api.invoke('hosts:open', { hostId: 'orca' }).catch((error: unknown) => this.deps.report(error)) } }, 'Open Orca'),
        ),
      );
      return;
    }
    const busy = this.busy !== null;
    const button = (label: string, title: string, run: () => void, options: { primary?: boolean; quiet?: boolean; pressed?: boolean } = {}): HTMLButtonElement =>
      h('button', { class: `btn sm${options.primary ? ' primary' : ''}${options.quiet ? ' ghost' : ''}`, type: 'button', title, disabled: busy, attrs: options.pressed === undefined ? {} : { 'aria-pressed': String(options.pressed) }, on: { click: run } }, label);
    if (this.proposing) {
      this.pullEl.append(
        this.pullTitleEl,
        this.pullBodyEl,
        h(
          'div',
          { class: 'task-pr-line' },
          button(this.pullDraft ? 'As a draft' : 'Ready for review', this.pullDraft ? 'Opened as a draft: nobody is asked to review it yet' : 'Opened ready: its reviewers are asked at once', () => ((this.pullDraft = !this.pullDraft), this.draw()), { quiet: true, pressed: this.pullDraft }),
          h('span', { class: 'spacer' }),
          // The agent writes the title and the body from the changes (after the repository's template); they stay to be changed.
          // (T3 Code writes them itself where they are left empty: not asked for from here.)
          ...(t3 ? [] : [button(this.wordsFor === task.id ? 'Writing…' : 'Write it', 'The task’s agent writes the title and the body from its changes', () => void this.writeWords(), { quiet: true })]),
          button('Cancel', 'No pull request', () => ((this.proposing = false), this.draw()), { quiet: true }),
          button('Open it', t3 ? 'Pushes the branch and opens the pull request through T3 Code; the title and the words are yours, T3 Code writes what is left empty' : 'Pushes the branch and opens the pull request on the host', () => void this.pullAct((taskId) => api.invoke('task:pr-create', { taskId, title: this.pullTitleEl.value, body: this.pullBodyEl.value, draft: this.pullDraft })), { primary: true }),
        ),
        ...(t3 ? [h('p', { class: 'task-pr-note' }, 'Through T3 Code: it pushes what is not pushed, opens the pull request on the host and links it to the thread.')] : []),
      );
      return;
    }
    if (!pr) return;
    const open = pr.state === 'open';
    const mergeBtn: HTMLButtonElement | null =
      open && !pr.draft ? button('Merge on the host…', pr.mergeable === false ? 'The host says it does not merge as it stands' : t3 ? 'Merges it on the host through T3 Code, in a way the host allows; asks first, and which way' : 'Merges it on the host in a way the host allows; asks first, and which way', () => {
            // The menu of other ways of merging, if the host allows them, stands under this button.
            const at = mergeBtn!.getBoundingClientRect();
            void this.pullAct((taskId) => api.invoke('task:pr-land', { taskId, x: at.left, y: at.bottom + 4 }));
          }, { primary: pr.review === 'approved' && pr.checks.failed === 0 }) : null;
    this.pullEl.append(
      h(
        'div',
        { class: 'task-pr-line' },
        h('button', { class: 'btn sm ghost task-pr-number', type: 'button', title: 'Opens the pull request as a tab', on: { click: () => void api.invoke('item:open-url', { input: pr.url, background: false }).catch((error: unknown) => this.deps.report(error)) } }, `#${pr.number}`),
        h('span', { class: 'task-pr-words' }, pullRequestWords(pr)),
        h('span', { class: 'spacer' }),
        h('button', { class: 'iconbtn sm', type: 'button', title: 'Ask the host where it stands now', disabled: busy, on: { click: () => this.askPull(true) } }, icon('reload', 12)),
        // Its review threads on lines, read from the host on this press, then shown under their lines in the diff.
        button(this.threadsWords(task.id), 'Reads the comments on its lines from the host and shows them under their lines', () => void this.readThreads(), { quiet: true }),
        // What the host said goes to the task's agent: its failing checks to fix, its review to answer.
        open && task.threadId && pr.failing.length + pr.checks.failed > 0 ? button('Fix Checks', 'Hands the failing checks, by name and address, to the agent, to find out why and fix them', () => void this.handPull('checks')) : null,
        open && task.threadId && (pr.review === 'changes' || pr.reviews.some((review) => review.body.trim() !== '')) ? button('Answer Review', 'Hands what the reviewers said, and their comments on lines (asked of the host now), to the agent, to answer each point', () => void this.handPull('review')) : null,
        open && pr.draft ? button('Ready for review', 'Marks the draft as ready: its reviewers are asked', () => void this.pullAct((taskId) => api.invoke('task:pr-ready', { taskId }))) : null,
        // A review of one's own, submitted through T3 Code (approve, or ask for changes), with its words.
        open && t3 && !this.reviewing ? button('Review…', 'Approve the pull request, or ask for changes, through T3 Code', () => ((this.reviewing = true), this.draw(), this.verdictFieldEl.focus()), { quiet: true }) : null,
        mergeBtn,
      ),
      ...(open && t3 && this.reviewing
        ? [
            h(
              'div',
              { class: 'task-pr-line task-pr-verdict' },
              this.verdictFieldEl,
              button('Approve', 'Approves the pull request on the host, through T3 Code', () => void this.submitReview('approve'), { primary: true }),
              button('Request Changes', 'Asks for changes on the host, through T3 Code (say what in the field)', () => void this.submitReview('request-changes')),
              button('Cancel', 'No review', () => ((this.reviewing = false), this.draw()), { quiet: true }),
            ),
          ]
        : []),
      // What its reviewers wrote, the newest last: read here, answered on the host or by the agent.
      ...pr.reviews.slice(-3).map((review) => h('p', { class: 'task-pr-review' }, h('b', {}, review.author || 'A reviewer'), ` ${review.state === 'approved' ? 'approved' : review.state === 'changes' ? 'asks for changes' : 'wrote'}${review.body.trim() ? `: ${review.body.trim().slice(0, 600)}` : ''}`)),
    );
  }

  /** The review's verdict and words go to the host through T3 Code; the field is emptied once it went. */
  private async submitReview(verdict: 'approve' | 'request-changes'): Promise<void> {
    const body = this.verdictFieldEl.value.trim();
    if (verdict === 'request-changes' && body === '') {
      this.deps.report('Say what should change: the host wants words with a request for changes');
      this.verdictFieldEl.focus();
      return;
    }
    await this.pullAct((taskId) => api.invoke('task:pr-review', { taskId, verdict, body }));
    if (this.busy === null && this.pull?.value?.ok) {
      this.reviewing = false;
      this.verdictFieldEl.value = '';
      this.draw();
    }
  }

  /** Marks the lines picked for a comment, and shows the comment's bar under the diff while there are any. */
  private drawPicked(): void {
    const picked = this.picked;
    for (const el of this.diffEl.querySelectorAll<HTMLElement>('.line')) {
      const at = Number(el.dataset['i']);
      const on = picked !== null && at >= picked.from && at <= picked.to;
      el.classList.toggle('picked', on);
      el.classList.toggle('cursor', at === this.cursor);
      if (el.getAttribute('role') === 'option') el.setAttribute('aria-selected', String(on));
    }
    if (this.cursor !== null) this.diffEl.setAttribute('aria-activedescendant', `task-diff-line-${this.cursor}`);
    else this.diffEl.removeAttribute('aria-activedescendant');
    this.commentEl.hidden = picked === null;
    if (!picked) return;
    // On the host too, where the task has a pull request there; to the conversation where it has one.
    this.hostCommentBtn.hidden = !this.row?.task.pull?.number;
    const conv = this.commentEl.querySelector<HTMLElement>('.task-comment-conv');
    if (conv) conv.hidden = !this.row?.task.threadId;
    const lines = this.diffRows.slice(picked.from, picked.to + 1);
    const numbers = lines.filter((line) => line.line !== null).map((line) => line.line!);
    this.commentWhereEl.textContent = numbers.length === 0 ? 'These lines' : numbers.length === 1 ? `Line ${numbers[0]}` : `Lines ${Math.min(...numbers)}–${Math.max(...numbers)}`;
  }

  /** A press on a line of the diff: it is picked (with Shift, the lines up to it as well). */
  private pickLine(event: MouseEvent): void {
    const task = this.row?.task;
    const el = (event.target as HTMLElement).closest<HTMLElement>('.line');
    if (!(task?.threadId || task?.pull?.number) || !el || el.dataset['i'] === undefined || window.getSelection()?.toString()) return;
    const at = Number(el.dataset['i']);
    if (this.diffRows[at]?.line === null) return;
    // The keyboard goes on from the line pressed.
    this.cursor = at;
    this.picked = event.shiftKey && this.picked ? { from: Math.min(this.picked.from, at), to: Math.max(this.picked.to, at) } : this.picked?.from === at && this.picked.to === at ? null : { from: at, to: at };
    this.drawPicked();
    if (this.picked) this.commentFieldEl.focus({ preventScroll: true });
  }

  /**
   * The diff by the keyboard: the arrows (and Home, End) go from numbered line to line, with Shift the pick goes with
   * them; Return or Space picks the line (or keeps the lines picked) and goes to the comment; Escape lets them go.
   * Nothing moves by itself: the line is kept in sight at once.
   */
  private diffKey(event: KeyboardEvent): void {
    const task = this.row?.task;
    // Typed into a thread's reply, it is words, not a way through the lines.
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if (!(task?.threadId || task?.pull?.number) || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    const numbered = this.diffRows.flatMap((line, index) => (line.line !== null ? [index] : []));
    if (numbered.length === 0) return;
    const step = (to: number): void => {
      const from = this.cursor;
      this.cursor = to;
      if (event.shiftKey) {
        const anchor = this.picked ? (this.picked.from === from ? this.picked.to : this.picked.from) : (from ?? to);
        this.picked = { from: Math.min(anchor, to), to: Math.max(anchor, to) };
      }
      this.drawPicked();
      this.diffEl.querySelector<HTMLElement>(`[data-i="${to}"]`)?.scrollIntoView({ block: 'nearest' });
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

  /** The comment, with where and the lines quoted, goes into the task's conversation's field; nothing is sent. */
  private placeComment(): void {
    const task = this.row?.task;
    const picked = this.picked;
    const path = this.diff?.path;
    const words = this.commentFieldEl.value.trim();
    if (!task?.tabId || !task.threadId || !picked || !path || words === '') return;
    this.deps.comment(task.tabId, lineComment(path, this.diffRows.slice(picked.from, picked.to + 1), words));
    this.commentFieldEl.value = '';
    this.picked = null;
    this.drawPicked();
  }

  // ----- the pull request's review threads --------------------------------

  /** What the threads button says: read or not, how many, how many open. */
  private threadsWords(taskId: string): string {
    const read = this.threads?.taskId === taskId ? this.threads.list : null;
    if (read === null) return 'Threads';
    const open = read.filter((thread) => !thread.resolved).length;
    return read.length === 0 ? 'No Threads' : `${read.length} ${read.length === 1 ? 'Thread' : 'Threads'}${open > 0 && open < read.length ? ` · ${open} Open` : ''}`;
  }

  /** Reads the threads from the host (a press of the user's: nothing is asked of the host otherwise). */
  private async readThreads(): Promise<void> {
    const task = this.row?.task;
    if (!task) return;
    try {
      const { threads, message } = await api.invoke('task:pull-threads', { taskId: task.id });
      if (message) this.deps.report(message);
      this.threads = { taskId: task.id, list: message ? null : threads, message };
    } catch (error) {
      this.deps.report(error);
    }
    this.draw();
  }

  /**
   * The threads of the file shown, each under the line it is on (a line of its side: as it is now, or as it was); those
   * whose lines changed since, or that are on lines the diff does not show, above the diff, marked as such.
   */
  private placeThreads(path: string): void {
    const task = this.row?.task;
    const list = task && this.threads?.taskId === task.id ? (this.threads.list ?? []) : [];
    const mine = list.filter((thread) => thread.path === path);
    if (mine.length === 0) return;
    const away: ReviewThread[] = [];
    for (const thread of mine) {
      const index = thread.line === null ? -1 : this.diffRows.findIndex((row) => row.line === thread.line && row.was === (thread.side === 'LEFT'));
      const at = index < 0 ? null : this.diffEl.querySelector<HTMLElement>(`.line[data-i="${index}"]`);
      // In two columns the card goes under the row of both sides.
      const anchor = at?.closest<HTMLElement>('.split-row') ?? at;
      if (anchor) anchor.after(this.threadCard(thread));
      else away.push(thread);
    }
    if (away.length > 0) this.diffEl.prepend(h('div', { class: 'tthr-away' }, h('p', { class: 'tthr-away-says' }, `${away.length === 1 ? 'A thread' : `${away.length} threads`} on lines that changed since, or are not shown here`), ...away.map((thread) => this.threadCard(thread))));
  }

  /** One thread: who said what; a reply written here; resolved, or opened again. A resolved one is folded until opened. */
  private threadCard(thread: ReviewThread): HTMLElement {
    const task = this.row!.task;
    const folded = thread.resolved && !this.unfolded.has(thread.id);
    const when = (at: string): string => {
      const t = Date.parse(at);
      return Number.isFinite(t) ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    };
    const resolveBtn = h('button', { class: 'btn sm ghost tthr-resolve', type: 'button', title: thread.resolved ? 'Opens the thread again on the host' : 'Marks the thread resolved on the host' }, thread.resolved ? 'Unresolve' : 'Resolve');
    resolveBtn.addEventListener('click', () => {
      resolveBtn.disabled = true;
      void api.invoke('task:pull-resolve', { taskId: task.id, threadId: thread.id, resolved: !thread.resolved }).then(
        ({ ok, message }) => (ok ? void this.readThreads() : (this.deps.report(message), (resolveBtn.disabled = false))),
        (error: unknown) => (this.deps.report(error), (resolveBtn.disabled = false)),
      );
    });
    const head = h(
      'div',
      { class: 'tthr-head' },
      h('button', { class: 'tthr-fold', type: 'button', attrs: { 'aria-expanded': String(!folded) }, title: folded ? 'Shows the thread' : thread.resolved ? 'Folds the thread' : '', disabled: !thread.resolved, on: { click: () => (this.unfolded.has(thread.id) ? this.unfolded.delete(thread.id) : this.unfolded.add(thread.id), this.draw()) } },
        icon(thread.resolved ? 'check' : 'note', 12),
        h('span', {}, `${thread.resolved ? 'Resolved · ' : ''}${thread.outdated ? 'Outdated · ' : ''}${thread.comments.length} ${thread.comments.length === 1 ? 'comment' : 'comments'}${thread.line !== null ? ` · line ${thread.line}${thread.side === 'LEFT' ? ' (as it was)' : ''}` : ''}`),
      ),
      resolveBtn,
    );
    const card = h('div', { class: `tthr${thread.resolved ? ' resolved' : ''}`, dataset: { thread: thread.id } }, head);
    if (folded) return card;
    for (const comment of thread.comments)
      card.append(h('div', { class: 'tthr-c' }, h('div', { class: 'tthr-who' }, h('b', {}, comment.author), h('span', {}, when(comment.at))), h('div', { class: 'tthr-body' }, comment.body)));
    const field = h('input', { class: 'tthr-field', type: 'text', placeholder: 'Reply', spellcheck: true, attrs: { 'aria-label': 'Your reply in the thread', maxlength: '20000' } });
    field.value = this.replies.get(thread.id) ?? '';
    field.addEventListener('input', () => this.replies.set(thread.id, field.value));
    const send = (): void => {
      const words = field.value.trim();
      // GitHub answers a thread through its first comment (a reply to a reply is not one of its ways).
      const first = thread.comments[0];
      if (words === '' || !first) return;
      void api.invoke('task:pull-reply', { taskId: task.id, commentId: first.id, body: words }).then(
        ({ ok, message }) => {
          if (ok) {
            this.replies.delete(thread.id);
            void this.readThreads();
          } else if (message) this.deps.report(message);
        },
        (error: unknown) => this.deps.report(error),
      );
    };
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        send();
      }
    });
    card.append(h('div', { class: 'tthr-reply' }, field, h('button', { class: 'btn sm', type: 'button', on: { click: send } }, 'Reply')));
    return card;
  }

  /** The comment on the lines picked, written on the pull request on the host: the last line's side, from the first of that side. */
  private async commentOnHost(): Promise<void> {
    const task = this.row?.task;
    const picked = this.picked;
    const path = this.diff?.path;
    const words = this.commentFieldEl.value.trim();
    if (!task?.pull?.number || !picked || !path || words === '') return;
    const rows = this.diffRows.slice(picked.from, picked.to + 1).filter((row) => row.line !== null);
    const last = rows.at(-1);
    if (!last || last.line === null) return;
    const first = rows.find((row) => row.was === last.was)!;
    try {
      const { ok, message } = await api.invoke('task:pull-comment', { taskId: task.id, path, line: last.line, startLine: first.line !== null && first.line < last.line ? first.line : null, side: last.was ? 'LEFT' : 'RIGHT', body: words });
      if (!ok) {
        if (message) this.deps.report(message);
        return;
      }
      this.commentFieldEl.value = '';
      this.picked = null;
      this.drawPicked();
      await this.readThreads();
    } catch (error) {
      this.deps.report(error);
    }
  }

  /** Hands the pull request's failing checks or its review to the task's agent; its conversation comes to the front. */
  private async handPull(what: 'checks' | 'review'): Promise<void> {
    const task = this.row?.task;
    if (!task) return;
    try {
      await api.invoke('task:pr-hand', { taskId: task.id, what });
      if (task.tabId) await api.invoke('item:activate', { itemId: task.tabId });
    } catch (error) {
      this.deps.report(error);
    }
  }

  /** Shows what one turn of a conversation changed (the count under that turn asked). */
  showTurn(taskId: string | null, threadId: string, turnId: string): void {
    if (taskId) this.taskId = taskId;
    this.tab = 'changes';
    this.diff = null;
    this.committing = false;
    this.turn = { threadId, turnId, files: null };
    if (this.last) this.render(this.last);
    // The task as a whole is read as well: where it stands, and what can be done with it.
    this.refresh(true);
    void api
      .invoke('agent:turn-files', { threadId, turnId })
      .then((files) => {
        if (this.turn?.turnId !== turnId) return;
        this.turn = { threadId, turnId, files };
        this.draw();
        const first = files[0];
        if (first) void this.loadTurnDiff(first.path);
      })
      .catch((error: unknown) => this.deps.report(error));
  }

  private async loadTurnDiff(path: string): Promise<void> {
    const turn = this.turn;
    const taskId = this.taskId;
    if (!turn || !taskId) return;
    this.diff = { taskId, path, untracked: false, text: null };
    this.draw();
    try {
      const { diff } = await api.invoke('agent:turn-diff', { threadId: turn.threadId, turnId: turn.turnId, path });
      if (this.turn === turn && this.diff?.path === path) this.diff = { taskId, path, untracked: false, text: diff };
    } catch (error) {
      this.deps.report(error);
    }
    this.draw();
  }

  focus(): void {
    (this.filesEl.querySelector<HTMLElement>('.task-file') ?? this.actionsEl.querySelector<HTMLElement>('button:not([disabled])') ?? this.titleEl).focus({ preventScroll: true });
  }

  render(state: UiState): void {
    this.last = state;
    const snap = state.snapshot;
    const space = snap?.spaces.find((s) => s.id === snap.activeSpaceId);
    const active = space?.activeItemId ? snap?.items[space.activeItemId] : undefined;
    const front = taskOfItem(state.tasks, active);
    // The task in front is the one shown; with another kind of tab in front (the page it is checked against) the last one
    // stays. A review in a window of its own keeps the task it was opened for.
    if (front && front.id !== this.taskId && this.deps.solo !== true) {
      this.taskId = front.id;
      this.diff = null;
      this.turn = null;
      this.forgetReading();
      this.committing = false;
      if (this.open) this.refresh(true);
    }
    const task = state.tasks.find((candidate) => candidate.id === this.taskId) ?? null;
    if (!task) this.taskId = null;
    const before = this.row?.task.id === task?.id ? this.row?.status.kind : undefined;
    if (task) {
      const session = task.sessionId ? (state.sessions.find((s) => s.id === task.sessionId) ?? null) : null;
      const thread = task.threadId ? (state.threads.find((t) => t.id === task.threadId) ?? null) : null;
      // Until the review has read the changes itself, what the sidebar's mark was made from: the two say the same from the first moment.
      const changes = this.changes?.taskId === task.id ? this.changes.value : state.taskChanges[task.id];
      this.row = { task, session, thread, status: taskStatus(task, session, changes, session !== null && state.attention.includes(session.id), thread), front: front?.id === task.id };
      // An agent that has just stopped working may have changed something: read it now, not at the next tick.
      if (this.open && before === 'working' && this.row.status.kind !== 'working') this.refresh(true);
    } else this.row = null;
    this.draw();
  }

  /** A conversation is always there to be gone on with; an agent in a terminal is there while its program holds the terminal. */
  private agentThere(row: { task: Task; session: PtySessionInfo | null }): boolean {
    if (row.task.threadId) return true;
    const session = row.session;
    return session !== null && session.status !== 'exited' && !(session.ai === null && session.status === 'idle');
  }

  // ----- what the task changed --------------------------------------------------------

  private refresh(fresh: boolean): void {
    const taskId = this.taskId;
    const task = this.last?.tasks.find((candidate) => candidate.id === taskId);
    if (!taskId || !task || task.phase !== 'ready' || !task.repository) return;
    void api
      .invoke('task:changes', { taskId, fresh })
      .then((value) => {
        if (this.taskId !== taskId) return;
        const said = JSON.stringify(value);
        if (this.changes?.taskId === taskId && this.changes.said === said) return;
        const moved = this.changes?.taskId === taskId;
        this.changes = { taskId, value, said };
        // The changes moved on: whether its guide and its review are stale is asked again.
        if (moved) {
          this.askGuide();
          this.askFindings();
        }
        // The file whose diff is shown may have changed again, or be gone. (A turn's own diff does not change.)
        if (this.diff?.taskId === taskId && !this.turn && !this.diff.sha) {
          const still = value?.files.find((file) => file.path === this.diff!.path);
          if (still) void this.loadDiff(taskId, still.path, still.untracked);
          else this.diff = null;
        }
        if (this.last) this.render(this.last);
      })
      .catch(() => undefined); // a task that went while it was asked about
  }

  private async loadDiff(taskId: string, path: string, untracked: boolean): Promise<void> {
    // Choosing a commit: what the commit would take, exactly (whitespace shown), so that each change can be left out.
    const head = this.committing && !untracked;
    if (this.diff?.taskId !== taskId || this.diff.path !== path || (this.diff.head === true) !== head) this.diff = { taskId, path, untracked, text: null, ...(head ? { head } : {}) };
    this.draw();
    try {
      const { diff } = await api.invoke('task:diff', { taskId, path, untracked, ignoreSpace: head ? false : this.look.ignoreSpace, ...(head ? { sinceHead: true } : {}) });
      if (this.diff?.taskId === taskId && this.diff.path === path && (this.diff.head === true) === head) this.diff = { taskId, path, untracked, text: diff, ...(head ? { head } : {}) };
    } catch (error) {
      this.deps.report(error);
    }
    this.draw();
  }

  // ----- what is done with it ---------------------------------------------------------

  private async act(what: string, run: () => Promise<{ ok: boolean; message: string }>): Promise<boolean> {
    if (this.busy !== null) return false;
    this.busy = what;
    this.draw();
    let ok = false;
    try {
      const result = await run();
      ok = result.ok;
      if (result.message) this.deps.report(result.message);
    } catch (error) {
      this.deps.report(error);
    }
    this.busy = null;
    this.refresh(true);
    this.draw();
    return ok;
  }

  /** The task's change to one file taken back, asked first (what the agent wrote there is gone from the worktree). */
  private async takeBackFile(taskId: string, file: string, anchor: HTMLElement): Promise<void> {
    const yes = await confirmed(destroyQuestion({ icon: 'history', title: `Take back the task’s change to ${file}?`, detail: 'The file goes back to how it was when the task began. It is not committed until the next commit.', deed: 'Take It Back' }), () => anchor);
    if (!yes) return;
    if (await this.act('back', () => api.invoke('task:take-back-file', { taskId, path: file }))) this.refresh(true);
  }

  /** One change of a file taken back, asked first as a file's is (what the agent wrote there is gone from the worktree). */
  private async takeBackHunk(taskId: string, file: string, header: string, anchor: HTMLElement): Promise<void> {
    const at = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(header)?.[1];
    const yes = await confirmed(destroyQuestion({ icon: 'history', title: `Take back this change to ${file}${at ? ` at line ${at}` : ''}?`, detail: 'Its lines go back to how they were when the task began; the rest of the file stays. It is not committed until the next commit.', deed: 'Take It Back' }), () => anchor);
    if (!yes) return;
    if (await this.act('back', () => api.invoke('task:take-back-hunk', { taskId, path: file, hunk: header }))) {
      this.refresh(true);
      if (this.diff?.taskId === taskId && this.diff.path === file) void this.loadDiff(taskId, file, false);
    }
  }

  private async commit(): Promise<void> {
    const task = this.row?.task;
    if (!task || !this.committing) return;
    const message = this.messageEl.value;
    // The files left out stay as they are; the others are committed.
    const changed = this.changes?.taskId === task.id ? (this.changes.value?.files ?? []) : [];
    // A file some of whose changes are left out goes in part: its changes but those (shown since the branch's last commit).
    const partial = [...this.leftOutHunks].filter(([file, heads]) => heads.size > 0 && !this.leftOut.has(file) && changed.some((entry) => entry.path === file && !entry.untracked)).map(([file, heads]) => ({ path: file, leave: [...heads] }));
    const files = this.leftOut.size > 0 || partial.length > 0 ? changed.map((file) => file.path).filter((file) => !this.leftOut.has(file) && !partial.some((part) => part.path === file)) : undefined;
    if (await this.act('commit', () => api.invoke('task:commit', { taskId: task.id, message, ...(files ? { files } : {}), ...(partial.length > 0 ? { partial } : {}) }))) {
      this.committing = false;
      this.leftOut.clear();
      this.leftOutHunks.clear();
      this.messageEl.value = '';
      this.draw();
    }
  }

  // ----- drawing ----------------------------------------------------------------------

  private draw(): void {
    const row = this.row;
    this.bodyEl.hidden = row === null;
    this.emptyEl.hidden = row !== null;
    if (!row) return;
    // A commit begun or ended: the file shown is read again, as the commit would take it or as the review shows it.
    const shownDiff = this.diff;
    if (shownDiff && shownDiff.taskId === row.task.id && shownDiff.sha === undefined && !shownDiff.untracked && shownDiff.text !== null && (shownDiff.head === true) !== this.committing) void this.loadDiff(shownDiff.taskId, shownDiff.path, shownDiff.untracked);
    this.drawHead();
    this.drawSync();
    this.drawTabs();
    this.drawHistory();
    this.drawRace();
    this.drawPromote();
    this.drawTools();
    this.drawFiles();
    this.drawDiffHead();
    // Its guide is asked once for the task that came to be shown (and again when its changes move on).
    if (this.open && row.task.repository && this.guide?.taskId !== row.task.id) this.askGuide();
    this.drawGuide();
    if (this.open && row.task.repository && this.findings?.taskId !== row.task.id) this.askFindings();
    this.drawFindings();
    // Where the task's pull request stands is asked once for the task that came to be shown.
    if (this.open && row.task.branch && this.pull?.taskId !== row.task.id) this.askPull();
    this.drawPull();
    this.drawHand();
    this.drawActions();
  }

  private drawHead(): void {
    const row = this.row!;
    const { task, status, session } = row;
    const preset = hosted(task) ? 'T3 Code' : ofOrca(task) ? 'Orca' : (this.presets.find((p) => p.id === task.presetId)?.name ?? task.presetId);
    void session;
    const there = this.agentThere(row);
    const key = JSON.stringify([task.id, task.title, task.branch, task.base, task.root, task.note, status, preset, there, row.front, task.issue ?? null, this.isQuick(task)]);
    if (key === this.drawn.head) return;
    this.drawn.head = key;
    clear(this.issueEl);
    this.issueEl.hidden = !task.issue;
    if (task.issue) {
      this.issueEl.append(icon('circle', 12), h('span', { class: 'task-from-issue-name' }, task.issue.name), h('span', { class: 'task-from-issue-title' }, task.issue.title));
      this.issueEl.title = `Opens the issue it was started from as a tab: ${task.issue.url}`;
    }
    // Not while it is being typed into: a redraw for another reason must not take the words away.
    if (document.activeElement !== this.titleEl) this.titleEl.value = task.title;
    this.titleEl.title = task.prompt === '' ? task.title : task.prompt.length > 600 ? `${task.prompt.slice(0, 600)}…` : task.prompt;
    const project = task.root.split('/').filter(Boolean).pop() ?? task.root;
    // A quick chat's folder is one of Mozel's: no project, and nothing of a project's to name.
    // A branch is named in the row under (drawSync), with where it stands against its remote.
    this.metaEl.textContent = this.isQuick(task) ? [preset, 'no project'].join(' · ') : [preset, project, ...(task.branch ? [] : ['in the project’s own folder'])].join(' · ');
    this.metaEl.title = shortenPath(task.folder, this.deps.homeDir());
    this.statusEl.textContent = status.text;
    this.statusEl.className = `task-status ${status.kind}`;
    // "2 files" is said by the list below, in full.
    this.statusEl.hidden = status.kind === 'review';
    this.noteEl.textContent = task.note ?? '';
    this.noteEl.hidden = this.noteEl.textContent === '';
    // Its agent is on the stage when its tab is in front: nothing to offer then. Else the way to it, or a new start.
    clear(this.tabBtn);
    // In a window of its own the main window may be behind: the way to the tab stays.
    this.tabBtn.hidden = there && row.front && this.deps.solo !== true;
    this.tabBtn.append(icon(!there ? 'reload' : task.threadId ? 'spark' : 'terminal', 13), there ? 'Show its tab' : 'Start again');
    this.tabBtn.title = there ? 'Brings its agent’s tab to the front' : 'Starts its agent again in its folder, in its tab';
  }

  private drawFiles(): void {
    const { task } = this.row!;
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    const scope = this.scope?.taskId === task.id ? this.scope.sha : null;
    const search = this.search?.taskId === task.id && this.search.query !== '' ? this.search : null;
    const commit = scope !== null && this.commits?.taskId === task.id ? (this.commits.list?.find((one) => one.sha === scope) ?? null) : null;
    const key = JSON.stringify([task.id, changes ?? null, this.diff?.taskId === task.id ? this.diff.path : null, task.repository, this.isQuick(task), task.phase, this.turn, this.committing ? [[...this.leftOut], [...this.leftOutHunks].map(([file, heads]) => [file, heads.size])] : null, this.busy, scope, commit?.sha ?? null, search, task.viewed ?? null]);
    const diffKey = JSON.stringify([this.diff?.taskId === task.id ? this.diff : null, this.look.split, this.threads?.taskId === task.id ? this.threads.list : null, [...this.unfolded]]);
    if (key !== this.drawn.files) {
      this.drawn.files = key;
      clear(this.filesEl);
      const turn = this.turn;
      if (search && !turn) this.drawHits(task, search);
      else if (scope !== null && !turn) this.drawCommitFiles(task, scope, commit);
      else if (turn) {
        // One turn's own changes, between how the folder stood before it and after it.
        const n = turn.files?.length ?? 0;
        this.filesEl.appendChild(
          h(
            'p',
            { class: 'task-count task-turn' },
            h('span', {}, turn.files === null ? 'Reading…' : n === 0 ? 'This turn changed nothing.' : `This turn · ${n} ${n === 1 ? 'file' : 'files'}`),
            h('button', { class: 'btn sm ghost', type: 'button', title: 'Everything the task changed against where it started', on: { click: () => this.show(task.id) } }, 'All of the task'),
          ),
        );
        for (const file of turn.files ?? []) {
          const shown = this.diff?.taskId === task.id && this.diff.path === file.path;
          this.filesEl.appendChild(
            h(
              'button',
              { class: `task-file${shown ? ' shown' : ''}`, type: 'button', title: file.path, attrs: { 'aria-pressed': String(shown) }, on: { click: () => void this.loadTurnDiff(file.path) } },
              h('span', { class: `letter ${file.status}` }, file.status),
              h('span', { class: 'path' }, h('bdi', {}, file.path)),
            ),
          );
        }
      } else if (!task.repository) {
        // A quick chat says what it can become above, where its changes would be listed.
        if (!this.isQuick(task)) this.filesEl.appendChild(h('p', { class: 'task-nothing' }, 'Not a Git repository: nothing to compare.'));
      } else if (changes === undefined) this.filesEl.appendChild(h('p', { class: 'task-nothing' }, 'Reading…'));
      else if (!changes || changes.files.length === 0) this.filesEl.appendChild(h('p', { class: 'task-nothing' }, changes && changes.behind > 0 ? `Nothing changed yet · ${task.base ?? 'the base'} is ${changes.behind} ${changes.behind === 1 ? 'commit' : 'commits'} ahead` : 'Nothing changed yet.'));
      else {
        const n = changes.files.length;
        this.filesEl.appendChild(
          h('p', { class: 'task-count' }, `${n} ${n === 1 ? 'file' : 'files'} changed${changes.ahead > 0 ? ` · ${changes.ahead} ${changes.ahead === 1 ? 'commit' : 'commits'}` : ''}${changes.dirty > 0 ? ` · ${changes.dirty} not committed` : ''}${changes.behind > 0 ? ` · ${task.base ?? 'the base'} is ${changes.behind} ${changes.behind === 1 ? 'commit' : 'commits'} ahead` : ''}`),
        );
        // Where bringing the base in would meet a conflict (asked of Git without a merge): said before the press.
        const clash = changes.conflicts ?? [];
        if (clash.length > 0) {
          const names = clash.length <= 3 ? clash.join(', ') : `${clash.slice(0, 3).join(', ')} and ${clash.length - 3} more`;
          this.filesEl.appendChild(h('p', { class: 'task-conflicts', title: clash.join('\n') }, icon('alert', 12), h('span', {}, `Bringing in ${task.base ?? 'the base'} would conflict in ${names}`)));
        }
        for (const file of changes.files) {
          const shown = this.diff?.taskId === task.id && this.diff.path === file.path;
          const letter = file.status === '?' ? 'A' : file.status;
          // Looked at in the review, and not changed since: dimmer, with its mark.
          const seen = file.hash !== undefined && task.viewed?.[file.path] === file.hash;
          const row = h(
            'button',
            { class: `task-file${shown ? ' shown' : ''}${seen ? ' viewed' : ''}`, type: 'button', title: seen ? `${file.path} · viewed` : file.path, attrs: { 'aria-pressed': String(shown) }, on: { click: () => void this.loadDiff(task.id, file.path, file.untracked) } },
            h('span', { class: `letter ${letter}` }, letter),
            h('span', { class: 'path' }, h('bdi', {}, file.path)),
            seen ? h('span', { class: 'task-file-seen', attrs: { 'aria-label': 'viewed' } }, icon('check', 11)) : null,
          );
          // While committing: a box to leave the file out. On a task with a branch: its change to the file taken back.
          const pick = this.committing
            ? h('input', {
                class: 'task-file-pick',
                type: 'checkbox',
                checked: !this.leftOut.has(file.path),
                attrs: { 'aria-label': `Commit ${file.path}` },
                on: {
                  change: (event) => {
                    if ((event.target as HTMLInputElement).checked) this.leftOut.delete(file.path);
                    else this.leftOut.add(file.path);
                    this.draw();
                  },
                },
              })
            : null;
          // Some of its changes left out: the box says so (neither all nor none).
          if (pick instanceof HTMLInputElement && !this.leftOut.has(file.path) && (this.leftOutHunks.get(file.path)?.size ?? 0) > 0) pick.indeterminate = true;
          const back =
            task.branch && task.baseCommit && task.phase === 'ready'
              ? h('button', { class: 'iconbtn sm task-file-back', type: 'button', title: `Take the task’s change to ${file.path} back`, disabled: this.busy !== null, attrs: { 'aria-label': `Take back ${file.path}` }, on: { click: (event) => void this.takeBackFile(task.id, file.path, event.currentTarget as HTMLElement) } }, icon('undo', 12))
              : null;
          this.filesEl.appendChild(h('div', { class: 'task-file-line' }, ...(pick ? [pick] : []), row, ...(back ? [back] : [])));
        }
      }
    }
    if (diffKey !== this.drawn.diff) {
      this.drawn.diff = diffKey;
      clear(this.diffEl);
      const diff = this.diff?.taskId === task.id ? this.diff : null;
      this.diffEl.hidden = diff === null;
      if (diff?.text === null) this.diffEl.textContent = 'Reading…';
      else if (diff) {
        this.diffRows = numberedDiffLines(diff.text).filter((line) => line.kind !== 'meta');
        this.picked = null;
        this.cursor = null;
        if (this.diffRows.length === 0) this.diffEl.textContent = this.look.ignoreSpace && !this.turn ? 'Only whitespace changed here, and Hide Whitespace leaves it out.' : 'No difference to show (a file that is not text, or one that is empty).';
        // A task whose agent Mozel draws, or with a pull request: a line is picked by a press (more with Shift), to be commented on.
        const commentable = task.threadId !== null || Boolean(task.pull?.number);
        this.diffEl.classList.toggle('commentable', commentable);
        // By the keyboard too: the diff is a list of its numbered lines, gone through with the arrows.
        this.diffEl.tabIndex = commentable ? 0 : -1;
        if (commentable) this.diffEl.setAttribute('role', 'listbox');
        else this.diffEl.removeAttribute('role');
        if (commentable) this.diffEl.setAttribute('aria-multiselectable', 'true');
        this.drawRows(diff.path, commentable);
        this.placeThreads(diff.path);
        this.drawPicked();
        this.bringFound(diff.path);
      }
    }
    this.markGuide();
  }

  // ----- reading the changes ---------------------------------------------------

  /** How a diff is shown, as Settings keeps it: drawn again, and read again where whitespace is now left out or not. */
  setLook(look: { split: boolean; ignoreSpace: boolean }): void {
    if (look.split === this.look.split && look.ignoreSpace === this.look.ignoreSpace) return;
    const reread = look.ignoreSpace !== this.look.ignoreSpace;
    this.look = { ...look };
    this.drawn.diff = '';
    this.drawn.diffHead = '';
    const diff = this.diff;
    if (reread && diff && !this.turn) {
      if (diff.sha) void this.loadCommitDiff(diff.taskId, diff.sha, diff.path);
      else void this.loadDiff(diff.taskId, diff.path, diff.untracked);
    } else if (this.row) this.draw();
  }

  /** Another task came to be shown: what was being read of the last one goes. */
  private forgetReading(): void {
    this.scope = null;
    this.search = null;
    this.found = null;
    this.searchEl.value = '';
  }

  private runSearch(): void {
    const taskId = this.taskId;
    if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
    this.searchTimer = null;
    if (!taskId) return;
    const query = this.searchEl.value.trim();
    if (query === '') {
      this.search = null;
      this.draw();
      return;
    }
    this.search = { taskId, query, hits: null, more: false };
    this.draw();
    void api
      .invoke('task:search', { taskId, query: query.slice(0, 200) })
      .then(({ hits, more }) => {
        if (this.search?.taskId !== taskId || this.search.query !== query) return;
        this.search = { taskId, query, hits, more };
        this.draw();
      })
      .catch((error: unknown) => this.deps.report(error));
  }

  /** The commit to read by itself, the search, and how many of the files were looked at. */
  private drawTools(): void {
    const { task } = this.row!;
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    // Its commits are asked for once there are any, and again when there are more.
    const ahead = changes?.ahead ?? 0;
    if (task.branch && ahead > 0 && (this.commits?.taskId !== task.id || this.commits.ahead !== ahead)) {
      const taskId = task.id;
      this.commits = { taskId, ahead, list: null };
      void api
        .invoke('task:commits', { taskId })
        .then((list) => {
          if (this.commits?.taskId !== taskId || this.commits.ahead !== ahead) return;
          this.commits = { taskId, ahead, list };
          this.draw();
        })
        .catch(() => undefined);
    }
    const list = this.commits?.taskId === task.id ? this.commits.list : null;
    const scope = this.scope?.taskId === task.id ? this.scope.sha : null;
    const files = changes?.files ?? [];
    const seen = files.filter((file) => file.hash !== undefined && task.viewed?.[file.path] === file.hash).length;
    const key = JSON.stringify([task.id, task.repository, this.turn !== null, list?.map((one) => [one.sha, one.subject]) ?? null, scope, files.length, seen]);
    if (key === this.drawn.tools) return;
    this.drawn.tools = key;
    clear(this.toolsEl);
    this.toolsEl.hidden = !task.repository || this.turn !== null;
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
        this.scope = { taskId: task.id, sha: pick.value === '' ? null : pick.value };
        this.diff = null;
        this.draw();
      });
      this.toolsEl.append(pick);
    }
    this.toolsEl.append(this.searchEl);
    if (scope === null && files.length > 0 && seen > 0) this.toolsEl.append(h('span', { class: 'task-viewed-count' }, `${seen} of ${files.length} viewed`));
  }

  /** The files of one of the task's commits: each opens its change in that commit. */
  private drawCommitFiles(task: Task, sha: string, commit: TaskCommit | null): void {
    if (!commit) {
      this.filesEl.append(h('p', { class: 'task-nothing' }, 'Reading…'));
      return;
    }
    const n = commit.files.length;
    this.filesEl.append(h('p', { class: 'task-count', title: commit.subject }, `${sha.slice(0, 7)} · ${commit.subject} · ${n} ${n === 1 ? 'file' : 'files'}`));
    for (const file of commit.files) {
      const shown = this.diff?.taskId === task.id && this.diff.sha === sha && this.diff.path === file.path;
      this.filesEl.append(
        h(
          'button',
          { class: `task-file${shown ? ' shown' : ''}`, type: 'button', title: file.path, attrs: { 'aria-pressed': String(shown) }, on: { click: () => void this.loadCommitDiff(task.id, sha, file.path) } },
          h('span', { class: `letter ${file.status}` }, file.status),
          h('span', { class: 'path' }, h('bdi', {}, file.path)),
        ),
      );
    }
  }

  /** The lines that hold what was looked for: where each is, and the line with the words marked. */
  private drawHits(task: Task, search: { query: string; hits: DiffHit[] | null; more: boolean }): void {
    if (search.hits === null) {
      this.filesEl.append(h('p', { class: 'task-nothing' }, 'Looking…'));
      return;
    }
    const n = search.hits.length;
    this.filesEl.append(h('p', { class: 'task-count', attrs: { role: 'status' } }, n === 0 ? `No changed line holds “${search.query}”` : `${search.more ? `The first ${n}` : n} ${n === 1 ? 'line holds' : 'lines hold'} “${search.query}”`));
    const needle = search.query.toLocaleLowerCase();
    for (const hit of search.hits) {
      const at = hit.text.toLocaleLowerCase().indexOf(needle);
      const words = at < 0 ? [hit.text] : [hit.text.slice(0, at), h('mark', {}, hit.text.slice(at, at + search.query.length)), hit.text.slice(at + search.query.length)];
      this.filesEl.append(
        h(
          'button',
          { class: `task-hit ${hit.kind}`, type: 'button', title: `${hit.path}, ${hit.kind === 'del' ? 'was line' : 'line'} ${hit.line}`, on: { click: () => this.openHit(task.id, hit) } },
          h('span', { class: 'task-hit-where' }, h('bdi', {}, hit.path), `:${hit.line}${hit.kind === 'del' ? ' (removed)' : hit.kind === 'add' ? ' (added)' : ''}`),
          h('span', { class: 'task-hit-text' }, ...words),
        ),
      );
    }
  }

  /** A hit pressed: its file's change is shown (all of the task's), with the line brought into sight and marked. */
  private openHit(taskId: string, hit: DiffHit): void {
    this.found = { path: hit.path, line: hit.line, was: hit.kind === 'del' };
    if (this.diff?.taskId === taskId && this.diff.path === hit.path && !this.diff.sha && this.diff.text !== null) {
      this.drawn.diff = '';
      this.draw();
    } else void this.loadDiff(taskId, hit.path, hit.untracked);
  }

  /** The line a hit named, marked and brought into sight (at once from the keyboard, gently from a press). */
  private bringFound(path: string): void {
    const found = this.found;
    if (!found || found.path !== path) return;
    this.found = null;
    const index = this.diffRows.findIndex((row) => row.line === found.line && row.was === found.was && row.kind !== 'hunk');
    const el = index < 0 ? null : this.diffEl.querySelector<HTMLElement>(`[data-i="${index}"]`);
    if (!el) return;
    for (const one of this.diffEl.querySelectorAll<HTMLElement>(`[data-i="${index}"]`)) one.classList.add('found');
    el.scrollIntoView({ block: 'center', behavior: keyboardDriven() ? 'auto' : 'smooth' });
  }

  private async loadCommitDiff(taskId: string, sha: string, path: string): Promise<void> {
    this.diff = { taskId, path, untracked: false, text: null, sha };
    this.draw();
    try {
      const { diff } = await api.invoke('task:commit-diff', { taskId, sha, path, ignoreSpace: this.look.ignoreSpace });
      if (this.diff?.taskId === taskId && this.diff.sha === sha && this.diff.path === path) this.diff = { taskId, path, untracked: false, text: diff, sha };
    } catch (error) {
      this.deps.report(error);
    }
    this.draw();
  }

  /** The shown file's bar: where it is, Viewed (all of the task's changes), one column or two, whitespace left out or not. */
  private drawDiffHead(): void {
    const task = this.row!.task;
    const diff = this.diff?.taskId === task.id ? this.diff : null;
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    const file = diff && !diff.sha && !this.turn ? changes?.files.find((one) => one.path === diff.path) : undefined;
    const seen = file?.hash !== undefined && task.viewed?.[file.path] === file.hash;
    const key = JSON.stringify([task.id, diff?.path ?? null, diff?.sha ?? null, this.turn !== null, file?.hash ?? null, seen, this.look]);
    if (key === this.drawn.diffHead) return;
    this.drawn.diffHead = key;
    clear(this.diffHeadEl);
    this.diffHeadEl.hidden = diff === null;
    if (!diff) return;
    const mode = (split: boolean, label: string, says: string): HTMLButtonElement =>
      h(
        'button',
        {
          class: `seg${this.look.split === split ? ' on' : ''}`,
          type: 'button',
          title: says,
          attrs: { role: 'radio', 'aria-checked': String(this.look.split === split) },
          on: { click: () => void api.invoke('settings:set', { reviewSplit: split }).catch((error: unknown) => this.deps.report(error)) },
        },
        label,
      );
    const viewed =
      file?.hash !== undefined
        ? h(
            'label',
            { class: 'task-viewed', title: 'Marks the file as looked at: it is dimmed in the list until it changes again' },
            h('input', {
              type: 'checkbox',
              checked: seen,
              on: { change: (event) => this.markViewed(task, file, (event.target as HTMLInputElement).checked) },
            }),
            'Viewed',
          )
        : null;
    this.diffHeadEl.append(
      h('span', { class: 'task-diff-path', title: diff.path }, h('bdi', {}, diff.path)),
      // The file itself, in the app the system has for it: to read it whole or change it by hand.
      h('button', { class: 'btn sm ghost task-open-file', type: 'button', title: 'Open the file in the app your Mac has for it', on: { click: () => void api.invoke('task:open-file', { taskId: task.id, path: diff.path }).catch((error: unknown) => this.deps.report(error)) } }, 'Open the File'),
      ...(viewed ? [viewed] : []),
      h(
        'button',
        {
          class: `btn sm ghost task-space${this.look.ignoreSpace ? ' on' : ''}`,
          type: 'button',
          disabled: this.turn !== null,
          title: this.turn !== null ? 'A turn’s own changes are shown as they were made' : this.look.ignoreSpace ? 'Changes of whitespace alone are left out: show them' : 'Leave out changes of whitespace alone',
          attrs: { 'aria-pressed': String(this.look.ignoreSpace) },
          on: { click: () => void api.invoke('settings:set', { reviewIgnoreSpace: !this.look.ignoreSpace }).catch((error: unknown) => this.deps.report(error)) },
        },
        'Hide Whitespace',
      ),
      h('div', { class: 'segmented task-diff-mode', attrs: { role: 'radiogroup', 'aria-label': 'How the change is shown' } }, mode(false, 'Unified', 'One column: what was above what is'), mode(true, 'Split', 'Two columns: what was beside what is')),
    );
  }

  /** A file looked at, or not: kept with the task. Marked, the next file not yet looked at is shown. */
  private markViewed(task: Task, file: TaskFile, on: boolean): void {
    void api.invoke('task:viewed', { taskId: task.id, path: file.path, hash: on ? file.hash! : null }).catch((error: unknown) => this.deps.report(error));
    if (!on) return;
    const files = (this.changes?.taskId === task.id ? this.changes.value?.files : undefined) ?? [];
    const at = files.findIndex((one) => one.path === file.path);
    const next = [...files.slice(at + 1), ...files.slice(0, Math.max(0, at))].find((one) => one.hash === undefined || task.viewed?.[one.path] !== one.hash);
    if (next) void this.loadDiff(task.id, next.path, next.untracked);
  }

  /** The rows of the diff: their numbers beside them, the code in its colours; in one column or two. */
  private drawRows(path: string, commentable: boolean): void {
    const rows = this.diffRows;
    const numbers = rowNumbers(rows);
    const colours = colourRows(path, rows);
    const width = String(Math.max(1, ...numbers.map((n) => Math.max(n.old ?? 0, n.now ?? 0)))).length;
    const pad = (n: number | null): string => (n === null ? '' : String(n)).padStart(width, ' ');
    const split = this.look.split;
    this.diffEl.classList.toggle('split', split);
    this.diffEl.style.setProperty('--gutter', String(split ? width : width * 2 + 1));
    const cell = (index: number, side: 'both' | 'was' | 'now', named: boolean): HTMLElement => {
      const line = rows[index]!;
      const n = numbers[index]!;
      const numbered = commentable && line.line !== null && named;
      const el = h('span', {
        class: `line ${line.kind}`,
        ...(numbered ? { id: `task-diff-line-${index}`, attrs: { role: 'option', 'aria-selected': 'false' } } : {}),
        dataset: { i: String(index), ...(line.kind === 'hunk' ? {} : { nums: side === 'both' ? `${pad(n.old)} ${pad(n.now)}` : pad(side === 'was' ? n.old : n.now) }) },
        title: commentable && line.line !== null ? `${line.was ? 'Was line' : 'Line'} ${line.line}: press to comment on it` : '',
      });
      const coloured = colours[index];
      if (coloured) el.append(h('span', { class: 'mark' }, line.text.slice(0, 1)), coloured.cloneNode(true), '\n');
      else el.append(`${line.text}\n`);
      return el;
    };
    // A change of the task's own (not a turn's, not a new file's, not with whitespace hidden) can be taken back by
    // itself from its hunk header: its lines go back to how they were when the task began.
    const task = this.row?.task;
    const shown = this.diff;
    const undoable = task !== undefined && !this.committing && this.turn === null && shown !== null && !shown.untracked && !this.look.ignoreSpace && task.branch !== null && task.phase === 'ready' && this.busy === null;
    // While a commit is chosen, each change of a file in it has a box instead: in the commit, or left out (dimmed).
    const choosing = task !== undefined && this.committing && shown !== null && shown.head === true && !this.leftOut.has(path);
    const dim = (el: HTMLElement, out: boolean): void => {
      el.classList.toggle('left-out', out);
      let next = (el.closest('.split-row') ?? el).nextElementSibling;
      while (next instanceof HTMLElement && !next.matches('.hunk, .split-hunk')) {
        next.classList.toggle('left-out', out);
        next = next.nextElementSibling;
      }
    };
    const withBack = (el: HTMLElement, header: string): HTMLElement => {
      if (choosing) {
        const at = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(header)?.[1];
        const box = h('input', { class: 'task-hunk-pick', type: 'checkbox', checked: !(this.leftOutHunks.get(path)?.has(header) ?? false), title: 'In the commit', attrs: { 'aria-label': `Commit this change to ${path}${at ? ` at line ${at}` : ''}` } });
        box.addEventListener('mousedown', (event) => event.stopPropagation());
        box.addEventListener('click', (event) => event.stopPropagation());
        box.addEventListener('change', () => {
          const heads = this.leftOutHunks.get(path) ?? new Set<string>();
          if (box.checked) heads.delete(header);
          else heads.add(header);
          this.leftOutHunks.set(path, heads);
          dim(el, !box.checked);
          this.draw();
        });
        el.append(box);
        // Its lines are drawn after it: dimmed once they are there.
        if (!box.checked) queueMicrotask(() => dim(el, true));
        return el;
      }
      if (!undoable || !task) return el;
      const back = h('button', { class: 'btn sm ghost task-hunk-back', type: 'button', title: 'Take back this change: its lines go back to how they were when the task began (not committed)' }, 'Take Back');
      back.addEventListener('mousedown', (event) => event.stopPropagation());
      back.addEventListener('click', (event) => {
        event.stopPropagation();
        void this.takeBackHunk(task.id, path, header, back);
      });
      el.append(back);
      return el;
    };
    if (!split) {
      rows.forEach((row, index) => this.diffEl.appendChild(row.kind === 'hunk' ? withBack(cell(index, 'both', true), row.text) : cell(index, 'both', true)));
      return;
    }
    for (const row of splitRows(rows)) {
      if (row.kind === 'hunk') {
        this.diffEl.appendChild(h('div', { class: 'split-row split-hunk' }, withBack(cell(row.at, 'both', true), rows[row.at]!.text)));
        continue;
      }
      // A line that stayed is one row on both sides: the one on the right is the one the keyboard and a reader go to.
      const left = row.left === null ? h('span', { class: 'line empty' }) : cell(row.left, 'was', row.left !== row.right);
      const right = row.right === null ? h('span', { class: 'line empty' }) : cell(row.right, 'now', true);
      this.diffEl.appendChild(h('div', { class: 'split-row' }, left, right));
    }
  }

  // ----- work handed between the worktree and the project's folder -----------

  /**
   * A task in a worktree of its own: its work tried in the project's own folder ("Try in My Folder", not committed there,
   * and taken out again), or what the user changed in that folder brought into the task. Said where it stands.
   */
  private drawHand(): void {
    const { task } = this.row!;
    const project = task.root.split('/').filter(Boolean).pop() ?? 'the project';
    const key = JSON.stringify([task.id, task.branch, task.phase, task.repository, task.handed ?? null, this.busy, this.committing, task.isolation, task.presetId]);
    if (key === this.drawn.hand) return;
    this.drawn.hand = key;
    clear(this.handEl);
    // Only a worktree's work is tried in the project's folder: a chat working in that folder already has nothing to hand
    // over, and an Orca chat's worktree is Orca's.
    this.handEl.hidden = !task.branch || !task.repository || task.phase !== 'ready' || this.committing || task.isolation !== 'worktree' || ofOrca(task);
    if (this.handEl.hidden) return;
    const busy = this.busy !== null;
    const press = (label: string, title: string, glyph: IconName, channel: 'task:hand-to-folder' | 'task:take-from-folder' | 'task:bring-from-folder', options: { disabled?: boolean; name: string }): HTMLButtonElement =>
      h('button', { class: `btn sm ghost ${options.name}`, type: 'button', title, disabled: busy || options.disabled === true, on: { click: () => void this.act('hand', () => api.invoke(channel, { taskId: task.id })) } }, icon(glyph, 13), label);
    if (task.handed) this.handEl.append(h('span', { class: 'task-hand-said' }, icon('folder', 12), `Its work is in ${project} too, not committed, since ${whenWords(task.handed)}`));
    this.handEl.append(
      task.handed
        ? press('Take Out of My Folder', `Takes the task’s work out of ${project} again, as it went in`, 'history', 'task:take-from-folder', { name: 'task-hand-out' })
        : press('Try in My Folder', `Puts the task’s work into ${project} as changes that are not committed, to try it there; it comes out again from here`, 'folder', 'task:hand-to-folder', { name: 'task-hand-in' }),
      press('Bring My Folder’s Changes', task.handed ? 'The task’s own work is in your folder: take it out first' : `What you changed in ${project} and did not commit goes into the task too; your folder keeps it`, 'download', 'task:bring-from-folder', { disabled: task.handed !== undefined, name: 'task-hand-bring' }),
    );
  }

  // ----- a race: the same words, several agents ---------------------------------

  /**
   * The tasks of the shown task's race, each as a card: its agent, where it stands, how much it changed and in how
   * many files. A press reads that one here; "Keep This One" keeps the shown one and puts the others away (main asks).
   */
  private drawRace(): void {
    const state = this.last;
    const task = this.row?.task;
    // In the order they were given (the list's own order moves with where each stands: the cards would jump).
    const members = task?.race && state ? state.tasks.filter((one) => one.race === task.race && one.archivedAt === null).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)) : [];
    const agentName = (one: Task): string => this.presets.find((preset) => preset.id === one.presetId)?.name ?? one.presetId;
    const seen = members.map((one) => {
      const changes = state!.taskChanges[one.id];
      const { status } = taskStateIn(state!, one);
      return { id: one.id, tabId: one.tabId, name: agentName(one), kind: status.kind, text: status.text, files: changes?.files.length ?? null, added: changes?.added ?? 0, removed: changes?.removed ?? 0 };
    });
    const key = JSON.stringify([task?.id, seen, this.busy]);
    if (key === this.drawn.race) return;
    this.drawn.race = key;
    clear(this.raceEl);
    this.raceEl.hidden = members.length < 2 || !task;
    if (this.raceEl.hidden || !task) return;
    const cards = h('div', { class: 'task-race-cards', attrs: { role: 'list' } });
    for (const one of seen) {
      const here = one.id === task.id;
      cards.append(
        h(
          'button',
          {
            class: `task-race-card ${one.kind}${here ? ' here' : ''}`,
            type: 'button',
            title: here ? `${one.name}’s work is the one shown` : `${one.name}’s tab to the front, and its work here`,
            attrs: { role: 'listitem', ...(here ? { 'aria-current': 'true' } : {}) },
            // The review follows the task in front: its tab comes there, and its work is read here.
            on: { click: () => (here ? undefined : one.tabId ? this.deps.activate(one.tabId) : this.show(one.id)) },
          },
          h('span', { class: 'task-race-name' }, h('span', { class: `task-race-dot ${one.kind}`, attrs: { 'aria-hidden': 'true' } }), one.name),
          h('span', { class: 'task-race-said' }, one.files === null ? one.text : one.files === 0 ? 'Nothing yet' : `${one.files} ${one.files === 1 ? 'file' : 'files'} · +${one.added} −${one.removed}`),
        ),
      );
    }
    this.raceEl.append(
      h('div', { class: 'task-race-head' }, icon('columns', 12), h('span', {}, `The same words, ${members.length} agents: read each, then keep one`)),
      cards,
      h(
        'div',
        { class: 'task-race-keep' },
        h(
          'button',
          {
            class: 'btn sm primary',
            type: 'button',
            disabled: this.busy !== null,
            title: `Keeps ${agentName(task)}’s work; the others’ agents end and their worktrees go (asked first)`,
            on: { click: () => void this.act('keep', () => api.invoke('task:keep-from-race', { taskId: task.id })) },
          },
          `Keep ${agentName(task)}’s`,
        ),
      ),
    );
  }

  // ----- a review's findings -------------------------------------------------

  private askFindings(): void {
    const taskId = this.taskId;
    if (!taskId) return;
    if (this.findings?.taskId !== taskId) {
      this.findings = { taskId, state: null };
      this.showAside = false;
    }
    void api
      .invoke('review:state', { taskId })
      .then((state) => {
        if (this.taskId !== taskId) return;
        this.findings = { taskId, state };
        this.draw();
      })
      .catch(() => undefined);
  }

  /**
   * The review's section: the agents that can review (the task's own first), or the one at work; then what it found,
   * the heaviest first, each with where it is (a press shows the line), why, the reviewer's way to fix it, Fix and
   * Put Aside; Fix All Open for the rest. A task whose agent runs in a terminal copies instead of handing on.
   */
  private drawFindings(): void {
    const task = this.row?.task;
    const state = task && this.findings?.taskId === task.id ? this.findings.state : null;
    // The files the task changed, too: a finding's place is pressed only where its file is among them.
    const listedFiles = task && this.changes?.taskId === task.id ? (this.changes.value?.files.map((file) => file.path) ?? []) : null;
    const key = JSON.stringify([task?.id, state, this.turn !== null, this.showAside, task?.threadId ?? null, listedFiles]);
    if (key === this.drawn.findings) return;
    this.drawn.findings = key;
    clear(this.findingsEl);
    this.findingsEl.hidden = !task || !state || this.turn !== null || (!state.findings && (!state.can || state.reviewers.length === 0));
    if (this.findingsEl.hidden || !task || !state) return;
    const conversation = task.threadId !== null;
    const run = (presetId: string): void => void api.invoke('review:run', { taskId: task.id, presetId }).catch((error: unknown) => this.deps.report(error));
    const handOn = (ids: string[] | null): void => void api.invoke(conversation ? 'review:fix' : 'review:copy', { taskId: task.id, ids }).catch((error: unknown) => this.deps.report(error));
    const found = state.findings;
    // The bar: who reviews (or is reviewing), and whether what was found is still for the changes as they are.
    const bar = h('div', { class: 'task-findings-bar' });
    if (state.running) bar.append(h('p', { class: 'task-findings-said', attrs: { role: 'status' } }, `${state.running.name} is reading the changes…`));
    else {
      bar.append(h('span', { class: 'task-findings-label' }, icon('check', 12), found ? 'Review again with' : 'Review with'));
      for (const reviewer of state.reviewers)
        bar.append(
          h(
            'button',
            { class: 'btn sm ghost task-findings-by', type: 'button', disabled: !state.can, title: `${reviewer.name} reads the changes, changing nothing, and lists what is wrong by weight`, on: { click: () => run(reviewer.presetId) } },
            reviewer.name,
          ),
        );
    }
    this.findingsEl.append(bar);
    if (state.error) this.findingsEl.append(h('p', { class: 'task-findings-error', attrs: { role: 'alert' } }, `The review could not be written: ${state.error}`));
    if (!found) return;
    if (state.stale) this.findingsEl.append(h('p', { class: 'task-findings-said' }, `The changes moved on since ${found.by.name} reviewed them.`));
    const open = found.items.filter((item) => item.state === 'open');
    const aside = found.items.filter((item) => item.state === 'dismissed');
    const sent = found.items.filter((item) => item.state === 'sent');
    if (found.items.length === 0) {
      this.findingsEl.append(h('p', { class: 'task-findings-said' }, `${found.by.name} found nothing wrong.`));
      return;
    }
    this.findingsEl.append(
      h(
        'div',
        { class: 'task-findings-head' },
        h('span', { class: 'task-findings-count' }, [`${found.by.name}: ${open.length} open`, sent.length > 0 ? `${sent.length} handed on` : '', aside.length > 0 ? `${aside.length} put aside` : ''].filter(Boolean).join(' · ')),
        open.length > 1
          ? h('button', { class: 'btn sm task-findings-all', type: 'button', title: conversation ? 'Hands every open finding to the task’s agent, the heaviest first' : 'Copies every open finding, to paste into the agent’s terminal', on: { click: () => handOn(null) } }, conversation ? `Fix All ${open.length}` : `Copy All ${open.length}`)
          : null,
      ),
    );
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    for (const item of found.items) {
      if (item.state === 'dismissed' && !this.showAside) continue;
      const listed = item.file ? changes?.files.find((file) => file.path === item.file) : undefined;
      const where = item.file
        ? h(
            'button',
            {
              class: 'task-finding-where',
              type: 'button',
              disabled: !listed,
              title: listed ? 'Shows the line in the file’s change' : 'Not among the files the task changed',
              on: {
                click: () => {
                  if (!listed) return;
                  this.scope = { taskId: task.id, sha: null };
                  if (item.line !== null) this.found = { path: listed.path, line: item.line, was: false };
                  void this.loadDiff(task.id, listed.path, listed.untracked);
                },
              },
            },
            h('bdi', {}, item.file),
            item.line !== null ? `:${item.line}` : '',
          )
        : null;
      const actions =
        item.state === 'open'
          ? [
              h('button', { class: 'btn sm primary task-finding-fix', type: 'button', title: conversation ? 'Hands it to the task’s agent, to check and fix' : 'Copies it, to paste into the agent’s terminal', on: { click: () => handOn([item.id]) } }, conversation ? 'Fix' : 'Copy'),
              h('button', { class: 'btn sm ghost task-finding-aside', type: 'button', title: 'Not a problem, or not now: put it aside', on: { click: () => void api.invoke('review:mark', { taskId: task.id, ids: [item.id], state: 'dismissed' }).catch((error: unknown) => this.deps.report(error)) } }, 'Put Aside'),
            ]
          : item.state === 'sent'
            ? [h('span', { class: 'task-finding-state' }, icon('check', 11), 'Handed on')]
            : [h('button', { class: 'btn sm ghost task-finding-back', type: 'button', title: 'Open again', on: { click: () => void api.invoke('review:mark', { taskId: task.id, ids: [item.id], state: 'open' }).catch((error: unknown) => this.deps.report(error)) } }, 'Bring Back')];
      this.findingsEl.append(
        h(
          'article',
          { class: `task-finding ${item.weight} ${item.state}`, dataset: { id: item.id } },
          h('div', { class: 'task-finding-head' }, h('span', { class: `task-finding-weight ${item.weight}` }, WEIGHT_WORDS[item.weight].name), h('strong', { class: 'task-finding-title' }, item.title)),
          where,
          h('p', { class: 'task-finding-detail' }, item.detail),
          item.fix ? h('p', { class: 'task-finding-way' }, h('span', {}, 'Fix: '), item.fix) : null,
          h('div', { class: 'task-finding-actions' }, ...actions),
        ),
      );
    }
    if (aside.length > 0)
      this.findingsEl.append(
        h(
          'button',
          {
            class: 'btn sm ghost task-findings-aside',
            type: 'button',
            on: {
              click: () => {
                this.showAside = !this.showAside;
                this.drawn.findings = '';
                this.drawFindings();
              },
            },
          },
          this.showAside ? 'Hide What Was Put Aside' : `Show ${aside.length} Put Aside`,
        ),
      );
  }

  // ----- the review guide (docs/decisions/0009-the-remaining-gaps.md) -----

  private askGuide(): void {
    const taskId = this.taskId;
    if (!taskId) return;
    if (this.guide?.taskId !== taskId) {
      this.guide = { taskId, state: null };
      this.guideAt = 0;
    }
    void api
      .invoke('guide:state', { taskId })
      .then((state) => {
        if (this.taskId !== taskId) return;
        // A new guide begins at its first stop.
        if (this.guide?.state?.guide?.writtenAt !== state.guide?.writtenAt) this.guideAt = 0;
        this.guide = { taskId, state };
        this.draw();
      })
      .catch(() => undefined);
  }

  /** The guide's strip: the stop in front with its arrows, what it says, where it is, and what can be done from it. */
  private drawGuide(): void {
    const task = this.row?.task;
    const state = task && this.guide?.taskId === task.id ? this.guide.state : null;
    const key = JSON.stringify([task?.id, state, this.guideAt, this.turn !== null]);
    if (key === this.drawn.guide) return;
    this.drawn.guide = key;
    clear(this.guideEl);
    const add = (...parts: Array<Node | null>): void => {
      for (const part of parts) if (part) this.guideEl.appendChild(part);
    };
    // Not over a turn's own changes, and not for a task whose agent cannot write one and has none.
    this.guideEl.hidden = !task || !state || this.turn !== null || (!state.can && !state.guide);
    if (this.guideEl.hidden || !task || !state) return;
    const write = (label: string, title: string): HTMLButtonElement =>
      h('button', { class: 'btn sm ghost task-guide-write', type: 'button', title, disabled: state.running, on: { click: () => void api.invoke('guide:write', { taskId: task.id }).catch((error: unknown) => this.deps.report(error)) } }, icon('list', 13), label);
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
          ? h('button', { class: 'btn sm ghost', type: 'button', title: 'Puts this stop, quoted, into the conversation’s field, to ask about it', on: { click: () => this.deps.comment(task.tabId!, stopQuote(stop, at, guide.stops.length)) } }, 'Ask about this stop')
          : null,
        state.stale ? null : write('Write again', 'The task’s agent reads the changes and writes the guide again'),
      ),
    );
  }

  /** The file of the excerpt in front is shown; once its diff is drawn it is brought to the excerpt's lines. */
  private openGuided(): void {
    const target = this.guideTarget;
    const task = this.row?.task;
    const changes = task && this.changes?.taskId === task.id ? this.changes.value : null;
    if (!target || !task || !changes) return;
    const file = changes.files.find((entry) => sameFile(entry.path, target.path));
    if (!file) return;
    if (this.diff?.taskId === task.id && this.diff.path === file.path && this.diff.text !== null) this.markGuide();
    else void this.loadDiff(task.id, file.path, file.untracked);
  }

  /**
   * The lines of the shown file that a stop of the guide shows are marked in the diff: lightly for every stop, more for
   * the stop in front, in the attention colour where it asks to be looked at closely; the first line of each carries its
   * stop's number. The diff is brought to the excerpt that was asked for.
   */
  private markGuide(): void {
    const task = this.row?.task;
    const guide = task && this.guide?.taskId === task.id ? this.guide.state?.guide : null;
    const path = this.diff?.taskId === task?.id ? this.diff?.path : null;
    for (const el of this.diffEl.querySelectorAll<HTMLElement>('.line.guided')) {
      el.classList.remove('guided', 'now', 'look', 'first');
      delete el.dataset['stop'];
    }
    if (!guide || !path || this.turn !== null) return;
    let target: HTMLElement | null = null;
    guide.stops.forEach((stop, index) => {
      for (const excerpt of stop.excerpts) {
        if (!sameFile(path, excerpt.path)) continue;
        let first = true;
        this.diffRows.forEach((row, i) => {
          if (row.line === null || row.was !== (excerpt.side === 'old') || row.line < excerpt.start || row.line > excerpt.end) return;
          const el = this.diffEl.querySelector<HTMLElement>(`[data-i="${i}"]`);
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
      // Brought there without motion from the keyboard, and gently from a press.
      (target as HTMLElement).scrollIntoView({ block: 'center', behavior: keyboardDriven() ? 'auto' : 'smooth' });
      this.guideTarget = null;
    }
  }

  private drawActions(): void {
    const { task } = this.row!;
    const changes = this.changes?.taskId === task.id ? this.changes.value : undefined;
    const busy = this.busy;
    const committing = this.committing;
    const pull = this.pull?.taskId === task.id ? this.pull.value : null;
    const t3 = hosted(task);
    const orca = ofOrca(task);
    const key = JSON.stringify([this.wordsFor, task.id, task.phase, task.branch, task.base, task.stackedOn, task.outcome, changes ? [changes.ahead, changes.dirty, changes.behind, changes.conflicts ?? []] : null, busy, committing, pull?.available, pull?.pr?.number, pull?.pr?.state, this.proposing, t3, task.isolation]);
    this.messageEl.hidden = !committing;
    if (key === this.drawn.actions) return;
    this.drawn.actions = key;
    clear(this.actionsEl);
    const button = (label: string, title: string, glyph: IconName, run: () => void, options: { disabled?: boolean; primary?: boolean; quiet?: boolean; name?: string } = {}): HTMLButtonElement =>
      h('button', { class: `btn sm${options.primary ? ' primary' : ''}${options.quiet ? ' ghost' : ''}${options.name ? ` ${options.name}` : ''}`, type: 'button', title, disabled: busy !== null || options.disabled === true, on: { click: run } }, icon(glyph, 13), label);
    if (task.branch && task.phase === 'ready') {
      const dirty = (changes?.dirty ?? 0) > 0;
      const ahead = (changes?.ahead ?? 0) > 0;
      if (committing) {
        this.actionsEl.append(
          button('Commit', t3 ? 'Commits the files chosen through T3 Code, with this message (T3 Code’s thread shows the commit)' : orca ? 'Commits the files chosen through Orca, with this message' : 'Commits everything the task changed, new files too', 'check', () => void this.commit(), { primary: true }),
          // T3 Code writes a message itself when none is given (a model run of its own): not asked for from here. Nor
          // for an Orca chat: Mozel's own agents write nothing for a host's chat (AI only through a host).
          ...(t3 || orca ? [] : [button(this.wordsFor === task.id ? 'Writing…' : 'Write it', 'The task’s agent writes the message from its changes', 'spark', () => void this.writeWords(), { quiet: true, disabled: this.wordsFor !== null })]),
          button('Cancel', 'No commit', 'x', () => ((this.committing = false), this.draw()), { quiet: true }),
        );
      } else {
        this.actionsEl.append(
          button(
            'Commit…',
            dirty ? 'Commits everything the task changed that is not committed yet' : 'Nothing that is not committed',
            'check',
            () => {
              this.committing = true;
              // The files to leave out stand under Changes.
              this.tab = 'changes';
              this.leftOut.clear();
              this.leftOutHunks.clear();
              if (this.messageEl.value === '') this.messageEl.value = task.title.replace(/…$/, '');
              this.draw();
              this.messageEl.focus();
              this.messageEl.select();
            },
            { disabled: !dirty, primary: dirty },
          ),
          // A host's chat in the project's own folder is on the base itself: nothing to merge it into.
          ...((t3 || orca) && task.isolation === 'local'
            ? []
            : [
                button(
                  `Merge into ${task.base ?? '…'}`,
                  !task.base ? (t3 ? 'T3 Code has not said which branch this one came from' : orca ? 'No branch to merge it into was found in the repository' : 'The project was on no branch when the task was made') : dirty ? 'Commit first: what is not committed is not merged' : ahead ? (t3 ? `Merges ${task.branch} into ${task.base} in the project’s own checkout, with Mozel’s git (T3 Code merges only on the host)` : orca ? `Merges ${task.branch} into ${task.base} in the project’s own checkout, with Mozel’s git` : `Merges ${task.branch} into ${task.base}, in the project`) : 'No commit to merge',
                  'swap',
                  () => void this.act('merge', () => api.invoke('task:merge', { taskId: task.id })),
                  { disabled: !task.base || dirty || !ahead || task.outcome?.how === 'merged', primary: !dirty && ahead && task.outcome === null },
                ),
              ]),
          // On top of another task (a stack): once that one has landed, its own commits go onto the base below.
          ...(task.stackedOn
            ? [button('Restack', 'Once the task below has landed: moves this task’s own commits onto the base below, and its pull request with it', 'swap', () => void this.act('restack', () => api.invoke('task:restack', { taskId: task.id })), { quiet: true, name: 'restack' })]
            : []),
          // Push stands in the head, beside where the branch stands against its remote (drawSync).
        );
      }
    }
    // Pull request… stands in the head, beside Push (drawSync).
    // Behind the branch it came from: that branch brought in (a conflict goes to the task's agent).
    if (!committing && task.branch && task.base && task.phase === 'ready' && (changes?.behind ?? 0) > 0) {
      const dirty = (changes?.dirty ?? 0) > 0;
      this.actionsEl.append(
        button(
          `Bring in ${task.base}`,
          dirty ? 'Commit first: what is not committed would be mixed into the merge' : `Merges what ${task.base} gained (${changes?.behind ?? 0} commits) into the task’s branch, in its worktree; ${(changes?.conflicts?.length ?? 0) > 0 ? `${changes?.conflicts?.length ?? 0} ${(changes?.conflicts?.length ?? 0) === 1 ? 'file' : 'files'} will conflict, and go to its agent` : 'a conflict goes to its agent'}`,
          'swap',
          () => void this.act('bring', () => api.invoke('task:bring-base', { taskId: task.id })),
          { disabled: dirty, name: 'bring-base' },
        ),
      );
    }
    if (orca) {
      // An Orca chat is closed from its row (Orca keeps it), and a worktree Orca made is removed in Orca: nothing of Mozel's to put away.
    } else if (!committing && t3) {
      // A T3 thread is settled or archived from its row (T3's own); what the review offers is T3's worktree, removed by T3 on a press, asked first.
      if (task.isolation === 'worktree')
        this.actionsEl.append(
          h('span', { class: 'spacer' }),
          button('Remove Worktree…', 'T3 Code removes the thread’s worktree; asks first, and says what is not kept anywhere else', 'folder', () => void this.act('worktree', () => api.invoke('task:worktree-remove', { taskId: task.id })), { quiet: pull?.pr?.state !== 'merged', name: 'remove-worktree' }),
        );
    } else if (!committing)
      this.actionsEl.append(
        h('span', { class: 'spacer' }),
        button('Put away', task.branch ? 'Ends its agent, closes its tab and removes its worktree; asks first when its work is nowhere else' : 'Ends its agent and closes its tab; the folder stays as it is', 'archive', () => void this.act('archive', () => api.invoke('task:archive', { taskId: task.id })), {
          quiet: task.outcome === null,
          name: 'put-away',
        }),
      );
    if (busy) this.actionsEl.append(h('span', { class: 'task-busy' }, busy === 'archive' ? 'Putting away…' : busy === 'worktree' ? 'Removing…' : busy === 'merge' ? 'Merging…' : busy === 'bring' ? 'Bringing in…' : busy === 'push' ? 'Pushing…' : busy === 'pr' ? (t3 ? 'Asking T3 Code…' : orca ? 'Asking Orca…' : 'Asking the host…') : 'Committing…'));
  }
}
