// A terminal lent to an agent: the agent reads what the terminal shows and types into it through
// Mozel's door, the first time only with the user's permission, a few writes a second at most, and
// never while the user is typing there. Pure: main lends and writes (main/app.ts), the door names
// the tools.

/** Keys an agent may press, as the bytes a terminal sends for them. */
export const TERMINAL_KEYS: Record<string, string> = {
  Enter: '\r',
  Tab: '\t',
  Escape: '\u001b',
  Backspace: '\u007f',
  Up: '\u001b[A',
  Down: '\u001b[B',
  Right: '\u001b[C',
  Left: '\u001b[D',
  'C-c': '\u0003',
  'C-d': '\u0004',
  'C-z': '\u001a',
  'C-l': '\u000c',
};

/** Maximum length of one write, and maximum writes per ten seconds. */
export const TERMINAL_WRITE_MAX = 4096;
export const TERMINAL_WRITES_PER_10S = 20;
/** Maximum time an agent may wait for output, in seconds. */
export const TERMINAL_WAIT_MAX_S = 30;
/** Maximum terminals lent to one conversation at once (including those it opened itself). */
export const TERMINALS_LENT_MAX = 4;

/** Whether input from a terminal's view is the terminal answering its program (a cursor position report, device attributes, a focus event, a colour query) rather than the user typing: such input does not mean the user took it back. */
export function terminalAnswer(data: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /^(?:\u001b\[\??[\d;]*[Rcn]|\u001b\[[IO]|\u001b\][\d;]*;[^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001bP[^\u001b]*\u001b\\)+$/.test(data);
}

/** Why an agent's write to a lent terminal may not go now, or null. */
export function writeRefusal(writes: readonly number[], now: number, size: number): string | null {
  if (size > TERMINAL_WRITE_MAX) return `${TERMINAL_WRITE_MAX} characters is the most one write may type: split it.`;
  if (writes.filter((at) => now - at < 10_000).length >= TERMINAL_WRITES_PER_10S) return `${TERMINAL_WRITES_PER_10S} writes in ten seconds is the most: wait for the output (terminal_wait) and go on.`;
  return null;
}
