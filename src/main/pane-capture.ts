// What a tmux pane holds, as the screen readers read a terminal (shared/excerpt.ts): its rows down to the bottom of its
// screen, what has scrolled away included, its width, and which rows tmux broke off the row above.
//
// Inside Mozel's tmux the terminal in the window shows only what tmux draws, the pane's visible screen: what scrolled
// away is in tmux's history, not in xterm's. The reply strip, its sheet and the Wall read a long answer from where the
// user's line stands, which has scrolled off by the time the answer ends, so they ask tmux for the pane's history.
//
// One call of tmux prints three things, so that they describe the same instant: the rows as tmux holds them (`-N`
// keeps the spaces at their ends, so that a wrapped row is whole), a line with the pane's width after a marker, and the
// same rows with wrapped ones joined (`-J`). Matching the joined lines to the rows tells which rows were wrapped; when
// they do not match (a cell tmux prints differently in the two), no row is called wrapped.

export interface PaneShot {
  rows: string[];
  cols: number;
  wrapped: boolean[];
}

/** tmux's arguments (after the server's own) for the pane of session `name`: `max` rows above the screen and the screen. */
export function captureArgs(name: string, max: number, marker: string): string[] {
  const target = `=${name}:`;
  const from = `-${Math.max(0, Math.floor(max))}`;
  return [
    'capture-pane', '-p', '-N', '-S', from, '-t', target, ';',
    'display-message', '-p', '-t', target, `${marker}#{pane_width}`, ';',
    'capture-pane', '-p', '-J', '-S', from, '-t', target,
  ];
}

/** Reads what `captureArgs` made tmux print; the last `max` rows. Null when it is not that. */
export function parseCapture(out: string, marker: string, max: number): PaneShot | null {
  const lines = out.split('\n');
  const at = lines.findIndex((line) => line.startsWith(marker));
  if (at < 0) return null;
  const cols = Number(lines[at]!.slice(marker.length));
  if (!Number.isInteger(cols) || cols <= 0) return null;
  const raw = lines.slice(0, at);
  const joined = lines.slice(at + 1);
  // Each capture ends with a line break.
  if (joined[joined.length - 1] === '') joined.pop();

  // Compared without spaces: a wide character that did not fit at the edge leaves a blank cell at the end of its row,
  // which the joined line does not have.
  const bare = (text: string): string => text.replace(/\s+/g, '');
  const wrapped = raw.map(() => false);
  let row = 0;
  let matched = true;
  for (const line of joined) {
    const whole = bare(line);
    if (row >= raw.length) {
      matched = false;
      break;
    }
    let built = bare(raw[row]!);
    row += 1;
    while (built.length < whole.length && row < raw.length) {
      built += bare(raw[row]!);
      wrapped[row] = true;
      row += 1;
    }
    if (built !== whole) {
      matched = false;
      break;
    }
  }
  if (!matched || row !== raw.length) wrapped.fill(false);

  const from = Math.max(0, raw.length - Math.max(0, Math.floor(max)));
  return { rows: raw.slice(from).map((one) => one.trimEnd()), cols, wrapped: wrapped.slice(from) };
}
