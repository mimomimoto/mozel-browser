// ANSI escape handling for terminal status text.

// In this order: CSI (ESC [ … final); OSC (ESC ] … BEL/ST); the other strings that end with
// ST (DCS, SOS, PM, APC: ESC P, X, ^, _), whose bodies would otherwise be left as text; then
// any other escape: ESC, intermediates, one final character. That last kind includes the
// private ones (ESC 7 and ESC 8 save and restore the cursor, ESC = and ESC > switch the
// keypad) and character sets (ESC ( B), which shells and prompts send all the time.
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[PX^_][^\u001b]*(?:\u001b\\)?|\u001b[ -/]*[0-~]|\u009b[0-?]*[ -/]*[@-~]/g;
// Control characters left once the sequences are gone (a bell, a shift, a lone ESC cut off at the end of a chunk).
// Tab, line feed and carriage return stay: callers read lines.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

/** Terminal output as plain text: no escape sequence, no control character but tab and the line ends. */
function plainText(text: string): string {
  return stripAnsi(text).replace(CONTROL_RE, '');
}

/**
 * Whether the output shows any non-blank character once escapes are gone. tmux re-sends the cursor's state now and
 * then (when a command starts, when a pane is queried), which moves nothing on screen.
 */
export function printsText(text: string): boolean {
  return /\S/.test(plainText(text));
}

// eslint-disable-next-line no-control-regex
const OSC_ONLY_RE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex
const PRIVATE_MODE_RE = /\u001b\[\?[0-9;]*[hl]/g;

/**
 * Whether the output changes the screen, for a session's running / idle state. Not when it is only OSC sequences
 * (title, folder, link) and private mode switches (cursor shown or hidden, blink, bracketed paste). A program that
 * blinks its title while it waits (Codex: "[ ! ] Action Required") inside tmux arrives as the title followed by the
 * cursor's state, which tmux re-sends with each pane title change.
 */
export function changesScreen(text: string): boolean {
  return text.replace(OSC_ONLY_RE, '').replace(PRIVATE_MODE_RE, '') !== '';
}

/**
 * What a line shows once its carriage returns are applied: only what follows the last \r survives. A trailing \r is
 * not counted: a terminal ends every line with \r\n.
 */
function afterCarriageReturns(line: string): string {
  const body = line.replace(/\r+$/, '');
  return body.slice(body.lastIndexOf('\r') + 1);
}

/**
 * The last visible line of a chunk of terminal output: ANSI removed, carriage returns
 * applied (only what follows the last \r on a line survives), trailing blanks dropped.
 */
export function lastVisibleLine(text: string, maxLength = 120): string {
  const plain = plainText(text);
  const lines = plain.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const shown = afterCarriageReturns(lines[i] ?? '').trim();
    if (shown.length > 0) return shown.length > maxLength ? `${shown.slice(0, maxLength - 1)}…` : shown;
  }
  return '';
}

/**
 * The end of what a command printed, as a terminal would show it: escapes removed, carriage returns applied (a
 * progress bar is its last state), blank lines at either end dropped, the last `maxLines` lines, each at most
 * `maxLength` characters. Blank lines inside stay: they are part of how the output reads.
 */
export function outputTail(text: string, maxLines = 200, maxLength = 1000): { text: string; cut: boolean } {
  const lines = plainText(text)
    .split('\n')
    .map((raw) => afterCarriageReturns(raw).replace(/\s+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const kept = lines.slice(-maxLines);
  const cut = lines.slice(0, lines.length - kept.length).some((line) => line !== '');
  while (kept.length > 0 && kept[0] === '') kept.shift();
  return { text: kept.map((line) => (line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line)).join('\n'), cut };
}

/** Every visible line of a chunk (ANSI removed, carriage returns applied), newest last. */
export function visibleLines(text: string, maxLength = 160): string[] {
  const plain = plainText(text);
  const out: string[] = [];
  for (const raw of plain.split('\n')) {
    const line = afterCarriageReturns(raw).replace(/\s+$/, '');
    if (line.trim().length === 0) continue;
    out.push(line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line);
  }
  return out;
}
