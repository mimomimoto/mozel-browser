// What was allowed beyond once from a conversation, kept by Mozel (docs/SECURITY.md "What Mozel answers for Codex").
// Three things live here:
//
// - The slider of a request: from what the agent proposed to remember (its translator's `offer`), Mozel's own list of
//   what is never remembered, and the refusals in the agent's settings files, which win over any allow.
// - The record of every leave given beyond once: its rule, how far it reaches, where it is kept and how it is taken
//   back (Undo in the conversation, Forget on Agent setup). Claude Code writes its own rules into its settings files on
//   Mozel's answer; Codex writes its user-wide prefix rule itself. Undo removes exactly what was written, nothing else.
// - Mozel's own rules for Codex: a prefix the user allowed for a project. Codex has no project rule of its own, so
//   when a later request in that project proposes the same prefix for a command that begins with it, Mozel answers
//   accept itself and leaves a line in the conversation. Never for a command on the never-remembered list; the prefix
//   is matched word for word and never widened.
//
// One file in the profile (`<userData>/approvals.json`). Nothing of a command's output or an agent's words is kept.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentRequest, AgentThread } from '../shared/agent.ts';
import { codexRuleLine, codexRuleMatches, reachOf, type ApprovalReach, type LeaveRow, type ReachDriver, type ReachStop, type ToolLeave } from '../shared/approval-reach.ts';
import { readJsonFile, writeJsonFileAtomic } from './store.ts';

type PermissionRequest = Extract<AgentRequest, { kind: 'permission' }>;

/** How a leave is taken back. */
export type LeaveUndo =
  /** Claude Code's session holds it: `removeRules` go with the next answer (the program forgets a mode by a control request). */
  | { kind: 'claude-session'; updates: unknown[] }
  /** Claude Code wrote these rules into this settings file. */
  | { kind: 'claude-file'; file: string; entries: string[] }
  /** Codex appended this prefix rule to its rules file. */
  | { kind: 'codex-rules'; file: string; prefix: string[] }
  /** Mozel's own rule for Codex. */
  | { kind: 'mozel'; prefix: string[] }
  /** Nothing can take it back (Codex keeps a session's leave and nothing asks it to forget). */
  | { kind: 'none' };

export interface GivenLeave {
  id: string;
  threadId: string;
  /** The project it was given in (its root). */
  root: string;
  driver: ReachDriver;
  reach: Exclude<ReachStop, 'once'>;
  /** The rule's name as the receipt says it. */
  rule: string;
  /** What was written (a rule's text, a prefix's words); '' where nothing was. */
  text: string;
  /** Where it is kept, as the receipt and Agent setup say it. */
  where: string;
  at: number;
  by: 'user' | 'mozel';
  /** When it was taken back; null while it holds. */
  undone: number | null;
  undo: LeaveUndo;
}

export interface ApprovalsDeps {
  file: string;
  /** The user's home (where `~/.claude` and `~/.codex` stand unless the environment says otherwise). */
  home: string;
  /** A conversation's project root (its task's folder, else its own). */
  rootOf: (thread: AgentThread) => string;
  now?: () => number;
}

const VERSION = 1;
/** How many leaves the record keeps; the oldest taken-back ones go first. */
const KEPT = 500;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Claude Code's own folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`) in the environment an agent is started with. */
export function claudeHomeOf(env: Record<string, string>, home: string): string {
  return env['CLAUDE_CONFIG_DIR'] || path.join(env['HOME'] || home, '.claude');
}

/** Codex's own folder (`CODEX_HOME`, else `~/.codex`). */
export function codexHomeOf(env: Record<string, string>, home: string): string {
  return env['CODEX_HOME'] || path.join(env['HOME'] || home, '.codex');
}

/** A path as the receipt says it: the user's home as `~`. */
export function shortPath(file: string, home: string): string {
  const base = home.replace(/[\\/]+$/, '');
  return file === base || file.startsWith(`${base}/`) ? `~${file.slice(base.length)}` : file;
}

/** The `permissions.deny` rules of one of Claude Code's settings files; nothing where the file is absent or unreadable. */
async function denyRulesOf(file: string): Promise<string[]> {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    const permissions = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['permissions'] : null;
    const deny = permissions && typeof permissions === 'object' && !Array.isArray(permissions) ? (permissions as Record<string, unknown>)['deny'] : null;
    return list(deny).map(str).filter((rule) => rule !== '');
  } catch {
    return [];
  }
}

/** The files Claude Code reads its rules from for a conversation: the user's, the project's, the project's local one. */
export function claudeSettingsFiles(cwd: string, claudeHome: string): string[] {
  return [path.join(claudeHome, 'settings.json'), path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')];
}

export class Approvals {
  private readonly deps: ApprovalsDeps;
  private given: GivenLeave[] = [];
  private line: Promise<void> = Promise.resolve();

  constructor(deps: ApprovalsDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.deps.file);
    const items = raw && typeof raw === 'object' && !Array.isArray(raw) ? list((raw as Record<string, unknown>)['given']) : [];
    const kept: GivenLeave[] = [];
    for (const value of items) {
      const r = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
      if (!r) continue;
      const reach = r['reach'];
      const driver = r['driver'];
      if (!/^[A-Za-z0-9-]{1,64}$/.test(str(r['id'])) || (reach !== 'conversation' && reach !== 'project' && reach !== 'everywhere') || (driver !== 'claude' && driver !== 'codex')) continue;
      const undo = this.undoFromRecord(r['undo']);
      if (!undo) continue;
      kept.push({
        id: str(r['id']),
        threadId: str(r['threadId']).slice(0, 64),
        root: str(r['root']).slice(0, 4096),
        driver,
        reach,
        rule: str(r['rule']).slice(0, 200),
        text: str(r['text']).slice(0, 2000),
        where: str(r['where']).slice(0, 300),
        at: typeof r['at'] === 'number' && Number.isFinite(r['at']) ? r['at'] : 0,
        by: r['by'] === 'mozel' ? 'mozel' : 'user',
        undone: typeof r['undone'] === 'number' && Number.isFinite(r['undone']) ? r['undone'] : null,
        undo,
      });
    }
    this.given = kept;
  }

  private undoFromRecord(raw: unknown): LeaveUndo | null {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    if (!r) return null;
    const words = list(r['prefix']).map(str).filter((word) => word !== '');
    switch (r['kind']) {
      case 'claude-session':
        return { kind: 'claude-session', updates: list(r['updates']) };
      case 'claude-file':
        return str(r['file']) === '' ? null : { kind: 'claude-file', file: str(r['file']), entries: list(r['entries']).map(str).filter((entry) => entry !== '') };
      case 'codex-rules':
        return str(r['file']) === '' || words.length === 0 ? null : { kind: 'codex-rules', file: str(r['file']), prefix: words };
      case 'mozel':
        return words.length === 0 ? null : { kind: 'mozel', prefix: words };
      case 'none':
        return { kind: 'none' };
      default:
        return null;
    }
  }

  private save(): Promise<void> {
    if (this.given.length > KEPT) {
      const gone = this.given.filter((one) => one.undone !== null).slice(0, this.given.length - KEPT);
      this.given = this.given.filter((one) => !gone.includes(one)).slice(-KEPT);
    }
    this.line = this.line.then(() => writeJsonFileAtomic(this.deps.file, { version: VERSION, given: this.given })).catch((error: unknown) => console.warn('[approvals] could not be saved:', error));
    return this.line;
  }

  async shutdown(): Promise<void> {
    await this.line;
  }

  /** Every leave that holds, newest first; for one project when `root` is given. */
  rows(root: string | null = null): LeaveRow[] {
    return this.given
      .filter((one) => one.undone === null && (root === null || one.root === root))
      .map((one): LeaveRow => ({ id: one.id, rule: one.rule, reach: one.reach, where: one.where, at: one.at, by: one.by, driver: one.driver }))
      .reverse();
  }

  /** A leave by its id, as the record has it. */
  get(id: string): GivenLeave | undefined {
    return this.given.find((one) => one.id === id);
  }

  /**
   * The slider of a request: null for one with nothing to remember, or for an agent that offers its own words (ACP).
   * The refusals of the agent's settings files are read now, so that a rule added since the program started counts.
   */
  async reachFor(thread: AgentThread, request: PermissionRequest, env: Record<string, string>): Promise<ApprovalReach | null> {
    if (thread.driver !== 'claude' && thread.driver !== 'codex') return null;
    const offer = request.offer ?? null;
    if (!offer) return null;
    const home = env['HOME'] || this.deps.home;
    const denied: Array<{ file: string; rules: string[] }> = [];
    if (thread.driver === 'claude') {
      for (const file of claudeSettingsFiles(thread.cwd, claudeHomeOf(env, this.deps.home))) {
        const rules = await denyRulesOf(file);
        if (rules.length > 0) denied.push({ file, rules });
      }
    }
    const paths = request.tool === 'edit' ? request.detail.split('\n').filter((line) => line.trim() !== '') : [];
    return reachOf({ driver: thread.driver, tool: request.tool, offer, command: request.tool === 'command' ? request.detail : null, paths, home, denied });
  }

  /**
   * A rule Mozel keeps for Codex in this project that answers the request by itself: the receipt to leave under the
   * call, or null. Only a command; only the same prefix, word for word; never one that is never remembered.
   */
  answersItself(thread: AgentThread, request: PermissionRequest): ToolLeave | null {
    if (thread.driver !== 'codex' || request.tool !== 'command') return null;
    const root = this.deps.rootOf(thread);
    const proposed = request.offer?.prefix;
    const rule = this.given.find((one) => one.undone === null && one.undo.kind === 'mozel' && one.root === root && one.driver === 'codex' && codexRuleMatches(one.undo.prefix, proposed, request.detail));
    if (!rule) return null;
    return { id: rule.id, reach: 'project', rule: rule.rule, where: rule.where, by: 'mozel', at: this.now(), undoable: true };
  }

  /** A leave the user gave beyond once: written down, with how it is taken back; the receipt for the call. */
  async gave(thread: AgentThread, request: PermissionRequest, stop: Exclude<ReachStop, 'once'>, env: Record<string, string>, sent: unknown[]): Promise<ToolLeave> {
    const offer = request.offer ?? { rule: request.title, text: '', kind: 'other' as const };
    const root = this.deps.rootOf(thread);
    const driver: ReachDriver = thread.driver === 'codex' ? 'codex' : 'claude';
    let undo: LeaveUndo;
    let where: string;
    if (driver === 'claude') {
      if (stop === 'conversation') {
        undo = { kind: 'claude-session', updates: sent };
        where = 'this session';
      } else {
        const file = stop === 'project' ? path.join(thread.cwd, '.claude', 'settings.local.json') : path.join(claudeHomeOf(env, this.deps.home), 'settings.json');
        undo = { kind: 'claude-file', file, entries: offer.text === '' ? [] : [offer.text] };
        where = stop === 'project' ? '.claude/settings.local.json' : shortPath(file, env['HOME'] || this.deps.home);
      }
    } else {
      const prefix = offer.prefix ?? [];
      if (stop === 'conversation') {
        undo = { kind: 'none' };
        where = 'Codex, this session';
      } else if (stop === 'project') {
        undo = { kind: 'mozel', prefix };
        where = 'Mozel’s rule';
      } else {
        const file = path.join(codexHomeOf(env, this.deps.home), 'rules', 'default.rules');
        undo = { kind: 'codex-rules', file, prefix };
        where = shortPath(file, env['HOME'] || this.deps.home);
      }
    }
    const leave: GivenLeave = { id: randomUUID(), threadId: thread.id, root, driver, reach: stop, rule: offer.rule, text: offer.text, where, at: this.now(), by: 'user', undone: null, undo };
    this.given.push(leave);
    await this.save();
    return this.receipt(leave);
  }

  private receipt(leave: GivenLeave): ToolLeave {
    return { id: leave.id, reach: leave.reach, rule: leave.rule, where: leave.where, by: leave.by, at: leave.at, undoable: leave.undo.kind !== 'none', ...(leave.undone !== null ? { undone: true } : {}) };
  }

  /**
   * Takes a leave back: a rule Claude Code wrote is removed from its file (that entry, nothing else), Codex's prefix
   * line from its rules file, Mozel's own rule from the record; a session's leave is marked, and what the live program
   * must be told is returned for the engine. Null for an unknown id; the leave as it is when it was taken back already.
   */
  async undo(id: string): Promise<{ leave: GivenLeave; receipt: ToolLeave; tell: LeaveUndo | null } | null> {
    const leave = this.given.find((one) => one.id === id);
    if (!leave) return null;
    if (leave.undone !== null) return { leave, receipt: this.receipt(leave), tell: null };
    if (leave.undo.kind === 'none') throw new Error('Codex keeps this leave for its session; nothing asks it to forget');
    let tell: LeaveUndo | null = null;
    if (leave.undo.kind === 'claude-file') await removeClaudeRules(leave.undo.file, leave.undo.entries);
    else if (leave.undo.kind === 'codex-rules') await removeCodexRule(leave.undo.file, leave.undo.prefix);
    else if (leave.undo.kind === 'claude-session') tell = leave.undo;
    leave.undone = this.now();
    await this.save();
    return { leave, receipt: this.receipt(leave), tell };
  }
}

/** Removes these rules from a settings file's `permissions.allow`, and nothing else of the file; nothing where the file is absent. */
export async function removeClaudeRules(file: string, entries: string[]): Promise<boolean> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return false;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${path.basename(file)} is not JSON: the rule was not removed`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const settings = raw as Record<string, unknown>;
  const permissions = settings['permissions'];
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return false;
  const allow = (permissions as Record<string, unknown>)['allow'];
  if (!Array.isArray(allow)) return false;
  const kept = allow.filter((rule) => !(typeof rule === 'string' && entries.includes(rule)));
  if (kept.length === allow.length) return false;
  (permissions as Record<string, unknown>)['allow'] = kept;
  await fs.writeFile(file, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  return true;
}

/** Removes the line Codex appended for this prefix from its rules file (the exact line, every copy of it); nothing where the file is absent. */
export async function removeCodexRule(file: string, prefix: string[]): Promise<boolean> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return false;
  }
  const line = codexRuleLine(prefix);
  const lines = text.split('\n');
  const kept = lines.filter((one) => one.trim() !== line);
  if (kept.length === lines.length) return false;
  await fs.writeFile(file, kept.join('\n'), 'utf8');
  return true;
}
