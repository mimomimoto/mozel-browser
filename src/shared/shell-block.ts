// A shell command in an answer's code block, pasted into the user's terminal (never run: the user
// presses Enter). Decides which blocks are commands (their fence names a shell) and what is typed: a
// session with prompts (`console`, `shell-session`) gives its command lines without prompts or
// output. Pure: no DOM.

export const SHELL_LANGS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'fish', 'shell', 'console', 'shell-session', 'shellsession', 'terminal']);

/** Fences that show a session (prompts and output) rather than a script. */
const SESSIONS = new Set(['console', 'shell-session', 'shellsession', 'terminal']);

/** What of a block goes into the terminal: the script as is (no trailing newline), or a session's command lines. */
export function commandOf(code: string, lang: string): string {
  const text = code.replace(/\s+$/, '');
  if (!SESSIONS.has(lang.toLowerCase())) return text;
  const commands = text
    .split('\n')
    // A prompt is $, % or ❯. Not #: in a session that is as often a comment as a root prompt.
    .map((line) => /^\s*[$%❯]\s+(.*)$/u.exec(line)?.[1] ?? null)
    .filter((line): line is string => line !== null && line.trim() !== '');
  // A session without any prompt is taken whole.
  return commands.length > 0 ? commands.join('\n') : text;
}
