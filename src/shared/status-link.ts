// The line at the foot of the sidebar shows the link under the pointer. Chromium reports one
// "target" URL per page without saying why: the link under the pointer or, with no pointer on a
// link, the focused link. A page that focuses a link when shown would have its URL in that line as
// soon as its tab comes to the front. So the page is asked which it is, in the swipe script's
// isolated world (shared/page-swipe.ts): asked, never listened to, and its answer read as data. Pure.

/** Asked of the page: the URL of the focused link, and whether the pointer is on it; null when no link has focus. */
export const FOCUSED_LINK_SCRIPT = `(() => { const a = document.activeElement; return a instanceof HTMLAnchorElement || a instanceof HTMLAreaElement ? [String(a.href), a.matches(':hover')] : null; })()`;

/** Whether the page's target is only the focused link, with the pointer elsewhere: the line does not show it. */
export function keyboardOnly(target: string, answer: unknown): boolean {
  return Array.isArray(answer) && answer.length === 2 && answer[0] === target && answer[1] === false;
}
