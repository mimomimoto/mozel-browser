// The right sidebar's list (projects): under each enabled host's head, its kinds (Orca's bot teams and bots, the
// agents) with their projects and conversations, the same whichever space is in front. Its own search, the switch to
// only what needs the user, Archived at the bottom, and New Project's card.

import { isHelperTitle } from '../../shared/mozel-ai.ts';
import { atHome } from '../../shared/home.ts';
import { botChatOwners, botNow } from '../../shared/orca-bots.ts';
import { botChatsOf, botShelf } from './orca-bots-shelf.ts';
import { kindsOf, type HostKind } from './host-dividers.ts';
import { hostSection, type Item, type Space, type TabGroup, type AgentItem } from '../../shared/ipc.ts';
import { HOST_IDS, hostOfConversation, type AgentHostCard, type AgentHostId } from '../../shared/agent-hosts.ts';
import { shownSections, type ProjectSection } from '../../shared/project-sections.ts';
import type { ArchiveArea } from '../../shared/ipc.ts';
import { waitKindOf, waitList } from '../../shared/needs-you.ts';
import { showCount } from '../lib/count.ts';
import { openNewProject } from './new-project.ts';
import { openHostChooser } from './host-chooser.ts';
import { api } from '../lib/api.ts';
import { h, icon } from '../lib/dom.ts';
import { archiveRows } from './project-archive.ts';
import { agentsKey, ordered, projectsKey } from '../../shared/right-order.ts';
import { taskOfItem, taskStateIn, type Store, type UiState } from '../store.ts';
import { parentOf, subagentHasRow } from '../../shared/tasks.ts';
import { rowProjectOf } from '../../shared/lens.ts';
import { filterOn, NO_FILTER } from '../../shared/tab-filter.ts';
import { keyboardDriven } from '../lib/input.ts';
import type { Sidebar, SidebarActions, SidebarSide } from './sidebar.ts';
import { FOLLOW_MS, type SidebarEntry } from './sidebar-common.ts';
import { hostNote } from './sidebar-rules.ts';

/** The section an Archived row belongs to (a host id from main, or null): a known host, else Mozel's own. */
const sectionOf = (hostId: string | null): AgentHostId | null => HOST_IDS.find((one) => one === hostId) ?? null;

export class ProjectList {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  private readonly side: SidebarSide;
  /** The right sidebar's Archived: its rule at the bottom of the projects, folded until pressed (not persisted). */
  archRule: HTMLElement;
  archGap: HTMLElement;
  private archOpen = false;
  /** The right sidebar's note when there is no project at all. */
  emptyNote: HTMLElement;
  /**
   * The right sidebar's own search, at its top: narrows the projects, conversations, bots and groups. Kept in the
   * right sidebar's `filter.text` (the left's chips are not here).
   */
  prSearchRow: HTMLElement;
  private prSearchInput: HTMLInputElement;
  private prSearchBtn: HTMLButtonElement;
  /**
   * Beside the search: shows only what needs the user (an approval, a question, a plan, a stop, a bot that waits), with
   * their count. The user opens each and answers there; nothing else is added to the rows.
   */
  private needsBtn: HTMLButtonElement;
  private needsCount: HTMLElement;
  private needsOnly = false;
  /** Whether only what needs the user is listed. */
  get narrowed(): boolean {
    return this.needsOnly;
  }
  /** The count and conversations last told to the Dock's badge and the spaces' marks (`actions.waiting`). */
  private waitsTold = '';

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.side = sb.side;
    this.emptyNote = h('div', { class: 'projects-empty', hidden: true, attrs: { role: 'status' } }, 'No projects yet');
    this.prSearchInput = h('input', { class: 'pr-search-input', type: 'search', placeholder: 'Search projects', spellcheck: false, attrs: { 'aria-label': 'Search projects', autocomplete: 'off' } });
    this.prSearchInput.addEventListener('input', () => {
      this.sb.filter = { ...NO_FILTER, text: this.prSearchInput.value.trim() };
      this.sb.render(this.store.state);
    });
    this.prSearchInput.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeProjectSearch();
      } else if (event.key === 'Enter') {
        // Open the first matching row, as the left's search opens its first tab.
        this.sb.listEl.querySelector<HTMLElement>('.item, .pane-cell')?.click();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.sb.listEl.focus();
        this.sb.cursor.moveCursor(1);
      }
    });
    this.prSearchBtn = h(
      'button',
      {
        class: 'iconbtn pr-search-btn',
        type: 'button',
        title: 'Search projects',
        attrs: { 'aria-label': 'Search projects', 'aria-pressed': 'false' },
        on: { mousedown: (event) => event.preventDefault(), click: () => (filterOn(this.sb.filter) || document.activeElement === this.prSearchInput ? this.closeProjectSearch() : this.prSearchInput.focus()) },
      },
      icon('search', 14),
    );
    this.needsCount = h('span', { class: 'pr-needs-count count-n', hidden: true, attrs: { 'aria-hidden': 'true' } });
    this.needsBtn = h(
      'button',
      {
        class: 'iconbtn pr-needs',
        type: 'button',
        title: 'Only what needs you',
        attrs: { 'aria-label': 'Only what needs you', 'aria-pressed': 'false' },
        on: { mousedown: (event) => event.preventDefault(), click: () => this.setNeedsOnly(!this.needsOnly) },
      },
      icon('bell', 14),
      this.needsCount,
    );
    this.prSearchRow = h('div', { class: 'pr-search', attrs: { role: 'search' } }, this.prSearchInput, this.prSearchBtn, this.needsBtn);
    for (const name of ['focusin', 'focusout'] as const) this.prSearchRow.addEventListener(name, () => this.drawProjectSearch());
    // The right's Archived: a rule with the archive box at the bottom of the projects (the gap before it fills the
    // remaining height); its sign folds and unfolds it.
    this.archGap = h('div', { class: 'parch-gap', hidden: true, attrs: { 'aria-hidden': 'true' } });
    this.archRule = h(
      'div',
      { class: 'side-rule parch-rule folded', hidden: true },
      h('button', { class: 'chev rule-sign', type: 'button', on: { click: () => this.toggleArchived() } }, h('span', { class: 'ico' }, icon('archive', 12)), icon('chevron', 11)),
      h('span', { class: 'rule-line' }),
    );
  }

  /** What the right sidebar last told main it lists (`picker:rows`). */
  private rowsTold = '';

  /**
   * Draws the right sidebar's list: the projects of every space, the same whichever space is in front.
   * One folder per project root, drawn from the first space that has one (name, fold and menus are that folder's), with
   * the members of every space's folder for it. Under each host's mark are the projects it knows with their
   * conversations. Nothing space-specific (pages, bookmarks, pinned rows) is here. A private space's projects show only
   * while it is in front.
   */
  renderProjects(state: UiState): void {
    const snap = state.snapshot;
    const activeSpace = this.store.activeSpace();
    const activeId = activeSpace?.activeItemId ?? null;
    const inLayout = new Set(activeSpace?.layout?.itemIds ?? []);
    const spaces = (snap?.spaces ?? []).filter((space) => !space.private || space.id === activeSpace?.id);
    type Home = { space: Space; group: TabGroup };
    const projects = new Map<string, { lead: TabGroup; homes: Home[] }>();
    // What the pinboard holds is left out of the lists below: its projects' folders and its conversations.
    const board = snap?.pinboard ?? [];
    this.sb.pinboard.pbBoard = board;
    // The right's search (`this.filter.text`): a project folder whose name matches shows whole; otherwise only its
    // matching rows, and nothing when none matches. Rows match by the same facts as the left's search (`factsOf`).
    const tokens = this.sb.filter.text.toLowerCase().split(/\s+/).filter(Boolean);
    const searching = tokens.length > 0;
    const hit = (words: readonly string[]): boolean => tokens.every((token) => words.some((word) => word.toLowerCase().includes(token)));
    const tail = (root: string | null): string => (root ?? '').split('/').filter(Boolean).slice(-2).join('/');
    // "Only what needs you" (`needsOnly`): the conversations that wait on an action (shared/needs-you.ts) and the bots
    // that wait; a project shows with those rows alone, and not at all without one. It narrows with the words, if any.
    const needs = this.needsOnly;
    const now = Date.now();
    const waitsOn = new Set(
      state.threads
        .filter((thread) => {
          const kind = waitKindOf(thread, now);
          return kind !== null && kind !== 'done';
        })
        .map((thread) => thread.id),
    );
    const itemWaits = (item: Item | undefined): boolean => item?.kind === 'agent' && waitsOn.has(item.threadId);
    const entryWaits = (entry: SidebarEntry): boolean => (entry.kind === 'item' ? itemWaits(entry.item) : entry.split.itemIds.some((id) => itemWaits(snap?.items[id])));
    const narrowing = searching || needs;
    const itemHit = (item: Item): boolean => (!needs || itemWaits(item)) && (!searching || hit(this.sb.search.factsOf(item, state, new Set()).words));
    const sift = (group: TabGroup, all: SidebarEntry[]): SidebarEntry[] | null => {
      const entries = needs ? all.filter(entryWaits) : all;
      if (needs && entries.length === 0) return null;
      if (!searching || hit([group.name, tail(group.root)])) return entries;
      const kept = entries.filter((entry) => (entry.kind === 'item' ? itemHit(entry.item) : hit([entry.split.name]) || entry.split.itemIds.some((id) => { const one = snap?.items[id]; return one !== undefined && itemHit(one); })));
      return kept.length > 0 ? kept : null;
    };
    this.drawProjectSearch();
    const onBoard = { roots: new Set(board.flatMap((entry) => (entry.ref.kind === 'project' ? [entry.ref.root] : []))), threads: new Set(board.flatMap((entry) => (entry.ref.kind === 'conversation' ? [entry.ref.threadId] : []))) };
    // An archived project goes in the Archived at the bottom, not in the list: Mozel's mark at once, a host's when its
    // list says so. Per section: archived under one host, it stays under the others.
    const marks = this.sb.rules.sectionMarks(state);
    const archived = new Set(marks.map((one) => one.root));
    for (const space of spaces) {
      for (const group of space.groups) {
        if (group.root === null || shownSections(group.root, this.sb.rules.knownBy(group.root, state), marks).length === 0) continue;
        const have = projects.get(group.root);
        if (have) have.homes.push({ space, group });
        else projects.set(group.root, { lead: group, homes: [{ space, group }] });
      }
    }
    // The hosts that are on: a section each. The rows of one that is off keep their places and are not drawn until it is on.
    const hostCards = state.hosts.filter((card) => card.enabled);
    const ofHostOff = (item: Item): boolean => {
      const of = item.kind === 'agent' ? hostOfConversation(item.threadId) : null;
      return of !== null && state.hosts.length > 0 && !hostCards.some((card) => card.hostId === of.hostId);
    };
    /**
     * A project's members from each space's folder, in order: its conversations one by one, those in a split too, and its
     * other tabs and splits; what belongs to a favorite or a bookmark is shown there.
     */
    const entriesOf = (homes: Home[]): SidebarEntry[] => {
      const out: SidebarEntry[] = [];
      for (const { space, group } of homes) {
        const splitsSeen = new Set<string>();
        for (const id of space.itemIds) {
          const item = snap?.items[id];
          const talks = item?.kind === 'agent';
          if (!item || atHome(item) || ofHostOff(item)) continue;
          const split = space.splits.find((sp) => sp.itemIds.includes(id));
          if (talks) {
            if (rowProjectOf(item, space) === group.id) out.push({ kind: 'item', item });
          } else if (split) {
            // (One with a conversation in it is that conversation's row; its pages stand on the left.)
            if (space.groupOf[split.id] === group.id && !splitsSeen.has(split.id) && !split.itemIds.some((one) => snap?.items[one]?.kind === 'agent')) {
              splitsSeen.add(split.id);
              out.push({ kind: 'split', split });
            }
          } else if (space.groupOf[id] === group.id) out.push({ kind: 'item', item });
        }
      }
      // A conversation on the pinboard (a pinned row; T3 Code's pin maps there) appears only there. Another pinned
      // tab of a project (a page, a terminal) goes first in its folder. Mozel's own helper asks never get a row.
      const kept = out.filter((entry) => !(entry.kind === 'item' && entry.item.kind === 'agent' && (onBoard.threads.has(entry.item.threadId) || isHelperTitle(entry.item.title))));
      const pinned = (entry: SidebarEntry): boolean => (entry.kind === 'item' ? entry.item.pinned && entry.item.kind !== 'agent' : entry.split.pinned);
      return [...kept.filter(pinned), ...kept.filter((entry) => !pinned(entry))];
    };
    // A conversation in no project folder (its folder was dissolved) still goes under the cube by itself. An Orca bot's
    // chat goes under its bot instead, and nowhere else: nowhere while Orca is away, when no bot is known (such a chat,
    // opened from its bot, names no folder).
    const loose: Item[] = [];
    const botChatOwner = botChatOwners(state.orcaBots);
    const botChatItems: Item[] = [];
    for (const space of spaces) {
      for (const id of space.itemIds) {
        const item = snap?.items[id];
        // A quick chat goes on the left, among the tabs.
        if (item && item.kind === 'agent' && item.quick !== true && !isHelperTitle(item.title) && !onBoard.threads.has(item.threadId) && !atHome(item) && rowProjectOf(item, space) === null && (state.orcaBots.on || (item as AgentItem).cwd !== '')) (botChatOwner.has((item as AgentItem).threadId) ? botChatItems : loose).push(item);
      }
    }
    this.sb.rows.notePickups(state);
    // Where everything is seen, before any of it is redrawn.
    const before = this.sb.glide.before();
    this.sb.handOrder.orderLists.clear();
    for (const el of [...this.sb.listEl.children]) if (!this.sb.keptInList().includes(el as HTMLElement)) el.remove();
    this.sb.pinboard.drawPinboard(state, board, projects, entriesOf, activeId, inLayout, { sift, hit: needs ? () => false : hit, itemHit, searching: narrowing });
    // Each enabled host has a section above the cube's, under its mark, with the projects it knows (its card's roots, and
    // any folder with one of its conversations) and its own conversations in them. A project two hosts know appears under
    // each, with that host's conversations only, and its other tabs under the first.
    const hostOfEntry = (entry: SidebarEntry): AgentHostId | null => (entry.kind === 'item' && entry.item.kind === 'agent' ? (hostOfConversation(entry.item.threadId)?.hostId ?? null) : null);
    const hostsOfGroup = (group: TabGroup, entries: SidebarEntry[]): AgentHostCard[] => hostCards.filter((card) => card.roots.includes(group.root!) || entries.some((entry) => hostOfEntry(entry) === card.hostId));
    /**
     * The sections a project appears in: the hosts that know it (including one that archived it), minus those it is
     * archived in; with no host, Mozel's own section (null) unless archived there. Empty: it appears nowhere.
     */
    const sectionsOf = (group: TabGroup, entries: SidebarEntry[]): ProjectSection[] => {
      const known = [...new Set([...hostsOfGroup(group, entries).map((card) => card.hostId), ...this.sb.rules.knownBy(group.root!, state)])].filter((one) => hostCards.some((card) => card.hostId === one));
      return shownSections(group.root!, HOST_IDS.filter((one) => known.includes(one)), marks);
    };
    /** What a project shows in each section: that host's conversations, plus the folder's other tabs in the first. */
    const perSection = (group: TabGroup, entries: SidebarEntry[]): Array<{ section: ProjectSection; own: SidebarEntry[]; first: boolean }> =>
      sectionsOf(group, entries).map((section, index) => ({
        section,
        first: index === 0,
        own: section === null ? entries : entries.filter((entry) => {
          const of = hostOfEntry(entry);
          return of === section || (index === 0 && of === null);
        }),
      }));
    const hostRows = new Map<AgentHostId, HTMLElement[]>(hostCards.map((card) => [card.hostId, []]));
    // The conversations listed as rows of their own, sent to main for the Agent picker: a lead, never a nested or hidden
    // sub-agent; a pinned one counts.
    const rows = new Set<string>(onBoard.threads);
    const withRows = new Set<string>(onBoard.threads);
    const hasRow = (item: Item): void => {
      if (item.kind !== 'agent') return;
      const task = taskOfItem(state.tasks, item);
      const status = state.threads.find((thread) => thread.id === item.threadId)?.status;
      if (!task || (parentOf(task) === null && subagentHasRow(task, status))) rows.add(item.threadId);
      if (!task || subagentHasRow(task, status)) withRows.add(item.threadId);
    };
    // Only what the right sidebar shows: a project archived in one section contributes no rows from that section.
    for (const { lead, homes } of projects.values())
      for (const { own, section } of onBoard.roots.has(lead.root!) ? [] : perSection(lead, entriesOf(homes)))
        for (const entry of section === null ? [] : own) if (entry.kind === 'item') hasRow(entry.item);
    // (Under its host's Agents, below, one whose folder is gone has a row too.)
    for (const item of loose) if (item.kind === 'agent' && hostCards.some((card) => card.hostId === hostOfConversation(item.threadId)?.hostId)) hasRow(item);
    this.sb.listed = rows;
    this.sb.shown = withRows;
    const rowsSig = [...rows].sort().join('\n');
    if (rowsSig !== this.rowsTold) {
      this.rowsTold = rowsSig;
      void api.invoke('picker:rows', { threadIds: [...rows].slice(0, 2000) }).catch(() => undefined);
    }
    // How many conversations of each host's projects wait for the user (a question, an approval), shown on a folded kind
    // and a folded host. An asleep one does not count.
    const hostWaits = new Map<AgentHostId, number>();
    const waitingIn = (entries: SidebarEntry[]): number => {
      let n = 0;
      for (const entry of entries)
        for (const item of entry.kind === 'item' ? [entry.item] : entry.split.itemIds.map((id) => snap?.items[id])) {
          if (item?.kind !== 'agent') continue;
          const task = taskOfItem(state.tasks, item);
          if (task && this.sb.rows.asleep(task, state) === null && taskStateIn(state, task).bead === 'waits') n += 1;
        }
      return n;
    };
    for (const { lead, homes } of projects.values()) {
      if (onBoard.roots.has(lead.root!)) continue;
      const entries = entriesOf(homes);
      const shown = sift(lead, entries);
      if (shown === null) continue;
      // A project two hosts know appears under each: archived in one, it stays in the other.
      for (const { section, own, first } of perSection(lead, shown)) {
        // A folder no linked host knows belongs to the left, with its tabs and tray.
        if (section === null) continue;
        // A second home of a folder with nothing of this host's is not drawn: the folder appears at its first.
        if (!first && own.length === 0) continue;
        // Its conversations in the user's manual order, the rest after them.
        const mine = this.sb.handOrder.byHand(own, agentsKey(section, lead.root!), state);
        const block = this.sb.blocks.tabGroup(lead, mine, activeId, inLayout, state, section);
        block.dataset['host'] = section;
        if (!first) block.dataset['hostView'] = section;
        if (!narrowing) this.sb.handOrder.markOrder(block, section, lead.root!, mine);
        hostRows.get(section)!.push(block);
        hostWaits.set(section, (hostWaits.get(section) ?? 0) + waitingIn(own));
      }
    }
    // Each host's projects in the user's manual order, the others after them in arrival order.
    for (const [hostId, blocks] of hostRows) {
      const sorted = ordered(blocks, state.rightOrder[projectsKey(hostId)], (block) => block.dataset['orderId'] ?? '');
      hostRows.set(hostId, sorted);
      if (!narrowing) this.sb.handOrder.orderLists.set(projectsKey(hostId), sorted.flatMap((block) => (block.dataset['orderId'] ? [block.dataset['orderId']] : [])));
    }
    // A conversation whose folder is gone goes under its own host, at the end of its Agents; one of no linked host is not
    // the right sidebar's.
    for (const item of loose) {
      const of = item.kind === 'agent' ? (hostOfConversation(item.threadId)?.hostId ?? null) : null;
      if (of === null || !hostRows.has(of) || (narrowing && !itemHit(item))) continue;
      hostWaits.set(of, (hostWaits.get(of) ?? 0) + waitingIn([{ kind: 'item', item }]));
      hostRows.get(of)!.push(this.sb.rows.itemRow(item, item.id === activeId, inLayout.has(item.id), state));
    }
    // Under each host's head, its kinds: Orca's Bot teams, Bots and Agents while its bots are on, T3 Code's Agents; each
    // under its own rule that folds it and adds one with its +. Searching, a bot shows when its name, handle or agent
    // matches, a group by its name or its bots'. Only what needs you: a bot that waits (its Needs you items, its chats
    // that ask), and no group.
    const botLinesNow = [...(state.orcaBots.lines ?? []), ...state.threads];
    const botsView = narrowing
      ? {
          ...state.orcaBots,
          bots: state.orcaBots.bots.filter((bot) => !bot.guest && (!searching || hit([bot.name, bot.folder, bot.agent])) && (!needs || botNow(bot, botLinesNow, now).waits > 0)),
          groups: needs ? [] : state.orcaBots.groups.filter((group) => hit([group.name, ...group.botIds.map((id) => state.orcaBots.bots.find((bot) => bot.id === id)?.name ?? '')])),
        }
      : state.orcaBots;
    const botChats = botChatsOf(botsView, botChatItems);
    const botLines = [...(state.orcaBots.lines ?? []), ...state.threads];
    // Drawn in Orca's order (which assigns the faces), then rearranged into the user's.
    const shelfOf = (part: 'bots' | 'groups'): HTMLElement[] => this.sb.handOrder.arrangeShelf(botShelf({ view: botsView, chats: botChats, rowOf: (item) => this.sb.rows.itemRow(item, item.id === activeId, inLayout.has(item.id), state), open: (target) => this.actions.openBot(target), chat: (botId) => this.actions.openBotChat(botId), activeId, inLayout, showing: state.panel === 'bot' ? state.botPage : null, lines: botLines, part }), part, state, narrowing);
    // The hosts' heads and their kind rules, in host order, above the cube's. They are kept elements, moved only when out
    // of order, so focus stays on a sign or a + through redraws. A disabled host's rules are hidden.
    const shownRules: HTMLElement[] = [];
    const shownKinds = new Set<HTMLElement>();
    const under: Array<{ rule: HTMLElement; rows: HTMLElement[] }> = [];
    let last: Element = this.sb.pinboard.pbPins;
    const place = (el: HTMLElement): void => {
      if (last.nextElementSibling !== el) last.after(el);
      last = el;
    };
    const waits = waitList(state.threads, this.sb.shown, state.orcaBots, Date.now());
    this.tellWaits(waits.count, waits.conversations.map(({ thread }) => thread.id));
    for (const card of hostCards) {
      const rule = this.sb.rules.hostRule(card);
      place(rule);
      shownRules.push(rule);
      const hostFolded = this.sb.rules.folded(hostSection(card.hostId));
      const kinds = kindsOf(card.hostId, card.hostId === 'orca' && state.orcaBots.on).map((info) => {
        if (info.kind === 'agents') {
          const rows = hostRows.get(card.hostId) ?? [];
          return { info, rows, count: rows.length, waits: hostWaits.get(card.hostId) ?? 0 };
        }
        const bots = info.kind === 'bots';
        const own = botsView.bots.filter((bot) => !bot.guest);
        return { info, rows: shelfOf(bots ? 'bots' : 'groups'), count: bots ? own.length : botsView.groups.length, waits: bots ? own.reduce((n, bot) => n + bot.needsYou, 0) : 0 };
      });
      for (const one of kinds) {
        const kindRule = this.sb.rules.kindRule(card.hostId, one.info);
        place(kindRule);
        shownKinds.add(kindRule);
        // Searching, a kind with no match has no rule; an empty kind keeps its rule and its + only.
        kindRule.hidden = hostFolded || (narrowing && one.count === 0);
        this.sb.rules.markKind(kindRule, one.info, card.name, one.count, one.waits);
        if (!hostFolded && !this.sb.rules.folded(one.info.section)) under.push({ rule: kindRule, rows: one.rows });
      }
      // Searching, a host with no match has no head.
      rule.hidden = narrowing && kinds.every((one) => one.count === 0);
      // The badge at the top right of a host's mark, folded or open: its conversations that need the user, and under Orca
      // each bot's count from its row (its items and its chats' asks, `botNow`), without counting its chats twice.
      // `waitList` holds only conversations the right sidebar lists, so the hosts' counts add up to the button's.
      const waiting =
        waits.conversations.filter(({ thread }) => hostOfConversation(thread.id)?.hostId === card.hostId).length +
        (card.hostId === 'orca' ? waits.bots.reduce((n, one) => n + one.now.waits, 0) : 0);
      // Orca's head shows which of its bots are at work at the right end of its line; what asks is in the badge.
      const botsSay = card.hostId === 'orca' ? this.sb.rules.botSummary(rule, state) : '';
      this.sb.rules.markRule(rule, hostSection(card.hostId), `${card.name}’s projects`, [hostNote(card), waiting > 0 ? `${waiting} waiting` : '', botsSay].filter(Boolean).join(' · '));
      this.sb.rules.markBadge(rule, waiting);
      // Its tooltip says what the number counts.
      const says = waiting > 0 ? `${card.name} · ${waiting} waiting` : card.name;
      if (rule.title !== says) rule.title = says;
    }
    // Insert rows only after every rule is in place (a row inserted after a rule first would push the next rule after it).
    for (const { rule, rows } of under) rule.after(...rows);
    for (const kindRule of this.sb.rules.kindRules.values()) if (!shownKinds.has(kindRule)) kindRule.hidden = true;
    for (const [hostId, rule] of this.sb.rules.hostRules) if (!hostCards.some((card) => card.hostId === hostId)) rule.hidden = true;
    // The cube's head is never shown on the right: only linked hosts have a head, and only what they know is listed.
    this.sb.projRule.hidden = true;
    this.drawArchived(state, spaces, needs ? () => false : searching ? hit : null);
    // No project at all: said in words (an icon cannot stand for nothing).
    this.drawEmpty(needs && !searching ? 'Nothing needs you' : searching ? 'Nothing matches' : 'No projects yet', narrowing ? [] : hostCards);
    // Every project archived is not "no projects", and neither is a folded section: a rule shows where they are.
    this.emptyNote.hidden = narrowing ? this.sb.listEl.querySelector('.item, .tab-group, .parch-row') !== null : this.sb.listEl.querySelector('.item, .tab-group, .side-rule.folded:not([hidden])') !== null || board.length > 0 || archived.size > 0;
    const firstRule = [...shownRules, this.sb.projRule].find((one) => !one.hidden) ?? null;
    for (const one of this.sb.listEl.querySelectorAll('.side-rule.lead')) one.classList.remove('lead');
    firstRule?.classList.add('lead');
    this.sb.preview.keepPreview();
    // The mark of what is in front, when it is a project's: its row, or its pane's cell in a split's row.
    const at = CSS.escape(activeId ?? '');
    // A bot's row stands for its Home Chat's tab: `data-tab`.
    const activeRow = this.sb.listEl.querySelector<HTMLElement>(`.item[data-id="${at}"], .pane-cell[data-id="${at}"], .item.obt-bot[data-tab="${at}"]`);
    const front = activeRow ?? this.sb.listEl.querySelector<HTMLElement>('.ptray-day.holds-front, .tab-group-head.holds-front');
    // Inside a folded section, its rule's sign shows that what is in front is there.
    const frontItem = activeId ? snap?.items[activeId] : undefined;
    let holder: HTMLElement | null = null;
    if (!front && frontItem && activeSpace) {
      const groupId = rowProjectOf(frontItem, activeSpace);
      const root = activeSpace.groups.find((group) => group.id === groupId)?.root ?? null;
      const project = root !== null ? projects.get(root) : undefined;
      if (project || frontItem.kind === 'agent') {
        const owners = project ? sectionsOf(project.lead, entriesOf(project.homes)).filter((one): one is AgentHostId => one !== null) : [];
        const ofHost = frontItem.kind === 'agent' ? (hostOfConversation(frontItem.threadId)?.hostId ?? null) : null;
        holder = (ofHost !== null && owners.includes(ofHost) ? this.sb.rules.hostRules.get(ofHost) : undefined) ?? (owners[0] ? this.sb.rules.hostRules.get(owners[0]) : undefined) ?? this.sb.projRule;
      }
    }
    // Under an open host, a folded Agents kind holds the mark instead.
    if (holder?.dataset['host'] && !holder.classList.contains('folded')) holder = this.sb.rules.kindRules.get(`host:${holder.dataset['host'] as AgentHostId}:agents`) ?? holder;
    for (const one of [...this.sb.rules.hostRules.values(), ...this.sb.rules.kindRules.values(), this.sb.projRule]) one.classList.toggle('holds-front', one === holder && one.classList.contains('folded'));
    this.sb.indicatorAt = front;
    // Another item came to the front: if it is in this list, the cursor follows it and its row scrolls into view.
    const laidOut = this.sb.listEl.getClientRects().length > 0;
    if (activeId !== this.sb.lastActiveId || (laidOut && !this.sb.wasLaidOut)) {
      if (this.sb.kbdKey !== null && activeId !== null && activeId !== this.sb.lastActiveId && front) this.sb.kbdKey = activeId;
      this.sb.followUntil = performance.now() + FOLLOW_MS;
      requestAnimationFrame(() => this.sb.followActive());
    }
    this.sb.followActive();
    // Everything goes from where it was seen to where it stands now; a key's change applies at once. A move chosen in a
    // menu that a key opened applies at once too: the command comes back through main.
    this.sb.glide.after(before, front, keyboardDriven() || performance.now() <= this.sb.handOrder.orderStillUntil);
    this.sb.lastActiveId = activeId;
    this.sb.wasLaidOut = laidOut;
    this.sb.cursor.applyCursor();
  }

  private emptySaid = '';
  /** What an empty list says, and the hosts its first projects can be chosen from. */
  private drawEmpty(words: string, from: readonly AgentHostCard[]): void {
    const linked = from.filter((card) => card.kind === 'connected');
    const sig = JSON.stringify([words, linked.map((card) => card.hostId)]);
    if (sig === this.emptySaid) return;
    this.emptySaid = sig;
    this.emptyNote.replaceChildren(h('span', {}, words), ...linked.map((card) => h('button', { class: 'btn sm projects-choose', type: 'button', on: { click: () => this.showChooser(card.hostId) } }, `Choose from ${card.name}…`)));
  }

  /** Draws the right's search row: on while words narrow the list or its field has focus. */
  private drawProjectSearch(): void {
    if (this.side !== 'right') return;
    const on = filterOn(this.sb.filter) || document.activeElement === this.prSearchInput;
    this.prSearchRow.classList.toggle('on', on);
    this.prSearchBtn.classList.toggle('on', on);
    this.prSearchBtn.setAttribute('aria-pressed', String(on));
    this.prSearchBtn.title = on ? 'End the search' : 'Search projects';
    this.prSearchBtn.setAttribute('aria-label', this.prSearchBtn.title);
  }

  /** "Only what needs you" on or off: the list narrows to what waits on the user, or shows everything again. */
  private setNeedsOnly(on: boolean): void {
    this.needsOnly = on;
    this.needsBtn.classList.toggle('on', on);
    this.needsBtn.setAttribute('aria-pressed', String(on));
    this.sb.render(this.store.state);
  }

  /**
   * What needs the user, after each drawing of the right sidebar: the count beside its button, and (when it changed) the
   * count for the Dock's badge and the conversations for the spaces' marks.
   */
  private tellWaits(count: number, conversations: string[]): void {
    showCount(this.needsCount, count);
    const says = count > 0 ? `Only what needs you · ${count} waiting` : 'Only what needs you';
    if (this.needsBtn.title !== says) {
      this.needsBtn.title = says;
      this.needsBtn.setAttribute('aria-label', says);
    }
    const told = JSON.stringify([count, [...conversations].sort()]);
    if (this.sb.shown === null || told === this.waitsTold) return;
    this.waitsTold = told;
    this.actions.waiting?.(count, new Set(conversations));
  }

  /** Escape, or the magnifier while searching: clear the words, show everything, focus the list. */
  closeProjectSearch(): void {
    this.sb.filter = NO_FILTER;
    this.prSearchInput.value = '';
    this.sb.render(this.store.state);
    this.sb.listEl.focus();
  }

  /** The right sidebar's Archived: its rule while it holds anything, at the bottom of the projects; unfolded, its contents. Searching, only matches (and the rule only then). */
  private drawArchived(state: UiState, spaces: readonly Space[], hit: ((words: readonly string[]) => boolean) | null): void {
    const area = state.archiveArea;
    const names = new Map<string, string>();
    for (const space of spaces) for (const group of space.groups) if (group.root !== null && !names.has(group.root)) names.set(group.root, group.name);
    const shown: ArchiveArea = hit
      ? { projects: area.projects.filter((one) => hit([one.name, one.root])), threads: area.threads.filter((one) => hit([one.title, names.get(one.root) ?? '', one.root])) }
      : area;
    const holds = shown.projects.length + shown.threads.length > 0;
    this.archRule.hidden = !holds;
    this.archGap.hidden = !holds;
    const open = this.archOpen || (hit !== null && holds);
    this.archRule.classList.toggle('folded', !open);
    this.archRule.classList.toggle('open', open);
    const sign = this.archRule.querySelector<HTMLElement>(':scope > .rule-sign')!;
    const label = `${open ? 'Fold' : 'Unfold'} Archived: projects out of the list and archived conversations, to be brought back`;
    sign.setAttribute('aria-expanded', String(open));
    sign.setAttribute('aria-label', label);
    sign.title = label;
    sign.classList.toggle('open', open);
    if (!holds || !open) return;
    const marksOfHosts = new Map(state.hosts.map((card) => [card.hostId as string, { name: card.name, mark: card.mark }]));
    const rows = archiveRows(shown, state.projectIcons, names, {
      unarchiveProject: (root, hostId, all) => void api.invoke('project:unarchive', { root, hostId: sectionOf(hostId), ...(all ? { all } : {}) }).catch(this.actions.report),
      removeProject: (root, hostId, all) => void api.invoke('project:remove', { root, hostId: sectionOf(hostId), ...(all ? { all } : {}) }).catch(this.actions.report),
      hostOf: (hostId) => marksOfHosts.get(hostId) ?? null,
      unarchiveThread: (threadId) => void api.invoke('archive:thread-unarchive', { threadId }).catch(this.actions.report),
      forgetThread: (threadId) => void api.invoke('archive:thread-forget', { threadId }).catch(this.actions.report),
    });
    this.sb.listEl.append(...rows);
  }

  private toggleArchived(): void {
    this.archOpen = !this.archOpen;
    // Keyboard-driven changes never animate, the chevron's turn included (as in `markRule`).
    if (keyboardDriven()) {
      this.archRule.classList.add('instant');
      requestAnimationFrame(() => requestAnimationFrame(() => this.archRule.classList.remove('instant')));
    }
    this.sb.render(this.store.state);
  }

  /** The toast's Undo after a project was archived: it returns to the section it left. */
  unarchiveFromToast(root: string, hostId: string | null | undefined, all: boolean | undefined): void {
    this.store.update({ toast: null, toastUndo: null });
    void api.invoke('project:unarchive', { root, hostId: sectionOf(hostId ?? null), ...(all ? { all } : {}) }).catch(this.actions.report);
  }

  /**
   * A kind's +: Bot teams opens the New Bot Team sheet, Bots the New Bot sheet; Agents a menu with New Agent (the
   * new-task desk for that host), New Project... (its card, under this rule), and what the host holds to choose from.
   */
  kindPlus(hostId: AgentHostId, kind: HostKind, button: HTMLElement, byKey: boolean): void {
    if (kind !== 'agents') return this.actions.openBot({ kind: kind === 'bots' ? 'new-bot' : 'new-group' });
    const box = button.getBoundingClientRect();
    void api.invoke('host:plus-menu', { hostId, x: Math.round(box.left), y: Math.round(box.bottom + 4) }).then((chosen) => {
      if (chosen === 'agent') this.actions.newTask(undefined, hostId);
      else if (chosen === 'project') this.showNewProject(hostId, byKey ? button : null);
      else if (chosen === 'choose') this.showChooser(hostId, byKey ? button : null);
    }, this.actions.report);
  }

  /** Everything a host holds, with ticks for what stands here (components/host-chooser.ts), in the place of the list. */
  showChooser(hostId: AgentHostId, back: HTMLElement | null = null): void {
    const card = this.store.state.hosts.find((one) => one.hostId === hostId);
    const place = this.sb.el.querySelector<HTMLElement>('#right-projects');
    if (this.side !== 'right' || !card || !place) return;
    this.actions.hold('chooser');
    openHostChooser({
      place,
      card,
      icons: () => this.store.state.projectIcons,
      back: () => (back?.isConnected ? back : null),
      closed: () => {
        this.actions.release('chooser');
        this.sb.render(this.store.state);
      },
    });
  }

  /**
   * New Project's card (components/new-project.ts), under the host's Agents rule (else at the list's top). The right
   * sidebar stays shown while it is open. `made`: called once a host accepted it (the desk then selects it).
   */
  showNewProject(hostId: AgentHostId | null, back: HTMLElement | null = null, made?: (made: { root: string; added: AgentHostId[] }) => void): void {
    if (this.side !== 'right') return;
    const from = back ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    this.actions.hold('new-project');
    const anchorOf = (): HTMLElement | null => {
      const host = hostId ?? this.store.state.hosts.find((card) => card.enabled)?.hostId ?? null;
      return host ? (this.sb.rules.kindRules.get(`host:${host}:agents`) ?? this.sb.rules.hostRules.get(host) ?? null) : null;
    };
    anchorOf()?.scrollIntoView({ block: 'nearest' });
    openNewProject({
      host: this.sb.el,
      anchor: anchorOf,
      hosts: () => this.store.state.hosts,
      hostId,
      homeDir: this.store.state.info?.homeDir ?? null,
      back: () => (from?.isConnected ? from : null),
      ...(made ? { made } : {}),
      closed: () => this.actions.release('new-project'),
    });
  }
}
