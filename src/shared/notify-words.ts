// The words of a notification about a conversation: not an answer's first line as it is, JSON and Markdown and all,
// but a line people read at a glance: what happened, then a
// short plain sentence of what was said, or nothing when what was said is not a sentence.

/** At most this many characters of what was said. */
export const NOTIFY_SAID_MAX = 90;

/** A string field of a JSON object that reads as a sentence, if the text is one. */
function sayingOfJson(text: string): string | null {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return null;
  try {
    const value = JSON.parse(trimmed) as unknown;
    const pick = (one: unknown): string | null => {
      if (typeof one === 'string') return one;
      if (Array.isArray(one)) return one.map(pick).find((found) => found !== null) ?? null;
      if (one && typeof one === 'object') {
        const record = one as Record<string, unknown>;
        for (const key of ['message', 'text', 'summary', 'title', 'answer', 'result']) if (typeof record[key] === 'string') return record[key];
      }
      return null;
    };
    return pick(value) ?? '';
  } catch {
    // Something that begins like JSON and is not: not a sentence either.
    return '';
  }
}

/** One plain line of what was said: the first that reads as words, without Markdown's marks; '' when there is none. */
export function plainLine(said: string): string {
  const line = plainLines(said)[0] ?? '';
  return line.length > NOTIFY_SAID_MAX ? `${line.slice(0, NOTIFY_SAID_MAX - 1).trimEnd()}…` : line;
}

/**
 * Every line of what was said that reads as words, without Markdown's marks (a link is its label, no emphasis, code
 * marks, heading or list marks; fences, rules, tables and lines of data left out), uncut. The conversation strip shows
 * the last of them.
 */
export function plainLines(said: string): string[] {
  const json = sayingOfJson(said);
  const text = json ?? said;
  const lines: string[] = [];
  let fenced = false;
  for (const raw of text.split('\n')) {
    let line = raw.trim();
    // What stands in a fence is code: not read out.
    if (/^(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || line === '' || /^(---+|\*\*\*+|\|)/.test(line)) continue;
    line = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/^([-*+]|\d+[.)])\s+/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|\*|_|`)/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    // A line of code or data (braces, a path, a key and a value) is not what anyone reads at a glance.
    if (line === '' || /^[{}[\]<>]/.test(line) || /^"[^"]+"\s*:/.test(line)) continue;
    lines.push(line);
  }
  return lines;
}

/** What a notification about a conversation says. */
export function attentionWords(why: 'request' | 'failed' | 'done', facts: { ask?: string | null; failed?: string | null; said?: string | null }): string {
  const head = why === 'request' ? 'Asks you' : why === 'failed' ? 'Stopped' : 'Finished';
  const more = plainLine((why === 'request' ? facts.ask : why === 'failed' ? facts.failed : facts.said) ?? '');
  return more ? `${head}: ${more}` : head;
}
