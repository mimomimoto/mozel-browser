// A shell command in an answer's code block, to be put into a terminal of the user's (pasted, never run: the user
// presses Enter). Which blocks are commands (their fence names a shell), and what of a block is typed: a session
// written with prompts (`console`, `shell-session`) gives its command lines without the prompt and without the output.
// Pure: no DOM.

export const SHELL_LANGS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'fish', 'shell', 'console', 'shell-session', 'shellsession', 'terminal']);

/** Fences that show a session (prompts and output) rather than a script. */
const SESSIONS = new Set(['console', 'shell-session', 'shellsession', 'terminal']);

/** What of a block goes into the terminal: the script as it is (no trailing line break), or a session's command lines. */
export function commandOf(code: string, lang: string): string {
  const text = code.replace(/\s+$/, '');
  if (!SESSIONS.has(lang.toLowerCase())) return text;
  const commands = text
    .split('\n')
    // A prompt is $, % or ❯ (not #: in a session that is as often a comment as a root prompt).
    .map((line) => /^\s*[$%❯]\s+(.*)$/u.exec(line)?.[1] ?? null)
    .filter((line): line is string => line !== null && line.trim() !== '');
  // A session without a prompt in it is taken whole: better what was shown than nothing.
  return commands.length > 0 ? commands.join('\n') : text;
}
