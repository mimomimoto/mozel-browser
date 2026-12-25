// A tab's row in either sidebar: its icon or its agent's figure, its title and the line under it, its marks and
// chips, and the drags and drops on it. The kept tasks' rows (drafts) and the agent names they show.

import { TAB_NAME_MAX, type AgentPreset, type Item, type AgentItem } from '../../shared/ipc.ts';
import { sessionsOf } from '../../shared/term-panes.ts';
import { api } from '../lib/api.ts';
import { bringUpTo, h, icon, shortenPath } from '../lib/dom.ts';
import { sessionDot } from '../lib/dots.ts';
import { orbitIn, taskOfItem, taskStateIn, type Store, type UiState } from '../store.ts';
import { BEAD_RANK, beadSays, figureOf, labelsFrom, parentOf, titleOf, waitedWords, type TaskDraft } from '../../shared/tasks.ts';
import { draftLine } from '../../shared/quick-tasks.ts';
import { agentBall, ballState, orbitWords } from '../lib/pixel-ball.ts';
import { twinkleMark } from '../lib/twinkle.ts';
import { figureToneOf } from '../lib/team-hue.ts';
import { BEAD_SAYS, type Bead } from '../../shared/agent.ts';
import { MAX_PANES } from '../../shared/layout.ts';
import { itemIcon } from '../lib/kind-icon.ts';
import { boardFolder, itemTitle } from '../../shared/items.ts';
import { keyboardDriven } from '../lib/input.ts';
import type { Sidebar, SidebarActions, SidebarSide } from './sidebar.ts';
import type { SidebarEntry } from './sidebar-common.ts';

export class ItemRows {
  /** The sidebar this part belongs to: its shared state and its other parts. */
  private readonly sb: Sidebar;
  private readonly store: Store;
  private readonly actions: SidebarActions;
  private readonly side: SidebarSide;
  /** The presets as main last sent them (for agent names on kept rows). */
  private presets: AgentPreset[] = [];
  private presetsAt = 0;
  /** Tasks whose row was a kept row a moment ago: their figure fills in with colour. */
  private readonly picked = new Map<string, number>();
  private lastDrafts = new Map<string, TaskDraft>();
  /** The tab row being renamed (its field is redrawn with what was typed, like a folder's). */
  private editingItem: string | null = null;
  /** The task's tab whose labels are being edited in its row. */
  editingLabels: string | null = null;

  constructor(sb: Sidebar) {
    this.sb = sb;
    this.store = sb.store;
    this.actions = sb.actions;
    this.side = sb.side;
  }

  /** A task's mark: a full dot waits for you, a ring works, a square has changes to read, a small dot is quiet. */
  bead(task: UiState['tasks'][number], state: UiState): HTMLElement {
    const { status, bead } = taskStateIn(state, task);
    // At work, what it does right now is on the row's card (`agentCardLines`), not here: it changes every second.
    const says = `${BEAD_SAYS[bead]}${status.text && bead !== 'works' && status.text !== 'quiet' && status.text !== 'idle' ? ` · ${status.text}` : ''}`;
    // Put to sleep: its mark does not call attention. It says until when, and what it would say awake.
    const until = this.asleep(task, state);
    if (until !== null) {
      const sleeps = `Asleep until ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${says}`;
      return h('span', { class: 'bead asleep', title: sleeps, dataset: { bead: 'quiet' }, attrs: { role: 'img', 'aria-label': sleeps } });
    }
    // At its provider's usage limit: held until the limit resets. The turn that hit the limit ended as failed, which
    // would call for the user; an agent's question still takes precedence.
    const line = task.threadId ? state.threads.find((thread) => thread.id === task.threadId) : undefined;
    const limited = line?.limited ?? null;
    if (limited !== null && limited > Date.now() && line?.waiting === 0) {
      const held = `At the usage limit until ${new Date(limited).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${says}`;
      return h('span', { class: 'bead limited', title: held, dataset: { bead: 'quiet' }, attrs: { role: 'img', 'aria-label': held } });
    }
    return h('span', { class: `bead ${bead}`, title: says, dataset: { bead }, attrs: { role: 'img', 'aria-label': says } });
  }

  /** The time a task's conversation sleeps until, when it sleeps. */
  asleep(task: UiState['tasks'][number], state: UiState): number | null {
    const until = task.threadId ? (state.threads.find((thread) => thread.id === task.threadId)?.snooze ?? null) : null;
    return until !== null && until > Date.now() ? until : null;
  }

  /**
   * A task's ball (lib/pixel-ball.ts): a lead, or a smaller, paler child, in its team's hue while it works, matching its
   * mark (asleep and held are at rest). On its own row, the things it started that are running orbit it as cells
   * (`orbit`); on its row in the right sidebar it moves, and the row carries the sweep (`itemRow`).
   */
  figure(task: UiState['tasks'][number], state: UiState, size?: number, orbit = false): HTMLElement {
    const mark = this.bead(task, state);
    const bead = (mark.dataset['bead'] ?? 'quiet') as Bead;
    const own = mark.classList.contains('asleep') ? 'asleep' : mark.classList.contains('limited') ? 'limited' : bead;
    const { level } = figureOf(task, state.tasks);
    const marks = orbit ? orbitIn(state, task) : [];
    const below = orbitWords(marks);
    return agentBall({
      level,
      tone: figureToneOf(state, task),
      state: own === bead ? ballState(bead) : 'still',
      size: size ?? (level === 'lead' ? 16 : 12),
      moves: orbit && this.side === 'right',
      says: below ? `${mark.title} · ${below}` : mark.title,
      mark: own,
      below: marks,
    });
  }

  /**
   * A folded folder's leads as small figures in urgency order (what waits for the user first): three at most, then how
   * many more. Their children's figures are in their nests; an open folder's rows show every figure themselves.
   */
  leadsOf(entries: SidebarEntry[], state: UiState): HTMLElement | null {
    const items = entries.flatMap((entry) => (entry.kind === 'item' ? [entry.item] : entry.split.itemIds.map((id) => state.snapshot?.items[id]).filter((item): item is Item => item !== undefined)));
    const leads = items
      .map((item) => taskOfItem(state.tasks, item))
      .filter((task): task is UiState['tasks'][number] => task !== undefined && parentOf(task) === null)
      .map((task) => this.figure(task, state, 13))
      .sort((a, b) => BEAD_RANK[(a.dataset['bead'] ?? 'quiet') as Bead] - BEAD_RANK[(b.dataset['bead'] ?? 'quiet') as Bead]);
    if (leads.length === 0) return null;
    const more = leads.length - 3;
    return h('span', { class: 'head-figs' }, ...leads.slice(0, 3), more > 0 ? h('span', { class: 'head-more', title: `${more} more` }, `+${more}`) : null);
  }

  /**
   * The mark of the conversation a page or a board was last sent to: its figure, as the right sidebar draws it, and its
   * name, truncated to fit. A press opens the conversation. None when that conversation is unknown here (gone, or its
   * host not linked yet): a mark that opens nothing would mislead.
   */
  private sentMark(item: Item, state: UiState): HTMLElement | null {
    const sent = item.kind === 'web' || item.kind === 'board' ? (item.sent ?? null) : null;
    if (sent === null) return null;
    const task = state.tasks.find((one) => one.threadId === sent.threadId);
    const conversation = Object.values(state.snapshot?.items ?? {}).find((one): one is AgentItem => one.kind === 'agent' && one.threadId === sent.threadId);
    if (!task && !conversation) return null;
    const title = (conversation?.title ?? sent.title).trim() || 'a conversation';
    const says = conversation ? `Sent to “${title}”. Open it` : `Sent to “${title}”`;
    const ball = task ? this.figure(task, state, 12) : agentBall({ level: 'lead', tone: null, state: 'still', size: 12 });
    // The button carries the label; the figure inside is decorative.
    ball.removeAttribute('title');
    ball.removeAttribute('role');
    ball.removeAttribute('aria-label');
    ball.setAttribute('aria-hidden', 'true');
    return h(
      'button',
      {
        class: 'sent-mark',
        type: 'button',
        title: says,
        dataset: { thread: sent.threadId },
        attrs: { 'aria-label': says, draggable: 'false' },
        on: {
          click: (event) => {
            event.stopPropagation();
            if (conversation) this.actions.showProjectItem(conversation.id);
          },
          dblclick: (event) => event.stopPropagation(),
        },
      },
      ball,
      h('span', { class: 'sent-to' }, title),
    );
  }

  /** Brings a page's row up to what the page says now, where it stands. */
  refresh(row: HTMLElement, item: Item, state: UiState): void {
    bringUpTo(row, this.itemRow(item, row.classList.contains('active'), row.classList.contains('in-layout'), state), ['loading', 'asleep']);
  }

  /**
   * A tab's row. What its listeners read of the tab they read when they run: the row stays while its page changes and
   * while the front moves (`Sidebar.inPlace`).
   */
  itemRow(item: Item, active: boolean, inLayout: boolean, state: UiState, pane?: number, groupIds?: string[]): HTMLElement {
    const session = item.kind === 'terminal' ? state.sessions.find((s) => s.id === item.sessionId) : undefined;
    // A terminal tab waits for the user when any of its shells does, and is at work while any of them is.
    const attention = item.kind === 'terminal' && sessionsOf(item).some((sessionId) => state.attention.includes(sessionId));
    const runs = item.kind === 'terminal' && item.panes ? sessionsOf(item).some((sessionId) => state.sessions.find((s) => s.id === sessionId)?.status === 'running') : false;
    // Its page asks something and is not in view: the question waits there.
    const asks = item.kind === 'web' && state.asking.includes(item.id);
    const classes = ['item'];
    if (active) classes.push('active');
    if (inLayout) classes.push('in-layout');
    if (pane !== undefined) classes.push('in-group');
    if (item.kind === 'web' && item.loading) classes.push('loading');
    if (item.kind === 'web' && item.asleep) classes.push('asleep');
    const ofTask = taskOfItem(state.tasks, item);
    const pickedAt = ofTask ? this.picked.get(ofTask.id) : undefined;
    if (pickedAt !== undefined && performance.now() - pickedAt < 400) classes.push('picked');
    else if (ofTask && pickedAt !== undefined) this.picked.delete(ofTask.id);
    const trail = h('span', { class: 'trail' });
    if (item.kind === 'web' && item.asleep) trail.appendChild(h('span', { class: 'zz', title: 'Sleeping: reloads when shown' }, icon('moon', 11)));
    if (item.kind === 'web' && item.poppedOut) trail.appendChild(h('span', { class: 'zz', title: 'Open in its own window' }, icon('external', 11)));
    // An agent's tab has a profile of its own, without the user's sign-ins. While its agent drives it (a tool call in the
    // last seconds, or the turn that used one still running), the icon is lit in the accent and pulses
    // (main/driving.ts): the user sees which tab not to type in now.
    if (item.kind === 'web' && item.agent) {
      const driven = item.agent.lent ? state.driving.find((one) => one.itemId === item.id) : undefined;
      if (driven) {
        classes.push('driven');
        const says = `An agent is at work in this tab: “${driven.title}”. Take it back from the page’s bar`;
        // In the agent's team hue, like its cursor and the page's rim.
        trail.appendChild(h('span', { class: 'zz drive-mark', title: says, attrs: { role: 'img', 'aria-label': says }, ...(typeof driven.tone === 'number' ? { style: { color: `var(--team-${driven.tone})` } } : {}) }, icon('bot', 11)));
      } else {
        const says = item.agent.lent ? 'Lent to an agent: it works here, in a profile without your sign-ins' : 'An agent’s tab, in a profile without your sign-ins';
        trail.appendChild(h('span', { class: 'zz', title: says, attrs: { role: 'img', 'aria-label': says } }, icon('bot', 11)));
      }
    }
    // A muted page keeps its icon in its row; one that plays sound has none.
    if (item.kind === 'web' && item.muted) {
      trail.appendChild(
        h(
          'button',
          { class: 'chip', title: item.muted ? 'Unmute' : 'Mute', on: { click: (event) => { event.stopPropagation(); this.actions.toggleMute(item.id, !item.muted); } } },
          icon(item.muted ? 'mute' : 'volume', 11),
        ),
      );
    }
    // A task shows its agent's figure in place of the kind tile: shape, colour and motion say what it is and its state;
    // its folder's head keeps the beads.
    const task = taskOfItem(state.tasks, item);
    const ball = task ? this.figure(task, state, undefined, true) : null;
    // A line under its title says where it stands: the question and how long it has waited, why it stopped, what it
    // answered, what it does, the size of its change and its pull request, when it was done.
    const thread = item.kind === 'agent' ? state.threads.find((one) => one.id === item.threadId) : undefined;
    // At work it shows no text (the current tool changes every second); the ball moves.
    const standing = task && this.editingItem !== item.id ? taskStateIn(state, task).status : null;
    const said = standing && standing.kind !== 'working' && standing.kind !== 'preparing' ? beadSays(standing, thread ?? null, { changes: state.taskChanges[task!.id], pull: task!.pull }) : null;
    // What it runs on is not on the row, in words or as the provider's mark: the conversation's model chip shows it.
    if (thread?.status === 'working') classes.push('working');
    // Its labels, after the status line (the user's own words to sort it by).
    const labels = task?.labels ?? [];
    if ((said && said.text !== '') || labels.length > 0) classes.push('speaks');
    else if (session) trail.appendChild(sessionDot(attention ? 'attention' : runs ? 'running' : session.status, attention ? 'Waiting for you' : runs ? 'running' : session.status));
    if (asks) trail.appendChild(sessionDot('attention', 'Asks you something: open the tab to answer', 'Asks you something'));
    trail.appendChild(
      h(
        'button',
        {
          class: 'iconbtn sm close',
          title: 'Close',
          on: {
            click: (event) => {
              event.stopPropagation();
              this.actions.closeItem(item.id);
            },
          },
        },
        icon('x', 12),
      ),
    );
    // A board's row names its file's folder: a file name says little by itself (two folders may both have a plan.board),
    // and behind another tab nothing else shows it. Not while renaming, and not for Mozel's own boards folder ("notes").
    const folderPath = boardFolder(item);
    const ownFolder = folderPath !== null && (folderPath === state.info?.notesDir || /[\\/]Mozel(?: Dev)?[\\/]notes$/.test(folderPath));
    const folder = this.editingItem === item.id || folderPath === null || ownFolder ? null : (folderPath.split(/[\\/]/).filter(Boolean).at(-1) ?? null);
    /** The place this row stands in: what is let go beside it takes the same. */
    const place = (): { groupId: string | null; pinned: boolean } => ({ groupId: this.sb.drops.folderOf(item.id), pinned: item.pinned });
    const row: HTMLElement = h(
      'div',
      {
        class: classes.join(' '),
        // A page's row has no address tooltip: its words are on the row.
        ...(item.kind === 'web' ? {} : { title: item.kind === 'board' ? shortenPath(item.path, state.info?.homeDir) : item.title }),
        dataset: { id: item.id },
        attrs: { draggable: 'true' },
        on: {
          dragstart: (event) => {
            this.sb.preview.hidePreview();
            this.sb.dragging = item.id;
            this.sb.handOrder.orderDrag = this.sb.handOrder.orderOf(row);
            row.classList.add('dragging');
            event.dataTransfer?.setData('text/plain', item.id);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            this.actions.dragItem(item.id);
          },
          dragend: () => {
            this.sb.dragging = null;
            row.classList.remove('dragging');
            this.sb.drops.clearDropMarkers();
            this.actions.dragItem(null);
          },
          dragover: (event) => {
            if (!this.sb.drops.takes(place())) return;
            if (this.sb.draggingSplit || this.sb.draggingGroup) {
              if (pane !== undefined) return; // blocks land beside a split, never inside it (the block handles it)
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.sb.drops.clearDropMarkers();
              row.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
              return;
            }
            if (this.sb.draggingBookmark || this.sb.draggingFavorite || this.sb.draggingFolder !== null) {
              // A bookmark, a bookmark folder or a favorite dropped between tabs opens there (and leaves the library unless ⌥ is held).
              if (this.sb.draggingFolder !== null && pane !== undefined) return; // a folder lands beside a split, never inside it
              event.preventDefault();
              const rect = row.getBoundingClientRect();
              this.sb.drops.clearDropMarkers();
              row.classList.add(event.clientY > rect.top + rect.height / 2 ? 'drop-after' : 'drop-before');
              return;
            }
            if (!this.sb.dragging || this.sb.dragging === item.id) return;
            const rect = row.getBoundingClientRect();
            const band = (event.clientY - rect.top) / rect.height;
            const after = band > 0.5;
            this.sb.drops.clearDropMarkers();
            // (Beside a row of another project a conversation has no place: onto it only, as a split.)
            if (pane === undefined && (band <= 0.3 || band >= 0.7) && !this.sb.drops.joins(place().groupId)) return;
            event.preventDefault();
            if (pane !== undefined && groupIds?.includes(this.sb.dragging)) row.classList.add('drop-swap');
            else if (pane === undefined && band > 0.3 && band < 0.7) row.classList.add('drop-into'); // onto the tab: show both as a split
            else if (this.sb.drops.tab()) row.classList.add(after ? 'drop-after' : 'drop-before');
          },
          // Clear every mark when the pointer leaves the row: a "make a split" mark left on a tab the pointer only passed would
          // remain while the drop is meant for the bookmarks above it.
          dragleave: () => row.classList.remove('drop-before', 'drop-after', 'drop-swap', 'drop-into'),
          drop: (event) => {
            if (!this.sb.drops.takes(place())) return;
            if (this.sb.draggingFolder !== null && pane === undefined) {
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.sb.drops.clearDropMarkers();
              void this.sb.bookmarks.landFolderFromLibrary(item.id, event.clientY > rect.top + rect.height / 2, event.altKey);
              return;
            }
            if ((this.sb.draggingBookmark || this.sb.draggingFavorite) && pane === undefined) {
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.sb.drops.clearDropMarkers();
              void this.sb.bookmarks.landFromLibrary(item.id, event.clientY > rect.top + rect.height / 2, place(), event.altKey);
              return;
            }
            if ((this.sb.draggingSplit || this.sb.draggingGroup) && pane === undefined) {
              event.preventDefault();
              event.stopPropagation();
              const rect = row.getBoundingClientRect();
              this.sb.drops.clearDropMarkers();
              this.sb.drops.dropHere(item.id, event.clientY > rect.top + rect.height / 2, place());
              return;
            }
            if (!this.sb.dragging || this.sb.dragging === item.id) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = row.getBoundingClientRect();
            const after = event.clientY > rect.top + rect.height / 2;
            const dragging = this.sb.dragging;
            const intoSplit = row.classList.contains('drop-into');
            this.sb.drops.clearDropMarkers();
            if (intoSplit) {
              // Dropped onto the tab itself: the two become a split, the target on the left.
              this.actions.dragItem(null);
              this.actions.splitWith(item.id, dragging);
              return;
            }
            if (pane !== undefined && groupIds) {
              const from = groupIds.indexOf(dragging);
              void this.sb.drops.ensureShown(item.id).then(() => {
                if (from !== -1) this.actions.swapPanes(from, pane);
                else if (groupIds.length < MAX_PANES) this.actions.insertPane(pane, dragging, 'auto'); // the row's pane splits along its longer side
                else this.actions.assignPane(pane, dragging);
              });
              return;
            }
            // Within a manually ordered place of the right sidebar: only the order changes.
            if (this.sb.handOrder.orderDropOn(row, after)) return;
            if (!this.sb.drops.joins(place().groupId)) return this.actions.dragItem(null);
            // The tab lands here and takes this place's folder and pinned state (leaving its split if it was in one).
            this.sb.drops.dropHere(item.id, after, place());
          },
          click: (event) => {
            this.sb.kbdKey = item.id;
            // A pointer press (not Enter on the cursor's row, which also arrives as a click).
            if (event.detail > 0) this.sb.cursorLive = false;
            const now = this.store.state.snapshot?.items[item.id];
            if (row.classList.contains('active') && now?.kind === 'web' && now.pinned && now.pinnedUrl && now.url !== now.pinnedUrl) {
              void api.invoke('item:open-url', { input: now.pinnedUrl, itemId: item.id, background: false }).catch(this.actions.report);
              return;
            }
            // A helper (no transcript of its own) opens its lead's conversation at its call, not an empty one.
            const helper = item.kind === 'agent' ? state.tasks.find((one) => one.threadId === item.threadId && one.subagent === true) : undefined;
            const lead = helper ? Object.values(state.snapshot?.items ?? {}).find((one) => one.kind === 'agent' && one.threadId === helper.parent) : undefined;
            if (lead) {
              this.actions.showHelper(lead.id, item.title);
              return;
            }
            // In the right sidebar a project's tab is shown here, whichever space held it.
            if (this.side === 'right') this.actions.showProjectItem(item.id);
            else this.actions.activateItem(item.id);
          },
          dblclick: () => {
            this.editingItem = item.id;
            this.sb.render(this.store.state);
          },
          auxclick: (event) => {
            if (event.button === 1) this.actions.closeItem(item.id);
          },
          mouseenter: () => {
            // (A page's row has no card.)
            if (item.kind !== 'agent' || task === undefined || row.classList.contains('active') || this.sb.dragging) return;
            // The row was redrawn under a resting pointer: its preview is up or pending.
            if (this.sb.preview.previewFor === item.id || this.sb.preview.previewWaits === item.id) return;
            if (this.sb.preview.previewTimer) window.clearTimeout(this.sb.preview.previewTimer);
            this.sb.preview.previewWaits = item.id;
            this.sb.preview.previewTimer = window.setTimeout(() => this.sb.preview.showAgentCard(item.id), 450);
          },
          mouseleave: () => {
            // A row removed for a redraw did not lose the pointer.
            if (!row.isConnected) return;
            if (this.sb.preview.previewTimer) window.clearTimeout(this.sb.preview.previewTimer);
            this.sb.preview.previewTimer = null;
            this.sb.preview.previewWaits = null;
            this.sb.preview.hidePreview();
          },
          contextmenu: (event) => {
            event.preventDefault();
            void api.invoke('item:context-menu', { itemId: item.id, ...this.sb.handOrder.orderMenuOf(row) }).catch(this.actions.report);
          },
        },
      },
      pane !== undefined ? h('span', { class: 'pane-no' }, String(pane + 1)) : null,
      h('span', { class: 'ico' }, (task && ball?.classList.contains('moves') ? this.workMark(ball) : ball) ?? itemIcon(item)),
      this.editingItem === item.id
        ? this.itemRename(item)
        : this.editingLabels === item.id && task
          ? this.labelsField(item, task)
          : (said && said.text !== '') || labels.length > 0
            ? h(
                'span',
                { class: 'item-words' },
                h('span', { class: 'label' }, itemTitle(item)),
                h(
                  'span',
                  { class: 'item-line' },
                  ...(labels.length > 0 ? [h('span', { class: 'item-labels' }, ...labels.map((label) => h('span', { class: 'item-label' }, label)))] : []),
                  // "Done 5 m ago" counts up by itself too.
                  said && said.text !== '' ? h('span', { class: 'item-line-text', ...(said.done !== undefined ? { dataset: { done: String(said.done) } } : {}) }, said.text) : null,
                  // The waiting time is never truncated with the words, and counts up by itself (tickWaits).
                  said && said.since !== null ? h('span', { class: 'item-line-time', dataset: { since: String(said.since) } }, waitedWords(Date.now() - said.since)) : null,
                ),
              )
            : h('span', { class: 'label' }, itemTitle(item)),
      folder ? h('span', { class: 'where' }, h('span', {}, folder)) : null,
      this.editingItem === item.id ? null : this.sentMark(item, state),
      trail,
    );
    return row;
  }

  /** At work in the right sidebar: the row's own mark, left of the name, twinkles in its team's colour (a sub-agent's row too), instead of a second mark at the row's end. */
  private workMark(ball: HTMLElement): HTMLElement {
    // Inside the ball: its disc gives way to the twinkle, and the grains of what runs below it stay beside it.
    const twinkling = twinkleMark('At work');
    const hue = ball.dataset['hue'];
    if (hue !== undefined) twinkling.style.setProperty('--grain-c', `var(--team-${hue})`);
    ball.classList.add('twinkling');
    ball.append(twinkling);
    return ball;
  }

  // ----- inline rename (terminal and board rows) ---------------------------------

  /**
   * A tab row's name as a field. It is part of the row as the list draws it, so it comes back with the typed text after
   * every redraw: the list is redrawn whenever a page loads or a session speaks, and double-clicking a row that is not
   * in front redraws the list by activating it.
   */
  private itemRename(item: Item): HTMLElement {
    const current = item.kind === 'web' ? (item.customTitle ?? '') : item.title;
    const shown = current || itemTitle(item);
    const commit = (typed: string): void => {
      const title = typed.slice(0, TAB_NAME_MAX);
      // Web tabs: an empty name (or the page's own title) clears the custom name.
      if (item.kind === 'web') {
        const next = typed === item.title ? '' : title;
        if (next !== (item.customTitle ?? '')) void api.invoke('item:rename', { itemId: item.id, title: next }).catch(this.actions.report);
      } else if (title !== item.title) void api.invoke('item:rename', { itemId: item.id, title }).catch(this.actions.report);
    };
    // An emptied field: a page's own title again, a terminal called by its programs again.
    const field = this.sb.inlineRename(`item:${item.id}`, shown, commit, () => (this.editingItem = null), 'label', false, item.kind === 'web' || item.kind === 'terminal');
    const input = field.querySelector('input');
    if (input && item.kind === 'web') input.placeholder = item.title;
    return field;
  }

  /**
   * A task saved for later: its agent's figure, grey with the dashed ring of something not started, the first line of
   * its words, and under them its state: waiting for a press (▷ at its end), starting, or why it could not start (▷
   * retries). A press on the row opens the desk with it; its × removes it.
   */
  draftRow(draft: TaskDraft, state: UiState): HTMLElement {
    const title = titleOf(draft.prompt);
    const agent = this.presetName(draft.presetId);
    // Where it starts, as main starts it: the first host that knows the folder; Orca makes no worktree for a chat.
    const host = state.hosts.find((card) => card.enabled && card.roots.includes(draft.folder));
    const where = host && !host.capabilities.worktree ? `in the project, in ${host.name}` : 'in a worktree of its own';
    const failed = (draft.error ?? null) !== null;
    const line = draftLine(draft, agent);
    const classes = ['item', 'draft', 'speaks'];
    if (draft.starting) classes.push('starting');
    if (failed) classes.push('failed');
    const start = (event: Event): void => {
      event.stopPropagation();
      void api.invoke('quick:start', { id: draft.id }).catch(this.actions.report);
    };
    return h(
      'div',
      {
        class: classes.join(' '),
        dataset: { draft: draft.id },
        title: `${draft.prompt.length > 600 ? `${draft.prompt.slice(0, 600)}…` : draft.prompt}\n\n${line}${draft.why ? ` · ${agent} chosen: ${draft.why}` : ''}\nPress to open it on the desk`,
        attrs: { role: 'button', tabindex: '0', 'aria-label': `${title}, kept for later: ${line}. Press to open it on the desk` },
        on: {
          click: (event) => {
            if ((event.target as HTMLElement).closest('button')) return;
            this.actions.openDraft(draft);
          },
          keydown: (event) => {
            if ((event.target as HTMLElement).closest('button')) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              this.actions.openDraft(draft);
            }
          },
        },
      },
      h('span', { class: 'ico' }, agentBall({ level: 'lead', tone: null, state: draft.starting ? 'works' : 'wait', size: 16, mark: 'draft' })),
      h('span', { class: 'item-words' }, h('span', { class: 'label' }, title), h('span', { class: 'item-line' }, h('span', { class: 'item-line-text' }, line))),
      h(
        'span',
        { class: 'trail' },
        draft.starting ? null : h('button', { class: 'iconbtn sm draft-start', type: 'button', title: failed ? `Try again: ${agent} begins ${where}` : `Start it now: ${agent} begins ${where}`, on: { click: start } }, icon('play', 11)),
        h('button', { class: 'iconbtn sm draft-remove', type: 'button', title: 'Take it out: it is not kept any more', on: { click: (event) => { event.stopPropagation(); void api.invoke('draft:remove', { id: draft.id }).catch(this.actions.report); } } }, icon('x', 11)),
      ),
    );
  }

  /** A task's labels edited in its row ("bug, ui"): Return saves, Escape cancels. */
  private labelsField(item: Item, task: { id: string; labels?: string[] }): HTMLElement {
    const commit = (words: string): void => {
      const next = labelsFrom(words);
      if (JSON.stringify(next) !== JSON.stringify(task.labels ?? [])) void api.invoke('task:labels', { taskId: task.id, labels: next }).catch(this.actions.report);
    };
    const field = this.sb.inlineRename(`labels:${item.id}`, (task.labels ?? []).join(', '), commit, () => (this.editingLabels = null), 'label', false, true);
    const input = field.querySelector('input');
    if (input) {
      input.placeholder = 'Labels, with commas: bug, ui';
      input.setAttribute('aria-label', `Labels of ${itemTitle(item)}`);
    }
    return field;
  }

  // ----- agent names for the kept rows ------------------------------------------------------------------------

  /** Loads the presets from main for the kept rows' agent names; retried after half a minute. */
  async loadPresets(): Promise<void> {
    if (performance.now() - this.presetsAt < 30_000 && this.presets.length > 0) return;
    this.presetsAt = performance.now();
    try {
      this.setPresets(await api.invoke('agent:presets'));
    } catch {
      /* main is not ready yet: the names come with the next attempt */
    }
  }

  /** The presets as Settings has them now (app.ts passes them at boot and whenever they change). */
  setPresets(presets: AgentPreset[]): void {
    const facts = (list: AgentPreset[]): string => JSON.stringify(list.map((preset) => [preset.id, preset.name, preset.use ?? '', preset.kind, preset.command]));
    const changed = facts(presets) !== facts(this.presets);
    this.presets = presets;
    this.presetsAt = performance.now();
    if (!changed) return;
    // The kept rows name their agents: redraw with the current names.
    if (this.store.state.drafts.length > 0) this.sb.render(this.store.state);
  }

  private presetName(presetId: string): string {
    return this.presets.find((preset) => preset.id === presetId)?.name ?? 'its agent';
  }

  /**
   * A kept task that became a task (picked up by auto, or started by hand): its row's figure colours in over 320 ms
   * (opacity and filter only). Not for a change a key drove.
   */
  notePickups(state: UiState): void {
    const now = new Map(state.drafts.map((draft) => [draft.id, draft]));
    for (const [id, gone] of this.lastDrafts) {
      if (now.has(id)) continue;
      const task = state.tasks.find((one) => one.root === gone.folder && one.prompt === gone.prompt && Date.now() - one.createdAt < 10_000);
      if (task && !keyboardDriven()) this.picked.set(task.id, performance.now());
    }
    this.lastDrafts = now;
  }
}
