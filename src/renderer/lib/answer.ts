// Answers a program waiting on a menu by pressing keys, the same way for every surface that offers its choices as buttons.

import type { ScreenReading } from '../../shared/excerpt.ts';

/** Delay between the arrow keys and the confirming Enter: programs redraw their menu in between. */
const CONFIRM_AFTER_MS = 120;

/**
 * Presses one of a menu's choices: its number when the menu is numbered, else the arrow keys from the highlighted
 * choice and then Enter. Sends only what the program put on its screen.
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
