// The harness in place: what an agent is given, as soft clusters round its face, one per kind of thing (context,
// skills, commands, plugins, MCP servers, permissions, hooks), its subagents as characters; a part opens in place into its own list items
// (rules, references, commands, each with its line); a check for contradictions links two of them ("conflicts with").
// Pure: the readers of a file's text, the clusters of a map, the links of a check. main/harness.ts reads the files.
//
// Stage ① only: what the files say. How often a part is used, the tokens of sessions (②), the history (③) and a
// recommended setup (④) are not here.

import { estimateTokens, startTokens, type HarnessConflict, type HarnessMap, type HarnessOrigin, type HarnessPart, type HarnessRule, type HarnessSubagent } from './harness.ts';
import type { LeaveRow } from './approval-reach.ts';

/** How many list items of a file are carried and listed when its part is opened ("+N more in the file" after them). */
export const RULES_SHOWN = 10;
const TEXT_MAX = 240;
const SOURCE_MAX = 600;

/** Markdown's emphasis, links and code marks taken off a line of words, as one line. */
export function plainWords(text: string): string {
  return text
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, label?: string) => label ?? target)
    .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, (_, label: string, target: string) => label || target)
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const COMMAND = /^`(?:npm|npx|yarn|pnpm|bun|deno|node|git|gh|glab|make|cargo|go|python3?|pip3?|uv|docker|swift|xcodebuild|xcrun|brew|bash|sh|zsh|cd|ls|cat|grep|rg|curl|\.{0,2}\/)\b[^`]*`/;

/** What a list item is, where it is obvious: a command (it begins with one in code marks), a reference (it begins with a link), else a rule. */
export function ruleKind(item: string): HarnessRule['kind'] {
  const words = item.replace(/^\[[ xX]\]\s+/, '').trim();
  if (COMMAND.test(words) || /^(?:run|use)\s+`[^`]+`\s*[.:]?$/i.test(words)) return 'cmd';
  if (/^!?\[[^\]]*\]\([^)]+\)/.test(words) || /^\[\[[^\]]+\]\]/.test(words) || /^@[\w./~-]+/.test(words)) return 'ref';
  // "See …" or "Read …" that names a file or links one.
  if (/^(?:see|read)\b/i.test(words) && (/\]\([^)]+\)|\[\[[^\]]+\]\]/.test(words) || /(?:`[^`]+`|\S+\.md\b|\S+\/)/.test(words.slice(0, 80)))) return 'ref';
  return 'rule';
}

/**
 * A file's own list items (`- `, `* `, `+ `, `1. `), outside code fences and its head (`---` … `---`), each with its line
 * and the heading it stands under: the first `max`, and how many there are. Only items at the start of a line count
 * (a nested item is part of the one above it); an item that runs on to the next line is cut to its first.
 */
export function rulesOf(text: string, max = RULES_SHOWN): { rules: HarnessRule[]; total: number } {
  const lines = text.split(/\r?\n/);
  let at = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
    if (end > 0) at = end + 1;
  }
  let fence: string | null = null;
  let under = '';
  const rules: HarnessRule[] = [];
  let total = 0;
  for (; at < lines.length; at++) {
    const line = lines[at]!;
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (mark) {
      if (fence === null) fence = mark[1]!.slice(0, 3);
      else if (mark[1]!.startsWith(fence)) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      under = plainWords(heading[1]!).slice(0, 120);
      continue;
    }
    const item = /^ ?(?:[-*+]|\d{1,3}[.)])\s+(\S.*)$/.exec(line);
    if (!item || /^[-*_\s]+$/.test(item[1]!)) continue;
    total += 1;
    if (rules.length >= max) continue;
    const words = plainWords(item[1]!.replace(/^\[[ xX]\]\s+/, ''));
    if (words === '') {
      total -= 1;
      continue;
    }
    rules.push({ line: at + 1, text: words.length > TEXT_MAX ? `${words.slice(0, TEXT_MAX - 1)}…` : words, kind: ruleKind(item[1]!), under, source: line.length > SOURCE_MAX ? `${line.slice(0, SOURCE_MAX - 1)}…` : line });
  }
  return { rules, total };
}

/** Where a quote begins in a text: its line, and that line as it is written; null when it is not there. */
export function quoteAt(text: string, quote: string): { line: number; source: string } | null {
  const words = quote.trim();
  if (words === '') return null;
  const at = text.indexOf(words);
  if (at < 0) return null;
  const line = text.slice(0, at).split('\n').length;
  const source = (text.split('\n')[line - 1] ?? '').replace(/\r$/, '');
  return { line, source: source.length > SOURCE_MAX ? `${source.slice(0, SOURCE_MAX - 1)}…` : source };
}

/** A conflict with the line each quote begins on (the check's answer, read against the files it was given). */
export function conflictLines(conflict: HarnessConflict, texts: ReadonlyMap<string, string>): HarnessConflict {
  const a = quoteAt(texts.get(conflict.fileA) ?? '', conflict.quoteA);
  const b = quoteAt(texts.get(conflict.fileB) ?? '', conflict.quoteB);
  return { ...conflict, ...(a ? { lineA: a.line, sourceA: a.source } : {}), ...(b ? { lineB: b.line, sourceB: b.source } : {}) };
}

/** The head of a Markdown file (`---` … `---`) as keys and values: a value, a list (`[a, b]` or `- a` lines), or a block. */
export function headOf(text: string): { fields: Map<string, string | string[]>; body: string } {
  const lines = text.split(/\r?\n/);
  const fields = new Map<string, string | string[]>();
  if (lines[0]?.trim() !== '---') return { fields, body: text };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (end < 0) return { fields, body: text };
  const unquote = (value: string): string => value.trim().replace(/^(["'])(.*)\1$/, '$2');
  let key: string | null = null;
  for (const line of lines.slice(1, end)) {
    const pair = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (pair) {
      key = pair[1]!;
      const value = pair[2]!.trim();
      if (/^\[.*\]$/.test(value))
        fields.set(
          key,
          value
            .slice(1, -1)
            .split(',')
            .map(unquote)
            .filter((one) => one !== ''),
        );
      else fields.set(key, value === '|' || value === '>' || value === '|-' || value === '>-' ? '' : unquote(value));
      continue;
    }
    if (key === null || !/^\s/.test(line)) continue;
    const listed = /^\s+-\s+(.*)$/.exec(line);
    const held = fields.get(key);
    if (listed) fields.set(key, [...(Array.isArray(held) ? held : held ? [held] : []), unquote(listed[1]!)]);
    else if (typeof held === 'string' && line.trim() !== '' && !/^\s+[\w-]+\s*:/.test(line)) fields.set(key, `${held} ${line.trim()}`.trim());
  }
  return { fields, body: lines.slice(end + 1).join('\n') };
}

/** A name list from a head's value: `Read, Grep, Glob` or a list; at most 40 names, each cut to 80 characters. */
function names(value: string | string[] | undefined): string[] {
  const all = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return all
    .map((one) => one.trim())
    .filter((one) => one !== '')
    .slice(0, 40)
    .map((one) => one.slice(0, 80));
}

/** A subagent's file read into what the setup page shows: its name, what it is for, the tools and skills it names, its prompt. */
export function subagentFrom(text: string, file: { id: string; name: string; origin: HarnessOrigin; path: string; bytes: number }): HarnessSubagent {
  const { fields, body } = headOf(text);
  const said = (key: string): string => {
    const value = fields.get(key);
    return typeof value === 'string' ? value : Array.isArray(value) ? value.join(', ') : '';
  };
  const { rules, total } = rulesOf(text);
  const description = said('description');
  return {
    id: file.id,
    name: (said('name') || file.name).slice(0, 80),
    origin: file.origin,
    path: file.path,
    bytes: file.bytes,
    description: description.length > 300 ? `${description.slice(0, 299)}…` : description,
    tools: names(fields.get('tools')),
    skills: names(fields.get('skills')),
    model: said('model') || null,
    tokens: estimateTokens(body),
    rules,
    ruleTotal: total,
  };
}

// ----- the clusters ----------------------------------------------------------------------------------------------

export type PlaceCat = 'context' | 'prompt' | 'skills' | 'commands' | 'plugins' | 'servers' | 'permissions' | 'hooks' | 'tools';

/** The clusters round the face, in the order they go round it (clockwise from the top), with their names. */
export const PLACE_CATS: ReadonlyArray<{ id: PlaceCat; name: string }> = [
  { id: 'context', name: 'context' },
  { id: 'prompt', name: 'its own prompt' },
  { id: 'skills', name: 'skills' },
  { id: 'commands', name: 'commands' },
  { id: 'plugins', name: 'plugins' },
  { id: 'servers', name: 'MCP servers' },
  { id: 'tools', name: 'tools' },
  { id: 'permissions', name: 'permissions' },
  { id: 'hooks', name: 'hooks' },
];

export interface PlacePart {
  id: string;
  /** The name under its pebble (a part's name before its " · "). */
  label: string;
  /** Its whole name, as the drawer shows it. */
  name: string;
  cat: PlaceCat;
  origin: HarnessOrigin;
  /** The file a press on Edit opens; null where there is none. */
  path: string | null;
  bytes: number | null;
  tokens: number | null;
  rules: HarnessRule[];
  ruleTotal: number;
  /** A hook whose script is not there. */
  broken: boolean;
  /** Not read: past the agent's limit, refused or turned off. */
  cut: boolean;
  detail: string;
  events: string[];
  counts: { allow: number; ask: number; deny: number } | null;
  /** What was allowed beyond once from conversations (the leaves part that lists them); empty for every other part. */
  given: LeaveRow[];
}

export interface PlaceCluster {
  id: PlaceCat;
  name: string;
  parts: PlacePart[];
  /** What it puts into the window at start, as far as it is counted (null: outside the input, or not known). */
  tokens: number | null;
}

/** What the setup page draws for one agent: the lead (the conversation's own agent) or one of its subagents at the centre. */
export interface PlaceView {
  /** 'lead', or the id of the subagent at the centre. */
  at: string;
  name: string;
  /** Tokens at every start (the lead), or of its own prompt (a subagent). */
  tokens: number;
  clusters: PlaceCluster[];
  /** The lead's subagents, as characters (none round a subagent). */
  agents: HarnessSubagent[];
}

const OUTSIDE: ReadonlySet<PlaceCat> = new Set(['hooks', 'permissions', 'plugins', 'tools']);

function placePart(part: HarnessPart, cat: PlaceCat): PlacePart {
  return {
    id: part.id,
    label: part.name.split(' · ')[0]!,
    name: part.name,
    cat,
    origin: part.origin,
    path: part.path,
    bytes: part.bytes,
    tokens: part.tokens ?? null,
    rules: part.rules ?? [],
    ruleTotal: part.ruleTotal ?? 0,
    broken: part.broken === true,
    cut: part.mark === 'cut',
    detail: part.detail,
    events: part.events ?? [],
    counts: part.counts ?? null,
    given: part.given ?? [],
  };
}

function cluster(id: PlaceCat, parts: PlacePart[]): PlaceCluster | null {
  if (parts.length === 0) return null;
  const name = PLACE_CATS.find((one) => one.id === id)!.name;
  const sum = parts.reduce((total, one) => total + (one.tokens ?? 0), 0);
  return { id, name, parts, tokens: OUTSIDE.has(id) || sum === 0 ? null : sum };
}

/** A plugin as Claude Code lists it (shared/plugins.ts PluginView), as far as the page needs it. */
export interface PlacePlugin {
  id: string;
  name: string;
  version: string;
  scope: 'user' | 'project' | 'local';
  enabled: boolean;
}

/** The lead's view: the map's layers as clusters, its commands and the plugins that are on, its subagents as characters. */
export function placeOf(map: HarnessMap, plugins: ReadonlyArray<PlacePlugin> = []): PlaceView {
  const layer = (kind: string): HarnessPart[] => map.layers.find((one) => one.kind === kind)?.parts ?? [];
  const plugged: PlacePart[] = plugins
    .filter((one) => one.enabled)
    .map((one) => ({ id: `plugin:${one.id}:${one.scope}`, label: one.name, name: one.id, cat: 'plugins', origin: one.scope === 'user' ? 'user' : 'project', path: null, bytes: null, tokens: null, rules: [], ruleTotal: 0, broken: false, cut: false, detail: `${one.id}${one.version ? ` · ${one.version}` : ''} · ${one.scope}`, events: [], counts: null, given: [] }));
  const clusters = [
    cluster('context', [...layer('memory'), ...layer('instructions')].map((one) => placePart(one, 'context'))),
    cluster('skills', layer('skills').map((one) => placePart(one, 'skills'))),
    cluster('commands', (map.commands ?? []).map((one) => placePart(one, 'commands'))),
    cluster('plugins', plugged),
    cluster('servers', layer('mcp').map((one) => placePart(one, 'servers'))),
    cluster('permissions', layer('leaves').filter((one) => one.id !== 'subagents').map((one) => placePart(one, 'permissions'))),
    cluster('hooks', layer('hooks').map((one) => placePart(one, 'hooks'))),
  ].filter((one): one is PlaceCluster => one !== null);
  return { at: 'lead', name: '', tokens: startTokens(map), clusters, agents: map.subagents ?? [] };
}

/** A subagent at the centre: its own file (its prompt), the skills it names (its file where the map has it), the tools it names. */
export function agentPlace(map: HarnessMap, agent: HarnessSubagent): PlaceView {
  const skills = map.layers.find((one) => one.kind === 'skills')?.parts ?? [];
  const own: PlacePart = { id: agent.id, label: agent.name, name: agent.name, cat: 'prompt', origin: agent.origin, path: agent.path, bytes: agent.bytes, tokens: agent.tokens, rules: agent.rules, ruleTotal: agent.ruleTotal, broken: false, cut: false, detail: agent.path, events: [], counts: null, given: [] };
  const named = agent.skills.map((name): PlacePart => {
    const found = skills.find((one) => one.name === name);
    return found ? { ...placePart(found, 'skills'), id: `${agent.id}#skill:${found.id}` } : { id: `${agent.id}#skill:${name}`, label: name, name, cat: 'skills', origin: agent.origin, path: null, bytes: null, tokens: null, rules: [], ruleTotal: 0, broken: false, cut: false, detail: `Named in ${agent.path}`, events: [], counts: null, given: [] };
  });
  const tools = agent.tools.map((name): PlacePart => ({ id: `${agent.id}#tool:${name}`, label: name, name, cat: 'tools', origin: agent.origin, path: null, bytes: null, tokens: null, rules: [], ruleTotal: 0, broken: false, cut: false, detail: `Named in ${agent.path}`, events: [], counts: null, given: [] }));
  const clusters = [cluster('prompt', [own]), cluster('skills', named), cluster('tools', tools)].filter((one): one is PlaceCluster => one !== null);
  return { at: agent.id, name: agent.name, tokens: agent.tokens, clusters, agents: [] };
}

// ----- connections -------------------------------------------------------------------------------------------------

/** One side of a link: a part, and the line of its file. */
export interface PlaceEnd {
  part: string;
  line: number;
}

/** Two list items that are linked: for now only what a check for contradictions found ("conflicts with"). */
export interface PlaceLink {
  a: PlaceEnd;
  b: PlaceEnd;
  kind: 'conflicts-with';
  why: string;
}

/**
 * The links a check found among the parts in view, and each part's rows: its first list items, with every line a link
 * ends on added in its place (a quote may stand past the first ten, or in a line that is no list item). A conflict whose
 * file or line is not in view is left out here (the chat still lists it).
 */
export function linksOf(view: PlaceView, conflicts: ReadonlyArray<HarnessConflict>): { links: PlaceLink[]; rows: Map<string, HarnessRule[]> } {
  const parts = view.clusters.flatMap((one) => one.parts);
  const rows = new Map(parts.map((one) => [one.id, [...one.rules]]));
  const links: PlaceLink[] = [];
  const end = (file: string, line: number | undefined, source: string | undefined): PlaceEnd | null => {
    const part = parts.find((one) => one.path === file && one.cat !== 'hooks' && one.cat !== 'permissions');
    if (!part || line === undefined) return null;
    const list = rows.get(part.id)!;
    if (!list.some((one) => one.line === line)) {
      const text = plainWords((source ?? '').replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/, ''));
      list.push({ line, text: text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text, kind: 'rule', under: '', source: source ?? '' });
      list.sort((x, y) => x.line - y.line);
    }
    return { part: part.id, line };
  };
  for (const one of conflicts) {
    const a = end(one.fileA, one.lineA, one.sourceA);
    const b = end(one.fileB, one.lineB, one.sourceB);
    if (!a || !b || (a.part === b.part && a.line === b.line)) continue;
    if (links.some((link) => (link.a.part === a.part && link.a.line === a.line && link.b.part === b.part && link.b.line === b.line) || (link.a.part === b.part && link.a.line === b.line && link.b.part === a.part && link.b.line === a.line))) continue;
    links.push({ a, b, kind: 'conflicts-with', why: one.why });
  }
  return { links, rows };
}

/** The ids of the parts that carry a mark of trouble: a broken hook, or a line in a conflict. */
export function troubleOf(view: PlaceView, links: ReadonlyArray<PlaceLink>): Set<string> {
  const out = new Set<string>();
  for (const one of view.clusters) for (const part of one.parts) if (part.broken) out.add(part.id);
  for (const link of links) {
    out.add(link.a.part);
    out.add(link.b.part);
  }
  return out;
}

/** "4 files · 2 skills · 1 server": what the clusters hold, counted. */
export function countWords(view: PlaceView): string {
  const unit: Record<PlaceCat, [string, string]> = {
    context: ['file', 'files'],
    prompt: ['prompt', 'prompts'],
    skills: ['skill', 'skills'],
    commands: ['command', 'commands'],
    plugins: ['plugin', 'plugins'],
    servers: ['server', 'servers'],
    tools: ['tool', 'tools'],
    permissions: ['permission set', 'permission sets'],
    hooks: ['hook', 'hooks'],
  };
  const said = view.clusters.filter((one) => one.id !== 'prompt').map((one) => `${one.parts.length} ${unit[one.id][one.parts.length === 1 ? 0 : 1]}`);
  if (view.agents.length > 0) said.push(`${view.agents.length} ${view.agents.length === 1 ? 'sub-agent' : 'sub-agents'}`);
  return said.join(' · ');
}
