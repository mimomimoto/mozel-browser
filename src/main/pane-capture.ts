// What a tmux pane holds, in the form the terminal readers use (shared/excerpt.ts): its rows down to the bottom of its
// screen including scrollback, its width, and which rows tmux wrapped from the row above.
//
// Inside Mozel's tmux, the terminal in the window shows only the pane's visible screen; scrollback lives in tmux's
// history, not xterm's. The reply strip, its sheet and the Wall read a long answer from the user's line, which has
// scrolled off by the time the answer ends, so they ask tmux for the pane's history.
//
// One tmux call prints three things so they describe the same instant: the rows as tmux holds them (`-N` keeps trailing
// spaces so a wrapped row is whole), a marker line with the pane's width, and the same rows with wrapped ones joined
// (`-J`). Matching joined lines to rows tells which rows were wrapped; if they do not match (a cell tmux prints
// differently in the two), no row is marked wrapped.

export interface PaneShot {
  rows: string[];
  cols: number;
  wrapped: boolean[];
}

/** tmux arguments (after the server's own) for session `name`'s pane: `max` rows of scrollback plus the screen. */
export function captureArgs(name: string, max: number, marker: string): string[] {
  const target = `=${name}:`;
  const from = `-${Math.max(0, Math.floor(max))}`;
  return [
    'capture-pane', '-p', '-N', '-S', from, '-t', target, ';',
    'display-message', '-p', '-t', target, `${marker}#{pane_width}`, ';',
    'capture-pane', '-p', '-J', '-S', from, '-t', target,
  ];
}

/** Parses what `captureArgs` made tmux print and keeps the last `max` rows; null for other output. */
export function parseCapture(out: string, marker: string, max: number): PaneShot | null {
  const lines = out.split('\n');
  const at = lines.findIndex((line) => line.startsWith(marker));
  if (at < 0) return null;
  const cols = Number(lines[at]!.slice(marker.length));
  if (!Number.isInteger(cols) || cols <= 0) return null;
  const raw = lines.slice(0, at);
  const joined = lines.slice(at + 1);
  // Each capture ends with a newline.
  if (joined[joined.length - 1] === '') joined.pop();

  // Compared without spaces: a wide character that did not fit at the edge leaves a blank cell at the end of its row,
  // which the joined line lacks.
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
