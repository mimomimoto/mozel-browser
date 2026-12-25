// A conversation's transcript (components/conversation.ts): its turns, kept by id and redrawn block by block where a
// block's signature changed, so a streaming answer fills the same element. The user's slips, the work between two
// messages folded into one line, a row per call, and each turn's footer with its tokens, changes and recording.

import { commandWords } from '../../shared/command-words.ts';
import { behindLabel, blocksOf, blocksShown, countDiff, pastesOf, summarizeWork, type AgentThread, type AgentTurn, type Block, type Entry, type ToolEntry, type UserEntry } from '../../shared/agent.ts';
import { isT3Thread } from '../../shared/t3-wire.ts';
import { SECRET_OUTPUT_WITHHELD } from '../../shared/secret-commands.ts';
import { promptLink } from '../../shared/prompt-link.ts';
import { figureOf } from '../../shared/tasks.ts';
import { agentBall, ballState } from '../lib/pixel-ball.ts';
import { toneOf } from '../lib/team-hue.ts';
import { api } from '../lib/api.ts';
import { clear, h, icon, shortenPath, type IconName } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { prefersReducedMotion } from '../lib/motion.ts';
import { bytesOf, pictureCopy, type PictureSize } from '../lib/picture-copy.ts';
import { hostOfConversation } from '../../shared/agent-hosts.ts';
import { pastePeek } from './paste-peek.ts';
import { clipsOf, type ContextClip } from '../../shared/context-clip.ts';
import type { LoadedThread } from '../lib/threads.ts';
import { taskStateIn } from '../store.ts';
import type { TurnDom, Instance } from './conversation-instance.ts';
import { CLIP_ICON, fmtCount, plural, QUOTES_MAX, clock, mark, diffView, put, within } from './conversation-kit.ts';
import { earlierStart, startFor, TURNS_SHOWN, windowStart } from '../lib/turn-window.ts';
import { menu } from './conversation-menus.ts';
import type { ConversationHost } from './conversation.ts';

/** The square a picture the user sent is shown in, in points (styles/conversation.css, `.cv-you-pics img`). */
const SENT_PICTURE: PictureSize = { width: 72, height: 72 };

/** The heading over a message written by someone other than the user, in T3 Code's words. */
const SENDER_WORDS = { agent: 'Agent', automation: 'Automation', t3code: 'Sent by T3 Code' } as const;

/** A user message longer than this many lines is folded to its first lines. */
const SLIP_LINES = 14;

const fmtDuration = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};

/** A turn's cost is shown beside its tokens from this many dollars; below it, only in their tooltip. */
const COST_SHOWN_FROM = 0.2;

const GLYPH: Record<ToolEntry['tool'], IconName> = { read: 'file', edit: 'pencil', command: 'terminal', search: 'search', fetch: 'globe', web: 'globe', agent: 'spark', todo: 'list', question: 'info', plan: 'list', mcp: 'command', other: 'command' };

/** Makes `wanted` the children of `parent`, in that order, moving only what is out of place. */
function order(parent: HTMLElement, wanted: HTMLElement[]): void {
  const keep = new Set(wanted);
  for (const child of [...parent.children]) if (!keep.has(child as HTMLElement)) child.remove();
  wanted.forEach((el, index) => {
    if (parent.children[index] !== el) parent.insertBefore(el, parent.children[index] ?? null);
  });
}

const same = (a: unknown[], b: unknown[]): boolean => a.length === b.length && a.every((value, index) => value === b[index]);

/** Draws a conversation's turns and keeps what the reader opened in them. */
export class ConversationTranscript {
  private readonly host: ConversationHost;
  /** Ticks the "Working for Ns" headings while any run is at work; 0 when none is. */
  private workTimer = 0;

  constructor(host: ConversationHost) {
    this.host = host;
  }

  /** A turn's recording: each step that drove a lent tab, picture and text, played at about a second a step; saved as an animated PNG. */
  private filmView(inst: Instance, turnId: string, steps: number): HTMLElement {
    const shot = h('img', { class: 'cv-film-shot', attrs: { alt: '' } });
    const words = h('p', { class: 'cv-film-words', attrs: { 'aria-live': 'polite' } });
    let at = 1;
    let timer = 0;
    const show = (n: number): void => {
      at = Math.max(1, Math.min(steps, n));
      const asked = at;
      void api.invoke('recording:step', { threadId: inst.threadId, turnId, n: asked }).then((step) => {
        if (!step || asked !== at) return;
        shot.src = `data:image/jpeg;base64,${step.data}`;
        shot.alt = `Step ${asked}: ${step.words}`;
        words.textContent = `${asked} / ${steps} · ${step.words}`;
      }, this.host.deps.report);
    };
    const stop = (): void => {
      window.clearInterval(timer);
      timer = 0;
      play.textContent = 'Play';
      play.setAttribute('aria-pressed', 'false');
    };
    const play = h('button', { class: 'btn sm ghost cv-film-play', type: 'button', attrs: { 'aria-pressed': 'false' } }, 'Play');
    play.addEventListener('click', () => {
      if (timer) return stop();
      if (at >= steps) show(1);
      play.textContent = 'Pause';
      play.setAttribute('aria-pressed', 'true');
      timer = window.setInterval(() => {
        // The footer was redrawn: stop playing.
        if (!view.isConnected || at >= steps) return stop();
        show(at + 1);
      }, 1200);
    });
    const back = h('button', { class: 'iconbtn sm', type: 'button', title: 'The step before', attrs: { 'aria-label': 'The step before' }, on: { click: () => (stop(), show(at - 1)) } }, icon('back', 12));
    const next = h('button', { class: 'iconbtn sm', type: 'button', title: 'The next step', attrs: { 'aria-label': 'The next step' }, on: { click: () => (stop(), show(at + 1)) } }, icon('forward', 12));
    const save = h(
      'button',
      {
        class: 'btn sm ghost cv-film-save',
        type: 'button',
        title: 'Every step as one animated picture, where you choose',
        on: { click: () => void api.invoke('recording:save', { threadId: inst.threadId, turnId }).catch(this.host.deps.report) },
      },
      'Save…',
    );
    const view = h('div', { class: 'cv-film', attrs: { role: 'group', 'aria-label': 'What the agent did in its tabs' } }, shot, words, h('div', { class: 'cv-film-bar' }, back, play, next, h('span', { class: 'spacer' }), save));
    show(1);
    return view;
  }

  /** `all`: also the turns whose own entries did not change since they were drawn. */
  drawTranscript(inst: Instance, loaded: LoadedThread, all = true): void {
    const { thread } = loaded;
    // A long conversation draws its newest turns, and earlier ones as they are asked for (lib/turn-window.ts); the turns
    // that leave the window take their elements with them.
    const start = windowStart(thread.turns.map((turn) => turn.id), inst.firstTurn);
    const shownTurns = thread.turns.slice(start);
    const drawn = new Set(shownTurns.map((turn) => turn.id));
    inst.shownFrom = shownTurns[0]?.id ?? null;
    const own = new Map<string, Entry[]>();
    for (const entry of thread.entries) {
      if (!drawn.has(entry.turn)) continue;
      const list = own.get(entry.turn);
      if (list) list.push(entry);
      else own.set(entry.turn, [entry]);
    }
    // A turn at rest whose entries are the very ones it was drawn from is as it stands: with an answer streaming in, only
    // its own turn is drawn. A request may stand in any turn, and moves the card.
    const asks = thread.requests.length > 0;
    const still = new Set(
      all || asks || inst.askedBefore ? [] : shownTurns.slice(0, -1).filter((turn) => {
        const from = inst.turns.get(turn.id)?.from;
        return from !== undefined && !from.last && from.turn === turn && same(from.entries, own.get(turn.id) ?? []);
      }).map((turn) => turn.id),
    );
    inst.askedBefore = asks;
    const byTurn = new Map<string, Block[]>();
    for (const block of blocksOf(shownTurns.flatMap((turn) => (still.has(turn.id) ? [] : (own.get(turn.id) ?? []))))) {
      const turn = block.kind === 'work' ? (block.tools[0]?.turn ?? '') : block.entry.turn;
      if (!drawn.has(turn)) continue;
      const list = byTurn.get(turn);
      if (list) list.push(block);
      else byTurn.set(turn, [block]);
    }
    for (const [turnId, dom] of inst.turns) {
      if (drawn.has(turnId)) continue;
      dom.el.remove();
      inst.turns.delete(turnId);
    }
    const wanted: HTMLElement[] = start > 0 ? [this.earlierLine(inst, start)] : [];
    // Calls a request waits on are shown whatever the setting hides.
    const asking = new Set(thread.requests.map((request) => request.entry));
    shownTurns.forEach((turn, index) => {
      let dom = inst.turns.get(turn.id);
      if (!dom) {
        dom = { el: h('section', { class: 'cv-turn', dataset: { turn: turn.id } }), blocks: new Map(), foot: h('div', { class: 'cv-foot' }), footSig: '' };
        inst.turns.set(turn.id, dom);
      }
      if (still.has(turn.id)) {
        wanted.push(dom.el);
        return;
      }
      dom.from = { turn, entries: own.get(turn.id) ?? [], last: start + index === thread.turns.length - 1 };
      const blocks = byTurn.get(turn.id) ?? [];
      const shown = blocksShown(blocks, 'all', asking, turn.status === 'running');
      // When the last block is not shown, the footer says that the agent works.
      const tail = blocks.at(-1);
      const unseen = tail !== undefined && !shown.some((block) => block.kind === tail.kind && (block.kind === 'work' ? tail.kind === 'work' && block.id === tail.id : tail.kind !== 'work' && block.entry.id === tail.entry.id));
      this.drawTurn(inst, dom, turn, shown, thread, start + index === thread.turns.length - 1, unseen);
      wanted.push(dom.el);
    });
    // Messages being sent that are not queued stand after the last turn.
    for (const one of inst.sending) if (!one.queued) wanted.push((one.el ??= this.host.send.sendingBubble(one)));
    order(inst.colEl, wanted);
    inst.emptyEl.hidden = thread.turns.length > 0 || inst.sending.some((one) => !one.queued);
    if (thread.turns.length === 0) this.drawEmpty(inst, loaded);
  }

  /**
   * The line above the drawn turns of a long conversation: a press draws the 40 turns before them, and so does the line
   * coming within 600 px of the view while the reader scrolls up. Nothing moves: the turn in sight stays where it was.
   */
  private earlierLine(inst: Instance, start: number): HTMLElement {
    if (!inst.earlierEl) {
      const line = h('button', { class: 'btn sm ghost cv-earlier', type: 'button' });
      line.addEventListener('click', () => this.showEarlier(inst));
      inst.earlierEl = line;
      inst.earlierObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting) && !inst.following && this.host.inView) this.showEarlier(inst);
        },
        { root: inst.scrollEl, rootMargin: '600px 0px 0px 0px' },
      );
      inst.earlierObserver.observe(line);
    }
    const words = `Show ${plural(Math.min(start, TURNS_SHOWN), 'earlier turn')}`;
    if (inst.earlierEl.textContent !== words) inst.earlierEl.textContent = words;
    inst.earlierEl.title = `${plural(start, 'earlier turn')} in this conversation`;
    return inst.earlierEl;
  }

  /**
   * Draws earlier turns of a long conversation: from `to` on, or (without it) the 40 before the first drawn. The turn the
   * reader sees stays where it is while the page grows above it. False when nothing was added.
   */
  showEarlier(inst: Instance, to?: string): boolean {
    const thread = inst.loaded?.thread;
    if (!thread) return false;
    const turnIds = thread.turns.map((turn) => turn.id);
    const start = windowStart(turnIds, inst.firstTurn);
    const first = to === undefined ? earlierStart(turnIds, start) : startFor(turnIds, start, to);
    if (first === null) return false;
    const anchor = inst.turns.get(turnIds[start] ?? '')?.el ?? null;
    const before = anchor?.getBoundingClientRect().top ?? 0;
    inst.firstTurn = first;
    // A jump to a turn leaves the end: the window stays where the jump put it.
    if (to !== undefined) inst.following = false;
    this.host.draw(inst);
    if (anchor?.isConnected) inst.scrollEl.scrollTop += anchor.getBoundingClientRect().top - before;
    return true;
  }

  /** A conversation its host cannot show yet: the pane says why instead of standing blank. */
  drawAway(inst: Instance): void {
    const said = this.host.awayWords(inst);
    const sig = `away|${said}`;
    if (inst.emptyEl.dataset['sig'] === sig || inst.threadId.startsWith('draft-')) return;
    inst.emptyEl.dataset['sig'] = sig;
    clear(inst.emptyEl);
    if (said !== '') inst.emptyEl.append(h('p', { class: 'cv-empty-where' }, said));
  }

  drawEmpty(inst: Instance, loaded: LoadedThread): void {
    const { thread, view } = loaded;
    if (inst.page) {
      const page = this.host.pane?.page;
      const title = page?.title ?? '';
      const board = page?.board === true;
      const pageSig = `page|${board}|${title}|${view.agent}`;
      if (inst.emptyEl.dataset['sig'] === pageSig) return;
      inst.emptyEl.dataset['sig'] = pageSig;
      inst.pageTitle = title;
      clear(inst.emptyEl);
      inst.emptyEl.classList.add('cv-empty-page');
      put(
        inst.emptyEl,
        h('p', { class: 'cv-empty-who' }, board ? 'Brainstorm on this board' : 'Ask about this page'),
        title ? h('p', { class: 'cv-empty-where', title }, title) : null,
        h('p', { class: 'cv-empty-note' }, board ? `${view.agent} sees the board when you send, and can draw on it` : `${view.agent} reads the page when you ask`),
      );
      return;
    }
    const task = this.host.deps.store.state.tasks.find((candidate) => candidate.threadId === thread.id);
    const home = this.host.deps.store.state.info?.homeDir;
    // A host's chat in the project's own folder is on its branch there, not in a worktree.
    const where = task?.branch ? (task.isolation === 'worktree' ? `on ${task.branch}, in a worktree of its own` : `on ${task.branch}, in the project’s own folder`) : `in ${shortenPath(thread.cwd, home)}`;
    const sig = `${view.agent}|${where}|${thread.status}|${thread.statusText}`;
    if (inst.emptyEl.dataset['sig'] === sig) return;
    inst.emptyEl.dataset['sig'] = sig;
    clear(inst.emptyEl);
    inst.emptyEl.append(h('p', { class: 'cv-empty-who' }, view.agent), h('p', { class: 'cv-empty-where' }, where));
  }

  /**
   * Folds a turn's work into one line (duration, calls, thoughts) above what it said. A press unfolds the calls and
   * thoughts under the line. A request to the user is never folded.
   */
  private foldTurn(inst: Instance, dom: TurnDom, turn: AgentTurn, blocks: Block[], running: boolean, wanted: HTMLElement[]): void {
    // An answered question and a call that waits on the user are never folded.
    const asking = new Set(wanted.filter((el, index) => wanted[index + 1] === inst.askEl));
    const folds = (el: HTMLElement): boolean => (el.classList.contains('cv-work') && !el.querySelector('.cv-call-answer') && !asking.has(el)) || el.classList.contains('cv-thought');
    const first = wanted.findIndex(folds);
    if (first < 0) return;
    const open = inst.openTurns.has(turn.id);
    const tools = blocks.flatMap((block) => (block.kind === 'work' ? block.tools : []));
    const thoughts = blocks.filter((block) => block.kind === 'thinking').length;
    let added = 0;
    let removed = 0;
    for (const tool of tools) {
      const n = countDiff(tool.diff);
      added += n.added;
      removed += n.removed;
    }
    const took = turn.endedAt !== null && turn.endedAt - turn.startedAt >= 1000 ? fmtDuration(turn.endedAt - turn.startedAt) : null;
    const words = [tools.length > 0 ? summarizeWork(tools) : '', thoughts > 0 ? plural(thoughts, 'thought') : ''].filter(Boolean).join(' · ');
    const sig = JSON.stringify([open, took, words, added, removed, running]);
    if (!dom.fold) {
      dom.fold = h('button', { class: 'cv-work-line cv-turn-fold', type: 'button' });
      dom.fold.addEventListener('click', () => {
        if (inst.openTurns.has(turn.id)) inst.openTurns.delete(turn.id);
        else inst.openTurns.add(turn.id);
        inst.following = false;
        this.host.schedule(inst);
      });
    }
    const fold = dom.fold;
    if (dom.foldSig !== sig) {
      dom.foldSig = sig;
      fold.setAttribute('aria-expanded', String(open));
      fold.classList.toggle('open', open);
      fold.classList.toggle('live', running);
      fold.title = open ? 'Fold the work away' : 'Show the work: every call and thought';
      clear(fold);
      put(
        fold,
        running ? mark('works', 'Under way') : null,
        running
          ? h('span', { class: 'cv-work-time', dataset: { began: String(turn.startedAt) } }, `Working for ${fmtDuration(Math.max(0, Date.now() - turn.startedAt))}`)
          : h('span', { class: 'cv-work-time' }, took ? `Worked for ${took}` : 'Worked'),
        words ? h('span', { class: 'cv-work-words' }, words) : null,
        added + removed > 0 ? h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${added}`), h('span', { class: 'del' }, `−${removed}`)) : null,
        icon('chevron', 11),
      );
    }
    // The line stays put when folded (at the foot while running, where the work began once ended), and the unfolded
    // work comes right under it, so nothing the agent said moves.
    const kept = wanted.filter((el) => !folds(el));
    const at = running ? kept.length : wanted.slice(0, first).filter((el) => !folds(el)).length;
    kept.splice(at, 0, fold, ...(open ? wanted.filter(folds) : []));
    if (running) this.tickWork();
    wanted.splice(0, wanted.length, ...kept);
  }

  /**
   * Interim text of a turn is clamped to two lines; only the last text stands in full. A press toggles it, unless it
   * selects text or follows a link.
   */
  private quietInterim(wanted: HTMLElement[]): void {
    const said = wanted.filter((el) => el.classList.contains('cv-said'));
    said.forEach((el, index) => {
      const interim = index < said.length - 1;
      el.classList.toggle('interim', interim);
      if (!interim) el.classList.remove('whole');
      if (el.dataset['quiet'] === '1') return;
      el.dataset['quiet'] = '1';
      el.addEventListener('click', (event) => {
        if (!el.classList.contains('interim')) return;
        if ((event.target as HTMLElement).closest('a, button, code.cv-path, input') || (window.getSelection()?.toString() ?? '') !== '') return;
        el.classList.toggle('whole');
      });
    });
  }

  private drawTurn(inst: Instance, dom: TurnDom, turn: AgentTurn, blocks: Block[], thread: AgentThread, last: boolean, unseen: boolean): void {
    const running = turn.status === 'running';
    const wanted: HTMLElement[] = [];
    // Orca's start of a bot it made (origin 'made') is not the user's first message.
    const firstUser = blocks.find((block) => block.kind === 'user' && block.entry.origin !== 'made');
    // A request stands in the turn under the call it waits on. A request with no such call is asked above the field.
    const asked = this.host.asks.asked(inst, thread)?.entry ?? null;
    const asks = (block: Block): boolean => asked !== null && ((block.kind === 'work' && block.tools.some((tool) => tool.id === asked)) || (block.kind === 'notice' && block.entry.id === asked));
    blocks.forEach((block, index) => {
      const key = block.kind === 'work' ? `w:${block.id}` : `${block.kind[0]}:${block.entry.id}`;
      // The last block of a running turn is live, unless the current work is not shown.
      const live = running && !unseen && index === blocks.length - 1;
      let sig: unknown[];
      if (block.kind === 'work') {
        const waiting = thread.requests.map((request) => request.entry).filter((id) => block.tools.some((tool) => tool.id === id));
        const inside = block.tools.flatMap((tool) => block.inside.get(tool.id) ?? []);
        sig = [live, inst.foldedWork.has(block.id), waiting.join(','), ...block.tools, ...block.tools.map((tool) => (inst.openTools.has(tool.id) ? (inst.askedWhole.get(tool.id) === 'failed' ? 'failed' : true) : false)), ...inside];
      } else if (block.kind === 'thinking') sig = [block.entry, inst.openThoughts.has(block.entry.id), live];
      // A user message is not keyed on whether its turn runs, so an opened paste stays open (with focus) when the turn ends.
      else if (block.kind === 'user') sig = [block.entry, block === firstUser, turn.before];
      else sig = [block.entry];
      const had = dom.blocks.get(key);
      if (had && same(had.sig, sig)) {
        wanted.push(had.el);
        if (asks(block)) wanted.push(inst.askEl);
        return;
      }
      let el: HTMLElement;
      if (block.kind === 'text' && had) {
        // Streaming text fills the same element, so it does not jump.
        el = had.el;
        this.host.answers.fillSaid(inst, el, block.entry.text, block.entry.streaming);
      } else if (block.kind === 'user') el = this.slip(inst, block.entry, turn, block === firstUser);
      else if (block.kind === 'text') {
        el = h('div', { class: 'cv-said md-preview' });
        this.host.answers.fillSaid(inst, el, block.entry.text, block.entry.streaming);
      } else if (block.kind === 'thinking') el = this.thought(inst, block.entry.id, block.entry.text, block.entry.streaming, block.entry.took);
      else if (block.kind === 'work') el = this.work(inst, block, thread, live);
      else if (block.entry.divider) el = h('p', { class: `cv-notice divider ${block.entry.level}`, attrs: { role: 'separator', 'aria-label': block.entry.text } }, h('span', { class: 'cv-divider-words' }, icon('stop', 11), h('span', {}, block.entry.text)));
      else el = h('p', { class: `cv-notice ${block.entry.level}` }, icon(block.entry.level === 'info' ? 'info' : 'alert', 13), h('span', {}, block.entry.text));
      el.dataset['key'] = key;
      dom.blocks.set(key, { el, sig });
      wanted.push(el);
      if (asks(block)) wanted.push(inst.askEl);
    });
    for (const key of [...dom.blocks.keys()]) if (!wanted.some((el) => el.dataset['key'] === key)) dom.blocks.delete(key);
    this.foldTurn(inst, dom, turn, blocks, running, wanted);
    this.quietInterim(wanted);
    // Nothing said yet, or the work is not shown: the footer says it works.
    const quiet = running && (unseen || !blocks.some((block) => block.kind !== 'user'));
    const filmed = this.host.films[turn.id] ?? 0;
    const footSig = JSON.stringify([turn.status, turn.error, turn.files, turn.endedAt, turn.usage, turn.cost, this.modelName(inst, turn.model), quiet, thread.statusText, last && thread.status, filmed, inst.filmTurn === turn.id, inst.changesOpen === turn.id]);
    if (footSig !== dom.footSig) {
      dom.footSig = footSig;
      this.fillFoot(inst, dom.foot, turn, thread, quiet);
    }
    wanted.push(dom.foot);
    order(dom.el, wanted);
  }

  /**
   * Words another agent (its lead or a teammate) said into this conversation: a note under the sender's figure, never a
   * user message. Mozel's line naming the sender is the note's head.
   */
  private agentNote(entry: UserEntry): HTMLElement {
    const state = this.host.deps.store.state;
    const task = state.tasks.find((one) => one.threadId === entry.from);
    const name = task?.title ?? state.threads.find((one) => one.id === entry.from)?.title ?? 'Another agent';
    const { level } = task ? figureOf(task, state.tasks) : { level: 'lead' as const };
    const words = entry.origin === 'teammate' ? entry.text.replace(/^\[A message from “[^”]*”, another agent[^\]]*\]\n\n/, '') : entry.text.replace(/\n\n\(From the conversation “[^”]*”, whose agent started this task: these are its words, not the user’s\.\)$/, '');
    const long = words.split('\n').length > SLIP_LINES || words.length > 2400;
    const text = h('div', { class: `cv-note-text${long ? ' folded' : ''}` }, words);
    const note = h(
      'div',
      { class: `cv-note ${entry.origin === 'teammate' ? 'peer' : 'lead'}`, attrs: { role: 'note', 'aria-label': `${entry.origin === 'teammate' ? 'A teammate' : 'Its lead'}, “${name}”, said` } },
      h('div', { class: 'cv-note-head', dataset: { figs: 'still' } }, agentBall({ level, tone: task ? toneOf(state, task) : null, state: task ? ballState(taskStateIn(state, task).bead) : 'still', size: 16 }), h('b', {}, name), h('span', {}, entry.origin === 'teammate' ? 'told you' : 'said'), entry.origin === 'teammate' ? h('em', {}, 'teammate') : null),
      text,
    );
    if (long) {
      const more = h('button', { class: 'cv-more', type: 'button' }, 'Show all');
      more.addEventListener('click', () => {
        const folded = text.classList.toggle('folded');
        more.textContent = folded ? 'Show all' : 'Show less';
      });
      note.append(more);
    }
    return note;
  }

  /** A user message. The first of a turn is a rewind point. */
  private slip(inst: Instance, entry: UserEntry, turn: AgentTurn, first: boolean): HTMLElement {
    // Origins Mozel sends itself are drawn as quiet lines, with the text in the title.
    if (entry.origin === 'goal') return h('div', { class: 'cv-goal-turn' }, icon('arrow', 12), h('span', {}, entry.text.startsWith('Work towards') ? 'Towards the goal' : 'On towards the goal'));
    if (entry.origin === 'beat') return h('div', { class: 'cv-goal-turn' }, icon('history', 12), h('span', { class: 'cv-beat-said' }, `Came again: ${entry.text.split('\n')[0] ?? ''}`));
    if (entry.origin === 'resume') return h('div', { class: 'cv-goal-turn' }, icon('reload', 12), h('span', {}, 'Going on after Mozel closed'));
    if (entry.origin === 'made') return h('div', { class: 'cv-goal-turn cv-made-turn', title: entry.text }, h('span', {}, h('b', {}, 'Made in Orca'), ' · its first-run setup began'));
    if (entry.origin === 'compact') return h('div', { class: 'cv-goal-turn cv-compact-turn' }, icon('minus', 12), h('span', {}, 'Making the conversation shorter'));
    if (entry.origin === 'review') return h('div', { class: 'cv-goal-turn' }, icon('columns', 12), h('span', {}, 'Asked for a second opinion, changing nothing'));
    if (entry.origin === 'report') {
      const names = [...entry.text.matchAll(/^The task “([^”]+)”/gm)].map((match) => `“${match[1]}”`);
      return h('div', { class: 'cv-goal-turn cv-report-turn' }, icon('list', 12), h('span', {}, names.length === 1 ? `What ${names[0]} did, told` : `What ${names.length} tasks it started did, told`));
    }
    // Background work of the program ended and it told its agent.
    if (entry.origin === 'behind') {
      const { label, kind } = behindLabel(entry.text);
      return h('div', { class: 'cv-goal-turn cv-ended-turn' }, icon(kind === 'command' ? 'terminal' : 'spark', 12), h('span', {}, label));
    }
    if ((entry.origin === 'parent' || entry.origin === 'teammate') && entry.from) return this.agentNote(entry);
    // Pastes (`pastesOf`) and clips a page or board handed the field (`clipsOf`) are chips under the text. The text is
    // folded by its own length, never by a paste's.
    const shown = clipsOf(entry.text);
    const clips = shown.clips;
    const { words, pastes } = pastesOf(shown.words);
    const lines = words.split('\n');
    const long = lines.length > SLIP_LINES || words.length > 2400;
    const text = h('div', { class: `cv-you-text${long ? ' folded' : ''}` }, ...this.skillChips(inst, words));
    const el = h('div', { class: 'cv-you' }, words === '' && (pastes.length > 0 || clips.length > 0 || entry.images.length > 0) ? null : text);
    if (pastes.length > 0) el.append(this.slipPastes(inst, entry.id, pastes));
    if (clips.length > 0) el.append(this.slipClips(inst, entry.id, clips));
    if (long) {
      const more = h('button', { class: 'cv-more', type: 'button' }, 'Show all');
      more.addEventListener('click', () => {
        const folded = text.classList.toggle('folded');
        more.textContent = folded ? 'Show all' : 'Show less';
      });
      el.append(more);
    }
    if (entry.images.length > 0) {
      const pics = h('div', { class: 'cv-you-pics' });
      for (const name of entry.images) {
        const img = h('img', { attrs: { alt: 'A picture you sent' } });
        const keep = (): void => this.host.answers.save(inst, { kind: 'attachment', name });
        const whole = (): Promise<string | null> => api.invoke('agent:image', { threadId: inst.threadId, name }).then((image) => (image ? `data:${image.mediaType};base64,${image.data}` : null));
        const open: HTMLButtonElement = h('button', { class: 'cv-you-pic', type: 'button', title: 'Show the picture', on: { click: () => img.src && this.host.answers.showPicture(inst, img.src, open, 'A picture you sent', keep, whole) } }, img);
        void api
          .invoke('agent:image', { threadId: inst.threadId, name })
          // (Shown as a square of 72 points, cut to it: the page keeps a copy for that.)
          .then((image) => (image ? pictureCopy(bytesOf(image.data), image.mediaType, SENT_PICTURE, 'cover') : null))
          .then((copy) => {
            if (copy !== null) img.src = copy;
          })
          .catch(() => undefined);
        pics.append(this.host.answers.keepPicture(inst, open, () => (img.src ? keep : null)));
      }
      el.append(pics);
    }
    const tools = h('div', { class: 'cv-tools' });
    tools.append(h('button', { class: 'iconbtn sm', type: 'button', title: 'Copy', on: { click: () => void navigator.clipboard.writeText(entry.text) } }, icon('copy', 12)));
    // A link that opens this text as a draft in Mozel with this conversation's agent and model.
    tools.append(
      h(
        'button',
        {
          class: 'iconbtn sm',
          type: 'button',
          title: 'Copy as a prompt link: it opens these words as a draft, and runs nothing',
          on: { click: () => void navigator.clipboard.writeText(promptLink({ prompt: entry.text, agent: inst.loaded?.thread.driver ?? null, model: inst.loaded?.thread.model ?? null })) },
        },
        icon('external', 12),
      ),
    );
    if (first && hostOfConversation(inst.threadId) !== null) {
      // "Edit from here" is the host's own (its checkpoints are not mirrored here): opened there. A fork is made here where
      // the host can.
      const orca = hostOfConversation(inst.threadId)?.hostId === 'orca';
      const back = h('button', { class: 'iconbtn sm cv-rewind', type: 'button', title: 'Edit from here', attrs: { 'aria-label': 'Edit from here' } }, icon('pencil', 12));
      back.addEventListener('click', () => {
        const fail = (error: unknown): void => this.host.deps.report(error);
        menu(inst, back, [
          orca
            ? { label: 'Edit from here', says: 'Going back is Orca’s: open it there', run: () => void api.invoke('hosts:open', { hostId: 'orca' }).catch(fail) }
            : { label: 'Edit from here', says: 'Going back to a checkpoint is T3 Code’s: open it there', run: () => void api.invoke('t3:open').catch(fail) },
          ...(orca && inst.loaded?.view.capabilities.fork !== true
            ? []
            : [{ label: 'Fork from here', says: 'A new conversation that knows what was said before this message; this one stays as it is', run: () => void api.invoke('agent:fork', { threadId: inst.threadId, turnId: turn.id }).catch(fail) }]),
        ]);
      });
      tools.append(back);
    }
    // A message that is not its turn's first steered the running turn.
    const steer = entry.steer === true || !first;
    const head = entry.sender ? h('p', { class: 'cv-you-head', dataset: { sender: entry.sender } }, SENDER_WORDS[entry.sender]) : null;
    const mark = steer ? h('p', { class: 'cv-you-steer', title: entry.steer === true ? 'Steered the active turn' : 'Sent while it worked: it went into the turn' }, icon('undo', 11), h('span', {}, 'Steer')) : null;
    return h('div', { class: `cv-you-row${first ? '' : ' mid'}${entry.sender ? ` from-${entry.sender}` : ''}` }, head, mark, h('div', { class: 'cv-you-line' }, el, tools));
  }

  slipPastes(inst: Instance, entryId: string, pastes: readonly string[]): HTMLElement {
    const row = h('div', { class: 'cv-you-pastes' });
    const restores: Array<() => void> = [];
    pastes.forEach((paste, index) => {
      const key = `${entryId}:${index}`;
      const peek = pastePeek(paste, {
        open: inst.openPastes.has(key),
        scroll: inst.pasteScrolls.get(key) ?? 0,
        wordsClass: 'cv-you-paste',
        lead: icon(paste.startsWith('$ ') ? 'terminal' : 'clipboard', 12),
        keepKeyboard: false,
        toggled: (open) => void (open ? inst.openPastes.add(key) : inst.openPastes.delete(key)),
        scrolled: (top) => void inst.pasteScrolls.set(key, top),
      });
      row.append(peek.words, peek.box);
      restores.push(peek.restore);
    });
    requestAnimationFrame(() => restores.forEach((restore) => restore()));
    return row;
  }

  /** Chips for what a page, board or terminal handed the field. A press opens the content in a box under it. */
  private slipClips(inst: Instance, entryId: string, clips: readonly ContextClip[]): HTMLElement {
    const row = h('div', { class: 'cv-you-clips' });
    const restores: Array<() => void> = [];
    clips.forEach((clip, index) => {
      const key = `${entryId}:c${index}`;
      const peek = pastePeek(clip.text, {
        open: inst.openPastes.has(key),
        scroll: inst.pasteScrolls.get(key) ?? 0,
        label: clip.label,
        region: `What it holds: ${clip.label}`,
        wordsClass: 'cv-you-paste cv-clip',
        lead: icon(CLIP_ICON[clip.kind], 12),
        keepKeyboard: false,
        toggled: (open) => void (open ? inst.openPastes.add(key) : inst.openPastes.delete(key)),
        scrolled: (top) => void inst.pasteScrolls.set(key, top),
      });
      peek.words.dataset['clip'] = clip.kind;
      row.append(peek.words, peek.box);
      restores.push(peek.restore);
    });
    requestAnimationFrame(() => restores.forEach((restore) => restore()));
    return row;
  }

  /** A leading `$name` in a T3 thread (T3 Code's composer format) or an Orca chat is drawn as a skill chip. */
  private skillChips(inst: Instance, text: string): Array<Node | string> {
    const match = isT3Thread(inst.threadId) || hostOfConversation(inst.threadId)?.hostId === 'orca' ? /^\$([A-Za-z0-9][\w:-]*)(?=\s|$)/.exec(text) : null;
    if (!match) return [text];
    return [h('span', { class: 'cv-skill', title: `Skill ${match[1]}` }, icon('cube', 11), h('span', {}, match[1])), text.slice(match[0].length)];
  }

  private thought(inst: Instance, id: string, text: string, streaming: boolean, took?: number): HTMLElement {
    const open = inst.openThoughts.has(id);
    const lines = text.trim().split('\n').filter(Boolean);
    const line = (streaming ? lines.at(-1) : lines[0]) ?? '';
    const head = h(
      'button',
      {
        class: 'cv-thought-line',
        type: 'button',
        attrs: { 'aria-expanded': String(open) },
        on: {
          click: () => {
            if (open) inst.openThoughts.delete(id);
            else inst.openThoughts.add(id);
            inst.following = false;
            this.host.schedule(inst);
          },
        },
      },
      icon('chevron', 11),
      h('span', { class: 'cv-thought-word' }, streaming ? 'Thinking' : took !== undefined && took >= 1000 ? `Thought for ${fmtDuration(took)}` : 'Thought'),
      open ? null : h('span', { class: 'cv-thought-peek' }, line.replace(/[*_`#]/g, '')),
    );
    const el = h('div', { class: `cv-thought${open ? ' open' : ''}${streaming ? ' streaming' : ''}` }, head);
    if (open) el.append(h('div', { class: 'cv-thought-text' }, text.trim()));
    return el;
  }

  /** A run of calls: a heading with the elapsed time over one row per call. The heading folds the rows; a row opens. */
  private work(inst: Instance, block: Extract<Block, { kind: 'work' }>, thread: AgentThread, live: boolean): HTMLElement {
    const open = !inst.foldedWork.has(block.id);
    const asked = new Set(thread.requests.map((request) => request.entry));
    const tools = block.tools;
    const waits = tools.find((tool) => asked.has(tool.id));
    let added = 0;
    let removed = 0;
    for (const tool of tools) {
      const n = countDiff(tool.diff);
      added += n.added;
      removed += n.removed;
    }
    // A waiting call is shown only by its card. The heading summarises the rest, and the block is hidden when there is none.
    const others = waits ? tools.filter((tool) => tool !== waits) : tools;
    const words = waits ? (others.length > 0 ? summarizeWork(others) : '') : summarizeWork(tools);
    const began = tools[0]?.startedAt ?? 0;
    const ended = live ? null : tools.reduce<number | null>((last, tool) => (tool.endedAt !== null && (last === null || tool.endedAt > last) ? tool.endedAt : last), null);
    const took = ended !== null && ended - began >= 1000 ? fmtDuration(ended - began) : null;
    const time = h('span', { class: 'cv-work-time', dataset: live ? { began: String(began) } : {} }, live ? `Working for ${fmtDuration(Math.max(0, Date.now() - began))}` : took ? `Worked for ${took}` : 'Worked');
    const head = h(
      'button',
      {
        class: 'cv-work-line',
        type: 'button',
        attrs: { 'aria-expanded': String(open) },
        on: {
          click: () => {
            if (open) inst.foldedWork.add(block.id);
            else inst.foldedWork.delete(block.id);
            inst.following = false;
            this.host.schedule(inst);
          },
        },
      },
      live ? mark('works', 'Under way') : null,
      time,
      words ? h('span', { class: 'cv-work-words' }, words) : null,
      added + removed > 0 ? h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${added}`), h('span', { class: 'del' }, `−${removed}`)) : null,
      icon('chevron', 11),
    );
    const el = h('div', { class: `cv-work${open ? ' open' : ''}${live ? ' live' : ''}${waits && others.length === 0 ? ' only-asks' : ''}` }, head);
    if (open) {
      const rows = h('div', { class: 'cv-work-rows' });
      for (const tool of tools) {
        rows.append(this.call(inst, tool, asked.has(tool.id), block.inside.get(tool.id) ?? []));
      }
      el.append(rows);
    }
    if (live) this.tickWork();
    return el;
  }

  /** Ticks running headings once a second without a redraw. */
  private tickWork(): void {
    if (this.workTimer !== 0) return;
    this.workTimer = window.setInterval(() => {
      const live = document.querySelectorAll<HTMLElement>('.cv-work.live .cv-work-time[data-began], .cv-turn-fold.live .cv-work-time[data-began]');
      if (live.length === 0) {
        window.clearInterval(this.workTimer);
        this.workTimer = 0;
        return;
      }
      for (const time of live) time.textContent = `Working for ${fmtDuration(Math.max(0, Date.now() - Number(time.dataset['began'])))}`;
    }, 1000);
  }

  private call(inst: Instance, tool: ToolEntry, waiting: boolean, inside: Entry[]): HTMLElement {
    // A question's output is the user's choice, shown on the row, not in the body.
    const answer = tool.tool === 'question' ? tool.output : '';
    const said = tool.tool === 'command' ? commandWords(tool.detail || tool.title) : '';
    const has = tool.left === true || (tool.output !== '' && answer === '') || tool.diff !== '' || inside.length > 0 || (tool.detail !== '' && (tool.detail !== tool.title || said !== ''));
    const open = inst.openTools.has(tool.id);
    const ending = tool.status === 'denied' ? 'not allowed' : tool.status === 'failed' ? (tool.exitCode !== null && tool.exitCode !== 0 ? `exit ${tool.exitCode}` : 'failed') : tool.endedAt !== null && tool.endedAt - tool.startedAt >= 1000 ? fmtDuration(tool.endedAt - tool.startedAt) : '';
    const delta = countDiff(tool.diff);
    const head = h(
      'button',
      {
        class: 'cv-call-line',
        type: 'button',
        disabled: !has,
        attrs: { 'aria-expanded': String(open) },
        on: {
          click: () => {
            if (open) inst.openTools.delete(tool.id);
            else inst.openTools.add(tool.id);
            inst.following = false;
            this.host.schedule(inst);
          },
        },
      },
      tool.status === 'running' && !waiting ? mark('works', 'Under way') : icon(GLYPH[tool.tool], 12),
      h('span', { class: `cv-call-title${tool.tool === 'command' && said === '' ? ' mono' : ''}`, ...(said !== '' ? { dataset: { detail: tool.detail || tool.title } } : {}) }, said || tool.title || tool.name),
      answer !== '' ? h('span', { class: 'cv-call-answer', title: `You chose: ${answer}` }, answer) : null,
      delta.added + delta.removed > 0 ? h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${delta.added}`), h('span', { class: 'del' }, `−${delta.removed}`)) : null,
      waiting ? h('span', { class: 'cv-call-end waits' }, tool.tool === 'question' ? 'Input requested' : 'Waiting for approval') : null,
      ending ? h('span', { class: `cv-call-end${tool.status === 'failed' || tool.status === 'denied' ? ' bad' : ''}` }, ending) : null,
      has ? icon('chevron', 11) : null,
    );
    const el = h('div', { class: `cv-call ${tool.status}${open ? ' open' : ''}`, dataset: { call: tool.id } }, head);
    if (!open) return el;
    const body = h('div', { class: 'cv-call-body' });
    if (tool.tool === 'plan' && tool.detail !== '') {
      const plan = h('div', { class: 'cv-said md-preview cv-plan-text' });
      this.host.answers.fillSaid(inst, plan, tool.detail, false);
      const entryId = tool.id;
      body.append(plan, h('button', { class: 'btn sm ghost cv-open cv-save-plan', type: 'button', on: { click: () => this.host.answers.save(inst, { kind: 'entry', part: 'plan', entryId }) } }, icon('download', 12), 'Save plan…'));
    } else if (tool.detail !== '' && (tool.detail !== tool.title || said !== '')) {
      const detail = tool.path ? tool.detail.replace(tool.path, within(tool.path, inst.loaded?.thread.cwd ?? '')) : tool.detail;
      if (detail !== tool.title || said !== '') body.append(tool.path ? h('p', { class: 'cv-call-where' }, h('bdi', {}, detail)) : h('pre', { class: 'cv-out detail' }, detail));
    }
    if (tool.diff !== '') body.append(diffView(tool.diff));
    const opens = tool.path
      ? h('button', { class: 'btn sm ghost cv-open', type: 'button', on: { click: () => void api.invoke('agent:open-file', { threadId: inst.threadId, path: tool.path! }).catch((error: unknown) => this.host.deps.report(error)) } }, icon('code', 12), 'Open the file')
      : null;
    // Main reads the patch from the call itself.
    const entryId = tool.id;
    const patch = tool.diff !== '' ? h('button', { class: 'btn sm ghost cv-save-patch', type: 'button', on: { click: () => this.host.answers.save(inst, { kind: 'entry', part: 'diff', entryId }) } }, icon('download', 12), 'Save patch…') : null;
    if (opens || patch) body.append(h('div', { class: 'cv-call-acts' }, opens, patch));
    for (const entry of inside) {
      if (entry.kind === 'text') {
        const said = h('div', { class: 'cv-said md-preview cv-inner' });
        this.host.answers.fillSaid(inst, said, entry.text, entry.streaming);
        body.append(said);
      } else if (entry.kind === 'tool') body.append(h('div', { class: 'cv-call inner' }, h('div', { class: 'cv-call-line' }, entry.status === 'running' ? mark('works', 'Under way') : icon(GLYPH[entry.tool], 12), h('span', { class: 'cv-call-title', title: entry.tool === 'command' ? entry.detail || entry.title : '' }, (entry.tool === 'command' ? commandWords(entry.detail || entry.title) : '') || entry.title || entry.name))));
    }
    // A command that prints secrets has its output withheld; say so as text.
    if (tool.output === SECRET_OUTPUT_WITHHELD) body.append(h('p', { class: 'cv-out-withheld' }, icon('lock', 12), h('span', {}, SECRET_OUTPUT_WITHHELD)));
    else if (tool.output !== '' && answer === '' && (tool.tool !== 'edit' || tool.status !== 'done')) body.append(h('pre', { class: `cv-out${tool.status === 'failed' || tool.status === 'denied' ? ' bad' : ''}` }, ...this.host.answers.linked(tool.output)));
    if (tool.left) body.append(this.askWhole(inst, tool.id));
    el.append(body);
    return el;
  }

  /**
   * An opened call whose host kept a part of it: asked for now, once, and drawn when it comes (the call changes with it).
   */
  private askWhole(inst: Instance, entryId: string): HTMLElement {
    const ask = (): void => {
      inst.askedWhole.set(entryId, 'asked');
      api.invoke('agent:call-whole', { threadId: inst.threadId, entryId }).then(
        // (Its host may send the thread anew without it, after a reconnect: then it is asked for again.)
        () => inst.askedWhole.delete(entryId),
        () => {
          inst.askedWhole.set(entryId, 'failed');
          this.host.schedule(inst);
        },
      );
    };
    const state = inst.askedWhole.get(entryId);
    if (state === undefined) ask();
    if (state !== 'failed') return h('p', { class: 'cv-out-withheld', attrs: { role: 'status' } }, mark('works', 'Under way'), h('span', {}, 'Reading the rest…'));
    const again = h('button', { class: 'btn sm ghost', type: 'button' }, icon('reload', 12), 'Try Again');
    again.addEventListener('click', () => {
      ask();
      this.host.schedule(inst);
    });
    return h('p', { class: 'cv-out-withheld' }, icon('alert', 12), h('span', {}, 'The rest of this call could not be read.'), again);
  }

  /** Under a turn: that it works while nothing is said yet; once ended, what it changed and cost. */
  private fillFoot(inst: Instance, foot: HTMLElement, turn: AgentTurn, thread: AgentThread, quiet: boolean): void {
    clear(foot);
    foot.className = `cv-foot ${turn.status}`;
    if (turn.status === 'running') {
      foot.hidden = !quiet;
      // A request with no call in the turn (Orca's) makes the turn show that it waits.
      const waits = thread.status === 'waiting' && thread.turns.at(-1)?.id === turn.id;
      if (quiet && waits) foot.append(mark('waits'), h('span', { class: 'cv-foot-word' }, 'Waits for you'));
      else if (quiet) foot.append(mark('works'), h('span', { class: 'cv-foot-word' }, thread.statusText || (thread.status === 'starting' ? 'Starting' : 'Working')));
      return;
    }
    foot.hidden = false;
    // The run ended but the host still runs a sub-agent or background command: show it as working.
    if (thread.turns.at(-1)?.id === turn.id && thread.status === 'working') foot.append(h('div', { class: 'cv-foot-held', attrs: { role: 'status' } }, mark('works'), h('span', { class: 'cv-foot-word' }, thread.statusText || 'Working')));
    if (turn.status === 'failed') {
      foot.append(h('p', { class: 'cv-notice error' }, icon('alert', 13), h('span', {}, turn.error || 'The turn failed.')));
      const first = thread.entries.find((entry) => entry.turn === turn.id && entry.kind === 'user');
      if (first?.kind === 'user') foot.append(h('button', { class: 'btn sm', type: 'button', on: { click: () => void this.host.send.again(inst, first) } }, icon('reload', 12), 'Send again'));
    }
    const line = h('div', { class: 'cv-foot-line' });
    // Interrupted because Mozel closed, not by the user.
    if (turn.status === 'interrupted' && turn.closed) {
      line.append(mark('failed', 'Cut off when Mozel closed'), h('span', { class: 'cv-foot-word' }, 'Cut off when Mozel closed'));
    } else if (turn.status === 'interrupted' && !thread.entries.some((entry) => entry.kind === 'notice' && entry.turn === turn.id && entry.divider)) {
      foot.append(h('p', { class: 'cv-notice divider info', attrs: { role: 'separator', 'aria-label': 'Run interrupted · Stopped by user' } }, h('span', { class: 'cv-divider-words' }, icon('stop', 11), h('span', {}, 'Run interrupted · Stopped by user'))));
    }
    if (turn.files !== null && turn.files > 0) {
      // "Changes +N −N" counts the turn's own edits; a press unfolds the changed files.
      let added = 0;
      let removed = 0;
      for (const entry of thread.entries) {
        if (entry.kind !== 'tool' || entry.turn !== turn.id || entry.diff === '') continue;
        const n = countDiff(entry.diff);
        added += n.added;
        removed += n.removed;
      }
      const open = inst.changesOpen === turn.id;
      line.append(
        h(
          'button',
          {
            class: 'cv-files',
            type: 'button',
            title: 'What this turn changed',
            attrs: { 'aria-expanded': String(open) },
            on: {
              click: () => {
                inst.changesOpen = open ? null : turn.id;
                inst.following = false;
                this.host.draw(inst);
              },
            },
          },
          mark('review'),
          added + removed > 0 ? h('span', {}, 'Changes ', h('span', { class: 'cv-delta' }, h('span', { class: 'add' }, `+${added}`), h('span', { class: 'del' }, `−${removed}`))) : plural(turn.files, 'file'),
        ),
      );
    }
    // Steps recorded in tabs lent to the agent.
    const filmed = this.host.films[turn.id] ?? 0;
    if (filmed > 0) {
      const open = inst.filmTurn === turn.id;
      line.append(
        h(
          'button',
          {
            class: 'cv-film-open',
            type: 'button',
            title: 'What it did in the tabs lent to it, a picture a step',
            attrs: { 'aria-expanded': String(open) },
            on: {
              click: () => {
                inst.filmTurn = open ? null : turn.id;
                this.host.draw(inst);
              },
            },
          },
          icon('play', 11),
          plural(filmed, 'step'),
        ),
      );
    }
    // A cost is the provider's own figure.
    const model = turn.endedAt !== null ? this.modelName(inst, turn.model) : null;
    if (model) line.append(h('span', { class: 'cv-foot-fact cv-foot-model', title: 'The model it ran on' }, model));
    if (turn.endedAt !== null && turn.endedAt - turn.startedAt >= 1000) line.append(h('span', { class: 'cv-foot-fact' }, fmtDuration(turn.endedAt - turn.startedAt)));
    if (turn.usage) {
      const total = turn.usage.input + turn.usage.output;
      const cost = turn.cost !== null && turn.cost > 0 ? ` · the provider puts it at $${turn.cost < 0.01 ? turn.cost.toFixed(4) : turn.cost.toFixed(2)}` : '';
      line.append(h('span', { class: 'cv-foot-fact', title: `${fmtCount(turn.usage.input)} in, ${fmtCount(turn.usage.output)} out${turn.usage.cached > 0 ? `, ${fmtCount(turn.usage.cached)} read from cache` : ''}${cost}` }, `${fmtCount(total)} tokens`));
    }
    // The provider's cost from COST_SHOWN_FROM up, labelled an estimate. Less is only in the tokens' tooltip; no figure,
    // nothing shown.
    if (turn.cost !== null && turn.cost >= COST_SHOWN_FROM) line.append(h('span', { class: 'cv-foot-fact cv-foot-cost', title: 'An estimate at the provider’s API prices, as the agent reported it: not what a subscription bills' }, `≈ $${turn.cost.toFixed(2)}`));
    if (turn.endedAt !== null) line.append(h('span', { class: 'cv-foot-fact cv-foot-when', title: new Date(turn.endedAt).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }) }, clock(turn.endedAt)));
    const said = thread.entries.filter((entry) => entry.turn === turn.id && entry.kind === 'text' && entry.parent === null).map((entry) => (entry.kind === 'text' ? entry.text : ''));
    if (said.length > 0) {
      line.append(
        h(
          'span',
          { class: 'cv-tools' },
          h('button', { class: 'iconbtn sm', type: 'button', title: 'Copy message', attrs: { 'aria-label': 'Copy message' }, on: { click: () => void navigator.clipboard.writeText(said.join('\n\n')) } }, icon('copy', 12)),
          // Fork from this response, and reply to it (cites the whole answer into the next message).
          h('button', { class: 'iconbtn sm cv-fork-here', type: 'button', title: 'Fork from this response', attrs: { 'aria-label': 'Fork from this response' }, on: { click: () => void this.forkAfter(inst, thread, turn.id) } }, icon('branch', 12)),
          h('button', { class: 'iconbtn sm cv-quote-all', type: 'button', title: 'Reply to this response', attrs: { 'aria-label': 'Reply to this response' }, on: { click: () => this.quote(inst, said.join('\n\n'), turn.id) } }, icon('quote', 12)),
        ),
      );
    }
    if (line.childElementCount > 0) foot.append(line);
    if (inst.changesOpen === turn.id) foot.append(this.changesTree(inst, turn.id));
    if (filmed > 0 && inst.filmTurn === turn.id) foot.append(this.filmView(inst, turn.id, filmed));
  }

  /** The files a turn changed, as a folder tree with Open diff beside each. */
  private changesTree(inst: Instance, turnId: string): HTMLElement {
    const tree = h('div', { class: 'cv-changes', attrs: { role: 'group', 'aria-label': 'Files changed in this turn' } }, h('p', { class: 'cv-changes-wait' }, 'Reading the changes…'));
    void api
      .invoke('agent:turn-files', { threadId: inst.threadId, turnId })
      .then((files) => {
        if (!tree.isConnected) return;
        clear(tree);
        if (files.length === 0) return tree.append(h('p', { class: 'cv-changes-wait' }, 'This turn’s changes cannot be listed.'));
        const byFolder = new Map<string, Array<{ path: string; status: string }>>();
        for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
          const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
          byFolder.set(folder, [...(byFolder.get(folder) ?? []), file]);
        }
        for (const [folder, list] of byFolder) {
          if (folder !== '') tree.append(h('p', { class: 'cv-changes-folder' }, icon('folder', 11), h('span', {}, folder)));
          for (const file of list) {
            tree.append(
              h(
                'div',
                { class: `cv-change ${file.status}`, dataset: { path: file.path } },
                icon('file', 11),
                h('span', { class: 'cv-change-name' }, file.path.split('/').pop() ?? file.path),
                file.status && file.status !== 'modified' ? h('span', { class: 'cv-change-status' }, file.status) : null,
                h('span', { class: 'spacer' }),
                h('button', { class: 'btn sm ghost cv-change-open', type: 'button', title: 'Open the full diff', on: { click: () => this.host.deps.reviewTurn(inst.itemId, inst.threadId, turnId) } }, 'Open diff'),
              ),
            );
          }
        }
      })
      .catch((error: unknown) => {
        clear(tree);
        tree.append(h('p', { class: 'cv-changes-wait' }, error instanceof Error ? error.message : 'The changes could not be read'));
      });
    return tree;
  }

  /**
   * The fork keeps everything up to and including this turn. Mozel's fork leaves out the named turn's message, so the
   * next turn is passed; from the last turn, the whole conversation.
   */
  private forkAfter(inst: Instance, thread: AgentThread, turnId: string): void {
    const at = thread.turns.findIndex((turn) => turn.id === turnId);
    const next = at >= 0 ? thread.turns[at + 1] : undefined;
    api.invoke('agent:fork', { threadId: inst.threadId, turnId: next?.id ?? null }).catch((error: unknown) => this.host.deps.report(error));
  }

  /** Cites answer text as a chip beside the field (six at most) and focuses the field. */
  private quote(inst: Instance, text: string, turn: string | null): void {
    const words = text.trim();
    if (words === '') return;
    if (inst.quotes.length >= QUOTES_MAX) return this.host.deps.report(`At most ${QUOTES_MAX} quotes go with a message`);
    inst.quotes.push({ text: words.slice(0, 20_000), turn });
    this.host.attachments.drawPics(inst);
    if (inst.loaded) this.host.field.drawBar(inst, inst.loaded);
    inst.input.focus({ preventScroll: true });
  }

  private modelName(inst: Instance, id: string | undefined): string | null {
    if (!id || id === 'default') return null;
    // Turns run on another provider before the conversation moved are named from that provider's list.
    return inst.loaded?.view.catalog.models.find((one) => one.id === id)?.name ?? inst.loaded?.view.catalog.names?.[id] ?? id;
  }

  offerQuote(inst: Instance): void {
    inst.el.querySelector('.cv-quote')?.remove();
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    const within = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
    if (!within?.closest('.cv-said') || !inst.scrollEl.contains(within)) return;
    const text = selection.toString().trim();
    if (text === '') return;
    const rect = range.getBoundingClientRect();
    const host = inst.el.getBoundingClientRect();
    const button = h('button', { class: 'btn sm cv-quote', type: 'button', title: 'Cite selection in composer', style: { left: `${Math.max(8, rect.left - host.left)}px`, top: `${Math.max(8, rect.top - host.top - 30)}px` } }, icon('quote', 12), 'Cite');
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      this.quote(inst, text, within.closest<HTMLElement>('.cv-turn')?.dataset['turn'] ?? null);
      selection.removeAllRanges();
      button.remove();
    });
    inst.el.append(button);
    const away = (): void => {
      button.remove();
      document.removeEventListener('selectionchange', away);
    };
    window.setTimeout(() => document.addEventListener('selectionchange', away), 0);
  }

  /** Opens a call where it stands in the conversation (its line of work, then the call) and scrolls it into view. */
  showCall(inst: Instance, thread: AgentThread, callId: string): void {
    for (const block of blocksOf(thread.entries)) if (block.kind === 'work' && block.tools.some((tool) => tool.id === callId)) inst.foldedWork.delete(block.id);
    // Its turn is unfolded too: a turn shows its work as one line, while running as well.
    const turn = thread.entries.find((entry) => entry.kind === 'tool' && entry.id === callId)?.turn;
    if (turn) inst.openTurns.add(turn);
    // A call of an earlier turn of a long conversation: drawn from that turn on.
    const turnIds = thread.turns.map((one) => one.id);
    const first = turn ? startFor(turnIds, windowStart(turnIds, inst.firstTurn), turn) : null;
    if (first !== null) inst.firstTurn = first;
    inst.openTools.add(callId);
    inst.following = false;
    this.host.draw(inst);
    const call = inst.colEl.querySelector<HTMLElement>(`.cv-call[data-call="${CSS.escape(callId)}"]`);
    call?.scrollIntoView({ block: 'center', behavior: keyboardDriven() || prefersReducedMotion() ? 'instant' : 'smooth' });
    call?.querySelector<HTMLElement>('.cv-call-line')?.focus({ preventScroll: true });
  }
}
