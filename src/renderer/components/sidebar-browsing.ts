// The left sidebar's list (browsing): the projects' trays grouped by host, the bookmarks, the pinned rows and the
// ordinary tabs, each under its rule. Folders of projects no linked host knows stay here. The card of what a tray keeps.

import { isHelperTitle } from '../../shared/mozel-ai.ts';
import { atHome } from '../../shared/home.ts';
import { hostSection, type Item, type SectionName, type Space, type SpaceLens, type Split, type TabGroup } from '../../shared/ipc.ts';
import { hostOfConversation, type AgentHostId } from '../../shared/agent-hosts.ts';
import { shownSections } from '../../shared/project-sections.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import type { Store, UiState } from '../store.ts';
import { projectOf, showsBookmarks } from '../../shared/lens.ts';
import { trayKeepOf, traysShown, type TrayKeep } from '../../shared/trays.ts';
import { placedFolders, type MemberKind } from '../../shared/list-order.ts';
import { isOrdinaryPage } from '../../shared/ordinary-pages.ts';
import { duplicates, filterOn, matchesFilter } from '../../shared/tab-filter.ts';
import { keyboardDriven } from '../lib/input.ts';
import type { Sidebar, SidebarActions } from './sidebar.ts';
import { FOLLOW_MS, type SidebarEntry } from './sidebar-common.ts';
import { hostNote } from './sidebar-rules.ts';

/**
 * A project's tab or conversation goes in the right sidebar, never in the left list. A quick chat goes on the left
 * among the tabs. Tabs of a folder no linked host knows (`hostless`) stay on the left in their folder; a conversation
 * never does.
 */
function ofProjects(item: Item, space: Space | null, hostless: ReadonlySet<string>): boolean {
  if (item.kind === 'agent' && item.quick !== true) return true;
  if (item.kind === 'project') return true;
  const groupId = projectOf(item, space);
  return groupId !== null && !hostless.has(groupId);
}

export class BrowsingList {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  pinnedEl: HTMLElement;
  /** Roots of folders no linked host knows, in this render: their trays are their folders, never tray rows. */
  private hostlessRoots = new Set<string>();
  /** The hosts' lines and their trays, placed above the trays' own rule (which holds the trays no host knows). */
  private traysBefore: HTMLElement[] = [];
  pinRule: HTMLElement;
  /**
   * The projects' trays on the left: a rule above the bookmarks, and one tray per project holding what its agents made
   * and what is kept for it. Its tools include the button that shows empty trays.
   */
  trayRule: HTMLElement;
  private trayTools: HTMLElement;
  /** Whether empty trays are shown (per window, not persisted), so a page can be dropped into one. */
  private traysAll = false;
  /** Where the rest of the list begins: a rule without a sign. */
  restRule: HTMLElement;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    // The pinned rows sit in the list under the bookmarks, under a rule with the pin, in their own part that accepts a
    // drop to pin.
    this.pinnedEl = h('div', { class: 'list pinned', hidden: true, attrs: { role: 'group', 'aria-label': 'Pinned' } });
    this.pinnedEl.addEventListener('dragover', (event) => {
      if (this.sb.drops.tab() || this.sb.draggingSplit) {
        event.preventDefault();
        if (!(event.target as HTMLElement).closest('.item, .panes-row')) this.pinnedEl.classList.add('drop');
      }
    });
    this.pinnedEl.addEventListener('dragleave', (event) => {
      if (!this.pinnedEl.contains(event.relatedTarget as Node | null)) this.pinnedEl.classList.remove('drop');
    });
    this.pinnedEl.addEventListener('drop', (event) => {
      this.pinnedEl.classList.remove('drop');
      if ((!this.sb.drops.tab() && !this.sb.draggingSplit) || (event.target as HTMLElement).closest('.item, .panes-row')) return;
      event.preventDefault();
      event.stopPropagation();
      this.sb.drops.dropHere(null, false, { groupId: null, pinned: true });
    });
    // No words: a rule's sign says what follows, and the sign is the button that folds it. On hover the chevron replaces
    // the sign, as on a folder. Folded, the rule keeps its sign and line only (no count).
    const rule = (section: SectionName, kind: string, sign: Node, ...rest: Node[]): HTMLElement => this.sb.rules.makeRule(section, kind, sign, ...rest);
    this.pinRule = rule('pinned', 'pin-rule', icon('pin', 12));
    // The ordinary section (what a browser keeps) has the globe, with its tools at the rule's end.
    this.restRule = rule('browsing', 'rest-rule', icon('globe', 12), this.sb.search.restTools);
    this.trayTools = h('span', { class: 'rule-tools' });
    this.trayRule = rule('trays', 'tray-rule', icon('tray', 12), this.trayTools);
    // A drop on a rule does what a drop on its section does, folded or not: the pin rule pins, the ordinary section's
    // rule drops at its end (the bookmarks' rule makes a bookmark: `drawBookmarks`).
    this.pinRule.addEventListener('dragover', (event) => {
      if (!this.sb.drops.tab() && !this.sb.draggingSplit && !this.sb.drops.carriesSaved()) return;
      event.preventDefault();
      event.stopPropagation();
      this.pinRule.classList.add('drop');
    });
    this.pinRule.addEventListener('dragleave', () => this.pinRule.classList.remove('drop'));
    this.pinRule.addEventListener('drop', (event) => {
      this.pinRule.classList.remove('drop');
      const saved = !this.sb.drops.tab() && !this.sb.draggingSplit;
      if (saved && !this.sb.drops.carriesSaved()) return;
      event.preventDefault();
      event.stopPropagation();
      if (saved) void this.sb.bookmarks.landFromLibrary(null, false, { groupId: null, pinned: true }, event.altKey);
      else this.sb.drops.dropHere(null, false, { groupId: null, pinned: true });
    });
    this.restRule.addEventListener('dragover', (event) => {
      if (!this.sb.drops.lands()) return;
      event.preventDefault();
      event.stopPropagation();
      this.restRule.classList.add('drop');
    });
    this.restRule.addEventListener('dragleave', (event) => {
      if (!this.restRule.contains(event.relatedTarget as Node | null)) this.restRule.classList.remove('drop');
    });
    this.restRule.addEventListener('drop', (event) => {
      this.restRule.classList.remove('drop');
      if (!this.sb.drops.lands()) return;
      event.stopPropagation();
      this.sb.drops.landAtEnd(event);
    });
  }

  /**
   * The space's folders whose project no linked host knows (and not archived): drawn on the left as ordinary folders
   * with their tabs, their head offering Archive. When a host that knows one is switched on again, it moves to the right.
   */
  private hostlessFolders(space: Space | null | undefined, state: UiState): Set<string> {
    const out = new Set<string>();
    this.offOnly = new Set();
    if (!space) return out;
    const marks = this.sb.rules.sectionMarks(state);
    const items = state.snapshot?.items ?? {};
    const retired = new Set(state.archiveArea.retired ?? []);
    const membersOf = (groupId: string): Item[] =>
      space.itemIds.flatMap((id) => {
        const split = space.splits.find((one) => one.itemIds.includes(id));
        const item = items[id];
        return item && space.groupOf[split ? split.id : id] === groupId ? [item] : [];
      });
    for (const group of space.groups) {
      if (group.root === null || group.tray !== undefined || !shownSections(group.root, this.sb.rules.knownBy(group.root, state), marks).includes(null)) continue;
      // One the profile keeps out of sight, and one taken in from a host that is off now: shown nowhere.
      if (retired.has(group.root) || state.hosts.some((card) => !card.enabled && card.roots.includes(group.root!))) {
        this.offOnly.add(group.root);
        continue;
      }
      // A folder holding only conversations of a disabled host, with an empty tray, is shown nowhere: the left draws no
      // conversation, so it would be empty. When its host is back, it belongs to the right again.
      const members = membersOf(group.id);
      const trayHolds = space.groups.some((tray) => tray.tray === group.root && membersOf(tray.id).length > 0);
      if (!trayHolds && members.length > 0 && members.every((item) => item.kind === 'agent' && item.quick !== true && hostOfConversation(item.threadId) !== null)) {
        this.offOnly.add(group.root);
        continue;
      }
      out.add(group.id);
    }
    return out;
  }

  /** Roots of folders that hold only a disabled host's conversations: shown nowhere, not even as a tray. */
  private offOnly = new Set<string>();

  renderItems(state: UiState): void {
    const space = this.store.activeSpace();
    // A tab that belongs to a favorite or a bookmark is shown there, not here as well (shared/home.ts). A project's tabs
    // and every conversation are in the right sidebar.
    const hostless = this.hostlessFolders(space, state);
    // Tabs of Mozel's own helper asks have no row here either.
    const all: Item[] = (space ? this.store.itemsOf(space) : []).filter((item: Item) => !(item.kind === 'agent' && isHelperTitle(item.title)) && !atHome(item) && !ofProjects(item, space, hostless));
    const copies = duplicates(
      all.flatMap((item) => (item.kind === 'web' ? [{ id: item.id, url: item.url }] : [])),
      space?.activeItemId ?? null,
    );
    const everyFact = all.map((item) => this.sb.search.factsOf(item, state, copies.all));
    const factsById = new Map(everyFact.map((one) => [one.id, one]));
    // The view first (shared/lens.ts): the filter, its chips and its actions work inside it.
    const lens = this.sb.search.lensOf(space);
    // A tab that comes to the front outside the view ends the view (a focus on a project): nothing the user opens
    // vanishes, and a focus is only ever entered by the user.
    const inFront = space?.activeItemId ?? null;
    const frontItem = inFront ? all.find((item) => item.id === inFront) : undefined;
    if (inFront !== this.sb.search.lensFront) {
      const first = this.sb.search.lensFront === null;
      this.sb.search.lensFront = inFront;
      if (!first && lens && frontItem && !this.sb.search.inLens(frontItem, lens, space)) this.sb.search.setLens(null);
    }
    const lensed = all.filter((item) => this.sb.search.inLens(item, lens, space));
    const facts = lensed.map((item) => factsById.get(item.id)!);
    const filtering = filterOn(this.sb.filter);
    const shownIds = new Set(facts.filter((one) => matchesFilter(one, this.sb.filter)).map((one) => one.id));
    const items = lensed.filter((item) => shownIds.has(item.id));
    // The broom on the ordinary section's rule closes the ordinary pages that section shows (with the view and filter
    // applied); a page in a project's folder belongs to the project.
    this.sb.search.sweepIds = space ? items.filter((item) => isOrdinaryPage(item, space) && projectOf(item, space) === null).map((item) => item.id) : [];
    // The times an order by time reads: the current ones, unless the pointer is over the list (a new tab gets its own).
    const live = state.snapshot?.lastActive ?? {};
    if (!this.sb.overList) this.sb.times = { ...live };
    else for (const [id, at] of Object.entries(live)) if (!(id in this.sb.times)) this.sb.times[id] = at;
    this.sb.search.drawLensRow(space, all, factsById);
    const activeId = space?.activeItemId ?? null;
    const inLayout = new Set(space?.layout?.itemIds ?? []);
    const spaceChanged = this.sb.lastSpaceId !== (state.snapshot?.activeSpaceId ?? null);
    if (spaceChanged) this.sb.preview.hidePreview();
    // Each space's list keeps its scroll position: save the outgoing one's before its rows are removed.
    if (spaceChanged && this.sb.lastSpaceId !== null && this.sb.listKeeper) this.sb.spacePlaces.set(this.sb.lastSpaceId, { place: this.sb.listKeeper.snapshot(), front: this.sb.lastActiveId });
    // Where everything is seen, before any of it is redrawn.
    const before = this.sb.glide.before();
    // The list's sections: projects, bookmarks, pinned rows, then everything else, each under its rule and folded by a
    // press on its sign (persisted per space). A filter's or an arrangement's result replaces the bookmarks, and no
    // section is folded in it.
    const plain = filtering || this.sb.search.byNeed;
    const foldedNow = (section: SectionName): boolean => !plain && this.sb.rules.folded(section);
    this.sb.bookmarks.drawBookmarks(state, !plain && showsBookmarks(lens));

    const splitOf = (id: string): Split | undefined => space?.splits.find((sp) => sp.itemIds.includes(id));
    const pinned = items.filter((i) => i.pinned && !splitOf(i.id));
    const pinnedSplits = (space?.splits ?? []).filter((sp) => sp.pinned && sp.itemIds.some((id) => shownIds.has(id))).sort((a, b) => (space?.itemIds.indexOf(a.itemIds[0]!) ?? 0) - (space?.itemIds.indexOf(b.itemIds[0]!) ?? 0));
    const open = items.filter((i) => (!i.pinned || splitOf(i.id)) && !splitOf(i.id)?.pinned);
    const hasPinned = pinned.length > 0 || pinnedSplits.length > 0;
    this.pinnedEl.hidden = !hasPinned || foldedNow('pinned');
    this.pinRule.hidden = !hasPinned;
    this.sb.rules.markRule(this.pinRule, 'pinned', 'pinned tabs');
    clear(this.pinnedEl);
    if (!foldedNow('pinned')) {
      for (const item of pinned) this.pinnedEl.appendChild(this.sb.rows.itemRow(item, item.id === activeId, false, state));
      for (const split of pinnedSplits) this.pinnedEl.appendChild(this.sb.blocks.splitBlock(split, activeId, state));
    }
    // The rows between the kept parts (the rules, the bookmarks, the pinned rows) are redrawn.
    for (const el of [...this.sb.listEl.children]) if (!this.sb.keptInList().includes(el as HTMLElement)) el.remove();
    // A kept task that became a task (picked up, or started from the desk): its row's figure colours in (`picked`).
    this.sb.rows.notePickups(state);
    const renderedGroups = new Set<string>();
    const renderedSplits = new Set<string>();
    /** Folder members in list order: standalone items and whole splits. */
    const entriesOf = (groupId: string): SidebarEntry[] => {
      const out: SidebarEntry[] = [];
      for (const item of open) {
        const split = splitOf(item.id);
        if (split) {
          if (space?.groupOf[split.id] === groupId && !out.some((e) => e.kind === 'split' && e.split.id === split.id)) out.push({ kind: 'split', split });
        } else if (space?.groupOf[item.id] === groupId) out.push({ kind: 'item', item });
      }
      return out;
    };
    // A project no linked host knows appears once, on the left: its folder holds its tray's contents too, and it has no
    // tray row (`drawTrays` leaves its root out). When its host is back, the tray returns.
    this.hostlessRoots = new Set();
    const merged = new Map<string, SidebarEntry[]>();
    for (const id of hostless) {
      const folder = space?.groups.find((group) => group.id === id);
      if (!folder?.root) continue;
      this.hostlessRoots.add(folder.root);
      for (const tray of (space?.groups ?? []).filter((group) => group.tray === folder.root)) {
        const entries = entriesOf(tray.id);
        renderedGroups.add(tray.id);
        for (const entry of entries) if (entry.kind === 'split') renderedSplits.add(entry.split.id);
        merged.set(id, [...(merged.get(id) ?? []), ...entries]);
      }
    }
    // Projects are in the right sidebar (`renderProjects`): this is the browsing list, and a folder with a root is not
    // drawn here (its members were left out above), except those no linked host knows.
    const restRows: HTMLElement[] = [];
    const trayEntries = new Map<string, { group: TabGroup; entries: SidebarEntry[] }>();
    // The space's order (shared/list-order.ts) applies to the top level, each shelf separately; folders and splits keep
    // their own order. By kind, each kind of the rest begins with its sign; pages come first, under the rule's globe.
    const order = space?.order ?? 'arranged';
    const { walk, heads } = order === 'arranged' || this.sb.search.byNeed || !space ? { walk: open, heads: new Map<string, { kind: MemberKind; count: number }>() } : this.sb.search.ordered(open, order, space, factsById);
    if (this.sb.search.byNeed) restRows.push(...this.sb.search.drawByNeed(open, facts, splitOf, activeId, inLayout, state));
    // The user's own folders with no tab in them stay visible, so that tabs can be dropped into them, except while a filter
    // shows only some tabs. In the arranged order each stands before the tab it was put before (`TabGroup.at`).
    const drawEmpty = (group: TabGroup): void => {
      if (renderedGroups.has(group.id)) return;
      renderedGroups.add(group.id);
      restRows.push(this.sb.blocks.tabGroup(group, merged.get(group.id) ?? [], activeId, inLayout, state));
    };
    const placed = plain || order !== 'arranged' || !space ? [] : placedFolders(space);
    // A view shows what belongs to it, drawn as usual with its folders (shared/lens.ts).
    for (const item of this.sb.search.byNeed ? [] : walk) {
      // (The tab may be one the list does not show here: a favorite's. Then before the next that it does.)
      if (placed.length > 0) {
        const here = space!.itemIds.indexOf(item.id);
        for (const { group, place } of placed) if (place <= here) drawEmpty(group);
      }
      const head = heads.get(item.id);
      const split = splitOf(item.id);
      const memberId = split ? split.id : item.id;
      const groupId = space?.groupOf[memberId];
      const rows = restRows;
      if (head) rows.push(this.sb.search.kindHead(head.kind));
      if (groupId && space) {
        if (renderedGroups.has(groupId)) continue;
        renderedGroups.add(groupId);
        const group = space.groups.find((g) => g.id === groupId);
        if (group) {
          const entries = entriesOf(groupId);
          for (const e of entries) if (e.kind === 'split') renderedSplits.add(e.split.id);
          // A project's tray goes under the trays' rule, in the projects' order (`drawTrays`), not among the rest.
          if (group.tray !== undefined) trayEntries.set(group.tray, { group, entries });
          else rows.push(this.sb.blocks.tabGroup(group, [...entries, ...(merged.get(groupId) ?? [])], activeId, inLayout, state));
          continue;
        }
      }
      if (split) {
        if (renderedSplits.has(split.id)) continue;
        renderedSplits.add(split.id);
        rows.push(this.sb.blocks.splitBlock(split, activeId, state));
        continue;
      }
      rows.push(this.sb.rows.itemRow(item, item.id === activeId, inLayout.has(item.id), state));
    }
    // The others with no tab go at the end of the rest (a project's are in the right sidebar).
    for (const group of plain ? [] : (space?.groups ?? []).filter((group) => (group.root === null || hostless.has(group.id)) && group.tray === undefined)) drawEmpty(group);
    const bookmarksShown = !this.sb.bookmarks.bookmarksEl.hidden;
    // The ordinary section shows unless the list is focused on one project.
    const restShown = lens === null;
    if (filtering && items.length === 0) restRows.push(h('div', { class: 'filter-empty', attrs: { role: 'status' } }, 'No tab matches'));
    // Folded, a section keeps its rule and shows nothing under it.
    if (!foldedNow('browsing')) this.sb.listEl.append(...restRows);
    const trayRows = this.drawTrays(state, space, lens, trayEntries, plain, activeId, inLayout);
    this.trayRule.before(...this.traysBefore);
    if (!foldedNow('trays')) this.trayRule.after(...trayRows);
    // The bookmarks' rule shows wherever the view shows bookmarks, even none (`drawBookmarks`); the pin rule while
    // something is pinned; the ordinary section's wherever the view shows it. The projects' rule is the right sidebar's.
    this.sb.projRule.hidden = true;
    this.restRule.hidden = !restShown;
    this.sb.rules.markRule(this.restRule, 'browsing', 'the other tabs');
    this.sb.search.drawRestTools(space);
    // The first rule sits close to the search row above it (the others have space above them, where a section ends).
    const firstRule = [...this.sb.rules.leftHostRules.values(), this.trayRule, bookmarksShown ? this.sb.bookmarks.bookmarksHead : null, this.pinRule, this.restRule].find((one) => one !== null && !one.hidden) ?? null;
    for (const one of this.sb.listEl.querySelectorAll('.side-rule.lead')) one.classList.remove('lead');
    firstRule?.classList.add('lead');

    this.sb.preview.keepPreview();
    // The mark of what is in front: its row, its pane's cell in a split's row, or its bookmark's row.
    const at = CSS.escape(activeId ?? '');
    const activeRow = this.sb.listEl.querySelector<HTMLElement>(`.item[data-id="${at}"], .pane-cell[data-id="${at}"]`) ?? this.sb.bookmarks.bookmarksEl.querySelector<HTMLElement>('.bmk.active');
    // A page in front inside a folded folder is marked on the folder's head.
    const front = activeRow ?? this.sb.listEl.querySelector<HTMLElement>('.ptray-day.holds-front, .tab-group-head.holds-front');
    // Inside a folded section, its rule's sign shows that what is in front is there.
    const frontItemNow = activeId ? all.find((item) => item.id === activeId) : undefined;
    const inTray = frontItemNow !== undefined && space !== null && space !== undefined && space.groups.some((group) => group.tray !== undefined && group.id === space.groupOf[splitOf(frontItemNow.id)?.id ?? frontItemNow.id]);
    const holder = front || !frontItemNow ? null : inTray ? this.trayRule : frontItemNow.pinned && !splitOf(frontItemNow.id) ? this.pinRule : this.restRule;
    for (const one of [this.trayRule, this.pinRule, this.restRule]) one.classList.toggle('holds-front', one === holder && one.classList.contains('folded'));
    const atBookmark = this.store.activeItem();
    this.sb.bookmarks.bookmarksHead.classList.toggle('holds-front', atBookmark?.kind === 'web' && atBookmark.bookmarkId !== null && atBookmark.bookmarkId !== undefined && this.sb.bookmarks.bookmarksHead.classList.contains('folded'));
    this.sb.indicatorAt = front;
    // Another item came to the front (a key, a command, a link that opened a tab, a choice made while the sidebar was
    // folded): the cursor follows it and its row scrolls into view. A space shown again restores its scroll position (a
    // new space starts at the top), and scrolls to its front row only if another tab came to the front there meanwhile.
    const left = spaceChanged ? this.sb.spacePlaces.get(state.snapshot?.activeSpaceId ?? '') : undefined;
    if (spaceChanged && this.sb.listKeeper) this.sb.listKeeper.use(left?.place ?? null);
    const frontMoved = left ? activeId !== left.front : activeId !== this.sb.lastActiveId;
    // The previous space may still have been following its own row: that stops with it.
    if (spaceChanged && !frontMoved) this.sb.followUntil = 0;
    const laidOut = this.sb.listEl.getClientRects().length > 0;
    if (frontMoved || (laidOut && !this.sb.wasLaidOut)) {
      if (this.sb.kbdKey !== null && activeId !== null && activeId !== this.sb.lastActiveId) this.sb.kbdKey = activeId;
      // For a moment the list keeps following that row, in case its box still resizes or rows are added above it.
      this.sb.followUntil = performance.now() + FOLLOW_MS;
      requestAnimationFrame(() => this.sb.followActive());
    }
    this.sb.followActive();
    // The list stands where it will: everything goes there from where it was seen. Another space's rows are different
    // rows and appear at once (⌥⌘→ reaches the page as a menu command, not as a key); the whole page slides in when the
    // pointer asked on the strip. At once too after a key the page saw (a folder toggled from the list, a filter typed).
    this.sb.glide.after(before, front, spaceChanged || keyboardDriven());
    this.sb.lastActiveId = activeId;
    this.sb.wasLaidOut = laidOut;
    this.sb.cursor.applyCursor();
  }

  /**
   * The projects' trays: under the tray rule above the bookmarks, one tray per project the right sidebar knows (its name
   * and picture), holding what the project's agents made and what is kept for it. A tray with content always shows;
   * empty ones are behind the rule's "more" button (a dozen empty rows would push the pages down). A tray whose project
   * left the list stays while it holds something. Each space has its own trays, as it has its bookmarks. Returns the
   * rows to place after the rule.
   */
  private drawTrays(state: UiState, space: Space | null | undefined, lens: SpaceLens | null, filled: Map<string, { group: TabGroup; entries: SidebarEntry[] }>, plain: boolean, activeId: string | null, inLayout: Set<string>): HTMLElement[] {
    clear(this.trayTools);
    const snap = state.snapshot;
    this.traysBefore = [];
    for (const one of this.sb.rules.leftHostRules.values()) one.hidden = true;
    if (!space || lens !== null) {
      this.trayRule.hidden = true;
      return [];
    }
    // A tray belongs to the folder: it goes when its project is in no section of the right sidebar any more.
    const marks = this.sb.rules.sectionMarks(state);
    const projects = new Map<string, string>();
    for (const one of (snap?.spaces ?? []).filter((each) => !each.private || each.id === space.id))
      for (const group of one.groups) if (group.root !== null && !projects.has(group.root) && !this.hostlessRoots.has(group.root) && !this.offOnly.has(group.root) && shownSections(group.root, this.sb.rules.knownBy(group.root, state), marks).length > 0) projects.set(group.root, group.name);
    const held = new Map([...filled].map(([root, one]) => [root, { name: one.group.name, count: one.entries.length }]));
    const shown = traysShown([...projects].map(([root, name]) => ({ root, name })), held, { all: this.traysAll, filtering: plain });
    const empty = shown.empty;
    const rows = shown.rows.map((row) => {
      const kept = filled.get(row.root);
      if (kept && row.held > 0) return this.trayBlock(row.root, row.name, kept.group, kept.entries, activeId, inLayout, state);
      const own = space.groups.find((group) => group.tray === row.root);
      return own ? this.trayBlock(row.root, row.name, own, [], activeId, inLayout, state) : this.emptyTray(row.root, row.name, space, state);
    });
    this.trayRule.hidden = (projects.size === 0 && rows.length === 0) || (plain && rows.length === 0);
    this.sb.rules.markRule(this.trayRule, 'trays', 'the projects’ trays: what their agents made and what is kept for them');
    // Grouped by host: each linked host with a project here gets a line with its mark in the middle and its trays under
    // it (a folder two hosts know goes under the first, in host order). An unlinked host has no line, and there is no line
    // for "no host": trays of folders no linked host knows go under the trays' own rule after the host lines, and that
    // rule shows only while one of them does. Each line folds its trays for the space.
    const hostOfRoot = (root: string): AgentHostId | null => this.sb.rules.knownBy(root, state)[0] ?? null;
    const owners = new Set([...projects.keys()].map(hostOfRoot));
    const byHost = !this.trayRule.hidden && [...owners].some((one) => one !== null);
    let out = rows;
    if (byHost) {
      const cards = state.hosts.filter((card) => card.enabled);
      for (const card of cards.filter((one) => owners.has(one.hostId))) {
        const line = this.sb.rules.leftHostRule(card.hostId, card);
        line.hidden = false;
        this.traysBefore.push(line);
        const section = hostSection(card.hostId);
        this.sb.rules.markRule(line, section, `${card.name}’s trays`, hostNote(card));
        if (!this.sb.rules.folded(section)) this.traysBefore.push(...rows.filter((row) => hostOfRoot(row.dataset['tray'] ?? '') === card.hostId));
      }
      out = rows.filter((row) => hostOfRoot(row.dataset['tray'] ?? '') === null);
      this.trayRule.hidden = out.length === 0;
      // The trays' tools go at the right end of the first line.
      this.traysBefore[0]!.querySelector(':scope > .chapter-right')!.append(this.trayTools);
    } else if (this.trayTools.parentElement !== this.trayRule) this.trayRule.append(this.trayTools);
    if (empty > 0 && (byHost || !this.sb.rules.folded('trays'))) {
      const says = this.traysAll ? 'Show only the trays that hold something' : `Show the ${empty} empty ${empty === 1 ? 'tray' : 'trays'}, to drop a page into one`;
      this.trayTools.append(
        h(
          'button',
          {
            class: `iconbtn sm ptray-more${this.traysAll ? ' on' : ''}`,
            type: 'button',
            title: says,
            attrs: { 'aria-label': says, 'aria-pressed': String(this.traysAll) },
            on: {
              click: (event) => {
                event.stopPropagation();
                this.traysAll = !this.traysAll;
                this.sb.render(this.store.state);
              },
            },
          },
          // An icon, not a number (no counts in the sidebar); the tooltip says how many.
          icon('more', 12),
        ),
      );
    }
    return out;
  }

  /** A tray that is a folder of the space: drawn as a folder, with its project's name and picture. */
  private trayBlock(root: string, name: string, group: TabGroup, entries: SidebarEntry[], activeId: string | null, inLayout: Set<string>, state: UiState): HTMLElement {
    const block = this.sb.blocks.tabGroup({ ...group, name }, entries, activeId, inLayout, state);
    block.classList.add('ptray');
    block.dataset['tray'] = root;
    return block;
  }

  /** A project's tray the space has no folder for yet: only its head, which accepts a dropped tab or split (main creates the folder and adds it in one step: `tray:add`). */
  private emptyTray(root: string, name: string, space: Space, state: UiState): HTMLElement {
    const head = h(
      'div',
      { class: 'group-head tab-group-head ptray-head', attrs: { title: `${name}: what its agents make lands here. Drop a page to keep it here` } },
      h('span', { class: 'iconbtn sm chev lead ptray-ico', attrs: { 'aria-hidden': 'true' } }, h('span', { class: 'ico' }, projectMarkOf(state.projectIcons, root, 14))),
      h('span', { class: 'name' }, name),
    );
    const block = h('div', { class: 'group tab-group empty collapsed ptray ptray-virtual', dataset: { tray: root } }, head);
    const carried = (): string | null => this.sb.draggingSplit ?? this.sb.drops.tab();
    block.addEventListener('dragover', (event) => {
      if (!carried()) return;
      event.preventDefault();
      event.stopPropagation();
      head.classList.add('drop');
    });
    block.addEventListener('dragleave', (event) => {
      if (!block.contains(event.relatedTarget as Node | null)) head.classList.remove('drop');
    });
    block.addEventListener('drop', (event) => {
      const id = carried();
      head.classList.remove('drop');
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.sb.dragging) this.actions.dragItem(null);
      void api.invoke('tray:add', { itemId: id, root, spaceId: space.id }).catch(this.actions.report);
    });
    return block;
  }

  // ----- what a tray keeps -------------------------------------------------------------

  /** The tray whose keep card is open, by its folder's id; null: none. */
  trayKeepOpen: string | null = null;
  private trayKeepCard: { pop: HTMLElement; close: (refocus: boolean) => void } | null = null;

  /**
   * What a project's tray keeps: a card under the tray's head with two choices, days and pages. A press applies it to the
   * project at once (every space's tray of it), and what it no longer keeps goes to History › Archived. Escape, a press
   * elsewhere or the ⚙ again closes it, and focus returns to the ⚙.
   */
  showTrayKeep(groupId: string, root: string, name: string): void {
    this.hideTrayKeep(false);
    const head = (): HTMLElement | null => this.sb.listEl.querySelector<HTMLElement>(`.tab-group[data-group="${CSS.escape(groupId)}"] > .tab-group-head`);
    const back = (): HTMLElement | null => head()?.querySelector<HTMLElement>('.tray-keep') ?? null;
    head()?.scrollIntoView({ block: 'nearest' });
    const kept = trayKeepOf(this.trayKeeps, root);
    let days = kept?.days ?? null;
    let items = kept?.items ?? null;
    const choices = (label: string, options: ReadonlyArray<number | null>, now: () => number | null, unit: (n: number) => string, choose: (value: number | null) => void): HTMLElement => {
      const group = h('div', { class: 'segmented tkeep-seg', attrs: { role: 'group', 'aria-label': label } });
      const draw = (): void => {
        for (const button of group.querySelectorAll<HTMLButtonElement>('.seg')) {
          const on = button.dataset['value'] === String(now());
          button.classList.toggle('on', on);
          button.setAttribute('aria-pressed', String(on));
        }
      };
      for (const value of options) {
        group.append(
          h(
            'button',
            {
              class: 'seg',
              type: 'button',
              title: value === null ? `Keep every ${label === 'Days' ? 'day' : 'page'}` : unit(value),
              dataset: { value: String(value) },
              on: {
                click: () => {
                  if (now() === value) return;
                  choose(value);
                  draw();
                },
              },
            },
            value === null ? 'All' : String(value),
          ),
        );
      }
      draw();
      return group;
    };
    const keep = (): void => void api.invoke('tray:keep', { root, days, items }).catch(this.actions.report);
    const pop = h(
      'div',
      { class: 'sip tkeep', dataset: { group: groupId }, attrs: { role: 'dialog', 'aria-label': `What ${name}’s tray keeps` } },
      h('div', { class: 'tkeep-title' }, `What “${name}” keeps`),
      h(
        'div',
        { class: 'tkeep-row' },
        h('span', { class: 'tkeep-label' }, 'Days'),
        choices('Days', [null, 1, 2, 3, 7, 30], () => days, (n) => (n === 1 ? 'Pages of today' : `Pages of the last ${n} days`), (value) => {
          days = value;
          keep();
        }),
      ),
      h(
        'div',
        { class: 'tkeep-row' },
        h('span', { class: 'tkeep-label' }, 'Pages'),
        choices('Pages', [null, 3, 5, 10, 20, 50], () => items, (n) => `The newest ${n} pages`, (value) => {
          items = value;
          keep();
        }),
      ),
      h('p', { class: 'tkeep-note' }, 'Older pages go to History › Archived. Nothing is deleted; boards stay.'),
    );
    const outside = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (back()?.contains(target)) return;
      if (!pop.contains(target)) close(false);
    };
    const close = (refocus: boolean): void => {
      if (this.trayKeepCard?.pop !== pop) return;
      this.trayKeepCard = null;
      this.trayKeepOpen = null;
      document.removeEventListener('pointerdown', outside, true);
      pop.remove();
      this.actions.release('tray-keep');
      back()?.classList.remove('on');
      back()?.setAttribute('aria-expanded', 'false');
      if (refocus) back()?.focus({ preventScroll: true });
    };
    pop.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    });
    pop.addEventListener('focusout', (event) => {
      const to = event.relatedTarget;
      if (to instanceof Node && !pop.contains(to) && !back()?.contains(to)) close(false);
    });
    this.actions.hold('tray-keep');
    this.trayKeepOpen = groupId;
    this.trayKeepCard = { pop, close };
    this.sb.el.appendChild(pop);
    back()?.classList.add('on');
    back()?.setAttribute('aria-expanded', 'true');
    // Under the tray's head when there is room, else above it.
    const host = this.sb.el.getBoundingClientRect();
    const anchor = head()?.getBoundingClientRect() ?? host;
    const height = pop.offsetHeight;
    const below = anchor.bottom + 6 + height <= host.bottom - 8;
    pop.style.top = `${Math.max(8, below ? anchor.bottom + 6 - host.top : anchor.top - 6 - height - host.top)}px`;
    pop.querySelector<HTMLElement>('.seg.on')?.focus({ preventScroll: true });
    window.setTimeout(() => {
      if (this.trayKeepCard?.pop === pop) document.addEventListener('pointerdown', outside, true);
    }, 0);
  }

  /** Closes a tray's keep card if open (`refocus`: focus returns to its ⚙). */
  hideTrayKeep(refocus: boolean): void {
    this.trayKeepCard?.close(refocus);
  }

  /** What each project's trays keep: the card at a tray's ⚙ starts from it. */
  private trayKeeps: TrayKeep[] = [];
  setTrayKeep(kept: TrayKeep[]): void {
    this.trayKeeps = kept;
  }
}
