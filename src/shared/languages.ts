// What kind of file an editor shows, told from its name (and, for a script without an
// extension, from its first line), and what follows from the kind: how it is coloured
// (components/editor-lang.ts holds the grammar for every id here), how it is usually indented,
// whether its lines wrap, and how the names in it are found. Pure data.

/** How the names of functions, types and sections are found in a kind of file (shared/symbols.ts). */
export type SymbolFamily = 'script' | 'python' | 'swift' | 'rust' | 'go' | 'clike' | 'ruby' | 'shell' | 'sql' | 'markdown' | 'css' | 'json' | 'yaml' | 'sections' | 'docker' | 'make' | 'lua' | 'perl' | 'r' | 'markup';

interface LanguageSpec {
  id: string;
  name: string;
  /** Extensions, lower case, without the dot. */
  ext?: readonly string[];
  /** Whole file names, lower case ("dockerfile", ".zshrc"). */
  files?: readonly string[];
  /** Programs a first line that starts with "#!" may name. */
  run?: readonly string[];
  /** How it is usually indented: so many spaces, or with tabs. Absent: two spaces (EDITOR_FIXED.tabSize). */
  indent?: number | 'tab';
  /** Written language rather than code: long lines wrap, and the status bar counts words. */
  prose?: boolean;
  /** Blocks end where the indentation does (Python, YAML). */
  offside?: boolean;
  symbols?: SymbolFamily;
}

const SPECS = [
  { id: 'text', name: 'Plain Text', ext: ['txt', 'text'], prose: true },
  { id: 'log', name: 'Log', ext: ['log'] },
  { id: 'javascript', name: 'JavaScript', ext: ['js', 'mjs', 'cjs'], run: ['node', 'deno', 'bun'], symbols: 'script' },
  { id: 'jsx', name: 'JavaScript JSX', ext: ['jsx'], symbols: 'script' },
  { id: 'typescript', name: 'TypeScript', ext: ['ts', 'mts', 'cts'], symbols: 'script' },
  { id: 'tsx', name: 'TypeScript JSX', ext: ['tsx'], symbols: 'script' },
  { id: 'json', name: 'JSON', ext: ['json', 'jsonc', 'json5', 'webmanifest', 'geojson', 'code-workspace', 'xcstrings'], files: ['.prettierrc', '.eslintrc', '.babelrc', '.swcrc', 'package.resolved'], symbols: 'json' },
  { id: 'markdown', name: 'Markdown', ext: ['md', 'markdown', 'mdx', 'mdown'], prose: true, symbols: 'markdown' },
  { id: 'css', name: 'CSS', ext: ['css'], symbols: 'css' },
  { id: 'scss', name: 'SCSS', ext: ['scss'], symbols: 'css' },
  { id: 'less', name: 'Less', ext: ['less'], symbols: 'css' },
  { id: 'sass', name: 'Sass', ext: ['sass'], indent: 2, offside: true },
  { id: 'html', name: 'HTML', ext: ['html', 'htm', 'xhtml'], symbols: 'markup' },
  { id: 'vue', name: 'Vue', ext: ['vue'], symbols: 'markup' },
  { id: 'svelte', name: 'Svelte', ext: ['svelte'], symbols: 'markup' },
  { id: 'xml', name: 'XML', ext: ['xml', 'svg', 'plist', 'xib', 'storyboard', 'xcscheme', 'xcworkspacedata', 'entitlements', 'xsd', 'xsl', 'xslt', 'rss', 'atom', 'csproj'], symbols: 'markup' },
  { id: 'python', name: 'Python', ext: ['py', 'pyi', 'pyw'], run: ['python', 'python2', 'python3'], indent: 4, offside: true, symbols: 'python' },
  { id: 'yaml', name: 'YAML', ext: ['yml', 'yaml'], files: ['.clang-format', 'podfile.lock'], indent: 2, offside: true, symbols: 'yaml' },
  { id: 'swift', name: 'Swift', ext: ['swift'], indent: 4, symbols: 'swift' },
  { id: 'rust', name: 'Rust', ext: ['rs'], indent: 4, symbols: 'rust' },
  { id: 'go', name: 'Go', ext: ['go'], indent: 'tab', symbols: 'go' },
  { id: 'c', name: 'C', ext: ['c', 'h'], indent: 4, symbols: 'clike' },
  { id: 'cpp', name: 'C++', ext: ['cc', 'cpp', 'cxx', 'hpp', 'hh', 'hxx', 'ino'], indent: 4, symbols: 'clike' },
  { id: 'objc', name: 'Objective-C', ext: ['m'], indent: 4, symbols: 'clike' },
  { id: 'objcpp', name: 'Objective-C++', ext: ['mm'], indent: 4, symbols: 'clike' },
  { id: 'java', name: 'Java', ext: ['java'], indent: 4, symbols: 'clike' },
  { id: 'kotlin', name: 'Kotlin', ext: ['kt', 'kts'], indent: 4, symbols: 'clike' },
  { id: 'csharp', name: 'C#', ext: ['cs'], indent: 4, symbols: 'clike' },
  { id: 'scala', name: 'Scala', ext: ['scala', 'sc'], indent: 2, symbols: 'clike' },
  { id: 'dart', name: 'Dart', ext: ['dart'], indent: 2, symbols: 'clike' },
  { id: 'groovy', name: 'Groovy', ext: ['groovy', 'gradle'], files: ['jenkinsfile'], indent: 4, symbols: 'clike' },
  { id: 'shell', name: 'Shell', ext: ['sh', 'bash', 'zsh', 'ksh', 'command'], files: ['.zshrc', '.zshenv', '.zprofile', '.bashrc', '.bash_profile', '.profile', '.envrc'], run: ['sh', 'bash', 'zsh', 'dash', 'ksh'], symbols: 'shell' },
  { id: 'ruby', name: 'Ruby', ext: ['rb', 'rake', 'gemspec', 'podspec'], files: ['gemfile', 'rakefile', 'podfile', 'fastfile', 'appfile', 'matchfile', 'brewfile'], run: ['ruby'], indent: 2, symbols: 'ruby' },
  { id: 'sql', name: 'SQL', ext: ['sql'], symbols: 'sql' },
  { id: 'toml', name: 'TOML', ext: ['toml'], files: ['cargo.lock', 'pipfile', 'poetry.lock'], symbols: 'sections' },
  { id: 'ini', name: 'INI', ext: ['ini', 'cfg', 'conf', 'properties', 'editorconfig'], files: ['.editorconfig', '.gitconfig', '.npmrc'], symbols: 'sections' },
  { id: 'dockerfile', name: 'Dockerfile', ext: ['dockerfile'], files: ['dockerfile', 'containerfile'], symbols: 'docker' },
  { id: 'makefile', name: 'Makefile', ext: ['mk', 'mak'], files: ['makefile', 'gnumakefile'], indent: 'tab', symbols: 'make' },
  { id: 'diff', name: 'Diff', ext: ['diff', 'patch'] },
  { id: 'lua', name: 'Lua', ext: ['lua'], symbols: 'lua' },
  { id: 'perl', name: 'Perl', ext: ['pl', 'pm'], run: ['perl'], indent: 4, symbols: 'perl' },
  { id: 'r', name: 'R', ext: ['r'], run: ['rscript'], indent: 2, symbols: 'r' },
  { id: 'powershell', name: 'PowerShell', ext: ['ps1', 'psm1', 'psd1'], indent: 4 },
  { id: 'haskell', name: 'Haskell', ext: ['hs'], indent: 2, offside: true },
  { id: 'clojure', name: 'Clojure', ext: ['clj', 'cljs', 'cljc', 'edn'], indent: 2 },
  { id: 'erlang', name: 'Erlang', ext: ['erl', 'hrl'], indent: 4 },
  { id: 'julia', name: 'Julia', ext: ['jl'], indent: 4 },
  { id: 'ocaml', name: 'OCaml', ext: ['ml', 'mli'], indent: 2 },
  { id: 'fsharp', name: 'F#', ext: ['fs', 'fsx', 'fsi'], indent: 4, offside: true },
  { id: 'elm', name: 'Elm', ext: ['elm'], indent: 4, offside: true },
  { id: 'cmake', name: 'CMake', ext: ['cmake'], files: ['cmakelists.txt'] },
  { id: 'nginx', name: 'Nginx', files: ['nginx.conf'] },
  { id: 'protobuf', name: 'Protocol Buffers', ext: ['proto'], indent: 2, symbols: 'clike' },
  { id: 'latex', name: 'LaTeX', ext: ['tex', 'sty', 'cls'], prose: true },
] as const satisfies readonly LanguageSpec[];

export type LanguageId = (typeof SPECS)[number]['id'];
export interface Language extends LanguageSpec {
  id: LanguageId;
}

/** Every kind of file the editor knows, plain text first, then by name. */
export const LANGUAGES: readonly Language[] = [SPECS[0], ...[...SPECS.slice(1)].sort((a, b) => a.name.localeCompare(b.name))];

const BY_ID = new Map<string, Language>(LANGUAGES.map((language) => [language.id, language]));
const BY_EXT = new Map<string, Language>();
const BY_FILE = new Map<string, Language>();
const BY_RUN = new Map<string, Language>();
for (const language of SPECS as readonly Language[]) {
  for (const ext of language.ext ?? []) BY_EXT.set(ext, language);
  for (const file of language.files ?? []) BY_FILE.set(file, language);
  for (const program of language.run ?? []) BY_RUN.set(program, language);
}

export const PLAIN_TEXT: Language = BY_ID.get('text')!;

export function languageById(id: string | null | undefined): Language | null {
  return (id && BY_ID.get(id)) || null;
}

/** The program a "#!" line runs: "#!/usr/bin/env -S node --flag" and "#!/bin/bash -e" give "node" and "bash". */
export function interpreterOf(firstLine: string): string | null {
  const match = /^#!\s*(\S+)((?:\s+\S+)*)/.exec(firstLine);
  if (!match) return null;
  const words = [match[1]!, ...match[2]!.trim().split(/\s+/).filter(Boolean)];
  let program = words[0]!;
  if (/(^|\/)env$/.test(program)) program = words.slice(1).find((word) => !word.startsWith('-') && !word.includes('=')) ?? '';
  const name = program.split('/').pop()!.toLowerCase();
  // "python3.12" is python3.
  return name.replace(/(\d)\.\d+$/, '$1') || null;
}

/**
 * The kind of file at `path`: by its whole name, then by its extension, then by what its first
 * line says runs it. What is not known is plain text.
 */
export function languageOf(path: string, firstLine = ''): Language {
  const name = (path.split('/').pop() ?? path).toLowerCase();
  const whole = BY_FILE.get(name);
  if (whole) return whole;
  // "Dockerfile.dev", ".env.local": the kind is in front.
  if (/^(dockerfile|containerfile)\./.test(name)) return BY_ID.get('dockerfile')!;
  if (/^\.env(\.|$)/.test(name)) return BY_ID.get('ini')!;
  const dot = name.lastIndexOf('.');
  const byExt = dot > 0 ? BY_EXT.get(name.slice(dot + 1)) : undefined;
  if (byExt) return byExt;
  const program = interpreterOf(firstLine);
  return (program && BY_RUN.get(program)) || PLAIN_TEXT;
}

/** Other words for a kind of file, as a fenced block of Markdown may name it. */
const ALIASES: Record<string, LanguageId> = {
  'c++': 'cpp',
  'c#': 'csharp',
  'f#': 'fsharp',
  'objective-c': 'objc',
  golang: 'go',
  docker: 'dockerfile',
  make: 'makefile',
  console: 'shell',
  shellscript: 'shell',
  node: 'javascript',
  plaintext: 'text',
  tex: 'latex',
  proto: 'protobuf',
  patch: 'diff',
};

/** The kind of file a word names: an id ("typescript"), an extension ("ts"), a name ("TypeScript"), or another word for it. */
export function languageNamed(word: string): Language | null {
  const key = word.trim().toLowerCase();
  if (key === '') return null;
  const alias = ALIASES[key];
  if (alias) return BY_ID.get(alias)!;
  return BY_ID.get(key) ?? BY_EXT.get(key) ?? LANGUAGES.find((language) => language.name.toLowerCase() === key) ?? null;
}
