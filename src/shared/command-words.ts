// What a shell command an agent ran does, in a few words.
// The conversation's row says "Search for “foo” in src" where it said `cd /long/path && grep -rn "foo" src | tail -20`;
// the command itself stays one press away, in the opened row. Pure: words in, words out; no shell is run.

/** A command line as words: quotes kept together (and taken off), operators as their own words. */
function lex(line: string): string[] {
  const out: string[] = [];
  let word = '';
  let quote: '"' | "'" | null = null;
  let had = false;
  const push = (): void => {
    if (had) out.push(word);
    word = '';
    had = false;
  };
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) word += line[++i];
      else word += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      had = true;
      continue;
    }
    if (ch === '\\' && i + 1 < line.length) {
      const next = line[++i]!;
      if (next !== '\n') {
        word += next;
        had = true;
      }
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      push();
      continue;
    }
    if (ch === '\n' || ch === ';') {
      push();
      out.push(';');
      continue;
    }
    // `2>&1`, `>&2` and `&>` are redirections, not operators: they stay in their word.
    if (ch === '&' && (word.endsWith('>') || (line[i + 1] === '>' && line[i - 1] !== '&'))) {
      word += ch;
      had = true;
      continue;
    }
    if (ch === '&' || ch === '|') {
      push();
      const two = line[i + 1] === ch;
      out.push(two ? ch + ch : ch);
      if (two) i += 1;
      continue;
    }
    word += ch;
    had = true;
  }
  push();
  return out;
}

/** A redirection word (`2>&1`, `>out.txt`, `2>/dev/null`), and whether its target is the next word (`> out.txt`). */
function redirection(word: string): 'self' | 'next' | null {
  if (/^\d*>{1,2}$/.test(word) || /^\d*<$/.test(word) || word === '&>' || word === '&>>') return 'next';
  if (/^(\d*>{1,2}|&>|\d*<)./.test(word)) return 'self';
  return null;
}

interface Simple {
  words: string[];
  /** A later stage of a pipeline (`… | tail -20`): what it does to the output before it says nothing of its own. */
  piped: boolean;
  /** The file its output is written to (`> out.txt`, `>> log`), not counting /dev/null and the other streams. */
  into: string | null;
}

/** The words of each simple command: split on `&&`, `||`, `;`, `&` and pipes, a pipeline's later stages marked. */
function commandsOf(line: string): Simple[] {
  const out: Simple[] = [];
  let words: string[] = [];
  let piped = false;
  let into: string | null = null;
  const end = (next: boolean): void => {
    if (words.length > 0) out.push({ words, piped, into });
    words = [];
    piped = next;
    into = null;
  };
  const target = (path: string | undefined, word: string): void => {
    if (path && /^\d*>{1,2}$|^&>$/.test(word) && path !== '/dev/null' && !/^&\d$/.test(path)) into = path;
  };
  const all = lex(line);
  for (let i = 0; i < all.length; i += 1) {
    const word = all[i]!;
    if (word === '&&' || word === '||' || word === ';' || word === '&') end(false);
    else if (word === '|') end(true);
    else if (word === '<<' || word === '<<-' || word === '<<<') i += 1;
    else if (word.startsWith('<<')) continue;
    else {
      const kind = redirection(word);
      if (kind === 'next') {
        target(all[i + 1], word);
        i += 1;
      } else if (kind === 'self') {
        const at = /^(\d*>{1,2}|&>)(.+)$/.exec(word);
        if (at) target(at[2], at[1]!);
      } else words.push(word);
    }
  }
  end(false);
  return out;
}

/** A here-document's lines are text, not commands: they go, up to the line that ends them. */
function withoutHereDocs(command: string): string {
  const lines = command.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    out.push(line);
    const doc = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line);
    if (!doc) continue;
    const end = doc[2]!;
    while (i + 1 < lines.length && lines[i + 1]!.trim() !== end) i += 1;
    i += 1;
  }
  return out.join('\n');
}

const WRAPPERS = new Set(['sudo', 'doas', 'command', 'exec', 'nohup', 'time', 'builtin', 'noglob', 'nice', 'caffeinate']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh']);

/** The program and its arguments, past `VAR=value`, `sudo` and the like, and `env`. */
function program(words: string[]): string[] {
  let at = 0;
  while (at < words.length) {
    const word = words[at]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || WRAPPERS.has(word)) at += 1;
    else if (word === 'env') {
      at += 1;
      while (at < words.length && (words[at]!.startsWith('-') || words[at]!.includes('='))) at += 1;
    } else if (word === 'timeout' || word === 'gtimeout') at += 2;
    else break;
  }
  return words.slice(at);
}

/** A path as it is read in a row: its last part, or its last two where the last is a common file name. */
function shown(path: string): string {
  const clean = path.replace(/\/+$/, '');
  if (clean === '' || clean === '.') return 'this folder';
  if (clean === '~') return 'the home folder';
  const parts = clean.split('/').filter(Boolean);
  const last = parts.at(-1) ?? clean;
  const generic = /^(index|main|mod|lib|app|package|README|Makefile|Cargo|__init__)(\.[a-z]+)*$/i.test(last);
  const name = generic && parts.length > 1 ? `${parts.at(-2)}/${last}` : last;
  return name.length > 48 ? `${name.slice(0, 47)}…` : name;
}

/** A pattern or a text, quoted and cut for a row. */
function quoted(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return `“${one.length > 40 ? `${one.slice(0, 39)}…` : one}”`;
}

/** The words that are not options; options listed in `valued` take the next word as their value. */
function operands(args: string[], valued: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  let rest = false;
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]!;
    if (rest) out.push(word);
    else if (word === '--') rest = true;
    else if (valued.has(word)) i += 1;
    else if (!word.startsWith('-') || word === '-') out.push(word);
  }
  return out;
}

/** "a.ts", "a.ts and b.ts", "3 files". */
function files(list: string[]): string {
  const names = list.filter((one) => one !== '-').map(shown);
  if (names.length === 0) return '';
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.length} files`;
}

const GREP_VALUED = new Set(['-e', '-f', '-m', '-A', '-B', '-C', '-g', '-t', '-T', '--glob', '--type', '--type-not', '--max-count', '--context', '--after-context', '--before-context', '--regexp', '--file', '--include', '--exclude', '--exclude-dir', '-M', '--max-columns', '-j', '--threads']);

function search(args: string[]): string {
  const given = args.findIndex((one) => one === '-e' || one === '--regexp');
  const inline = args.find((one) => one.startsWith('--regexp='));
  const rest = operands(args, GREP_VALUED);
  const pattern = given >= 0 ? args[given + 1] : inline ? inline.slice('--regexp='.length) : rest.shift();
  if (!pattern) return 'Search files';
  const where = files(rest);
  return `Search for ${quoted(pattern)}${where ? ` in ${where}` : ''}`;
}

function read(name: string, args: string[], piped: boolean): string | null {
  const valued = new Set(['-n', '-c', '--lines', '--bytes', '-s']);
  const what = files(operands(args, valued));
  if (!what && piped) return null;
  if (name === 'tail' && args.some((one) => one === '-f' || one === '-F' || one === '--follow')) return what ? `Follow ${what}` : 'Follow the output';
  if (!what) return name === 'tail' ? 'Keep the last lines' : name === 'head' ? 'Keep the first lines' : 'Read the output';
  if (name === 'head') return `Read the start of ${what}`;
  if (name === 'tail') return `Read the end of ${what}`;
  return `Read ${what}`;
}

function sed(args: string[]): string {
  const inPlace = args.some((one) => one === '-i' || one.startsWith('-i') || one === '--in-place');
  const scripts: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]!;
    if (word === '-e' || word === '--expression') scripts.push(args[++i] ?? '');
    else if (word === '-n' || word.startsWith('-')) continue;
    else rest.push(word);
  }
  if (scripts.length === 0 && rest.length > 0) scripts.push(rest.shift()!);
  const what = files(rest);
  if (inPlace) return what ? `Edit ${what}` : 'Edit text';
  const range = /^(\d+)(?:,(\d+|\$))?p$/.exec(scripts[0] ?? '');
  if (range && what) return `Read ${what} (lines ${range[1]}${range[2] ? `–${range[2] === '$' ? 'end' : range[2]}` : ''})`;
  return what ? `Read ${what}` : 'Change the text';
}

function find(args: string[]): string {
  const named = args.findIndex((one) => one === '-name' || one === '-iname' || one === '-path' || one === '-ipath');
  const where = args.findIndex((one) => one.startsWith('-') || one === '!' || one === '(');
  const roots = (where < 0 ? args : args.slice(0, where)).filter((one) => !one.startsWith('-'));
  const root = roots.length === 1 && roots[0] !== '.' ? ` in ${shown(roots[0]!)}` : '';
  if (named >= 0 && args[named + 1]) return `Find files named ${quoted(args[named + 1]!)}${root}`;
  return `Find files${root}`;
}

function fd(args: string[]): string {
  const rest = operands(args, new Set(['-e', '-t', '-E', '--extension', '--type', '--exclude', '-d', '--max-depth']));
  const ext = args.findIndex((one) => one === '-e' || one === '--extension');
  const root = rest[1] ? ` in ${shown(rest[1])}` : '';
  if (rest[0]) return `Find files named ${quoted(rest[0])}${root}`;
  if (ext >= 0 && args[ext + 1]) return `Find .${args[ext + 1]} files${root}`;
  return `Find files${root}`;
}

const GIT: Record<string, string> = {
  status: 'Check git status',
  diff: 'Look at the changes',
  log: 'Read the git history',
  show: 'Look at a commit',
  add: 'Stage changes',
  commit: 'Commit',
  push: 'Push',
  pull: 'Pull',
  fetch: 'Fetch',
  checkout: 'Switch branch',
  switch: 'Switch branch',
  branch: 'List branches',
  stash: 'Stash changes',
  merge: 'Merge',
  rebase: 'Rebase',
  'rev-parse': 'Read git refs',
  blame: 'Read who changed what',
  worktree: 'Manage worktrees',
  restore: 'Restore files',
  reset: 'Reset',
  remote: 'Read the remotes',
  'ls-files': 'List tracked files',
  tag: 'List tags',
  'cherry-pick': 'Cherry-pick',
  clone: 'Clone a repository',
  init: 'Make a repository',
  config: 'Read git settings',
};

function git(args: string[]): string {
  const valued = new Set(['-C', '-c', '--git-dir', '--work-tree']);
  let at = 0;
  while (at < args.length && args[at]!.startsWith('-')) at += valued.has(args[at]!) ? 2 : 1;
  const sub = args[at];
  if (!sub) return 'Run git';
  if (sub === 'grep') return search(args.slice(at + 1));
  if (sub === 'branch' && args.slice(at + 1).some((one) => !one.startsWith('-'))) return 'Make a branch';
  if (sub === 'diff' && args.slice(at + 1).includes('--stat')) return 'Count the changes';
  if (sub === 'add' || sub === 'restore' || sub === 'blame') {
    const what = files(operands(args.slice(at + 1), new Set(['-s', '--source', '-L'])));
    if (what && what !== 'this folder') return sub === 'add' ? `Stage ${what}` : sub === 'restore' ? `Restore ${what}` : `Read who changed ${what}`;
  }
  return GIT[sub] ?? `Run git ${sub}`;
}

const SCRIPT: Record<string, string> = {
  test: 'Run the tests',
  build: 'Build',
  lint: 'Lint',
  typecheck: 'Type-check',
  'type-check': 'Type-check',
  tsc: 'Type-check',
  dev: 'Start the dev server',
  start: 'Start the app',
  format: 'Format',
  e2e: 'Run the end-to-end tests',
  check: 'Check',
};

function packages(name: string, args: string[]): string {
  const rest = operands(args, new Set(['--prefix', '-C', '--filter', '-w', '--workspace']));
  const sub = rest[0];
  if (!sub) return `Run ${name}`;
  if (sub === 'test' || sub === 't') return 'Run the tests';
  if (sub === 'install' || sub === 'i' || sub === 'add' || sub === 'ci') return rest.length > 1 && sub !== 'ci' ? `Install ${rest.slice(1).join(', ')}` : 'Install the packages';
  if (sub === 'run' || sub === 'run-script') return rest[1] ? (SCRIPT[rest[1]] ?? (rest[1].startsWith('test') ? 'Run the tests' : `Run ${rest[1]}`)) : `Run ${name}`;
  if (sub === 'exec' || sub === 'x' || sub === 'dlx') return rest[1] ? tool(rest[1], []) : `Run ${name}`;
  if (name !== 'npm' && SCRIPT[sub]) return SCRIPT[sub];
  return `Run ${name} ${sub}`;
}

function tool(name: string, args: string[]): string {
  if (/^(jest|vitest|pytest|mocha|ava|tap)$/.test(name)) return 'Run the tests';
  if (name === 'playwright') return args[0] === 'test' ? 'Run the end-to-end tests' : 'Run Playwright';
  if (name === 'tsc') return 'Type-check';
  if (name === 'eslint' || name === 'biome' || name === 'ruff') return 'Lint';
  if (name === 'prettier') return 'Format';
  return `Run ${name}`;
}

function interpreter(name: string, args: string[]): string {
  const lang = /^python/.test(name) ? 'Python' : name === 'node' || name === 'bun' || name === 'deno' || name === 'tsx' ? 'a script' : name;
  if (args.some((one) => one === '-c' || one === '-e' || one === '--eval' || one === '-p' || one === '--print')) return lang === 'Python' ? 'Run some Python' : 'Run a snippet';
  const module = args.indexOf('-m');
  if (module >= 0 && args[module + 1]) return tool(args[module + 1]!, args.slice(module + 2));
  if (args[0] === 'test' && (name === 'node' || name === 'bun' || name === 'deno')) return 'Run the tests';
  if (args.includes('--test')) return 'Run the tests';
  const file = operands(args, new Set(['--import', '--require', '-r', '--loader']))[0];
  if (!file || file === '-') return lang === 'Python' ? 'Run some Python' : 'Run a snippet';
  return `Run ${shown(file)}`;
}

function host(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(/^[a-z]+:\/\//i.test(url) ? url : `http://${url}`).host;
  } catch {
    return '';
  }
}

/** One simple command in words, or null for what only sets up the next (cd, export, set, true). */
function simple(all: string[], piped: boolean): string | null {
  const words = program(all);
  const head = words[0];
  if (!head) return null;
  const name = head.split('/').at(-1) ?? head;
  const args = words.slice(1);
  // A shell asked to run a line (`zsh -lc '…'`): the line itself.
  if (SHELLS.has(name)) {
    const at = args.findIndex((one) => /^-[a-z]*c[a-z]*$/.test(one));
    if (at >= 0 && args[at + 1]) return commandWords(args[at + 1]!) || null;
    const file = operands(args)[0];
    return file ? `Run ${shown(file)}` : null;
  }
  switch (name) {
    case 'cd':
    case 'pushd':
    case 'popd':
    case 'export':
    case 'set':
    case 'setopt':
    case 'unset':
    case 'source':
    case '.':
    case 'true':
    case ':':
    case 'shopt':
    case 'trap':
    case 'ulimit':
    case 'umask':
    case 'alias':
      return null;
    case 'grep':
    case 'egrep':
    case 'fgrep':
    case 'rg':
    case 'ag':
    case 'ack':
    case 'ugrep':
      return search(args);
    case 'cat':
    case 'bat':
    case 'less':
    case 'more':
    case 'head':
    case 'tail':
    case 'nl':
      return read(name, args, piped);
    case 'sed':
    case 'gsed':
      return sed(args);
    case 'awk':
    case 'gawk': {
      const what = files(operands(args, new Set(['-F', '-v', '-f'])).slice(1));
      return what ? `Read ${what}` : 'Pick out text';
    }
    case 'wc': {
      const what = files(operands(args));
      return what ? `Count the lines of ${what}` : 'Count lines';
    }
    case 'ls':
    case 'eza':
    case 'exa':
    case 'tree':
    case 'lsd': {
      const what = files(operands(args, new Set(['-I', '-L', '--ignore'])));
      return `List ${what || 'this folder'}`;
    }
    case 'find':
      return find(args);
    case 'fd':
    case 'fdfind':
      return fd(args);
    case 'git':
      return git(args);
    case 'gh': {
      const [what, verb] = operands(args, new Set(['-R', '--repo']));
      if (what === 'pr') return verb === 'create' ? 'Open a pull request' : verb === 'checks' ? 'Read the checks' : verb === 'list' ? 'List pull requests' : 'Look at a pull request';
      if (what === 'issue') return verb === 'create' ? 'Open an issue' : verb === 'list' ? 'List issues' : 'Look at an issue';
      if (what === 'run') return 'Look at a workflow run';
      if (what === 'api') return 'Ask GitHub';
      return 'Run gh';
    }
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun':
      if (name === 'bun' && args[0] && !['run', 'test', 'install', 'add', 'x', 'i'].includes(args[0]) && /\.[cm]?[jt]sx?$/.test(args[0])) return interpreter(name, args);
      return packages(name, args);
    case 'npx':
    case 'pnpx':
    case 'bunx': {
      const rest = operands(args, new Set(['-p', '--package']));
      return rest[0] ? tool(rest[0], rest.slice(1)) : `Run ${name}`;
    }
    case 'node':
    case 'python':
    case 'python3':
    case 'deno':
    case 'tsx':
    case 'ts-node':
    case 'ruby':
    case 'perl':
      return interpreter(name, args);
    case 'jest':
    case 'vitest':
    case 'pytest':
    case 'mocha':
    case 'tsc':
    case 'eslint':
    case 'prettier':
    case 'playwright':
    case 'biome':
    case 'ruff':
      return tool(name, args);
    case 'cargo':
    case 'go':
    case 'swift':
    case 'dotnet': {
      const sub = args.find((one) => !one.startsWith('-'));
      if (sub === 'test') return 'Run the tests';
      if (sub === 'build') return 'Build';
      if (sub === 'run') return 'Run the program';
      if (sub === 'fmt') return 'Format';
      if (sub === 'clippy' || sub === 'vet') return 'Lint';
      return sub ? `Run ${name} ${sub}` : `Run ${name}`;
    }
    case 'xcodebuild':
      return args.includes('test') ? 'Run the tests' : 'Build with Xcode';
    case 'make':
    case 'just': {
      const target = operands(args, new Set(['-C', '-f', '-j']))[0];
      return target ? `Make ${target}` : 'Make';
    }
    case 'mkdir':
      return `Make the folder ${files(operands(args, new Set(['-m'])))}`.trim();
    case 'touch':
      return `Create ${files(operands(args))}`.trim();
    case 'mv':
      return `Move ${files(operands(args).slice(0, -1))}`.trim();
    case 'cp':
      return `Copy ${files(operands(args).slice(0, -1))}`.trim();
    case 'rm':
    case 'rmdir':
    case 'trash':
      return `Remove ${files(operands(args))}`.trim();
    case 'chmod':
    case 'chown':
      return `Change the permissions of ${files(operands(args).slice(1))}`.trim();
    case 'ln':
      return `Link ${files(operands(args).slice(0, 1))}`.trim();
    case 'curl':
    case 'wget':
    case 'http':
    case 'xh': {
      const url = operands(args, new Set(['-X', '-H', '-d', '-o', '-u', '-A', '-e', '--data', '--header', '--request', '--output', '-w', '--max-time', '-m', '-O', '--connect-timeout']))[0];
      const at = host(url);
      return at ? `Fetch ${at}` : 'Fetch a page';
    }
    case 'echo':
    case 'printf':
      return piped ? null : 'Print text';
    case 'sleep':
      return args[0] ? `Wait ${args[0]}${/^\d+(\.\d+)?$/.test(args[0]) ? ' s' : ''}` : 'Wait';
    case 'open':
      return `Open ${files(operands(args, new Set(['-a', '-b'])))}`.trim();
    case 'kill':
    case 'pkill':
    case 'killall':
      return 'Stop a process';
    case 'ps':
    case 'pgrep':
    case 'top':
      return 'List the processes';
    case 'lsof':
      return 'List what is open';
    case 'which':
    case 'whereis':
    case 'type':
      return args[0] ? `Locate ${args.filter((one) => !one.startsWith('-')).join(', ')}` : 'Locate a program';
    case 'pwd':
      return 'Show the current folder';
    case 'date':
      return 'Read the date';
    case 'jq':
    case 'yq': {
      const what = files(operands(args, new Set(['--arg', '--argjson'])).slice(1));
      return what ? `Read ${what}` : piped ? null : 'Read JSON';
    }
    case 'diff':
    case 'cmp':
      return `Compare ${files(operands(args))}`.trim();
    case 'tar':
    case 'unzip':
    case 'zip':
    case 'gzip':
    case 'gunzip':
      return name === 'zip' || (name === 'tar' && args.some((one) => /^-?[a-z]*c/.test(one))) ? 'Pack files' : 'Unpack files';
    case 'docker':
    case 'podman':
    case 'kubectl': {
      const sub = args.find((one) => !one.startsWith('-'));
      return sub ? `Run ${name} ${sub}` : `Run ${name}`;
    }
    case 'xargs': {
      const rest = operands(args, new Set(['-I', '-n', '-P', '-L', '-d']));
      return rest[0] ? simple(rest, piped) : null;
    }
    case 'sort':
    case 'uniq':
    case 'cut':
    case 'tr':
    case 'tee':
    case 'column':
    case 'fold':
    case 'rev':
    case 'fmt':
      return piped ? null : `Run ${name}`;
    case 'for':
    case 'while':
    case 'until':
    case 'if':
      return 'Run a loop';
    default:
      if (/^(do|done|then|fi|else|elif|esac|in|\{|\}|\(|\))$/.test(name)) return null;
      return `Run ${name.length > 30 ? `${name.slice(0, 29)}…` : name}`;
  }
}

/**
 * A command line in a few words: what each command that does something does ("Search for “foo” in src"; two joined by
 * "then", more counted). What only sets up (cd, export) is left out, a pipeline's later stages (`| tail -20`, `| sort`)
 * say nothing of their own, and a here-document is text. '' for an empty line.
 */
export function commandWords(command: string): string {
  const parts = commandsOf(withoutHereDocs(command));
  const said: string[] = [];
  for (const { words, piped, into } of parts) {
    let one = simple(words, piped);
    // What only prints, written into a file (`cat <<EOF > a.txt`, `echo x >> log`), writes that file.
    if (into && (one === 'Print text' || one === 'Read the output' || (one === null && !piped && words[0] !== 'cd'))) one = `Write ${shown(into)}`;
    if (one && said.at(-1) !== one) said.push(one);
  }
  if (said.length === 0) {
    // Only setup: say the first of it (a lone `cd src` says where it went).
    const first = parts[0];
    if (!first) return '';
    const words = program(first.words);
    if (words[0] === 'cd') return words[1] ? `Go to ${shown(words[1])}` : 'Go home';
    return words[0] ? `Run ${words[0]}` : '';
  }
  // Printing a line around real work (`echo ---`) says nothing beside it.
  const real = said.length > 1 ? said.filter((one) => one !== 'Print text') : said;
  if (real.length === 1) return real[0]!;
  // Two things: both, the second after "then"; more: the first two and how many more.
  const second = lower(real[1]!);
  return real.length === 2 ? `${real[0]}, then ${second}` : `${real[0]}, then ${second} and ${real.length - 2} more`;
}

/** A phrase's first letter in lower case, where it is a verb of this file's (not a name: "Python", "GitHub"). */
function lower(phrase: string): string {
  return /^(Python|GitHub|Playwright|Xcode)\b/.test(phrase) ? phrase : phrase.charAt(0).toLowerCase() + phrase.slice(1);
}
