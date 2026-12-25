// A moment in words, as the desk, a task's review and Settings say it: a clock time, with its day when not today.

/** A clock time, with its day when not today. */
export function whenWords(ms: number): string {
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}
