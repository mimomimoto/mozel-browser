// The grip on a panel's left edge (the Git panel's): dragged, or moved by the arrow keys, it makes the panel wider or
// narrower; a double press gives it back its own width. A separator in ARIA's words, its value the width in points.
// Nothing glides: the width follows the pointer, and a key changes it in one step.

import { h } from './dom.ts';

export interface WidthGripOptions {
  /** The grip's class (prefixed by its panel). */
  className: string;
  label: string;
  /** The bounds now (the window narrows the widest). */
  min: () => number;
  max: () => number;
  /** The width the panel has now. */
  width: () => number;
  /** While it moves: the width to show. */
  set: (width: number) => void;
  /** Once it has moved (the pointer let go, a key pressed): the width to keep. */
  done: (width: number) => void;
  /** A double press: back to the panel's own width. */
  reset: () => void;
  /** A drag begins and ends (what stands beside the panel may hold still meanwhile). */
  dragging?: (on: boolean) => void;
}

export interface WidthGrip {
  el: HTMLElement;
  /** Says its value and bounds again (the panel was opened, the window changed size). */
  refresh: () => void;
}

/** Arrow keys move it by this much; with Shift, four times as far. */
const STEP = 16;

export function widthGrip(options: WidthGripOptions): WidthGrip {
  const el = h('div', { class: options.className, tabIndex: 0, title: 'Drag to resize the panel', attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': options.label } });
  const clamp = (width: number): number => Math.round(Math.min(options.max(), Math.max(Math.min(options.min(), options.max()), width)));
  const refresh = (): void => {
    el.setAttribute('aria-valuemin', String(Math.min(options.min(), options.max())));
    el.setAttribute('aria-valuemax', String(options.max()));
    el.setAttribute('aria-valuenow', String(Math.round(options.width())));
  };
  el.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    el.focus({ preventScroll: true });
    el.setPointerCapture(down.pointerId);
    const startX = down.clientX;
    const startW = options.width();
    let now = startW;
    el.classList.add('active');
    document.documentElement.classList.add('gp-resizing');
    options.dragging?.(true);
    // At most one width a frame: a pointer reports more often than the screen draws.
    let frame = 0;
    const move = (event: PointerEvent): void => {
      // The grip is on the left edge: leftwards is wider.
      now = clamp(startW + (startX - event.clientX));
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        options.set(now);
        refresh();
      });
    };
    const up = (): void => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.classList.remove('active');
      document.documentElement.classList.remove('gp-resizing');
      if (el.hasPointerCapture(down.pointerId)) el.releasePointerCapture(down.pointerId);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (now !== startW) options.done(now);
      options.dragging?.(false);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
  el.addEventListener('dblclick', () => {
    options.reset();
    refresh();
  });
  el.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const at = options.width();
    const step = event.shiftKey ? STEP * 4 : STEP;
    const to = event.key === 'ArrowLeft' ? at + step : event.key === 'ArrowRight' ? at - step : event.key === 'Home' ? options.min() : event.key === 'End' ? options.max() : null;
    if (to === null) return;
    event.preventDefault();
    event.stopPropagation();
    const width = clamp(to);
    options.set(width);
    options.done(width);
    refresh();
  });
  refresh();
  return { el, refresh };
}
