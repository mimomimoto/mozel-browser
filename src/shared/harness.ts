// The harness as layers (decision 0010, H1): what an agent is given
// before it reads a word of the user's, one layer under another in the order it receives them, each part with where it
// comes from, when it is read and what it weighs; and a change asked for in words, shown as a proposal (the file, the
// lines) that one press applies. main/harness.ts reads the files; this module holds the shapes and the pure rules.
//
// What each agent reads, from its own documents:
// - Claude Code (code.claude.com/docs/en/memory, skills, settings, sub-agents): CLAUDE.md and CLAUDE.local.md in the
//   working folder and every folder above it, .claude/CLAUDE.md, .claude/rules/*.md and ~/.claude/CLAUDE.md at start;
//   the first 200 lines or 25 KB of the auto memory's MEMORY.md (~/.claude/projects/<project>/memory/); skills from
//   .claude/skills in the working folder and each folder above it up to the repository root and ~/.claude/skills (their
//   names and descriptions at start, a body when it is used); settings (hooks, permissions) from ~/.claude/settings.json,
//   .claude/settings.json in the working folder and .claude/settings.local.json at the repository root; subagents from
//   ~/.claude/agents and every .claude/agents from the working folder up to the repository root.
// - Codex (learn.chatgpt.com/docs/agent-configuration/agents-md, hooks, build-skills, config-reference; the last three
//   partly from a summary of the page): AGENTS.override.md, else AGENTS.md, in ~/.codex and in each folder from the
//   project root down to the working folder, together at most 32 KiB by default (`project_doc_max_bytes`); hooks from
//   ~/.codex/hooks.json and the project's .codex/hooks.json (a trusted project's); skills from .agents/skills in the
//   working folder and each folder up to the repository root and ~/.agents/skills; `approval_policy` and
//   `sandbox_mode` in ~/.codex/config.toml and the project's .codex/config.toml.

import type { AgentDriverId } from './agent.ts';
import type { LeaveRow } from './approval-reach.ts';

/** Where a part comes from: the user's own settings, Mozel, a folder above the project, the project itself. */
export type HarnessOrigin = 'user' | 'app' | 'workspace' | 'project';
/** When the agent reads it: always (every session), when a session starts, when it is used, when its event comes. */
export type HarnessWhen = 'always' | 'start' | 'used' | 'event';
export type HarnessLayerKind = 'memory' | 'instructions' | 'skills' | 'mcp' | 'hooks' | 'leaves';

export interface HarnessPart {
  /** Unique within the map (a path, or a name). */
  id: string;
  name: string;
  origin: HarnessOrigin;
  /** The file a press opens; null where there is none (Mozel's memory, a count). */
  path: string | null;
  /** Its size where it is a file the agent reads. */
  bytes: number | null;
  /** More than its name: the whole path, the events a hook answers, the rules a file holds. */
  detail: string;
  /** A proposal may change it (a text file of words: instructions, a skill, a subagent). */
  editable: boolean;
  /** `most`: most of what this layer weighs; `cut`: past the agent's limit, not read (Codex's 32 KiB). */
  mark: 'most' | 'cut' | null;
  /** A hook's events, each with what it answers ("PreToolUse (Bash)"). */
  events?: string[];
  /**
   * About how many tokens it puts into the context window when a session starts, worked out from its text (see
   * `estimateTokens`); absent for what is not read at start or not counted (hooks, leaves, MCP servers' tools).
   */
  tokens?: number;
  /** A file of words' own list items (the first `RULES_SHOWN`), each with its line: what the setup page lists when it is opened. */
  rules?: HarnessRule[];
  /** How many list items the file holds in all. */
  ruleTotal?: number;
  /** A hook whose script is named by a path that is not there. */
  broken?: boolean;
  /** A settings file's permission rules, counted by what they do (never the rules themselves). */
  counts?: { allow: number; ask: number; deny: number };
  /** What was allowed beyond once from a conversation of this project, Mozel's own rules for Codex among them (shared/approval-reach.ts). */
  given?: LeaveRow[];
}

/** One list item of a file of words (`- `, `* `, `1. `), with its line: a rule, a reference to another file, or a command. */
export interface HarnessRule {
  line: number;
  /** Its words, cut to one line, the list mark and emphasis taken off. */
  text: string;
  kind: 'rule' | 'ref' | 'cmd';
  /** The heading it stands under ('' before the first). */
  under: string;
  /** The line as it is written (at most 600 characters). */
  source: string;
}

/** A subagent (Claude Code's `.claude/agents/*.md`, OpenCode's `.opencode/agents/*.md`): its file, and what its head names. */
export interface HarnessSubagent {
  id: string;
  name: string;
  origin: HarnessOrigin;
  path: string;
  bytes: number;
  /** Its `description:`, cut to 300 characters. */
  description: string;
  tools: string[];
  skills: string[];
  model: string | null;
  /** About how many tokens its own prompt (the file below its head) is. */
  tokens: number;
  rules: HarnessRule[];
  ruleTotal: number;
}

/**
 * Tokens of a text, estimated without the model's tokenizer (which is not on this machine, and the text is not sent
 * anywhere to be counted): a CJK or other wide character about one token, other text about four characters a token.
 * An estimate, and shown as one ("≈").
 */
export function estimateTokens(text: string): number {
  let wide = 0;
  let narrow = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x2e80) wide++;
    else narrow++;
  }
  return Math.round(wide + narrow / 4);
}

/** A count of tokens as people read it: "640", "2.4k", "18k". */
export function tokenWords(tokens: number): string {
  if (tokens < 1000) return String(Math.round(tokens));
  return tokens < 10_000 ? `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}k` : `${Math.round(tokens / 1000)}k`;
}

/** What the harness puts into the window at start, as far as it is counted: the sum of its parts' estimates. */
export function startTokens(map: HarnessMap): number {
  return map.layers.reduce((sum, layer) => sum + layer.parts.reduce((inner, one) => inner + (one.tokens ?? 0), 0), 0);
}

/** A hook's event in a word or two, where one is known ("PreToolUse (Bash)" → "before Bash"). */
export function eventWords(event: string): string {
  const match = /^(\w+)(?: \((.*)\))?$/.exec(event);
  // Claude Code's events, then the Gemini CLI's (its docs/hooks/index.md).
  const words: Record<string, string> = {
    PreToolUse: 'before',
    PostToolUse: 'after',
    PermissionRequest: 'on a request',
    UserPromptSubmit: 'on each message',
    SessionStart: 'at start',
    SessionEnd: 'at the end',
    Stop: 'when it stops',
    SubagentStop: 'when a subagent stops',
    Notification: 'on a notice',
    PreCompact: 'before compacting',
    BeforeTool: 'before',
    AfterTool: 'after',
    BeforeAgent: 'on each message',
    AfterAgent: 'after each answer',
    BeforeModel: 'before each request',
    AfterModel: 'after each request',
    BeforeToolSelection: 'before choosing tools',
    PreCompress: 'before compacting',
  };
  if (!match) return event;
  const said = words[match[1]!] ?? match[1]!;
  return match[2] ? `${said} ${match[2]}` : said;
}

export interface HarnessLayer {
  kind: HarnessLayerKind;
  when: HarnessWhen;
  /** What the layer comes to, in a few words ("3 files · 76 kB"). */
  sum: string;
  parts: HarnessPart[];
}

export interface HarnessMap {
  threadId: string;
  driver: AgentDriverId;
  cwd: string;
  /** The project's root (the repository's, else the working folder). */
  root: string;
  layers: HarnessLayer[];
  /** False for an agent whose own files Mozel does not read yet: only what Mozel gives it is shown. */
  known: boolean;
  /** Its agent can be asked, once and read-only, for a change or for contradictions (Claude Code and Codex). */
  canAsk: boolean;
  /** When the files were read; a session that began before a change to one of them read the old words. */
  readAt: number;
  /** The window as the program last reported it (measured: the last request's tokens, and the model's window). */
  context?: { used: number; window: number } | null;
  /** Its subagents, each from its own file (Claude Code; OpenCode). */
  subagents?: HarnessSubagent[];
  /** Its own slash commands (Claude Code's `.claude/commands`): read when one is used. */
  commands?: HarnessPart[];
}

export const LAYER_NAMES: Record<HarnessLayerKind, string> = { memory: 'Standing words · memory', instructions: 'Instructions', skills: 'Skills', mcp: 'MCP servers', hooks: 'Hooks', leaves: 'Leaves' };
export const WHEN_WORDS: Record<HarnessWhen, string> = { always: 'always', start: 'when a session starts', used: 'when used', event: 'on their events' };

/** A size as people read it: "812 B", "4 kB", "71 kB", "1.2 MB". */
export function sizeWords(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} kB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/**
 * The name of a project's folder under ~/.claude/projects: its path with every character that is not a letter or a
 * digit made a dash (as seen: /Users/x/my_work/apps/web → -Users-x-my-work-apps-web;
 * Claude Code's documents do not give the rule).
 */
export function claudeProjectFolder(root: string): string {
  return root.replace(/[^A-Za-z0-9]/g, '-');
}

/** Marks the part that weighs most of its layer when it is more than half of it. */
export function markMost(parts: HarnessPart[]): HarnessPart[] {
  const total = parts.reduce((sum, part) => sum + (part.bytes ?? 0), 0);
  const top = parts.reduce<HarnessPart | null>((best, part) => ((part.bytes ?? 0) > (best?.bytes ?? 0) ? part : best), null);
  return parts.map((part) => (part === top && total > 0 && (part.bytes ?? 0) / total > 0.5 && parts.length > 1 ? { ...part, mark: part.mark ?? 'most' } : part));
}

// ----- a change asked for in words ----------------------------------------------------------

/** The words of a proposal, at most. */
export const HARNESS_WORDS_MAX = 2000;

/** What the agent answers: one edit of one file, as text to find and text to put in its place ('' finds the end). */
export interface HarnessEdit {
  file: string;
  find: string;
  replace: string;
  why: string;
}

export const HARNESS_EDIT_SHAPE = {
  type: 'object',
  additionalProperties: false,
  required: ['file', 'find', 'replace', 'why'],
  properties: {
    file: { type: 'string', description: 'The absolute path of one of the files listed, exactly as listed.' },
    find: { type: 'string', description: 'Text that occurs exactly once in that file, to be replaced; an empty string adds to the end of the file.' },
    replace: { type: 'string', description: 'The text that takes its place.' },
    why: { type: 'string', description: 'One sentence: what the change does.' },
  },
} as const;

export interface HarnessProposal {
  id: string;
  threadId: string;
  edit: HarnessEdit;
  /** The lines of the change, as a diff of the file (a few lines around it). */
  diff: string;
  /** The file's text as it was read: applying refuses when it has changed since. */
  hash: string;
  /** What the change lets the agent do that it could not before (a settings file's), each said above Apply. */
  widens: string[];
}

/** The prompt that asks the agent for one edit. */
export function harnessPrompt(words: string, files: ReadonlyArray<{ path: string; name: string; layer: string; text: string }>): string {
  const listed = files.map((file) => `=== ${file.path} (${file.layer}: ${file.name}) ===\n${file.text}`).join('\n\n');
  return [
    'The user wants to change how you, the agent, are set up in this folder: the instructions, skills and subagents you are given, and your settings (permission rules, hooks, MCP servers). A settings file must stay valid in its format (JSON, JSONC or TOML); one that is empty does not exist yet and may be written whole.',
    'Propose exactly one edit to exactly one of the files below that does what the user asks. Change as little as needed; keep the file\'s language, voice and layout; never remove what the user did not ask to remove.',
    'Answer only in the shape asked for: the file (its path exactly as listed), the text to find (it must occur exactly once in that file; an empty string adds to the end), the text to put in its place, and why in one sentence.',
    `The user's words:\n${words.trim()}`,
    `The files:\n\n${listed}`,
  ].join('\n\n');
}

/** An edit read from the agent's answer, or why it is not one. */
export function harnessEditFrom(value: unknown, allowed: ReadonlySet<string>): HarnessEdit | string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'The agent gave no edit in its shape.';
  const raw = value as Record<string, unknown>;
  const [file, find, replace, why] = [raw['file'], raw['find'], raw['replace'], raw['why']];
  if (typeof file !== 'string' || typeof find !== 'string' || typeof replace !== 'string' || typeof why !== 'string') return 'The agent gave no edit in its shape.';
  if (!allowed.has(file)) return 'The agent proposed a file that is not one of the harness’s.';
  if (find === replace) return 'The agent proposed no change.';
  return { file, find, replace, why: why.trim().slice(0, 400) };
}

/** The file's text with the edit made, or why it cannot be. */
export function applyEdit(text: string, edit: Pick<HarnessEdit, 'find' | 'replace'>): string | { problem: string } {
  if (edit.find === '') return text === '' || text.endsWith('\n') ? `${text}${edit.replace}` : `${text}\n${edit.replace}`;
  const first = text.indexOf(edit.find);
  if (first < 0) return { problem: 'The text to change is not in the file (it may have changed since).' };
  if (text.indexOf(edit.find, first + 1) >= 0) return { problem: 'The text to change is in the file more than once.' };
  return text.slice(0, first) + edit.replace + text.slice(first + edit.find.length);
}

/** How much of a line around a change its diff shows. */
const CONTEXT_MAX = 160;

/** A diff of the change: the lines that differ, with up to `around` lines before and after, in unified form. */
export function editDiff(path: string, before: string, after: string, around = 2): string {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const from = Math.max(0, start - around);
  const tailA = Math.min(a.length, endA + around);
  const tailB = Math.min(b.length, endB + around);
  const lines = [`--- ${path}`, `+++ ${path}`, `@@ -${from + 1},${tailA - from} +${from + 1},${tailB - from} @@`];
  // A line around the change is there to say where it is: a very long one is cut (the change itself never is).
  const around_ = (line: string): string => ` ${line.length > CONTEXT_MAX ? `${line.slice(0, CONTEXT_MAX)}…` : line}`;
  for (const line of a.slice(from, start)) lines.push(around_(line));
  for (const line of a.slice(start, endA)) lines.push(`-${line}`);
  for (const line of b.slice(start, endB)) lines.push(`+${line}`);
  for (const line of a.slice(endA, tailA)) lines.push(around_(line));
  return lines.join('\n');
}

// ----- instructions that contradict each other (Claude Code's /doctor prompt-audit, in Mozel's way) ---------------

/** Two places in the harness's words that ask for things that cannot both hold. */
export interface HarnessConflict {
  fileA: string;
  quoteA: string;
  fileB: string;
  quoteB: string;
  why: string;
  /** Where each quote begins in its file, and that line as it is written (added by the check; absent where not found). */
  lineA?: number;
  lineB?: number;
  sourceA?: string;
  sourceB?: string;
}

export const HARNESS_CONFLICTS_SHAPE = {
  type: 'object',
  additionalProperties: false,
  required: ['conflicts'],
  properties: {
    conflicts: {
      type: 'array',
      maxItems: 10,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['fileA', 'quoteA', 'fileB', 'quoteB', 'why'],
        properties: {
          fileA: { type: 'string', description: 'The path of the first file, exactly as listed.' },
          quoteA: { type: 'string', description: 'The words of the first file, quoted exactly.' },
          fileB: { type: 'string', description: 'The path of the second file (it may be the same file), exactly as listed.' },
          quoteB: { type: 'string', description: 'The words of the second, quoted exactly.' },
          why: { type: 'string', description: 'One sentence: why both cannot be followed.' },
        },
      },
    },
  },
} as const;

/** The prompt that asks for contradictions; only real ones, quoted exactly. */
export function conflictsPrompt(files: ReadonlyArray<{ path: string; name: string; layer: string; text: string }>): string {
  const listed = files.map((file) => `=== ${file.path} (${file.layer}: ${file.name}) ===\n${file.text}`).join('\n\n');
  return [
    'Read the instruction files below, which you as the agent are given in this folder, and find the places where two instructions ask for things that cannot both be followed (contradictions), within a file or across files.',
    'Report only real contradictions, never a matter of style or two rules that merely differ in detail. Quote each side exactly as written (it must occur in that file). An empty list is a good answer.',
    `The files:\n\n${listed}`,
  ].join('\n\n');
}

/** The contradictions in the agent's answer that quote what the files really say; others are dropped. */
export function conflictsFrom(value: unknown, texts: ReadonlyMap<string, string>): HarnessConflict[] | string {
  const list = value && typeof value === 'object' && Array.isArray((value as Record<string, unknown>)['conflicts']) ? ((value as Record<string, unknown>)['conflicts'] as unknown[]) : null;
  if (!list) return 'The agent gave no list in its shape.';
  const out: HarnessConflict[] = [];
  for (const raw of list.slice(0, 10)) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const [fileA, quoteA, fileB, quoteB, why] = [r['fileA'], r['quoteA'], r['fileB'], r['quoteB'], r['why']];
    if (typeof fileA !== 'string' || typeof quoteA !== 'string' || typeof fileB !== 'string' || typeof quoteB !== 'string' || typeof why !== 'string') continue;
    // A quote that is not in its file is the agent's own words: not shown as the file's.
    const said = (file: string, quote: string): boolean => quote.trim() !== '' && (texts.get(file) ?? '').includes(quote.trim());
    if (!said(fileA, quoteA) || !said(fileB, quoteB)) continue;
    out.push({ fileA, quoteA: quoteA.trim().slice(0, 400), fileB, quoteB: quoteB.trim().slice(0, 400), why: why.trim().slice(0, 300) });
  }
  return out;
}

/**
 * JSON with comments and trailing commas (JSONC: OpenCode's opencode.jsonc, the Gemini CLI's settings), read as JSON:
 * `//` and block comments outside strings are dropped, and a comma before a closing bracket. Null when it is not JSON then.
 */
export function parseJsonc(text: string): unknown {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (inString) {
      out += char;
      if (char === '\\') out += text[++i] ?? '';
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
    } else out += char;
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1')) as unknown;
  } catch {
    return null;
  }
}

// ----- settings changed in words (permission rules included) --------------------------------------------------------

/** A settings file's text is still what its program reads: JSON (or JSONC) an object; TOML is not read here. */
export function settingsProblem(file: string, text: string): string | null {
  if (/\.toml$/i.test(file)) return null;
  const value = /\.jsonc$/i.test(file) || /opencode\.json$/i.test(file) ? parseJsonc(text) : (() => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  })();
  return value && typeof value === 'object' && !Array.isArray(value) ? null : `The change would leave ${file.split('/').pop() ?? file} no longer valid JSON: it is not offered.`;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []);
const objectAt = (value: unknown, ...keys: string[]): Record<string, unknown> => {
  let at: unknown = value;
  for (const key of keys) at = at && typeof at === 'object' && !Array.isArray(at) ? (at as Record<string, unknown>)[key] : undefined;
  return at && typeof at === 'object' && !Array.isArray(at) ? (at as Record<string, unknown>) : {};
};
/** Every hook command of a settings object (Claude Code's, the Gemini CLI's and Codex's shape: event, groups, hooks). */
function hookCommands(settings: unknown): Set<string> {
  const out = new Set<string>();
  for (const groups of Object.values(objectAt(settings, 'hooks'))) {
    for (const group of Array.isArray(groups) ? groups : []) {
      const handlers = group && typeof group === 'object' ? (group as Record<string, unknown>)['hooks'] : undefined;
      for (const handler of Array.isArray(handlers) ? handlers : []) {
        const command = handler && typeof handler === 'object' ? (handler as Record<string, unknown>)['command'] : undefined;
        if (typeof command === 'string' && command.trim() !== '') out.add(command.trim());
      }
    }
  }
  return out;
}
/** OpenCode's permission rules ("action resource → effect"), from its `permissions` list and its older `permission` map. */
function openCodeRules(config: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const list = (config as Record<string, unknown> | null)?.['permissions'];
  for (const rule of Array.isArray(list) ? list : []) {
    const r = rule && typeof rule === 'object' ? (rule as Record<string, unknown>) : {};
    const word = (value: unknown): string => (typeof value === 'string' ? value : '');
    if (typeof r['effect'] === 'string') out.set(`${word(r['action'])} ${word(r['resource'])}`.trim(), r['effect']);
  }
  const walk = (value: unknown, at: string): void => {
    if (typeof value === 'string') out.set(at, value);
    else if (value && typeof value === 'object' && !Array.isArray(value)) for (const [key, inner] of Object.entries(value as Record<string, unknown>)) walk(inner, at ? `${at} ${key}` : key);
  };
  walk((config as Record<string, unknown> | null)?.['permission'], '');
  return out;
}

/**
 * What a change to a settings file lets the agent do that it could not before, in plain words, for the proposal's card
 * (each is shown above Apply). Read from the file's text before and after: permission rules allowed or no longer
 * refused or asked, a mode that asks less, a hook command that will run, an MCP server added, Codex's approval and
 * sandbox. Narrowing changes are not listed.
 */
export function settingsWidens(file: string, before: string, after: string): string[] {
  const out: string[] = [];
  if (/\.toml$/i.test(file)) {
    const key = (text: string, name: string): string | null => new RegExp(`^\\s*${name}\\s*=\\s*"?([^"\\n]+)"?`, 'm').exec(text)?.[1]?.trim() ?? null;
    for (const name of ['approval_policy', 'sandbox_mode']) {
      const [was, now] = [key(before, name), key(after, name)];
      if (now !== null && now !== was) out.push(`${name} becomes “${now}”${was ? ` (was “${was}”)` : ''}`);
    }
    const tables = (text: string): Set<string> => new Set([...text.matchAll(/^\s*\[mcp_servers\.("?)([^\]"]+)\1\]\s*$/gm)].map((m) => m[2]!));
    for (const name of tables(after)) if (!tables(before).has(name)) out.push(`A new MCP server: ${name}`);
    return out;
  }
  const a = parseJsonc(before) ?? {};
  const b = parseJsonc(after) ?? {};
  const added = (x: Iterable<string>, y: Iterable<string>): string[] => [...y].filter((one) => !new Set(x).has(one));
  // Claude Code: its permission rules and mode.
  for (const rule of added(strings(objectAt(a, 'permissions')['allow']), strings(objectAt(b, 'permissions')['allow']))) out.push(`Allowed without asking: ${rule}`);
  for (const rule of added(strings(objectAt(b, 'permissions')['deny']), strings(objectAt(a, 'permissions')['deny']))) out.push(`No longer refused: ${rule}`);
  for (const rule of added(strings(objectAt(b, 'permissions')['ask']), strings(objectAt(a, 'permissions')['ask']))) out.push(`No longer asked about: ${rule}`);
  for (const dir of added(strings(objectAt(a, 'permissions')['additionalDirectories']), strings(objectAt(b, 'permissions')['additionalDirectories']))) out.push(`May work in another folder: ${dir}`);
  const [modeWas, modeNow] = [objectAt(a, 'permissions')['defaultMode'], objectAt(b, 'permissions')['defaultMode']];
  if (typeof modeNow === 'string' && modeNow !== modeWas) out.push(`Its default mode becomes “${modeNow}”`);
  // Hooks: a command that will run on the agent's events.
  for (const command of added(hookCommands(a), hookCommands(b))) out.push(`Runs on its events: ${command}`);
  // MCP servers (Claude Code's and the Gemini CLI's `mcpServers`, OpenCode's `mcp` or `mcp.servers`).
  const servers = (value: unknown): string[] => {
    const mcp = objectAt(value, 'mcp');
    return [...Object.keys(objectAt(value, 'mcpServers')), ...Object.keys(Object.keys(objectAt(mcp, 'servers')).length > 0 ? objectAt(mcp, 'servers') : mcp)];
  };
  for (const name of added(servers(a), servers(b))) out.push(`A new MCP server: ${name}`);
  for (const [name, server] of Object.entries(objectAt(b, 'mcpServers'))) if ((server as Record<string, unknown> | null)?.['trust'] === true && objectAt(a, 'mcpServers', name)['trust'] !== true) out.push(`Its tools run without asking: ${name}`);
  // The Gemini CLI's tools allowed without asking, and excluded ones let back.
  for (const tool of added(strings(objectAt(a, 'tools')['allowed']), strings(objectAt(b, 'tools')['allowed']))) out.push(`Allowed without asking: ${tool}`);
  for (const tool of added(strings(objectAt(b, 'tools')['exclude']), strings(objectAt(a, 'tools')['exclude']))) out.push(`No longer excluded: ${tool}`);
  // OpenCode's rules: one that now allows, or one that refused and is gone.
  const [rulesWas, rulesNow] = [openCodeRules(a), openCodeRules(b)];
  for (const [rule, effect] of rulesNow) if (effect === 'allow' && rulesWas.get(rule) !== 'allow') out.push(`Allowed without asking: ${rule}`);
  for (const [rule, effect] of rulesWas) if (effect === 'deny' && rulesNow.get(rule) !== 'deny') out.push(`No longer refused: ${rule}`);
  return [...new Set(out)].slice(0, 20);
}
