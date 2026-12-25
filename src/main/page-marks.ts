// Marks on a page (shared/page-element.ts): a pointer that stays on one page for one conversation. While it is on,
// each click on the page marks the element under it with the next number (a click on a marked element unmarks it). Each
// mark appears beside the conversation's field and goes with its next message, together with a screenshot of the page
// showing its marks. The pointer stays until it is put away: by its icon in the bar above the page, by Escape on the
// page, or by navigation.
//
// Main sees each click before the page does (`before-mouse-event`) and withholds it, so nothing on the page is clicked
// while pointing, whatever the page's scripts do. Moves pass through, so the page shows its hover states; scrolling and
// keys stay the page's. What is drawn on and read from the page runs in an isolated world of its own.
//
// One page at a time. The numbers belong to the conversation's next message: they continue across pages and restart
// at 1 when the message is sent.

import type { Event, Input, MouseInputEvent, WebContents } from 'electron';
import { DESIGN_PROPS, MARKS_MAX, PAGE_ELEMENT_WORLD, designValue, designWords, markName, markWords, marksScript, readDesignLook, readMark, type DesignLook, type DesignProp, type MarkAction, type PageElement } from '../shared/page-element.ts';
import type { MarksView } from '../shared/ipc.ts';

/** The cursor over a page being pointed at: a crosshair, overriding the page's own. */
const CROSS = '*, *::before, *::after { cursor: crosshair !important; }';
const ANSWER_MS = 3000;

interface Deps {
  contentsFor: (itemId: string) => WebContents | null;
  /** The page described for an agent (its title, its address); null when the tab is not a web page. */
  from: (itemId: string) => string | null;
  /** A screenshot of the page as it shows now, small enough to send; null when none can be taken. */
  picture: (contents: WebContents) => Promise<string | null>;
  /** A mark was made: it appears beside the conversation's field. */
  marked: (mark: { threadId: string; n: number; name: string; words: string }) => void;
  /** A mark was removed on the page itself. */
  unmarked: (threadId: string, n: number) => void;
  changed: (view: MarksView | null) => void;
  report: (message: string) => void;
}

interface Session {
  itemId: string;
  threadId: string;
  title: string;
  contents: WebContents;
  /** Clicks mark elements. False once the pointer was put away while marks remain on the page. */
  pointing: boolean;
  /** The key of the inserted stylesheet that sets the crosshair cursor. */
  cross: Promise<string> | null;
  /** Where the pointer was last seen, if the page has not been told yet. */
  spot: { x: number; y: number } | null;
  following: boolean;
  /** Actions on the page, run one after another. */
  queue: Promise<unknown>;
  off: () => void;
}

/** What is kept of a mark to describe it again: its element as marked, its page, and what was edited in place. */
interface KeptMark {
  element: PageElement;
  styles: string;
  from: string;
  text?: { from: string; to: string } | undefined;
  props: Map<DesignProp, { from: string; to: string }>;
}

export class PageMarks {
  private readonly deps: Deps;
  private session: Session | null = null;
  /** The numbers of a conversation's next message: which are in use, and which comes next. */
  private readonly numbers = new Map<string, { next: number; marks: number[] }>();
  /** The screenshot of the page with its marks, taken when the last mark changed. */
  private readonly shots = new Map<string, string>();
  /** Each conversation's marks, kept to describe them again after an in-place edit. */
  private readonly kept = new Map<string, Map<number, KeptMark>>();

  constructor(deps: Deps) {
    this.deps = deps;
  }

  view(): MarksView | null {
    const session = this.session;
    return session ? { itemId: session.itemId, threadId: session.threadId, title: session.title, count: this.numbers.get(session.threadId)?.marks.length ?? 0, pointing: session.pointing } : null;
  }

  /** The icon in the bar above a page: starts pointing at it for a conversation, or puts the pointer away. */
  toggle(itemId: string, target: { threadId: string; title: string } | null): void {
    const session = this.session;
    if (session?.itemId === itemId) {
      if (session.pointing) this.rest(session);
      else this.point(session);
      return;
    }
    if (!target) return this.deps.report('There is no conversation in this space to mark elements for');
    const contents = this.deps.contentsFor(itemId);
    if (!contents || contents.isDestroyed()) return this.deps.report('Only a page that is loaded can be pointed at');
    if (session) this.end(session);
    this.begin(itemId, target, contents);
  }

  private begin(itemId: string, target: { threadId: string; title: string }, contents: WebContents): void {
    const onMouse = (event: Event, mouse: MouseInputEvent): void => {
      if (!session.pointing) return;
      if (mouse.type === 'mouseMove') {
        session.spot = { x: mouse.x, y: mouse.y };
        void this.follow(session);
        return;
      }
      if (mouse.type === 'mouseLeave') {
        session.spot = null;
        this.then(session, () => this.run(session, { do: 'leave' }));
        return;
      }
      if (mouse.type !== 'mouseDown' && mouse.type !== 'mouseUp' && mouse.type !== 'contextMenu') return;
      // The page gets no click: no link is followed, no button pressed, no menu opened.
      event.preventDefault();
      if (mouse.type === 'mouseDown' && mouse.button === 'left') this.then(session, () => this.press(session, mouse.x, mouse.y));
    };
    const onInput = (event: Event, input: Input): void => {
      if (!session.pointing || input.type !== 'keyDown' || input.key !== 'Escape' || input.shift || input.control || input.alt || input.meta) return;
      event.preventDefault();
      this.rest(session);
    };
    // A new document: everything drawn on the old one is gone.
    const onLeft = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (details.isMainFrame && !details.isSameDocument) this.end(session);
    };
    const onGone = (): void => this.end(session);
    const session: Session = {
      itemId,
      threadId: target.threadId,
      title: target.title,
      contents,
      pointing: false,
      cross: null,
      spot: null,
      following: false,
      queue: Promise.resolve(),
      off: () => {
        contents.off('before-mouse-event', onMouse);
        contents.off('before-input-event', onInput);
        contents.off('did-start-navigation', onLeft);
        contents.off('destroyed', onGone);
      },
    };
    contents.on('before-mouse-event', onMouse);
    contents.on('before-input-event', onInput);
    contents.on('did-start-navigation', onLeft);
    contents.once('destroyed', onGone);
    this.session = session;
    this.point(session);
  }

  private point(session: Session): void {
    session.pointing = true;
    if (!session.contents.isDestroyed()) session.cross = session.contents.insertCSS(CROSS);
    this.tell();
  }

  /** Puts the pointer away. Marks on the page stay until their message is sent or they are removed. */
  private rest(session: Session): void {
    session.pointing = false;
    session.spot = null;
    this.uncross(session);
    if ((this.numbers.get(session.threadId)?.marks.length ?? 0) === 0) return this.end(session);
    this.then(session, () => this.run(session, { do: 'leave' }));
    this.tell();
  }

  private uncross(session: Session): void {
    const cross = session.cross;
    session.cross = null;
    if (cross) void cross.then((key) => (session.contents.isDestroyed() ? undefined : session.contents.removeInsertedCSS(key))).catch(() => undefined);
  }

  private end(session: Session): void {
    if (this.session !== session) return;
    this.session = null;
    session.pointing = false;
    session.off();
    this.uncross(session);
    void this.run(session, { do: 'end' });
    this.tell();
  }

  /** Hover follows the pointer: the page is told the last position seen, one request at a time. */
  private async follow(session: Session): Promise<void> {
    if (session.following) return;
    session.following = true;
    try {
      while (session.spot && session.pointing && this.session === session) {
        const { x, y } = session.spot;
        session.spot = null;
        const zoom = session.contents.isDestroyed() ? 1 : session.contents.getZoomFactor() || 1;
        await this.run(session, { do: 'hover', x: x / zoom, y: y / zoom });
      }
    } finally {
      session.following = false;
    }
  }

  private async press(session: Session, x: number, y: number): Promise<void> {
    if (this.session !== session || !session.pointing || session.contents.isDestroyed()) return;
    const from = this.deps.from(session.itemId);
    if (from === null) return;
    const numbers = this.numbers.get(session.threadId) ?? { next: 1, marks: [] };
    this.numbers.set(session.threadId, numbers);
    const zoom = session.contents.getZoomFactor() || 1;
    const answer = readMark(await this.run(session, { do: 'mark', x: x / zoom, y: y / zoom, n: numbers.next }));
    if (!answer) return;
    if ('again' in answer) {
      numbers.marks = numbers.marks.filter((n) => n !== answer.again);
      this.kept.get(session.threadId)?.delete(answer.again);
      this.deps.unmarked(session.threadId, answer.again);
    } else if (numbers.marks.length >= MARKS_MAX) {
      await this.run(session, { do: 'drop', n: numbers.next });
      this.deps.report(`${MARKS_MAX} marks at most go with a message`);
      return;
    } else {
      const n = numbers.next;
      numbers.next += 1;
      numbers.marks.push(n);
      const kept = this.kept.get(session.threadId) ?? new Map<number, KeptMark>();
      this.kept.set(session.threadId, kept);
      kept.set(n, { element: answer.element, styles: answer.styles, from, props: new Map() });
      this.deps.marked({ threadId: session.threadId, n, name: markName(answer.element), words: markWords(n, answer.element, answer.styles, from) });
    }
    await this.shoot(session);
    this.tell();
  }

  /** Screenshots the page with its marks, kept for the message they go with. */
  private async shoot(session: Session): Promise<void> {
    if ((this.numbers.get(session.threadId)?.marks.length ?? 0) === 0) {
      this.shots.delete(session.threadId);
      return;
    }
    const picture = session.contents.isDestroyed() ? null : await limited(this.deps.picture(session.contents)).catch(() => null);
    if (typeof picture === 'string') this.shots.set(session.threadId, picture);
  }

  /** A mark's chip beside the field was removed. */
  drop(threadId: string, n: number): void {
    const numbers = this.numbers.get(threadId);
    if (!numbers?.marks.includes(n)) return;
    numbers.marks = numbers.marks.filter((kept) => kept !== n);
    this.kept.get(threadId)?.delete(n);
    const session = this.session;
    if (session?.threadId !== threadId) {
      // Its page is gone and the screenshot still shows the mark, so it does not go with the message.
      this.shots.delete(threadId);
      return;
    }
    this.then(session, async () => {
      await this.run(session, { do: 'drop', n });
      await this.shoot(session);
      if (numbers.marks.length === 0 && !session.pointing) this.end(session);
      else this.tell();
    });
  }

  /** Highlights one mark on the page while the pointer is over its chip beside the field. */
  deepen(threadId: string, n: number | null): void {
    const session = this.session;
    if (session?.threadId === threadId) this.then(session, () => this.run(session, { do: 'deepen', n }));
  }

  /**
   * The conversation's message is sent: the screenshot with its marks goes with it, the marks leave the page, and the
   * numbers restart. The pointer stays on if it was on.
   */
  async take(threadId: string): Promise<{ picture: string | null }> {
    const session = this.session;
    // Wait for pending page actions, such as a mark still being screenshotted.
    if (session?.threadId === threadId) await session.queue.catch(() => undefined);
    const picture = this.shots.get(threadId) ?? null;
    this.forget(threadId);
    return { picture };
  }

  /** Drops a conversation's marks (its message was sent, or the conversation is gone). */
  forget(threadId: string): void {
    this.shots.delete(threadId);
    this.numbers.delete(threadId);
    this.kept.delete(threadId);
    const session = this.session;
    if (session?.threadId !== threadId) return;
    if (!session.pointing) return this.end(session);
    this.then(session, () => this.run(session, { do: 'clear' }));
    this.tell();
  }

  /** The conversation is deleted: its pointer goes too. */
  gone(threadId: string): void {
    this.shots.delete(threadId);
    this.numbers.delete(threadId);
    this.kept.delete(threadId);
    if (this.session?.threadId === threadId) this.end(this.session);
  }

  /** A mark's text and style as its page shows them now (the design panel beside the field opens on them). */
  async look(threadId: string, n: number): Promise<DesignLook | null> {
    const session = this.session;
    if (session?.threadId !== threadId || !this.kept.get(threadId)?.has(n)) return null;
    return readDesignLook(await this.queued(session, { do: 'look', n }));
  }

  /**
   * Edits a mark's element in place: a style property or its text; '' or null restores it. The change, measured from the
   * value before the first edit, goes into the mark's description for its message.
   */
  async design(threadId: string, n: number, change: { prop: DesignProp; value: string } | { text: string | null }): Promise<{ value: string } | null> {
    // Refused before the page sees it: only listed properties, and only values that fetch and run nothing.
    if ('prop' in change && (!(DESIGN_PROPS as readonly string[]).includes(change.prop) || designValue(change.value) === null)) throw new Error('Not a value that may be given here');
    const session = this.session;
    const kept = this.kept.get(threadId)?.get(n);
    if (session?.threadId !== threadId || !kept) return null;
    const before = readDesignLook(await this.queued(session, { do: 'look', n }));
    if (!before) return null;
    let now: string;
    if ('prop' in change) {
      const answer = (await this.queued(session, { do: 'style', n, prop: change.prop, value: change.value })) as { value?: unknown } | null;
      if (!answer || typeof answer.value !== 'string') return null;
      now = answer.value;
      const was = kept.props.get(change.prop)?.from ?? before.props[change.prop];
      if (change.value === '' || now === was) kept.props.delete(change.prop);
      else kept.props.set(change.prop, { from: was, to: now });
    } else {
      if (before.text === null) return null;
      const answer = (await this.queued(session, { do: 'text', n, text: change.text })) as { text?: unknown } | null;
      if (!answer || typeof answer.text !== 'string') return null;
      now = answer.text;
      const was = kept.text?.from ?? before.text;
      kept.text = change.text === null || now === was ? undefined : { from: was, to: now };
    }
    // The mark's description says what changed; the screenshot shows it.
    this.deps.marked({ threadId, n, name: markName(kept.element), words: this.wordsOf(n, kept) });
    await this.queued(session, async () => this.shoot(session));
    return { value: now };
  }

  private wordsOf(n: number, kept: KeptMark): string {
    const edits = designWords({ ...(kept.text ? { text: kept.text } : {}), props: [...kept.props].map(([prop, edit]) => ({ prop, ...edit })) });
    return `${markWords(n, kept.element, kept.styles, kept.from)}${edits === '' ? '' : `\n${edits}`}`;
  }

  /** Runs one page action after those under way, and returns its result. */
  private queued(session: Session, step: MarkAction | (() => Promise<unknown>)): Promise<unknown> {
    const run = typeof step === 'function' ? step : () => this.run(session, step);
    const done = session.queue.then(run, run);
    session.queue = done.catch(() => undefined);
    return done.catch(() => null);
  }

  private then(session: Session, step: () => Promise<unknown>): void {
    session.queue = session.queue.then(step, step).catch(() => undefined);
  }

  private async run(session: Session, action: MarkAction): Promise<unknown> {
    if (session.contents.isDestroyed()) return null;
    try {
      return await limited(session.contents.executeJavaScriptInIsolatedWorld(PAGE_ELEMENT_WORLD, [{ code: marksScript(action) }]));
    } catch {
      return null;
    }
  }

  private tell(): void {
    this.deps.changed(this.view());
  }
}

/** The page's answer, or null if it takes too long, so a hung page does not hold the pointer. */
function limited<T>(asked: Promise<T>): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ANSWER_MS);
    asked.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
