// The language of a file, from its name (or, for a script without an extension, its first line), or of a fenced block
// from the word it carries: what colours the code (components/code-grammar.ts holds the grammar for every id here) and
// names it. Pure data.

interface LanguageSpec {
  id: string;
  name: string;
  /** Extensions, lower case, without the dot. */
  ext?: readonly string[];
  /** Whole file names, lower case ("dockerfile", ".zshrc"). */
  files?: readonly string[];
  /** Programs a first line that starts with "#!" may name. */
  run?: readonly string[];
}

const SPECS = [
  { id: 'text', name: 'Plain Text', ext: ['txt', 'text'] },
  { id: 'log', name: 'Log', ext: ['log'] },
  { id: 'javascript', name: 'JavaScript', ext: ['js', 'mjs', 'cjs'], run: ['node', 'deno', 'bun'] },
  { id: 'jsx', name: 'JavaScript JSX', ext: ['jsx'] },
  { id: 'typescript', name: 'TypeScript', ext: ['ts', 'mts', 'cts'] },
  { id: 'tsx', name: 'TypeScript JSX', ext: ['tsx'] },
  { id: 'json', name: 'JSON', ext: ['json', 'jsonc', 'json5', 'webmanifest', 'geojson', 'code-workspace', 'xcstrings'], files: ['.prettierrc', '.eslintrc', '.babelrc', '.swcrc', 'package.resolved'] },
  { id: 'markdown', name: 'Markdown', ext: ['md', 'markdown', 'mdx', 'mdown'] },
  { id: 'css', name: 'CSS', ext: ['css'] },
  { id: 'scss', name: 'SCSS', ext: ['scss'] },
  { id: 'less', name: 'Less', ext: ['less'] },
  { id: 'sass', name: 'Sass', ext: ['sass'] },
  { id: 'html', name: 'HTML', ext: ['html', 'htm', 'xhtml'] },
  { id: 'vue', name: 'Vue', ext: ['vue'] },
  { id: 'svelte', name: 'Svelte', ext: ['svelte'] },
  { id: 'xml', name: 'XML', ext: ['xml', 'svg', 'plist', 'xib', 'storyboard', 'xcscheme', 'xcworkspacedata', 'entitlements', 'xsd', 'xsl', 'xslt', 'rss', 'atom', 'csproj'] },
  { id: 'python', name: 'Python', ext: ['py', 'pyi', 'pyw'], run: ['python', 'python2', 'python3'] },
  { id: 'yaml', name: 'YAML', ext: ['yml', 'yaml'], files: ['.clang-format', 'podfile.lock'] },
  { id: 'swift', name: 'Swift', ext: ['swift'] },
  { id: 'rust', name: 'Rust', ext: ['rs'] },
  { id: 'go', name: 'Go', ext: ['go'] },
  { id: 'c', name: 'C', ext: ['c', 'h'] },
  { id: 'cpp', name: 'C++', ext: ['cc', 'cpp', 'cxx', 'hpp', 'hh', 'hxx', 'ino'] },
  { id: 'objc', name: 'Objective-C', ext: ['m'] },
  { id: 'objcpp', name: 'Objective-C++', ext: ['mm'] },
  { id: 'java', name: 'Java', ext: ['java'] },
  { id: 'kotlin', name: 'Kotlin', ext: ['kt', 'kts'] },
  { id: 'csharp', name: 'C#', ext: ['cs'] },
  { id: 'scala', name: 'Scala', ext: ['scala', 'sc'] },
  { id: 'dart', name: 'Dart', ext: ['dart'] },
  { id: 'groovy', name: 'Groovy', ext: ['groovy', 'gradle'], files: ['jenkinsfile'] },
  { id: 'shell', name: 'Shell', ext: ['sh', 'bash', 'zsh', 'ksh', 'command'], files: ['.zshrc', '.zshenv', '.zprofile', '.bashrc', '.bash_profile', '.profile', '.envrc'], run: ['sh', 'bash', 'zsh', 'dash', 'ksh'] },
  { id: 'ruby', name: 'Ruby', ext: ['rb', 'rake', 'gemspec', 'podspec'], files: ['gemfile', 'rakefile', 'podfile', 'fastfile', 'appfile', 'matchfile', 'brewfile'], run: ['ruby'] },
  { id: 'sql', name: 'SQL', ext: ['sql'] },
  { id: 'toml', name: 'TOML', ext: ['toml'], files: ['cargo.lock', 'pipfile', 'poetry.lock'] },
  { id: 'ini', name: 'INI', ext: ['ini', 'cfg', 'conf', 'properties', 'editorconfig'], files: ['.editorconfig', '.gitconfig', '.npmrc'] },
  { id: 'dockerfile', name: 'Dockerfile', ext: ['dockerfile'], files: ['dockerfile', 'containerfile'] },
  { id: 'makefile', name: 'Makefile', ext: ['mk', 'mak'], files: ['makefile', 'gnumakefile'] },
  { id: 'diff', name: 'Diff', ext: ['diff', 'patch'] },
  { id: 'lua', name: 'Lua', ext: ['lua'] },
  { id: 'perl', name: 'Perl', ext: ['pl', 'pm'], run: ['perl'] },
  { id: 'r', name: 'R', ext: ['r'], run: ['rscript'] },
  { id: 'powershell', name: 'PowerShell', ext: ['ps1', 'psm1', 'psd1'] },
  { id: 'haskell', name: 'Haskell', ext: ['hs'] },
  { id: 'clojure', name: 'Clojure', ext: ['clj', 'cljs', 'cljc', 'edn'] },
  { id: 'erlang', name: 'Erlang', ext: ['erl', 'hrl'] },
  { id: 'julia', name: 'Julia', ext: ['jl'] },
  { id: 'ocaml', name: 'OCaml', ext: ['ml', 'mli'] },
  { id: 'fsharp', name: 'F#', ext: ['fs', 'fsx', 'fsi'] },
  { id: 'elm', name: 'Elm', ext: ['elm'] },
  { id: 'cmake', name: 'CMake', ext: ['cmake'], files: ['cmakelists.txt'] },
  { id: 'nginx', name: 'Nginx', files: ['nginx.conf'] },
  { id: 'protobuf', name: 'Protocol Buffers', ext: ['proto'] },
  { id: 'latex', name: 'LaTeX', ext: ['tex', 'sty', 'cls'] },
] as const satisfies readonly LanguageSpec[];

export type LanguageId = (typeof SPECS)[number]['id'];
export interface Language extends LanguageSpec {
  id: LanguageId;
}

/** Every language, plain text first, then by name. */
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

/** The program a "#!" line runs: "#!/usr/bin/env -S node --flag" and "#!/bin/bash -e" give "node" and "bash". */
export function interpreterOf(firstLine: string): string | null {
  const match = /^#!\s*(\S+)((?:\s+\S+)*)/.exec(firstLine);
  if (!match) return null;
  const words = [match[1]!, ...match[2]!.trim().split(/\s+/).filter(Boolean)];
  let program = words[0]!;
  if (/(^|\/)env$/.test(program)) program = words.slice(1).find((word) => !word.startsWith('-') && !word.includes('=')) ?? '';
  const name = program.split('/').pop()!.toLowerCase();
  return name.replace(/(\d)\.\d+$/, '$1') || null;
}

/** The kind of file at `path`: by whole name, then extension, then the "#!" line. Unknown is plain text. */
export function languageOf(path: string, firstLine = ''): Language {
  const name = (path.split('/').pop() ?? path).toLowerCase();
  const whole = BY_FILE.get(name);
  if (whole) return whole;
  // "Dockerfile.dev", ".env.local": the kind comes first.
  if (/^(dockerfile|containerfile)\./.test(name)) return BY_ID.get('dockerfile')!;
  if (/^\.env(\.|$)/.test(name)) return BY_ID.get('ini')!;
  const dot = name.lastIndexOf('.');
  const byExt = dot > 0 ? BY_EXT.get(name.slice(dot + 1)) : undefined;
  if (byExt) return byExt;
  const program = interpreterOf(firstLine);
  return (program && BY_RUN.get(program)) || PLAIN_TEXT;
}

/** Other names for a kind of file, as a Markdown code fence may use them. */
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

/** The kind of file a word names: an id ("typescript"), an extension ("ts"), a name ("TypeScript"), or an alias. */
export function languageNamed(word: string): Language | null {
  const key = word.trim().toLowerCase();
  if (key === '') return null;
  const alias = ALIASES[key];
  if (alias) return BY_ID.get(alias)!;
  return BY_ID.get(key) ?? BY_EXT.get(key) ?? LANGUAGES.find((language) => language.name.toLowerCase() === key) ?? null;
}
