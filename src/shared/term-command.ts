// A command asked for in words, in a terminal (as Zed's inline assistant in its terminal): the user says
// what it should do, the lightest model of an agent the user has proposes one line, and Mozel types it at the prompt
// without running it (the user reads it and presses Return in the shell). Pure: what is asked, what an answer may hold.
// main/app.ts (`term:suggest`) asks.

/** What is given of the terminal's last lines, and how long a command may be. */
const LINES_MAX = 6000;
export const COMMAND_MAX = 2000;

/** The answer's shape, for the agent's structured output. */
export const COMMAND_SHAPE = {
  type: 'object',
  properties: {
    command: { type: 'string', description: 'One shell command line, as typed at the prompt' },
    says: { type: 'string', description: 'One short sentence: what it does' },
  },
  required: ['command', 'says'],
  additionalProperties: false,
} as const;

const cut = (text: string, max: number): string => (text.length > max ? `…${text.slice(text.length - max)}` : text);

/** What the agent is asked: the words, the shell, the folder, and the terminal's last lines (what the words may point at). */
export function commandPrompt(words: string, shell: string, cwd: string, lines: string): string {
  return [
    'Write one shell command line that does what the user asks. Reply with the JSON asked for, nothing else.',
    `- The shell is ${shell} on macOS; the command runs in ${cwd}.`,
    '- "command": one line, as typed at the prompt (join steps with && where there are several); no comments, no prompt sign, no code fence. Prefer what is safe to read again: never delete, overwrite or push unless the words ask for it.',
    '- "says": one short sentence in the language the user wrote in: what it does.',
    '',
    'What the user asks:',
    '<<<',
    words.trim().slice(0, 2000),
    '>>>',
    '',
    'The terminal’s last lines (what was run and printed; it may be what the words are about):',
    '<<<',
    cut(lines.replace(/\s+$/, ''), LINES_MAX),
    '>>>',
  ].join('\n');
}

/**
 * The command and its sentence from an answer, or null: a code fence, a leading prompt sign and spaces taken off; one
 * line only (a line break would run what follows it when typed), and not longer than COMMAND_MAX.
 */
export function commandFrom(answer: unknown): { command: string; says: string } | null {
  if (!answer || typeof answer !== 'object') return null;
  const { command, says } = answer as { command?: unknown; says?: unknown };
  if (typeof command !== 'string') return null;
  const plain = command
    .trim()
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/\s*```$/, '')
    .replace(/^\$\s+/, '')
    .trim();
  if (plain === '' || plain.length > COMMAND_MAX || /[\r\n]/.test(plain)) return null;
  // eslint-disable-next-line no-control-regex -- a control character typed at a prompt is a key, not text
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(plain)) return null;
  const sentence = typeof says === 'string' ? says.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return { command: plain, says: sentence };
}
