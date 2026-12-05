// A project's pages, opened under the project's folder and again from the folder's main page. The overview is a
// glance: a field that starts an agent here (several in a row: each starts behind and shows up under At work), what
// waits for the user, what is at work (a lead with its sub-agents one row), the latest few, and a door to each of the
// project's features. Its doors open pages that are tabs of the same folder (Changes, Board, …), or the surfaces that
// already exist (the harness drawer, a terminal at the project's root, the full card). It summarizes and leads in; the
// conversations stay the folder's own tabs, so nothing stands in two places.

import type { ProjectIssue, ProjectItem, Settings, Space, TabGroup } from '../../shared/ipc.ts';
import type { Bead } from '../../shared/agent.ts';
import type { Suggestion } from '../../shared/digest.ts';
import { glanceLine, overviewOf, RECENT_SHOWN, type OverviewRow } from '../../shared/project-overview.ts';
import { inboxKind } from './inbox.ts';
import { HOPS_MAX, noteLine, TEAM_USER, type TeamNote } from '../../shared/team.ts';
import { repoName } from '../../shared/repos.ts';
import { wikiAnchor, wikiIndex, type Wiki } from '../../shared/wiki.ts';

/** A question to a project's wiki and what came back (components/project.ts askOf). */
interface WikiAsk {
  el: HTMLElement;
  field: HTMLInputElement;
  go: HTMLButtonElement;
  out: HTMLElement;
  asking: boolean;
  said: { answer: string; files: string[]; by: string; at: number } | null;
  error: string;
}
import { evalScore, type EvalCase, type EvalRun } from '../../shared/evals.ts';
import type { AgentAccess } from '../../shared/agent.ts';
import { diagramFigure } from '../lib/diagram-figure.ts';
import { renderMarkdown } from '../lib/markdown.ts';
import { beadLine, beadSays, boardStage, figureOf, pullWords, STAGE_NAMES, TASK_STAGES, type InboxLine, type Task, type TaskDraft, type TaskStage } from '../../shared/tasks.ts';
import { agentBall, ballState } from '../lib/pixel-ball.ts';
import { toneOf } from '../lib/team-hue.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon, relativeTime, shortenPath, type IconName } from '../lib/dom.ts';
import { keyboardDriven, keyboardElsewhere } from '../lib/input.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import { projectMarkKey } from '../../shared/project-icons.ts';
import { openProjectIcon } from './project-icon.ts';
import { orbitIn, taskStateIn, type Store, type UiState } from '../store.ts';
import { HarnessPlace } from './harness-place.ts';
import { SkillsMcpPanel } from './skills-mcp.ts';
import { HOST_IDS, HOST_INFO, hostOfConversation, type AgentHostId } from '../../shared/agent-hosts.ts';
import { ProjectOwnPanel } from './project-own.ts';
import { ScrollKeeper } from '../lib/scroll-keep.ts';

/** What went wrong in a call to main, without the bridge's own words around it. */
const errorWords = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export interface ProjectDeps {
  parking: HTMLElement;
  store: Store;
  report: (error: unknown) => void;
  /** The full card for a new task in this folder (where it works, its leave, when it runs). */
  newTask: (folder: string) => void;
  /** The card of a new task for the project, begun from one of its issues (its words in the field, the issue the task's). */
  taskFromIssue: (folder: string, issue: ProjectIssue) => void;
  /** The card of a new task begun from one kept for later. */
  openDraft: (draft: TaskDraft) => void;
  /** The review of a task: what it changed, its commits and pull request. */
  showReview: (taskId: string) => void;
  /** The harness drawer of the conversation in front. */
  harness: () => void;
  home: () => string | undefined;
  /** Settings at the agents (who they are, what starts each, how conversations go, the door), scrolled to a heading when one is named. */
  openSettings: (section: 'Agents', heading?: string) => void;
  /**
   * Whether the right sidebar lists a conversation as a row: the overview shows only those, so that what it counts is
   * what the hosts' marks and the Inbox count. Absent: every conversation of the project.
   */
  listed?: (threadId: string) => boolean;
}

interface Instance {
  itemId: string;
  el: HTMLElement;
  body: HTMLElement;
  mountedIn: HTMLElement | null;
  sig: string;
  field: HTMLTextAreaElement | null;
  /** Agent setup: the harness as the chosen conversation reads it, kept across redraws (it reads its files once). */
  hx: HarnessPlace | null;
  hxEl: HTMLElement | null;
  reading: string | null;
  /** Agent setup: the project's skills and MCP servers in the providers' own files (kept with what its card holds). */
  skm?: SkillsMcpPanel;
  /** The overview's settings: the project's own scripts and variables. */
  pjo?: ProjectOwnPanel;
  /** The project's folder, and the part of the overview that fills itself: what next. */
  root: string | null;
  nextEl: HTMLElement | null;
  /** The team's page: its lead, the box its chat is drawn in, and the field (kept, with what was being written). */
  lead: string | null;
  teamEl: HTMLElement | null;
  teamField: HTMLTextAreaElement | null;
  /** Where the page was read (the row in sight), put back when it comes to the front again: a move to the parking resets it. */
  keeper: ScrollKeeper;
}

/** What is kept of a project's suggestions. `asks`: who would be asked (undefined until main has said, null: nobody). */
interface NextKept {
  asks: string | null | undefined;
  by: string;
  list: Suggestion[];
  asking: boolean;
  said: string;
}


export class ProjectPages {
  private readonly deps: ProjectDeps;
  private readonly instances = new Map<string, Instance>();
  private focusId: string | null = null;
  /** What an agent suggested doing next, by project folder: kept while the window lives, across redraws of the page. */
  private readonly next = new Map<string, NextKept>();
  /** The projects whose latest are all shown (Show All). */
  private readonly recentOpen = new Set<string>();
  /** Each team's record as last read, and whom the user chose to say something to (by lead). */
  private readonly teams = new Map<string, { notes: TeamNote[]; members: string[]; talk: boolean; thisHour: number; budget: number; paused: boolean }>();
  private readonly teamPicks = new Map<string, Set<string>>();
  /** Each project's door and form for publishing it, kept across redraws. */
  private readonly publishing = new Map<string, HTMLElement[]>();

  constructor(deps: ProjectDeps) {
    this.deps = deps;
  }

  /** The settings changed (here or elsewhere): each overview's scripts and variables show them. */
  settingsChanged(settings: Settings): void {
    for (const inst of this.instances.values()) inst.pjo?.setSettings(settings);
  }

  private *itemsShown(): Iterable<ProjectItem> {
    const snapshot = this.deps.store.state.snapshot;
    for (const inst of this.instances.values()) {
      const item = snapshot?.items[inst.itemId];
      if (item?.kind === 'project') yield item;
    }
  }

  sync(items: ProjectItem[], placements: Map<string, HTMLElement>, focusId: string | null, redrawOnly = false): void {
    if (!redrawOnly) {
      const ids = new Set(items.map((item) => item.id));
      for (const [itemId, inst] of this.instances) {
        if (ids.has(itemId)) continue;
        inst.el.remove();
        inst.keeper.dispose();
        this.instances.delete(itemId);
      }
    }
    const state = this.deps.store.state;
    for (const item of items) {
      let inst = this.instances.get(item.id);
      if (!inst) {
        const body = h('div', { class: 'pj-body' });
        const el = h('div', { class: 'pj', attrs: { role: 'region', 'aria-label': item.title } }, body);
        inst = { itemId: item.id, el, body, mountedIn: null, sig: '', field: null, hx: null, hxEl: null, reading: null, root: null, nextEl: null, lead: null, teamEl: null, teamField: null, keeper: new ScrollKeeper(el, { items: '.pj-row', key: 'data-task' }) };
        this.instances.set(item.id, inst);
      }
      this.draw(inst, item, state);
      if (redrawOnly) continue;
      const target = placements.get(item.id) ?? this.deps.parking;
      if (inst.mountedIn !== target) {
        // The move resets its scroller: the keeper wrote down the place as it was scrolled, and puts it back when shown.
        // (Not read here: the pane has already been laid out for what comes in its place.)
        target.appendChild(inst.el);
        inst.mountedIn = target;
      }
    }
    if (redrawOnly) return;
    // The overview's field has the keyboard when its tab comes to the front (never taken from the chrome's own fields).
    const taking = focusId !== this.focusId;
    this.focusId = focusId;
    if (focusId && taking) {
      requestAnimationFrame(() => {
        const inst = this.instances.get(focusId);
        if (inst?.field && !keyboardElsewhere('.pj')) inst.field.focus({ preventScroll: true });
      });
    }
  }

  /** The folder and space a page belongs to, while its folder is a project's. */
  private placeOf(item: ProjectItem, state: UiState): { space: Space; group: TabGroup & { root: string } } | null {
    for (const space of state.snapshot?.spaces ?? []) {
      const group = space.groups.find((one) => one.id === item.groupId);
      if (group?.root) return { space, group: group as TabGroup & { root: string } };
    }
    return null;
  }

  /** Drawn again only when what it shows changes: a press is never lost to a redraw. */
  private draw(inst: Instance, item: ProjectItem, state: UiState): void {
    const place = this.placeOf(item, state);
    const tasks = place ? state.tasks.filter((task) => task.root === place.group.root && task.archivedAt === null) : [];
    const facts = tasks.map((task) => ({ task, ...taskStateIn(state, task), thread: task.threadId ? (state.threads.find((one) => one.id === task.threadId) ?? null) : null }));
    // A tab of a project's former Automations page shows its overview.
    const page = item.page === 'automations' ? 'home' : item.page;
    const sig = JSON.stringify([
      page,
      item.threadId ?? null,
      place?.group.name ?? null,
      place?.group.root ?? null,
      // What the project wears, and whether it may be changed here (not in a private space).
      place ? projectMarkKey(state.projectIcons[place.group.root]) : '',
      place?.space.private ?? false,
      // Agent setup lists only its conversations: an agent's word does not draw it again (its picture and chat stay as they are).
      page === 'setup' ? facts.map((one) => [one.task.id, one.task.threadId, one.task.title, one.task.team ?? null]) : facts.map((one) => [one.task.id, one.task.title, one.bead, ...(page === 'home' ? this.homeFacts(one.task, one.thread) : []), one.task.tabId, one.task.branch, one.task.pull?.number ?? null, one.task.pull?.state ?? null, state.taskChanges[one.task.id]?.added ?? 0, state.taskChanges[one.task.id]?.removed ?? 0, beadLine(one.status, one.thread, { changes: state.taskChanges[one.task.id], pull: one.task.pull }), one.task.stage ?? null, one.status.text, state.taskChanges[one.task.id]?.files.length ?? 0, state.taskChanges[one.task.id]?.ahead ?? 0]),
      // The board's To do holds what is kept for later.
      page === 'board' ? state.drafts.filter((draft) => draft.folder === place?.group.root).map((draft) => [draft.id, draft.prompt]) : null,
      page === 'home' && place ? this.recentOpen.has(place.group.root) : null,
      // The settings say which host has this folder as a project, and whether each host is linked.
      page === 'settings' ? state.hosts.map((card) => [card.hostId, card.enabled, card.kind, place ? card.roots.includes(place.group.root) : false]) : null,
    ]);
    if (sig === inst.sig) return;
    inst.sig = sig;
    // What was being typed in the overview's field stays (a redraw while an agent works must not take it).
    const typed = inst.field?.value ?? '';
    const hadKeyboard = inst.field !== null && document.activeElement === inst.field;
    const active = document.activeElement;
    const hadNext = active instanceof HTMLElement && inst.nextEl?.contains(active) ? (active.classList.contains('pj-suggest') ? ('ask' as const) : ('row' as const)) : null;
    // A card of the board that had the keyboard keeps it over the redraw (an agent's word redraws the page).
    const hadCard = active instanceof HTMLElement && active.classList.contains('pjb-card') ? (active.dataset['task'] ?? null) : null;
    // The sign at the head had it (its icons just closed on a choice): the sign drawn now has it.
    const hadSign = active instanceof HTMLElement && active.classList.contains('pj-icon') && inst.el.contains(active);
    // What had the keyboard in Agent setup's picture or conversation has it again once the page is put back.
    const hadPlace = active instanceof HTMLElement && inst.hxEl?.contains(active) ? active : null;
    clear(inst.body);
    inst.field = null;
    inst.nextEl = null;
    inst.teamEl = null;
    inst.lead = null;
    inst.root = place?.group.root ?? null;
    inst.el.className = `pj pj-${page}`;
    if (!place) {
      inst.body.append(h('p', { class: 'pj-gone' }, 'This project’s folder is gone.'));
      return;
    }
    inst.body.append(this.head(inst, place, page));
    if (page === 'home') this.drawHome(inst, place, facts, typed);
    else if (page === 'changes') this.drawChanges(inst, place, facts);
    else if (page === 'setup') this.drawSetup(inst, place, facts, item.threadId ?? null);
    else if (page === 'team') this.drawTeam(inst, item.threadId ?? null);
    else if (page === 'wiki') this.drawWiki(inst, place.group.root);
    else if (page === 'evals') this.drawEvals(inst, place.group.root);
    else if (page === 'settings') this.drawSettings(inst, place);
    else this.drawBoard(inst, place.group.root, facts);
    if (hadKeyboard) (inst.field as HTMLTextAreaElement | null)?.focus({ preventScroll: true });
    if (hadSign) inst.el.querySelector<HTMLElement>('.pj-head .pj-icon')?.focus({ preventScroll: true });
    if (hadNext) this.focusNext(inst, hadNext);
    if (hadCard) inst.body.querySelector<HTMLElement>(`.pjb-card[data-task="${hadCard}"]`)?.focus({ preventScroll: true });
    if (hadPlace?.isConnected) hadPlace.focus({ preventScroll: true });
  }

  /**
   * What the project's agents are given before a word of the user's, layer by layer, as one of its conversations
   * reads it (Claude Code and Codex read different files; a task in a worktree reads its own copy): the latest one,
   * or the one chosen above it. Below, where the rest of an agent's setup lives.
   */
  private drawSetup(inst: Instance, place: { space: Space; group: TabGroup & { root: string } }, facts: Array<{ task: Task }>, bound: string | null = null): void {
    const { group } = place;
    const threads = this.deps.store.state.threads;
    const DRIVER: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', acp: 'ACP' };
    // An agent's own page (in its nest) reads only that agent's; the project's reads any of its conversations.
    const reads = facts
      .filter((one) => one.task.threadId !== null && (bound === null || one.task.threadId === bound))
      .sort((a, b) => b.task.createdAt - a.task.createdAt)
      .map((one) => {
        const driver = threads.find((thread) => thread.id === one.task.threadId)?.driver ?? '';
        return { threadId: one.task.threadId as string, title: one.task.title, agent: DRIVER[driver] ?? 'Agent', task: one.task };
      });
    if (inst.reading === null || !reads.some((one) => one.threadId === inst.reading)) inst.reading = reads[0]?.threadId ?? null;
    if (reads.length === 0) {
      inst.body.append(
        h(
          'div',
          { class: 'pj-setup-empty' },
          h('p', {}, 'It is read as an agent reads it: start one here first.'),
          h('button', { class: 'btn primary', type: 'button', on: { click: () => this.deps.newTask(group.root) } }, 'Start an agent here'),
        ),
      );
    } else {
      if (reads.length > 1) {
        const chooser = h('div', { class: 'pj-reads', attrs: { role: 'radiogroup', 'aria-label': 'Read as this conversation reads it' } });
        for (const one of reads.slice(0, 8)) {
          const on = one.threadId === inst.reading;
          chooser.append(
            h(
              'button',
              {
                class: `pj-read${on ? ' on' : ''}`,
                type: 'button',
                title: `As “${one.title}” reads it`,
                attrs: { role: 'radio', 'aria-checked': String(on) },
                on: {
                  click: () => {
                    inst.reading = one.threadId;
                    inst.sig = '';
                    this.sync([...this.itemsShown()], new Map(), this.focusId, true);
                  },
                },
              },
              h('span', { class: 'pj-read-agent' }, one.agent),
              h('span', { class: 'pj-read-title' }, one.title),
            ),
          );
        }
        inst.body.append(chooser);
      }
      if (!inst.hx || !inst.hxEl) {
        inst.hx = new HarnessPlace({ report: this.deps.report, home: this.deps.home });
        inst.hxEl = inst.hx.el;
      }
      // The face is the conversation's own figure, as its row in the sidebar draws it.
      const chosen = reads.find((one) => one.threadId === inst.reading) ?? null;
      const figure = chosen ? figureOf(chosen.task, this.deps.store.state.tasks) : { level: 'lead' as const, team: 0, face: 0 };
      // What its children do now turns round the face, as round its row (moons and dust).
      const orbit = chosen ? orbitIn(this.deps.store.state, chosen.task) : [];
      inst.hx.show(inst.reading, { agent: chosen?.agent ?? 'Agent', title: chosen?.title ?? '', ...figure, orbit }, group.root);
      inst.body.append(inst.hxEl);
      inst.hx.attached();
    }
    // The rest of what makes an agent's work here, each where it is kept.
    const elsewhere: Array<{ glyph: IconName; says: string; note: string; run: () => void }> = [
      { glyph: 'spark', says: 'The agents', note: 'For every project: how a conversation goes (Settings › Agents)', run: () => this.deps.openSettings('Agents', 'Conversations') },
      // A project's scripts and variables, skills and MCP servers are on its Settings (the row's ⚙).
      { glyph: 'terminal', says: 'Scripts and variables', note: 'This project’s own, on its Settings', run: () => this.open(group.id, 'settings') },
      { glyph: 'globe', says: 'Mozel’s tools', note: 'What agents may do in Mozel’s window, and the door they come through: Settings › Agents', run: () => this.deps.openSettings('Agents', 'Mozel’s tools for agents') },
    ];
    // What the conversation's host gives its agents beyond these files is set in the host, said in its own terms, a press
    // away (Mozel reads none of it): Orca's MCP servers, skills and launch settings; T3 Code's providers and permissions.
    const hostId = inst.reading ? (hostOfConversation(inst.reading)?.hostId ?? null) : null;
    if (hostId !== null) {
      const name = HOST_INFO[hostId].name;
      const note = hostId === 'orca' ? 'The MCP servers, skills and launch settings Orca gives its agents are set in Orca' : 'The agents’ own settings (models, providers, permissions) are T3 Code’s';
      elsewhere.push({ glyph: 'external', says: `Open ${name}`, note, run: () => void api.invoke('hosts:open', { hostId }).catch(this.deps.report) });
    }
    const row = h('nav', { class: 'pj-doors', attrs: { 'aria-label': 'Where the rest is set up' } });
    for (const door of elsewhere)
      row.append(h('button', { class: 'pj-door', type: 'button', title: door.note, on: { click: door.run } }, icon(door.glyph, 15), h('span', { class: 'pj-door-says' }, door.says)));
    const shelf = h('section', { class: 'pj-shelf' }, h('h2', { class: 'pj-shelf-head' }, 'Also'), row);
    // Beside the harness, under its picture: the conversation with Mozel runs the page's whole height. (The project's skills
    // and MCP servers stand on its Settings: one place, the row's ⚙.)
    if (reads.length > 0 && inst.hx) inst.hx.setBelow(shelf);
    else inst.body.append(shelf);
  }

  /**
   * The project's name and where it is; on a page other than the overview, the way back to it. On the overview its own
   * icon stands before the name, a button that opens its icons (not in a private space).
   */
  private head(inst: Instance, place: { space: Space; group: TabGroup & { root: string } }, page: Exclude<ProjectItem['page'], 'automations'>): HTMLElement {
    const { group } = place;
    const mark = page === 'home' ? projectMarkOf(this.deps.store.state.projectIcons, group.root, 18) : null;
    const sign = !mark
      ? null
      : place.space.private
        ? h('span', { class: 'pj-icon still' }, mark)
        : h('button', { class: 'pj-icon', type: 'button', title: 'Change Icon…', attrs: { 'aria-label': 'Change Icon…', 'aria-haspopup': 'dialog' }, on: { click: () => this.changeIcon(inst, group.id) } }, mark);
    const back =
      page === 'home'
        ? null
        : h('button', { class: 'pj-back', type: 'button', title: `The overview of ${group.name}`, on: { click: () => this.open(group.id, 'home') } }, icon('back', 13), group.name);
    const where = shortenPath(group.root, this.deps.home());
    return h(
      'header',
      { class: 'pj-head' },
      back,
      // The overview's head is the name alone: its folder under the pointer.
      h('div', { class: 'pj-titled' }, sign, h('h1', { class: 'pj-title', ...(page === 'home' ? { title: where } : {}) }, page === 'home' ? group.name : page === 'changes' ? 'Changes and pull requests' : page === 'setup' ? 'Agent setup' : page === 'team' ? 'Team' : page === 'wiki' ? 'Wiki' : page === 'evals' ? 'Evals' : page === 'settings' ? 'Settings' : 'Board')),
      page === 'home' ? null : h('p', { class: 'pj-where' }, where),
    );
  }

  /** The project's icons, under its sign at the head of its overview; the keyboard comes back to the sign. */
  private changeIcon(inst: Instance, groupId: string): void {
    const sign = (): HTMLElement | null => inst.el.querySelector<HTMLElement>('.pj-head .pj-icon');
    openProjectIcon({ groupId, store: this.deps.store, host: inst.el, fit: 'under', anchor: sign, back: sign, report: this.deps.report });
  }

  private drawHome(inst: Instance, place: { space: Space; group: TabGroup & { root: string } }, facts: Array<{ task: Task; bead: Bead; status: ReturnType<typeof taskStateIn>['status']; thread: UiState['threads'][number] | null }>, typed: string): void {
    const { group } = place;
    // The field: an agent for this project, started behind (the next one can be started at once; each shows under Working).
    const field = h('textarea', { class: 'pj-field', attrs: { rows: '2', placeholder: `What should be done in ${group.name}?`, 'aria-label': `A task for ${group.name}` } });
    field.value = typed;
    const start = h('button', { class: 'btn primary pj-start', type: 'button', title: 'Starts an agent here, behind: start several in a row' }, 'Start');
    const more = h('button', { class: 'btn ghost pj-more', type: 'button', title: 'The full card: where it works, what it may do, when it runs' }, 'More choices…');
    const go = (): void => {
      const words = field.value.trim();
      if (words === '' || start.disabled) return;
      start.disabled = true;
      // The new agent redraws the page while it starts: what is cleared and given the keyboard is the field there now.
      void this.startHere(group.root, words)
        .then(() => {
          const now = inst.field;
          if (now && now.value.trim() === words) now.value = '';
        })
        .catch(this.deps.report)
        .finally(() => {
          start.disabled = false;
          inst.field?.focus({ preventScroll: true });
        });
    };
    start.addEventListener('click', go);
    more.addEventListener('click', () => this.deps.newTask(group.root));
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        go();
      }
    });
    inst.field = field;
    inst.body.append(h('div', { class: 'pj-compose' }, field, h('div', { class: 'pj-compose-foot' }, more, start)));

    // A glance: what waits for the user, what is at work, the latest few; a part that has none is not drawn.
    this.drawShelves(inst, group.root, facts);
    // What to do next (asked on a press).
    inst.body.append(this.nextView(inst, group.root));

    // A door to each feature of the project.
    const changes = this.deps.store.state.taskChanges;
    const changed = facts.filter((one) => (changes[one.task.id]?.added ?? 0) + (changes[one.task.id]?.removed ?? 0) > 0 || one.task.pull !== null).length;
    const doors: Array<{ glyph: IconName; says: string; note?: string; run: () => void; off?: string }> = [
      { glyph: 'branch', says: 'Changes and pull requests', note: changed > 0 ? String(changed) : '', run: () => this.open(group.id, 'changes') },
      { glyph: 'layers', says: 'Agent setup', run: () => this.open(group.id, 'setup') },
      // What the project is and how it is put together, written by its agent on a press.
      { glyph: 'compass', says: 'Wiki', run: () => this.open(group.id, 'wiki') },
      // The project's own tasks with checks, given to agents to compare.
      { glyph: 'check', says: 'Evals', run: () => this.open(group.id, 'evals') },
      // Its tasks in four columns, moved by hand where their state does not say it.
      { glyph: 'columns', says: 'Board', run: () => this.open(group.id, 'board') },
      { glyph: 'terminal', says: 'Terminal here', run: () => void api.invoke('item:create', { kind: 'terminal', groupId: group.id }).catch(this.deps.report) },
      // Its settings, a page of their own (the row's ⚙ opens it).
      { glyph: 'settings', says: 'Settings', run: () => this.open(group.id, 'settings') },
    ];
    const row = h('nav', { class: 'pj-doors', attrs: { 'aria-label': `The features of ${group.name}` } });
    const [publishDoor, publishForm] = this.publishDoor(group.root, group.name);
    for (const door of doors) {
      row.append(
        h(
          'button',
          {
            class: 'pj-door',
            type: 'button',
            ...(door.off ? { title: door.off } : {}),
            attrs: door.off ? { 'aria-disabled': 'true' } : {},
            on: {
              click: () => {
                if (!door.off) door.run();
              },
            },
          },
          icon(door.glyph, 15),
          h('span', { class: 'pj-door-says' }, door.says),
          door.note ? h('span', { class: 'n' }, door.note) : null,
        ),
      );
    }
    row.append(publishDoor!);
    inst.body.append(row, publishForm!);
  }

  /**
   * The project's settings, the page its row's ⚙ opens: what is set for this project alone, in Settings' rows (a label,
   * the control, one line of what it does), grouped by what a person comes to do: how it looks, who runs its agents,
   * what they are given, what Mozel runs in its folder. What holds for every project (Mozel's tools, the door) is
   * not repeated here: its row says where it is.
   */
  private drawSettings(inst: Instance, place: { space: Space; group: TabGroup & { root: string } }): void {
    const { group } = place;
    const state = this.deps.store.state;
    const row = (label: string, hint: string, ...control: Array<Node | null>): HTMLElement =>
      h('div', { class: 'pjs-row', dataset: { setting: label } }, h('span', { class: 'pjs-label' }, label), h('div', { class: 'pjs-control' }, ...control, hint ? h('span', { class: 'pjs-hint' }, hint) : null));
    const section = (title: string, sub: string, ...rows: Array<Node | null>): HTMLElement =>
      h('section', { class: 'pjs-section', dataset: { section: title } }, h('div', { class: 'pjs-section-head' }, h('h2', {}, title), sub ? h('p', { class: 'pjs-sub' }, sub) : null), ...rows);
    const toAgents = (words = 'Settings › Agents'): HTMLElement => h('button', { class: 'btn sm pjs-to-agents', type: 'button', on: { click: () => this.deps.openSettings('Agents', 'Presets') } }, words);

    // The project: its icon and its folder (its name is its host's, or the folder's; Archive stays on its row).
    const mark = projectMarkOf(state.projectIcons, group.root, 18);
    const iconBtn = place.space.private
      ? h('span', { class: 'pjs-mark' }, mark)
      : h('button', { class: 'btn sm pjs-icon', type: 'button', attrs: { 'aria-haspopup': 'dialog' } }, mark, 'Change Icon…');
    if (iconBtn instanceof HTMLButtonElement) {
      iconBtn.addEventListener('click', () => openProjectIcon({ groupId: group.id, store: this.deps.store, host: inst.el, fit: 'under', anchor: () => inst.el.querySelector<HTMLElement>('.pjs-icon'), back: () => inst.el.querySelector<HTMLElement>('.pjs-icon'), report: this.deps.report }));
    }
    const project = section(
      'This project',
      '',
      row('Icon', place.space.private ? 'Not changed in a private space' : 'Shown on its row, its tabs and its pages', iconBtn),
      row('Folder', 'Where its agents work and its terminals start', h('code', { class: 'pjs-path' }, shortenPath(group.root, this.deps.home()))),
    );

    // Who runs its agents: the hosts whose project this folder is, each said plainly. A host that has no project here is
    // not named on the page; only when no host has one is
    // every host listed, with the way to link it or to add the folder there.
    const holds = (hostId: AgentHostId): boolean => {
      const card = state.hosts.find((one) => one.hostId === hostId) ?? null;
      return card !== null && card.enabled && card.roots.includes(group.root);
    };
    const hostsHere = HOST_IDS.some(holds) ? HOST_IDS.filter(holds) : [...HOST_IDS];
    const hostRows = hostsHere.map((hostId) => {
      const card = state.hosts.find((one) => one.hostId === hostId) ?? null;
      const name = HOST_INFO[hostId].name;
      const linked = card !== null && card.enabled;
      const mine = holds(hostId);
      const says = !linked ? 'Not linked' : mine ? (card.kind === 'connected' ? 'A project here' : 'A project here · not reachable now') : 'Not a project here';
      const hint = !linked
        ? `Link ${name} in Settings › Agents to start its agents in this folder`
        : !mine
          ? `${name} has no project for this folder: add the folder in ${name} to start its agents here`
          : hostId === 't3'
            ? 'Its conversations here run in T3 Code, with the providers and models T3 Code offers'
            : 'Its conversations here run in Orca’s workspaces of this folder';
      return row(name, hint, h('span', { class: `pjs-state${mine ? ' on' : ''}`, dataset: { host: hostId } }, says), linked ? null : toAgents());
    });
    const agents = section(
      'Agents here',
      'Who runs the conversations of this project, and where their choices are made.',
      ...hostRows,
      row('Agent and model', 'Chosen for each conversation on the desk’s chip, which starts at the last one used; the defaults are the same for every project', h('div', { class: 'pjs-inline' }, h('button', { class: 'btn sm pjs-new', type: 'button', on: { click: () => this.deps.newTask(group.root) } }, 'New Conversation Here…'), toAgents('Defaults in Settings › Agents'))),
      // Orca's bots are said where Orca is one of the hosts here (and never on a page of T3 Code's alone).
      hostsHere.includes('orca') ? row('Bots and bot teams', 'Orca’s bots and bot teams are not tied to a project: each has a home of its own in Orca and its settings on its own page (press its row under Orca’s Bots)', null) : null,
    );

    // What its agents are given, in each provider's own files (skills-mcp.ts), and what Mozel runs in its folder.
    inst.skm ??= new SkillsMcpPanel({ report: this.deps.report });
    inst.skm.show(group.id);
    inst.pjo ??= new ProjectOwnPanel({ report: this.deps.report });
    inst.pjo.show(group.root);
    const given = section('What its agents are given', 'Skills and MCP servers written into this project’s own files: every agent that starts here reads them.', inst.skm.el);
    const own = section('Scripts and variables', 'What Mozel runs in this folder: your commands beside a conversation, and the variables they are given.', inst.pjo.el);
    // (`.pjs`, not `.pj-settings`: that is the page's own class, `pj-${page}`.)
    inst.body.append(h('div', { class: 'pjs', attrs: { 'aria-label': `Settings of ${group.name}` } }, project, agents, given, own));
  }

  private drawChanges(inst: Instance, place: { space: Space; group: TabGroup & { root: string } }, facts: Array<{ task: Task; bead: Bead }>): void {
    const rows = facts.filter((one) => one.task.repository);
    if (rows.length === 0) {
      inst.body.append(h('p', { class: 'pj-empty' }, `No task of ${place.group.name} has changed anything yet.`));
      this.drawInbox(inst, place.group.root);
      this.drawIssues(inst, place.group.root);
      return;
    }
    const list = h('ul', { class: 'pj-rows pj-changes-rows' });
    const changes = this.deps.store.state.taskChanges;
    for (const { task, bead } of rows) {
      const added = changes[task.id]?.added ?? 0;
      const removed = changes[task.id]?.removed ?? 0;
      const pull = task.pull ? `#${task.pull.number} ${task.pull.state}` : '';
      const line = [task.branch ?? (task.isolation === 'local' ? 'in the project' : ''), added + removed > 0 ? `+${added} −${removed}` : 'no changes', pull].filter((part) => part !== '').join(' · ');
      list.append(
        h(
          'li',
          {},
          h(
            'button',
            { class: 'pj-row', type: 'button', title: 'Its review: what it changed, its commits and pull request', on: { click: () => this.deps.showReview(task.id) } },
            this.figure(task, bead),
            h('span', { class: 'pj-row-words' }, h('span', { class: 'pj-row-title' }, task.title), h('span', { class: 'pj-row-line' }, line)),
            icon('chevron', 12),
          ),
        ),
      );
    }
    inst.body.append(list);
    // The project's open pull requests by anybody, those asking the user's review first; then its open issues.
    this.drawInbox(inst, place.group.root);
    this.drawIssues(inst, place.group.root);
  }

  /** A task's figure, as its row in the sidebar has it. */
  private figure(task: Task, bead: Bead): HTMLElement {
    const { level } = figureOf(task, this.deps.store.state.tasks);
    return agentBall({ level, tone: toneOf(this.deps.store.state, task), state: ballState(bead), size: level === 'lead' ? 16 : 12, key: task.id, mark: bead });
  }


  /** What of a conversation the overview's rows show: its wait, whether it was read, its last words, its lead. */
  private homeFacts(task: Task, thread: UiState['threads'][number] | null): unknown[] {
    return [thread ? inboxKind(thread, Date.now()) : null, thread?.title ?? null, thread?.lastSaid.slice(-200) ?? '', thread?.updatedAt ?? 0, task.parent ?? task.askedBy ?? null, task.threadId && this.deps.listed ? this.deps.listed(task.threadId) : true];
  }

  /**
   * The overview's three parts: Waiting for you (an approval, a question, a plan, a failure; an answer nobody read is not
   * one, it is marked among the latest), At work (a lead and its sub-agents one row, with their count), and the latest
   * few (five, the rest behind Show All). Nothing the right sidebar does not list (helper asks, quick chats).
   */
  private drawShelves(inst: Instance, root: string, facts: Array<{ task: Task; bead: Bead; status: ReturnType<typeof taskStateIn>['status']; thread: UiState['threads'][number] | null }>): void {
    const now = Date.now();
    const view = overviewOf(facts, { kindOf: (thread) => inboxKind(thread, now), ...(this.deps.listed ? { listed: this.deps.listed } : {}) });
    const shelves = h('div', { class: 'pj-shelves' });
    const shelf = (key: string, says: string, rows: Array<OverviewRow<(typeof facts)[number]>>, line: (row: OverviewRow<(typeof facts)[number]>) => string, more: HTMLElement | null = null): HTMLElement => {
      const list = h('ul', { class: 'pj-rows' });
      for (const row of rows) list.append(h('li', {}, this.glanceRow(row, line(row))));
      return h('section', { class: `pj-shelf pj-${key}`, attrs: { 'aria-label': says } }, h('h2', { class: 'pj-shelf-head' }, says, h('span', { class: 'n' }, String(rows.length))), list, more);
    };
    const changes = this.deps.store.state.taskChanges;
    if (view.waiting.length > 0)
      shelves.append(
        shelf('needs', 'Waiting for you', view.waiting, ({ fact, lead }) => {
          const said = beadSays(fact.status, fact.thread, { changes: changes[fact.task.id], pull: fact.task.pull }).text;
          return [glanceLine(said), lead ? `in ${lead.title}` : ''].filter(Boolean).join(' · ');
        }),
      );
    if (view.working.length > 0) shelves.append(shelf('works', 'At work', view.working, ({ fact }) => glanceLine(fact.thread?.doing || fact.status.text) || 'Working'));
    if (view.recent.length > 0) {
      const open = this.recentOpen.has(root);
      const shown = open ? view.recent : view.recent.slice(0, RECENT_SHOWN);
      const more =
        view.recent.length > RECENT_SHOWN
          ? h(
              'button',
              {
                class: 'btn ghost sm pj-show-all',
                type: 'button',
                on: {
                  click: () => {
                    if (open) this.recentOpen.delete(root);
                    else this.recentOpen.add(root);
                    inst.sig = '';
                    this.sync([...this.itemsShown()], new Map(), this.focusId, true);
                    inst.body.querySelector<HTMLElement>('.pj-show-all')?.focus({ preventScroll: true });
                  },
                },
              },
              open ? 'Show Fewer' : `Show All ${view.recent.length}`,
            )
          : null;
      const recent = shelf(
        'recent',
        'Latest',
        shown,
        ({ fact }) => {
          const pull = fact.task.pull;
          const said = fact.thread ? glanceLine(fact.thread.lastSaid, true) : '';
          return said || (pull ? pullWords(pull) : '') || glanceLine(beadLine(fact.status, fact.thread, { changes: changes[fact.task.id], pull }));
        },
        more,
      );
      // The count is of them all, shown or not; the unread among every conversation listed, for the Inbox's sum.
      recent.querySelector('.pj-shelf-head .n')!.textContent = String(view.recent.length);
      recent.dataset['unread'] = String(view.unread);
      shelves.append(recent);
    }
    if (facts.length === 0) shelves.append(h('p', { class: 'pj-empty' }, 'Nothing here yet: what is started above shows here.'));
    inst.body.append(shelves);
  }

  /** A row of the overview: the figure, the title (with its sub-agents' count), one plain line, when; a press opens it. */
  private glanceRow(row: OverviewRow, line: string): HTMLElement {
    const { task, bead, thread } = row.fact;
    const kids = row.kids > 0 ? h('span', { class: 'pj-row-kids', title: row.kidsAtWork > 0 ? `${row.kidsAtWork} at work` : 'None at work' }, `${row.kids} ${row.kids === 1 ? 'sub-agent' : 'sub-agents'}`) : null;
    const el = h(
      'button',
      {
        class: 'pj-row',
        type: 'button',
        // (Its figure already carries the dot of an answer not read: no second mark.) Its task names it for the place
        // kept when the page goes behind other tabs.
        dataset: { task: task.id, ...(row.unread ? { unread: '' } : {}) },
        ...(row.unread ? { attrs: { 'aria-description': 'An answer not read yet' } } : {}),
        on: { click: () => (task.tabId ? void api.invoke('item:activate', { itemId: task.tabId }).catch(this.deps.report) : this.deps.showReview(task.id)) },
      },
      this.figure(task, bead),
      h('span', { class: 'pj-row-words' }, h('span', { class: 'pj-row-head' }, h('span', { class: 'pj-row-title' }, task.title), kids), line ? h('span', { class: 'pj-row-line' }, line) : null),
      h('span', { class: 'pj-row-time' }, relativeTime(thread?.updatedAt ?? task.createdAt)),
    );
    return el;
  }

  // ----- the project's board -------------------------------------------------------------------------------------------

  /**
   * Its tasks in four columns, each where the user put it or else where its state puts it (shared/tasks.ts
   * `boardStage`); To do also holds what is kept for later. A card is moved by a drag to another column, or with the
   * arrow keys; one put by hand is marked, and Auto gives it back to its state.
   */
  private drawBoard(inst: Instance, root: string, facts: Array<{ task: Task; bead: Bead; status: ReturnType<typeof taskStateIn>['status'] }>): void {
    const board = h('div', { class: 'pjb', attrs: { role: 'group', 'aria-label': 'Board' } });
    this.readChangesOf(root, facts.map((one) => one.task));
    const drafts = this.deps.store.state.drafts.filter((draft) => draft.folder === root);
    const move = (task: Task, stage: TaskStage | null): void => void api.invoke('task:stage', { taskId: task.id, stage }).catch(this.deps.report);
    const changes = this.deps.store.state.taskChanges;
    const stageOf = (one: { task: Task; bead: Bead; status: ReturnType<typeof taskStateIn>['status'] }): TaskStage => {
      const read = changes[one.task.id];
      return boardStage(one.task, one.bead, { answered: one.status.text === 'answered', changed: (read?.files.length ?? 0) > 0 || (read?.ahead ?? 0) > 0 });
    };
    for (const stage of TASK_STAGES) {
      const here = facts.filter((one) => stageOf(one) === stage).sort((a, b) => b.task.createdAt - a.task.createdAt);
      const list = h('ul', { class: 'pjb-list' });
      const column = h('section', { class: `pjb-col pjb-${stage}`, dataset: { stage }, attrs: { 'aria-label': STAGE_NAMES[stage] } }, h('h2', { class: 'pjb-head' }, h('span', {}, STAGE_NAMES[stage]), h('span', { class: 'pjb-count' }, String(here.length + (stage === 'todo' ? drafts.length : 0)))), list);
      // A card dropped here is put here by hand.
      column.addEventListener('dragover', (event) => {
        if (!event.dataTransfer?.types.includes('application/x-mozel-task')) return;
        event.preventDefault();
        column.classList.add('over');
      });
      column.addEventListener('dragleave', (event) => {
        if (!column.contains(event.relatedTarget as Node | null)) column.classList.remove('over');
      });
      column.addEventListener('drop', (event) => {
        column.classList.remove('over');
        const taskId = event.dataTransfer?.getData('application/x-mozel-task');
        const task = facts.find((one) => one.task.id === taskId)?.task;
        if (!task) return;
        event.preventDefault();
        if (stageOf(facts.find((one) => one.task.id === taskId)!) !== stage || !task.stage) move(task, stage);
      });
      if (stage === 'todo')
        for (const draft of drafts)
          list.append(
            h('li', {}, h('button', { class: 'pjb-card pjb-draft', type: 'button', title: 'Kept for later: press to start it', on: { click: () => this.deps.openDraft(draft) } }, h('span', { class: 'pjb-title' }, draft.prompt.split('\n')[0]!.slice(0, 120)), h('span', { class: 'pjb-line' }, `Kept ${relativeTime(draft.createdAt)} ago`))),
          );
      for (const { task, bead, status } of here) {
        const card = h(
          'button',
          {
            class: `pjb-card${task.stage ? ' placed' : ''}`,
            type: 'button',
            title: `${task.title}\nDrag to another column, or move it with ← and →`,
            dataset: { task: task.id },
            attrs: { draggable: 'true' },
            on: { click: () => (task.tabId ? void api.invoke('item:activate', { itemId: task.tabId }).catch(this.deps.report) : this.deps.showReview(task.id)) },
          },
          h('span', { class: 'pjb-top' }, this.figure(task, bead), h('span', { class: 'pjb-title' }, task.title)),
          h('span', { class: 'pjb-line' }, status.text && status.text !== 'quiet' ? status.text : relativeTime(task.createdAt)),
        );
        card.addEventListener('dragstart', (event) => {
          event.dataTransfer?.setData('application/x-mozel-task', task.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        });
        card.addEventListener('keydown', (event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          const at = TASK_STAGES.indexOf(stage) + (event.key === 'ArrowRight' ? 1 : -1);
          const to = TASK_STAGES[at];
          if (!to) return;
          event.preventDefault();
          move(task, to);
          // The keyboard follows the card to its column once it is drawn there.
          requestAnimationFrame(() => requestAnimationFrame(() => board.ownerDocument.querySelector<HTMLElement>(`.pjb-card[data-task="${task.id}"]`)?.focus()));
        });
        const item = h('li', {}, card);
        // Put here by hand: said, and given back to its state by a press.
        if (task.stage) item.append(h('button', { class: 'pjb-auto', type: 'button', title: 'Back to where its state puts it', on: { click: () => move(task, null) } }, 'Auto'));
        list.append(item);
      }
      if (list.childElementCount === 0) list.append(h('li', { class: 'pjb-empty' }, stage === 'todo' ? 'Nothing waits to begin.' : 'Nothing here.'));
      board.append(column);
    }
    inst.body.append(board);
  }

  /** When each project's board last asked what its tasks changed. */
  private readonly boardRead = new Map<string, number>();

  /**
   * What the project's tasks changed, read again when its board is shown (at most every ten seconds): a task's column
   * hangs on it, and the app reads it for every task only every so often. What is read goes where the sidebar's marks
   * read it too.
   */
  private readChangesOf(root: string, tasks: Task[]): void {
    const now = Date.now();
    if (now - (this.boardRead.get(root) ?? 0) < 10_000) return;
    this.boardRead.set(root, now);
    for (const task of tasks) {
      if (task.phase !== 'ready' || !task.repository) continue;
      void api.invoke('task:changes', { taskId: task.id, fresh: true }).then(
        (changes) => {
          const store = this.deps.store;
          if (JSON.stringify(store.state.taskChanges[task.id] ?? null) !== JSON.stringify(changes)) store.update((s) => ({ taskChanges: { ...s.taskChanges, [task.id]: changes } }));
        },
        () => undefined,
      );
    }
  }

  /** A page of a project (a tab in its folder; the one open comes to the front). */
  private open(groupId: string, page: ProjectItem['page']): void {
    void api.invoke('project:page', { groupId, page }).catch(this.deps.report);
  }

  // ----- a lead's team (shared/team.ts): who is in it, whether its agents may talk, and what was said, as a chat ---------

  /** The team's page: kept per lead while the window lives; drawn again when its record changes. */
  private drawTeam(inst: Instance, lead: string | null): void {
    if (!lead) {
      inst.body.append(h('p', { class: 'pj-empty' }, 'This page belongs to a conversation that is gone.'));
      return;
    }
    inst.lead = lead;
    const box = h('section', { class: 'tm' });
    inst.teamEl = box;
    inst.body.append(box);
    this.fillTeam(inst);
    void this.readTeam(lead);
  }

  /** The team's record changed (a message, a report, the switch): every page of it reads it again. */
  teamChanged(lead: string): void {
    if ([...this.instances.values()].some((inst) => inst.lead === lead)) void this.readTeam(lead);
  }

  private async readTeam(lead: string): Promise<void> {
    const view = await api.invoke('team:log', { lead }).catch(() => null);
    if (!view) return;
    this.teams.set(lead, view);
    for (const inst of this.instances.values()) if (inst.lead === lead && inst.teamEl) this.fillTeam(inst);
  }

  private fillTeam(inst: Instance): void {
    const lead = inst.lead;
    const box = inst.teamEl;
    if (!lead || !box) return;
    const view = this.teams.get(lead);
    const state = this.deps.store.state;
    // The words being written stay, and so does the keyboard (the record is drawn again whenever an agent speaks).
    const field = inst.teamField ?? this.teamField(inst);
    const active = document.activeElement;
    const keep = active instanceof HTMLElement && box.contains(active) ? (active === field ? 'field' : (active.dataset['keep'] ?? null)) : null;
    clear(box);
    if (!view) {
      box.append(h('p', { class: 'pj-empty' }, 'Reading the team…'));
      return;
    }
    const taskOf = (threadId: string): Task | undefined => state.tasks.find((one) => one.threadId === threadId);
    const nameOf = (threadId: string): string => (threadId === TEAM_USER ? 'You' : (taskOf(threadId)?.title ?? state.threads.find((one) => one.id === threadId)?.title ?? 'A conversation that is gone'));
    const fig = (threadId: string, size: number): HTMLElement => {
      const task = taskOf(threadId);
      if (!task) return h('span', { class: 'tm-gone', attrs: { 'aria-hidden': 'true' } });
      const { level } = figureOf(task, state.tasks);
      const { bead } = taskStateIn(state, task);
      return agentBall({ level, tone: toneOf(state, task), state: ballState(bead), size, key: task.id, mark: bead });
    };
    // Who is in it: its lead, then its children, each a way to its conversation.
    const members = h('div', { class: 'tm-members', attrs: { role: 'list', 'aria-label': 'This team' } });
    for (const threadId of view.members) {
      const task = taskOf(threadId);
      members.append(
        h(
          'button',
          {
            class: 'tm-member',
            type: 'button',
            dataset: { keep: `m:${threadId}` },
            title: `${nameOf(threadId)}: open its conversation`,
            attrs: { role: 'listitem' },
            on: { click: () => (task?.tabId ? void api.invoke('item:activate', { itemId: task.tabId }).catch(this.deps.report) : undefined) },
          },
          fig(threadId, threadId === lead ? 20 : 17),
          h('span', {}, nameOf(threadId)),
        ),
      );
    }
    // Whether its agents may talk to each other (off by default), and how much they did this hour.
    const toggle = h('input', { type: 'checkbox', checked: view.talk, dataset: { keep: 'talk' } });
    toggle.addEventListener('change', () => void api.invoke('team:talk', { lead, on: toggle.checked }).catch(this.deps.report));
    const talk = h('label', { class: 'tm-talk' }, toggle, h('span', {}, 'Its agents talk to each other'));
    const budget = h('span', { class: 'tm-budget' }, view.talk ? `${view.thisHour} of ${view.budget} messages among them this hour` : 'Each speaks with its lead only');
    box.append(members, h('div', { class: 'tm-bar' }, talk, budget));
    if (view.paused) {
      box.append(
        h(
          'div',
          { class: 'tm-paused', attrs: { role: 'status' } },
          h('span', {}, `Paused after ${HOPS_MAX} messages among the agents without a word of yours.`),
          h('button', { class: 'btn sm', type: 'button', dataset: { keep: 'resume' }, on: { click: () => void api.invoke('team:resume', { lead }).catch(this.deps.report) } }, 'Let Them Go On'),
        ),
      );
    }
    // What was said: asks, words to a child, reports, messages among them, the user's own, as one chat.
    const log = h('ol', { class: 'tm-log', attrs: { 'aria-label': 'What was said in this team' } });
    for (const note of view.notes) log.append(this.teamLine(note, nameOf, fig));
    if (view.notes.length === 0) log.append(h('li', { class: 'tm-empty' }, 'Nothing said yet: what its lead asks of each agent, and what they say, stands here.'));
    box.append(log);
    // To whom: a row of the team's figures, none chosen saying it to all.
    const picks = new Set([...(this.teamPicks.get(lead) ?? [])].filter((one) => view.members.includes(one)));
    this.teamPicks.set(lead, picks);
    const to = h('div', { class: 'tm-to', attrs: { role: 'group', 'aria-label': 'Say it to' } });
    for (const threadId of view.members) {
      const on = picks.has(threadId);
      to.append(
        h(
          'button',
          {
            class: `tm-pick${on ? ' on' : ''}`,
            type: 'button',
            dataset: { keep: `p:${threadId}` },
            title: on ? `Not only to ${nameOf(threadId)}` : `Only to ${nameOf(threadId)} (with any others chosen)`,
            attrs: { 'aria-pressed': String(on) },
            on: {
              click: () => {
                if (picks.has(threadId)) picks.delete(threadId);
                else picks.add(threadId);
                this.fillTeam(inst);
              },
            },
          },
          fig(threadId, 15),
          h('span', {}, nameOf(threadId)),
        ),
      );
    }
    field.placeholder = picks.size === 0 ? 'Say something to the whole team' : `Say something to ${[...picks].map(nameOf).join(', ')}`;
    const send = h('button', { class: 'btn primary sm', type: 'button', dataset: { keep: 'send' }, on: { click: () => this.postTeam(inst) } }, 'Send');
    box.append(h('div', { class: 'tm-compose' }, to, field, h('div', { class: 'tm-foot' }, h('span', { class: 'pj-hint' }, picks.size === 0 ? 'To every agent of the team, as your own words' : 'Only to those chosen, as your own words'), send)));
    if (keep === 'field') field.focus({ preventScroll: true });
    else if (keep) box.querySelector<HTMLElement>(`[data-keep="${CSS.escape(keep)}"]`)?.focus({ preventScroll: true });
  }

  private teamField(inst: Instance): HTMLTextAreaElement {
    const field = h('textarea', { class: 'tm-field', attrs: { rows: '2', 'aria-label': 'What to say to the team' } });
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        this.postTeam(inst);
      }
    });
    inst.teamField = field;
    return field;
  }

  private postTeam(inst: Instance): void {
    const lead = inst.lead;
    const field = inst.teamField;
    if (!lead || !field) return;
    const text = field.value.trim();
    if (text === '') return;
    const to = [...(this.teamPicks.get(lead) ?? [])];
    void api.invoke('team:post', { lead, to, text }).then(() => {
      if (field.value.trim() === text) field.value = '';
    }, this.deps.report);
  }

  /** A line of the team's chat: who said it, to whom, when, and what; the user's own on the right. */
  private teamLine(note: TeamNote, nameOf: (threadId: string) => string, fig: (threadId: string, size: number) => HTMLElement): HTMLElement {
    if (note.kind === 'resume') return h('li', { class: 'tm-line tm-mark' }, `You let the agents go on · ${relativeTime(note.at)}`);
    const mine = note.from === TEAM_USER;
    const verb: Record<Exclude<TeamNote['kind'], 'resume'>, string> = { ask: 'asked', tell: 'said to', report: 'reported to', peer: 'told', user: 'to' };
    const words = noteLine(note.text, 4000);
    const long = note.text.split('\n').length > 6 || note.text.length > 600;
    const text = h('div', { class: `tm-text${long ? ' folded' : ''}` }, note.kind === 'report' && note.text === '(said nothing)' ? 'Ended its turn without a word.' : note.text);
    const head = h(
      'div',
      // Who said it, by figure and name; a figure here shows who it is, not what it does now (it stands still).
      { class: 'tm-head', dataset: { figs: 'still' } },
      mine ? null : fig(note.from, 18),
      h('b', {}, mine ? 'You' : nameOf(note.from)),
      h('span', { class: 'tm-verb' }, verb[note.kind]),
      ...note.to.slice(0, 4).flatMap((threadId) => [fig(threadId, 16), h('span', { class: 'tm-to-name' }, nameOf(threadId))]),
      note.to.length > 4 ? h('span', { class: 'tm-verb' }, `and ${note.to.length - 4} more`) : null,
      h('time', { class: 'tm-time', attrs: { datetime: new Date(note.at).toISOString() } }, relativeTime(note.at)),
    );
    const line = h('li', { class: `tm-line tm-${note.kind}${mine ? ' mine' : ''}`, title: words }, head, text);
    if (long) {
      const more = h('button', { class: 'cv-more', type: 'button' }, 'Show all');
      more.addEventListener('click', () => {
        const folded = text.classList.toggle('folded');
        more.textContent = folded ? 'Show all' : 'Show less';
      });
      line.append(more);
    }
    return line;
  }

  // ----- publish to the host -------------------------------------------------------------------------------------------

  /**
   * A door to publish the project, shown only for a repository without an origin; its form opens under the doors. Kept
   * for the project across redraws of the page (it is drawn again whenever an agent of the project speaks): what is
   * typed in it, and what publishing answered, stay.
   */
  private publishDoor(root: string, name: string): HTMLElement[] {
    const kept = this.publishing.get(root);
    if (kept) {
      void api.invoke('project:origin', { folder: root }).then((facts) => (kept[0]!.hidden = !facts.repository || facts.origin), () => undefined);
      return kept;
    }
    const door = h('button', { class: 'pj-door pj-publish-door', type: 'button', hidden: true, title: 'A new repository on GitHub with your own gh, this one pushed to it' }, icon('arrowup', 15), h('span', { class: 'pj-door-says' }, 'Publish to GitHub…'));
    const form = h('div', { class: 'pj-publish', hidden: true });
    const nameField = h('input', { class: 'pj-publish-name', type: 'text', value: repoName(root), spellcheck: false, attrs: { 'aria-label': 'The repository’s name on GitHub' } });
    const privateBox = h('input', { type: 'checkbox', checked: true, attrs: { 'aria-label': 'Keep it private' } });
    const command = h('code', { class: 'pj-publish-cmd' });
    const says = h('p', { class: 'pj-publish-says', attrs: { role: 'status' } });
    const go = h('button', { class: 'btn sm primary', type: 'button' }, 'Publish');
    const cancel = h('button', { class: 'btn sm ghost', type: 'button' }, 'Cancel');
    const show = (): void => {
      command.textContent = `gh repo create ${nameField.value.trim() || '…'} ${privateBox.checked ? '--private' : '--public'} --source ${shortenPath(root, this.deps.home())} --remote origin --push`;
    };
    nameField.addEventListener('input', show);
    privateBox.addEventListener('change', show);
    show();
    door.addEventListener('click', () => {
      form.hidden = !form.hidden;
      if (!form.hidden) nameField.focus();
    });
    cancel.addEventListener('click', () => (form.hidden = true));
    go.addEventListener('click', () => {
      go.disabled = true;
      says.textContent = 'Publishing…';
      api.invoke('project:publish', { folder: root, name: nameField.value.trim(), visibility: privateBox.checked ? 'private' : 'public' }).then(
        ({ url }) => {
          says.textContent = url ? `Published: ${url}` : 'Published.';
          door.hidden = true;
          go.hidden = true;
          cancel.textContent = 'Close';
          go.disabled = false;
        },
        (error: unknown) => {
          says.textContent = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
          go.disabled = false;
        },
      );
    });
    form.append(
      h('div', { class: 'pj-publish-row' }, h('span', {}, `Publish ${name} as`), nameField, h('label', { class: 'pj-publish-private' }, privateBox, h('span', {}, 'Private'))),
      h('p', { class: 'pj-publish-note' }, 'Runs with your own gh, signed in by you; your commits are pushed to it. Nothing else is sent.'),
      command,
      says,
      h('div', { class: 'pj-publish-row' }, go, cancel),
    );
    void api.invoke('project:origin', { folder: root }).then(
      (facts) => {
        door.hidden = !facts.repository || facts.origin;
      },
      () => undefined,
    );
    this.publishing.set(root, [door, form]);
    return [door, form];
  }

  // ----- the project's evals (shared/evals.ts) -------------------------------------------------------------------------

  /** Each project's evals as last read, drawn once and kept across the page's redraws. */
  private readonly evalPages = new Map<
    string,
    { el: HTMLElement; key: string; cases: { cases: EvalCase[] | null; problem: string; agents: Array<{ id: string; name: string }>; runner: { hostId: AgentHostId | null; why: string } } | null; runs: EvalRun[] | null; chosen: Set<string>; access: AgentAccess; error: string; starting: boolean }
  >();

  private drawEvals(inst: Instance, root: string): void {
    let kept = this.evalPages.get(root);
    if (!kept) {
      kept = { el: h('div', { class: 'pjev' }), key: '', cases: null, runs: null, chosen: new Set(), access: 'accept-edits', error: '', starting: false };
      this.evalPages.set(root, kept);
      void this.readEvals(root);
    }
    this.fillEvals(root);
    inst.body.append(kept.el);
  }

  /** Main says a project's evals changed (a run made, a cell checked). */
  evalsChanged(folder: string): void {
    if (this.evalPages.has(folder)) void this.readEvals(folder);
  }

  private async readEvals(root: string): Promise<void> {
    const kept = this.evalPages.get(root);
    if (!kept) return;
    try {
      const [cases, runs] = await Promise.all([api.invoke('evals:cases', { folder: root }), api.invoke('evals:list', { folder: root })]);
      kept.cases = cases;
      kept.runs = runs;
      // The first time: every agent there is (up to four) is chosen.
      if (kept.chosen.size === 0) for (const agent of cases.agents.slice(0, 4)) kept.chosen.add(agent.id);
    } catch (error) {
      kept.error = errorWords(error);
    }
    this.fillEvals(root);
  }

  private startEvals(root: string): void {
    const kept = this.evalPages.get(root);
    if (!kept || kept.starting) return;
    kept.starting = true;
    kept.error = '';
    this.fillEvals(root);
    api.invoke('evals:run', { folder: root, presetIds: [...kept.chosen], access: kept.access }).then(
      () => {
        kept.starting = false;
        void this.readEvals(root);
      },
      (error: unknown) => {
        kept.starting = false;
        kept.error = errorWords(error);
        this.fillEvals(root);
      },
    );
  }

  private fillEvals(root: string): void {
    const kept = this.evalPages.get(root);
    if (!kept) return;
    const key = JSON.stringify([kept.cases, kept.runs, [...kept.chosen], kept.access, kept.error, kept.starting]);
    if (key === kept.key) return;
    kept.key = key;
    clear(kept.el);
    const answer = kept.cases;
    if (!answer) {
      kept.el.append(h('p', { class: 'pjev-note' }, kept.error || 'Reading the project’s evals…'));
      return;
    }
    // The project's host runs no evals (Orca makes no worktree for a chat through Mozel): said in its name, a press away
    // from it, and nothing offered to run (no other host's is used instead).
    const runner = answer.runner;
    if (runner.why !== '') {
      const hostId = runner.hostId;
      kept.el.append(h('p', { class: 'pjev-note pjev-not-here' }, runner.why));
      // (In a block of its own: the page's column would stretch a button to its width.)
      if (hostId) kept.el.append(h('div', {}, h('button', { class: 'btn sm pjev-open-host', type: 'button', on: { click: () => void api.invoke('hosts:open', { hostId }).catch(this.deps.report) } }, `Open ${HOST_INFO[hostId].name}`)));
      return;
    }
    if (!answer.cases) {
      kept.el.append(
        h('p', { class: 'pjev-note' }, `${answer.problem} An eval is a task with a check: each case is given to each agent you choose, in a worktree of its own, and its check runs there when the agent’s first turn has ended (exit 0 passes).`),
        h('pre', { class: 'pjev-example' }, '{\n  "cases": [\n    { "title": "Keep the last line", "prompt": "The parser drops the last line of a file. Fix it.", "check": "npm test -- parser" }\n  ]\n}'),
        h('p', { class: 'pjev-note' }, 'Put it in .mozel/evals.json of the project, then open this page again.'),
      );
      return;
    }
    // The agents, the access they run with, and the press.
    const agents = h('div', { class: 'pjev-agents', attrs: { role: 'group', 'aria-label': 'Agents to run them' } });
    for (const agent of answer.agents)
      agents.append(
        h(
          'button',
          {
            class: 'pjev-agent',
            type: 'button',
            attrs: { 'aria-pressed': String(kept.chosen.has(agent.id)) },
            on: {
              click: () => {
                if (kept.chosen.has(agent.id)) kept.chosen.delete(agent.id);
                else if (kept.chosen.size < 4) kept.chosen.add(agent.id);
                this.fillEvals(root);
              },
            },
          },
          agent.name,
        ),
      );
    const access = h(
      'select',
      { class: 'pjev-access', attrs: { 'aria-label': 'What they may do' } },
      ...(['accept-edits', 'auto', 'supervised', 'full'] as const).map((one) => h('option', { attrs: { value: one } }, one === 'accept-edits' ? 'Edits accepted' : one === 'auto' ? 'Auto' : one === 'supervised' ? 'Ask first' : 'Full access')),
    );
    access.value = kept.access;
    access.addEventListener('change', () => {
      kept.access = access.value as AgentAccess;
      this.fillEvals(root);
    });
    const go = h('button', { class: 'btn sm primary pjev-run', type: 'button', disabled: kept.starting || kept.chosen.size === 0, on: { click: () => this.startEvals(root) } }, kept.starting ? 'Starting…' : `Run ${answer.cases.length} × ${kept.chosen.size}`);
    kept.el.append(h('div', { class: 'pjev-top' }, agents, access, go));
    if (kept.error !== '') kept.el.append(h('p', { class: 'pjev-error', attrs: { role: 'alert' } }, kept.error));
    // The cases, each with the command that checks it (what runs on the press is in sight before it).
    const run = kept.runs?.[0] ?? null;
    const table = h('table', { class: 'pjev-table' });
    const heads = run ? run.presets : answer.agents.filter((agent) => kept.chosen.has(agent.id));
    table.append(
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', { attrs: { scope: 'col' } }, 'Case'),
          ...heads.map((agent) => {
            const score = run ? evalScore(run, agent.id) : null;
            return h('th', { attrs: { scope: 'col' } }, h('span', { class: 'pjev-agent-name' }, agent.name), score ? h('span', { class: 'pjev-score' }, `${score.passed} / ${score.of}`) : null);
          }),
        ),
      ),
    );
    const body = h('tbody', {});
    const cases = run ? run.cases : answer.cases;
    cases.forEach((one, caseIndex) => {
      const row = h('tr', {}, h('th', { attrs: { scope: 'row' } }, h('span', { class: 'pjev-title' }, one.title), h('code', { class: 'pjev-check' }, one.check)));
      for (const agent of heads) {
        const cell = run?.cells.find((c) => c.caseIndex === caseIndex && c.presetId === agent.id) ?? null;
        const words = !cell ? '—' : cell.state === 'working' ? 'Working' : cell.state === 'checking' ? 'Checking' : cell.state === 'passed' ? 'Passed' : cell.state === 'failed' ? 'Failed' : 'Not run';
        const time = cell?.ms ? ` · ${Math.round(cell.ms / 1000)} s` : '';
        row.append(
          h(
            'td',
            { class: `pjev-cell ${cell?.state ?? 'none'}` },
            cell?.taskId
              ? h('button', { class: 'pjev-open', type: 'button', title: cell.said || 'Its task: what it changed', on: { click: () => this.deps.showReview(cell.taskId!) } }, h('span', { class: 'pjev-mark' }), `${words}${time}`)
              : h('span', { title: cell?.said ?? '' }, words),
          ),
        );
      }
      body.append(row);
    });
    table.append(body);
    kept.el.append(table);
    if (run) kept.el.append(h('p', { class: 'pjev-note' }, `Run ${relativeTime(run.at)} ago with ${run.presets.map((agent) => agent.name).join(', ')}. A press on a cell opens its task; its title says what the check printed last.`));
  }

  // ----- the project's inbox of pull requests --------------------------------------------------------------------------

  /** Each project's open pull requests as the host last said, drawn once and kept across the page's redraws. */
  private readonly inboxes = new Map<string, { el: HTMLElement; key: string; answer: { list: InboxLine[]; message: string } | null; asking: boolean; reviewing: Set<number>; error: string }>();

  private drawInbox(inst: Instance, root: string): void {
    let kept = this.inboxes.get(root);
    if (!kept) {
      kept = { el: h('section', { class: 'pjin', attrs: { 'aria-label': 'Open pull requests' } }), key: '', answer: null, asking: false, reviewing: new Set(), error: '' };
      this.inboxes.set(root, kept);
      void this.askInbox(root, false);
    }
    this.fillInbox(root);
    inst.body.append(kept.el);
  }

  private async askInbox(root: string, fresh: boolean): Promise<void> {
    const kept = this.inboxes.get(root);
    if (!kept || kept.asking) return;
    kept.asking = true;
    this.fillInbox(root);
    try {
      kept.answer = await api.invoke('project:pulls', { folder: root, ...(fresh ? { fresh: true } : {}) });
      kept.error = '';
    } catch (error) {
      kept.error = errorWords(error);
    }
    kept.asking = false;
    this.fillInbox(root);
  }

  private reviewPull(root: string, line: InboxLine): void {
    const kept = this.inboxes.get(root);
    if (!kept) return;
    kept.reviewing.add(line.number);
    kept.error = '';
    this.fillInbox(root);
    api.invoke('project:review-pull', { folder: root, number: line.number }).catch((error: unknown) => {
      kept.reviewing.delete(line.number);
      kept.error = errorWords(error);
      this.fillInbox(root);
    });
  }

  private fillInbox(root: string): void {
    const kept = this.inboxes.get(root);
    if (!kept) return;
    const key = JSON.stringify([kept.answer, kept.asking, [...kept.reviewing], kept.error]);
    if (key === kept.key) return;
    kept.key = key;
    clear(kept.el);
    const again = h('button', { class: 'iconbtn sm pjin-again', type: 'button', title: 'Ask the host again', disabled: kept.asking, attrs: { 'aria-label': 'Ask the host again' }, on: { click: () => void this.askInbox(root, true) } }, icon('reload', 12));
    kept.el.append(h('div', { class: 'pjin-top' }, h('h2', { class: 'pjin-head' }, 'Open pull requests'), again));
    if (kept.error !== '') kept.el.append(h('p', { class: 'pjin-error', attrs: { role: 'alert' } }, kept.error));
    const answer = kept.answer;
    if (answer === null) {
      kept.el.append(h('p', { class: 'pjin-note' }, 'Asking the host…'));
      return;
    }
    if (answer.list.length === 0) {
      kept.el.append(h('p', { class: 'pjin-note' }, answer.message || 'No open pull request.'));
      return;
    }
    const list = h('ul', { class: 'pjin-list' });
    for (const line of answer.list) {
      const stands = [line.author ?? '', line.draft ? 'Draft' : line.review === 'approved' ? 'Approved' : line.review === 'changes' ? 'Changes asked' : line.review === 'required' ? 'Waits for a review' : '', line.head === '' ? '' : line.base === '' ? line.head : `${line.head} → ${line.base}`].filter((part) => part !== '').join(' · ');
      const reviewing = kept.reviewing.has(line.number);
      list.append(
        h(
          'li',
          { class: `pjin-row${line.askedOfMe ? ' asked' : ''}`, dataset: { number: String(line.number) } },
          line.askedOfMe ? h('span', { class: 'pjin-asked', title: 'Your review is asked for' }) : null,
          h(
            'button',
            { class: 'pjin-open', type: 'button', title: `Opens #${line.number} on the host as a tab`, on: { click: () => void api.invoke('item:open-url', { input: line.url, background: false }).catch(this.deps.report) } },
            h('span', { class: 'pjin-number' }, `#${line.number}`),
            h('span', { class: 'pjin-words' }, h('span', { class: 'pjin-title' }, line.title), h('span', { class: 'pjin-line' }, line.askedOfMe ? `Asks your review · ${stands}` : stands)),
          ),
          h(
            'button',
            { class: 'btn sm ghost pjin-review', type: 'button', disabled: reviewing, title: 'The project’s agent reviews it on its branch, in a worktree of its own, and changes nothing', on: { click: () => this.reviewPull(root, line) } },
            reviewing ? 'Agent Reviews It' : 'Review with Agent',
          ),
        ),
      );
    }
    kept.el.append(list);
  }

  // ----- the project's open issues -------------------------------------------------------------------------------------

  /** Each project's open issues as the host last said (and Linear's, with a key), drawn once and kept across redraws. */
  private readonly issueLists = new Map<string, { el: HTMLElement; key: string; answer: { list: ProjectIssue[]; message: string } | null; asking: boolean; error: string }>();

  private drawIssues(inst: Instance, root: string): void {
    let kept = this.issueLists.get(root);
    if (!kept) {
      kept = { el: h('section', { class: 'pjis', attrs: { 'aria-label': 'Open issues' } }), key: '', answer: null, asking: false, error: '' };
      this.issueLists.set(root, kept);
      void this.askIssues(root);
    }
    this.fillIssues(root);
    inst.body.append(kept.el);
  }

  private async askIssues(root: string): Promise<void> {
    const kept = this.issueLists.get(root);
    if (!kept || kept.asking) return;
    kept.asking = true;
    this.fillIssues(root);
    try {
      kept.answer = await api.invoke('task:issues', { folder: root });
      kept.error = '';
    } catch (error) {
      kept.error = errorWords(error);
    }
    kept.asking = false;
    this.fillIssues(root);
  }

  /** The list: an issue's number (or Linear's name), its title and the start of its words; opened as a tab, or begun as a task. */
  private fillIssues(root: string): void {
    const kept = this.issueLists.get(root);
    if (!kept) return;
    const key = JSON.stringify([kept.answer, kept.asking, kept.error]);
    if (key === kept.key) return;
    kept.key = key;
    clear(kept.el);
    const again = h('button', { class: 'iconbtn sm pjis-again', type: 'button', title: 'Ask the host again', disabled: kept.asking, attrs: { 'aria-label': 'Ask the host again' }, on: { click: () => void this.askIssues(root) } }, icon('reload', 12));
    kept.el.append(h('div', { class: 'pjis-top' }, h('h2', { class: 'pjis-head' }, 'Open issues'), again));
    if (kept.error !== '') kept.el.append(h('p', { class: 'pjis-error', attrs: { role: 'alert' } }, kept.error));
    const answer = kept.answer;
    if (answer === null) {
      kept.el.append(h('p', { class: 'pjis-note' }, 'Asking the host…'));
      return;
    }
    if (answer.list.length === 0) {
      kept.el.append(h('p', { class: 'pjis-note' }, answer.message || 'No open issue.'));
      return;
    }
    const list = h('ul', { class: 'pjis-list' });
    for (const issue of answer.list.slice(0, 50)) {
      const name = issue.name ?? `#${issue.number}`;
      const words = issue.body.replace(/\s+/g, ' ').trim();
      list.append(
        h(
          'li',
          { class: 'pjis-row', dataset: { number: String(issue.number) } },
          h(
            'button',
            { class: 'pjis-open', type: 'button', title: `Opens ${name} on the host as a tab`, on: { click: () => void api.invoke('item:open-url', { input: issue.url, background: false }).catch((error: unknown) => this.deps.report(error)) } },
            h('span', { class: 'pjis-number' }, name),
            h('span', { class: 'pjis-words' }, h('span', { class: 'pjis-title' }, issue.title), words ? h('span', { class: 'pjis-line' }, words.slice(0, 160)) : null),
          ),
          h('button', { class: 'btn sm ghost pjis-start', type: 'button', title: 'A new task for it: its words in the field, to be read and changed before it starts', on: { click: () => this.deps.taskFromIssue(root, issue) } }, 'Start a Task'),
        ),
      );
    }
    kept.el.append(list);
  }

  // ----- the project's wiki (shared/wiki.ts) ---------------------------------------------------------------------------

  /**
   * Each project's wiki as last read, with its drawn document: kept for the project across redraws of the page (it is
   * drawn again whenever an agent of the project speaks), drawn anew only when what it shows changes.
   */
  private readonly wikis = new Map<string, { el: HTMLElement; key: string; answer: { wiki: Wiki | null; since: number | null; writing: boolean } | null; error: string; readAt: number; ask: WikiAsk }>();

  private drawWiki(inst: Instance, root: string): void {
    let kept = this.wikis.get(root);
    if (!kept) {
      kept = { el: h('div', { class: 'pjw' }), key: '', answer: null, error: '', readAt: 0, ask: this.askOf(root) };
      this.wikis.set(root, kept);
    }
    // Read when first shown, and again when shown after a while (the commits since it was written go on).
    if (Date.now() - kept.readAt > 30_000) void this.readWiki(root);
    this.fillWiki(root);
    inst.body.append(kept.el);
  }

  /** Main wrote a project's wiki, or began to: read it again where it is shown. */
  wikiWritten(folder: string): void {
    if (this.wikis.has(folder)) void this.readWiki(folder);
  }

  private async readWiki(root: string): Promise<void> {
    const kept = this.wikis.get(root);
    if (!kept) return;
    kept.readAt = Date.now();
    try {
      kept.answer = await api.invoke('project:wiki', { folder: root });
    } catch (error) {
      kept.error = errorWords(error);
    }
    this.fillWiki(root);
  }

  private writeWiki(root: string): void {
    const kept = this.wikis.get(root);
    if (!kept) return;
    kept.error = '';
    kept.answer = { wiki: kept.answer?.wiki ?? null, since: kept.answer?.since ?? null, writing: true };
    this.fillWiki(root);
    api.invoke('project:wiki-write', { folder: root }).then(
      () => void this.readWiki(root),
      (error: unknown) => {
        kept.error = errorWords(error);
        void this.readWiki(root);
      },
    );
  }

  private fillWiki(root: string): void {
    const kept = this.wikis.get(root);
    if (!kept) return;
    const answer = kept.answer;
    const key = JSON.stringify([answer, kept.error]);
    if (key === kept.key) return;
    kept.key = key;
    clear(kept.el);
    if (answer === null && kept.error === '') {
      kept.el.append(h('p', { class: 'pjw-says' }, 'Reading…'));
      return;
    }
    const wiki = answer?.wiki ?? null;
    const writing = answer?.writing === true;
    const since = answer?.since ?? null;
    const says = writing
      ? 'An agent is reading the project and writing its wiki. It changes nothing; this takes a few minutes.'
      : wiki
        ? `${wiki.by}, ${Date.now() - wiki.at < 60_000 ? 'just now' : `${relativeTime(wiki.at)} ago`}${wiki.head ? ` · at ${wiki.head.slice(0, 7)}` : ''}${since !== null && since > 0 ? ` · ${since === 1 ? '1 commit' : `${since} commits`} since` : ''}`
        : 'An agent reads the project, changes nothing, and writes its wiki: an overview with a diagram of its parts, then a section for each part with the files it is about.';
    kept.el.append(
      h(
        'div',
        { class: 'pjw-top' },
        h('p', { class: 'pjw-says', attrs: { role: 'status' } }, says),
        h('button', { class: `btn sm${wiki ? ' ghost' : ' primary'} pjw-write`, type: 'button', disabled: writing, title: 'The project’s agent reads it again and writes the wiki anew; nothing of the project is changed', on: { click: () => this.writeWiki(root) } }, writing ? 'Writing…' : wiki ? 'Write It Again' : 'Write the Wiki'),
      ),
    );
    if (kept.error !== '') kept.el.append(h('p', { class: 'pjw-error', attrs: { role: 'alert' } }, kept.error));
    // The question to it stands under its head, with or without a wiki (without one the agent reads the files alone).
    kept.el.append(kept.ask.el);
    if (!wiki) return;
    // Its sections in a row, each a press away (a place in this one document, not a list of its own).
    const sections = wiki.pages.map((page, index) => {
      const files = page.files.map((file) =>
        h('button', { class: 'pjw-file', type: 'button', title: `Opens ${file} in the app your Mac has for it`, on: { click: () => void api.invoke('project:open-file', { folder: root, path: file }).catch(this.deps.report) } }, icon('file', 12), h('span', {}, file)),
      );
      const body = h('div', { class: 'pjw-body md-preview' });
      body.append(
        renderMarkdown(page.body, {
          onLink: (href) => void api.invoke('item:create', { kind: 'web', url: href }).catch(this.deps.report),
          images: 'link',
          diagram: (lang, code) => (lang.toLowerCase() === 'mermaid' ? diagramFigure(code) : null),
        }),
      );
      return h('section', { class: 'pjw-section', attrs: { id: wikiAnchor(index), 'aria-labelledby': `${wikiAnchor(index)}-head` } }, h('h2', { class: 'pjw-head', attrs: { id: `${wikiAnchor(index)}-head` } }, page.title), body, files.length > 0 ? h('div', { class: 'pjw-files' }, ...files) : null);
    });
    const toc = h('nav', { class: 'pjw-toc', attrs: { 'aria-label': 'Its sections' } });
    wiki.pages.forEach((page, index) =>
      toc.append(
        h('button', { class: 'pjw-to', type: 'button', on: { click: () => sections[index]!.scrollIntoView({ block: 'start', behavior: keyboardDriven() || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) } }, page.title),
      ),
    );
    // Its index of files: each file a section names, with the sections that explain it (a press goes there).
    const index = wikiIndex(wiki.pages);
    const indexEl =
      index.length === 0
        ? null
        : h(
            'section',
            { class: 'pjw-index', attrs: { 'aria-labelledby': 'wiki-index-head' } },
            h('h2', { class: 'pjw-index-head', attrs: { id: 'wiki-index-head' } }, 'Index of files'),
            h(
              'div',
              { class: 'pjw-index-rows', attrs: { role: 'list' } },
              ...index.map((entry) =>
                h(
                  'div',
                  { class: 'pjw-index-row', attrs: { role: 'listitem' } },
                  h('button', { class: 'pjw-file', type: 'button', title: `Opens ${entry.file} in the app your Mac has for it`, on: { click: () => void api.invoke('project:open-file', { folder: root, path: entry.file }).catch(this.deps.report) } }, icon('file', 12), h('span', {}, entry.file)),
                  ...entry.sections.map((at) => h('button', { class: 'pjw-index-to', type: 'button', title: `To “${wiki.pages[at]!.title}”`, on: { click: () => sections[at]!.scrollIntoView({ block: 'start', behavior: keyboardDriven() || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }) } }, wiki.pages[at]!.title)),
                ),
              ),
            ),
          );
    kept.el.append(toc, ...sections, ...(indexEl ? [indexEl] : []));
  }

  /** A question to the wiki, and what came back: made once, so that what is typed survives the wiki drawn anew. */
  private askOf(root: string): WikiAsk {
    const field = h('input', { class: 'pjw-ask-field', type: 'text', spellcheck: false, placeholder: 'Ask about the project: where is…, how does… work?', attrs: { 'aria-label': 'A question about the project', maxlength: '2000' } });
    const go = h('button', { class: 'btn sm pjw-ask-go', type: 'button', title: 'The project’s agent reads (it changes nothing) and answers, with the wiki as its map' }, 'Ask');
    const out = h('div', { class: 'pjw-answer', hidden: true, attrs: { role: 'status', 'aria-live': 'polite' } });
    const ask: WikiAsk = { el: h('div', { class: 'pjw-ask-box' }, h('div', { class: 'pjw-ask' }, field, go), out), field, go, out, asking: false, said: null, error: '' };
    const send = (): void => {
      const question = field.value.trim();
      if (question === '' || ask.asking) return;
      ask.asking = true;
      ask.error = '';
      this.drawAsk(root, ask);
      api.invoke('project:wiki-ask', { folder: root, question }).then(
        (said) => {
          ask.said = said;
          ask.asking = false;
          this.drawAsk(root, ask);
        },
        (error: unknown) => {
          ask.error = errorWords(error);
          ask.asking = false;
          this.drawAsk(root, ask);
        },
      );
    };
    go.addEventListener('click', send);
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        send();
      }
    });
    return ask;
  }

  private drawAsk(root: string, ask: WikiAsk): void {
    ask.go.disabled = ask.asking;
    ask.go.textContent = ask.asking ? 'Asking…' : 'Ask';
    clear(ask.out);
    ask.out.hidden = !ask.asking && ask.said === null && ask.error === '';
    if (ask.asking) {
      ask.out.append(h('p', { class: 'pjw-answer-by' }, 'The project’s agent is reading. It changes nothing.'));
      return;
    }
    if (ask.error !== '') {
      ask.out.append(h('p', { class: 'pjw-error', attrs: { role: 'alert' } }, ask.error));
      return;
    }
    const said = ask.said;
    if (!said) return;
    const body = h('div', { class: 'pjw-body md-preview' });
    body.append(renderMarkdown(said.answer, { onLink: (href) => void api.invoke('item:create', { kind: 'web', url: href }).catch(this.deps.report), images: 'link' }));
    const files = said.files.map((file) => h('button', { class: 'pjw-file', type: 'button', title: `Opens ${file} in the app your Mac has for it`, on: { click: () => void api.invoke('project:open-file', { folder: root, path: file }).catch(this.deps.report) } }, icon('file', 12), h('span', {}, file)));
    ask.out.append(body, ...(files.length > 0 ? [h('div', { class: 'pjw-files' }, ...files)] : []), h('p', { class: 'pjw-answer-by' }, `${said.by}, ${Date.now() - said.at < 60_000 ? 'just now' : `${relativeTime(said.at)} ago`}`));
  }

  // ----- what to do next (shared/digest.ts) ----------------------------------------------------------------------------

  /** Who would be asked for suggestions, read once with the project's day (its one question for both). */
  private readWho(root: string): void {
    void api.invoke('project:digest', { folder: root }).then(({ asks }) => {
      const kept = this.nextOf(root);
      if (kept.asks === asks) return;
      kept.asks = asks;
      this.drawNext(root);
    }, () => undefined);
  }

  private nextOf(root: string): NextKept {
    let kept = this.next.get(root);
    if (!kept) {
      kept = { asks: undefined, by: '', list: [], asking: false, said: '' };
      this.next.set(root, kept);
    }
    return kept;
  }

  /**
   * What to do next: on a press an agent of the project reads it and names tasks, each with its reason and the words
   * an agent would be given; one is started here or kept for later. What was suggested is the project's, not the
   * page's: a page drawn again shows it too.
   */
  private nextView(inst: Instance, root: string): HTMLElement {
    const box = h('section', { class: 'pj-next' });
    inst.nextEl = box;
    this.fillNext(box, root);
    if (this.nextOf(root).asks === undefined) this.readWho(root);
    return box;
  }

  /** Every page of the project draws what is kept for it anew (an answer, a press); the keyboard stays in the part. */
  private drawNext(root: string): void {
    for (const inst of this.instances.values()) {
      if (inst.root !== root || !inst.nextEl) continue;
      const active = document.activeElement;
      const had = active instanceof HTMLElement && inst.nextEl.contains(active) ? (active.classList.contains('pj-suggest') ? 'ask' : 'row') : null;
      this.fillNext(inst.nextEl, root);
      if (had) this.focusNext(inst, had);
    }
  }

  /** The keyboard goes back where it was: to the button that asks, or to the first suggestion left (else the button). */
  private focusNext(inst: Instance, where: 'ask' | 'row'): void {
    const row = where === 'row' ? inst.nextEl?.querySelector<HTMLElement>('.pj-sug .btn') : null;
    (row ?? inst.nextEl?.querySelector<HTMLElement>('.pj-suggest'))?.focus({ preventScroll: true });
  }

  private fillNext(box: HTMLElement, root: string): void {
    const kept = this.nextOf(root);
    clear(box);
    const who = kept.asks ?? 'An agent of yours';
    // Not `disabled`: the button keeps the keyboard while it reads.
    const off = kept.asking || kept.asks === null;
    const rest = `${who} reads the project and what was done here today, once, and names what could be done next. It reads only.`;
    const ask = h('button', { class: 'btn sm pj-suggest', type: 'button', title: rest, attrs: off ? { 'aria-disabled': 'true' } : {}, on: { click: () => this.suggest(root) } }, kept.asking ? 'Reading…' : kept.list.length > 0 ? 'Suggest Again' : 'Suggest');
    const says =
      kept.said !== ''
        ? kept.said
        : kept.asking
          ? `${who} is reading the project and what was done here today. It reads only, and changes nothing.`
          : kept.asks === null
            ? 'No agent yet: add one in Settings › Agents'
            : kept.list.length > 0
              ? `Suggested by ${kept.by}. “Start” gives one to an agent here; “Keep” puts it under the project for later.`
              : '';
    // At rest, no sentence: what the button does is its tooltip. The status line stays, for what it says later.
    box.append(h('div', { class: 'pj-next-head' }, h('h2', { class: 'pj-next-title' }, 'What next'), ask), h('p', { class: 'pj-next-says', hidden: says === '', attrs: { role: 'status' } }, says));
    if (kept.list.length === 0) return;
    const list = h('ul', { class: 'pj-rows pj-sugs' });
    for (const one of kept.list) {
      const gone = (): void => {
        kept.list = kept.list.filter((other) => other !== one);
        if (kept.list.length === 0) kept.said = 'Nothing is left of what was suggested.';
        this.drawNext(root);
      };
      list.append(
        h(
          'li',
          { class: 'pj-sug' },
          h('details', { class: 'pj-sug-words' }, h('summary', {}, h('span', { class: 'pj-sug-title' }, one.title), one.why !== '' ? h('span', { class: 'pj-sug-why' }, one.why) : null), h('p', { class: 'pj-sug-prompt' }, one.prompt)),
          h('button', { class: 'btn sm primary', type: 'button', attrs: { 'aria-label': `Start: ${one.title}` }, on: { click: () => void this.startHere(root, one.prompt).then(gone, this.deps.report) } }, 'Start'),
          h('button', { class: 'btn sm ghost', type: 'button', title: 'Kept under the project in the sidebar, to start later', attrs: { 'aria-label': `Keep for later: ${one.title}` }, on: { click: () => void this.keepForLater(root, one.prompt).then(gone, this.deps.report) } }, 'Keep'),
        ),
      );
    }
    box.append(list);
  }

  private suggest(root: string): void {
    const kept = this.nextOf(root);
    if (kept.asking || kept.asks === null) return;
    kept.asking = true;
    kept.said = '';
    this.drawNext(root);
    api.invoke('project:suggest', { folder: root }).then(
      ({ by, tasks }) => {
        kept.asking = false;
        kept.by = by;
        kept.list = tasks;
        kept.said = tasks.length === 0 ? `${by} found nothing to suggest.` : '';
        this.drawNext(root);
      },
      (error: unknown) => {
        kept.asking = false;
        kept.said = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        this.drawNext(root);
      },
    );
  }

  /** A suggestion put under the project for later, for the agent a task here would be started with. */
  private async keepForLater(root: string, prompt: string): Promise<void> {
    const context = await api.invoke('task:context', { cwd: root });
    const agents = context.presets.filter((preset) => preset.kind === 'agent');
    const presetId = context.last && agents.some((preset) => preset.id === context.last?.presetId) ? context.last.presetId : agents[0]?.id;
    if (!presetId) throw new Error('No agent yet: add one in Settings › Agents');
    await api.invoke('draft:add', { prompt, presetId, folder: root });
  }

  /** An agent for this project, started as the last task was (its agent, where it works, its leave), behind. */
  private async startHere(root: string, words: string): Promise<void> {
    const context = await api.invoke('task:context', { cwd: root });
    const agents = context.presets.filter((preset) => preset.kind === 'agent');
    const presetId = context.last && agents.some((preset) => preset.id === context.last?.presetId) ? context.last.presetId : agents[0]?.id;
    if (!presetId) throw new Error('No agent yet: add one in Settings › Agents');
    const isolation = context.last?.isolation === 'worktree' && context.canIsolate ? 'worktree' : 'local';
    await api.invoke('task:create', {
      prompt: words,
      presetId,
      cwd: root,
      isolation,
      start: { ...(context.last?.access ? { access: context.last.access } : {}), plan: context.last?.plan ?? false, model: context.last?.model ?? null, behind: true },
    });
  }
}
