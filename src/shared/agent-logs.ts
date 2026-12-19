// The folder of a session, from the session logs the agent CLIs keep on this Mac (main/agent-logs.ts finds the files
// and takes each session's time from its file). Only a line that names a folder is parsed, and only its folder is
// taken; the line's other fields (a message's words, a tool's input and output, usage figures, a model) are dropped at
// once, never kept or logged. No network, no credential, no login file. Pure: no files, no Electron.
//
// Where each program says a session's folder:
// - Qwen Code (0.29): every record of `~/.qwen/projects/<project>/chats/<session>.jsonl` carries `cwd`.
// - GitHub Copilot CLI (1.0.120): `session.start` in `~/.copilot/session-state/<session>/events.jsonl` names it in
//   `data.context.cwd`.
// - Gemini CLI: no line is read; the folder is the project's, from where the file lies (main/agent-logs.ts).
// - OpenCode: its database's session table has a `directory` column (main/agent-logs.ts).
// Claude Code's and Codex's sessions are listed by main/cli-sessions.ts.

type Rec = Record<string, unknown>;
const rec = (value: unknown): Rec => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** What a line must hold to be parsed at all (the programs write their JSON without spaces). */
export const CWD_MARK = '"cwd":';

/** The longest folder taken. */
const CWD_MAX = 1024;

function parse(line: string): Rec {
  try {
    return rec(JSON.parse(line));
  } catch {
    return {};
  }
}

/** A line of Qwen Code's session: its folder, or ''. */
export function qwenCwdOf(line: string): string {
  return str(parse(line)['cwd']).slice(0, CWD_MAX);
}

/** A line of GitHub Copilot CLI's session events: the folder its `session.start` names, or ''. */
export function copilotCwdOf(line: string): string {
  const record = parse(line);
  if (record['type'] !== 'session.start') return '';
  const data = rec(record['data']);
  return str(rec(data['context'])['cwd']).slice(0, CWD_MAX);
}

/** How far back sessions are looked at (the desk asks for the folders of the last 30 days). */
export const LOG_KEEP_MS = 31 * 24 * 60 * 60 * 1000;
