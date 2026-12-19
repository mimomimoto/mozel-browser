// A shortened paste shown as a chip. Pressing the chip opens a scrolling box, twelve lines high, with the whole paste;
// the same press or Escape closes it. The box's text is set on first open, so a closed paste of thousands of lines
// lays out nothing.
import { pasteName } from '../../shared/agent.ts';
import { h } from '../lib/dom.ts';
import { keyboardDriven } from '../lib/input.ts';
import { DURATION, EASE_OUT, prefersReducedMotion } from '../lib/motion.ts';

/** The chip's label: the first line for command output (`$ `), else the paste's length. */
function pasteLabel(paste: string): string {
  return paste.startsWith('$ ') ? (paste.split('\n')[0] ?? '').slice(0, 60) : `Pasted · ${pasteName(paste)}`;
}

interface PastePeekOptions {
  /** Open when drawn (a redraw keeps what the user opened). */
  open: boolean;
  scroll?: number;
  /** Classes for the chip's own look. */
  wordsClass: string;
  /** The chip's label when it is not a paste (a page's or a board's chip). */
  label?: string;
  /** The box's accessible name when it is not a paste. */
  region?: string;
  /** Content before the label (the chip's icon, where the whole chip is the button). */
  lead?: Node | null;
  /** A pointer press leaves focus where it is (the field keeps it while a paste beside it is open). */
  keepKeyboard: boolean;
  toggled: (open: boolean) => void;
  scrolled?: (top: number) => void;
}

export interface PastePeek {
  words: HTMLButtonElement;
  box: HTMLPreElement;
  /** Restores the box's scroll position; call once both elements are in the page. */
  restore: () => void;
  /** Opens or closes it without calling `toggled`. */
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
      // Reveal by clip-path on pointer presses only (none for a key or under Reduce Motion), so the transcript's layout does
      // not move frame by frame.
      if (moving) box.animate([{ clipPath: SHUT, opacity: 0 }, { clipPath: SHOWN, opacity: 1 }], { duration: DURATION.base, easing: EASE_OUT });
      return;
    }
    if (!moving) {
      box.hidden = true;
      return;
    }
    // A press during the exit animation cancels it.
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
  // Escape stops here: the app would otherwise close the page on it.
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
