// A paste shown shortened, as one chip (beside the field before it is sent, in the user's message after), opens where
// it stands: its words are a press that shows what was pasted in a box of its own, twelve of its lines high, that
// scrolls by itself. The same press, Escape, closes it. The box's text is set at its first opening: a message of ten
// thousand pasted lines lays none of them out while it is closed.
import { pasteName } from '../../shared/agent.ts';
import { h } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { DURATION, EASE_OUT, prefersReducedMotion } from '../lib/motion.ts';

/** What a paste's chip says: the command for what a command printed (`!`), else how long the paste is. */
export function pasteLabel(paste: string): string {
  return paste.startsWith('$ ') ? (paste.split('\n')[0] ?? '').slice(0, 60) : `Pasted · ${pasteName(paste)}`;
}

export interface PastePeekOptions {
  /** Open when drawn (a redraw keeps what the user opened). */
  open: boolean;
  /** Where the box was scrolled to, kept across redraws. */
  scroll?: number;
  /** The words' classes: the chip's own look besides the press's. */
  wordsClass: string;
  /** What the chip says, where it is not a paste's (a page's or a board's chip). */
  label?: string;
  /** What the box is called to a screen reader, where it is not a paste's. */
  region?: string;
  /** What stands in the words besides the label (the chip's sign, where the whole chip is the press). */
  lead?: Node | null;
  /** A press of the pointer leaves the keyboard where it is (the field keeps it while a paste beside it is looked at). */
  keepKeyboard: boolean;
  toggled: (open: boolean) => void;
  scrolled?: (top: number) => void;
}

export interface PastePeek {
  /** The press: a disclosure button (`aria-expanded`, `aria-controls`). */
  words: HTMLButtonElement;
  /** The box, hidden while closed. */
  box: HTMLPreElement;
  /** Puts the box back where it was scrolled to; called once both stand in the page. */
  restore: () => void;
  /** Opens or closes it at once, as no press of the user's (`toggled` is not called). */
  set: (open: boolean) => void;
}

let made = 0;
const SHUT = 'inset(0 0 100% 0 round 8px)';
const SHOWN = 'inset(0 0 0 0 round 8px)';

export function pastePeek(paste: string, options: PastePeekOptions): PastePeek {
  made += 1;
  const id = `cv-peek-${made}`;
  const command = paste.startsWith('$ ');
  const box = h('pre', { class: 'cv-peek', id, hidden: true, tabIndex: 0, role: 'region', attrs: { 'aria-label': options.region ?? (command ? 'What the command printed' : 'What was pasted') } });
  const label = options.label ?? pasteLabel(paste);
  const words = h('button', { class: `${options.wordsClass} cv-peek-words`, type: 'button', attrs: { 'aria-expanded': 'false', 'aria-controls': id } }, options.lead ?? null, options.lead ? h('span', { class: 'cv-peek-label' }, label) : label);
  let open = false;
  let filled = false;
  const fill = (): void => {
    if (filled) return;
    filled = true;
    box.textContent = paste;
  };
  const show = (want: boolean, moving: boolean): void => {
    open = want;
    words.setAttribute('aria-expanded', String(want));
    words.title = want ? 'Hide it' : options.label !== undefined ? 'Show what it holds' : command ? 'Show what it printed' : 'Show what was pasted';
    for (const animation of box.getAnimations()) animation.cancel();
    if (want) {
      fill();
      box.hidden = false;
      // A soft reveal from the top for a press of the pointer: the box's clip opens, its place is taken at once (no
      // layout moves frame by frame under the transcript). None for a key, none under Reduce Motion.
      if (moving) box.animate([{ clipPath: SHUT, opacity: 0 }, { clipPath: SHOWN, opacity: 1 }], { duration: DURATION.base, easing: EASE_OUT });
      return;
    }
    if (!moving) {
      box.hidden = true;
      return;
    }
    // It leaves the way it came, a little quicker; pressed again meanwhile, the opening cancels this.
    const leaving = box.animate([{ clipPath: SHOWN, opacity: 1 }, { clipPath: SHUT, opacity: 0 }], { duration: DURATION.fast, easing: EASE_OUT, fill: 'forwards' });
    leaving.finished.then(
      () => {
        box.hidden = true;
        leaving.cancel();
      },
      () => undefined,
    );
  };
  const toggle = (want: boolean): void => {
    if (want === open) return;
    show(want, !keyboardDriven() && !prefersReducedMotion());
    options.toggled(want);
  };
  show(options.open, false);
  words.addEventListener('click', () => toggle(!open));
  if (options.keepKeyboard) words.addEventListener('mousedown', (event) => event.preventDefault());
  // Escape closes it from the press or from inside the box, and goes no further (the app would close a page on it).
  const escape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !open || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    const inside = box.contains(document.activeElement);
    toggle(false);
    if (inside) words.focus({ preventScroll: true });
  };
  words.addEventListener('keydown', escape);
  box.addEventListener('keydown', escape);
  if (options.scrolled) {
    const scrolled = options.scrolled;
    box.addEventListener('scroll', () => scrolled(box.scrollTop), { passive: true });
  }
  return {
    words,
    box,
    restore: () => {
      if (open && options.scroll) box.scrollTop = options.scroll;
    },
    set: (want) => {
      if (want !== open) show(want, false);
    },
  };
}
