// The door for host agents: what an agent run by T3 Code (or Orca) is offered through Mozel's stdio
// bridge (`mozel-mcp`, main/mozel-bridge.ts), how it identifies itself, and the entries that register
// the bridge in Claude Code's and Codex's settings. Rules without I/O; main/door.ts listens.
//
// The caller names its own T3 thread (the bridge reads `T3CODE_THREAD_ID`, which T3 sets for the
// agents it runs) or its Orca chat (`ORCA_AGENT_SESSION_ID`, which Orca injects). Any user program
// that can read the bridge's key could claim one, so the name is not the guard. The guards are the
// lend and the card: a page tool acts only on a tab the user lent to that conversation, every window
// tool that changes something asks the user in Mozel's card naming that conversation
// (shared/mozel-mcp.ts), and the conversation must be one in Mozel's mirror of its host's lists.

import { BROWSER_TOOLS, browserCall, type BrowserTools, type McpTool, type McpToolSet } from './door.ts';
import { askedEvaluate, MOZEL_INSTRUCTIONS, mozelResources, TOOL_POLICY, windowSet, type MozelGate, type MozelOps } from './mozel-mcp.ts';

/** The header the bridge names its thread in (T3's thread id, from `T3CODE_THREAD_ID`). */
export const THREAD_HEADER = 'x-mozel-thread';
/** A T3 thread id as the bridge may send it: T3 makes UUIDs; a little more is allowed, but only name characters. */
const T3_THREAD_ID = /^[A-Za-z0-9._:-]{1,100}$/;
/** The header the bridge names an Orca chat in: Orca's session id as injected into each chat's agent (`ORCA_AGENT_SESSION_ID`, Orca's `agent-session-caller-env.js`), in Orca's session id pattern. */
export const ORCA_HEADER = 'x-mozel-orca-session';
const ORCA_SESSION_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,199}$/;
/** The bridge's file name in the profile; an entry whose command ends with it is Mozel's own. */
export const BRIDGE_NAME = 'mozel-mcp';
/** The bridge's name in an agent's settings. */
export const SERVER_NAME = 'mozel';

/**
 * Tools that ask the user before acting and are not offered to host agents yet: a file given to a page
 * (its checks of the conversation's folder are those of Mozel's own conversations). Refused in words,
 * never done unasked. browser_evaluate is offered: it asks in Mozel's card, with the full code, every time.
 */
const NOT_YET: ReadonlySet<string> = new Set(['browser_upload']);

const notYetWords = (name: string, host: string): string =>
  `${name} is not available yet to ${host}’s agents: it needs checks of the conversation’s files that Mozel does not make for ${host} yet. Press the page’s own button for files and ask the user to choose them (Take Over).`;

/** The browser tools offered to a T3 or Orca agent; the one not offered yet says so. */
export const T3_BROWSER_TOOLS: readonly McpTool[] = BROWSER_TOOLS.map((tool) => (NOT_YET.has(tool.name) ? { ...tool, description: `Not available yet to the agents of T3 Code and Orca: calling it is refused. ${tool.description}` } : tool));

/** Who a bridge call comes from: a known conversation (a T3 thread or an Orca chat, `host` its host's name), with the tools for tabs lent to it and what Mozel's window tools act through; or why not. */
export type T3Caller = { threadId: string; title: string; browser: BrowserTools; host?: string; mozel?: MozelOps } | { refused: string };

/** A bridge call's tools: the browser and window tools, always listed and each refused in words when the caller may not act; the instructions; the guide and state as resources. */
export function t3BrowserSet(caller: T3Caller, gate: MozelGate): McpToolSet {
  const known = 'refused' in caller ? null : caller;
  const refused = 'refused' in caller ? caller.refused : 'Mozel’s window tools are not given here.';
  const window = windowSet(known ? { threadId: known.threadId, title: known.title, host: known.host ?? 'T3 Code' } : null, known?.mozel ?? null, gate, refused);
  return {
    tools: [...T3_BROWSER_TOOLS, ...window.tools],
    instructions: MOZEL_INSTRUCTIONS,
    resources: mozelResources(known?.mozel ? () => known.mozel!.state() : null, refused),
    call: (name, args) => {
      if (TOOL_POLICY[name] !== undefined) return window.call(name, args);
      if (!known) return Promise.reject(new Error(refused));
      if (NOT_YET.has(name)) return Promise.reject(new Error(notYetWords(name, known.host ?? 'T3 Code')));
      if (name === 'browser_evaluate') {
        if (!known.mozel) return Promise.reject(new Error(refused));
        const tab = (args['tab'] ?? '').trim();
        const expression = args['expression'] ?? '';
        return askedEvaluate({ threadId: known.threadId, title: known.title, host: known.host ?? 'T3 Code' }, known.mozel, gate, tab, expression, () => known.browser.evaluate(tab, expression.trim()));
      }
      return browserCall(known.browser, name, args) ?? Promise.reject(new Error(`Unknown tool: ${name.slice(0, 80)}`));
    },
  };
}

/** The thread a call names in its header, when it has a T3 id's shape; null otherwise. */
export function threadOfHeader(value: string | string[] | undefined): string | null {
  const one = Array.isArray(value) ? value[0] : value;
  const id = (one ?? '').trim();
  return T3_THREAD_ID.test(id) ? id : null;
}

/** The Orca chat a call names in its header, when it has Orca's session id shape; null otherwise. */
export function orcaOfHeader(value: string | string[] | undefined): string | null {
  const one = Array.isArray(value) ? value[0] : value;
  const id = (one ?? '').trim();
  return ORCA_SESSION_ID.test(id) ? id : null;
}

/** The refusal the agent reads when a call names no thread. */
export const NO_THREAD =
  'Mozel knows no T3 Code thread for this call: T3CODE_THREAD_ID was not in the environment of Mozel’s MCP server, nor ORCA_AGENT_SESSION_ID. Mozel’s tools work for the agents that T3 Code and Orca run, in a conversation Mozel shows.';

// ----- registering the bridge (Settings › Agents) -----

/** Claude Code's entry for the bridge, as `mcpServers` in ~/.claude.json holds it. */
export function claudeEntry(command: string): { type: 'stdio'; command: string; args: string[]; env: Record<string, string> } {
  return { type: 'stdio', command, args: [], env: {} };
}

/** What the user may paste instead of pressing Write: Claude Code's own command, and the entry as JSON. */
export function claudeLines(command: string): string {
  return `claude mcp add --scope user ${SERVER_NAME} -- ${shellWord(command)}\n\n# or, in ~/.claude.json under "mcpServers":\n"${SERVER_NAME}": ${JSON.stringify(claudeEntry(command))}`;
}

/** How long Codex waits for a Mozel tool: a change waits for the user's answer in Mozel's card, up to five minutes, and Codex's default is shorter (T3 Code gives its own server 65 minutes for the same reason). */
const CODEX_TOOL_TIMEOUT_SEC = 600;

/** Codex's entry for the bridge, as $CODEX_HOME/config.toml holds it. */
export function codexLines(command: string): string {
  return `[mcp_servers.${SERVER_NAME}]\ncommand = ${JSON.stringify(command)}\nargs = []\ntool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SEC}\n`;
}

/** A POSIX shell word, quoted where needed. */
function shellWord(word: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Whether a command is a bridge Mozel wrote (in this profile or another Mozel profile). */
const ours = (command: unknown): boolean => typeof command === 'string' && (command === BRIDGE_NAME || command.endsWith(`/${BRIDGE_NAME}`));

type EntryChange = 'added' | 'same' | 'replaced';

/**
 * ~/.claude.json with the bridge in its user-scope `mcpServers`: added, already there, or replacing an
 * older Mozel bridge. The rest of the file is kept as read. Throws, in words, when the file is not
 * JSON or another program's entry named `mozel` is there.
 */
export function withClaudeEntry(text: string | null, command: string): { text: string; change: EntryChange } {
  let root: Record<string, unknown> = {};
  if (text !== null && text.trim() !== '') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('~/.claude.json is not JSON Mozel can read: nothing was changed. Add the entry with the command shown instead.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('~/.claude.json does not hold the settings Mozel expects: nothing was changed.');
    root = parsed as Record<string, unknown>;
  }
  const servers = root['mcpServers'];
  if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) throw new Error('The "mcpServers" of ~/.claude.json is not a list of servers Mozel can read: nothing was changed.');
  const list = { ...((servers as Record<string, unknown> | undefined) ?? {}) };
  const had = list[SERVER_NAME] as Record<string, unknown> | undefined;
  const entry = claudeEntry(command);
  if (had !== undefined && !ours(had?.['command'])) throw new Error(`An MCP server called “${SERVER_NAME}” of another program stands in ~/.claude.json: Mozel leaves it alone.`);
  if (had !== undefined && JSON.stringify(had) === JSON.stringify(entry)) return { text: text ?? '', change: 'same' };
  list[SERVER_NAME] = entry;
  return { text: `${JSON.stringify({ ...root, mcpServers: list }, null, 2)}\n`, change: had === undefined ? 'added' : 'replaced' };
}

/**
 * Codex's config.toml with the bridge as `[mcp_servers.mozel]`: appended, already there, or replacing
 * an older Mozel bridge. The rest of the file is kept byte for byte. Throws, in words, when another
 * program's server has that name.
 */
export function withCodexEntry(text: string | null, command: string): { text: string; change: EntryChange } {
  const before = text ?? '';
  const block = codexLines(command);
  const lines = before.split('\n');
  const head = lines.findIndex((line) => /^\s*\[\s*mcp_servers\s*\.\s*(mozel|"mozel")\s*\]\s*(#.*)?$/.test(line));
  if (head === -1) {
    const lead = before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    return { text: `${before}${lead}${block}`, change: 'added' };
  }
  let end = lines.findIndex((line, index) => index > head && /^\s*\[/.test(line));
  if (end === -1) end = lines.length;
  const own = lines.slice(head + 1, end);
  const named = own.map((line) => /^\s*command\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*(#.*)?$/.exec(line)?.[1]).find((value) => value !== undefined);
  const said = named === undefined ? null : named.startsWith("'") ? named.slice(1, -1) : (JSON.parse(named) as string);
  if (!ours(said)) throw new Error(`An MCP server called “${SERVER_NAME}” of another program stands in Codex’s config.toml: Mozel leaves it alone.`);
  const kept = [...own];
  while (kept.length > 0 && kept[kept.length - 1]!.trim() === '') kept.pop();
  const was = `${[lines[head], ...kept].join('\n')}\n`;
  if (was === block) return { text: before, change: 'same' };
  const tail = lines.slice(end);
  const spacer = own.length - kept.length > 0 && tail.length > 0 ? '\n' : '';
  return { text: `${[...lines.slice(0, head)].map((line) => `${line}\n`).join('')}${block}${spacer}${tail.join('\n')}`, change: 'replaced' };
}
