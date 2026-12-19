// The words of a notification about a conversation (who needs the user and what it waits on), and plain lines of what
// was said for the conversation strip (not the raw lines of an answer with its JSON and Markdown).
import { providerMarkOf, type ProviderMarkId } from './provider-marks.ts';

/** The longest excerpt of what was said, in characters. */
const NOTIFY_SAID_MAX = 90;

/** A string field of a JSON object that reads as a sentence, when the text is one. */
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
    // Looks like JSON but is not: not a sentence either.
    return '';
  }
}

/** The first line of what was said that reads as words, without Markdown marks; '' when there is none. */
export function plainLine(said: string): string {
  const line = plainLines(said)[0] ?? '';
  return line.length > NOTIFY_SAID_MAX ? `${line.slice(0, NOTIFY_SAID_MAX - 1).trimEnd()}…` : line;
}

/**
 * Every line of what was said that reads as words, without Markdown marks (a link becomes its label; fences, rules,
 * tables and data lines are dropped), uncut. The conversation strip shows the last one.
 */
export function plainLines(said: string): string[] {
  const json = sayingOfJson(said);
  const text = json ?? said;
  const lines: string[] = [];
  let fenced = false;
  for (const raw of text.split('\n')) {
    let line = raw.trim();
    // Fenced text is code: skipped.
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
    // Skip lines of code or data (braces, a quoted key and value).
    if (line === '' || /^[{}[\]<>]/.test(line) || /^"[^"]+"\s*:/.test(line)) continue;
    lines.push(line);
  }
  return lines;
}

/** The agents' names as a notification says them, by their mark (shared/provider-marks.ts). */
const AGENT_NAMES: Readonly<Record<ProviderMarkId, string>> = {
  claude: 'Claude Code',
  openai: 'Codex',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  cursor: 'Cursor',
  copilot: 'Copilot CLI',
  amp: 'Amp',
  grok: 'Grok',
  kiro: 'Kiro',
  antigravity: 'Antigravity',
};

/** What a conversation waits on, in a few words. */
const NEEDS_WORDS: Readonly<Record<string, string>> = {
  permission: 'Waits for your approval',
  question: 'Has a question for you',
  plan: 'Has a plan for you to approve',
};

/**
 * A notification about a conversation that needs the user: who (its project, then its agent) in the title, and what it
 * waits on with the conversation's name in the body. Nothing of its output: a line of an answer says nothing out of
 * context. `ask` is the kind of request it waits on; `why` 'done' is said only when the user turned it on.
 */
export function attentionNote(why: 'request' | 'failed' | 'done', facts: { cwd: string; presetId?: string | null; driver?: string | null; ask?: string | null; title?: string | null }): { title: string; body: string } {
  const project = facts.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'No project';
  const mark = providerMarkOf(facts.presetId) ?? providerMarkOf(facts.driver);
  const agent = mark ? AGENT_NAMES[mark] : 'Agent';
  const what = why === 'request' ? (NEEDS_WORDS[facts.ask ?? ''] ?? 'Waits for you') : why === 'failed' ? 'Stopped and needs you' : 'Finished';
  const name = (facts.title ?? '').trim();
  return { title: `${project} · ${agent}`, body: name ? `${what} · ${name}` : what };
}
