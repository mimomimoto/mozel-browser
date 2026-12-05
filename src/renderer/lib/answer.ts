// Answering a program that waits on a menu, the way a person would. One place for it: every
// surface that offers a menu's choices as buttons presses them the same way.

import type { ScreenReading } from '../../shared/excerpt.ts';

/** Between the arrow keys and the Enter that confirms: programs redraw their menu in between. */
export const CONFIRM_AFTER_MS = 120;

/**
 * Presses one of a menu's choices: its number when the menu is numbered, else the arrow keys
 * from the highlighted choice to it and then Enter. Nothing is sent that the program did not
 * put on its screen.
 */
export function pressChoice(reading: ScreenReading, index: number, write: (data: string) => void): void {
  const choice = reading.choices[index];
  if (!choice) return;
  if (choice.key !== null) {
    write(choice.key);
    return;
  }
  const steps = index - Math.max(0, reading.selected);
  if (steps !== 0) write((steps > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(steps)));
  window.setTimeout(() => write('\r'), steps === 0 ? 0 : CONFIRM_AFTER_MS);
}
