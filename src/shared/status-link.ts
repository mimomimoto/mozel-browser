// The line at the foot of the sidebar names the link the pointer is on.
// Chromium tells the app one "target" address for a page, and does not say why: the link under
// the pointer, or, with no pointer on a link, the link that has the keyboard. A page that gives
// a link the keyboard when it is shown (or keeps it there) would have its address standing in
// that line as soon as its tab comes to the front. So the page is asked which it is, in the isolated
// world that the swipe's script lives in (shared/page-swipe.ts): asked, never heard from, and
// its answer is read as data. Pure.

/** Asked of the page: the address of the link that has the keyboard, and whether the pointer is on that link; null when no link has it. */
export const FOCUSED_LINK_SCRIPT = `(() => { const a = document.activeElement; return a instanceof HTMLAnchorElement || a instanceof HTMLAreaElement ? [String(a.href), a.matches(':hover')] : null; })()`;

/** Whether the target a page names is only the link that has the keyboard, with the pointer elsewhere: the line does not name that. */
export function keyboardOnly(target: string, answer: unknown): boolean {
  return Array.isArray(answer) && answer.length === 2 && answer[0] === target && answer[1] === false;
}
