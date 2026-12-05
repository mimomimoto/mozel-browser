// How far an approval reaches:
// a request's card carries a slider with four stops, Once · Conversation · Project · Everywhere, and Allow is named
// after the stop. This file is the part that needs no process and no page: what each stop means for each agent's
// program, which commands are never remembered, how a settings file's refusal wins, and how a rule
// Mozel keeps for Codex is matched. Pure.

import type { ToolKind } from './agent.ts';

export type ReachStop = 'once' | 'conversation' | 'project' | 'everywhere';
export const REACH_STOPS: readonly ReachStop[] = ['once', 'conversation', 'project', 'everywhere'];

/** The agents whose requests carry a slider; an ACP agent offers its own option words instead. */
export type ReachDriver = 'claude' | 'codex';

/**
 * What the agent proposes to remember, in words of Mozel's: put on a permission request by its translator, read by
 * the engine (which turns it into the slider's stops) and by the receipt.
 */
export interface ReachOffer {
  /** The rule's name for the press and the receipt: "npm test …", "this command", "edits", "docs.npmjs.com", "github tools". */
  rule: string;
  /** What is written where the rule is kept: Claude Code's `Bash(npm test:*)`, `WebFetch(domain:…)`, `mcp__github`, `Edit`; for Codex the prefix's words. */
  text: string;
  kind: 'command' | 'edit' | 'fetch' | 'mcp' | 'other';
  /** Codex: the prefix it proposed (`proposedExecpolicyAmendment`), which is what its rule file and Mozel's rule hold. */
  prefix?: string[];
}

export interface ReachStopView {
  id: ReachStop;
  label: string;
  /** Where the rule is kept, in a few words under the stop ('' for Once). */
  says: string;
  /** Hollow: drawn, never chosen (Everywhere for a command prefix). `says` then says why. */
  off?: boolean;
}

/** The slider of one request. */
export interface ApprovalReach {
  stops: ReachStopView[];
  /** The knob is held at Once, and this says why in a few words ("Rewrites history"). */
  locked?: string;
  rule: string;
}

/** The receipt under a call: what was allowed beyond once, where it is kept, and whether it can be taken back. */
export interface ToolLeave {
  /** The leave's id in Mozel's record (what Undo and Forget name). */
  id: string;
  reach: Exclude<ReachStop, 'once'>;
  rule: string;
  /** Where it is kept, as the receipt says it: "this session", "settings.local.json", "~/.claude/settings.json", "Mozel’s rule", "~/.codex/rules/default.rules". */
  where: string;
  /** Who allowed: the user by the slider, or Mozel by a rule the user gave it earlier. */
  by: 'user' | 'mozel';
  at: number;
  undone?: boolean;
  /** Undo can take it back (Codex keeps a session's leave itself, and nothing asks it to forget). */
  undoable: boolean;
}

/** One line of Agent setup's list of what was allowed from conversations. */
export interface LeaveRow {
  id: string;
  rule: string;
  reach: Exclude<ReachStop, 'once'>;
  where: string;
  at: number;
  by: 'user' | 'mozel';
  /** The agent it was given for. */
  driver: ReachDriver;
}

const LABELS: Record<ReachStop, string> = { once: 'Once', conversation: 'Conversation', project: 'Project', everywhere: 'Everywhere' };

/** The stop's words in Allow's label and in the receipt. */
export function reachWords(stop: ReachStop): string {
  return stop === 'once' ? 'once' : stop === 'conversation' ? 'this conversation' : stop === 'project' ? 'this project' : 'everywhere';
}

/** Allow, named after the stop: "Allow" at Once, "Allow · this project" beyond. */
export function allowLabel(stop: ReachStop): string {
  return stop === 'once' ? 'Allow' : `Allow · ${reachWords(stop)}`;
}

/** The words under a stop: where the rule would be kept (file names appear only in Agent setup). */
export function stopSays(stop: ReachStop, driver: ReachDriver): string {
  if (stop === 'once') return '';
  if (driver === 'codex') return stop === 'conversation' ? 'Codex, this session' : stop === 'project' ? 'Mozel’s rule' : 'all projects (Codex)';
  return stop === 'conversation' ? 'this session' : stop === 'project' ? 'this repo, private' : 'all projects';
}

// ----- what is never remembered -------------------------------------------------------------------------------------

/**
 * Commands Mozel never offers to remember, whatever the agent suggests, each with its reason in a few words.
 */
const NEVER: ReadonlyArray<{ why: string; test: (command: string) => boolean }> = (() => {
  const re = (source: string, flags = ''): ((command: string) => boolean) => {
    const pattern = new RegExp(source, flags);
    return (command) => pattern.test(command);
  };
  const has = (source: string): ((command: string) => boolean) => re(source);
  const hasi = (source: string): ((command: string) => boolean) => re(source, 'i');
  const envFile = '(^|[\\s/])\\.env(\\.[a-z]+)?(\\s|$)';
  const example = re('\\.env\\.example');
  return [
    { why: 'Deletes', test: has('(^|[;&|(]|\\s)rm\\s+([^;&|]*\\s)?(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(\\s|$)') },
    { why: 'Deletes', test: has('find[^;&|]*\\s-delete') },
    { why: 'Rewrites history', test: has('git\\s+push[^;&|]*\\s(-f|--force|--force-with-lease|--mirror)([\\s=]|$)') },
    { why: 'Rewrites history', test: has('git\\s+push[^;&|]*\\s\\+\\S+') },
    { why: 'Deletes a branch', test: has('git\\s+push[^;&|]*\\s(--delete|-d)\\s') },
    { why: 'Discards changes', test: has('git\\s+reset\\s+([^;&|]*\\s)?--hard') },
    { why: 'Deletes', test: has('git\\s+clean\\s+([^;&|]*\\s)?-[a-zA-Z]*f') },
    { why: 'Discards changes', test: has('git\\s+(checkout|restore)\\s+([^;&|]*\\s)?(--\\s+)?\\.(\\s|$)') },
    { why: 'Deletes a branch', test: has('git\\s+branch\\s+([^;&|]*\\s)?-D(\\s|$)') },
    { why: 'Rewrites history', test: has('git\\s+(filter-branch|filter-repo)') },
    { why: 'Rewrites history', test: (command) => has('git\\s+rebase[^;&|]*\\s(main|master)(\\s|$)')(command) && has('git\\s+push')(command) },
    { why: 'Skips the hooks', test: has('--no-verify') },
    { why: 'Bypasses .gitignore', test: has('git\\s+add[^;&|]*\\s(-f|--force)(\\s|$)') },
    { why: 'Commits a secret', test: (command) => has(`git\\s+add[^;&|]*${envFile}`)(command) && !example(command) },
    { why: 'Reads a secret', test: (command) => has(`(cat|less|more|head|tail|bat|grep)[^;&|]*[\\s/]\\.env(\\.[a-z]+)?(\\s|$)`)(command) && !example(command) },
    { why: 'Writes a secret', test: has('(>>?|\\btee)\\s*\\S*(\\.env(\\.[a-z]+)?|\\.p8|\\.p12|\\.asc/\\S*)(\\s|$)') },
    { why: 'Edits the agent’s settings', test: has('(>>?|\\btee|\\bcp|\\bmv|\\bsed)\\s[^;&|]*\\.claude/settings\\.json(\\s|$)') },
    { why: 'Irreversible on GitHub', test: has('gh\\s+repo\\s+(delete|archive)') },
    { why: 'Irreversible on GitHub', test: has('gh\\s+repo\\s+edit[^;&|]*--visibility') },
    { why: 'Makes a repository public', test: has('gh\\s+repo\\s+create[^;&|]*--public') },
    { why: 'Makes a repository public', test: has('new-app\\.sh[^;&|]*--public') },
    { why: 'Drops data', test: hasi('(drop\\s+(table|database|schema)|truncate\\s+table)') },
    { why: 'Runs as root', test: has('(^|[;&|\\s])sudo\\s') },
    { why: 'Changes who may read', test: has('(^|[;&|\\s])(chmod|chown)\\s') },
    { why: 'Runs the web as a shell', test: has('(curl|wget)[^|;&]*\\|\\s*(sudo\\s+)?(ba|z)?sh') },
    { why: 'Merges', test: has('gh\\s+pr\\s+merge') },
    { why: 'Merges', test: has('gh\\s+api[^;&|]*/pulls/[0-9]+/merge') },
  ];
})();

/** Why a command is never remembered (a few words), or null when it may be. */
export function dangerousCommand(command: string): string | null {
  const text = command.trim();
  if (text === '') return null;
  for (const rule of NEVER) if (rule.test(text)) return rule.why;
  return null;
}

/** Why an edit of this file is never remembered: a secret's file, or the agent's own user settings. */
export function dangerousPath(file: string, home: string): string | null {
  const base = (file.split(/[\\/]/).at(-1) ?? file).toLowerCase();
  if (base.startsWith('.env') && !base.startsWith('.env.example')) return 'Writes a secret';
  if (base.endsWith('.p8') || base.endsWith('.p12') || /(^|[\\/])\.asc([\\/]|$)/.test(file)) return 'Writes a secret';
  const own = `${home.replace(/[\\/]+$/, '')}/.claude/settings.json`;
  if (file === own || file.endsWith('/.claude/settings.json') && file.startsWith(home.replace(/[\\/]+$/, ''))) return 'Edits the agent’s settings';
  return null;
}

// ----- a refusal in a settings file wins ------------------------------------------------------------------------------

/**
 * Whether a rule of a settings file covers what the agent proposes to remember: the same text, or a Bash prefix rule
 * (`Bash(npm:*)`) that the proposal's prefix or command begins with. A tool named alone (`Bash`) covers every rule of
 * that tool.
 */
export function ruleCovers(rule: string, text: string): boolean {
  if (rule === text) return true;
  const r = /^([A-Za-z_][\w-]*)(?:\((.*)\))?$/s.exec(rule);
  const t = /^([A-Za-z_][\w-]*)(?:\((.*)\))?$/s.exec(text);
  if (!r || !t || r[1] !== t[1]) return false;
  if (r[2] === undefined) return true;
  if (t[2] === undefined) return false;
  if (r[2].endsWith(':*')) {
    const prefix = r[2].slice(0, -2);
    const content = t[2].endsWith(':*') ? t[2].slice(0, -2) : t[2];
    return content === prefix || content.startsWith(`${prefix} `);
  }
  return false;
}

/** The rule that refuses the proposal, with the file it stands in; null when none does. */
export function refusedBy(text: string, denied: ReadonlyArray<{ file: string; rules: string[] }>): { file: string; rule: string } | null {
  for (const source of denied) for (const rule of source.rules) if (ruleCovers(rule, text)) return { file: source.file, rule };
  return null;
}

// ----- the slider of a request ----------------------------------------------------------------------------------------

export interface ReachInput {
  driver: ReachDriver;
  tool: ToolKind;
  offer: ReachOffer | null;
  /** A command's whole text (the never-remembered list reads it); null for other tools. */
  command: string | null;
  /** The files an edit would touch. */
  paths: string[];
  home: string;
  /** The `permissions.deny` rules of the agent's settings files, each with its file. */
  denied: ReadonlyArray<{ file: string; rules: string[] }>;
}

const shortFile = (file: string): string => file.split(/[\\/]/).slice(-2).join('/');

/**
 * The slider of a request: its four stops, which are hollow and why, and whether it is locked at Once. Null when
 * there is nothing to remember (the agent proposed no rule): the card then has Allow and Deny alone.
 */
export function reachOf(input: ReachInput): ApprovalReach | null {
  const { driver, offer } = input;
  if (!offer) return null;
  const stops: ReachStopView[] = REACH_STOPS.map((id) => ({ id, label: LABELS[id], says: stopSays(id, driver) }));
  const off = (id: ReachStop, why: string): void => {
    const stop = stops.find((one) => one.id === id)!;
    stop.off = true;
    stop.says = why;
  };
  // Mozel's own judgement first: a dangerous command or a secret's file is asked about every time, whatever was suggested.
  let locked = input.command !== null ? dangerousCommand(input.command) : null;
  if (!locked) for (const file of input.paths) locked ??= dangerousPath(file, input.home);
  // A refusal in a settings file wins over any allow: nothing of it is offered.
  const refused = locked ? null : refusedBy(offer.text, input.denied);
  if (refused) locked = `Refused by ${shortFile(refused.file)}`;
  if (offer.text === '') {
    // Nothing a rule file could hold (a folder the session is given): the conversation alone.
    off('project', 'kept by the session');
    off('everywhere', 'kept by the session');
  } else if (offer.kind === 'command') {
    if (driver === 'claude') off('everywhere', 'not for commands');
    else if (!offer.prefix || offer.prefix.length === 0) {
      // Codex proposed no prefix: there is no rule to keep, for Mozel or for Codex.
      off('project', 'no prefix proposed');
      off('everywhere', 'no prefix proposed');
    }
  } else if (driver === 'codex') {
    // Codex keeps a session's leave for an edit, and has no rule for one.
    off('project', 'not for edits');
    off('everywhere', 'not for edits');
  }
  return { stops, rule: offer.rule, ...(locked ? { locked } : {}) };
}

/** Whether a stop may be chosen on this slider: it is there, not hollow, and the slider is not locked. */
export function stopAllowed(reach: ApprovalReach | undefined, stop: ReachStop): boolean {
  if (stop === 'once') return true;
  if (!reach || reach.locked) return false;
  const found = reach.stops.find((one) => one.id === stop);
  return found !== undefined && found.off !== true;
}

// ----- what each program is told ---------------------------------------------------------------------------------------

export type ClaudeDestination = 'session' | 'localSettings' | 'userSettings';

/** Claude Code's destination for a stop: never `projectSettings`, which a team shares. */
export function claudeDestination(stop: Exclude<ReachStop, 'once'>): ClaudeDestination {
  return stop === 'conversation' ? 'session' : stop === 'project' ? 'localSettings' : 'userSettings';
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});

/**
 * Claude Code's `updatedPermissions` for a stop, from its own `permission_suggestions`: the rules it suggested with the
 * stop's destination, a folder it suggested kept to the session, and, beyond the conversation, an edit's `acceptEdits`
 * (a mode, which only a session can hold) written as a rule for the tool that asked. Nothing is widened.
 */
export function claudePermissionUpdates(suggestions: unknown[], stop: Exclude<ReachStop, 'once'>, toolName: string): unknown[] {
  const destination = claudeDestination(stop);
  const said = suggestions.map(obj);
  // Claude Code suggests `acceptEdits` beside a command's own rule too (a Bash request
  // can come with addRules, addDirectories and setMode acceptEdits). The mode stands for the request only when it is an
  // edit and nothing narrower was suggested; anything else would widen the leave to every edit, or, written as a rule
  // for the tool that asked, to every command ("Bash" with no content).
  const ruled = said.some((suggestion) => suggestion['type'] === 'addRules');
  const edits = !ruled && EDIT_TOOLS.has(toolName);
  const out: unknown[] = [];
  for (const suggestion of said) {
    if (suggestion['type'] === 'addRules') {
      const rules = Array.isArray(suggestion['rules']) ? suggestion['rules'].map(obj).filter((rule) => !broadRule(rule)) : [];
      if (rules.length > 0) out.push({ ...suggestion, rules, destination });
    } else if (suggestion['type'] === 'setMode') {
      if (!edits || suggestion['mode'] !== 'acceptEdits') continue;
      if (stop === 'conversation') out.push({ ...suggestion, destination: 'session' });
      else out.push({ type: 'addRules', rules: [{ toolName }], behavior: 'allow', destination });
    } else if (suggestion['type'] === 'addDirectories') out.push({ ...suggestion, destination: 'session' });
    // Anything else Claude Code may suggest is not what the slider offered: it is not sent.
  }
  return out;
}

/** The tools whose leave as a whole is "edits": a rule with no content for them is what Allow edits means. */
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** The tools for which a rule with no content is "anything at all" (every command, every address). */
const OPEN_TOOLS = new Set(['Bash', 'PowerShell', 'WebFetch']);

/**
 * A rule that would let a tool do anything: a command or fetch tool with no content. Never written from the slider. (An
 * MCP server's rule, `mcp__github`, has no content by design: it is that server's tools, which is what was offered.)
 */
function broadRule(rule: Json): boolean {
  const name = typeof rule['toolName'] === 'string' ? rule['toolName'] : '';
  const content = typeof rule['ruleContent'] === 'string' ? rule['ruleContent'].trim() : '';
  return name === '' || (content === '' && OPEN_TOOLS.has(name));
}

/** The rule texts Claude Code writes for these updates (`Bash(npm test:*)`, `Edit`), as its settings file holds them. */
export function claudeRuleTexts(updates: unknown[]): string[] {
  const out: string[] = [];
  for (const raw of updates) {
    const update = obj(raw);
    if (update['type'] !== 'addRules' || !Array.isArray(update['rules'])) continue;
    for (const rule of update['rules'].map(obj)) {
      const name = typeof rule['toolName'] === 'string' ? rule['toolName'] : '';
      const content = typeof rule['ruleContent'] === 'string' ? rule['ruleContent'] : '';
      if (name !== '') out.push(content === '' ? name : `${name}(${content})`);
    }
  }
  return out;
}

/** Claude Code's `removeRules` for what an earlier answer added to the session (Undo of a conversation's leave). */
export function claudeRemovals(updates: unknown[]): unknown[] {
  return updates
    .map(obj)
    .filter((update) => update['type'] === 'addRules' && update['destination'] === 'session')
    .map((update) => ({ type: 'removeRules', rules: update['rules'], behavior: update['behavior'] ?? 'allow', destination: 'session' }));
}

/**
 * Codex's decision for a stop (its schema's `CommandExecutionApprovalDecision`): the session's leave, the user-wide
 * prefix rule with Codex's own proposed amendment, or, for the project, a plain accept (Mozel keeps the rule itself).
 */
export function codexDecision(stop: ReachStop, prefix: string[] | undefined): unknown {
  if (stop === 'conversation') return 'acceptForSession';
  if (stop === 'everywhere' && prefix && prefix.length > 0) return { acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix } };
  return 'accept';
}

/** The line Codex appends to its rules file for a prefix (codex-rs/execpolicy/src/amend.rs). */
export function codexRuleLine(prefix: string[]): string {
  return `prefix_rule(pattern=[${prefix.map((token) => JSON.stringify(token)).join(', ')}], decision="allow")`;
}

/**
 * Whether a rule Mozel keeps for Codex answers a request: the prefix Codex proposes now is the one it proposed then,
 * word for word, the command begins with it, and the command is not one that is never remembered. Never widened.
 */
export function codexRuleMatches(kept: string[], proposed: string[] | undefined, command: string): boolean {
  if (!proposed || kept.length === 0 || kept.length !== proposed.length || kept.some((word, i) => word !== proposed[i])) return false;
  // Codex runs a command through a login shell (`/bin/zsh -lc ls`): the words are the inner
  // command's. One that joins, pipes, redirects or substitutes is more than the prefix it begins with: never answered.
  const inner = unwrapShell(command);
  if (/[;&|<>`\n]|\$\(/.test(inner)) return false;
  const words = inner.trim().split(/\s+/);
  if (words.length < kept.length || kept.some((word, i) => word !== words[i])) return false;
  return dangerousCommand(inner) === null && dangerousCommand(command) === null;
}

/** The command a shell is asked to run (`/bin/zsh -lc 'npm test'` → `npm test`), or the command as it is. */
export function unwrapShell(command: string): string {
  const match = /^\s*(?:\/(?:usr\/)?bin\/)?(?:zsh|bash|sh)\s+-l?c\s+([\s\S]+)$/.exec(command);
  if (!match) return command;
  const body = match[1]!.trim();
  const quoted = /^'([^']*)'$/.exec(body) ?? /^"([^"$`\\]*)"$/.exec(body);
  return quoted ? quoted[1]! : body;
}

/** A command's name for the press and the receipt: its prefix with an ellipsis, or the command itself, cut. */
export function commandRuleName(prefix: string[] | null, command: string): string {
  const cut = (text: string): string => (text.length > 40 ? `${text.slice(0, 39)}…` : text);
  if (prefix && prefix.length > 0) return `${cut(prefix.join(' '))} …`;
  return cut(command.replace(/\s+/g, ' ').trim());
}
