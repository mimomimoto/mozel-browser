// The door for T3 Code's agents (docs/decisions/0015-engine-to-t3.md, the browser part): what an agent that T3
// runs is offered through Mozel's stdio bridge (`mozel-mcp`, main/mozel-bridge.ts), who it says it is, and the lines
// that register the bridge in Claude Code's and Codex's own settings. Rules without I/O; main/door.ts listens.
//
// The caller names its T3 thread itself (the bridge reads `T3CODE_THREAD_ID`, which T3 sets in the environment of the
// agents it runs), or its Orca chat (`ORCA_AGENT_SESSION_ID`, which Orca injects; decision 0018): any program of the
// user's that can read the bridge's key could claim one. What guards the user is not the name but the lend and the
// card: a page tool acts only on a tab the user lent to that conversation, every window tool that changes something asks
// the user in Mozel's card naming that conversation (shared/mozel-mcp.ts), and the conversation must be one Mozel's
// mirror of its host lists.

import { BROWSER_TOOLS, browserCall, type BrowserTools, type McpTool, type McpToolSet } from './door.ts';
import { askedEvaluate, MOZEL_INSTRUCTIONS, mozelResources, TOOL_POLICY, windowSet, type MozelGate, type MozelOps } from './mozel-mcp.ts';

/** The header the bridge names its thread in (T3's own id of the thread, as `T3CODE_THREAD_ID` holds it). */
export const THREAD_HEADER = 'x-mozel-thread';
/** A T3 thread's id as the bridge may send it: T3 makes UUIDs; a little more is allowed, nothing that is not a name. */
export const T3_THREAD_ID = /^[A-Za-z0-9._:-]{1,100}$/;
/**
 * The header the bridge names an Orca chat in (decision 0018): Orca's own session id, as Orca injects it into the
 * agent of each chat (`ORCA_AGENT_SESSION_ID`, Orca's `agent-session-caller-env.js`), in Orca's own pattern of session ids.
 */
export const ORCA_HEADER = 'x-mozel-orca-session';
export const ORCA_SESSION_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,199}$/;
/** The file name of the bridge Mozel writes into its profile; an entry whose command ends so is Mozel's own. */
export const BRIDGE_NAME = 'mozel-mcp';
/** The name the bridge is registered by in an agent's settings. */
export const SERVER_NAME = 'mozel';

/**
 * Tools that ask the user before they act and that a host's agent is not offered yet: a file given to a page (its
 * checks of the conversation's folder are those of Mozel's own conversations). Refused in words, not done unasked.
 * (browser_evaluate is offered: it asks in Mozel's card, with the code in full, every time.)
 */
export const NOT_YET: ReadonlySet<string> = new Set(['browser_upload']);

const notYetWords = (name: string, host: string): string =>
  `${name} is not available yet to ${host}’s agents: it needs checks of the conversation’s files that Mozel does not make for ${host} yet. Press the page’s own button for files and ask the user to choose them (Take Over).`;

/** What a T3 or Orca agent is offered of the browser tools: the one that cannot be offered yet saying so. */
export const T3_BROWSER_TOOLS: readonly McpTool[] = BROWSER_TOOLS.map((tool) => (NOT_YET.has(tool.name) ? { ...tool, description: `Not available yet to the agents of T3 Code and Orca: calling it is refused. ${tool.description}` } : tool));

/**
 * Who a call through the bridge comes from: a conversation Mozel knows (a T3 thread or an Orca chat, `host` its host's
 * name), with the tools for the tabs lent to it and what Mozel's window tools act through; or why not.
 */
export type T3Caller = { threadId: string; title: string; browser: BrowserTools; host?: string; mozel?: MozelOps } | { refused: string };

/**
 * The tools of a call through the bridge (decision 0018): the browser tools and the window tools, listed always and each
 * refused in words where the caller is not let act; the instructions; the guide and the state as resources.
 */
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

/** The thread a call names in its header, when it names one as a T3 id is written; null otherwise. */
export function threadOfHeader(value: string | string[] | undefined): string | null {
  const one = Array.isArray(value) ? value[0] : value;
  const id = (one ?? '').trim();
  return T3_THREAD_ID.test(id) ? id : null;
}

/** The Orca chat a call names in its header, when it names one as Orca writes a session id; null otherwise. */
export function orcaOfHeader(value: string | string[] | undefined): string | null {
  const one = Array.isArray(value) ? value[0] : value;
  const id = (one ?? '').trim();
  return ORCA_SESSION_ID.test(id) ? id : null;
}

/** Why a call is refused when it names no thread (the words the agent reads). */
export const NO_THREAD =
  'Mozel knows no T3 Code thread for this call: T3CODE_THREAD_ID was not in the environment of Mozel’s MCP server, nor ORCA_AGENT_SESSION_ID. Mozel’s tools work for the agents that T3 Code and Orca run, in a conversation Mozel shows.';

// ----- the lines that register the bridge (Settings › Agents) ----------------------------------------------------

/** Claude Code's entry for the bridge, as `mcpServers` in ~/.claude.json holds it. */
export function claudeEntry(command: string): { type: 'stdio'; command: string; args: string[]; env: Record<string, string> } {
  return { type: 'stdio', command, args: [], env: {} };
}

/** What the user may paste instead of pressing Write: Claude Code's own command, and the entry as JSON. */
export function claudeLines(command: string): string {
  return `claude mcp add --scope user ${SERVER_NAME} -- ${shellWord(command)}\n\n# or, in ~/.claude.json under "mcpServers":\n"${SERVER_NAME}": ${JSON.stringify(claudeEntry(command))}`;
}

/**
 * How long Codex waits for one of Mozel's tools: a change waits for the user's answer in Mozel's card, five minutes at
 * most (decision 0018), and Codex's own default is shorter (T3 Code gives its own server 65 minutes for the same reason).
 */
export const CODEX_TOOL_TIMEOUT_SEC = 600;

/** Codex's entry for the bridge, as $CODEX_HOME/config.toml holds it. */
export function codexLines(command: string): string {
  return `[mcp_servers.${SERVER_NAME}]\ncommand = ${JSON.stringify(command)}\nargs = []\ntool_timeout_sec = ${CODEX_TOOL_TIMEOUT_SEC}\n`;
}

/** A word for a POSIX shell, quoted where it needs to be. */
export function shellWord(word: string): string {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Whether a command is a bridge Mozel wrote (in this profile or another of Mozel's). */
const ours = (command: unknown): boolean => typeof command === 'string' && (command === BRIDGE_NAME || command.endsWith(`/${BRIDGE_NAME}`));

export type EntryChange = 'added' | 'same' | 'replaced';

/**
 * ~/.claude.json with the bridge in its user-scope `mcpServers`: added, already there, or put in place of an older
 * bridge of Mozel's. Everything else in the file is kept as it was read. Throws, in words, where the file is not JSON
 * or where an entry called `mozel` of another program's stands there.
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
 * Codex's config.toml with the bridge as `[mcp_servers.mozel]`: appended, already there, or put in place of an older
 * bridge of Mozel's. The rest of the file is kept byte for byte. Throws, in words, where another program's server of
 * that name stands there.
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
