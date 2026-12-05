// Mozel's processes as trees: the rules without I/O. One `ps` of the whole machine is read (`PS_ARGS`), and from
// Mozel's own processes down it is cut into trees: Mozel itself (its main process, its own pages, the GPU and the
// utility processes), each conversation's agent with what it started (its MCP servers, its tools), each terminal's
// shell, the renderers of each group of tabs, and whatever else Mozel started. Each process belongs to one tree only:
// the most particular one that reaches it.
//
// Of a command line only the program's name is kept (`programName`): an argument may hold a token, and nothing of it is
// needed to say what is heavy.

/** The one `ps` a sample makes: every process, its parent and group, its resident memory (KB), its CPU (%), its command. */
export const PS_ARGS = ['-axww', '-o', 'pid=,ppid=,pgid=,rss=,%cpu=,command='];

/** One process as `ps` tells it, with the command reduced to a name. */
export interface PsRow {
  pid: number;
  ppid: number;
  pgid: number;
  rssKB: number;
  /** ps's own figure: the share of one core, as a decaying average over the last minute or so (macOS). */
  cpu: number;
  name: string;
}

/** Runtimes and shells whose own name says little: the script they run names the process. */
const RUNNERS = new Set(['node', 'nodejs', 'bun', 'deno', 'python', 'python3', 'ruby', 'perl', 'tsx', 'npx', 'uv', 'uvx']);
const NAME_MAX = 60;

const base = (file: string): string => file.replace(/\/+$/, '').split('/').pop() ?? file;

/**
 * What a process is called, from its command line: a macOS app's executable by its name (`Electron Helper
 * (Renderer)`), a runtime by the script it runs (`node mcp-server.mjs`), any other by its file's name (a login shell's
 * `-zsh` as `zsh`). Nothing else of the line.
 */
export function programName(command: string): string {
  // A process on its way out is shown in parentheses.
  const line = command.trim().replace(/^\((.*)\)$/, '$1');
  // A macOS app's executable is named as its bundle (`Electron Helper (GPU).app/Contents/MacOS/Electron Helper (GPU)`).
  const app = /([^/]+)\.app\/Contents\/MacOS\/(.*)$/.exec(line);
  if (app) return (app[2]!.startsWith(app[1]!) ? app[1]! : (app[2]!.split(' ')[0] ?? app[1]!)).slice(0, NAME_MAX);
  const helper = /\.framework\/Helpers\/([^/\s]+)/.exec(line);
  if (helper) return helper[1]!.slice(0, NAME_MAX);
  const words = line.split(/\s+/);
  const first = base(words[0] ?? '').replace(/^-/, '').replace(/:$/, '');
  if (RUNNERS.has(first) || /^python3\.\d+$/.test(first)) {
    const script = words.slice(1).find((word) => !word.startsWith('-'));
    if (script) return `${first} ${base(script)}`.slice(0, NAME_MAX);
  }
  return (first || '?').slice(0, NAME_MAX);
}

/** The rows of `ps -o pid=,ppid=,pgid=,rss=,%cpu=,command=`; a line that is not one is skipped. */
export function parsePs(stdout: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const cpu = Number(m[5]!.replace(',', '.'));
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), rssKB: Number(m[4]), cpu: Number.isFinite(cpu) ? cpu : 0, name: programName(m[6]!) });
  }
  return rows;
}

/** A process in a tree, depth-first, with how deep it stands under the tree's first process. */
export interface TreeProcess {
  pid: number;
  name: string;
  /** What Mozel knows it is (Electron's type, "agent", "shell"), when it knows. */
  role: string | null;
  depth: number;
  rssKB: number;
  cpu: number;
}

export type TreeKind = 'mozel' | 'agent' | 'terminal' | 'tabs' | 'tmux' | 'programs';

/** A tree to cut: its processes start at `roots` (each with what it is), and it takes what lies under them. */
export interface TreeRoot {
  id: string;
  kind: TreeKind;
  title: string;
  roots: Array<{ pid: number; role: string | null }>;
}

export interface CutTree {
  id: string;
  kind: TreeKind;
  title: string;
  /** Its processes depth-first, the first `TREE_ROWS_MAX` of them. */
  processes: TreeProcess[];
  /** How many it has (all of them). */
  count: number;
  /** Summed over all of them. */
  rssKB: number;
  cpu: number;
}

/** How many processes a tree lists at most (all are counted). */
export const TREE_ROWS_MAX = 40;

/**
 * Cuts the machine's processes into trees. `trees` are taken in order, the most particular first: a process already
 * taken by one is not taken again, and a tree's walk stops where another's begins. Then Mozel itself (the main
 * process and what lies under it that no tree took, as `mozel`), and last what Mozel started that is none of those
 * (`programs`). A root that is not running is skipped; a tree with no process is left out.
 */
export function cutTrees(rows: readonly PsRow[], main: number, trees: readonly TreeRoot[], roles: ReadonlyMap<number, string> = new Map()): { trees: CutTree[]; unknown: number } {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const children = new Map<number, PsRow[]>();
  for (const row of rows) {
    if (row.pid === row.ppid) continue;
    const list = children.get(row.ppid);
    if (list) list.push(row);
    else children.set(row.ppid, [row]);
  }
  const rooted = new Set<number>(trees.flatMap((tree) => tree.roots.map((root) => root.pid)));
  const taken = new Set<number>();
  const walk = (pid: number, role: string | null, depth: number, into: TreeProcess[], own: Set<number>): void => {
    const row = byPid.get(pid);
    if (!row || taken.has(pid)) return;
    taken.add(pid);
    own.add(pid);
    into.push({ pid, name: row.name, role: role ?? roles.get(pid) ?? null, depth, rssKB: row.rssKB, cpu: row.cpu });
    for (const child of children.get(pid) ?? []) {
      // Another tree begins here: it is that tree's.
      if (rooted.has(child.pid) && !own.has(child.pid)) continue;
      walk(child.pid, null, depth + 1, into, own);
    }
  };
  const made: CutTree[] = [];
  const close = (tree: Omit<CutTree, 'rssKB' | 'cpu' | 'count'>): void => {
    if (tree.processes.length === 0) return;
    made.push({ ...tree, count: tree.processes.length, rssKB: tree.processes.reduce((sum, p) => sum + p.rssKB, 0), cpu: Math.round(tree.processes.reduce((sum, p) => sum + p.cpu, 0) * 10) / 10 });
  };
  for (const tree of trees) {
    const processes: TreeProcess[] = [];
    const own = new Set<number>(tree.roots.map((root) => root.pid));
    for (const root of tree.roots) walk(root.pid, root.role, 0, processes, own);
    close({ id: tree.id, kind: tree.kind, title: tree.title, processes });
  }
  // Mozel itself: the main process and the Electron processes under it; then the rest of its children, as programs.
  const mozel: TreeProcess[] = [];
  const programs: TreeProcess[] = [];
  const mainRow = byPid.get(main);
  if (mainRow && !taken.has(main)) {
    taken.add(main);
    mozel.push({ pid: main, name: mainRow.name, role: roles.get(main) ?? 'main', depth: 0, rssKB: mainRow.rssKB, cpu: mainRow.cpu });
    for (const child of children.get(main) ?? []) {
      if (taken.has(child.pid)) continue;
      if (roles.has(child.pid)) walk(child.pid, null, 1, mozel, new Set());
      else walk(child.pid, null, 0, programs, new Set());
    }
  }
  close({ id: 'mozel', kind: 'mozel', title: 'Mozel', processes: mozel });
  close({ id: 'programs', kind: 'programs', title: 'Other programs Mozel started', processes: programs });
  // Ordered as they are shown: Mozel first, then the heaviest, and what is no tree of its own last.
  const place = (tree: CutTree): number => (tree.kind === 'mozel' ? 0 : tree.kind === 'programs' ? 2 : 1);
  made.sort((a, b) => place(a) - place(b) || b.rssKB - a.rssKB);
  for (const tree of made) tree.processes = tree.processes.slice(0, TREE_ROWS_MAX);
  return { trees: made, unknown: trees.filter((tree) => tree.roots.every((root) => !byPid.has(root.pid))).length };
}

/** The p-th percentile (0 to 100) of some numbers; 0 for none. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[at]!;
}
