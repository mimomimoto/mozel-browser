// The harness in place, on a project's Agent setup. On the left the picture: the agent's face (its figure, its eyes on
// the pointer) with soft clusters round it, one per kind of thing it is given, each part a pebble; a press opens the
// part in place into its own list items, a press on one shows its line and what it is linked to, the links drawn under
// the words. Its subagents stand as characters; a press puts one at the centre with what its own file names, and
// "‹ lead" or Escape goes back. On the right a conversation with Mozel: its first message is the agent's figures;
// "Where do rules disagree?" asks the agent once, read-only, for contradictions (they become links and red dots); words
// become a proposal (a diff, applied on a press), as in the drawer. A press on the picture puts a card of what was
// pressed above the conversation.
//
// The page is a grid of named areas: `picture`, `chat`, and `band` for the history above the picture.

import { eventWords, sizeWords, tokenWords, type HarnessConflict, type HarnessMap, type HarnessProposal, type HarnessRule, type HarnessSubagent } from '../../shared/harness.ts';
import { agentPlace, countWords, linksOf, placeOf, PLACE_CATS, troubleOf, type PlaceCluster, type PlaceLink, type PlacePart, type PlacePlugin, type PlaceView } from '../../shared/harness-place.ts';
import { reachWords } from '../../shared/approval-reach.ts';
import { dayWords, inRange, neverUsed, partUses, RANGE_WORDS, tokenStats, useWords, type HarnessUse, type PartUse, type UseRange } from '../../shared/harness-use.ts';
import { bandSpan, compareWithNow, partsAt, periodOf, threadsIn, type GhostPart, type HarnessHistory, type HarnessVersion } from '../../shared/harness-history.ts';
import { changeWords, recommendMarkdown, recommendMarks, type ChangeKind, type HarnessChange, type HarnessRecommendation } from '../../shared/harness-recommend.ts';
import type { FigureLevel } from '../../shared/tasks.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon, shortenPath } from '../lib/dom.ts';
import { agentBall, type OrbitMark } from '../lib/pixel-ball.ts';
import { keyboardDriven } from '../lib/input.ts';
import { DURATION, EASE_OUT, prefersReducedMotion } from '../lib/motion.ts';
import { BAND_ROW, boxesOf, bracket, CELL, layoutPlace, placeCard, routeWire, rowBox, textWidth, type Box, type LayoutCluster, type PlacedCluster, type PlacedItem, type PlaceLayout } from '../lib/place-layout.ts';
import { diffView } from './conversation.ts';

export interface PlaceDeps {
  report: (error: unknown) => void;
  home: () => string | undefined;
}

/** Who the conversation's agent is, as its figure shows it elsewhere (its row in the sidebar). */
export interface PlaceWho {
  /** The program's name ("Claude Code"). */
  agent: string;
  /** The conversation it is read as (its title). */
  title: string;
  level: FigureLevel;
  team: number;
  face: number;
  /** What the conversation's children do now (sub-agents as moons, small tasks as dust), turning round the lead's face. */
  orbit?: OrbitMark[];
}

type Turn =
  | { kind: 'ask'; words: string; state: 'done'; said: string; lights: string[] }
  | { kind: 'rec'; state: 'asking' }
  | { kind: 'rec'; state: 'done'; rec: HarnessRecommendation; markdown: boolean }
  | { kind: 'check'; state: 'asking' }
  | { kind: 'check'; state: 'done'; found: HarnessConflict[] }
  | { kind: 'change'; words: string; state: 'asking' }
  | { kind: 'change'; words: string; state: 'proposed'; proposal: HarnessProposal }
  | { kind: 'change'; words: string; state: 'applied'; file: string; restarted: boolean }
  | { kind: 'change'; words: string; state: 'dropped' }
  | { kind: 'check' | 'change' | 'rec'; words?: string; state: 'failed'; error: string };

const NEVER_WORDS = 'What is never used?';
const COST_WORDS = 'What costs the most at start?';
const CHANGED_WORDS = 'What changed here?';
const RECOMMEND_WORDS = 'Recommend a setup';
/** A change's sign in the picture and the chat: − remove, + add, ~ change, ? for you to decide. */
const SIGN: Record<ChangeKind, string> = { remove: '−', add: '+', change: '~', 'keep-question': '?' };
const SIGN_WORDS: Record<ChangeKind, string> = { remove: 'to remove', add: 'to add', change: 'to change', 'keep-question': 'for you to decide' };
const COMPARE_WORDS = 'Compare with now';
/** A date as the band and the chat say it: "Nov 20". */
const dayOf = (at: number): string => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const signed = (n: number): string => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${tokenWords(Math.abs(n))}`;

const CHECK_WORDS = 'Where do rules disagree?';
const SVG = 'http://www.w3.org/2000/svg';
const FACE = 64;
/** The face with its name and number under it, as the layout keeps it clear. */
const FACE_BOX = { w: 150, h: 112 };
const REL_WORD = 'conflicts with';

/** The diameter of a part's pebble: larger with more list items in its file. */
const diameter = (part: PlacePart): number => (part.ruleTotal > 0 ? Math.round(14 + Math.min(18, Math.sqrt(part.ruleTotal) * 5)) : 18);
const lineKey = (part: string, line: number): string => `rule:${part}:${line}`;
const fileName = (file: string): string => file.split('/').slice(-2).join('/');

/** A figure of the picture (the lead at the centre, its sub-agents): drawn as the sidebar draws figures, at rest or with changes to read. */
function placeFigure(level: FigureLevel, _team: number, size: number, key: string, state: 'ready' | 'still' = 'ready', below: ReadonlyArray<OrbitMark> = []): HTMLElement {
  return agentBall({ level, tone: null, state, size, key, below });
}

export class HarnessPlace {
  readonly el: HTMLElement;
  private readonly deps: PlaceDeps;
  private readonly picBox: HTMLElement;
  private readonly pic: HTMLElement;
  /** Over the picture while a recommendation is drawn in it: its signs counted, the tokens before and after, ✕. */
  private readonly legendEl: HTMLElement;
  private readonly col: HTMLElement;
  private readonly cardEl: HTMLElement;
  private readonly log: HTMLElement;
  private readonly chips: HTMLElement;
  private readonly field: HTMLTextAreaElement;
  private readonly send: HTMLButtonElement;
  /** Under the picture, beside the conversation: what the page puts there (where the rest of the setup lives). */
  private readonly below: HTMLElement;
  private threadId: string | null = null;
  private who: PlaceWho = { agent: 'Agent', title: '', level: 'lead', team: 0, face: 0 };
  /** The lead's face as drawn, and what turns round it, so a change of the children redraws the ring alone. */
  private faceFig: HTMLElement | null = null;
  private orbitSig = '';
  private root: string | null = null;
  private map: HarnessMap | null = null;
  private plugins: PlacePlugin[] = [];
  /** What the project's conversations with this agent did, and the range it is counted over. */
  private use: HarnessUse | null = null;
  private range: UseRange = 'all';
  private problem: string | null = null;
  private loading = 0;
  private conflicts: HarnessConflict[] = [];
  private turns: Turn[] = [];
  /** 'lead', or the id of the subagent at the centre. */
  private at = 'lead';
  private part: string | null = null;
  private rule: number | null = null;
  private card: 'part' | 'rule' | 'face' | null = null;
  private lit = new Set<string>();
  private width = 0;
  private layout: PlaceLayout | null = null;
  private scrolls = { pic: 0, log: 0 };
  private told = 0;
  /** An answer came: the next drawing of the conversation shows its question and what follows. */
  private reveal = false;
  /** The harness's history from git, the version shown (its index; null: now), whether it is compared with now. */
  private history: HarnessHistory | null = null;
  private version: number | null = null;
  private comparing = false;
  private readonly bandEl: HTMLElement;
  private bandWidth = 0;
  /** The rows of a recommendation that are open (their reason shown), kept over a redraw. */
  private readonly openRows = new Set<string>();
  /** The recommendation drawn in the picture (its signs on the parts, the parts to add), until ✕ or Escape. */
  private recShown: HarnessRecommendation | null = null;
  /** The suggestions asked since the page, the range or the version last changed: not offered again until then. */
  private readonly asked = new Set<string>();

  constructor(deps: PlaceDeps) {
    this.deps = deps;
    this.pic = h('div', { class: 'hp-pic' });
    this.legendEl = h('div', { class: 'hp-legend', hidden: true, attrs: { role: 'status' } });
    this.picBox = h('div', { class: 'hp-picture' }, this.legendEl, this.pic);
    this.cardEl = h('section', { class: 'hp-card', hidden: true, attrs: { 'aria-live': 'polite' } });
    this.log = h('div', { class: 'hp-log', tabIndex: -1, attrs: { role: 'log', 'aria-label': 'Conversation with Mozel' } });
    this.chips = h('div', { class: 'hp-chips' });
    this.field = h('textarea', { class: 'hp-field', placeholder: 'Say what should change…', spellcheck: true, attrs: { rows: '1', 'aria-label': 'Say what should change in the harness' } });
    this.send = h('button', { class: 'hp-send', type: 'button', title: 'Propose a change' }, icon('arrowup', 15));
    const composer = h('div', { class: 'hp-composer' }, this.field, this.send);
    const reload = h('button', { class: 'iconbtn sm hp-reload', type: 'button', title: 'Read the files again', on: { click: () => void this.load() } }, icon('reload', 12));
    this.col = h('aside', { class: 'hp-chat' }, h('div', { class: 'hp-chat-head' }, h('p', { class: 'hp-chat-who' }, 'Mozel'), reload), this.cardEl, this.log, this.chips, composer);
    this.below = h('div', { class: 'hp-below' });
    this.bandEl = h('section', { class: 'hp-band', hidden: true, attrs: { 'aria-label': 'History' } });
    this.el = h('div', { class: 'hp' }, this.bandEl, this.picBox, this.below, this.col);
    this.field.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        void this.propose();
      }
    });
    this.field.addEventListener('input', () => this.grow());
    this.send.addEventListener('click', () => void this.propose());
    this.el.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.target === this.field) return;
      if (!this.back()) return;
      // Consumed here: an Escape that reached the document would close the page.
      event.preventDefault();
      event.stopPropagation();
    });
    this.picBox.addEventListener('scroll', () => (this.scrolls.pic = this.picBox.scrollTop), { passive: true });
    this.log.addEventListener('scroll', () => (this.scrolls.log = this.log.scrollTop), { passive: true });
    // The picture is laid out for its width, once it has one, and again only when it changes.
    new ResizeObserver((entries) => {
      const width = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (width <= 0 || Math.abs(width - this.width) < 1) return;
      this.width = width;
      this.drawPicture(false);
    }).observe(this.picBox);
    new ResizeObserver((entries) => {
      const width = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (width <= 0 || Math.abs(width - this.bandWidth) < 1) return;
      this.bandWidth = width;
      this.drawBand();
    }).observe(this.bandEl);
  }

  /** The conversation whose harness is shown (its agent and folder decide what is read); the same one again reads nothing. */
  show(threadId: string | null, who: PlaceWho, root: string | null): void {
    this.who = who;
    this.root = root;
    if (threadId === this.threadId) {
      const sig = (who.orbit ?? []).map((mark) => `${mark.kind}${mark.kid ?? ''}`).join(',');
      if (this.faceFig?.isConnected && sig !== this.orbitSig) {
        const face = placeFigure(this.who.level, this.who.team, FACE, `hp-lead-${this.threadId ?? ''}`, 'ready', who.orbit ?? []);
        this.faceFig.replaceWith(face);
        this.faceFig = face;
        this.orbitSig = sig;
      }
      return;
    }
    this.threadId = threadId;
    this.map = null;
    this.plugins = [];
    this.use = null;
    this.history = null;
    delete this.el.dataset['history'];
    this.version = null;
    this.comparing = false;
    this.recShown = null;
    this.asked.clear();
    this.problem = null;
    this.conflicts = [];
    this.turns = [];
    this.at = 'lead';
    this.part = null;
    this.rule = null;
    this.card = null;
    this.lit.clear();
    if (threadId) void this.load();
    this.draw();
    this.drawBand();
  }

  /** What stands under the picture (the page's own doors), so that the conversation runs the whole height beside both. */
  setBelow(el: HTMLElement | null): void {
    clear(this.below);
    if (el) this.below.append(el);
    this.below.hidden = el === null;
  }

  /** Put back where the reader was after the page put this element back (its page is drawn again as a whole). */
  attached(): void {
    this.picBox.scrollTop = this.scrolls.pic;
    this.log.scrollTop = this.scrolls.log;
  }

  private async load(): Promise<void> {
    const threadId = this.threadId;
    if (!threadId) return;
    const turn = ++this.loading;
    try {
      const map = await api.invoke('harness:get', { threadId });
      if (turn !== this.loading || threadId !== this.threadId) return;
      this.map = map;
      this.problem = null;
      // Read again: the history and what was asked start afresh, at now.
      this.version = null;
      this.comparing = false;
      this.asked.clear();
      if (map.driver === 'claude' && this.root) void this.loadPlugins(threadId, this.root);
      void this.loadUse(threadId);
      void this.loadHistory(threadId);
    } catch (error) {
      if (turn !== this.loading || threadId !== this.threadId) return;
      // In words, never the bridge's own wrapping ("Error invoking remote method …").
      this.problem = errorWords(error);
    }
    this.draw();
  }

  /** The counts and tokens from Mozel's record, filled in when they come (the picture is drawn without them first). */
  private async loadUse(threadId: string): Promise<void> {
    try {
      const use = await api.invoke('harness:use', { threadId });
      if (threadId !== this.threadId) return;
      this.use = use;
      this.drawPicture(false);
      this.drawCard();
      this.drawChat();
    } catch {
      /* Without the record the picture has no counts. */
    }
  }

  /** Each part's use in the chosen range; null before the record has come. */
  private usesOf(view: PlaceView): Map<string, PartUse> | null {
    if (!this.use) return null;
    // At a version: the sessions that began while it stood.
    if (this.version !== null && this.history) {
      const period = periodOf(this.history, this.version, this.use.now);
      const during = threadsIn(this.use.threads, period.from, period.to);
      // Without a session while it stood nothing can be said of use: no part is called never used.
      return during.length > 0 ? partUses(view, during) : null;
    }
    // Without a conversation that ran a turn in the range nothing can be said of use: no part is called never used.
    const threads = inRange(this.use, this.range);
    return threads.length > 0 ? partUses(view, threads) : null;
  }

  /** The history from git, filled in when it comes; none where the project has no git or no commit of the harness. */
  private async loadHistory(threadId: string): Promise<void> {
    try {
      const history = await api.invoke('harness:history', { threadId });
      if (threadId !== this.threadId) return;
      this.history = history && history.versions.length > 0 ? history : null;
    } catch {
      this.history = null;
    }
    // For tests and assistive reading alike: whether the history was read, and how many versions it has.
    this.el.dataset['history'] = this.history ? String(this.history.versions.length) : 'none';
    this.drawBand();
  }

  /** The version shown, with its parts, ghosts and marks; null at now or for a subagent at the centre. */
  private atVersion(): (ReturnType<typeof partsAt> & { version: HarnessVersion; index: number }) | null {
    if (this.version === null || !this.history || !this.map || this.at !== 'lead') return null;
    const base = { ...placeOf(this.map, this.plugins), name: this.who.agent };
    return { ...partsAt(base, this.history, this.version), version: this.history.versions[this.version]!, index: this.version };
  }

  /** Goes to a version (its index) or back to now (null): the picture, the band and the conversation follow. */
  private travel(index: number | null): void {
    const last = this.history ? this.history.versions.length - 1 : -1;
    // The newest version, with nothing changed since, is now.
    const to = index !== null && this.history && index === last && this.history.now.changed.length === 0 ? null : index;
    this.version = to;
    this.comparing = false;
    this.recShown = null;
    this.at = 'lead';
    this.part = null;
    this.rule = null;
    this.card = null;
    this.lit.clear();
    this.asked.clear();
    this.drawPicture(true);
    this.drawCard();
    this.drawChat();
    this.drawBand();
    this.bandEl.querySelector<HTMLElement>(`[data-key="${to === null ? 'now' : `v:${to}`}"]`)?.focus({ preventScroll: true });
  }

  /** Claude Code's plugins that hold here, as its own program lists them; none when it cannot say. */
  private async loadPlugins(threadId: string, root: string): Promise<void> {
    try {
      const listed = await api.invoke('plugins:list', { project: root });
      if (threadId !== this.threadId) return;
      this.plugins = listed.plugins;
      if (this.plugins.some((one) => one.enabled)) this.drawPicture(false);
      this.drawChat();
    } catch {
      /* Without Claude Code's answer the picture has no plugins. */
    }
  }

  // ----- what is in view -------------------------------------------------------------------------------------------

  private agentAt(): HarnessSubagent | null {
    return this.at === 'lead' ? null : (this.map?.subagents ?? []).find((one) => one.id === this.at) ?? null;
  }

  private view(): PlaceView | null {
    if (!this.map) return null;
    const agent = this.agentAt();
    if (agent) return agentPlace(this.map, agent);
    return this.atVersion()?.view ?? { ...placeOf(this.map, this.plugins), name: this.who.agent };
  }

  private draw(): void {
    this.drawPicture(false);
    this.drawCard();
    this.drawChat();
  }

  /** Steps back one level; false when there was nothing to step back from. */
  private back(): boolean {
    const was = this.at;
    let focus: string | null = null;
    if (this.lit.size > 0) this.lit.clear();
    else if (this.rule !== null && this.part) {
      focus = lineKey(this.part, this.rule);
      this.rule = null;
      this.card = 'part';
    } else if (this.part) {
      focus = `part:${this.part}`;
      this.part = null;
      this.card = null;
    } else if (this.card) {
      focus = 'face';
      this.card = null;
    } else if (this.at !== 'lead') {
      focus = `agent:${this.at}`;
      this.at = 'lead';
    } else if (this.recShown) {
      this.showRec(null);
      return true;
    } else if (this.comparing) {
      this.comparing = false;
      this.drawBand();
      return true;
    } else if (this.version !== null) {
      this.travel(null);
      return true;
    } else return false;
    const inside = this.el.contains(document.activeElement);
    this.drawPicture(true);
    this.drawCard();
    // Back at the lead: Mozel's first message is the lead's figures again.
    if (this.at !== was) this.drawChat();
    if (inside && focus) this.focusKey(focus);
    return true;
  }

  private focusKey(key: string): void {
    const target = this.el.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? this.el.querySelector<HTMLElement>('[data-key="face"]');
    target?.focus({ preventScroll: false });
  }

  private openPart(id: string): void {
    if (this.part === id && this.rule === null) {
      this.part = null;
      this.card = null;
    } else {
      this.part = id;
      this.rule = null;
      this.card = 'part';
    }
    this.lit.clear();
    this.drawPicture(true);
    this.drawCard();
  }

  private openRule(part: string, line: number): void {
    this.part = part;
    this.rule = this.rule === line && this.part === part ? null : line;
    this.card = this.rule === null ? 'part' : 'rule';
    this.drawPicture(true);
    this.drawCard();
  }

  /** A line chosen from elsewhere (a link's card, the conversation): its part opened at it, never closed by the press. */
  private selectRule(part: string, line: number): void {
    const was = this.at;
    // A line is read in now's files.
    if (this.version !== null) {
      this.version = null;
      this.comparing = false;
      this.drawBand();
    }
    if (!this.view()?.clusters.some((one) => one.parts.some((p) => p.id === part))) this.at = 'lead';
    this.part = part;
    this.rule = line;
    this.card = 'rule';
    this.lit.clear();
    this.drawPicture(true);
    this.drawCard();
    if (this.at !== was) this.drawChat();
    this.focusKey(lineKey(part, line));
  }

  private centre(id: string): void {
    // A subagent is shown as it is now.
    if (this.version !== null) {
      this.version = null;
      this.comparing = false;
      this.asked.clear();
      this.drawBand();
    }
    this.at = id;
    this.part = null;
    this.rule = null;
    this.card = null;
    this.lit.clear();
    this.drawPicture(true);
    this.drawCard();
    this.drawChat();
    this.focusKey('face');
  }

  // ----- the history band ------------------------------------------------------------------------------------------

  /**
   * The band over the picture: tokens at start per version as a step line over real time (≈), a marker per version
   * shaped by who made it where that can be told (a ring: an agent; a dot: not told), the sessions of Mozel's record as
   * ticks under the axis, now at the right. Its head says what it shows: the history, the version shown, or the version
   * compared with now. Without git or a commit of the harness there is no band.
   */
  private drawBand(): void {
    clear(this.bandEl);
    const history = this.history;
    const on = history !== null && this.map !== null;
    this.bandEl.hidden = !on;
    this.el.classList.toggle('with-band', on);
    if (!history || !on) return;
    const versions = history.versions;
    const last = versions[versions.length - 1]!;
    const now = this.use?.now ?? Date.now();
    const dirty = history.now.changed.length > 0;
    const close = (title: string): HTMLElement =>
      h('button', {
        class: 'iconbtn sm hp-x',
        type: 'button',
        title,
        on: {
          click: () => {
            if (!this.comparing) return this.travel(null);
            this.comparing = false;
            this.drawBand();
          },
        },
      }, icon('x', 12));
    // The head: the history, the version shown, or the version compared with now.
    const head = h('div', { class: 'hp-band-head' });
    const shown = this.version !== null ? versions[this.version]! : null;
    if (shown && this.comparing && this.use) {
      const c = compareWithNow(history, this.version!, this.use.threads, now);
      const d = c.tokens.now - c.tokens.then;
      const pct = c.tokens.then > 0 ? Math.round((d / c.tokens.then) * 1000) / 10 : 0;
      const verdict = { lighter: 'lighter per session', heavier: 'heavier per session', same: 'about the same per session', few: 'few sessions' }[c.verdict];
      const per = (n: number | null): string => (n === null ? '—' : String(Math.round(n * 10) / 10));
      head.append(
        h('p', { class: 'hp-band-t' }, h('b', { class: 'hp-mono' }, `${shown.short} → now`), ` · ≈${tokenWords(c.tokens.then)} → ≈${tokenWords(c.tokens.now)} at start (${signed(d)}, ${pct > 0 ? '+' : ''}${pct} %) · `, h('b', { class: `hp-verdict v-${c.verdict}`, title: c.verdict === 'few' ? `A verdict needs four sessions or more in each period (Mozel’s record)` : 'From the median tokens in per session, in each period (Mozel’s record)' }, verdict)),
        close('Back to the version'),
        h(
          'p',
          { class: 'hp-band-sub' },
          h('span', { title: 'Sessions that began while each stood' }, `sessions ${c.sessions.then} → ${c.sessions.now}`),
          c.input.then !== null || c.input.now !== null ? h('span', { title: 'Median tokens in per session, as the programs reported them' }, `in ${c.input.then === null ? '—' : tokenWords(c.input.then)} → ${c.input.now === null ? '—' : tokenWords(c.input.now)}`) : null,
          ...c.perSession.map((one) => h('span', { title: 'Per session' }, `${one.verb} ${per(one.then)} → ${per(one.now)}`)),
        ),
      );
    } else if (shown) {
      const previous = this.version! > 0 ? versions[this.version! - 1]! : null;
      head.append(
        h('p', { class: 'hp-band-t' }, h('b', { class: 'hp-mono' }, shown.short), ` · ${dayOf(shown.at)} · `, h('span', { class: 'hp-band-subject' }, shown.subject), ` · ≈${tokenWords(shown.tokens)}${previous ? ` (${signed(shown.tokens - previous.tokens)})` : ''}`),
        close('Back to now'),
      );
    } else {
      head.append(
        h('p', { class: 'hp-band-t' }, h('b', {}, `${versions.length}${history.cut ? '+' : ''} ${versions.length === 1 ? 'version' : 'versions'}`), ` · ≈${tokenWords(versions[0]!.tokens)} → ≈${tokenWords(history.now.tokens)} at start`),
        h(
          'p',
          { class: 'hp-band-key', attrs: { 'aria-hidden': 'true' } },
          h('span', {}, h('i', { class: 'hp-vm agent' }), 'agent'),
          h('span', {}, h('i', { class: 'hp-vm unknown' }), 'not told'),
          h('span', {}, h('i', { class: 'hp-tick-key' }), 'session'),
        ),
      );
    }
    this.bandEl.append(head);
    // The graph, laid out for the band's width.
    const W = Math.max(240, this.bandWidth || this.width || 600);
    const H = 92;
    const L = 40;
    const R = 16;
    const top = 10;
    const axis = 62;
    const sessions = (this.use?.threads ?? []).map((one) => one.first).filter((at) => at > 0);
    const { start: t0, end: t1 } = bandSpan(versions[0]!.at, now, sessions);
    const span = t1 - t0;
    const pad = span * 0.04;
    const X = (t: number): number => L + ((Math.max(t0 - pad, t) - (t0 - pad)) / (span + 2 * pad)) * (W - L - R);
    const values = [...versions.map((one) => one.tokens), history.now.tokens];
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const room = (hi - lo) * 0.18 || Math.max(10, hi * 0.05);
    const Y = (v: number): number => top + (1 - (v - lo + room) / (hi - lo + 2 * room)) * (axis - 8 - top);
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'hp-band-svg');
    svg.setAttribute('width', String(W));
    svg.setAttribute('height', String(H));
    svg.setAttribute('aria-hidden', 'true');
    const add = (tag: string, attrs: Record<string, string>): void => {
      const el = document.createElementNS(SVG, tag);
      for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
      svg.append(el);
    };
    if (shown) {
      const end = this.version! < versions.length - 1 ? versions[this.version! + 1]!.at : t1;
      add('rect', { class: 'hp-band-span', x: String(X(shown.at)), y: String(top - 4), width: String(Math.max(3, X(end) - X(shown.at))), height: String(axis - top + 4) });
    }
    let d = `M${X(versions[0]!.at)} ${Y(versions[0]!.tokens)}`;
    versions.forEach((one, index) => {
      if (index > 0) d += ` H${X(one.at)} V${Y(one.tokens)}`;
    });
    d += ` H${X(t1)}`;
    if (dirty && history.now.tokens !== last.tokens) d += ` V${Y(history.now.tokens)}`;
    add('path', { class: 'hp-band-area', d: `${d} V${axis} H${X(versions[0]!.at)} Z` });
    add('path', { class: 'hp-band-line', d });
    add('line', { class: 'hp-band-axis', x1: String(L), x2: String(W - R), y1: String(axis), y2: String(axis) });
    for (const at of sessions) add('rect', { class: 'hp-band-tick', x: String(X(at) - 1), y: String(axis + 5), width: '2', height: '9', rx: '1' });
    const graph = h('div', { class: 'hp-band-graph', style: { width: `${W}px`, height: `${H}px` } }, svg);
    const text = (x: number, y: number, words: string, cls: string, anchor: 'start' | 'end' | 'middle' = 'start'): void => {
      graph.append(h('span', { class: cls, style: anchor === 'end' ? { right: `${W - x}px`, top: `${y}px` } : anchor === 'middle' ? { left: `${x}px`, top: `${y}px`, transform: 'translateX(-50%)' } : { left: `${x}px`, top: `${y}px` } }, words));
    };
    text(L - 6, Y(hi) - 7, tokenWords(hi), 'hp-band-y', 'end');
    if (hi !== lo) text(L - 6, Y(lo) - 7, tokenWords(lo), 'hp-band-y', 'end');
    // The first day and now, each at its end of the axis; the day only where it does not meet the word now.
    if (X(t1) - X(versions[0]!.at) > 90) text(X(versions[0]!.at), axis + 15, dayOf(versions[0]!.at), 'hp-band-x');
    text(X(t1), axis + 15, 'now', 'hp-band-x', 'end');
    // A marker per version: a press shows the harness as it stood; the newest (or the mark of now) is now.
    versions.forEach((one, index) => {
      const isNow = index === versions.length - 1 && !dirty;
      const on = isNow ? this.version === null : this.version === index;
      graph.append(
        h(
          'button',
          {
            class: `hp-vbtn${on ? ' on' : ''}`,
            type: 'button',
            dataset: { key: isNow ? 'now' : `v:${index}` },
            title: [`${one.short} · ${dayOf(one.at)} · ${one.who === 'agent' ? 'an agent' : 'who is not told'}`, one.subject, `≈${tokenWords(one.tokens)} at start`, one.whyWho].filter(Boolean).join('\n'),
            style: { left: `${X(one.at) - 9}px`, top: `${Y(one.tokens) - 9}px` },
            attrs: { 'aria-label': `${one.short}, ${dayOf(one.at)}, ${one.who === 'agent' ? 'by an agent' : 'who made it is not told'}: ${one.subject}. About ${tokenWords(one.tokens)} tokens at start.${isNow ? ' Now.' : ''}`, 'aria-pressed': String(on) },
            on: { click: () => this.travel(isNow ? null : index) },
          },
          h('i', { class: `hp-vm ${one.who}` }),
        ),
      );
    });
    if (dirty) {
      graph.append(
        h(
          'button',
          { class: `hp-vbtn now${this.version === null ? ' on' : ''}`, type: 'button', dataset: { key: 'now' }, title: `Now: ${history.now.changed.length} ${history.now.changed.length === 1 ? 'file' : 'files'} changed and not committed\n≈${tokenWords(history.now.tokens)} at start`, style: { left: `${X(t1) - 9}px`, top: `${Y(history.now.tokens) - 9}px` }, attrs: { 'aria-label': `Now, with changes not committed. About ${tokenWords(history.now.tokens)} tokens at start.`, 'aria-pressed': String(this.version === null) }, on: { click: () => this.travel(null) } },
          h('i', { class: 'hp-vm now' }),
        ),
      );
    }
    this.bandEl.append(graph);
  }

  // ----- the picture -----------------------------------------------------------------------------------------------

  private drawPicture(animate: boolean): void {
    const focused = document.activeElement instanceof HTMLElement && this.pic.contains(document.activeElement) ? (document.activeElement.dataset['key'] ?? null) : null;
    const before = this.layout;
    clear(this.pic);
    if (!this.threadId) return;
    if (this.problem) {
      this.pic.style.height = '';
      this.pic.append(h('p', { class: 'hp-quiet', attrs: { role: 'alert' } }, this.problem));
      return;
    }
    const view = this.view();
    if (!view || this.width === 0) {
      this.pic.style.height = '';
      if (!view) this.pic.append(h('p', { class: 'hp-quiet', attrs: { role: 'status' } }, 'Reading…'));
      return;
    }
    if (this.part && !view.clusters.some((one) => one.parts.some((part) => part.id === this.part))) {
      this.part = null;
      this.rule = null;
      if (this.card !== 'face') this.card = null;
    }
    // At a version: the files as they stood (no lines of now's files, no links found in now's words), ghosts of what is gone.
    const travel = this.atVersion();
    const { links, rows } = linksOf(view, travel ? [] : this.conflicts);
    const trouble = travel ? new Set<string>() : troubleOf(view, links);
    const uses = this.usesOf(view);
    const head = (one: PlaceCluster): string => `${one.name}${one.tokens ? ` ≈${tokenWords(one.tokens)}` : ''}`;
    const input: LayoutCluster[] = view.clusters.map((one) => {
      const open = travel ? null : (one.parts.find((part) => part.id === this.part) ?? null);
      const listed = open ? (rows.get(open.id) ?? []) : [];
      return { id: one.id, head: head(one), items: one.parts.map((part) => ({ key: `part:${part.id}`, d: diameter(part) })), open: open && listed.length > 0 ? { key: `part:${open.id}`, rows: listed.length, more: open.ruleTotal > open.rules.length } : null };
    });
    if (view.agents.length > 0) input.push({ id: 'agents', head: 'sub-agents', items: view.agents.map((one) => ({ key: `agent:${one.id}`, d: 30 })), open: null });
    const ghosts = new Map<string, GhostPart>((travel?.ghosts ?? []).map((ghost) => [ghost.id, ghost]));
    for (const ghost of ghosts.values()) {
      let cluster = input.find((one) => one.id === ghost.cat);
      if (!cluster) {
        cluster = { id: ghost.cat, head: ghost.cat === 'agents' ? 'sub-agents' : (PLACE_CATS.find((one) => one.id === ghost.cat)?.name ?? ghost.cat), items: [], open: null };
        input.push(cluster);
      }
      cluster.items.push({ key: ghost.id, d: 18 });
    }
    // A recommendation drawn in the picture: its signs on the parts it names, its parts to add where their kind stands.
    const rec = this.recShown && !travel && this.at === 'lead' ? recommendMarks(this.recShown.changes) : null;
    const adds = new Map((rec?.adds ?? []).map((one) => [one.id, one]));
    for (const add of adds.values()) {
      let cluster = input.find((one) => one.id === add.cat);
      if (!cluster) {
        cluster = { id: add.cat, head: add.cat === 'agents' ? 'sub-agents' : (PLACE_CATS.find((one) => one.id === add.cat)?.name ?? add.cat), items: [], open: null };
        input.push(cluster);
      }
      cluster.items.push({ key: add.id, d: 18 });
    }
    this.drawLegend(rec !== null ? this.recShown : null);
    // A cluster made for a ghost or an addition stands where its kind stands round the face.
    const order = [...PLACE_CATS.map((one) => one.id as string), 'agents'];
    if (ghosts.size > 0 || adds.size > 0) input.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    // The selected line's links to other parts: each card beside its partner's pebble where nothing is written; those
    // that find no such place stand in a band above the list, and the layout makes room for them.
    const selected = this.part !== null && this.rule !== null ? links.filter((link) => (link.a.part === this.part && link.a.line === this.rule) || (link.b.part === this.part && link.b.line === this.rule)) : [];
    const ends = selected.map((link) => ({ link, end: link.a.part === this.part && link.a.line === this.rule ? link.b : link.a }));
    const away = ends.filter((one) => one.end.part !== this.part);
    const agent = this.agentAt();
    const backBox: Box[] = agent ? [{ x: 8, y: 8, w: 90, h: 28 }] : [];
    const parts = view.clusters.flatMap((one) => one.parts);
    const cardOf = (end: { part: string; line: number }): { w: number; h: number; words: string; label: string } => {
      const label = parts.find((one) => one.id === end.part)?.label ?? '';
      const words = (rows.get(end.part) ?? []).find((one) => one.line === end.line)?.text ?? `line ${end.line}`;
      return { w: Math.min(220, Math.max(textWidth(`${REL_WORD} · ${label}`, 10.5), textWidth(words, 11.5)) + 24), h: 40, words, label };
    };
    const pebbleAt = (layout: PlaceLayout, key: string): PlacedItem | null => {
      for (const one of layout.clusters) for (const item of one.items) if (item.key === key) return item;
      return null;
    };
    const tryFree = (layout: PlaceLayout): Array<Box | null> => {
      const { hard, soft } = boxesOf(layout, backBox);
      const placed: Box[] = [];
      return away.map(({ end }) => {
        const at = pebbleAt(layout, `part:${end.part}`);
        const box = at ? placeCard({ x: at.x, y: at.y, r: at.d / 2 }, cardOf(end), hard, soft, placed, { W: layout.W, H: layout.H }, true) : null;
        if (box) placed.push(box);
        return box;
      });
    };
    let L = layoutPlace(input, this.width, FACE_BOX);
    let spots = tryFree(L);
    const missing = spots.filter((one) => one === null).length;
    const opened = input.find((one) => one.open !== null);
    if (missing > 0 && opened?.open) {
      opened.open.band = missing;
      L = layoutPlace(input, this.width, FACE_BOX);
      spots = tryFree(L);
    }
    this.layout = L;
    this.pic.style.height = `${L.H}px`;
    this.pic.classList.toggle('focus', this.part !== null);
    this.pic.classList.toggle('lit', this.lit.size > 0);
    this.pic.classList.toggle('column', L.column);
    this.pic.setAttribute('role', 'group');
    this.pic.setAttribute('aria-label', `What ${view.at === 'lead' ? this.who.agent : view.name} is given`);
    const wires = document.createElementNS(SVG, 'svg');
    wires.setAttribute('class', 'hp-wires');
    wires.setAttribute('width', String(L.W));
    wires.setAttribute('height', String(L.H));
    wires.setAttribute('aria-hidden', 'true');
    this.pic.append(wires);
    const partnerParts = new Set(ends.map((one) => one.end.part));
    let listed: HarnessRule[] = [];
    let openPlaced: PlacedCluster | null = null;
    L.clusters.forEach((placed, index) => {
      const source = view.clusters.find((one) => one.id === placed.id);
      const cat = source?.id ?? placed.id;
      const box = h('div', { class: `hp-cl hp-c-${cat}`, dataset: { key: `cl:${placed.id}` }, attrs: { role: 'group', 'aria-label': input[index]!.head }, style: { left: `${placed.box.x}px`, top: `${placed.box.y}px`, width: `${placed.box.w}px`, height: `${placed.box.h}px` } });
      const name = source ? source.name : input[index]!.head;
      box.append(h('span', { class: 'hp-cl-head', attrs: { 'aria-hidden': 'true' } }, name, source?.tokens ? h('span', { class: 'hp-n', title: 'Tokens it puts into the window at start, estimated from its text' }, `≈${tokenWords(source.tokens)}`) : null));
      for (const item of placed.items) {
        const left = item.x - placed.box.x - (CELL - 8) / 2;
        const top = item.y - placed.box.y - item.d / 2;
        const addition = adds.get(item.key);
        if (addition) {
          // Recommended, not there yet: dashed in the accent, with its sign.
          box.append(
            h(
              'span',
              { class: 'hp-ghost hp-new', dataset: { key: item.key }, title: `${addition.label} · ${addition.path} · to add`, style: { left: `${left}px`, top: `${top}px`, width: `${CELL - 8}px` }, attrs: { role: 'img', 'aria-label': `${addition.label}, recommended to add` } },
              h('span', { class: 'hp-mark', style: { width: `${item.d}px`, height: `${item.d}px` } }, h('i', { class: 'hp-badge', attrs: { 'aria-hidden': 'true' } }, '+')),
              h('span', { class: 'hp-label' }, addition.label),
            ),
          );
          continue;
        }
        const ghost = ghosts.get(item.key);
        if (ghost) {
          // Gone since: faint and dashed, its name still readable; it can be pointed at, not pressed.
          box.append(
            h(
              'span',
              { class: 'hp-ghost', dataset: { key: item.key }, title: `${ghost.label} · ${ghost.path} · gone since`, style: { left: `${left}px`, top: `${top}px`, width: `${CELL - 8}px` }, attrs: { role: 'img', 'aria-label': `${ghost.label}, gone since this version` } },
              h('span', { class: 'hp-mark', style: { width: `${item.d}px`, height: `${item.d}px` } }),
              h('span', { class: 'hp-label' }, ghost.label),
            ),
          );
          continue;
        }
        if (item.key.startsWith('agent:')) {
          const one = view.agents.find((a) => `agent:${a.id}` === item.key)!;
          const use = uses?.get(item.key);
          const said = useWords(use);
          // Never started: greyish, its eyes shut; not in the record: a dotted ring.
          const never = use !== undefined && 'n' in use && use.n === 0;
          box.append(
            h(
              'button',
              {
                class: `hp-char${never ? ' never' : ''}${use && 'none' in use ? ' none' : ''}${this.lit.has(item.key) ? ' lit' : ''}${travel?.added.has(item.key) ? ' added' : travel?.changed.has(item.key) ? ' changed' : ''}`,
                type: 'button',
                dataset: { key: item.key },
                title: [one.name, said, one.description].filter(Boolean).join('\n'),
                style: { left: `${left}px`, top: `${top}px`, width: `${CELL - 8}px` },
                attrs: { 'aria-label': `${one.name}, sub-agent${said ? `, ${said}` : ''}${one.description ? `: ${one.description}` : ''}. Put it at the centre.` },
                on: { click: () => this.centre(one.id) },
              },
              h('span', { class: 'hp-char-fig' }, placeFigure('child', this.who.team, 30, `hp-${one.id}`, never ? 'still' : 'ready'), rec?.marks.get(item.key) ? h('i', { class: `hp-badge s-${rec.marks.get(item.key)!}`, attrs: { 'aria-hidden': 'true' } }, rec.marks.get(item.key) === 'removed' ? '−' : rec.marks.get(item.key) === 'changed' ? '~' : '?') : null),
              h('span', { class: 'hp-label' }, one.name),
            ),
          );
          continue;
        }
        const part = source!.parts.find((one) => `part:${one.id}` === item.key)!;
        const open = this.part === part.id;
        const own = open && !travel ? (rows.get(part.id) ?? []) : [];
        const mark = travel?.added.has(part.id) ? 'added' : travel?.changed.has(part.id) ? 'changed' : null;
        const sign = rec?.marks.get(part.id) ?? null;
        const use = uses?.get(part.id);
        const said = useWords(use);
        const marks = [mark ? `${mark} in this version` : '', sign ? `recommended: ${sign === 'removed' ? 'to remove' : sign === 'changed' ? 'to change' : 'for you to decide'}` : '', part.broken && !travel ? 'its script is missing' : '', trouble.has(part.id) && !part.broken ? 'a line of it conflicts with another' : '', part.cut ? 'not read' : '', said].filter(Boolean);
        // How much it is used fills its pebble (per session in the range); never used: hollow, dashed; not in the record: dotted.
        const fill = use && 'n' in use && use.n > 0 ? Math.min(0.92, 0.36 + Math.log2(1 + use.n / Math.max(1, use.sessions)) * 0.2) : null;
        box.append(
          h(
            'button',
            {
              class: `hp-peb${open ? ' on' : ''}${part.cut ? ' cut' : ''}${use && 'n' in use && use.n === 0 ? ' never' : ''}${use && 'none' in use ? ' none' : ''}${this.lit.has(part.id) ? ' lit' : ''}${partnerParts.has(part.id) && !open ? ' partner' : ''}`,
              type: 'button',
              dataset: { key: item.key },
              title: [part.name, part.tokens ? `≈${tokenWords(part.tokens)} at start` : '', said].filter(Boolean).join(' · '),
              style: { left: `${left}px`, top: `${top}px`, width: `${CELL - 8}px` },
              attrs: { 'aria-label': `${part.name}, ${source!.name}${part.tokens ? `, about ${tokenWords(part.tokens)} tokens at start` : ''}${marks.length ? `, ${marks.join(', ')}` : ''}`, ...(part.rules.length > 0 || own.length > 0 ? { 'aria-expanded': String(open && own.length > 0) } : {}) },
              on: { click: () => this.openPart(part.id) },
            },
            h('span', { class: `hp-mark${mark ? ` ${mark}` : ''}${sign ? ` rec-${sign}` : ''}`, style: { width: `${item.d}px`, height: `${item.d}px`, ...(fill !== null && sign !== 'removed' ? { background: `color-mix(in srgb, var(--hp-c) ${Math.round(fill * 100)}%, var(--hp-ground))` } : {}) } }, trouble.has(part.id) ? h('i', { class: 'hp-trouble', attrs: { 'aria-hidden': 'true' } }) : null, mark ? h('i', { class: 'hp-badge', attrs: { 'aria-hidden': 'true' } }, mark === 'added' ? '+' : '~') : sign ? h('i', { class: `hp-badge s-${sign}`, attrs: { 'aria-hidden': 'true' } }, sign === 'removed' ? '−' : sign === 'changed' ? '~' : '?') : null),
            h('span', { class: 'hp-label' }, part.label),
          ),
        );
        if (open && placed.list && own.length > 0) {
          listed = own;
          openPlaced = placed;
          box.append(this.rulesList(part, own, links, placed.list, placed.box));
        }
      }
      this.pic.append(box);
    });
    // The face at the centre: the agent's own figure, its name and what it puts in at start.
    this.pic.append(
      h(
        'button',
        {
          class: `hp-face${this.card === 'face' ? ' on' : ''}`,
          type: 'button',
          dataset: { key: 'face' },
          title: agent ? `${agent.name} · ${shortenPath(agent.path, this.deps.home())}` : `${this.who.agent} · ${this.who.title}`,
          style: { left: `${L.face.box.x}px`, top: `${L.face.box.y}px`, width: `${L.face.box.w}px` },
          attrs: { 'aria-label': `${agent ? agent.name : this.who.agent}, about ${tokenWords(view.tokens)} tokens ${agent ? 'in its prompt' : 'at start'}` },
          on: { click: () => this.pressFace() },
        },
        agent ? placeFigure('child', this.who.team, FACE, `hp-c-${agent.id}`) : this.leadFace(FACE),
        h('span', { class: 'hp-face-name' }, agent ? agent.name : this.who.agent),
        h('span', { class: 'hp-face-n', title: agent ? 'Tokens of its own prompt, estimated from its file' : 'Tokens the harness puts into the window at every start, estimated from its files' }, `≈${tokenWords(view.tokens)}`),
      ),
    );
    if (agent) {
      this.pic.append(
        h(
          'button',
          { class: 'hp-back', type: 'button', dataset: { key: 'back' }, title: `Back to ${this.who.agent}`, on: { click: () => this.centre('lead') } },
          placeFigure(this.who.level, this.who.team, 20, `hp-back-${this.threadId ?? ''}`),
          h('span', {}, '‹ lead'),
        ),
      );
    }
    const list = (openPlaced as PlacedCluster | null)?.list ?? null;
    if (list && this.rule !== null) this.drawLinks(ends, spots, listed, list, (openPlaced as PlacedCluster | null)?.band ?? null, L, backBox, wires, cardOf);
    if (animate) this.glide(before, L);
    if (focused) this.pic.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  private rulesList(part: PlacePart, listed: HarnessRule[], links: PlaceLink[], list: Box, box: Box): HTMLElement {
    const ul = h('ul', { class: 'hp-rules', attrs: { 'aria-label': `The list items of ${part.label}` }, style: { left: `${list.x - box.x}px`, top: `${list.y - box.y}px`, width: `${list.w}px` } });
    for (const rule of listed) {
      const n = links.filter((link) => (link.a.part === part.id && link.a.line === rule.line) || (link.b.part === part.id && link.b.line === rule.line)).length;
      const on = this.rule === rule.line;
      ul.append(
        h(
          'li',
          {},
          h(
            'button',
            {
              class: `hp-rule${on ? ' on' : ''}${n > 0 ? ' linked' : ''}`,
              type: 'button',
              dataset: { key: lineKey(part.id, rule.line) },
              title: rule.text,
              attrs: { 'aria-pressed': String(on), 'aria-label': `${rule.text} (${rule.kind}, line ${rule.line}${n > 0 ? `, ${n} ${n === 1 ? 'link' : 'links'}` : ''})` },
              on: { click: () => this.openRule(part.id, rule.line) },
            },
            h('span', { class: 'hp-rule-k' }, rule.kind),
            h('span', { class: 'hp-rule-t' }, rule.text),
            n > 0 ? h('span', { class: 'hp-rule-n' }, String(n)) : null,
          ),
        ),
      );
    }
    const more = part.ruleTotal - part.rules.length;
    if (more > 0) ul.append(h('li', { class: 'hp-more' }, `+${more} more in the file`));
    return ul;
  }

  /**
   * The selected line's links, drawn: a link within the same list as a bracket in its gutter with the relation's word; a
   * link to another part as a card (where `spots` found room beside the partner's pebble, else in the band above the
   * list), its line taking the way that crosses the fewest words, every line under the words.
   */
  private drawLinks(ends: Array<{ link: PlaceLink; end: { part: string; line: number } }>, spots: Array<Box | null>, listed: HarnessRule[], list: Box, band: Box | null, L: PlaceLayout, more: Box[], wires: SVGSVGElement, cardOf: (end: { part: string; line: number }) => { w: number; h: number; words: string; label: string }): void {
    const at = listed.findIndex((one) => one.line === this.rule);
    if (at < 0) return;
    const from = rowBox(list, at);
    const { hard, soft } = boxesOf(L, more);
    const placed: Box[] = spots.filter((one): one is Box => one !== null);
    const path = (d: string): void => {
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('class', 'hp-wire');
      p.setAttribute('d', d);
      wires.append(p);
    };
    let away = 0;
    let slot = 0;
    for (const { link, end } of ends) {
      if (end.part === this.part) {
        const index = listed.findIndex((one) => one.line === end.line);
        if (index < 0) continue;
        const word = { w: textWidth(REL_WORD, 11) + 16, h: 18 };
        const b = bracket(from, rowBox(list, index), list, L.W, word);
        path(b.d);
        this.pic.append(h('span', { class: 'hp-relword', style: { left: `${b.at.x}px`, top: `${b.at.y}px` } }, REL_WORD));
        continue;
      }
      const card = cardOf(end);
      let box = spots[away++] ?? null;
      let inBand = false;
      if (!box && band && slot * BAND_ROW < band.h) {
        box = { x: band.x, y: band.y + slot++ * BAND_ROW, w: band.w, h: card.h };
        inBand = true;
      }
      if (!box) {
        const pebble = L.clusters.flatMap((one) => one.items).find((one) => one.key === `part:${end.part}`);
        if (!pebble) continue;
        box = placeCard({ x: pebble.x, y: pebble.y, r: pebble.d / 2 }, card, hard, soft, placed, { W: L.W, H: L.H });
        placed.push(box);
      }
      this.pic.append(
        h(
          'button',
          {
            class: 'hp-partner',
            type: 'button',
            dataset: { key: `link:${end.part}:${end.line}` },
            title: link.why,
            style: { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px` },
            attrs: { 'aria-label': `${REL_WORD} ${card.words}, in ${card.label}` },
            on: { click: () => this.selectRule(end.part, end.line) },
          },
          h('span', { class: 'hp-partner-rel' }, h('b', {}, REL_WORD), ` · ${card.label}`),
          h('span', { class: 'hp-partner-t' }, card.words),
        ),
      );
      if (inBand) {
        path(bracket(from, box, list, L.W, { w: 0, h: 0 }).d);
        continue;
      }
      const route = routeWire(from, box, hard, list);
      path(route.d);
      // A word the line still crosses gets a plate of the ground under it, so that the line goes under it.
      for (const index of route.crossed) {
        const key = hard[index]?.key;
        if (!key) continue;
        const word = key.startsWith('head:') ? this.pic.querySelector(`[data-key="${CSS.escape(`cl:${key.slice(5)}`)}"] > .hp-cl-head`) : this.pic.querySelector(`[data-key="${CSS.escape(key)}"] > .hp-label`);
        word?.classList.add('plated');
      }
    }
  }

  /** A part's rows as the picture lists them: its list items, and any line a link ends on. */
  private rowsOf(view: PlaceView, part: string): HarnessRule[] {
    return linksOf(view, this.conflicts).rows.get(part) ?? [];
  }

  /** Parts and the face move to their new places (FLIP), only for a press of the pointer and for those who want motion. */
  private glide(before: PlaceLayout | null, after: PlaceLayout): void {
    if (!before || keyboardDriven() || prefersReducedMotion() || before.W !== after.W) return;
    const was = new Map(before.clusters.map((one) => [`cl:${one.id}`, one.box]));
    was.set('face', before.face.box);
    const now = new Map(after.clusters.map((one) => [`cl:${one.id}`, one.box]));
    now.set('face', after.face.box);
    for (const [key, box] of now) {
      const old = was.get(key);
      if (!old) continue;
      const dx = old.x - box.x;
      const dy = old.y - box.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      this.pic.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], { duration: 240, easing: EASE_OUT });
    }
    const rules = this.pic.querySelector<HTMLElement>('.hp-rules');
    rules?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.base, easing: 'ease-out', delay: 80, fill: 'backwards' });
  }

  /** The lead's face at the centre, with what its children do now turning round it (moons and dust; still for those who asked for less motion). */
  private leadFace(size: number): HTMLElement {
    const figure = placeFigure(this.who.level, this.who.team, size, `hp-lead-${this.threadId ?? ''}`, 'ready', this.who.orbit ?? []);
    this.faceFig = figure;
    this.orbitSig = (this.who.orbit ?? []).map((mark) => `${mark.kind}${mark.kid ?? ''}`).join(',');
    return figure;
  }

  private pressFace(): void {
    this.part = null;
    this.rule = null;
    this.card = this.card === 'face' ? null : 'face';
    this.drawPicture(true);
    this.drawCard();
  }

  // ----- the card at the top of the column -------------------------------------------------------------------------

  private drawCard(): void {
    clear(this.cardEl);
    const view = this.view();
    const close = h('button', { class: 'iconbtn sm hp-x', type: 'button', title: 'Close', on: { click: () => this.closeCard() } }, icon('x', 12));
    let body: HTMLElement[] | null = null;
    const part = view?.clusters.flatMap((one) => one.parts).find((one) => one.id === this.part) ?? null;
    if (view && this.card === 'rule' && part && this.rule !== null) body = this.ruleCard(view, part, this.rule, close);
    else if (view && this.card === 'part' && part) body = this.partCard(part, close);
    else if (view && this.card === 'face') body = this.faceCard(view, close);
    this.cardEl.hidden = body === null;
    if (!body) return;
    this.cardEl.setAttribute('aria-label', this.card === 'rule' ? 'The line' : this.card === 'part' ? (part?.name ?? '') : 'The agent');
    this.cardEl.append(...body);
    if (!keyboardDriven() && !prefersReducedMotion()) this.cardEl.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 160, easing: EASE_OUT });
  }

  private closeCard(): void {
    const key = this.card === 'rule' && this.part && this.rule !== null ? lineKey(this.part, this.rule) : this.part ? `part:${this.part}` : 'face';
    this.card = null;
    this.rule = null;
    this.part = null;
    this.drawPicture(true);
    this.drawCard();
    this.focusKey(key.startsWith('rule:') ? `part:${key.split(':')[1]}` : key);
  }

  private stats(...said: Array<string | null | false>): HTMLElement {
    return h('p', { class: 'hp-stats' }, ...said.filter((one): one is string => typeof one === 'string' && one !== '').map((one) => h('span', {}, one)));
  }

  private edit(file: string, line?: number): HTMLElement {
    return h('div', { class: 'hp-acts' }, h('button', { class: 'btn sm', type: 'button', title: file, on: { click: () => void this.openFile(file, line) } }, 'Edit'));
  }

  private partCard(part: PlacePart, close: HTMLElement): HTMLElement[] {
    const home = this.deps.home();
    const counts = part.counts ? [part.counts.allow ? `${part.counts.allow} allow` : '', part.counts.ask ? `${part.counts.ask} ask` : '', part.counts.deny ? `${part.counts.deny} refuse` : ''].filter(Boolean).join(' · ') : '';
    const where = part.path ?? (part.cat === 'plugins' ? null : part.detail);
    return [
      h('div', { class: 'hp-card-head' }, h('h2', { class: 'hp-card-title' }, part.name), close),
      where ? h('p', { class: 'hp-path' }, shortenPath(where, home)) : null,
      this.stats(
        part.tokens ? `≈${tokenWords(part.tokens)} at start` : null,
        part.bytes !== null && part.cat !== 'servers' ? sizeWords(part.bytes) : null,
        part.events.length > 0 ? part.events.map(eventWords).join(', ') : null,
        counts || null,
        part.cat === 'plugins' ? part.detail : null,
        part.broken ? 'script missing' : null,
        part.cut ? 'not read' : null,
      ),
      this.givenRows(part),
      this.useChip(part.id),
      this.versionChip(part.id),
      part.path ? this.edit(part.path) : null,
    ].filter((one): one is HTMLElement => one !== null);
  }

  /**
   * What was allowed beyond once from this project's conversations (shared/approval-reach.ts): each with its rule, how
   * far it reaches, where it is kept and when; Forget takes it back by the same path as the receipt's Undo. Mozel's own
   * rules for Codex stand among them. Null for every other part.
   */
  private givenRows(part: PlacePart): HTMLElement | null {
    if (part.given.length === 0) return null;
    const now = Date.now();
    const when = (at: number): string => {
      const minutes = Math.max(0, Math.round((now - at) / 60_000));
      if (minutes < 1) return 'just now';
      if (minutes < 60) return `${minutes} min ago`;
      const hours = Math.round(minutes / 60);
      if (hours < 24) return `${hours} h ago`;
      const days = Math.round(hours / 24);
      return `${days} ${days === 1 ? 'day' : 'days'} ago`;
    };
    return h(
      'ul',
      { class: 'hp-given', attrs: { 'aria-label': 'Allowed from conversations' } },
      ...part.given.map((row) =>
        h(
          'li',
          { class: 'hp-gv', dataset: { leave: row.id } },
          h('span', { class: 'hp-gv-rule' }, row.rule),
          h('span', { class: 'hp-gv-where' }, `${reachWords(row.reach)} · ${row.where}`),
          h('span', { class: 'hp-gv-when' }, when(row.at)),
          h(
            'button',
            {
              class: 'btn sm ghost hp-gv-forget',
              type: 'button',
              title: row.by === 'mozel' || row.where === 'Mozel’s rule' ? 'Forget this rule of Mozel’s' : 'Take this leave back: the rule is removed where it was written',
              on: {
                click: () =>
                  void api
                    .invoke('approvals:forget', { leaveId: row.id })
                    .then(() => this.load())
                    .catch((error: unknown) => this.deps.report(error)),
              },
            },
            'Forget',
          ),
        ),
      ),
    );
  }

  /** Over the picture while a recommendation is drawn: each sign with its count, the tokens before and after, a way out. */
  private drawLegend(rec: HarnessRecommendation | null): void {
    clear(this.legendEl);
    this.legendEl.hidden = rec === null;
    if (!rec) return;
    const kinds: ChangeKind[] = ['remove', 'add', 'change', 'keep-question'];
    for (const kind of kinds) {
      const n = rec.changes.filter((one) => one.kind === kind).length;
      if (n > 0) this.legendEl.append(h('span', { class: 'hp-lg', title: `${n} ${SIGN_WORDS[kind]}` }, h('i', { class: `hp-op op-${kind}`, attrs: { 'aria-hidden': 'true' } }, SIGN[kind]), String(n)));
    }
    this.legendEl.append(
      h('span', { class: 'hp-lg-t', title: 'Tokens at start now, and after the changes as the agent estimates them' }, `≈${tokenWords(rec.before)} → ≈${tokenWords(rec.after)}`),
      h('button', { class: 'iconbtn sm hp-x', type: 'button', title: 'Close the recommendation', on: { click: () => this.showRec(null) } }, icon('x', 12)),
    );
  }

  /** At a version: whether it added or changed this part's file. */
  private versionChip(id: string): HTMLElement | null {
    const travel = this.atVersion();
    const mark = travel?.added.has(id) ? 'added in this version' : travel?.changed.has(id) ? 'changed in this version' : null;
    return mark ? h('p', { class: 'hp-stats' }, h('span', {}, mark)) : null;
  }

  /** How often a part (or a sub-agent, `agent:<id>`) was used in the range, as a chip; why, where the record cannot say. */
  private useChip(id: string): HTMLElement | null {
    const view = this.view();
    const use = view ? this.usesOf(view)?.get(id) : undefined;
    if (!use) return null;
    return h('p', { class: 'hp-stats hp-use' }, h('span', { class: 'none' in use ? 'none' : use.n === 0 ? 'never' : '', title: 'none' in use ? use.why : `In ${RANGE_WORDS[this.range]} of Mozel’s record` }, useWords(use)));
  }

  /** What the counts and tokens are read over: the last session, seven days, all of Mozel's record. */
  private rangeChips(): HTMLElement {
    const row = h('div', { class: 'hp-range', attrs: { role: 'radiogroup', 'aria-label': 'Counted over' } });
    for (const range of ['last', 'week', 'all'] as const) {
      const on = this.range === range;
      row.append(h('button', { class: `hp-range-b${on ? ' on' : ''}`, type: 'button', dataset: { key: `range:${range}` }, attrs: { role: 'radio', 'aria-checked': String(on) }, on: { click: () => this.setRange(range) } }, RANGE_WORDS[range]));
    }
    return row;
  }

  private setRange(range: UseRange): void {
    if (range === this.range) return;
    this.range = range;
    this.asked.clear();
    this.drawPicture(false);
    this.drawCard();
    this.drawChat();
    this.cardEl.querySelector<HTMLElement>(`[data-key="range:${range}"]`)?.focus({ preventScroll: true });
  }

  /** The tokens of the range, as the programs reported them (nothing estimated), and what was used. */
  private tokenGrid(): HTMLElement[] {
    if (!this.use) return [h('p', { class: 'hp-quiet', attrs: { role: 'status' } }, 'Reading the record…')];
    const threads = inRange(this.use, this.range);
    const stats = tokenStats(threads);
    const pair = (value: { input: number; output: number } | null): string => (value ? `${tokenWords(value.input)} in · ${tokenWords(value.output)} out` : '—');
    const rows: Array<[string, string, string]> = [
      ['session', pair(stats.session), 'The median of each conversation’s tokens, in and out, as its program reported them'],
      ['turn', pair(stats.turn), 'The median of each turn’s tokens, as its program reported them'],
      ['context', stats.context ? `${tokenWords(stats.context.used)} / ${tokenWords(stats.context.window)}` : '—', 'The largest context a conversation last reported, of its window'],
    ];
    if (stats.cached !== null) rows.push(['cached', `${Math.round(stats.cached * 100)} %`, 'Of what went in, the share read from the cache, as the programs reported it']);
    const used: Array<[number, string]> = [...stats.verbs.map((one): [number, string] => [one.n, one.verb]), ...(stats.denied > 0 ? [[stats.denied, 'denied'] as [number, string]] : [])];
    return [
      this.rangeChips(),
      h('p', { class: 'hp-path' }, `${stats.sessions} ${stats.sessions === 1 ? 'session' : 'sessions'}${stats.first !== null ? ` · ${dayWords(stats.first, stats.last)}` : ''} · ${stats.turns} ${stats.turns === 1 ? 'turn' : 'turns'}`),
      h('dl', { class: 'hp-grid' }, ...rows.flatMap(([key, value, title]) => [h('dt', {}, key), h('dd', { title }, value)])),
      used.length > 0 ? h('p', { class: 'hp-used' }, ...used.map(([n, verb]) => h('span', {}, h('b', {}, String(n)), ` ${verb}`))) : null,
    ].filter((one): one is HTMLElement => one !== null);
  }

  private ruleCard(view: PlaceView, part: PlacePart, line: number, close: HTMLElement): HTMLElement[] {
    const rule = this.rowsOf(view, part.id).find((one) => one.line === line);
    const { links } = linksOf(view, this.conflicts);
    const parts = view.clusters.flatMap((one) => one.parts);
    const mine = links.filter((link) => (link.a.part === part.id && link.a.line === line) || (link.b.part === part.id && link.b.line === line));
    const back = h('button', { class: 'hp-card-back', type: 'button', on: { click: () => this.back() } }, `‹ ${part.label}`);
    const source = rule?.source ?? '';
    const rows = mine.map((link) => {
      const other = link.a.part === part.id && link.a.line === line ? link.b : link.a;
      const partner = parts.find((one) => one.id === other.part);
      const words = this.rowsOf(view, other.part).find((one) => one.line === other.line)?.text ?? `line ${other.line}`;
      return h(
        'li',
        {},
        h('button', { class: 'hp-rel', type: 'button', on: { click: () => this.selectRule(other.part, other.line) } }, h('b', {}, REL_WORD), ' ', h('q', {}, words), ' ', h('small', {}, `${partner?.label ?? ''}:${other.line}`)),
        link.why ? h('p', { class: 'hp-why' }, link.why) : null,
      );
    });
    return [
      h('div', { class: 'hp-card-head' }, back, close),
      h('p', { class: 'hp-path' }, `${part.path ? fileName(part.path) : part.label}:${line}`, source ? h('span', { title: 'Tokens of the line, estimated' }, ` · ≈${tokenWords(Math.max(1, Math.round(source.length / 4)))}`) : null),
      source ? h('pre', { class: 'hp-src' }, h('span', { class: 'hp-ln', attrs: { 'aria-hidden': 'true' } }, String(line)), source) : null,
      rows.length > 0 ? h('ul', { class: 'hp-rels' }, ...rows) : null,
      part.path ? this.edit(part.path, line) : null,
    ].filter((one): one is HTMLElement => one !== null);
  }

  private faceCard(view: PlaceView, close: HTMLElement): HTMLElement[] {
    const agent = this.agentAt();
    const map = this.map!;
    const home = this.deps.home();
    if (agent) {
      return [
        h('div', { class: 'hp-card-head' }, h('h2', { class: 'hp-card-title' }, agent.name), close),
        h('p', { class: 'hp-path' }, shortenPath(agent.path, home)),
        agent.description ? h('p', { class: 'hp-desc' }, agent.description) : null,
        this.stats(`≈${tokenWords(agent.tokens)} its prompt`, agent.model, agent.tools.length ? `${agent.tools.length} ${agent.tools.length === 1 ? 'tool' : 'tools'}` : null, agent.skills.length ? `${agent.skills.length} ${agent.skills.length === 1 ? 'skill' : 'skills'}` : null),
        this.use ? this.rangeChips() : null,
        this.useChip(agent.id),
        this.use ? h('dl', { class: 'hp-grid' }, h('dt', {}, 'per run'), h('dd', { title: 'Mozel’s record keeps no sub-agent’s own tokens' }, 'not in the record')) : null,
        this.edit(agent.path),
      ].filter((one): one is HTMLElement => one !== null);
    }
    const travel = this.atVersion();
    if (travel) {
      // A version: its commit, who made it where that is told, what it touched.
      const { version } = travel;
      return [
        h('div', { class: 'hp-card-head' }, h('h2', { class: 'hp-card-title' }, version.subject), close),
        h('p', { class: 'hp-path' }, `${version.short} · ${dayOf(version.at)} · ${version.author}`),
        this.stats(`≈${tokenWords(version.tokens)} at start`, `${version.files.length} ${version.files.length === 1 ? 'file' : 'files'}`, version.who === 'agent' ? 'an agent' : null),
        version.whyWho ? h('p', { class: 'hp-why' }, version.whyWho) : null,
      ].filter((one): one is HTMLElement => one !== null);
    }
    const context = map.context && map.context.window > 0 ? map.context : null;
    return [
      h('div', { class: 'hp-card-head' }, h('h2', { class: 'hp-card-title' }, this.who.agent), close),
      h('p', { class: 'hp-path' }, shortenPath(map.cwd, home)),
      this.stats(`≈${view.tokens.toLocaleString('en-US')} at start`, context ? `${tokenWords(context.used)} of ${tokenWords(context.window)} in use` : null),
      ...this.tokenGrid(),
    ];
  }

  private async openFile(file: string, line?: number): Promise<void> {
    if (!this.threadId) return;
    try {
      await api.invoke('agent:open-file', { threadId: this.threadId, path: file, ...(line ? { line } : {}) });
    } catch (error) {
      this.deps.report(error);
    }
  }

  // ----- the conversation with Mozel -------------------------------------------------------------------------------

  private drawChat(): void {
    const keep = this.log.scrollTop;
    // What had the keyboard in the conversation has it again after it is drawn anew (by its place among the controls).
    const pool = (): HTMLElement[] => [...this.col.querySelectorAll<HTMLElement>('.hp-log button, .hp-log summary, .hp-chips button')];
    const had = document.activeElement instanceof HTMLElement && this.col.contains(document.activeElement) && document.activeElement !== this.field ? pool().indexOf(document.activeElement) : -1;
    clear(this.log);
    clear(this.chips);
    const view = this.view();
    const map = this.map;
    const asking = this.turns.some((one) => one.state === 'asking');
    this.field.disabled = !map || !map.canAsk || asking;
    this.send.disabled = this.field.disabled;
    this.field.placeholder = map && !map.canAsk ? 'Mozel cannot ask this agent yet' : 'Say what should change…';
    const travel = this.atVersion();
    if (view && map && travel) {
      // At a version: its own figures, and the sessions that began while it stood.
      const { version, index } = travel;
      const previous = index > 0 ? this.history!.versions[index - 1]! : null;
      const period = periodOf(this.history!, index, this.use?.now ?? Date.now());
      const after = this.use ? threadsIn(this.use.threads, period.from, period.to).length : null;
      const never = neverUsed(this.usesOf(view) ?? new Map());
      this.log.append(
        h(
          'div',
          { class: 'hp-said hp-hello' },
          h('p', { class: 'hp-big' }, h('b', {}, `≈${version.tokens.toLocaleString('en-US')}`), ' tokens at every start', previous ? h('span', { class: 'hp-mono' }, ` (${signed(version.tokens - previous.tokens)})`) : null),
          h('p', {}, h('span', { class: 'hp-mono' }, version.short), ` · ${dayOf(version.at)}${version.who === 'agent' ? ' · an agent' : ''}`),
          after !== null ? h('p', { class: 'hp-sessions' }, after === 0 ? 'no session after it' : `${after} ${after === 1 ? 'session' : 'sessions'} after it`) : null,
          never.length > 0 && after ? h('p', {}, h('button', { class: 'hp-link', type: 'button', on: { click: () => this.light(never) } }, `${never.length} never used`)) : null,
        ),
      );
    } else if (view && map) {
      const { links } = linksOf(view, this.conflicts);
      const broken = view.clusters.flatMap((one) => one.parts).filter((one) => one.broken);
      const linked = [...new Set(links.flatMap((one) => [one.a.part, one.b.part]))];
      const agent = this.agentAt();
      const lights: HTMLElement[] = [];
      if (broken.length > 0) lights.push(h('button', { class: 'hp-link', type: 'button', on: { click: () => this.light(broken.map((one) => one.id)) } }, `${broken.length} broken`));
      if (links.length > 0) lights.push(h('button', { class: 'hp-link', type: 'button', on: { click: () => this.light(linked) } }, `${links.length} ${links.length === 1 ? 'conflict' : 'conflicts'}`));
      // From the record: the sessions of the range, and what was never used in them.
      const uses = this.usesOf(view);
      const never = uses ? neverUsed(uses) : [];
      if (never.length > 0) lights.unshift(h('button', { class: 'hp-link', type: 'button', on: { click: () => this.light(never) } }, `${never.length} never used`));
      const stats = this.use ? tokenStats(inRange(this.use, this.range)) : null;
      this.log.append(
        h(
          'div',
          { class: 'hp-said hp-hello' },
          h('p', { class: 'hp-big' }, h('b', {}, `≈${view.tokens.toLocaleString('en-US')}`), agent ? ' tokens, its prompt' : ' tokens at every start'),
          h('p', {}, countWords(view)),
          stats && stats.sessions > 0 ? h('p', { class: 'hp-sessions' }, `${stats.sessions} ${stats.sessions === 1 ? 'session' : 'sessions'}${stats.first !== null ? ` · ${dayWords(stats.first, stats.last)}` : ''}${this.range === 'all' ? '' : ` · ${RANGE_WORDS[this.range]}`}`) : null,
          lights.length > 0 ? h('p', {}, ...lights.flatMap((one, index) => (index > 0 ? [' · ', one] : [one]))) : null,
        ),
      );
    }
    for (const turn of this.turns) this.log.append(...this.turnView(turn));
    // Answered from the numbers here (no agent is asked); each offered until it is asked (again after the page, the range
    // or the version changes). At a version: what changed in it, and how it compares with now.
    const chip = (words: string, run: () => void): void => {
      if (!this.asked.has(words)) this.chips.append(h('button', { class: 'hp-chip', type: 'button', on: { click: run } }, words));
    };
    if (travel) {
      chip(CHANGED_WORDS, () => this.ask(CHANGED_WORDS));
      chip(COMPARE_WORDS, () => this.ask(COMPARE_WORDS));
    } else {
      if (view && this.use) chip(NEVER_WORDS, () => this.ask(NEVER_WORDS));
      if (view && view.tokens > 0) chip(COST_WORDS, () => this.ask(COST_WORDS));
      if (map?.canAsk && !this.turns.some((one) => one.kind === 'check' && one.state === 'asking')) chip(CHECK_WORDS, () => void this.check());
      // Asked of the agent, once and reading only, on this press only.
      if (map?.canAsk && this.at === 'lead' && !this.turns.some((one) => one.kind === 'rec' && one.state === 'asking')) chip(RECOMMEND_WORDS, () => void this.recommend());
    }
    // A fresh conversation keeps its chips under the first message; once asked, they stand above the field.
    const fresh = this.turns.length === 0;
    this.col.classList.toggle('fresh', fresh);
    if (fresh && this.chips.childElementCount > 0) this.log.append(this.chips);
    else this.log.after(this.chips);
    // A new turn scrolls into sight at its question; any other redraw keeps the reader's place.
    if (this.turns.length > this.told || this.reveal) {
      const last = [...this.log.querySelectorAll<HTMLElement>('.hp-you')].at(-1);
      this.log.scrollTop = last ? last.offsetTop - this.log.offsetTop - 8 : this.log.scrollHeight;
    } else this.log.scrollTop = keep;
    this.told = this.turns.length;
    this.reveal = false;
    this.scrolls.log = this.log.scrollTop;
    if (had >= 0) (pool()[had] ?? this.log).focus({ preventScroll: true });
  }

  private light(ids: string[]): void {
    const was = this.at;
    this.lit = new Set(ids);
    this.part = null;
    this.rule = null;
    this.card = null;
    this.at = 'lead';
    this.drawPicture(true);
    this.drawCard();
    if (this.at !== was) this.drawChat();
  }

  private turnView(turn: Turn): HTMLElement[] {
    const you = (words: string): HTMLElement => h('div', { class: 'hp-you' }, h('p', {}, words));
    const said = (...children: Array<Node | string | null>): HTMLElement => h('div', { class: 'hp-said' }, ...children);
    if (turn.kind === 'rec') {
      const head = you(RECOMMEND_WORDS);
      if (turn.state === 'asking') return [head, said(h('p', { class: 'hp-wait', attrs: { role: 'status' } }, `Asking ${this.who.agent}…`))];
      if (turn.state === 'failed') return [head, said(h('p', { attrs: { role: 'alert' } }, turn.error))];
      return [head, this.recView(turn)];
    }
    if (turn.kind === 'ask') {
      const show = turn.lights.length > 0 ? h('button', { class: 'hp-link', type: 'button', on: { click: () => this.light(turn.lights) } }, 'show') : null;
      return [you(turn.words), said(h('p', {}, turn.said, show ? ' ' : null, show))];
    }
    if (turn.kind === 'check') {
      const head = you(CHECK_WORDS);
      if (turn.state === 'asking') return [head, said(h('p', { class: 'hp-wait', attrs: { role: 'status' } }, 'Checking…'))];
      if (turn.state === 'failed') return [head, said(h('p', { attrs: { role: 'alert' } }, turn.error))];
      if (turn.state !== 'done') return [head];
      if (turn.found.length === 0) return [head, said(h('p', {}, 'No conflicts found.'))];
      const pairs = turn.found.map((one) => {
        const go = (file: string, line: number | undefined): void => {
          const part = this.map ? placeOf(this.map, this.plugins).clusters.flatMap((c) => c.parts).find((p) => p.path === file) : undefined;
          if (part && line !== undefined) this.selectRule(part.id, line);
        };
        const fix = h('button', { class: 'btn sm', type: 'button' }, 'Fix…');
        fix.addEventListener('click', () => {
          this.field.value = `Resolve this contradiction: ${one.why} (“${one.quoteA}” in ${fileName(one.fileA)}, “${one.quoteB}” in ${fileName(one.fileB)}).`;
          this.grow();
          this.field.focus();
        });
        return h(
          'li',
          { class: 'hp-pair' },
          h('button', { class: 'hp-quote', type: 'button', on: { click: () => go(one.fileA, one.lineA) } }, h('q', {}, one.quoteA), ' ', h('small', {}, `${fileName(one.fileA)}${one.lineA ? `:${one.lineA}` : ''}`)),
          h('span', { class: 'hp-pair-rel' }, REL_WORD),
          h('button', { class: 'hp-quote', type: 'button', on: { click: () => go(one.fileB, one.lineB) } }, h('q', {}, one.quoteB), ' ', h('small', {}, `${fileName(one.fileB)}${one.lineB ? `:${one.lineB}` : ''}`)),
          h('p', { class: 'hp-why' }, one.why),
          h('div', { class: 'hp-acts' }, fix),
        );
      });
      return [head, said(h('p', {}, h('b', {}, `${turn.found.length} ${turn.found.length === 1 ? 'conflict' : 'conflicts'}`)), h('ul', { class: 'hp-pairs' }, ...pairs))];
    }
    const head = you(turn.words ?? '');
    if (turn.state === 'asking') return [head, said(h('p', { class: 'hp-wait', attrs: { role: 'status' } }, `Asking ${this.who.agent}…`))];
    if (turn.state === 'failed') return [head, said(h('p', { attrs: { role: 'alert' } }, turn.error))];
    if (turn.state === 'dropped') return [head, said(h('p', { class: 'hp-quiet' }, 'Discarded.'))];
    if (turn.state === 'applied') {
      return [
        head,
        said(
          h('p', { attrs: { role: 'status' } }, `Applied to ${fileName(turn.file)}.`),
          turn.restarted ? h('p', { class: 'hp-quiet' }, 'Restarted: it reads the new words with your next message.') : h('div', { class: 'hp-acts' }, h('button', { class: 'btn sm', type: 'button', on: { click: () => void this.restart(turn) } }, 'Restart the agent')),
        ),
      ];
    }
    if (turn.state !== 'proposed') return [head];
    const { proposal } = turn;
    return [
      head,
      said(
        diffView(proposal.diff),
        h('p', { class: 'hp-where' }, h('button', { class: 'hp-file', type: 'button', title: proposal.edit.file, on: { click: () => void this.openFile(proposal.edit.file) } }, fileName(proposal.edit.file)), proposal.edit.why ? ` · ${proposal.edit.why}` : ''),
        proposal.widens.length > 0 ? h('div', { class: 'hp-widen', attrs: { role: 'note', 'aria-label': 'What this change allows' } }, icon('shield', 12), h('ul', {}, ...proposal.widens.map((one) => h('li', {}, one)))) : null,
        h(
          'div',
          { class: 'hp-acts' },
          h('button', { class: 'btn primary sm', type: 'button', on: { click: () => void this.apply(turn) } }, proposal.widens.length > 0 ? 'Allow and Apply' : 'Apply'),
          h('button', { class: 'btn sm', type: 'button', on: { click: () => this.discard(turn) } }, 'Discard'),
        ),
      ),
    ];
  }

  /** A question the page answers from its own numbers: what was never used in the range, what costs most at start. */
  private ask(words: string): void {
    const view = this.view();
    if (!view) return;
    const parts = view.clusters.flatMap((cluster) => cluster.parts.map((part) => ({ part, cluster })));
    const KIND: Record<string, string> = { skills: 'skill', commands: 'command', servers: 'MCP server', prompt: 'sub-agent' };
    let said: string;
    let lights: string[];
    const travel = this.atVersion();
    if (travel && words === CHANGED_WORDS) {
      const { version } = travel;
      const lines = version.files.map((file) => `${file.path} ${file.change === 'added' ? 'added' : file.change === 'deleted' ? 'deleted' : file.plus === null ? 'changed' : `+${file.plus} −${file.minus}`}`);
      lights = [...travel.added, ...travel.changed];
      said = `“${version.subject}” · ${lines.join(' · ')}${version.whyWho ? ` · ${version.whyWho}` : ''}`;
    } else if (travel && words === COMPARE_WORDS) {
      const c = compareWithNow(this.history!, travel.index, this.use?.threads ?? [], this.use?.now ?? Date.now());
      const d = c.tokens.now - c.tokens.then;
      const verdict = { lighter: 'Lighter per session since.', heavier: 'Heavier per session since.', same: 'About the same per session.', few: 'Few sessions: no verdict.' }[c.verdict];
      lights = [];
      said = `≈${tokenWords(c.tokens.then)} → ≈${tokenWords(c.tokens.now)} at start (${signed(d)}). ${c.sessions.then} ${c.sessions.then === 1 ? 'session' : 'sessions'} while it stood, ${c.sessions.now} since the newest version. ${verdict}`;
      this.comparing = true;
      this.drawBand();
    } else if (words === NEVER_WORDS) {
      const uses = this.usesOf(view) ?? new Map<string, PartUse>();
      lights = neverUsed(uses);
      const named = lights.map((id) => {
        const agent = view.agents.find((one) => `agent:${one.id}` === id);
        if (agent) return `${agent.name} (sub-agent)`;
        const found = parts.find((one) => one.part.id === id);
        return found ? `${found.part.label} (${KIND[found.cluster.id] ?? found.cluster.name})` : id;
      });
      const kept = [...new Set(parts.filter((one) => 'none' in (uses.get(one.part.id) ?? { n: 0 })).map((one) => one.cluster.name))];
      said = `${lights.length > 0 ? `${lights.length} never used, ${RANGE_WORDS[this.range]}: ${named.join(', ')}.` : `Each part that is counted was used, ${RANGE_WORDS[this.range]}.`}${kept.length > 0 ? ` Not in the record: ${kept.join(', ')}.` : ''}`;
    } else {
      const top = parts
        .filter((one) => (one.part.tokens ?? 0) > 0)
        .sort((a, b) => (b.part.tokens ?? 0) - (a.part.tokens ?? 0))
        .slice(0, 3);
      lights = top.map((one) => one.part.id);
      said = top.length > 0 ? `Of ≈${view.tokens.toLocaleString('en-US')} at every start: ${top.map((one) => `${one.part.label} ≈${tokenWords(one.part.tokens ?? 0)} (${Math.round(((one.part.tokens ?? 0) / Math.max(1, view.tokens)) * 100)} %)`).join(', ')}.` : 'Nothing here is counted at start.';
    }
    this.turns.push({ kind: 'ask', words, state: 'done', said, lights });
    this.asked.add(words);
    this.drawChat();
    this.keepKeyboard();
  }

  /** The chip that was pressed is gone once asked: the keyboard goes to the next one, else to the conversation, within the page. */
  private keepKeyboard(): void {
    if (this.el.contains(document.activeElement) && document.activeElement !== document.body) return;
    (this.chips.querySelector<HTMLElement>('button') ?? this.log).focus({ preventScroll: true });
  }

  private grow(): void {
    this.field.style.height = 'auto';
    this.field.style.height = `${Math.min(140, this.field.scrollHeight)}px`;
  }

  /** Contradictions among the instruction files: the agent asked once, read-only, on this press only. */
  private async check(): Promise<void> {
    const threadId = this.threadId;
    if (!threadId || this.turns.some((one) => one.kind === 'check' && one.state === 'asking')) return;
    const turn: Turn = { kind: 'check', state: 'asking' };
    this.turns.push(turn);
    this.asked.add(CHECK_WORDS);
    this.drawChat();
    this.keepKeyboard();
    let next: Turn;
    try {
      const found = await api.invoke('harness:audit', { threadId });
      if (threadId !== this.threadId) return;
      this.conflicts = found;
      next = { kind: 'check', state: 'done', found };
    } catch (error) {
      if (threadId !== this.threadId) return;
      next = { kind: 'check', state: 'failed', error: errorWords(error) };
    }
    this.turns[this.turns.indexOf(turn)] = next;
    this.reveal = true;
    this.drawPicture(false);
    this.drawCard();
    this.drawChat();
  }

  private async propose(): Promise<void> {
    const words = this.field.value.trim();
    if (words === '' || this.turns.some((one) => one.state === 'asking')) return;
    this.field.value = '';
    this.grow();
    await this.draft(words);
    this.field.focus({ preventScroll: true });
  }

  /** Words become one edit drafted by the agent (a diff, applied on a press); `newFile`: a recommended file to add. */
  private async draft(words: string, newFile?: string): Promise<void> {
    const threadId = this.threadId;
    if (!threadId || words === '' || !this.map?.canAsk || this.turns.some((one) => one.state === 'asking')) return;
    const turn: Turn = { kind: 'change', words, state: 'asking' };
    this.turns.push(turn);
    this.drawChat();
    let next: Turn;
    try {
      const proposal = await api.invoke('harness:propose', { threadId, words, ...(newFile ? { newFile } : {}) });
      if (threadId !== this.threadId) return;
      next = { kind: 'change', words, state: 'proposed', proposal };
    } catch (error) {
      if (threadId !== this.threadId) return;
      next = { kind: 'change', words, state: 'failed', error: errorWords(error) };
    }
    this.turns[this.turns.indexOf(turn)] = next;
    this.reveal = true;
    this.drawChat();
  }

  /** A recommended setup: the agent asked once, reading only, on this press; shown in the picture and as a list. */
  private async recommend(): Promise<void> {
    const threadId = this.threadId;
    if (!threadId || !this.map?.canAsk || this.turns.some((one) => one.kind === 'rec' && one.state === 'asking')) return;
    const turn: Turn = { kind: 'rec', state: 'asking' };
    this.turns.push(turn);
    this.asked.add(RECOMMEND_WORDS);
    this.drawChat();
    this.keepKeyboard();
    let next: Turn;
    try {
      const rec = await api.invoke('harness:recommend', { threadId });
      if (threadId !== this.threadId) return;
      next = { kind: 'rec', state: 'done', rec, markdown: false };
      if (this.version === null && this.at === 'lead') this.recShown = rec;
    } catch (error) {
      if (threadId !== this.threadId) return;
      next = { kind: 'rec', state: 'failed', error: errorWords(error) };
    }
    this.turns[this.turns.indexOf(turn)] = next;
    this.reveal = true;
    this.drawPicture(true);
    this.drawChat();
  }

  /** The picture shows a recommendation (its signs, the parts to add) or not. */
  private showRec(rec: HarnessRecommendation | null): void {
    if (rec && (this.version !== null || this.at !== 'lead')) {
      this.version = null;
      this.comparing = false;
      this.at = 'lead';
      this.drawBand();
    }
    this.recShown = rec;
    this.part = null;
    this.rule = null;
    this.card = null;
    this.lit.clear();
    this.drawPicture(true);
    this.drawCard();
    this.drawChat();
  }

  /** A recommendation in the chat: the count and tokens, Diff and Markdown, one row per change (its reason on a press). */
  private recView(turn: Extract<Turn, { kind: 'rec'; state: 'done' }>): HTMLElement {
    const { rec } = turn;
    const shown = this.recShown === rec;
    const counted = rec.changes.filter((one) => one.kind !== 'keep-question').length;
    const asks = rec.changes.length - counted;
    const diff = h('button', { class: `btn sm${shown ? ' primary' : ''}`, type: 'button', attrs: { 'aria-pressed': String(shown) }, on: { click: () => this.showRec(shown ? null : rec) } }, 'Diff');
    const md = h(
      'button',
      {
        class: `btn sm${turn.markdown ? ' primary' : ''}`,
        type: 'button',
        attrs: { 'aria-pressed': String(turn.markdown) },
        on: {
          click: () => {
            this.turns[this.turns.indexOf(turn)] = { ...turn, markdown: !turn.markdown };
            this.drawChat();
          },
        },
      },
      'Markdown',
    );
    const order: ChangeKind[] = ['remove', 'add', 'change', 'keep-question'];
    const rows = order.flatMap((kind) => rec.changes.filter((one) => one.kind === kind)).map((one) => this.changeRow(one));
    const text = recommendMarkdown(rec, this.root?.split('/').pop() ?? 'this project');
    return h(
      'div',
      { class: 'hp-said hp-rec' },
      rec.changes.length === 0
        ? h('p', {}, 'No change recommended.')
        : h(
            'p',
            {},
            // Questions for the user are no changes: "2 for you", not "0 changes" above two rows.
            counted > 0 ? h('b', {}, `${counted} ${counted === 1 ? 'change' : 'changes'}`) : null,
            counted > 0 && asks > 0 ? ' · ' : null,
            asks > 0 ? h('b', {}, `${asks} for you`) : null,
            counted > 0 ? ` · ≈${tokenWords(rec.before)} → ≈${tokenWords(rec.after)} at start` : ` · ≈${tokenWords(rec.before)} at start`,
          ),
      rec.changes.length > 0 ? h('div', { class: 'hp-acts' }, diff, md) : null,
      rows.length > 0 ? h('ul', { class: 'hp-recs' }, ...rows) : null,
      rec.refused > 0 ? h('p', { class: 'hp-why' }, `${rec.refused} more left out: ${rec.refused === 1 ? 'it named' : 'they named'} a part that does not exist or a file outside the harness.`) : null,
      turn.markdown
        ? h(
            'div',
            { class: 'hp-md' },
            h('pre', {}, text),
            h('div', { class: 'hp-acts' }, h('button', { class: 'btn sm', type: 'button', on: { click: (event: Event) => void this.copy(text, event.currentTarget as HTMLButtonElement) } }, 'Copy')),
          )
        : null,
    );
  }

  /** One change: its sign, its part, what it saves at start; on a press its reason, its evidence, and Apply… (a draft). */
  private changeRow(change: HarnessChange): HTMLElement {
    const saves = change.saves !== 0 ? `≈${change.saves > 0 ? '−' : '+'}${tokenWords(Math.abs(change.saves))}` : '';
    const apply = change.kind === 'keep-question' ? null : h('button', { class: 'btn sm', type: 'button', title: 'The agent drafts the edit; it is written only when you press Apply on it', on: { click: () => void this.draft(changeWords(change), change.kind === 'add' && change.path ? change.path : undefined) } }, 'Apply…');
    const show = change.partId ? h('button', { class: 'hp-link', type: 'button', on: { click: () => this.light([change.partId!]) } }, 'show') : null;
    const key = `${change.kind}:${change.path ?? change.partId ?? change.label}`;
    const row = h(
      'details',
      {
        class: 'hp-rec-row',
        on: {
          toggle: (event: Event) => {
            if ((event.currentTarget as HTMLDetailsElement).open) this.openRows.add(key);
            else this.openRows.delete(key);
          },
        },
      },
      h('summary', {}, h('span', { class: `hp-op op-${change.kind}`, title: SIGN_WORDS[change.kind], attrs: { 'aria-label': SIGN_WORDS[change.kind] } }, SIGN[change.kind]), h('span', { class: 'hp-rec-t' }, change.path ?? change.label), saves ? h('span', { class: 'hp-rec-n' }, saves) : null),
      h('p', {}, change.why),
      change.evidence ? h('p', { class: 'hp-why' }, change.evidence) : null,
      apply || show ? h('div', { class: 'hp-acts' }, apply, show) : null,
    );
    row.open = this.openRows.has(key);
    return h('li', {}, row);
  }

  private async copy(text: string, button: HTMLButtonElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select and copy';
    }
  }

  private async apply(turn: Extract<Turn, { state: 'proposed' }>): Promise<void> {
    const threadId = this.threadId;
    if (!threadId || !this.turns.includes(turn)) return;
    try {
      const { file } = await api.invoke('harness:apply', { threadId, proposalId: turn.proposal.id });
      if (threadId !== this.threadId) return;
      this.turns[this.turns.indexOf(turn)] = { kind: 'change', words: turn.words, state: 'applied', file, restarted: false };
      // What the check found was found in the old words.
      this.conflicts = [];
      this.drawChat();
      await this.load();
    } catch (error) {
      this.deps.report(error);
    }
  }

  private discard(turn: Extract<Turn, { state: 'proposed' }>): void {
    void api.invoke('harness:drop', { proposalId: turn.proposal.id }).catch(() => undefined);
    this.turns[this.turns.indexOf(turn)] = { kind: 'change', words: turn.words, state: 'dropped' };
    if (this.field.value.trim() === '') this.field.value = turn.words;
    this.grow();
    this.drawChat();
    this.field.focus();
  }

  private async restart(turn: Turn): Promise<void> {
    const threadId = this.threadId;
    if (!threadId || turn.state !== 'applied') return;
    try {
      await api.invoke('agent:restart', { threadId });
      if (threadId !== this.threadId || !this.turns.includes(turn)) return;
      this.turns[this.turns.indexOf(turn)] = { ...turn, restarted: true };
      this.drawChat();
    } catch (error) {
      this.deps.report(error);
    }
  }
}

/** What went wrong in a call to main, without the bridge's own words around it. */
const errorWords = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
