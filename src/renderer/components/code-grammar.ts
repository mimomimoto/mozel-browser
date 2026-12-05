// The grammar of every file type Mozel colours (shared/languages.ts lists them), for the review's diff
// (components/diff-colours.ts): JavaScript and TypeScript, JSON, Markdown, CSS, HTML, Python and YAML are parsed
// whole; the others are tokenized line by line, which is enough for colours. Only highlighting is needed here: no
// folding, completion or linting.

import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { yaml } from '@codemirror/lang-yaml';
import { LanguageSupport, StreamLanguage, type StreamParser } from '@codemirror/language';
import { c, cpp, csharp, dart, java, kotlin, objectiveC, objectiveCpp, scala } from '@codemirror/legacy-modes/mode/clike';
import { clojure } from '@codemirror/legacy-modes/mode/clojure';
import { cmake } from '@codemirror/legacy-modes/mode/cmake';
import { less, sCSS } from '@codemirror/legacy-modes/mode/css';
import { diff } from '@codemirror/legacy-modes/mode/diff';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { elm } from '@codemirror/legacy-modes/mode/elm';
import { erlang } from '@codemirror/legacy-modes/mode/erlang';
import { go } from '@codemirror/legacy-modes/mode/go';
import { groovy } from '@codemirror/legacy-modes/mode/groovy';
import { haskell } from '@codemirror/legacy-modes/mode/haskell';
import { julia } from '@codemirror/legacy-modes/mode/julia';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { fSharp, oCaml } from '@codemirror/legacy-modes/mode/mllike';
import { nginx } from '@codemirror/legacy-modes/mode/nginx';
import { perl } from '@codemirror/legacy-modes/mode/perl';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { protobuf } from '@codemirror/legacy-modes/mode/protobuf';
import { r } from '@codemirror/legacy-modes/mode/r';
import { ruby } from '@codemirror/legacy-modes/mode/ruby';
import { rust } from '@codemirror/legacy-modes/mode/rust';
import { sass } from '@codemirror/legacy-modes/mode/sass';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { standardSQL } from '@codemirror/legacy-modes/mode/sql';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { swift } from '@codemirror/legacy-modes/mode/swift';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { xml } from '@codemirror/legacy-modes/mode/xml';
import { languageNamed, type Language, type LanguageId } from '../../shared/languages.ts';

/** A language tokenized by a stream parser: its grammar alone. */
function stream<State>(parser: StreamParser<State>): LanguageSupport {
  return new LanguageSupport(StreamLanguage.define(parser));
}

const MAKERS: Record<LanguageId, (() => LanguageSupport) | null> = {
  text: null,
  log: null,
  makefile: null,
  javascript: () => javascript({ jsx: true }),
  jsx: () => javascript({ jsx: true }),
  typescript: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  json: () => json(),
  // A fenced block is coloured as the language its info string names.
  markdown: () => markdown({ codeLanguages: (info) => grammarOf(languageNamed(info.split(/[\s,{]/)[0] ?? ''))?.language ?? null }),
  css: () => css(),
  scss: () => stream(sCSS),
  less: () => stream(less),
  sass: () => stream(sass),
  html: () => html(),
  vue: () => html(),
  svelte: () => html(),
  xml: () => stream(xml),
  python: () => python(),
  yaml: () => yaml(),
  swift: () => stream(swift),
  rust: () => stream(rust),
  go: () => stream(go),
  c: () => stream(c),
  cpp: () => stream(cpp),
  objc: () => stream(objectiveC),
  objcpp: () => stream(objectiveCpp),
  java: () => stream(java),
  kotlin: () => stream(kotlin),
  csharp: () => stream(csharp),
  scala: () => stream(scala),
  dart: () => stream(dart),
  groovy: () => stream(groovy),
  shell: () => stream(shell),
  ruby: () => stream(ruby),
  sql: () => stream(standardSQL),
  toml: () => stream(toml),
  ini: () => stream(properties),
  dockerfile: () => stream(dockerFile),
  diff: () => stream(diff),
  lua: () => stream(lua),
  perl: () => stream(perl),
  r: () => stream(r),
  powershell: () => stream(powerShell),
  haskell: () => stream(haskell),
  clojure: () => stream(clojure),
  erlang: () => stream(erlang),
  julia: () => stream(julia),
  ocaml: () => stream(oCaml),
  fsharp: () => stream(fSharp),
  elm: () => stream(elm),
  cmake: () => stream(cmake),
  nginx: () => stream(nginx),
  protobuf: () => stream(protobuf),
  latex: () => stream(stex),
};

const made = new Map<LanguageId, LanguageSupport | null>();

/** The grammar for a file type, created once; null for one without (plain text). */
export function grammarOf(language: Language | null): LanguageSupport | null {
  if (!language) return null;
  if (!made.has(language.id)) made.set(language.id, MAKERS[language.id]?.() ?? null);
  return made.get(language.id) ?? null;
}
