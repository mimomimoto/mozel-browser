// The reply strip: when an AI CLI (Claude Code, Codex, …) answers or asks in a session that is out
// of view, a strip rises under the stage with what it said and a way to reply: a field, or the
// choices of the menu it shows. A shell back at its prompt never raises it. The strip leaves by
// itself after a while (the mark in the sidebar and on the Dock stays); ⌘J brings it back, also
// for an AI that simply waits.
//
// The strip quotes one paragraph on one line. A click on it (or ⇧⌘J) unfolds it upward into a
// sheet with the whole turn (the prompt, what the AI did and everything it said), as it reads
// on the terminal. The words rise to the top of the sheet, the field stays in place, and the
// stage makes room while the sheet is open.

import { stableTitle } from '../../shared/ai-cli.ts';
import { readScreen, readTurn, type ScreenReading, type TurnBlock } from '../../shared/excerpt.ts';
import { NOTIFICATION_FIXED, type NotificationSettings, type PtySessionInfo } from '../../shared/ipc.ts';
import { advanceNotice, cycleNotice, dropNotice, keepNotices, NO_NOTICES, pushNotice, type Notices } from '../../shared/notices.ts';
import { awaitsReply, replyHeadline } from '../../shared/session-status.ts';
import { h, icon } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { EASE_OUT, EASE_SHEET, prefersReducedMotion } from '../lib/motion.ts';
import { carriesReplies, type Store, type UiState } from '../store.ts';
import { pressChoice } from '../lib/answer.ts';

export interface ReplyBarDeps {
  settings: () => NotificationSettings;
  /** Bare keys for the session's terminal (Enter, Escape, arrows, the digit of a choice). */
  write: (sessionId: string, data: string) => void;
  /** A reply: the text, then Enter as a key of its own (main refuses when no AI holds the terminal any more). */
  reply: (sessionId: string, text: string) => void;
  /** The session's terminal rows down to the bottom of its screen (including some scrollback), and its width; null without a terminal. */
  screen: (sessionId: string) => { rows: string[]; cols: number } | null;
  /** The session's last rows (scrollback included), and which of them are soft-wrapped continuations of the row above. */
  turn: (sessionId: string) => { rows: string[]; cols: number; wrapped: boolean[] } | null;
  /** Shows the session's terminal. */
  open: (sessionId: string) => void;
  /** Marks the session as waiting (the strip found a menu before any hook reported it). */
  mark: (sessionId: string) => void;
  /** The session was dealt with from the strip: its attention mark goes. */
  handled: (sessionId: string) => void;
  /** Is the session's terminal on screen? Then nothing needs to be offered here. */
  inView: (sessionId: string) => boolean;
  /** The strip takes `height` px under the stage, or gives it back; `animate` lets the panes glide (with `timing`, when given). */
  room: (open: boolean, animate: boolean, height: number, timing?: { duration: number; easing: string }) => void;
  /** How high the area is that the stage and the strip share. */
  space: () => number;
  /** Hands the keyboard back to the page, terminal or editor. */
  focusContent: () => void;
  /** A drag is under way (a tab, a divider): the layout must not move under the pointer. */
  busy: () => boolean;
}

/** Why the strip is told about a session: its AI answered, its terminal merely went quiet, or it rang the bell. */
export type NoticeKind = 'answer' | 'quiet' | 'bell';

/** After the pointer or the keyboard leaves the strip, it stays at least this long. */
const GRACE_MS = 2500;
/** After a reply from the strip, the session's next stop raises the strip again, however soon it comes. */
const EXPECT_MS = 20_000;
const NO_READING: ScreenReading = { text: '', choices: [], selected: -1 };
/** The strip's row. */
const BAR = 44;
/**
 * How the sheet opens and folds. It travels far (up to six tenths of the window's height): on
 * the strong ease-out of everything else it would cover a third of that in its first frame, so
 * it has the softer curve of a drawer and a little longer; it leaves faster than it comes. The
 * panes are given the same timing (Stage.glide), so that their edge and the sheet's stay
 * together.
 */
const UNFOLD = { duration: 320, easing: EASE_SHEET } as const;
const FOLD = { duration: 260, easing: EASE_SHEET } as const;
/** The whole card (its ring lies outside its box), and the card clipped to its last row while it grows out of the strip. */
const WHOLE = 'inset(-2px -2px -2px -2px round 10px)';
const cut = (rise: number): string => `inset(${rise}px -2px -2px -2px round 10px)`;

/** What a part shows, at one instant, of the properties the sheet animates. */
interface Pose {
  clipPath: string;
  transform: string;
  opacity: string;
  textIndent: string;
}

/** An animation the sheet started (the strip's own arrival is a stylesheet transition and keeps running). */
const ours = (animation: Animation): boolean => !(animation instanceof CSSTransition);

/** The speaker: the session's name, plus the AI's when the name does not already say it ("zsh · claude"). */
function speaker(session: PtySessionInfo): string {
  // Strip the spinner some programs animate before their title, so the name does not blink.
  const title = stableTitle(session.title);
  const ai = session.ai;
  if (!ai || title.toLowerCase().includes(ai.split('-')[0]!)) return title;
  return `${title} · ${ai}`;
}

/** What a reading says, to tell whether the screen still shows the same thing. */
function signature(reading: ScreenReading): string {
  return `${reading.text}\n${reading.choices.map((choice) => choice.label).join('\n')}`;
}

/** Writes only what changed: the strip is redrawn on every store update while it is up. */
function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export class ReplyBar {
  readonly el: HTMLElement;
  private readonly who: HTMLElement;
  private readonly status: HTMLElement;
  private readonly line: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly choices: HTMLElement;
  private readonly more: HTMLButtonElement;
  private readonly head: HTMLElement;
  private readonly foot: HTMLElement;
  /** The whole turn, above the strip's row while the strip is unfolded. */
  private readonly sheet: HTMLElement;
  private readonly unfold: HTMLButtonElement;
  /** Where the strip is heading: the sheet, or the row. The card's layout (its class) stays until a fold has arrived. */
  private expanded = false;
  private drawnTurn = '';
  private height = BAR;
  /** Ends a fold that is still under way (its animation is cut short). */
  private endFold: (() => void) | null = null;
  private notices: Notices = NO_NOTICES;
  /** Sessions the strip offers without an attention mark: summoned with ⌘J, or showing a menu no hook has reported yet. */
  private held = new Set<string>();
  /** Sessions just answered from here, with a deadline: the strip returns as soon as one stops again. */
  private expecting = new Map<string, number>();
  /** What a session's screen said when the strip last left unanswered: not offered again uninvited. */
  private passed = new Map<string, string>();
  /** The session the strip is drawn for, and what was read off its screen. */
  private shown: string | null = null;
  private reading: ScreenReading = NO_READING;
  private drawnChoices = '';
  private isOpen = false;
  private hovered = false;
  private windowFocused = true;
  private timer: number | null = null;
  private remaining = 0;
  private startedAt = 0;
  private retry: number | null = null;

  private readonly store: Store;
  private readonly deps: ReplyBarDeps;

  constructor(store: Store, deps: ReplyBarDeps) {
    this.store = store;
    this.deps = deps;
    this.who = h('b', { class: 'who' });
    this.status = h('span', { class: 'status' });
    this.line = h('span', { class: 'line' });
    this.input = h('input', { class: 'reply', spellcheck: false, attrs: { autocomplete: 'off', name: 'reply' } });
    this.choices = h('div', { class: 'choices', hidden: true, attrs: { role: 'group', 'aria-label': 'Choices' } });
    this.more = h('button', { class: 'key more', hidden: true, on: { click: () => this.next() } });
    // An arrow that points where the sheet will come from; the words beside it open it as well.
    this.unfold = h(
      'button',
      { class: 'iconbtn sm unfold', hidden: true, attrs: { 'aria-expanded': 'false', 'aria-controls': 'reply-sheet' }, on: { click: () => this.setExpanded(!this.expanded, true) } },
      icon('chevron', 13),
    );
    this.sheet = h('div', { class: 'sheet', id: 'reply-sheet', hidden: true, tabIndex: 0, attrs: { role: 'region', 'aria-label': 'The whole answer' } });
    this.sheet.addEventListener('scroll', () => this.shade(), { passive: true });
    for (const type of ['keydown', 'blur']) this.sheet.addEventListener(type, () => this.sheet.classList.remove('quiet'));
    // The strip's parts in two groups. Folded, they stand in one row (the groups have no box of
    // their own); unfolded, the head is the sheet's top row and the foot its bottom row.
    this.head = h(
      'div',
      { class: 'head' },
      h('span', { class: 'mark' }),
      // Announced politely: the strip never takes the keyboard by itself.
      h('div', { class: 'msg', attrs: { role: 'status', 'aria-live': 'polite' } }, this.who, this.status, this.line),
      this.unfold,
      h('button', { class: 'btn sm open-session', title: 'Open the session', on: { click: () => this.openSession() } }, 'Open'),
      h('button', { class: 'iconbtn sm dismiss', title: 'Dismiss', on: { click: () => this.dismiss(true) } }, icon('x', 13)),
    );
    this.foot = h(
      'div',
      { class: 'foot' },
      this.input,
      this.choices,
      h('button', { class: 'key', title: 'Send Enter to the session', attrs: { 'aria-label': 'Send Enter to the session' }, on: { click: () => this.key('\r') } }, '↩'),
      h('button', { class: 'key', title: 'Send Escape to the session', attrs: { 'aria-label': 'Send Escape to the session' }, on: { click: () => this.key('\x1b') } }, 'esc'),
      this.more,
    );
    this.el = h('div', { class: 'replybar', attrs: { inert: '' } }, this.head, this.sheet, this.foot);
    this.head.addEventListener('click', (event) => {
      // The words open and fold it. The second click of a double click is not a change of mind.
      if (!(event.target as HTMLElement).closest('button') && event.detail < 2) this.setExpanded(!this.expanded, true);
    });
    // Pressing the strip's own surface (the words, the gaps between parts) does not move focus, so a
    // reply in progress keeps its caret. The sheet's text can still be pressed to select it.
    this.el.addEventListener('mousedown', (event) => {
      if (!(event.target as HTMLElement).closest('button, input, .sheet')) event.preventDefault();
    });

    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        this.send(event.metaKey || event.ctrlKey);
      }
    });
    // Arrow keys move between a menu's choices, as in the menu itself (left/right in the row, up/down in the sheet's column).
    this.choices.addEventListener('keydown', (event) => {
      const forward = event.key === 'ArrowRight' || (this.expanded && event.key === 'ArrowDown');
      const back = event.key === 'ArrowLeft' || (this.expanded && event.key === 'ArrowUp');
      if (!forward && !back) return;
      const buttons = [...this.choices.querySelectorAll<HTMLButtonElement>('.choice')];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (at === -1) return;
      event.preventDefault();
      buttons[(at + (forward ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    });
    this.el.addEventListener('keydown', (event) => {
      // A composing input method owns its keys (Escape cancels the composition, arrows walk the candidates).
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        // The first Escape folds the sheet; the next one sends the strip away.
        if (this.expanded) this.setExpanded(false, false);
        else this.dismiss(false);
        return;
      }
      const by = this.reads(event);
      if (by !== 0) {
        event.preventDefault();
        this.sheet.scrollBy({ top: by });
      }
    });
    // The clock stops while the strip is being read or used.
    this.el.addEventListener('pointerenter', () => {
      this.hovered = true;
      this.disarm();
    });
    this.el.addEventListener('pointerleave', () => {
      this.hovered = false;
      this.arm(false);
    });
    this.el.addEventListener('focusin', () => this.disarm());
    this.el.addEventListener('focusout', () => window.setTimeout(() => this.arm(false), 0));
    // The window was resized while the sheet is open: refit the card to what the stage can spare.
    window.addEventListener('resize', () => {
      if (this.isOpen && this.expanded) this.settle(false);
    });
    // Likewise when the strip itself changes width (a drawer beside the stage, the sidebar's edge):
    // its text wraps anew and the card takes the height that needs.
    let width = 0;
    new ResizeObserver(([entry]) => {
      const now = Math.round(entry?.contentRect.width ?? 0);
      if (now === width) return;
      width = now;
      if (this.isOpen && this.expanded) this.settle(false);
    }).observe(this.el);
  }

  /**
   * Something happened in a session that is out of view. The strip rises when an AI holds that
   * terminal and there is something to offer:
   * - hooks reported an answer or a question: always;
   * - the output went quiet after a streak (no hooks): when it said something or shows a menu;
   * - the terminal merely went quiet (it just started, or its hooks say it is still working), or it
   *   rang the bell: when it shows a menu;
   * - it stopped right after a reply from the strip: as an answer, however short
   *   (after "No, do something else" it is back at its prompt at once, waiting for words).
   */
  notify(sessionId: string, kind: NoticeKind): void {
    // The Sessions drawer and the Wall already show the same session with the same field.
    if (!this.deps.settings().replyBar || carriesReplies(this.store.state.panel)) return;
    // Only an AI is replied to from here: text typed into a shell prompt would run as a command.
    const session = this.store.session(sessionId);
    if (!session?.ai) return;
    const reading = this.read(session);
    const menu = reading.choices.length > 0;
    const sure = kind === 'answer' && session.agent !== null;
    const expected = (this.expecting.get(sessionId) ?? 0) > performance.now();
    if (!sure && !menu && !expected && !(kind === 'answer' && reading.text !== '')) return;
    // A program that keeps redrawing the same question must not bring back a strip that was sent away.
    if (!sure && !expected && this.passed.get(sessionId) === signature(reading)) return;
    this.expecting.delete(sessionId);
    this.passed.delete(sessionId);
    if (kind !== 'answer') {
      // Nobody else has marked it. A menu found here is held until dealt with; an expected stop is news like any answer.
      if (!expected) this.held.add(sessionId);
      this.deps.mark(sessionId);
    }
    this.notices = pushNotice(this.notices, sessionId);
    this.sync(true);
  }

  /**
   * ⌘J: the strip for the next AI, with the keyboard in it: first those that wait with news,
   * then any other that is not at work. False when there is none.
   */
  summon(): boolean {
    const state = this.store.state;
    const marked = this.waiting(state);
    const others = state.sessions.filter((s) => awaitsReply(s) && !marked.includes(s.id) && !this.deps.inView(s.id)).map((s) => s.id);
    const candidates = [...marked, ...others];
    if (candidates.length === 0) return false;
    // The Sessions drawer or the Wall is up: their cards already carry the same field.
    if (carriesReplies(state.panel)) return true;
    this.notices = cycleNotice(this.notices, candidates);
    if (this.notices.current !== null && !marked.includes(this.notices.current)) this.held.add(this.notices.current);
    this.sync(false);
    this.focusReply();
    return true;
  }

  /**
   * ⇧⌘J: the strip with its sheet open and the keyboard in it, or, when the sheet is open, the
   * sheet folded again. False when no AI session has anything to read.
   */
  readWhole(): boolean {
    if (this.isOpen && this.expanded) {
      this.setExpanded(false, false);
      return true;
    }
    if (!this.isOpen && !this.summon()) return false;
    if (carriesReplies(this.store.state.panel)) return true;
    this.setExpanded(true, false);
    this.focusReply();
    return this.isOpen;
  }

  /** Esc, the close button or the clock. The session keeps its mark; ⌘J brings the strip back. */
  dismiss(animate: boolean): void {
    const hadFocus = this.el.contains(document.activeElement);
    if (this.notices.current !== null) {
      this.held.delete(this.notices.current);
      this.passed.set(this.notices.current, signature(this.reading));
    }
    this.notices = advanceNotice(this.notices);
    this.sync(animate);
    if (hadFocus && this.notices.current === null) this.deps.focusContent();
  }

  /** Called on every store change: sessions that stopped waiting leave, texts stay fresh. */
  render(state: UiState): void {
    const before = this.notices;
    if (carriesReplies(state.panel)) {
      this.notices = NO_NOTICES;
      this.held.clear();
    } else {
      // A session the strip holds by itself stays while an AI is still there and its terminal is out of view.
      for (const id of [...this.held]) {
        const session = state.sessions.find((s) => s.id === id);
        if (!session || session.status === 'exited' || session.ai === null || this.deps.inView(id)) this.held.delete(id);
      }
      this.notices = keepNotices(this.notices, new Set([...this.waiting(state), ...this.held]));
    }
    if (this.notices !== before || this.isOpen) this.sync(!keyboardDriven());
  }

  /** The window lost or regained focus: the clock only runs while it is focused. */
  setWindowFocused(focused: boolean): void {
    this.windowFocused = focused;
    if (focused) this.arm(false);
    else this.disarm();
  }

  // ----- drawing ---------------------------------------------------------------------------

  /** Sessions an AI waits in: marked for attention, alive, and with an AI CLI still holding the terminal. */
  private waiting(state: UiState): string[] {
    return state.attention.filter((id) => state.sessions.some((s) => s.id === id && s.status !== 'exited' && s.ai !== null));
  }

  /** What the session's screen says: its last words, or the menu it shows (shared/excerpt.ts). */
  private read(session: PtySessionInfo): ScreenReading {
    const screen = this.deps.screen(session.id);
    return screen ? readScreen(screen.rows, screen.cols) : { ...NO_READING, text: session.lastLine.trim() };
  }

  private sync(animate: boolean): void {
    const session = this.notices.current ? this.store.session(this.notices.current) : undefined;
    if (!session) {
      this.shown = null;
      this.disarm();
      this.setOpen(false, animate);
      return;
    }
    const fresh = this.shown !== session.id;
    if (fresh) {
      this.shown = session.id;
      this.input.value = '';
      // Another session, or the strip anew: it comes as one row.
      this.fold();
    }
    this.draw(session);
    this.setOpen(true, animate);
    if (fresh) this.arm(true);
  }

  private draw(session: PtySessionInfo): void {
    const typing = this.el.contains(document.activeElement);
    const reading = this.read(session);
    this.reading = reading;
    const menu = reading.choices.length > 0;
    const name = speaker(session);
    // "replied" needs words to go with it.
    const news = reading.text !== '' && this.store.state.attention.includes(session.id) && !this.held.has(session.id);
    const headline = replyHeadline(session, news, menu);
    setText(this.who, name);
    setText(this.status, headline);
    this.status.hidden = headline === '';
    setText(this.line, reading.text);
    if (this.line.title !== reading.text) this.line.title = reading.text;
    this.line.hidden = reading.text === '';

    // A menu is answered with its choices; anything else with words.
    const drawn = menu ? `${reading.selected}\n${reading.choices.map((choice) => choice.label).join('\n')}` : '';
    if (drawn !== this.drawnChoices) {
      this.drawnChoices = drawn;
      this.choices.replaceChildren(
        ...reading.choices.map((choice, index) =>
          h('button', { class: `choice${index === reading.selected ? ' selected' : ''}`, title: choice.label, attrs: index === reading.selected ? { 'aria-current': 'true' } : {}, on: { click: () => this.choose(index) } }, choice.label),
        ),
      );
      this.input.hidden = menu;
      this.choices.hidden = !menu;
      // The keyboard was in the strip: it stays in what replaced the field or the choices.
      if (typing && !this.el.contains(document.activeElement)) this.focusReply();
    }
    const label = `Reply to ${name}`;
    if (this.input.placeholder !== `${label}…`) {
      this.input.placeholder = `${label}…`;
      this.input.setAttribute('aria-label', label);
    }
    const queued = this.notices.queue.length;
    this.more.hidden = queued === 0;
    const moreLabel = queued === 1 ? 'One more AI session waits' : `${queued} more AI sessions wait`;
    if (this.more.title !== moreLabel) {
      this.more.textContent = `+${queued}`;
      this.more.title = moreLabel;
      this.more.setAttribute('aria-label', moreLabel);
    }
    // Something to read: the arrow is there, and says which way it goes.
    const readable = this.readable();
    this.unfold.hidden = !readable;
    this.head.classList.toggle('opens', readable);
    const unfoldLabel = this.expanded ? 'Fold the answer' : 'Read the whole answer';
    if (this.unfold.title !== unfoldLabel) {
      this.unfold.title = unfoldLabel;
      this.unfold.setAttribute('aria-label', unfoldLabel);
    }
    if (this.expanded) {
      if (!readable) this.fold();
      // The terminal's content changed while the sheet is open: redraw it and refit the stage (without motion).
      else if (this.drawTurn(session)) this.settle(false);
    }
  }

  // ----- the sheet ---------------------------------------------------------------------------

  /** There is more to read than the row shows: words, or a menu with what it is about. */
  private readable(): boolean {
    return this.reading.text !== '' || this.reading.choices.length > 0;
  }

  /** Draws the turn into the sheet. False when it already shows it. */
  private drawTurn(session: PtySessionInfo): boolean {
    const source = this.deps.turn(session.id);
    let blocks: TurnBlock[] = source ? readTurn(source.rows, source.cols, source.wrapped).blocks : [];
    // No terminal to read from (or nothing found on it): what the row quotes.
    if (blocks.length === 0 && this.reading.text !== '') blocks = [{ kind: 'said', text: this.reading.text }];
    const drawn = JSON.stringify(blocks);
    if (drawn === this.drawnTurn) return false;
    this.drawnTurn = drawn;
    this.sheet.replaceChildren(
      ...blocks.map((block) =>
        // The user's own line carries the mark of a prompt, not a word.
        h('div', { class: `turn ${block.kind}` }, block.kind === 'you' ? h('span', { class: 'turn-mark', attrs: { 'aria-hidden': 'true' } }, icon('chevron', 11)) : null, h('div', { class: 'text' }, block.text)),
      ),
    );
    return true;
  }

  /** How high the unfolded card is: as high as the turn asks for, as far as the stage can spare it. */
  private fit(): number {
    const spare = Math.max(200, Math.round(this.deps.space() * 0.62));
    this.sheet.style.maxHeight = `${Math.max(72, spare - this.head.offsetHeight - this.foot.offsetHeight)}px`;
    return this.el.offsetHeight;
  }

  /** The card has its height: the stage makes room for it (gliding when asked), and the sheet updates its fade. */
  private settle(animate: boolean): void {
    const height = this.fit();
    if (height !== this.height) {
      this.height = height;
      this.deps.room(true, animate, height);
    }
    this.shade();
  }

  /** The sheet fades at the edge where more of the turn is scrolled out of view. */
  private shade(): void {
    const sheet = this.sheet;
    sheet.classList.toggle('more-above', sheet.scrollTop > 1);
    sheet.classList.toggle('more-below', sheet.scrollTop + sheet.clientHeight < sheet.scrollHeight - 1);
  }

  /** In place, as one row: the state the strip arrives and leaves in. */
  private fold(): void {
    // A fold still under way is finished by now; an opening is cut short.
    this.stopUnfolding();
    if (!this.expanded) return;
    this.expanded = false;
    this.drawnTurn = '';
    // The sheet had focus and is about to be hidden.
    if (document.activeElement === this.sheet) this.sheet.blur();
    this.el.classList.remove('expanded');
    this.sheet.hidden = true;
    this.unfold.setAttribute('aria-expanded', 'false');
    this.height = BAR;
    if (this.isOpen) this.deps.room(true, false, BAR);
  }

  /** The parts the sheet moves when it opens or folds. */
  private movingParts(): Element[] {
    return [this.el, this.head, this.sheet, this.unfold, ...this.unfold.children, this.line, ...this.foot.children];
  }

  /**
   * What each part shows this instant, when the sheet is in the middle of opening or folding: a
   * click that turns it round picks every part up from there. Null when nothing is under way.
   */
  private poses(): Map<Element, Pose> | null {
    const poses = new Map<Element, Pose>();
    for (const el of this.movingParts()) {
      if (!el.getAnimations().some(ours)) continue;
      const style = getComputedStyle(el);
      poses.set(el, { clipPath: style.clipPath, transform: style.transform, opacity: style.opacity, textIndent: style.textIndent });
    }
    return poses.size > 0 ? poses : null;
  }

  /** Detaches the parts from any unfinished animation: the next movement sets where they go. */
  private dropUnfolding(): void {
    this.endFold = null;
    for (const el of this.movingParts()) {
      for (const animation of el.getAnimations()) if (ours(animation)) animation.cancel();
    }
  }

  /** Finishes whatever the sheet is in the middle of: an opening ends open, a fold ends as the row. */
  private stopUnfolding(): void {
    const end = this.endFold;
    this.dropUnfolding();
    end?.();
  }

  /** Positions of the parts that sit in one place in the row and another in the card. */
  private places(): Map<Element, DOMRect> {
    return new Map([this.unfold, ...this.foot.children].map((el) => [el, el.getBoundingClientRect()] as const));
  }

  /** Their row positions, measured while the card is shown: the row is laid out for a moment, with no paint in between. */
  private rowPlaces(): Map<Element, DOMRect> {
    const at = this.sheet.scrollTop;
    // Without the class the sheet is not laid out; in the row it would be one more part and push the others aside.
    this.el.classList.remove('expanded');
    const places = this.places();
    this.el.classList.add('expanded');
    if (this.sheet.scrollTop !== at) this.sheet.scrollTop = at;
    return places;
  }

  /**
   * Opens the sheet above the strip's row, or folds it back. From the pointer, the card grows out
   * of the row: the words rise with its upper edge, the field stays in place and widens, and the
   * turn fades in under the words; the stage's lower edge travels with the card's upper one. A
   * click while it is still moving reverses it from where it is. From the keyboard, or with
   * reduced motion, it changes at once.
   */
  private setExpanded(open: boolean, byPointer: boolean): void {
    if (!this.isOpen || this.deps.busy()) return;
    const session = this.notices.current ? this.store.session(this.notices.current) : undefined;
    if (!session || (open && !this.readable())) return;
    const pointer = byPointer && !keyboardDriven();
    const move = pointer && !prefersReducedMotion();
    if (open === this.expanded) {
      // Already there, or on its way; asked from the keyboard it arrives at once.
      if (!move) this.stopUnfolding();
      return;
    }
    // Still moving the other way: every part is picked up where it is. Otherwise any running animation is finished first.
    const from = move ? this.poses() : null;
    if (from) this.dropUnfolding();
    else this.stopUnfolding();
    const pose = (el: Element): Pose | undefined => from?.get(el);
    const timing = open ? UNFOLD : FOLD;
    const inside = this.el.contains(document.activeElement);

    if (open) {
      // When reversed, the card's layout never left; otherwise the parts start from their row positions.
      const row = move ? (from ? this.rowPlaces() : this.places()) : null;
      this.expanded = true;
      this.el.classList.add('expanded');
      this.sheet.hidden = false;
      this.unfold.setAttribute('aria-expanded', 'true');
      this.drawTurn(session);
      this.height = this.fit();
      this.deps.room(true, move, this.height, timing);
      if (!from) {
        // It opens at the answer: the prompt and the actions stand above it, a scroll away.
        const answer = [...this.sheet.querySelectorAll<HTMLElement>('.turn.said, .turn.asks')].at(-1);
        this.sheet.scrollTop = answer ? Math.max(0, answer.offsetTop - 10) : 0;
      }
      this.shade();
      this.disarm();
      this.draw(session);
      // Opened with the pointer, the sheet takes the keyboard: reading goes on with it, and Escape folds.
      if (pointer) this.focusReading();
      else if (inside && !this.el.contains(document.activeElement)) this.focusReply();
      if (!row) return;
      const rise = this.height - BAR;
      this.el.animate([{ clipPath: pose(this.el)?.clipPath ?? cut(rise) }, { clipPath: WHOLE }], timing);
      this.head.animate([{ transform: pose(this.head)?.transform ?? `translateY(${rise}px)` }, { transform: 'none' }], timing);
      this.line.animate([{ opacity: pose(this.line)?.opacity ?? 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-out' });
      // The turn fades in while the words rise off it (they pass over it: the head is opaque).
      const lifted = pose(this.sheet);
      this.sheet.animate(
        [lifted ? { opacity: lifted.opacity, transform: lifted.transform } : { opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }],
        lifted ? timing : { duration: 360, delay: 60, easing: EASE_OUT, fill: 'backwards' },
      );
      this.slide(row, false, timing, from);
      return;
    }

    // Folding. From here on the strip counts as the row; the card's layout stays until the fold has finished.
    this.expanded = false;
    this.unfold.setAttribute('aria-expanded', 'false');
    // Focus: after Escape it stays in the strip (the next Escape dismisses it); after a click it
    // goes back to the page, unless a reply was started.
    if (pointer) {
      if (this.input.hidden || this.input.value.trim() === '') this.releaseKeys();
      else this.input.focus({ preventScroll: true });
    } else if (document.activeElement === this.sheet) this.focusReply();
    const done = (): void => {
      this.el.classList.remove('expanded');
      this.sheet.hidden = true;
      this.drawnTurn = '';
      const current = this.shown === session.id ? this.store.session(session.id) : undefined;
      if (current) this.draw(current);
      this.arm(false);
    };
    const rise = this.height - BAR;
    this.height = BAR;
    if (!move) {
      done();
      this.deps.room(true, false, BAR);
      return;
    }
    const row = this.rowPlaces();
    this.deps.room(true, true, BAR, timing);
    const kept = { ...timing, fill: 'forwards' } as const;
    const closing = this.el.animate([{ clipPath: pose(this.el)?.clipPath ?? WHOLE }, { clipPath: cut(rise) }], kept);
    this.head.animate([{ transform: pose(this.head)?.transform ?? 'none' }, { transform: `translateY(${rise}px)` }], kept);
    this.line.animate([{ opacity: pose(this.line)?.opacity ?? 0 }, { opacity: 1 }], { duration: 160, delay: 100, easing: 'ease-out', fill: 'both' });
    const lifted = pose(this.sheet)?.transform ?? 'none';
    this.sheet.animate([{ opacity: pose(this.sheet)?.opacity ?? 1, transform: lifted }, { opacity: 0, transform: lifted }], { duration: 110, easing: 'ease-out', fill: 'forwards' });
    this.slide(row, true, kept, from);
    this.endFold = done;
    const finish = (): void => {
      if (this.endFold === done) this.stopUnfolding();
    };
    closing.finished.then(finish, finish);
  }

  /**
   * Animates the parts whose row position differs from their card position. Opening, a part
   * comes from its row position (`rows`); folding (`back`), it goes there. A part caught mid-way
   * (`from`) starts where it is.
   */
  private slide(rows: Map<Element, DOMRect>, back: boolean, timing: KeyframeAnimationOptions, from: Map<Element, Pose> | null): void {
    for (const [el, row] of rows) {
      const now = el.getBoundingClientRect();
      if (row.width === 0 || now.width === 0) continue;
      const run = (part: Element, property: keyof Pose, inRow: string, inCard: string, options: KeyframeAnimationOptions = timing): void => {
        part.animate([{ [property]: from?.get(part)?.[property] ?? (back ? inCard : inRow) }, { [property]: back ? inRow : inCard }], options);
      };
      if (el === this.unfold) {
        // It rides with the head; only its place along the row differs, and its arrow turns over.
        run(el, 'transform', `translateX(${row.left - now.left}px)`, 'none');
        if (el.firstElementChild) run(el.firstElementChild, 'transform', 'rotate(-90deg)', 'rotate(90deg)');
      } else if (el === this.input) {
        // The field stays in place and widens out of its old box; its text keeps to its near edge.
        const hidden = Math.max(0, row.left - now.left);
        run(el, 'clipPath', `inset(0 ${Math.max(0, now.right - row.right)}px 0 ${hidden}px round 7px)`, 'inset(0 0 0 0 round 7px)');
        run(el, 'textIndent', `${hidden}px`, '0px');
      } else if (el === this.choices) {
        // A menu's choices are laid out differently (a row of short ones, a column of full ones): cross-fade them.
        run(el, 'opacity', '0', '1', { ...timing, duration: 180 });
      } else {
        run(el, 'transform', `translate(${row.left - now.left}px, ${row.top - now.top}px)`, 'none');
      }
    }
  }

  /**
   * How far a key scrolls the sheet when pressed where it means nothing else (the field has one
   * line, a button none). 0 when it is not such a key.
   */
  private reads(event: KeyboardEvent): number {
    const target = event.target as Node;
    // Focused itself, the sheet scrolls as any text does.
    if (!this.expanded || target === this.sheet || event.metaKey || event.ctrlKey || event.altKey) return 0;
    const page = Math.max(40, this.sheet.clientHeight - 40);
    if (event.key === 'PageUp') return -page;
    if (event.key === 'PageDown') return page;
    // Between the choices of a menu the arrows move.
    if (this.choices.contains(target)) return 0;
    return event.key === 'ArrowUp' ? -40 : event.key === 'ArrowDown' ? 40 : 0;
  }

  /**
   * Focus for someone who opened the sheet to read: the field when words answer words; the sheet
   * itself when a menu waits, so that Enter cannot pick a choice nobody looked at. Up, down and
   * Escape work from both.
   */
  private focusReading(): void {
    if (this.reading.choices.length === 0) {
      this.input.focus({ preventScroll: true });
      return;
    }
    // Focus came from the pointer: no focus ring on the text until a key is pressed.
    this.sheet.classList.add('quiet');
    this.sheet.focus({ preventScroll: true });
  }

  /** Focus leaves the strip for the content (the strip's clock runs again). */
  private releaseKeys(): void {
    const active = document.activeElement;
    // A page in view takes focus in its own process, so this document would still report the strip as focused.
    if (active instanceof HTMLElement && this.el.contains(active)) active.blur();
    this.deps.focusContent();
  }

  /** Focuses the field, or the highlighted choice of a menu. */
  private focusReply(): void {
    if (this.reading.choices.length === 0) this.input.focus();
    else (this.choices.querySelector<HTMLButtonElement>('.choice.selected') ?? this.choices.querySelector<HTMLButtonElement>('.choice'))?.focus();
  }

  private setOpen(open: boolean, animate: boolean): void {
    if (open === this.isOpen) return;
    // Showing or hiding resizes the stage: never during a drag. Retry once it is over.
    if (this.deps.busy()) {
      if (this.retry === null) {
        this.retry = window.setTimeout(() => {
          this.retry = null;
          this.sync(animate);
        }, 300);
      }
      return;
    }
    this.isOpen = open;
    const move = animate && !prefersReducedMotion();
    // Keyboard-driven changes are instant; under reduced motion the stylesheet keeps a short fade.
    this.el.classList.toggle('instant', !animate);
    // When leaving, an unfolded card goes as it is; it is folded the next time the strip appears.
    if (!open) this.stopUnfolding();
    this.deps.room(open, move, this.height);
    this.el.classList.toggle('open', open);
    this.el.toggleAttribute('inert', !open);
  }

  // ----- the clock ---------------------------------------------------------------------------

  private arm(fresh: boolean): void {
    this.disarm();
    const seconds = NOTIFICATION_FIXED.replySeconds;
    if (fresh) this.remaining = seconds * 1000;
    else this.remaining = Math.max(this.remaining, GRACE_MS);
    // An open sheet is being read: it stays until folded or dismissed.
    if (!this.isOpen || this.expanded || this.hovered || !this.windowFocused || this.el.contains(document.activeElement)) return;
    this.startedAt = performance.now();
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.dismiss(true);
    }, this.remaining);
  }

  private disarm(): void {
    if (this.timer === null) return;
    window.clearTimeout(this.timer);
    this.timer = null;
    this.remaining = Math.max(0, this.remaining - (performance.now() - this.startedAt));
  }

  // ----- acting ---------------------------------------------------------------------------

  /** The text goes to the AI the way a paste does, and Enter follows as a key of its own (see PtyManager.reply). */
  private send(openAfter: boolean): void {
    const id = this.notices.current;
    const text = this.input.value;
    if (!id || !text.trim()) return;
    this.input.value = '';
    this.deps.reply(id, text);
    this.answered(id, openAfter);
  }

  /** A bare key for a program that waits on a menu: Enter takes its highlighted choice, Escape declines. */
  private key(data: string): void {
    const id = this.notices.current;
    if (!id) return;
    this.deps.write(id, data);
    // After Escape the program usually asks what to do instead: stay, with focus in the strip.
    if (data === '\x1b') this.focusReply();
    else this.answered(id, false);
  }

  /**
   * Picks one of a menu's choices the way a person would: its number when the menu is numbered,
   * otherwise arrow keys from the highlighted choice to it, then Enter.
   */
  private choose(index: number): void {
    const id = this.notices.current;
    if (!id || !this.reading.choices[index]) return;
    pressChoice(this.reading, index, (data) => this.deps.write(id, data));
    this.answered(id, false);
  }

  private openSession(): void {
    const id = this.notices.current;
    if (id) this.answered(id, true);
  }

  private next(): void {
    const { current, queue } = this.notices;
    if (current === null || queue.length === 0) return;
    this.notices = cycleNotice(this.notices, [current, ...queue]);
    this.notices = { current: this.notices.current, queue: [...this.notices.queue, current] };
    this.sync(false);
  }

  private answered(id: string, openAfter: boolean): void {
    const typing = this.el.contains(document.activeElement);
    this.held.delete(id);
    this.passed.delete(id);
    if (!openAfter) this.expecting.set(id, performance.now() + EXPECT_MS);
    this.notices = dropNotice(this.notices, id);
    this.deps.handled(id);
    if (openAfter) this.deps.open(id);
    this.sync(!keyboardDriven());
    if (this.notices.current !== null) {
      if (typing) this.focusReply();
    } else if (typing && !openAfter) this.deps.focusContent();
  }
}
