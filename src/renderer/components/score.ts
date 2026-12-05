// The score: the conversations of the project in front as lines through time, in a band above the stage. A turn is a
// bar from the user's words to the agent's last, with its heading above it and what it ran below; a request that
// waits is a bar in the attention colour; quiet hours are folded; what a conversation was before it went back stays on
// its line as outlines. A spot under the pointer or the keyboard shows its card: what it was for, what was done, what
// was counted, and what to do from there (open the conversation at that turn, branch, go back, answer, bring back).
//
// Folded, the band is one row: the project, who is here with the mark of each, and what waits. It opens by itself
// where three or more conversations are in a project and the tab in front is not one of them, and folds inside a
// conversation; a manual choice for either case holds for the project while the window lives.
//
// Everything stays inside the band, the card too: a page below it is a native view that paints over whatever this
// document draws there.

import { BEAD_SAYS, threadCalls, type Bead, type ThreadSummary } from '../../shared/agent.ts';
import type { AgentItem, Item, Space, TabGroup } from '../../shared/ipc.ts';
import { projectOf } from '../../shared/lens.ts';
import { quietWords, scorePlaces, scoreScale, scoreTies, scoreX, tookWords, turnBarClass, turnMatches, type ScoreAside, type ScoreCommit, type ScoreLine, type ScoreScale, type ScoreTurn } from '../../shared/score.ts';
import { noteLine, TEAM_USER, type TeamKind, type TeamNote } from '../../shared/team.ts';

/** What a route says between two names. */
const ROUTE_SAYS: Record<TeamKind, string> = { ask: 'asked', tell: 'said to', report: 'reported to', peer: 'told', user: 'to', resume: '' };
import { api } from '../lib/api.ts';
import { composingKey } from '../lib/composing.ts';
import { clear, h, icon } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { agentBall, ballState, phaseDelay } from '../lib/pixel-ball.ts';
import { hueOfTone, toneOf } from '../lib/team-hue.ts';
import { figureOf } from '../../shared/tasks.ts';
import { covers, type UiState } from '../store.ts';
import { projectMarkOf } from '../lib/project-mark.ts';
import { projectMarkKey } from '../../shared/project-icons.ts';

export interface ScoreDeps {
  /** The band took another height: the stage gives or takes the room, its panes gliding for the pointer. */
  room: (animate: boolean) => void;
  /** Brings a conversation to the front; at a turn, where one is named. */
  open: (threadId: string, turnId: string | null) => void;
  /** The mark of a conversation's row in the sidebar: the same one stands here. */
  bead: (item: AgentItem) => Bead;
  /** A drag is under way: nothing moves under the pointer. */
  busy: () => boolean;
  report: (error: unknown) => void;
  /** A commit was pressed on the score: the threads beside the conversation in front open it too. */
  pickCommit?: (sha: string) => void;
}

const ROW = 38;
const ROWS_IN_SIGHT = 5;
/** The upper part of a row, where its headings stand; what is drawn upright keeps below it. */
const HEAD = 17;
/** Below the last row, a little air (the lines' room is as tall as its rows). */
const LANES_PAD = 8;
/** Pixels a minute, from far to near. */
const PACES = [1.5, 3, 6, 12] as const;
/** Away for this long, and what happened since is marked when the user is back. */
const AWAY_MS = 5 * 60_000;
/** The mark of where the user left stays this long after they are back. */
const LEFT_SHOWN_MS = 30 * 60_000;

interface Place {
  space: Space;
  group: TabGroup & { root: string };
  members: AgentItem[];
  front: Item;
  /** The tab in front is one of the project's conversations. */
  inside: boolean;
}

type Spot =
  | { kind: 'turn'; threadId: string; turn: ScoreTurn; next: ScoreTurn | null }
  | { kind: 'ask'; threadId: string }
  | { kind: 'aside'; threadId: string; aside: ScoreAside; turn: ScoreTurn };

const clock = (time: number): string => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (time: number): string => new Date(time).toLocaleDateString([], { month: 'short', day: 'numeric' });
const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

const EMPTY = (threadId: string, title: string): ScoreLine => ({ threadId, title, cwd: '', createdAt: 0, presetId: '', status: 'idle', turns: [], waitsSince: null, queued: [], unseen: false, asides: [] });

/** The fold's chevron, turned by the band's state (score.css). */
const chevron = (): SVGElement => {
  const svg = icon('chevron', 11);
  svg.classList.add('score-toggle-chev');
  return svg;
};

export class Score {
  private readonly deps: ScoreDeps;
  /** The way into the timeline, at the row's right end and named in words: a clock, "Timeline", and the turning chevron. */
  private readonly toggleBtn: HTMLButtonElement = h('button', { class: 'score-toggle', type: 'button', title: 'Show the timeline', attrs: { 'aria-expanded': 'false' }, on: { click: () => this.toggle() } }, icon('history', 13), h('span', { class: 'score-toggle-word' }, 'Timeline'), chevron());
  /** The project's mark, before its name. */
  private readonly markEl = h('span', { class: 'score-mark', attrs: { 'aria-hidden': 'true' } });
  private readonly projectEl = h('span', { class: 'score-project' });
  private readonly crewEl = h('div', { class: 'score-crew', attrs: { role: 'list' } });
  private readonly nextBtn: HTMLButtonElement = h('button', { class: 'score-next', type: 'button', hidden: true });
  /** The lens: the turns that have to do with a file or a word stand out, the others step back. */
  private readonly findEl: HTMLInputElement = h('input', { class: 'score-find', type: 'text', placeholder: 'A file or a word', spellcheck: false, attrs: { 'aria-label': 'Show the turns that have to do with a file or a word' } });
  private readonly foundEl = h('span', { class: 'score-found', attrs: { 'aria-live': 'polite' } });
  /** The commits of these conversations, beside the lanes (the newest first); each lights the turn that made it. */
  private readonly commitsEl = h('div', { class: 'score-commits', attrs: { role: 'list', 'aria-label': 'Commits of these conversations' } });
  private commits: ScoreCommit[] = [];
  /** Who told whom what (a lead's team, shared/team.ts), drawn between the lanes; off until pressed. */
  private readonly routesBtn = h('button', { class: 'iconbtn sm score-routes', type: 'button', title: 'Show who told whom what', attrs: { 'aria-pressed': 'false' } }, icon('swap', 12));
  private routesOn = false;
  /** What is lit (a turn's key, with its commits); lit again when the band is drawn anew under a resting pointer. */
  private litKey = '';
  /** How many lines the band shows now, and the room a card shown in it asked for beyond them (0: none). */
  private laneCount = 0;
  private cardRoom = 0;
  private routes: TeamNote[] = [];
  private routeLeads: string[] = [];
  private readonly toolsEl = h(
    'div',
    { class: 'score-tools' },
    this.foundEl,
    this.findEl,
    h('button', { class: 'iconbtn sm', type: 'button', title: 'More time in view', on: { click: () => this.zoom(-1) } }, icon('minus', 12)),
    h('button', { class: 'iconbtn sm', type: 'button', title: 'Less time in view', on: { click: () => this.zoom(1) } }, icon('plus', 12)),
    this.routesBtn,
    h('button', { class: 'score-nowbtn', type: 'button', on: { click: () => this.toNow() } }, 'Now'),
  );
  private readonly ticksEl = h('div', { class: 'score-ticks' });
  private readonly namesIn = h('div', { class: 'score-names-in' });
  private readonly canvasEl = h('div', { class: 'score-canvas' });
  private readonly lanesEl = h('div', { class: 'score-lanes', attrs: { role: 'group', 'aria-label': 'Turns through time' } }, this.canvasEl);
  private readonly namesEl = h('div', { class: 'score-names' }, this.namesIn);
  private readonly viewEl = h('div', { class: 'score-view' }, h('div', { class: 'score-rulerw', attrs: { 'aria-hidden': 'true' } }, this.ticksEl), h('div', { class: 'score-main' }, this.namesEl, this.lanesEl, this.commitsEl));
  private readonly cardEl = h('div', { class: 'score-card', id: 'score-card', hidden: true, attrs: { role: 'group', 'aria-label': 'This spot' } });
  readonly el = h('section', { class: 'score folded', hidden: true, attrs: { 'aria-label': 'The score of this project' } }, h('div', { class: 'score-bar' }, this.markEl, this.projectEl, this.crewEl, h('span', { class: 'score-grow' }), this.nextBtn, this.toolsEl, this.toggleBtn), this.viewEl, this.cardEl);

  private state: UiState | null = null;
  private place: Place | null = null;
  private folded = true;
  private height = 0;
  /** Manual fold choices, per project and case ("in": inside one of its conversations; "out": elsewhere). */
  private readonly choices = new Map<string, boolean>();
  private lines: ScoreLine[] = [];
  private linesVersion = 0;
  private routeSeq = 0;
  private asked = '';
  private seq = 0;
  private readTimer = 0;
  private threadsSeen: ThreadSummary[] | null = null;
  private pace = 2;
  private scale: ScoreScale | null = null;
  private barSig = '';
  private viewSig = '';
  private readonly spots = new Map<string, Spot>();
  /** The spots of each line in the order of time, and where each stands: for the arrows. */
  private readonly order = new Map<string, string[]>();
  private readonly centres = new Map<string, number>();
  /** The turns that changed a file another conversation had changed before: whose, and which file. */
  private readonly tied = new Map<string, { path: string; files: number; title: string }>();
  /** The conversations that are branches: what they came from. */
  private readonly branched = new Map<string, string>();
  private cursor: string | null = null;
  private card: string | null = null;
  private cardAsks = false;
  private cardTimer = 0;
  /** The lines follow now until the user scrolls away from it. */
  private stick = true;
  private awayAt: number | null = null;
  private leftAt: number | null = null;
  private backAt = 0;
  private tick = 0;
  private pressed = false;
  private stale = false;

  /** A conversation's ball, as its sidebar row has it, still (the name beside it says the rest). */
  private figure(member: AgentItem, bead: Bead, size: number): HTMLElement {
    const state = this.state;
    const tasks = state?.tasks ?? [];
    const task = tasks.find((one) => one.threadId === member.threadId);
    const { level } = task ? figureOf(task, tasks) : { level: 'lead' as const };
    return agentBall({ level, tone: task && state ? toneOf(state, task) : null, state: ballState(bead), size, key: task?.id ?? member.threadId, mark: bead });
  }

  constructor(deps: ScoreDeps) {
    this.deps = deps;
    this.routesBtn.addEventListener('click', () => this.toggleRoutes());
    // A row drawn anew under the pointer never hears it leave (the band is drawn again whenever an agent speaks): the
    // column and the lanes, which are never drawn anew, put the light out.
    this.commitsEl.addEventListener('mouseleave', () => this.light(''));
    this.lanesEl.addEventListener('mouseleave', () => this.light(''));
    // The room a card asked for is given back once the pointer and the keyboard have left the band (a moment later, so
    // that a card the pointer moves into keeps it).
    this.el.addEventListener('mouseleave', () => window.setTimeout(() => this.letCardRoomGo(), 250));
    this.el.addEventListener('focusout', () => window.setTimeout(() => this.letCardRoomGo(), 0));
    this.nextBtn.addEventListener('click', () => {
      const threadId = this.nextBtn.dataset['thread'];
      if (threadId) this.deps.open(threadId, null);
    });
    this.findEl.addEventListener('input', () => this.applyLens());
    this.findEl.addEventListener('keydown', (event) => {
      if (composingKey(event)) return;
      if (event.key === 'Escape' && this.findEl.value !== '') {
        // With words in it, Escape is the field's: it empties it. Empty, the key belongs to whoever is behind.
        event.preventDefault();
        event.stopPropagation();
        this.findEl.value = '';
        this.applyLens();
      } else if (event.key === 'Enter') {
        // To the first turn that stands out.
        event.preventDefault();
        const first = [...this.canvasEl.querySelectorAll<HTMLElement>('.score-spot:not(.dim):not(.wait)')].sort((a, b) => a.offsetLeft - b.offsetLeft)[0];
        if (!first) return;
        first.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        first.focus({ preventScroll: true });
      }
    });
    this.lanesEl.addEventListener('scroll', () => this.scrolled(), { passive: true });
    // The window, or a drawer beside the stage, gave the lines another width: the scale is laid out for it.
    new ResizeObserver(() => {
      if (this.state && !this.el.hidden && !this.folded) this.render(this.state);
    }).observe(this.lanesEl);
    // A wheel that only turns up and down moves through time where there is nothing to scroll up and down.
    this.lanesEl.addEventListener(
      'wheel',
      (event) => {
        if (this.lanesEl.scrollHeight > this.lanesEl.clientHeight || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
        event.preventDefault();
        this.lanesEl.scrollLeft += event.deltaY;
      },
      { passive: false },
    );
    this.lanesEl.addEventListener('pointerover', (event) => {
      const spot = event.target instanceof Element ? event.target.closest<HTMLElement>('.score-spot') : null;
      if (spot?.dataset['spot']) this.over(spot.dataset['spot']);
    });
    this.lanesEl.addEventListener('pointerout', (event) => {
      const to = event.relatedTarget instanceof Element ? event.relatedTarget : null;
      if (!to?.closest('.score-spot, .score-card')) this.leaveSoon();
    });
    this.cardEl.addEventListener('pointerenter', () => window.clearTimeout(this.cardTimer));
    this.cardEl.addEventListener('pointerleave', () => this.leaveSoon());
    this.lanesEl.addEventListener('focusin', (event) => {
      const spot = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('.score-spot') : null;
      const key = spot?.dataset['spot'];
      if (!key) return;
      this.cursor = key;
      this.rove();
      // The keyboard's card is simply there.
      window.clearTimeout(this.cardTimer);
      if (this.card !== key) this.showCard(key, false);
    });
    this.el.addEventListener('focusout', (event) => {
      const to = event.relatedTarget instanceof Element ? event.relatedTarget : null;
      if (this.card !== null && !to?.closest('.score-spot, .score-card') && !this.cardEl.matches(':hover')) this.hideCard();
    });
    this.lanesEl.addEventListener('click', (event) => {
      const spot = event.target instanceof Element ? event.target.closest<HTMLElement>('.score-spot') : null;
      const found = spot?.dataset['spot'] ? this.spots.get(spot.dataset['spot']) : undefined;
      if (!found) return;
      // A press on a spot is the way to that place of the conversation; what was put aside has no place to go to but its card.
      if (found.kind === 'turn') this.deps.open(found.threadId, found.turn.id);
      else if (found.kind === 'ask') this.deps.open(found.threadId, null);
      else if (spot?.dataset['spot']) this.showCard(spot.dataset['spot'], false);
    });
    this.lanesEl.addEventListener('keydown', (event) => this.key(event));
    // Escape closes the card, and only then is it this component's: with no card up it belongs to whoever is behind.
    this.el.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || this.card === null) return;
      event.preventDefault();
      event.stopPropagation();
      const back = this.cursor ? this.spotEl(this.cursor) : null;
      this.hideCard();
      if (this.cardEl.contains(document.activeElement)) back?.focus({ preventScroll: true });
    });
    // Nothing is drawn anew under a press: the element that was pressed would be gone before the button comes up.
    this.el.addEventListener('pointerdown', () => (this.pressed = true));
    window.addEventListener('pointerup', () => {
      if (!this.pressed) return;
      this.pressed = false;
      if (this.stale && this.state) this.render(this.state);
    });
    // Where the user left: the window lost the keyboard for a while, and what happened since is marked when they are back.
    window.addEventListener('blur', () => (this.awayAt = Date.now()));
    window.addEventListener('focus', () => {
      const away = this.awayAt;
      this.awayAt = null;
      if (away === null || Date.now() - away < AWAY_MS) return;
      this.leftAt = away;
      this.backAt = Date.now();
      if (this.state) this.render(this.state);
    });
  }

  // ----- what it shows --------------------------------------------------------------------------------------------

  private placeOf(state: UiState): Place | null {
    const snap = state.snapshot;
    const space = snap?.spaces.find((one) => one.id === snap.activeSpaceId) ?? snap?.spaces[0] ?? null;
    if (!snap || !space || covers(state.panel)) return null;
    const front = space.activeItemId ? (snap.items[space.activeItemId] ?? null) : null;
    if (!front) return null;
    const groupId = front.kind === 'project' ? front.groupId : projectOf(front, space);
    const group = groupId === null ? undefined : space.groups.find((one) => one.id === groupId);
    if (!group || group.root === null) return null;
    // A host's sub-agent belongs to its lead, not to the project's conversations (T3 keeps it out of every list).
    const subagents = new Set(state.tasks.flatMap((task) => (task.subagent === true && task.threadId ? [task.threadId] : [])));
    const members = space.itemIds.flatMap((itemId) => {
      const item = snap.items[itemId];
      return item?.kind === 'agent' && projectOf(item, space) === group.id && !subagents.has(item.threadId) ? [item] : [];
    });
    if (members.length === 0) return null;
    return { space, group: group as TabGroup & { root: string }, members, front, inside: front.kind === 'agent' && members.some((member) => member.id === front.id) };
  }

  private choiceKey(place: Place): string {
    return `${place.group.id}:${place.inside ? 'in' : 'out'}`;
  }

  /** Follows the window: the project in front, its conversations, how each fares. */
  render(state: UiState): void {
    this.state = state;
    if (this.pressed || this.deps.busy()) {
      this.stale = true;
      return;
    }
    this.stale = false;
    const place = this.placeOf(state);
    const was = this.height;
    const wasFolded = this.folded;
    this.place = place;
    if (!place) {
      if (!this.el.hidden) {
        this.el.hidden = true;
        this.hideCard();
        window.clearInterval(this.tick);
        this.tick = 0;
        this.height = 0;
        this.deps.room(false);
      }
      return;
    }
    // Open by itself where three or more work in a project and the tab in front is none of them; folded inside one.
    this.folded = this.choices.get(this.choiceKey(place)) ?? !(place.members.length >= 3 && !place.inside);
    const animate = !this.el.hidden && !keyboardDriven() && wasFolded !== this.folded;
    this.el.hidden = false;
    this.el.classList.toggle('folded', this.folded);
    this.el.classList.toggle('still', !animate);
    this.el.classList.toggle('glide', animate && !this.folded);
    this.el.setAttribute('aria-label', `The score of ${place.group.name}`);
    this.toggleBtn.title = this.folded ? `Show the timeline of ${place.group.name}: its conversations through time, their turns and commits` : 'Hide the timeline';
    this.toggleBtn.setAttribute('aria-label', this.folded ? 'Show the timeline' : 'Hide the timeline');
    this.toggleBtn.setAttribute('aria-expanded', String(!this.folded));
    if (this.tick === 0) this.tick = window.setInterval(() => this.state && this.render(this.state), 20_000);
    if (this.leftAt !== null && Date.now() - this.backAt > LEFT_SHOWN_MS) this.leftAt = null;
    this.drawBar(place, state);
    if (this.folded) {
      this.hideCard();
    } else {
      // The lines are read when they are shown, when another set of conversations is, and when one of them changed.
      const want = place.members.map((member) => member.threadId).join(' ');
      if (want !== this.asked) this.read();
      else if (state.threads !== this.threadsSeen) this.readSoon();
      this.drawView(place, state);
    }
    this.threadsSeen = state.threads;
    this.laneCount = place.members.length;
    this.height = this.folded ? 38 : 38 + 24 + this.lanesFor(this.laneCount);
    if (this.height !== was) this.deps.room(animate && was !== 0);
  }

  /**
   * The lines' room: as tall as its rows, one to five (more scroll), and no taller, unless a card shown in it wants
   * more: then the band grows for as long as the pointer or the keyboard is in it.
   */
  private lanesFor(count: number): number {
    return Math.max(Math.min(Math.max(count, 1), ROWS_IN_SIGHT) * ROW + LANES_PAD, this.cardRoom);
  }

  /** The band takes the height its rows and its card ask for (the stage gives or takes the room). */
  private refit(): void {
    if (this.folded || this.el.hidden) return;
    const lanes = this.lanesFor(this.laneCount);
    this.lanesEl.style.height = `${lanes}px`;
    this.namesEl.style.height = `${lanes}px`;
    this.canvasEl.style.height = `${Math.max(lanes, this.laneCount * ROW)}px`;
    const height = 38 + 24 + lanes;
    if (height === this.height) return;
    this.height = height;
    this.deps.room(!keyboardDriven());
  }

  private titleOf(member: AgentItem, state: UiState): string {
    return state.threads.find((thread) => thread.id === member.threadId)?.title ?? member.title;
  }

  private drawBar(place: Place, state: UiState): void {
    const now = Date.now();
    const members = place.members.map((member) => ({ member, title: this.titleOf(member, state), bead: this.deps.bead(member), on: member.id === place.front.id }));
    const calls = place.members.map((member) => state.threads.find((thread) => thread.id === member.threadId)).find((thread) => thread !== undefined && thread.waiting > 0 && threadCalls(thread, now));
    const waited = calls?.askAt ? tookWords(now - calls.askAt) : '';
    const sig = JSON.stringify([place.group.name, projectMarkKey(state.projectIcons[place.group.root]), members.map((one) => [one.member.threadId, one.title, one.bead, one.on]), calls ? [calls.id, calls.title, waited] : null]);
    if (sig === this.barSig) return;
    this.barSig = sig;
    this.markEl.replaceChildren(projectMarkOf(state.projectIcons, place.group.root, 14));
    this.projectEl.textContent = place.group.name;
    this.projectEl.title = place.group.name;
    clear(this.crewEl);
    for (const one of members) {
      this.crewEl.appendChild(
        h(
          'button',
          { class: `score-mem${one.on ? ' on' : ''}`, type: 'button', title: `${one.title} · ${BEAD_SAYS[one.bead]}`, dataset: { thread: one.member.threadId }, attrs: { role: 'listitem', 'aria-label': `${one.title}: ${BEAD_SAYS[one.bead]}` }, on: { click: () => this.deps.open(one.member.threadId, null) } },
          this.figure(one.member, one.bead, 15),
          h('span', { class: 't' }, one.title),
        ),
      );
    }
    this.nextBtn.hidden = calls === undefined;
    clear(this.nextBtn);
    if (calls) {
      this.nextBtn.dataset['thread'] = calls.id;
      this.nextBtn.title = `${calls.title} waits for you`;
      this.nextBtn.append(h('span', { class: 'bead waits', attrs: { 'aria-hidden': 'true' } }), h('span', { class: 't' }, calls.title), h('span', { class: 'w' }, waited === '' ? 'asks' : `asks · ${waited}`));
    }
  }

  // ----- the lines --------------------------------------------------------------------------------------------------

  /** Something of a conversation changed beside the conversation itself (a summary was written, something was put aside). */
  refresh(threadId: string): void {
    if (this.place?.members.some((member) => member.threadId === threadId) && !this.folded) this.read();
  }

  private readSoon(): void {
    window.clearTimeout(this.readTimer);
    this.readTimer = window.setTimeout(() => this.read(), 120);
  }

  private read(): void {
    window.clearTimeout(this.readTimer);
    const place = this.place;
    if (!place) return;
    const threadIds = place.members.map((member) => member.threadId);
    this.asked = threadIds.join(' ');
    // Only the newest answer counts: an older one that comes later is of a set that is not shown any more.
    const seq = (this.seq += 1);
    api.invoke('score:lines', { threadIds }).then(
      (lines) => {
        if (seq !== this.seq) return;
        this.lines = lines;
        this.linesVersion += 1;
        if (this.state) this.render(this.state);
      },
      (error: unknown) => this.deps.report(error),
    );
    // Their commits, read with them (a commit is made in a turn: it is read again when the lines are).
    api.invoke('score:commits', { threadIds }).then(
      (commits) => {
        if (seq !== this.seq) return;
        this.commits = commits;
        this.linesVersion += 1;
        if (this.state) this.render(this.state);
      },
      () => undefined,
    );
    if (this.routesOn) this.readRoutes();
  }

  private drawView(place: Place, state: UiState): void {
    const now = Date.now();
    const pace = PACES[this.pace] ?? 6;
    const titles = place.members.map((member) => this.titleOf(member, state));
    const beads = place.members.map((member) => this.deps.bead(member));
    // The room the lines are shown in: a young project's scale is narrower and stands at its left (shared/score.ts scoreScale).
    const room = this.lanesEl.clientWidth;
    const sig = JSON.stringify([this.linesVersion, Math.floor(now / 20_000), pace, room, place.front.id, this.leftAt, place.members.map((member) => member.threadId), titles, beads]);
    if (sig === this.viewSig) return;
    this.viewSig = sig;
    const focused = document.activeElement instanceof HTMLElement && this.lanesEl.contains(document.activeElement) ? (document.activeElement.dataset['spot'] ?? null) : null;
    const lines = place.members.map((member, index) => this.lines.find((line) => line.threadId === member.threadId) ?? EMPTY(member.threadId, titles[index] ?? member.title));
    const scale = scoreScale(lines, now, pace);
    this.scale = scale;
    const x = (time: number): number => Math.round(scoreX(scale, time));
    const nowX = x(now);
    const lanes = this.lanesFor(lines.length);
    this.lanesEl.style.height = `${lanes}px`;
    this.namesEl.style.height = `${lanes}px`;
    this.canvasEl.style.width = `${scale.width}px`;
    this.canvasEl.style.height = `${Math.max(lanes, lines.length * ROW)}px`;
    this.ticksEl.style.width = `${scale.width}px`;

    // The names, each with the mark its row in the sidebar has.
    clear(this.namesIn);
    place.members.forEach((member, index) => {
      const bead = beads[index] ?? 'quiet';
      const title = titles[index] ?? member.title;
      this.namesIn.appendChild(
        h(
          'button',
          { class: `score-nrow${member.id === place.front.id ? ' on' : ''}`, type: 'button', title, dataset: { thread: member.threadId }, attrs: { 'aria-label': `${title}: ${BEAD_SAYS[bead]}` }, on: { click: () => this.deps.open(member.threadId, null) } },
          this.figure(member, bead, 16),
          h('span', { class: 't' }, title),
        ),
      );
    });

    // The hours: a quiet stretch says how long it was; inside a stretch the clock, at a step that fits the pace.
    clear(this.ticksEl);
    const step = (pace >= 12 ? 5 : pace >= 6 ? 10 : pace >= 3 ? 30 : 60) * 60_000;
    // Always shown: now, and where the user left. The hours and the quiet stretches keep clear of both.
    // The "left" chip stands after its line, or before it when now is too near for both to be read.
    const leftX = this.leftAt === null ? null : x(this.leftAt);
    const leftBefore = leftX !== null && nowX - leftX < 84;
    const taken: number[] = leftX === null ? [nowX] : [nowX, leftBefore ? leftX - 32 : leftX + 32];
    const quiet: number[] = [];
    // The words of a quiet stretch are longer than a clock's: an hour keeps further from them.
    const free = (at: number): boolean => taken.every((other) => Math.abs(other - at) >= 64) && quiet.every((other) => Math.abs(other - at) >= 92);
    scale.spans.forEach((span, index) => {
      if (index === 0) return;
      const at = span.x - scale.fold / 2;
      // Where two folds, or a fold and now, stand close (a far view), the fold's mark alone says it.
      if (taken.some((other) => Math.abs(other - at) < 84) || quiet.some((other) => Math.abs(other - at) < 100)) return;
      this.ticksEl.appendChild(h('span', { class: 'quiet', style: { left: `${at}px` } }, quietWords(span.quietBefore)));
      quiet.push(at);
    });
    let said: number | null = null;
    for (const span of scale.spans) {
      for (let time = Math.ceil(span.from / step) * step; time <= span.to; time += step) {
        const at = x(time);
        // An hour at the very start would stand half under the names' edge.
        if (at < 34 || !free(at)) continue;
        // The day is said where it changes, and at the first hour of a score that begins on another day.
        const dated = said === null ? !sameDay(time, now) : !sameDay(time, said);
        this.ticksEl.appendChild(h('span', { style: { left: `${at}px` } }, dated ? `${day(time)} ${clock(time)}` : clock(time)));
        taken.push(at);
        said = time;
      }
    }
    this.ticksEl.appendChild(h('span', { class: 'now', style: { left: `${nowX}px` } }, 'now'));
    if (leftX !== null) this.ticksEl.appendChild(h('span', { class: `left${leftBefore ? ' before' : ''}`, style: { left: `${leftBefore ? leftX - 4 : leftX + 4}px` } }, 'you left'));

    // The ground of the lines: the folds, what is to come, now, where the user left.
    clear(this.canvasEl);
    this.spots.clear();
    this.order.clear();
    this.centres.clear();
    scale.spans.forEach((span, index) => {
      if (index > 0) this.canvasEl.appendChild(h('div', { class: 'score-fold', style: { left: `${span.x - scale.fold}px`, width: `${scale.fold}px` } }));
    });
    this.canvasEl.appendChild(h('div', { class: 'score-ahead', style: { left: `${nowX}px`, width: `${Math.max(0, scale.width - nowX)}px` } }));
    // A mark that stands upright over rows `from` to `to` is drawn in each row's lower part only. The upper part belongs
    // to the headings: a line of ink through a word reads as part of the word. `ends`: it begins and ends at the two
    // rows' bars (a tie, a branch) and not at their edges.
    const rowsDrawn = Math.max(lines.length, Math.ceil(lanes / ROW));
    const upright = (cls: string, left: number, from: number, to: number, ends: boolean, mark = ''): void => {
      for (let at = from; at <= to; at += 1) {
        const top = at * ROW + (ends && at === from ? ROW / 2 : HEAD);
        const bottom = at * ROW + (ends && at === to ? ROW / 2 : ROW);
        if (bottom > top) this.canvasEl.appendChild(h('div', { class: cls, style: { left: `${left}px`, top: `${top}px`, height: `${bottom - top}px` }, ...(mark === '' ? {} : { dataset: { mark } }) }));
      }
    };
    if (this.leftAt !== null) upright('score-leftline', x(this.leftAt), 0, rowsDrawn - 1, false);

    const headings: Array<Array<{ el: HTMLElement; left: number; last: boolean }>> = [];
    lines.forEach((line, index) => {
      const member = place.members[index];
      // Its colour: its lead's mark while that is held (at work, and twenty minutes after), on the running turn and those
      // that ended in the last twenty minutes; every other bar in the ink. A child's is paler.
      const lineTask = state.tasks.find((one) => one.threadId === line.threadId);
      const tone = lineTask ? toneOf(state, lineTask) : null;
      const lineLevel = lineTask ? figureOf(lineTask, state.tasks).level : 'lead';
      const row = h('div', { class: `score-lrow${member?.id === place.front.id ? ' on' : ''}${tone !== null ? ` toned${lineLevel === 'child' ? ' kid' : ''}` : ''}`, style: { top: `${index * ROW}px` }, dataset: { thread: line.threadId } });
      if (tone !== null) row.style.setProperty('--sc-c', `var(--team-${String(hueOfTone(tone))})`);
      const keys: string[] = [];
      /** The line's headings in the order of time; `last`: one that stands for now, and may move left to be read whole. */
      const labs: Array<{ el: HTMLElement; left: number; last: boolean }> = [];
      headings.push(labs);
      const spot = (key: string, what: Spot, from: number, to: number, cls: string, label: string): void => {
        const left = Math.min(from, to);
        const width = Math.max(6, to - from);
        this.spots.set(key, what);
        this.centres.set(key, left + width / 2);
        keys.push(key);
        // The turn that runs carries the sweep of its row in the sidebar, on the same clock (its task's key).
        const sweep = tone !== null && /\brunning\b/.test(cls) ? h('span', { class: 'score-sweep', attrs: { 'aria-hidden': 'true' } }) : null;
        sweep?.style.setProperty('--pb-ph', phaseDelay(lineTask?.id ?? line.threadId));
        row.appendChild(h('button', { class: `score-spot ${cls}`, type: 'button', tabIndex: -1, style: { left: `${left}px`, width: `${width}px` }, dataset: { spot: key }, attrs: { 'aria-label': label, 'aria-describedby': 'score-card' } }, sweep));
      };
      const first = line.asides.flatMap((aside) => aside.turns).concat(line.turns).reduce<number | null>((least, turn) => (least === null || turn.startedAt < least ? turn.startedAt : least), null);
      if (first !== null) row.appendChild(h('div', { class: 'score-idle', style: { left: `${x(first)}px`, width: `${Math.max(0, nowX - x(first))}px` } }));
      // Every bar of the line in the order of time: the turns, and as outlines the ones that were put aside (what it was
      // before it went back). None lies over another (shared/score.ts scorePlaces): two turns a few seconds apart would
      // stand on the same pixels, and the one beneath could not be reached.
      const bars: Array<{ key: string; what: Spot; from: number; to: number; cls: string; label: string; turn: ScoreTurn; heading: string }> = [];
      for (const aside of line.asides) {
        for (const turn of aside.turns) {
          bars.push({ key: `a:${line.threadId}:${aside.id}:${turn.id}`, what: { kind: 'aside', threadId: line.threadId, aside, turn }, from: x(turn.startedAt), to: x(turn.endedAt ?? aside.at), cls: 'aside', label: `Put aside: ${turn.note?.title || turn.title || 'a turn'}`, turn, heading: '' });
        }
      }
      line.turns.forEach((turn, at) => {
        const title = turn.note?.title || turn.title;
        const how = turn.status === 'running' ? 'at work' : turn.status === 'completed' ? 'done' : turn.status === 'failed' ? 'failed' : 'stopped';
        bars.push({ key: `t:${line.threadId}:${turn.id}`, what: { kind: 'turn', threadId: line.threadId, turn, next: line.turns[at + 1] ?? null }, from: x(turn.startedAt), to: turn.endedAt === null ? nowX : x(turn.endedAt), cls: turnBarClass(turn, now), label: `${title || 'A turn'}: ${how}, ${tookWords((turn.endedAt ?? now) - turn.startedAt)}`, turn, heading: title });
      });
      bars.sort((a, b) => a.from - b.from);
      const stands = scorePlaces(bars);
      bars.forEach((bar, at) => {
        const stand = stands[at];
        if (!stand) return;
        const from = stand.left;
        const to = stand.left + stand.width;
        spot(bar.key, bar.what, from, to, bar.cls, bar.label);
        if (bar.what.kind === 'turn') {
          // Its heading stands over it as far as the next bar lets it.
          const after = stands[at + 1];
          const room = (after ? after.left : scale.width) - from - 8;
          if (bar.heading !== '' && room >= 30) {
            const lab = h('span', { class: 'score-lab', style: { left: `${from}px`, maxWidth: `${room}px` }, dataset: { of: bar.key } }, bar.heading);
            labs.push({ el: lab, left: from, last: bar.what.next === null });
            row.appendChild(lab);
          } else if (bar.heading !== '' && bar.what.next === null) {
            // The newest turn has no room after it: its heading is placed once its width is known (below).
            const lab = h('span', { class: 'score-lab', style: { left: `${from}px`, maxWidth: '0px' }, dataset: { of: bar.key } }, bar.heading);
            labs.push({ el: lab, left: from, last: true });
            row.appendChild(lab);
          }
        }
        for (const run of bar.turn.runs) {
          row.appendChild(h('span', { class: `score-run ${run.ok ? 'ok' : 'bad'}`, style: { left: `${Math.max(from + 3, Math.min(Math.max(from + 3, to - 3), x(run.at)))}px` }, dataset: { of: bar.key } }));
        }
      });
      // Its usage limit is reached: until when, said where the line stands now (the heading that never gives way).
      const limited = state.threads.find((thread) => thread.id === line.threadId)?.limited ?? null;
      if (limited !== null && limited > now) {
        const lab = h('span', { class: 'score-lab limit', style: { left: `${nowX}px`, maxWidth: '0px' } }, `Usage limit until ${sameDay(limited, now) ? clock(limited) : `${day(limited)} ${clock(limited)}`}`);
        labs.push({ el: lab, left: nowX, last: true });
        row.appendChild(lab);
      }
      const lastEnd = line.turns.at(-1)?.endedAt ?? null;
      // It said something that was not looked at: a dot in the colour that calls, where its last turn ended.
      if (line.unseen && lastEnd !== null) row.appendChild(h('span', { class: 'score-unseen', style: { left: `${x(lastEnd) + 7}px` } }));
      if (line.waitsSince !== null) spot(`q:${line.threadId}`, { kind: 'ask', threadId: line.threadId }, Math.min(x(line.waitsSince), nowX - 8), nowX, 'wait', `${line.title} asks, ${tookWords(now - line.waitsSince)}`);
      // What waits behind the turn that runs stands on the side of what is to come.
      line.queued.slice(0, 3).forEach((_text, at) => row.appendChild(h('span', { class: 'score-queued', style: { left: `${nowX + 8 + at * 28}px` } })));
      // Where this conversation committed: a diamond on its line, lit with the commit's row beside the lanes.
      for (const commit of this.commits) {
        if (commit.threadId !== line.threadId) continue;
        row.appendChild(h('span', { class: 'score-commit', style: { left: `${x(commit.at)}px` }, dataset: { of: commit.turnId ? `t:${line.threadId}:${commit.turnId}` : '', sha: commit.sha }, attrs: { 'aria-hidden': 'true' } }));
      }
      keys.sort((a, b) => (this.centres.get(a) ?? 0) - (this.centres.get(b) ?? 0));
      this.order.set(line.threadId, keys);
      this.canvasEl.appendChild(row);
    });
    // Two conversations changed the same file: a dotted line from the turn that did so first to the one that did after.
    this.tied.clear();
    const rowOf = new Map(lines.map((line, index) => [line.threadId, index]));
    for (const tie of scoreTies(lines)) {
      const from = rowOf.get(tie.from.threadId);
      const to = rowOf.get(tie.to.threadId);
      const turn = lines[to ?? -1]?.turns.find((one) => one.id === tie.to.turnId);
      if (from === undefined || to === undefined || !turn) continue;
      upright('score-tie', x(turn.startedAt) - 4, Math.min(from, to), Math.max(from, to), true, `${tie.from.threadId}:${tie.from.turnId}>${tie.to.threadId}:${tie.to.turnId}`);
      const key = `t:${tie.to.threadId}:${tie.to.turnId}`;
      if (!this.tied.has(key)) this.tied.set(key, { path: tie.path, files: tie.files, title: lines[from]?.title ?? '' });
    }
    // The commits beside the lanes, the newest first: whose (its agent's figure, or a ring for the user's own or one the
    // score cannot name), its subject, its id and how long ago. Over one, its turn lights up; a press opens it there.
    clear(this.commitsEl);
    this.el.classList.toggle('has-commits', this.commits.length > 0);
    for (const commit of this.commits) {
      const key = commit.threadId && commit.turnId ? `t:${commit.threadId}:${commit.turnId}` : '';
      const task = commit.threadId ? state.tasks.find((one) => one.threadId === commit.threadId) : undefined;
      const fig = task ? figureOf(task, state.tasks) : null;
      const whose = task ? `by “${task.title}”` : 'by you, or by none the score can name';
      this.commitsEl.appendChild(
        h(
          'button',
          {
            class: 'score-crow',
            type: 'button',
            title: `${commit.subject}\n${commit.sha.slice(0, 7)} · ${whose}`,
            dataset: { of: key, sha: commit.sha, figs: 'still' },
            attrs: { role: 'listitem' },
            on: {
              mouseenter: () => this.light(key),
              mouseleave: () => this.light(''),
              focus: () => this.light(key),
              blur: () => this.light(''),
              click: () => {
                this.deps.pickCommit?.(commit.sha);
                if (commit.threadId) this.deps.open(commit.threadId, commit.turnId);
              },
            },
          },
          fig && task ? agentBall({ level: fig.level, tone: null, state: 'still', size: 13, key: task.id }) : h('span', { class: 'score-commit-you', attrs: { 'aria-hidden': 'true' } }),
          h('span', { class: 't' }, commit.subject),
          h('span', { class: 'w' }, `${commit.sha.slice(0, 7)} · ${tookWords(Math.max(0, now - commit.at))}`),
        ),
      );
    }
    // What was lit before this drawing is lit again on the new elements.
    if (this.litKey !== '') this.light(this.litKey);
    // A branch: a line from the conversation it came from, where it began.
    this.branched.clear();
    place.members.forEach((member, index) => {
      const parent = member.of ? rowOf.get(member.of) : undefined;
      const line = lines[index];
      if (parent === undefined || !line || parent === index) return;
      const began = line.turns[0]?.startedAt ?? line.createdAt;
      this.branched.set(line.threadId, lines[parent]?.title ?? '');
      if (began > 0) upright('score-link', x(began) - 4, Math.min(parent, index), Math.max(parent, index), true);
    });
    // Who told whom what (shown on a press): a lead's ask and its words after it, a child's report, a teammate's message,
    // the user's word in the team's chat; a line between the two lanes at its time, a dot on the lane that was told.
    if (this.routesOn) {
      const nameOf = (threadId: string): string => (threadId === TEAM_USER ? 'You' : (lines[rowOf.get(threadId) ?? -1]?.title ?? 'a conversation not on the score'));
      for (const note of this.routes) {
        if (note.kind === 'resume') continue;
        const at = x(note.at);
        const from = note.from === TEAM_USER ? undefined : rowOf.get(note.from);
        for (const target of note.to) {
          const to = rowOf.get(target);
          if (to === undefined) continue;
          const says = `${nameOf(note.from)} ${ROUTE_SAYS[note.kind]} ${nameOf(target)}: ${noteLine(note.text, 140)}`;
          if (from !== undefined && from !== to) upright(`score-route k-${note.kind}`, at, Math.min(from, to), Math.max(from, to), true);
          this.canvasEl.appendChild(h('span', { class: `score-route-end k-${note.kind}`, title: says, style: { left: `${at}px`, top: `${to * ROW + ROW / 2}px` }, dataset: { note: note.id }, attrs: { role: 'img', 'aria-label': says } }));
        }
      }
    }
    upright('score-nowline', nowX, 0, rowsDrawn - 1, false);
    // The heading at the end of a line says what goes on now (its newest turn's heading, a usage limit). It ends before
    // the line of now (that line and the hatching of the future would run through its words), so it moves left as far as
    // it must, and what stands before it gives way. Runs from the end of each line backwards; a measured width is rounded
    // down, so two pixels are added.
    for (const labs of headings) {
      let edge = nowX - 6;
      for (let at = labs.length - 1; at >= 0; at -= 1) {
        const lab = labs[at];
        if (!lab) continue;
        const need = lab.el.scrollWidth + 2;
        let left = lab.left;
        // It keeps clear of the start of the heading before it, unless that one stands for now as well and can move itself.
        const before = labs[at - 1];
        if (lab.last && left + need > edge) left = Math.max(before && !before.last ? before.left + 24 : 0, edge - need);
        const room = Math.max(0, Math.min(lab.last ? need : Number.parseFloat(lab.el.style.maxWidth) || 0, edge - left));
        lab.el.style.left = `${left}px`;
        // A stub of a few letters says nothing: such a heading is left out.
        lab.el.style.maxWidth = `${room < 24 ? 0 : room}px`;
        edge = Math.min(edge, left - 10);
      }
    }
    // The keyboard's place: where it was, or the newest turn of the conversation in front (of the first that has one).
    if (this.cursor === null || !this.spots.has(this.cursor)) {
      const front = place.members.find((member) => member.id === place.front.id)?.threadId;
      const ordered = [front, ...lines.map((line) => line.threadId)].flatMap((threadId) => (threadId ? [this.order.get(threadId) ?? []] : []));
      this.cursor = ordered.find((list) => list.length > 0)?.at(-1) ?? null;
    }
    this.rove();
    if (this.stick) this.lanesEl.scrollLeft = this.lanesEl.scrollWidth;
    this.scrolled();
    this.applyLens();
    if (focused !== null) (this.spotEl(focused) ?? this.spotEl(this.cursor ?? ''))?.focus({ preventScroll: true });
    // The card of a spot that is drawn again stays with it; one whose spot is gone goes.
    if (this.card !== null) {
      if (this.spots.has(this.card)) this.showCard(this.card, false);
      else this.hideCard();
    }
  }

  private spotEl(key: string): HTMLElement | null {
    for (const el of this.canvasEl.querySelectorAll<HTMLElement>('.score-spot')) if (el.dataset['spot'] === key) return el;
    return null;
  }

  /** One spot takes the Tab key: the others are reached from it with the arrows. */
  private rove(): void {
    for (const el of this.canvasEl.querySelectorAll<HTMLElement>('.score-spot')) el.tabIndex = el.dataset['spot'] === this.cursor ? 0 : -1;
  }

  private scrolled(): void {
    const { scrollLeft, scrollTop, scrollWidth, clientWidth } = this.lanesEl;
    this.ticksEl.style.transform = `translateX(${-scrollLeft}px)`;
    this.namesIn.style.transform = `translateY(${-scrollTop}px)`;
    this.stick = scrollLeft >= scrollWidth - clientWidth - 24;
    // A card stands beside its spot: it follows when the lines move under it.
    if (this.card !== null) this.placeCard();
  }

  private toNow(): void {
    this.stick = true;
    this.lanesEl.scrollLeft = this.lanesEl.scrollWidth;
  }

  private zoom(by: number): void {
    const next = Math.max(0, Math.min(PACES.length - 1, this.pace + by));
    if (next === this.pace || !this.state) return;
    // The same part of time stays in view: as far along the whole as it was.
    const span = this.lanesEl.scrollWidth - this.lanesEl.clientWidth;
    const along = span > 0 ? this.lanesEl.scrollLeft / span : 1;
    this.pace = next;
    this.render(this.state);
    if (!this.stick) this.lanesEl.scrollLeft = along * Math.max(0, this.lanesEl.scrollWidth - this.lanesEl.clientWidth);
  }

  // ----- the lens ---------------------------------------------------------------------------------------------------

  /** The turns that have to do with what is looked for stay as they are; the others, with their headings and marks, step back. */
  private applyLens(): void {
    const needle = this.findEl.value.trim();
    let found = 0;
    const dim = new Set<string>();
    for (const [key, spot] of this.spots) {
      if (spot.kind === 'ask') continue;
      if (turnMatches(spot.turn, needle)) found += spot.kind === 'turn' ? 1 : 0;
      else dim.add(key);
    }
    for (const el of this.canvasEl.querySelectorAll<HTMLElement>('[data-spot], [data-of]')) el.classList.toggle('dim', dim.has(el.dataset['spot'] ?? el.dataset['of'] ?? ''));
    this.foundEl.textContent = needle === '' ? '' : `${found} ${found === 1 ? 'turn' : 'turns'}`;
  }

  // ----- the keyboard -----------------------------------------------------------------------------------------------

  private key(event: KeyboardEvent): void {
    const at = document.activeElement instanceof HTMLElement ? (document.activeElement.dataset['spot'] ?? null) : null;
    const spot = at ? this.spots.get(at) : undefined;
    if (!at || !spot) return;
    const line = this.order.get(spot.threadId) ?? [];
    const index = line.indexOf(at);
    let to: string | undefined;
    if (event.key === 'ArrowLeft') to = line[index - 1];
    else if (event.key === 'ArrowRight') to = line[index + 1];
    else if (event.key === 'Home') to = line[0];
    else if (event.key === 'End') to = line.at(-1);
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      // The line above or below, at the spot nearest in time.
      const threads = [...this.order.keys()];
      const here = this.centres.get(at) ?? 0;
      for (let row = threads.indexOf(spot.threadId) + (event.key === 'ArrowUp' ? -1 : 1); row >= 0 && row < threads.length && to === undefined; row += event.key === 'ArrowUp' ? -1 : 1) {
        const other = this.order.get(threads[row] ?? '') ?? [];
        to = [...other].sort((a, b) => Math.abs((this.centres.get(a) ?? 0) - here) - Math.abs((this.centres.get(b) ?? 0) - here))[0];
      }
    } else return;
    event.preventDefault();
    if (to === undefined || to === at) return;
    const el = this.spotEl(to);
    if (!el) return;
    this.cursor = to;
    // Keyboard changes never glide: the spot is in view at once.
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    el.focus({ preventScroll: true });
  }

  // ----- the card ---------------------------------------------------------------------------------------------------

  private over(key: string): void {
    window.clearTimeout(this.cardTimer);
    this.light(key);
    if (this.card === key) return;
    // A card that is up gives way to another spot's only when the pointer stays there: on its way to the card it crosses others.
    this.cardTimer = window.setTimeout(() => this.showCard(key, true), this.card === null ? 70 : 160);
  }

  private leaveSoon(): void {
    window.clearTimeout(this.cardTimer);
    this.light('');
    this.cardTimer = window.setTimeout(() => {
      if (this.cardEl.contains(document.activeElement)) return;
      // The keyboard is on a spot: its card comes back when the pointer has gone.
      const focused = document.activeElement instanceof HTMLElement && this.lanesEl.contains(document.activeElement) ? (document.activeElement.dataset['spot'] ?? null) : null;
      if (focused === null) this.hideCard();
      else if (focused !== this.card) this.showCard(focused, false);
    }, 260);
  }

  /**
   * A commit chosen beside a conversation (its team's threads): its turn lit and its row marked, and the band brought to
   * its time, gliding for the pointer and at once for a key. Null puts the light out.
   */
  showCommit(pick: { sha: string; at: number; threadId: string | null; turnId: string | null } | null, animate: boolean): void {
    for (const el of this.el.querySelectorAll<HTMLElement>('.score-crow.sel')) el.classList.remove('sel');
    if (pick === null) {
      this.light('');
      return;
    }
    this.light(pick.threadId && pick.turnId ? `t:${pick.threadId}:${pick.turnId}` : '');
    this.el.querySelector<HTMLElement>(`.score-crow[data-sha="${CSS.escape(pick.sha)}"]`)?.classList.add('sel');
    if (!this.scale) return;
    this.stick = false;
    const left = Math.max(0, scoreX(this.scale, pick.at) - this.lanesEl.clientWidth * 0.6);
    this.lanesEl.scrollTo({ left, behavior: animate && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' });
  }

  /** Resting on a commit beside a conversation lights its turn here; null puts it out. */
  peekCommit(pick: { threadId: string | null; turnId: string | null } | null): void {
    this.light(pick?.threadId && pick.turnId ? `t:${pick.threadId}:${pick.turnId}` : '');
  }

  /** Lights a turn and its commits together (a commit's row, a turn's spot), and dims the other turns; '' lights none. */
  private light(key: string): void {
    this.litKey = key;
    this.canvasEl.classList.toggle('linking', key !== '');
    for (const el of this.el.querySelectorAll<HTMLElement>('.score-spot.lit, .score-commit.lit, .score-crow.lit')) el.classList.remove('lit');
    if (key === '') return;
    this.spotEl(key)?.classList.add('lit');
    for (const el of this.el.querySelectorAll<HTMLElement>(`.score-commit[data-of="${CSS.escape(key)}"], .score-crow[data-of="${CSS.escape(key)}"]`)) el.classList.add('lit');
  }

  /** The leads of the conversations on the score: whose teams' notes are its routes. */
  private leadsOf(place: Place, state: UiState): string[] {
    const leads = new Set<string>();
    for (const member of place.members) {
      let at = member.threadId;
      for (let step = 0; step < 8; step += 1) {
        const task = state.tasks.find((one) => one.threadId === at);
        const up = task ? (task.parent ?? task.askedBy ?? null) : null;
        if (up === null) break;
        at = up;
      }
      leads.add(at);
    }
    return [...leads];
  }

  private toggleRoutes(): void {
    this.routesOn = !this.routesOn;
    this.routesBtn.setAttribute('aria-pressed', String(this.routesOn));
    this.routesBtn.title = this.routesOn ? 'Hide who told whom what' : 'Show who told whom what';
    if (this.routesOn) this.readRoutes();
    else {
      this.routes = [];
      this.linesVersion += 1;
      if (this.state) this.render(this.state);
    }
  }

  /** A team's record changed: the routes are read again where they are shown and that team is on the score. */
  teamChanged(lead: string): void {
    if (this.routesOn && this.routeLeads.includes(lead)) this.readRoutes();
  }

  private readRoutes(): void {
    const place = this.place;
    const state = this.state;
    if (!place || !state) return;
    const leads = this.leadsOf(place, state);
    this.routeLeads = leads;
    const seq = (this.routeSeq += 1);
    void Promise.all(leads.map((lead) => api.invoke('team:log', { lead }).then((view) => view.notes, () => [] as TeamNote[]))).then((all) => {
      if (seq !== this.routeSeq || !this.routesOn) return;
      this.routes = all.flat();
      this.linesVersion += 1;
      if (this.state) this.render(this.state);
    });
  }

  private hideCard(): void {
    window.clearTimeout(this.cardTimer);
    if (this.card === null) return;
    this.spotEl(this.card)?.classList.remove('at');
    this.card = null;
    this.cardAsks = false;
    this.cardEl.hidden = true;
    clear(this.cardEl);
  }

  private showCard(key: string, glide: boolean): void {
    const spot = this.spots.get(key);
    const el = this.spotEl(key);
    if (!spot || !el || !this.state) return;
    if (this.card !== key) {
      if (this.card !== null) this.spotEl(this.card)?.classList.remove('at');
      this.cardAsks = false;
    }
    // Drawn again while the keyboard is in it (an answer came, a minute passed): the same button has it afterwards.
    const held = this.cardEl.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset['act'] : undefined;
    this.card = key;
    el.classList.add('at');
    clear(this.cardEl);
    this.cardEl.append(...(spot.kind === 'turn' ? this.turnCard(key, spot) : spot.kind === 'ask' ? this.askCard(spot, this.state) : this.asideCard(spot)));
    this.cardEl.hidden = false;
    this.cardEl.classList.remove('glide');
    if (glide && !keyboardDriven()) {
      void this.cardEl.offsetWidth;
      this.cardEl.classList.add('glide');
    }
    this.placeCard();
    if (held) this.cardEl.querySelector<HTMLElement>(`[data-act="${held}"]`)?.focus({ preventScroll: true });
  }

  /** Beside its spot, on the side with more room, and inside the band from top to bottom. */
  private placeCard(): void {
    const el = this.card ? this.spotEl(this.card) : null;
    if (!el) return;
    const band = this.el.getBoundingClientRect();
    const lanes = this.lanesEl.getBoundingClientRect();
    const spot = el.getBoundingClientRect();
    const width = Math.min(316, band.width - 16);
    // The part of the spot that is in sight.
    const from = Math.max(spot.left, lanes.left);
    const to = Math.max(from, Math.min(spot.right, lanes.right));
    const right = to + 10 - band.left;
    const left = from - 10 - width - band.left;
    const fits = (at: number): boolean => at >= 8 && at + width <= band.width - 8;
    const at = fits(right) ? right : fits(left) ? left : band.right - to > from - band.left ? band.width - width - 8 : 8;
    this.cardEl.style.left = `${Math.round(at)}px`;
    this.cardEl.style.top = '40px';
    this.cardEl.style.width = `${width}px`;
    // The card stands inside the band (under it a page may lie): where the rows are fewer than the card is tall, the
    // band grows for it, and keeps that height until the pointer and the keyboard have left it (no jump between spots).
    const want = this.cardEl.scrollHeight + 40 + 6 - (38 + 24);
    if (want > this.lanesFor(this.laneCount)) {
      this.cardRoom = Math.min(want, ROWS_IN_SIGHT * ROW + LANES_PAD + 120);
      this.refit();
    }
    this.cardEl.style.maxHeight = `${Math.max(120, this.height - 44)}px`;
  }

  /** The pointer and the keyboard have left the band: the room a card asked for goes back. */
  private letCardRoomGo(): void {
    // The keyboard holds it only where it works in the band (a ring shows): a button pressed with the pointer keeps focus.
    if (this.cardRoom === 0 || this.el.matches(':hover') || this.el.querySelector(':focus-visible') !== null) return;
    this.cardRoom = 0;
    this.refit();
  }

  private act(label: string, name: string, kind: 'primary' | 'plain' | 'ghost', run: () => void): HTMLButtonElement {
    return h('button', { class: `btn sm${kind === 'primary' ? ' primary' : kind === 'ghost' ? ' ghost' : ''}`, type: 'button', dataset: { act: name }, on: { click: run } }, label);
  }

  private turnCard(key: string, spot: Extract<Spot, { kind: 'turn' }>): HTMLElement[] {
    const { turn, next, threadId } = spot;
    const now = Date.now();
    const title = turn.note?.title || turn.title || (turn.origin ? 'Went on' : 'A turn');
    const took = tookWords((turn.endedAt ?? now) - turn.startedAt);
    const when = sameDay(turn.startedAt, now) ? clock(turn.startedAt) : `${day(turn.startedAt)} ${clock(turn.startedAt)}`;
    const head = h('div', { class: 'score-card-head' }, h('b', { title }, title), h('span', { class: 'w' }, `${turn.endedAt === null ? 'at work ' : ''}${took} · ${when}`));
    if (this.cardAsks && next) {
      const back = (files: boolean): void => {
        api.invoke('agent:rewind', { threadId, turnId: next.id, files }).then(
          (went) => {
            if (went.message) this.deps.report(went.message);
            if (went.ok) this.hideCard();
          },
          (error: unknown) => this.deps.report(error),
        );
      };
      return [
        head,
        h('p', {}, 'Go back to the end of this turn? What came after is put aside for a week.'),
        h(
          'div',
          { class: 'score-card-acts' },
          this.act('Go Back', 'back-yes', 'primary', () => back(false)),
          next.checkpoint ? this.act('With Its Files', 'back-files', 'plain', () => back(true)) : null,
          this.act('Cancel', 'back-no', 'ghost', () => {
            this.cardAsks = false;
            this.showCard(key, false);
            this.cardEl.querySelector<HTMLElement>('[data-act="back"]')?.focus({ preventScroll: true });
          }),
        ),
      ];
    }
    // What a light model wrote of it; until it has, the agent's own last words, or what was asked.
    const body = turn.note ? h('p', {}, turn.note.did) : turn.said !== '' ? h('p', {}, turn.said) : turn.you !== '' ? h('p', { class: 'you' }, turn.you) : null;
    const facts = h('div', { class: 'score-facts' });
    if (turn.files.length > 0) {
      const added = turn.files.reduce((sum, file) => sum + file.added, 0);
      const removed = turn.files.reduce((sum, file) => sum + file.removed, 0);
      facts.appendChild(h('span', { title: turn.files.map((file) => file.path).join('\n') }, `${turn.files.length} ${turn.files.length === 1 ? 'file' : 'files'}`, h('span', { class: 'add' }, `+${added}`), h('span', { class: 'del' }, `−${removed}`)));
    }
    const bad = [...turn.runs].reverse().find((run) => !run.ok);
    const well = turn.runs.filter((run) => run.ok).length;
    if (bad) facts.appendChild(h('span', { title: bad.command }, h('span', { class: 'ring' }), h('span', { class: 'c' }, bad.command), bad.says));
    if (well > 0) facts.appendChild(h('span', { title: turn.runs.filter((run) => run.ok).map((run) => run.command).join('\n') }, h('span', { class: 'sq' }), `${well} ${well === 1 ? 'command' : 'commands'} went well`));
    const tie = this.tied.get(key);
    if (tie) facts.appendChild(h('span', { title: tie.path }, h('span', { class: 'c' }, tie.path.split('/').at(-1) ?? tie.path), tie.files > 1 ? `and ${tie.files - 1} more, changed by “${tie.title}” before` : `changed by “${tie.title}” before`));
    const parent = this.branched.get(threadId);
    if (parent !== undefined && this.order.get(threadId)?.find((one) => one.startsWith('t:')) === key) facts.appendChild(h('span', {}, `A branch of “${parent}”`));
    if (turn.status === 'failed' || turn.status === 'interrupted') facts.appendChild(h('span', {}, turn.status === 'failed' ? 'It failed' : 'It was stopped'));
    return [
      head,
      ...(body ? [body] : []),
      ...(turn.note ? [h('span', { class: 'by' }, `Summary by ${turn.note.by}`)] : []),
      ...(facts.childElementCount > 0 ? [facts] : []),
      h(
        'div',
        { class: 'score-card-acts' },
        this.act('Open', 'open', 'primary', () => this.deps.open(threadId, turn.id)),
        // A branch that knows everything up to the end of this turn.
        turn.endedAt !== null
          ? this.act('Branch', 'branch', 'plain', () => {
              api.invoke('agent:fork', { threadId, turnId: next?.id ?? null }).catch((error: unknown) => this.deps.report(error));
              this.hideCard();
            })
          : null,
        next
          ? this.act('Go Back to Here', 'back', 'ghost', () => {
              this.cardAsks = true;
              this.showCard(key, false);
              this.cardEl.querySelector<HTMLElement>('[data-act="back-yes"]')?.focus({ preventScroll: true });
            })
          : null,
      ),
    ];
  }

  private askCard(spot: Extract<Spot, { kind: 'ask' }>, state: UiState): HTMLElement[] {
    const thread = state.threads.find((one) => one.id === spot.threadId);
    const ask = thread?.ask ?? null;
    const waited = thread?.askAt ? tookWords(Date.now() - thread.askAt) : '';
    const answer = (choice: 'allow' | 'deny'): void => {
      if (!ask) return;
      api.invoke('agent:answer', { threadId: spot.threadId, requestId: ask.id, choice }).catch((error: unknown) => this.deps.report(error));
      this.hideCard();
    };
    // As the strip under the stage says it: what is asked, and what it is about where the asking does not say.
    const about = ask?.kind === 'permission' && ask.detail.trim() !== '' && !ask.title.includes(ask.detail) ? (ask.detail.split('\n')[0] ?? '') : '';
    return [
      h('div', { class: 'score-card-head' }, h('span', { class: 'bead waits', attrs: { 'aria-hidden': 'true' } }), h('b', { title: thread?.title ?? '' }, thread?.title ?? 'A conversation'), h('span', { class: 'w' }, waited === '' ? 'asks' : `asks · ${waited}`)),
      h('p', {}, ask?.title ?? 'It waits for you.'),
      ...(about !== '' ? [h('span', { class: 'cmd', title: about }, about)] : []),
      h(
        'div',
        { class: 'score-card-acts' },
        ...(ask?.kind === 'permission' ? [this.act('Allow', 'allow', 'primary', () => answer('allow')), this.act('Deny', 'deny', 'plain', () => answer('deny'))] : []),
        this.act(ask?.kind === 'permission' ? 'Show' : 'Answer', 'open', ask?.kind === 'permission' ? 'ghost' : 'primary', () => this.deps.open(spot.threadId, null)),
      ),
    ];
  }

  private asideCard(spot: Extract<Spot, { kind: 'aside' }>): HTMLElement[] {
    const { aside, turn } = spot;
    const count = aside.turns.length;
    const said = turn.note?.did || turn.said || turn.you;
    return [
      h('div', { class: 'score-card-head' }, h('b', {}, turn.note?.title || turn.title || 'Put aside'), h('span', { class: 'w' }, `put aside · ${clock(aside.at)}`)),
      ...(said !== '' ? [h('p', { class: 'you' }, said)] : []),
      h('span', { class: 'by' }, `${count} ${count === 1 ? 'turn' : 'turns'} from before it went back, kept until ${day(aside.until)}${aside.files ? '; the files went back too' : ''}`),
      h(
        'div',
        { class: 'score-card-acts' },
        this.act('Bring It Back', 'bring', 'primary', () => {
          api.invoke('score:bring-back', { asideId: aside.id }).catch((error: unknown) => this.deps.report(error));
          this.hideCard();
        }),
      ),
    ];
  }


  /** Opens or folds the score (a manual choice for this project and case). False when no project is in front. */
  toggle(): boolean {
    if (!this.place || !this.state) return false;
    this.choices.set(this.choiceKey(this.place), !this.folded);
    if (this.folded) this.stick = true;
    this.viewSig = '';
    this.render(this.state);
    return true;
  }
}
