// The inbox: in the right sidebar, a switch between Projects and Inbox. The inbox holds the conversations that wait for
// the user, newest first, each a card: an approval with its buttons, a question with its options and an Other box, a
// plan, a failure, a finished turn not yet seen. A card answers where it stands, through the same calls as the
// conversation; a card answered is gone at once, without motion, and the cards under it stand in its place. The
// conversations are the same ones the projects list shows: one conversation, two ways of looking at it.

import { showCount } from '../lib/count.ts';
import type { AgentQuestion, ThreadSummary } from '../../shared/agent.ts';
import { waitList, type InboxKind as Kind } from '../../shared/inbox-count.ts';
import type { BotNow, OrcaBot } from '../../shared/orca-bots.ts';
import { botFace, facesOf } from './orca-bots.ts';
import { api } from '../lib/api.ts';
import { h, icon, type IconName } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { EASE_OUT, prefersReducedMotion } from '../lib/motion.ts';
import type { Store, UiState } from '../store.ts';

/** The last part of a folder's path: the project's name as the row shows it. */
const basename = (folder: string): string => folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

export interface InboxDeps {
  report: (err: unknown) => void;
  /**
   * The conversations the right sidebar lists as rows: the Inbox holds what waits among these alone, so that its count
   * is the hosts' counts together. Null before the first drawing: then nothing is held back.
   */
  listed?: () => ReadonlySet<string> | null;
  /**
   * The Inbox's count, each time it changes once the right sidebar has drawn its rows: the one number of what waits on
   * the user, which the Dock's badge shows too, so that the two cannot disagree.
   */
  counted?: (count: number, conversations: ReadonlySet<string>) => void;
  /** One of Orca's bots pressed on its card: its Home Chat on the stage. */
  openBot?: (botId: string) => void;
}

export { inboxKind, inboxOf } from '../../shared/inbox-count.ts';

export type SidebarMode = 'projects' | 'inbox';

const KIND_WORDS: Record<Kind, string> = { approval: 'Approval', question: 'Question', plan: 'Plan', failed: 'Failed', done: 'Done' };

interface Card {
  el: HTMLElement;
  sig: string;
}

/**
 * A sign of the switch: the app's line art, and under it the part that is filled while its tab is chosen (the folder
 * whole, the tray's body without the page in it), so that the chosen one differs by shape as well as by ink.
 */
function switchSign(name: IconName, body: string): SVGSVGElement {
  const svg = icon(name);
  const fill = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  fill.setAttribute('d', body);
  fill.setAttribute('class', 'rsw-fill');
  fill.setAttribute('stroke', 'none');
  svg.prepend(fill);
  return svg;
}
const FOLDER_BODY = 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z';
const TRAY_BODY = 'M3 12.5h4.5l1.5 2.5h6l1.5-2.5H21V19a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z';

export class InboxView {
  /** The switch at the right end of the right sidebar's top row: two signs and a lens under the chosen one. */
  readonly switchEl: HTMLElement;
  /** The cards, shown in place of the projects while the switch is on Inbox. */
  readonly el: HTMLElement;
  private readonly projectsBtn: HTMLButtonElement;
  private readonly inboxBtn: HTMLButtonElement;
  private readonly countEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly cards = new Map<string, Card>();
  /** What was typed in a card's reply box, by conversation: kept when the card is drawn again. */
  private readonly drafts = new Map<string, string>();
  /** A question's own words in its Other box, and its chosen options, by request. */
  private readonly other = new Map<string, string>();
  private readonly chosen = new Map<string, Set<string>>();
  /** A question request's questions, read once from the conversation (`agent:view`). */
  private readonly questions = new Map<string, Promise<AgentQuestion[] | null>>();
  /** Cards that were answered here: kept away until their conversation says something new. */
  private readonly answered = new Map<string, string>();
  /** Cards whose answer is on its way: sent once, and left where they stand until the host has taken it. */
  private readonly leaving = new Set<HTMLElement>();
  private mode: SidebarMode = 'projects';
  private onMode: (mode: SidebarMode) => void = () => undefined;
  /** What was last told (`counted`): the count and the conversations; empty before the first. */
  private toldCount = '';

  private readonly store: Store;
  private readonly deps: InboxDeps;

  constructor(store: Store, deps: InboxDeps) {
    this.store = store;
    this.deps = deps;
    // No words on the glass: a folder for Projects and a tray for Inbox, the number of what waits beside the tray. The
    // words are the tooltips and the names a screen reader says.
    this.countEl = h('span', { class: 'rsw-count count-n', hidden: true, attrs: { 'aria-hidden': 'true' } });
    const tab = (mode: SidebarMode, title: string, sign: SVGSVGElement, ...more: Node[]): HTMLButtonElement =>
      h(
        'button',
        {
          class: 'rsw-tab',
          type: 'button',
          title,
          dataset: { to: mode },
          attrs: { role: 'tab', 'aria-label': title, 'aria-selected': String(mode === 'projects'), 'aria-controls': mode === 'projects' ? 'right-projects' : 'right-inbox', tabindex: mode === 'projects' ? '0' : '-1' },
          on: { click: () => this.setMode(mode) },
        },
        sign,
        ...more,
      );
    this.projectsBtn = tab('projects', 'Projects', switchSign('folder', FOLDER_BODY));
    this.inboxBtn = tab('inbox', 'Inbox', switchSign('tray', TRAY_BODY), this.countEl);
    this.switchEl = h(
      'div',
      { class: 'rsw', dataset: { mode: 'projects' }, attrs: { role: 'tablist', 'aria-label': 'Projects or Inbox' }, on: { keydown: (event) => this.onSwitchKey(event) } },
      h('span', { class: 'rsw-lens', attrs: { 'aria-hidden': 'true' } }),
      this.projectsBtn,
      this.inboxBtn,
    );
    this.listEl = h('div', { class: 'ib-list' });
    this.emptyEl = h('p', { class: 'ib-empty', hidden: true }, 'Nothing waits for you.');
    this.el = h('div', { class: 'ib-body', id: 'right-inbox', hidden: true, attrs: { role: 'tabpanel', 'aria-label': 'Inbox' } }, this.emptyEl, this.listEl);
    store.subscribe((state) => this.render(state));
    this.render(store.state);
  }

  /** Told when the switch changes, to show the projects or the cards. */
  whenMode(listener: (mode: SidebarMode) => void): void {
    this.onMode = listener;
  }

  /** Projects or Inbox, as the switch stands. */
  get current(): SidebarMode {
    return this.mode;
  }

  /**
   * A sideways two-finger swipe over the right sidebar turns the switch: towards the left (the content moving left)
   * Inbox, towards the right Projects. One turn per gesture: the next waits until the wheel has been still for a moment.
   */
  swipeOn(surface: HTMLElement): void {
    // A turn needs 40 px sideways, leaning sideways more than up or down. After a turn the same gesture's tail (the
    // trackpad's momentum) is ignored until the wheel is still for 120 ms, or until it turns the other way.
    let sum = 0;
    let spent = 0;
    let quiet = 0;
    surface.addEventListener(
      'wheel',
      (event) => {
        window.clearTimeout(quiet);
        quiet = window.setTimeout(() => {
          sum = 0;
          spent = 0;
        }, 120);
        if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 1.15) return;
        const way = Math.sign(event.deltaX);
        if (spent !== 0 && way === spent) return;
        if (spent !== 0 || Math.sign(sum) !== way) sum = 0;
        spent = 0;
        sum += event.deltaX;
        if (Math.abs(sum) < 40) return;
        spent = way;
        sum = 0;
        this.setMode(way > 0 ? 'inbox' : 'projects');
      },
      { passive: true },
    );
  }

  setMode(mode: SidebarMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    // A key drove it: the lens is where it goes at once, and nothing slides (keyboard-driven changes never animate).
    const still = keyboardDriven();
    this.switchEl.classList.toggle('instant', still);
    this.switchEl.dataset['mode'] = mode;
    for (const [one, btn] of [['projects', this.projectsBtn], ['inbox', this.inboxBtn]] as const) {
      btn.setAttribute('aria-selected', String(one === mode));
      btn.tabIndex = one === mode ? 0 : -1;
    }
    this.el.hidden = mode !== 'inbox';
    this.onMode(mode);
    this.render(this.store.state);
    // What comes in enters from the side it lies on (Inbox to the right of Projects), 8 px and a fade, 180 ms: only for
    // a press or a swipe, never under Reduce Motion.
    if (!still && !prefersReducedMotion()) {
      const shown = mode === 'inbox' ? this.el : this.switchEl.closest('.sidebar-right')?.querySelector<HTMLElement>(':scope > .projects');
      const from = mode === 'inbox' ? 8 : -8;
      shown?.animate([{ opacity: 0, transform: `translateX(${from}px)` }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE_OUT });
    }
  }

  /** ← → Home End on the switch move to the other sign and choose it (a tablist with automatic activation). */
  private onSwitchKey(event: KeyboardEvent): void {
    const modes: SidebarMode[] = ['projects', 'inbox'];
    const at = modes.indexOf(this.mode);
    const to =
      event.key === 'ArrowLeft' ? modes[Math.max(0, at - 1)]
      : event.key === 'ArrowRight' ? modes[Math.min(modes.length - 1, at + 1)]
      : event.key === 'Home' ? modes[0]
      : event.key === 'End' ? modes[modes.length - 1]
      : undefined;
    if (!to) return;
    event.preventDefault();
    this.setMode(to);
    (to === 'projects' ? this.projectsBtn : this.inboxBtn).focus();
  }

  /** The right sidebar's rows changed: what the Inbox may hold did too. */
  listedChanged(): void {
    this.render(this.store.state);
  }

  private render(state: UiState): void {
    const now = Date.now();
    // A card being answered is out of the list from the press on (its summary may change meanwhile and sort it elsewhere).
    const going = new Set([...this.leaving].map((el) => el.dataset['thread']));
    const listed = this.deps.listed?.() ?? null;
    const list = waitList(state.threads, listed, state.orcaBots, now);
    const entries = list.conversations.filter(({ thread }) => !going.has(thread.id) && this.answered.get(thread.id) !== this.answerKey(thread));
    // The bots that wait stand first: what they wait on is in Orca now, not a turn of a given time.
    const bots = list.bots;
    const count = entries.length + bots.reduce((n, one) => n + one.now.waits, 0);
    for (const [threadId, key] of this.answered) {
      const thread = state.threads.find((one) => one.id === threadId);
      if (!thread || this.answerKey(thread) !== key) this.answered.delete(threadId);
    }
    // The number alone, as every count of the chrome (lib/count.ts), beside the tray.
    showCount(this.countEl, count);
    const told = JSON.stringify([count, entries.map(({ thread }) => thread.id).sort()]);
    if (listed !== null && told !== this.toldCount) {
      this.toldCount = told;
      this.deps.counted?.(count, new Set(entries.map(({ thread }) => thread.id)));
    }
    this.inboxBtn.setAttribute('aria-label', count > 0 ? `Inbox, ${count} waiting` : 'Inbox');
    if (this.mode !== 'inbox') return;
    this.emptyEl.hidden = count > 0;
    const keep = new Set([...bots.map(({ bot }) => `bot:${bot.id}`), ...entries.map(({ thread }) => thread.id)]);
    for (const [threadId, card] of this.cards) {
      if (keep.has(threadId)) continue;
      // One being answered stays until its answer is taken (`away` takes it out then).
      if (!this.leaving.has(card.el)) card.el.remove();
      this.cards.delete(threadId);
    }
    let cursor = this.listEl.firstElementChild;
    const shown = new Set([...this.cards.values()].map((one) => one.el));
    const faces = facesOf(state.orcaBots.bots);
    for (const { bot, now: doing } of bots) {
      while (cursor instanceof HTMLElement && this.leaving.has(cursor) && !shown.has(cursor)) cursor = cursor.nextElementSibling;
      const key = `bot:${bot.id}`;
      const sig = JSON.stringify([bot.name, bot.avatar, faces.get(bot.id) ?? null, doing.line, doing.waits]);
      let card = this.cards.get(key);
      if (card && card.sig !== sig) {
        const fresh = this.botCard(bot, doing, faces);
        card.el.replaceWith(fresh);
        card = { el: fresh, sig };
        this.cards.set(key, card);
      }
      if (!card) {
        card = { el: this.botCard(bot, doing, faces), sig };
        this.cards.set(key, card);
      }
      if (card.el === cursor) cursor = cursor.nextElementSibling;
      else this.listEl.insertBefore(card.el, cursor);
    }
    for (const { thread, kind } of entries) {
      // A card on its way out keeps its place; the others are laid after it.
      while (cursor instanceof HTMLElement && this.leaving.has(cursor) && !shown.has(cursor)) cursor = cursor.nextElementSibling;
      const sig = JSON.stringify([kind, thread.title, thread.ask, thread.failed, thread.lastSaid, thread.cwd, thread.runsOn ?? null]);
      let card = this.cards.get(thread.id);
      // A card being typed in is not drawn again under the keyboard; it is when the keyboard leaves it.
      if (card && card.sig !== sig && !card.el.contains(document.activeElement) && !this.leaving.has(card.el)) {
        const fresh = this.card(thread, kind);
        card.el.replaceWith(fresh);
        card = { el: fresh, sig };
        this.cards.set(thread.id, card);
      }
      if (!card) {
        card = { el: this.card(thread, kind), sig };
        this.cards.set(thread.id, card);
      }
      if (card.el === cursor) cursor = cursor.nextElementSibling;
      else this.listEl.insertBefore(card.el, cursor);
    }
  }

  /** What a card was answered for: when it changes, the conversation has moved on and may wait again. */
  private answerKey(thread: ThreadSummary): string {
    // Its last change: any new turn, request or failure changes it (the words alone do not: a turn may say them again).
    return JSON.stringify([thread.ask?.id ?? null, thread.updatedAt]);
  }

  /**
   * One of Orca's bots that waits: its face and name, what it waits on in its own words ("Needs you · 2", "Asks: …"),
   * and a press that opens its Home Chat, where its items and its questions are answered.
   */
  private botCard(bot: OrcaBot, doing: BotNow, faces: ReturnType<typeof facesOf>): HTMLElement {
    const open = (): void => this.deps.openBot?.(bot.id);
    const head = h(
      'button',
      { class: 'ib-head', type: 'button', title: `Open ${bot.name}’s chat`, on: { click: open } },
      h('span', { class: 'ib-face' }, botFace(bot, faces, 16)),
      h('span', { class: 'ib-title' }, bot.name),
      h('span', { class: 'ib-kind question' }, doing.waits > 1 ? `Needs you · ${doing.waits}` : 'Needs you'),
    );
    return h(
      'article',
      { class: 'ib-card bot', dataset: { bot: bot.id }, attrs: { 'aria-label': `${bot.name}: needs you${doing.waits > 1 ? `, ${doing.waits}` : ''}` } },
      head,
      h('div', { class: 'ib-meta' }, 'Orca bot'),
      h('p', { class: 'ib-says' }, doing.line.startsWith('Needs you') ? `${bot.needsYou} ${bot.needsYou === 1 ? 'item waits' : 'items wait'} for your answer` : doing.line),
      h('div', { class: 'ib-choices' }, h('button', { class: 'ib-chip primary', type: 'button', on: { click: open } }, 'Open chat')),
    );
  }

  private card(thread: ThreadSummary, kind: Kind): HTMLElement {
    const project = basename(thread.cwd) || 'No project';
    const head = h(
      'button',
      { class: 'ib-head', type: 'button', title: `Open “${thread.title}”`, on: { click: () => this.open(thread.id) } },
      h('span', { class: 'ib-title' }, thread.title || 'A conversation'),
      h('span', { class: `ib-kind ${kind}` }, KIND_WORDS[kind]),
    );
    const meta = h('div', { class: 'ib-meta' }, project);
    const card = h('article', { class: `ib-card ${kind}`, dataset: { thread: thread.id }, attrs: { 'aria-label': `${thread.title}: ${KIND_WORDS[kind]}` } }, head, meta);
    const said = (words: string): HTMLElement => h('p', { class: 'ib-says' }, words);
    if (kind === 'approval' && thread.ask) {
      card.append(said(thread.ask.detail ? `${thread.ask.title}\n${thread.ask.detail}` : thread.ask.title));
      const ask = thread.ask;
      card.append(
        h(
          'div',
          { class: 'ib-choices' },
          ...ask.choices.map((choice) =>
            h(
              'button',
              { class: `ib-chip${choice.id === 'deny' ? '' : choice.id === 'allow' ? ' primary' : ''}`, type: 'button', on: { click: () => void this.answer(card, thread, { requestId: ask.id, choice: choice.id, ...(choice.option ? { option: choice.option } : {}) }) } },
              choice.label,
            ),
          ),
        ),
      );
    } else if (kind === 'question' && thread.ask && thread.ask.kind !== 'question') {
      // Never answered from the inbox: a secret's field, a link's or a report's choices stand on its card in the conversation.
      card.append(said(thread.ask.title), h('div', { class: 'ib-choices' }, h('button', { class: 'ib-chip primary', type: 'button', on: { click: () => this.open(thread.id) } }, 'Answer')));
    } else if (kind === 'question' && thread.ask) {
      card.append(said(thread.ask.title));
      const holder = h('div', { class: 'ib-question' });
      card.append(holder);
      void this.questionOf(thread.id, thread.ask.id).then((questions) => this.fillQuestion(card, holder, thread, questions));
    } else if (kind === 'plan' && thread.ask) {
      card.append(said(thread.ask.detail || thread.ask.title), h('div', { class: 'ib-choices' }, h('button', { class: 'ib-chip primary', type: 'button', on: { click: () => this.open(thread.id) } }, 'Read the plan')));
    } else {
      card.append(said(kind === 'failed' ? (thread.failed ?? '') : thread.lastSaid));
      card.append(this.replyBox(card, thread));
      if (kind === 'done') {
        card.append(
          h('button', { class: 'iconbtn sm ib-dismiss', type: 'button', title: 'Mark as seen', attrs: { 'aria-label': `Mark “${thread.title}” as seen` }, on: { click: () => this.seen(card, thread) } }, icon('x', 12)),
        );
      }
    }
    return card;
  }

  /** A box to say something to the conversation, sent with Return or its button. */
  private replyBox(card: HTMLElement, thread: ThreadSummary): HTMLElement {
    const input = h('input', { class: 'ib-reply-input', type: 'text', attrs: { placeholder: 'Reply…', 'aria-label': `Reply to “${thread.title}”`, autocomplete: 'off' } });
    input.value = this.drafts.get(thread.id) ?? '';
    input.addEventListener('input', () => this.drafts.set(thread.id, input.value));
    const send = (): void => {
      const text = input.value.trim();
      if (text === '') return;
      void this.reply(card, thread, text);
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        send();
      }
    });
    const button = h('button', { class: 'ib-send', type: 'button', title: 'Send', attrs: { 'aria-label': 'Send' }, on: { click: send } }, icon('arrowup', 12));
    return h('div', { class: 'ib-reply' }, input, button);
  }

  private questionOf(threadId: string, requestId: string): Promise<AgentQuestion[] | null> {
    let known = this.questions.get(requestId);
    if (!known) {
      known = api
        .invoke('agent:view', { threadId })
        .then((view) => {
          const request = view?.thread.requests.find((one) => one.id === requestId);
          return request?.kind === 'question' ? request.questions : null;
        })
        .catch(() => null);
      this.questions.set(requestId, known);
    }
    return known;
  }

  /** One question: its options and an Other box, and Send. Several: they are answered in the conversation. */
  private fillQuestion(card: HTMLElement, holder: HTMLElement, thread: ThreadSummary, questions: AgentQuestion[] | null): void {
    const requestId = thread.ask?.id ?? '';
    const question = questions?.length === 1 ? questions[0] : undefined;
    if (!question) {
      holder.replaceChildren(h('div', { class: 'ib-choices' }, h('button', { class: 'ib-chip primary', type: 'button', on: { click: () => this.open(thread.id) } }, questions && questions.length > 1 ? `Answer ${questions.length} questions` : 'Answer')));
      return;
    }
    const chosen = this.chosen.get(requestId) ?? new Set<string>();
    this.chosen.set(requestId, chosen);
    const send = h('button', { class: 'ib-chip primary ib-q-send', type: 'button', on: { click: () => answer() } }, 'Send');
    const otherInput = h('input', { class: 'ib-other-input', type: 'text', attrs: { placeholder: 'Other…', 'aria-label': 'Your own answer', autocomplete: 'off' } });
    otherInput.value = this.other.get(requestId) ?? '';
    const options = question.options.map((option) =>
      h(
        'button',
        { class: `ib-option${chosen.has(option.label) ? ' on' : ''}`, type: 'button', title: option.description, attrs: { 'aria-pressed': String(chosen.has(option.label)) }, on: { click: () => pick(option.label) } },
        h('span', { class: `ib-mark ${question.multi ? 'box' : 'radio'}`, attrs: { 'aria-hidden': 'true' } }),
        option.label,
      ),
    );
    const sync = (): void => {
      const own = otherInput.value.trim() !== '';
      options.forEach((el, at) => {
        const on = !own && chosen.has(question.options[at]!.label);
        el.classList.toggle('on', on);
        el.setAttribute('aria-pressed', String(on));
      });
      send.disabled = !own && chosen.size === 0;
    };
    const pick = (label: string): void => {
      if (!question.multi) chosen.clear();
      if (question.multi && chosen.has(label)) chosen.delete(label);
      else chosen.add(label);
      otherInput.value = '';
      this.other.delete(requestId);
      sync();
    };
    const answer = (): void => {
      const own = otherInput.value.trim();
      const labels = own !== '' && question.custom !== false ? [own] : [...chosen];
      if (labels.length === 0) return;
      void this.answer(card, thread, { requestId, answers: [{ question: question.id, labels }] });
    };
    otherInput.addEventListener('input', () => {
      this.other.set(requestId, otherInput.value);
      sync();
    });
    otherInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        answer();
      }
    });
    holder.replaceChildren(
      h('div', { class: 'ib-options' }, ...options, question.custom !== false ? h('label', { class: 'ib-other' }, h('span', { class: `ib-mark ${question.multi ? 'box' : 'radio'}`, attrs: { 'aria-hidden': 'true' } }), otherInput) : null),
      h('div', { class: 'ib-choices' }, send),
    );
    sync();
  }

  private async answer(card: HTMLElement, thread: ThreadSummary, answer: { requestId: string; choice?: 'allow' | 'allow-session' | 'deny'; option?: string; answers?: Array<{ question: string; labels: string[] }> }): Promise<void> {
    if (this.leaving.has(card)) return;
    this.leaving.add(card);
    try {
      await api.invoke('agent:answer', { threadId: thread.id, ...answer });
    } catch (error) {
      this.leaving.delete(card);
      this.deps.report(error);
      return;
    }
    this.away(card, thread);
  }

  private async reply(card: HTMLElement, thread: ThreadSummary, text: string): Promise<void> {
    // Two Returns (or a Return and the button) before the first send came back send it once.
    if (this.leaving.has(card)) return;
    this.leaving.add(card);
    try {
      await api.invoke('agent:send', { threadId: thread.id, text });
    } catch (error) {
      this.leaving.delete(card);
      this.deps.report(error);
      return;
    }
    this.drafts.delete(thread.id);
    this.away(card, thread);
  }

  private seen(card: HTMLElement, thread: ThreadSummary): void {
    if (this.leaving.has(card)) return;
    this.away(card, thread);
    void api.invoke('agent:seen', { threadId: thread.id }).catch((error: unknown) => this.deps.report(error));
  }

  /** The card is gone at once; the cards under it take its place without motion. It comes back only when its conversation waits anew. */
  private away(card: HTMLElement, thread: ThreadSummary): void {
    // Answered as the conversation stands now (the card's own copy may be older): it comes back when that changes.
    this.answered.set(thread.id, this.answerKey(this.store.state.threads.find((one) => one.id === thread.id) ?? thread));
    this.leaving.delete(card);
    if (this.cards.get(thread.id)?.el === card) this.cards.delete(thread.id);
    card.remove();
    this.render(this.store.state);
  }

  /** The conversation in front: its tab. */
  private open(threadId: string): void {
    const items = this.store.state.snapshot?.items ?? {};
    const item = Object.values(items).find((one) => one.kind === 'agent' && one.threadId === threadId);
    if (item) void api.invoke('item:activate', { itemId: item.id }).catch((error: unknown) => this.deps.report(error));
  }
}
