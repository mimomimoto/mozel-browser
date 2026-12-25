// Focus mode: the window's top row (the stage's bar, with the address) is away and the stage rises to the window's top;
// the row comes back while the pointer is at the window's top edge, and goes when the pointer leaves it
// (main/top-reveal.ts reads the pointer; the chrome page shows the row). Pure, in screen points.

interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The window's top row (`--titlebar-h` in tokens.css). */
export const TOP_ROW = 40;
/** From the window's top, the band in which the pointer brings the row (as the side edges' band, without the page's part). */
export const TOP_BAND = 6;
/** Below the row, how far the pointer may go before the row goes (a slip off a button is not leaving). */
export const TOP_KEEP = 24;
/** Beside the window, how far the pointer may go before the row goes. */
const SIDE_KEEP = 8;

/** Whether the pointer is at the window's top edge (`content`: the window's content box). */
export function atTopEdge(at: { x: number; y: number }, content: Rectangle): boolean {
  return at.x >= content.x && at.x <= content.x + content.width && at.y >= content.y - 1 && at.y <= content.y + TOP_BAND;
}

/** Whether the pointer is still with the row that came back: on it, a little below it, or above the window's top. */
export function withTopRow(at: { x: number; y: number }, content: Rectangle): boolean {
  return at.x >= content.x - SIDE_KEEP && at.x <= content.x + content.width + SIDE_KEEP && at.y <= content.y + TOP_ROW + TOP_KEEP;
}
