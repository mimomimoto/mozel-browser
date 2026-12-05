// What each kind of a widget's source reads, as records for its steps. Mozel's own values from its process table (one
// `ps`, cut into trees) and nettop; its turns; the plans as the agents' programs said them; the projects' lockfiles; the
// user's gh and glab, read only, with arguments from Mozel's fixed list and never from the spec; a public JSON feed,
// fetched by main with no cookie and no credential, after the site's robots.txt, with its ETag; an MCP server's one
// resource. Each read of a program and each fetch says what it did, for the Activity.

import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { advisoriesFrom, advisoryRecords, lockfilePackages, packageRecords } from '../shared/advisories.ts';
import type { AgentUsage } from '../shared/agent.ts';
import { robotsAllows } from '../shared/robots.ts';
import { pointer, type Read, type Row } from '../shared/widget-pipe.ts';
import { ghAdvisoryArgs, ghPullArgs, ghPullRecords, GLAB_MR_ARGS, glabMergeRecords, metricRecords, NETTOP_ARGS, parseNettop, planRecords, usageBy, usageByDay, type ProcessGroup } from '../shared/widget-reads.ts';
import { LIMITS, SECRET_FILES, type Source, type Unit, type WidgetData, type WidgetSpec } from '../shared/widgets.ts';
import { hostWords } from '../shared/widget-make.ts';
import { covers, DEFAULT_PERIOD, keptHistory, needOf, parseAiQuotes, PERIOD_SAYS, QUOTES_SHAPE, quoteSeries, quotesPrompt, type Histories, type Quote } from '../shared/quotes.ts';
import type { ReadContext, ReadOutcome, Reader } from './dashboard.ts';
import { readResource, resourceRecords, serverCommand } from './mcp-resources.ts';
import { cutTrees, parsePs, PS_ARGS, type TreeRoot } from './process-trees.ts';

export interface SourceDeps {
  /** Mozel's main process. */
  mainPid: number;
  /** Electron's own processes: what each is (app.getAppMetrics), and the renderers of Mozel's own pages. */
  electron: () => Array<{ pid: number; type: string; name: string }>;
  /** The renderers of the web tabs. */
  tabs: () => Array<{ pid: number; itemId: string }>;
  /** The conversations whose program runs now. */
  agents: () => Array<{ threadId: string; title: string; pid: number; itemId: string | null }>;
  /** The terminals' programs. */
  terminals: () => Array<{ title: string; pid: number; itemId: string | null }>;
  /**
   * The usage of the last `days` days as the hosts say it: tokens by hour and model (T3 Code's summary; no project),
   * or turns (the runs the hosts' lines named, by project and model; no tokens). `activity`: what was asked of a host,
   * for the Activity. Throws in the host's words when a host that is on cannot answer.
   */
  turns: (of: 'tokens' | 'turns', days: number) => Promise<{ records: Array<{ at: number; tokens: number; project: string; model: string }>; models?: Array<{ model: string; tokens: number }>; activity?: NonNullable<ReadOutcome['activity']> }>;
  /** How many agents are at work, waiting, in all: the hosts' conversations, as the right sidebar reads them. */
  agentCount: (what: 'at-work' | 'waiting' | 'all') => number;
  /** The plans' limits as the hosts last said them (and the programs' own logs where no host did). */
  usage: () => AgentUsage[];
  /** Which host a project's folder is on, by its origin. */
  hostOf: (folder: string) => Promise<'github' | 'gitlab' | 'other'>;
  /** The user's program, found on their path (null where it is not there, or a test said "none"). */
  program: (name: 'gh' | 'glab') => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
  /** One GET of an https address: no cookie, no credential, redirects looked at by hand; the body as text. */
  fetch: (url: string, headers: Record<string, string>) => Promise<{ status: number; text: string; etag: string | null; bytes: number }>;
  /** The to-dos and the agenda (main/agenda.ts): the Mac's Reminders and Calendar, or Mozel's own store. */
  agenda?: { todos: (source: Extract<Source, { kind: 'todos' }>) => Promise<Row[]>; agenda: (source: Extract<Source, { kind: 'calendar' }>) => Promise<Row[]> };
  /**
   * One ask of the AI the user chose for dashboard widgets, through its host (main/mozel-ai.ts): stock prices through the
   * AI. `by` says who answered. Absent: prices through the AI cannot be read in this build.
   */
  ask?: (ask: { title: string; prompt: string; shape: object; what: string; web?: boolean }) => Promise<{ answer: unknown; by: string }>;
  /** A test's fixtures (MOZEL_WIDGET_FIXTURES): the data of a `test` source by its name. Null outside the tests. */
  fixture?: ((name: string) => Promise<WidgetData>) | null;
  now?: () => number;
  /** Runs a program (tests give their own); the arguments are always Mozel's. */
  run?: (program: string, args: readonly string[], cwd: string, env: Record<string, string>) => Promise<{ code: number; stdout: string; stderr: string; ms: number }>;
  ps?: () => Promise<string>;
  nettop?: () => Promise<string>;
  wait?: (ms: number) => Promise<void>;
}

const UNITS: Record<string, Unit> = { memory: 'bytes', network: 'bytes/s', cpu: 'percent' };
const LOCKFILE_MAX = 8 * 1024 * 1024;
export const FEED_MAX = 4 * 1024 * 1024;
const ROBOTS_DAY = 86_400_000;

function runProgram(program: string, args: readonly string[], cwd: string, env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string; ms: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = execFile(program, [...args], { cwd, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0;
      resolve({ code, stdout, stderr, ms: Date.now() - started });
    });
    child.stdin?.end();
  });
}

/** The machine's processes, without the `ps` that tells them. */
function runPs(): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('ps', PS_ARGS, { encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error !== null && stdout === '') reject(new Error('The processes could not be read'));
      else resolve(child.pid === undefined ? stdout : stdout.replace(new RegExp(`^\\s*${child.pid}\\s.*\\n?`, 'm'), ''));
    });
  });
}

function runNettop(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/nettop', [...NETTOP_ARGS], { encoding: 'utf8', timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error !== null && stdout === '') reject(new Error('The network figures could not be read'));
      else resolve(stdout);
    });
  });
}

/** The last line a program said about what went wrong, short. */
function said(result: { stdout: string; stderr: string }, otherwise: string): string {
  const line = (result.stderr.trim() || result.stdout.trim()).split('\n').filter(Boolean).at(-1) ?? '';
  return line.replace(/\s+/g, ' ').slice(0, 160) || otherwise;
}

export function widgetReader(deps: SourceDeps): Reader {
  const now = deps.now ?? Date.now;
  const run = deps.run ?? runProgram;
  const ps = deps.ps ?? runPs;
  const nettop = deps.nettop ?? runNettop;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** A feed's last body, by its address: kept in memory only (an ETag's 304 needs it), never on disk. */
  const bodies = new Map<string, string>();

  /** Mozel's processes as groups: Mozel itself, Browsing (every tab), each agent, each terminal, what else Mozel started. */
  async function groups(network: boolean): Promise<ProcessGroup[]> {
    const electron = deps.electron();
    const roles = new Map(electron.map((one) => [one.pid, one.type] as [number, string]));
    const tabs = deps.tabs();
    const agents = deps.agents();
    const terminals = deps.terminals();
    const roots: TreeRoot[] = [
      ...agents.map((agent) => ({ id: `agent:${agent.threadId}`, kind: 'agent' as const, title: agent.title, roots: [{ pid: agent.pid, role: 'agent' }] })),
      ...terminals.map((terminal, i) => ({ id: `terminal:${i}`, kind: 'terminal' as const, title: terminal.title, roots: [{ pid: terminal.pid, role: 'shell' }] })),
      ...(tabs.length > 0 ? [{ id: 'tabs', kind: 'tabs' as const, title: 'Browsing', roots: tabs.map((tab) => ({ pid: tab.pid, role: 'Tab' })) }] : []),
    ];
    const { trees } = cutTrees(parsePs(await ps()), deps.mainPid, roots, roles);
    // Every page's traffic goes through Chromium's network service: for the network, it is Browsing's.
    const networkService = network ? electron.find((one) => one.type === 'Utility' && /network/i.test(one.name))?.pid : undefined;
    const out: ProcessGroup[] = [];
    for (const tree of trees) {
      const pids = tree.processes.map((process) => process.pid);
      const base = { pids, memory: tree.rssKB * 1024, cpu: tree.cpu };
      if (tree.kind === 'mozel') out.push({ key: 'mozel', label: 'Mozel itself', entity: { process: 'mozel' }, ...base, pids: pids.filter((pid) => pid !== networkService) });
      else if (tree.kind === 'tabs') out.push({ key: 'browsing', label: 'Browsing', note: `${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'}`, entity: { process: 'browsing' }, ...base, pids: networkService ? [...pids, networkService] : pids });
      else if (tree.kind === 'agent') {
        const agent = agents.find((one) => `agent:${one.threadId}` === tree.id);
        out.push({ key: tree.id, label: tree.title || 'An agent', entity: { agent: agent?.threadId ?? tree.id }, ...(agent?.itemId ? { tab: agent.itemId } : {}), ...base });
      } else if (tree.kind === 'terminal') {
        const terminal = terminals[Number(tree.id.slice('terminal:'.length))];
        out.push({ key: tree.id, label: tree.title || 'A terminal', entity: { process: 'terminal' }, ...(terminal?.itemId ? { tab: terminal.itemId } : {}), ...base });
      } else if (tree.kind === 'programs') out.push({ key: 'programs', label: 'Other programs', note: `${tree.count}`, entity: { process: 'programs' }, ...base });
    }
    // No tab yet: the network service is still Browsing's, if there is traffic.
    if (network && networkService && !out.some((group) => group.key === 'browsing')) out.push({ key: 'browsing', label: 'Browsing', note: '0 tabs', entity: { process: 'browsing' }, pids: [networkService], memory: 0, cpu: 0 });
    return out;
  }

  async function metrics(source: Extract<Source, { kind: 'mozel.metrics' }>, context: ReadContext): Promise<Read> {
    const network = source.measure.includes('network');
    const made = await groups(network);
    let net: Parameters<typeof metricRecords>[1];
    if (network) {
      if (process.platform !== 'darwin') throw new Error('The network figures are read on macOS only');
      // Two reads a second apart, unless the last read is recent: a rate needs two.
      const kept = context.memo['nettop'] as { at: number; rows: Array<[number, number, number]> } | undefined;
      let before = kept && now() - kept.at < 120_000 ? new Map(kept.rows.map(([pid, a, b]) => [pid, { in: a, out: b }])) : null;
      let beforeAt = kept?.at ?? 0;
      if (!before) {
        before = parseNettop(await nettop());
        beforeAt = now();
        await wait(1_000);
      }
      const current = parseNettop(await nettop());
      const at = now();
      context.memo['nettop'] = { at, rows: [...current].map(([pid, bytes]) => [pid, bytes.in, bytes.out]) };
      net = { before, now: current, seconds: Math.max(0.5, (at - beforeAt) / 1000) };
    }
    const rows = metricRecords(made, net);
    const measure = source.measure[0] ?? 'memory';
    const top = source.top ?? 12;
    return { rows: [...rows].sort((a, b) => Number(b[measure] ?? 0) - Number(a[measure] ?? 0)).slice(0, top), unit: UNITS[measure] ?? 'count' };
  }

  async function lockfiles(context: ReadContext): Promise<Read> {
    const rows: Row[] = [];
    for (const project of context.projects) {
      for (const name of ['package-lock.json', 'npm-shrinkwrap.json']) {
        const file = path.join(project.folder, name);
        // Only a plain file inside the project: never a link that leads elsewhere, never a secret's file, never a huge one.
        const facts = await lstat(file).catch(() => null);
        if (!facts || !facts.isFile() || facts.isSymbolicLink() || SECRET_FILES.test(file)) continue;
        if (facts.size > LOCKFILE_MAX) throw new Error(`${project.name}’s ${name} is larger than ${LOCKFILE_MAX / 1024 / 1024} MB`);
        try {
          rows.push(...packageRecords(project.name, lockfilePackages(JSON.parse(await readFile(file, 'utf8')))));
        } catch {
          throw new Error(`${project.name}’s ${name} could not be read`);
        }
        break;
      }
    }
    return { rows };
  }

  async function programRead(source: Extract<Source, { kind: 'program' }>, context: ReadContext): Promise<ReadOutcome> {
    const program = await deps.program(source.program);
    if (!program) throw new Error(source.program === 'gh' ? 'GitHub’s gh is not on this Mac: install it and sign in (gh auth login)' : 'GitLab’s glab is not on this Mac: install it and sign in (glab auth login)');
    const env = { ...(await deps.environment()), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GLAB_NO_PROMPT: '1', NO_COLOR: '1', CLICOLOR: '0' };
    const activity: NonNullable<ReadOutcome['activity']> = [];
    const call = async (args: string[], cwd: string, where: string): Promise<string> => {
      const result = await run(program, args, cwd, env);
      const ok = result.code === 0;
      activity.push({ kind: 'read', what: `${source.program} ${args.slice(0, 2).join(' ')}${where ? ` · ${where}` : ''}`, ms: result.ms, bytes: Buffer.byteLength(result.stdout), ok, note: ok ? '' : said(result, `${source.program} could not read it`) });
      if (!ok) throw Object.assign(new Error(said(result, `${source.program} could not read it`)), { activity });
      return result.stdout;
    };
    try {
      if (source.read === 'advisories') {
        const raw: unknown = JSON.parse(await call(ghAdvisoryArgs(source.with?.ecosystem ?? 'npm', source.with?.severity), context.projects[0]?.folder ?? process.cwd(), ''));
        let rows = advisoryRecords(advisoriesFrom(raw), source.with?.ecosystem ?? 'npm');
        if (source.with?.since) {
          const span = { '1h': 3_600_000, '24h': 86_400_000, '7d': 7 * 86_400_000, '14d': 14 * 86_400_000, '30d': 30 * 86_400_000 }[source.with.since];
          rows = rows.filter((row) => Date.parse(String(row['time'])) >= now() - span);
        }
        return { read: { rows }, activity };
      }
      const host = source.program === 'gh' ? 'github' : 'gitlab';
      const rows: Row[] = [];
      for (const project of context.projects) {
        if ((await deps.hostOf(project.folder)) !== host) continue;
        const stdout = await call(source.program === 'gh' ? ghPullArgs(source.with?.state ?? 'open', source.with?.limit ?? 30) : [...GLAB_MR_ARGS], project.folder, project.name);
        let raw: unknown;
        try {
          raw = JSON.parse(stdout);
        } catch {
          throw new Error(`What ${source.program} printed could not be read`);
        }
        rows.push(...(source.program === 'gh' ? ghPullRecords(raw, project.name) : glabMergeRecords(raw, project.name)));
      }
      return { read: { rows }, activity };
    } catch (error) {
      // The Activity says what was tried, also when it failed: carried with the error to the scheduler.
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { activity });
    }
  }

  /** The site's robots.txt first, once a day (kept in the read's memo): what it does not allow is not fetched. */
  async function robotsFirst(url: URL, context: ReadContext, activity: NonNullable<ReadOutcome['activity']>): Promise<void> {
    const robots = context.memo['robots'] as { at: number; allowed: boolean } | undefined;
    if (!robots || now() - robots.at > ROBOTS_DAY) {
      const started = now();
      let allowed: boolean;
      try {
        const answer = await deps.fetch(`${url.origin}/robots.txt`, {});
        activity.push({ kind: 'fetch', what: `${url.hostname}/robots.txt`, ms: now() - started, bytes: answer.bytes, ok: answer.status < 500, note: `${answer.status}` });
        if (answer.status >= 500) throw new Error(`${url.hostname}’s robots.txt could not be read (${answer.status}): nothing is fetched until it can`);
        allowed = answer.status >= 400 ? true : robotsAllows(answer.text, 'Mozel', `${url.pathname}${url.search}`);
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { activity });
      }
      context.memo['robots'] = { at: now(), allowed };
    }
    if ((context.memo['robots'] as { allowed: boolean }).allowed === false) throw Object.assign(new Error(`${url.hostname}’s robots.txt does not allow this address`), { activity });
  }

  async function web(source: Extract<Source, { kind: 'web' }>, context: ReadContext): Promise<ReadOutcome> {
    const url = new URL(source.url);
    const activity: NonNullable<ReadOutcome['activity']> = [];
    await robotsFirst(url, context, activity);
    const etag = typeof context.memo['etag'] === 'string' && bodies.has(source.url) ? context.memo['etag'] : null;
    const started = now();
    let text: string;
    try {
      const answer = await deps.fetch(source.url, etag ? { 'If-None-Match': etag } : {});
      const ok = answer.status === 200 || answer.status === 304;
      activity.push({ kind: 'fetch', what: url.hostname, ms: now() - started, bytes: answer.bytes, ok, note: answer.status === 304 ? '304 Not Modified' : `${answer.status}` });
      if (!ok) throw new Error(`${url.hostname} answered ${answer.status}`);
      if (answer.status === 304) text = bodies.get(source.url)!;
      else {
        if (answer.text.length > FEED_MAX) throw new Error(`${url.hostname} sent more than ${FEED_MAX / 1024 / 1024} MB`);
        text = answer.text;
        bodies.set(source.url, text);
        if (answer.etag) context.memo['etag'] = answer.etag;
        else delete context.memo['etag'];
      }
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { activity });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw Object.assign(new Error(`What ${url.hostname} sent is not JSON`), { activity });
    }
    const list = source.at !== undefined ? pointer(parsed, source.at) : parsed;
    const entries = Array.isArray(list) ? list.slice(0, 5_000) : list && typeof list === 'object' ? [list] : [];
    const rows: Row[] = entries.map((entry) => {
      const row: Row = {};
      if (source.fields) {
        for (const [name, at] of Object.entries(source.fields)) {
          const value = pointer(entry, at);
          if (typeof value === 'string') row[name] = value.slice(0, 400);
          else if (typeof value === 'number' || typeof value === 'boolean') row[name] = value;
        }
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        for (const [name, value] of Object.entries(entry as Record<string, unknown>).slice(0, 40)) if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') row[name] = typeof value === 'string' ? value.slice(0, 400) : value;
      }
      return row;
    });
    return { read: { rows }, activity };
  }

  /**
   * Stock prices: only from the AI the user chose for dashboard widgets, through its host (one helper run). Mozel asks
   * no quote service itself. Each read adds the prices to the symbols' histories, kept in the read's memo; the closes of
   * the period the widget shows are asked for in the same run only while a symbol's history does not hold it: a period
   * read once is switched to without asking again.
   */
  async function quotes(source: Extract<Source, { kind: 'quotes' }>, spec: WidgetSpec, context: ReadContext): Promise<ReadOutcome> {
    const activity: NonNullable<ReadOutcome['activity']> = [];
    let read: Quote[];
    if (!deps.ask) throw new Error('This build of Mozel cannot ask an AI for prices');
    const started = now();
    const period = spec.view.period ?? DEFAULT_PERIOD;
    const kept: Histories = {};
    const memo = context.memo['history'] && typeof context.memo['history'] === 'object' && !Array.isArray(context.memo['history']) ? (context.memo['history'] as Record<string, unknown>) : {};
    for (const symbol of source.symbols) kept[symbol] = keptHistory(memo[symbol], started);
    // A symbol the last read found no price for (a typo, a market the AI cannot reach) does not ask for history on its own.
    const unfound = Array.isArray(context.memo['unfound']) ? (context.memo['unfound'] as unknown[]) : [];
    const need = source.symbols.some((symbol) => !unfound.includes(symbol) && !covers(kept[symbol], period, started)) ? needOf(period, started) : null;
    const what = `prices of ${source.symbols.length} ${source.symbols.length === 1 ? 'symbol' : 'symbols'}${need ? ` and their ${PERIOD_SAYS[period]} closes` : ''}`;
    let by = 'Mozel’s own AI';
    try {
      const made = await deps.ask({ title: `Mozel asks: prices of ${source.symbols.join(', ').slice(0, 50)}`, prompt: quotesPrompt(source.symbols, need), shape: QUOTES_SHAPE, what: 'prices', web: true });
      by = made.by;
      read = parseAiQuotes(made.answer, source.symbols, now());
      // Not one price: said as a failure in the widget, not left as an empty ticker with no word of why.
      if (!read.some((quote) => quote.price !== null)) throw new Error(`${by} found no price for ${source.symbols.join(', ')}`);
      activity.push({ kind: 'model', what: `${by} · ${what}`, ms: now() - started, bytes: null, ok: true, note: '' });
    } catch (error) {
      const says = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200);
      activity.push({ kind: 'model', what: `${by} · ${what}`, ms: now() - started, bytes: null, ok: false, note: says.slice(0, 160) });
      throw Object.assign(new Error(says), { activity });
    }
    const { data, histories } = quoteSeries(read, kept, now(), period, need);
    context.memo['history'] = histories;
    context.memo['unfound'] = read.filter((quote) => quote.price === null).map((quote) => quote.symbol);
    // Drop the trails an older build kept: the histories replace them.
    delete context.memo['trails'];
    return { data, activity };
  }

  async function mcp(source: Extract<Source, { kind: 'mcp' }>): Promise<ReadOutcome> {
    const started = now();
    try {
      const server = await serverCommand(source.server);
      const { contents, bytes } = await readResource(server, source.resource, { environment: await deps.environment() });
      return { read: { rows: resourceRecords(contents) }, activity: [{ kind: 'read', what: `mcp ${source.server} · resources/read`, ms: now() - started, bytes, ok: true, note: '' }] };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw Object.assign(new Error(message), { activity: [{ kind: 'read' as const, what: `mcp ${source.server} · resources/read`, ms: now() - started, bytes: null, ok: false, note: message.slice(0, 160) }] });
    }
  }

  return async (source: Source, spec: WidgetSpec, context: ReadContext): Promise<ReadOutcome> => {
    switch (source.kind) {
      case 'mozel.metrics':
        return { read: await metrics(source, context) };
      case 'mozel.usage': {
        const days = { '24h': 1, '7d': 7, '14d': 14, '30d': 30 }[source.window];
        const of = source.of === 'cost' ? 'tokens' : source.of;
        const { records: turns, models, activity } = await deps.turns(of, days);
        const also = activity && activity.length > 0 ? { activity } : {};
        if (source.by[0] === 'day') return { read: { rows: usageByDay(turns, of, days, now()), unit: of === 'tokens' ? 'tokens' : 'count', vs: 'yesterday' }, ...also };
        // A record whose source names no project (T3's tokens) is in no project's bar; one that names no model (Orca's
        // daily totals) is in no model's bar, and a host's models of the whole span (Orca's breakdown) are added.
        const by = source.by[0] === 'model' ? 'model' : 'project';
        const rows = usageBy(turns.filter((turn) => turn[by] !== ''), of, by, now() - days * 86_400_000);
        if (by === 'model' && of === 'tokens') {
          for (const span of models ?? []) {
            const row = rows.find((one) => one['key'] === span.model);
            if (row) row['value'] = Number(row['value']) + span.tokens;
            else rows.push({ key: span.model, label: span.model, value: span.tokens });
          }
        }
        return { read: { rows, unit: of === 'tokens' ? 'tokens' : 'count' }, ...also };
      }
      case 'mozel.plan':
        return { read: { rows: planRecords(deps.usage(), source.program, now()), unit: 'percent' } };
      case 'mozel.agents':
        return { read: { rows: [{ value: deps.agentCount(source.count) }], unit: 'count' } };
      case 'local.files':
        return { read: await lockfiles(context) };
      case 'program':
        return programRead(source, context);
      case 'web':
        return web(source, context);
      case 'mcp':
        return mcp(source);
      case 'quotes':
        return quotes(source, spec, context);
      // Mozel's EventKit helper or its own store; a read macOS refuses throws AccessRefused, which the board shows.
      case 'todos':
        if (!deps.agenda) throw new Error('This build of Mozel does not read to-dos');
        return { read: { rows: await deps.agenda.todos(source) } };
      case 'calendar':
        if (!deps.agenda) throw new Error('This build of Mozel does not read calendars');
        return { read: { rows: await deps.agenda.agenda(source) } };
      // The user's own words and links: drawn from the spec; nothing is read from anywhere.
      case 'note': {
        // Paragraphs at the blank lines (at most a text's eight: the rest stay in the last), each line kept within.
        const parts = source.text.split(/\n\s*\n/).map((text) => text.replace(/\s+$/, '').replace(/^\n+/, '')).filter((text) => text.trim() !== '');
        const paragraphs = parts.length > LIMITS.paragraphs ? [...parts.slice(0, LIMITS.paragraphs - 1), parts.slice(LIMITS.paragraphs - 1).join('\n\n')] : parts;
        return { data: { shape: 'text', paragraphs: paragraphs.map((text) => ({ text, sources: [] })), sources: [], at: new Date(now()).toISOString() } };
      }
      case 'links':
        return { data: { shape: 'items', items: source.links.map((link, i) => ({ key: `l${i}`, title: link.title, subtitle: hostWords(link.url), link: link.url })), at: new Date(now()).toISOString() } };
      case 'test': {
        if (!deps.fixture) throw new Error('Test sources are read only in Mozel’s own tests');
        return { data: await deps.fixture(source.name) };
      }
      default:
        throw new Error(`Reading ${source.kind} is not in this version of Mozel yet`);
    }
  };
}
