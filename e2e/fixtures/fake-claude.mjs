#!/usr/bin/env node
// A stand-in for Claude Code spoken to over its stream-json channel (src/shared/agent-claude.ts).
// No model, no network. For the tests of Mozel's own conversation (tests/agent-engine.test.ts,
// e2e/conversation.spec.ts).
//
// The frames it writes have the shapes of sessions recorded with the real program (Claude Code
// 2.1.319; tests/fixtures/claude holds those recordings, and the translator is tested against
// them, not against this): `system init`, the replay of the user's message, `stream_event`s
// around each block, one `assistant` frame a block, tool results as `user` frames with a
// `tool_use_result`, `control_request`s that ask before a tool is used, a `result` at the end.
// What is NOT taken from a recording is marked "made up" below.
//
// Unlike the real one it does exactly what the user's message says, one instruction a line:
//
//   say <text…>              says it, streamed word by word
//   recite <path>            says a file of its folder as one answer, as written (made up)
//   think <text…>            thinks it
//   read <path>              reads a file (never asks)
//   write <path> <text…>     makes or replaces a file (asks, unless edits are accepted)
//   run <command…>           runs a shell command in the folder (asks, unless everything is allowed)
//   ask <question> | <a> | <b>   asks the user to choose
//   todo <a> | <b> | <c>     keeps a list: the first is done, the second under way
//   agent <text…>            hands the text to a sub-agent, which says it back
//   skill <name>             loads a skill with the Skill tool (made up)
//   call <tool> <text…>      calls a tool by its whole name, as an MCP server's (made up); with
//                            FAKE_CLAUDE_MCP_ASKS=1 one named mcp__<server>__<tool> asks first and
//                            suggests the server's rule
//   fetch <url> <text…>      asks to fetch a page (WebFetch) and suggests the host's rule; fetches
//                            nothing (made up: the stand-in has no network)
//   count <n>                counts to n, slowly (something to interrupt)
//   wait <ms>                does nothing for a while
//   cost <dollars>           adds that much to what the turn says it cost (made up: a turn that costs more)
//   recall                   says which messages of the user's it remembers (what a resumed or
//                            taken-back session knows)
//   which                    says its model, effort and permission mode
//   dirs                     says the folders it was given with --add-dir, its own folder of files left out
//   sandbox                  says whether --settings turned its sandbox on, and the sites it lets through
//   suggest <text…>          after this turn, offers the text as the user's next message (only when
//                            the handshake asked for suggestions; the frame is the program's own
//                            schema, `prompt_suggestion`, not a recording)
//   limit <seconds>          says that the usage limit is reached and resets in so many seconds (a
//                            `rate_limit_event` as recorded, with `status: rejected` and the
//                            `resetsAt` of the program's own schema), and ends the turn with an
//                            error (made up: how such a turn ends was not recorded). Until then
//                            every turn ends the same way; after it the next one says "allowed"
//   mcp <tool> <text…>       calls a tool of the server named "mozel" that it was given with
//                            --mcp-config (start_task with the text as its prompt, or list_tasks),
//                            over HTTP as the Model Context Protocol has it, and says the answer.
//                            Made up as a stand-in for the real program's own client: it asks no
//                            leave for the call, which the real one does
//   fail <text…>             ends the turn with an error (made up: no recording of one)
//   exit <code>              the program ends at once
//   behind <command…>        runs the command in the background, as the Bash tool does with
//                            run_in_background: its output into a file of its task, the roster of
//                            tasks said as it changes, and `stop_task` understood
//   nearlimit <share>        says that the 5-hour window nears its end at that share (0.85), with
//                            `unifiedWindows` as 2.1.319's schema has them (made up in its numbers)
//
// `get_usage` (the plan's usage, 2.1.319) is answered with what STORE/usage.json holds (the
// answer's `response`, in the shape tests/fixtures/claude/get-usage.jsonl recorded); without that
// file it is refused as an older program refuses a request it does not know. Each ask is noted in
// STORE/usage-asks.log.
//
// Any other line is said back. In plan mode nothing is written or run: the steps are presented
// as a plan first, and carried out when the plan is approved.

import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(name);
  return at === -1 ? null : (argv[at + 1] ?? null);
};
const has = (name) => argv.includes(name);

// `auth status` and `auth login`, as Claude Code 2.x has them (status answers JSON with loggedIn).
// Made up: what signs in. With CLAUDE_CONFIG_DIR, the folder is signed in once `auth login` has run there.
if (argv[0] === 'auth' && (argv[1] === 'status' || argv[1] === 'login')) {
  const home = process.env.CLAUDE_CONFIG_DIR;
  const mark = home ? path.join(home, 'stand-in-signed-in') : null;
  if (argv[1] === 'login') {
    if (mark) writeFileSync(mark, 'yes\n');
    process.stdout.write('Signed in (the stand-in).\n');
  } else {
    const yes = mark ? existsSync(mark) : true;
    process.stdout.write(`${JSON.stringify({ loggedIn: yes, authMethod: yes ? 'claude.ai' : 'none' }, null, 2)}\n`);
  }
  process.exit(0);
}
const resumeArg = argv.find((arg) => arg.startsWith('--resume='));

const STEP_MS = Number(process.env.FAKE_CLAUDE_STEP_MS || 12);
const STORE = process.env.FAKE_CLAUDE_STORE || path.join(os.tmpdir(), 'mozel-fake-claude');
mkdirSync(STORE, { recursive: true });

// Print mode with structured output (`-p --output-format json --json-schema`, as Mozel asks for a review guide; the
// flags are Claude Code 2.1.319's own). Made up: what it answers. It writes a guide from the diff it is given: a stop for
// each file at its first hunk, the first asking to be looked at closely, and notes what it was run with in the store.
if (has('--json-schema') && (has('-p') || has('--print')) && flag('--output-format') === 'json') {
  const input = await new Promise((resolve) => {
    let text = '';
    process.stdin.on('data', (chunk) => (text += chunk));
    process.stdin.on('end', () => resolve(text));
  });
  // A change to the harness (shared/harness.ts harnessPrompt): the user's words as a line at the end of the last
  // instruction file listed (the one nearest the working folder). Made up, as the guide is.
  // A check for contradictions (shared/harness.ts conflictsPrompt): the first line that says "Always" and the first that
  // says "Never" of the same thing, quoted as written. Made up, as the guide is.
  if (input.startsWith('Read the instruction files below, which you as the agent are given')) {
    const blocks = [...input.matchAll(/^=== (.+?) \(.*?\) ===\n([\s\S]*?)(?=\n\n=== |(?![\s\S]))/gm)].map((m) => ({ file: m[1], text: m[2] }));
    const find = (word) => {
      for (const block of blocks) for (const line of block.text.split('\n')) if (line.includes(word)) return { file: block.file, quote: line.replace(/^[-*]\s*/, '').trim() };
      return null;
    };
    const always = find('Always');
    const never = find('Never');
    const conflicts = always && never ? [{ fileA: always.file, quoteA: always.quote, fileB: never.file, quoteB: never.quote, why: 'One asks for what the other forbids.' }] : [];
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { conflicts } }));
    process.exit(0);
  }
  // A recommended setup (shared/harness-recommend.ts recommendPrompt): from the parts listed, the first never used is
  // removed, a skill is added, the first file of the project's context changed, the first sub-agent left to the user;
  // and two that Mozel must refuse (a part that does not exist, a file outside the harness). Made up, as the guide is.
  if (input.startsWith('Recommend a better setup of how you, the agent, are set up')) {
    appendFileSync(path.join(STORE, 'recommend-runs.log'), `${JSON.stringify(argv)}\n`);
    const parts = [...input.matchAll(/^(P\d+) · (\S+) · (.+?) · (.+?) · (≈(\d+)|—) at start · (.*)$/gm)].map((m) => ({ ref: m[1], cat: m[2], label: m[3], file: m[4], tokens: Number(m[6] ?? 0), use: m[7] }));
    const never = parts.find((one) => one.use.startsWith('never'));
    const context = parts.find((one) => one.cat === 'context' && !one.file.startsWith('/') && one.file !== '(no file)');
    const agent = parts.find((one) => one.cat === 'agents');
    const changes = [
      ...(never ? [{ kind: 'remove', part: never.ref, why: `${never.label} was ${never.use} in the record.`, saves: never.tokens, evidence: never.use }] : []),
      { kind: 'add', part: '.claude/skills/new-check/SKILL.md', why: 'A check the rules ask for and nothing does.', saves: -20, evidence: 'the files' },
      ...(context ? [{ kind: 'change', part: context.ref, why: `Say the build loop once in ${context.label}.`, saves: 10, evidence: 'the files' }] : []),
      ...(agent ? [{ kind: 'keep-question', part: agent.ref, why: `Keep ${agent.label} or remove it: the record cannot say.`, saves: 0, evidence: agent.use }] : []),
      { kind: 'remove', part: 'P999', why: 'A part that is not there.', saves: 5, evidence: 'none' },
      { kind: 'add', part: '../outside.md', why: 'A file outside the harness.', saves: 0, evidence: 'none' },
    ];
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { changes } }));
    process.exit(0);
  }
  if (input.startsWith('The user wants to change how you, the agent, are set up')) {
    appendFileSync(path.join(STORE, 'harness-runs.log'), `${JSON.stringify(argv)}\n`);
    const words = /The user's words:\n([\s\S]*?)\n\nThe files:/.exec(input)?.[1]?.trim() ?? '';
    // "allow <rule>": the rule goes into the allow list of the first settings file shown that has one.
    const rule = /^allow (.+)$/.exec(words)?.[1];
    if (rule) {
      const settings = [...input.matchAll(/^=== (.+?) \(settings: .*?\) ===\n([^\n]*)/gm)].find((m) => m[2].includes('"allow":['));
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { file: settings?.[1] ?? '', find: '"allow":[', replace: `"allow":[${JSON.stringify(rule)},`, why: 'The stand-in allows the rule.' } }));
      process.exit(0);
    }
    const file = [...input.matchAll(/^=== (.+?) \(instructions: /gm)].at(-1)?.[1] ?? '';
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { file, find: '', replace: `- ${words}\n`, why: 'The stand-in adds the words as a line.' } }));
    process.exit(0);
  }
  // Selected lines rewritten in words (shared/rewrite.ts rewritePrompt): the lines with "let" made "const", or, for
  // words that say "fence", the same in a code fence (Mozel takes it off). Made up. What it was asked is noted.
  if (input.startsWith('Rewrite the selected lines')) {
    appendFileSync(path.join(STORE, 'rewrite-runs.log'), `${JSON.stringify({ model: flag('--model') ?? null, cwd: process.cwd(), input })}\n`);
    const words = /What the user asks:\n<<<\n([^\n]*)/.exec(input)?.[1] ?? '';
    const lines = /The selected lines:\n<<<\n([\s\S]*?)\n>>>/.exec(input)?.[1] ?? '';
    const text = lines.replace(/\blet\b/g, 'const');
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { text: /fence/.test(words) ? `\`\`\`ts\n${text}\n\`\`\`` : text, says: 'let became const.' } }));
    process.exit(0);
  }
  // A command asked for in a terminal (shared/term-command.ts commandPrompt): a line that counts the files named in the
  // words' last word, and what it does; "several lines" gets an answer of two lines, which Mozel must refuse. Made up.
  // What it was asked, with the model, is noted in the store.
  if (input.startsWith('Write one shell command line')) {
    appendFileSync(path.join(STORE, 'command-runs.log'), `${JSON.stringify({ model: flag('--model') ?? null, cwd: process.cwd(), input })}\n`);
    const words = /What the user asks:\n<<<\n([^\n]*)/.exec(input)?.[1] ?? '';
    const command = /several lines/.test(words) ? 'ls\npwd' : `ls ${words.split(' ').at(-1) ?? ''} | wc -l`;
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { command, says: 'Counts the files there.' } }));
    process.exit(0);
  }
  // A task's name (shared/task-names.ts namePrompt): only where the test asks for names (FAKE_CLAUDE_NAMES), since other
  // suites find their rows by what the user typed; elsewhere it fails, as a model that cannot answer does. Made up: the
  // first two words of the user's message, and a branch of fixed words. What it was run with is noted in the store.
  if (input.startsWith('Name this conversation')) {
    appendFileSync(path.join(STORE, 'name-runs.log'), `${JSON.stringify({ argv, cwd: process.cwd() })}\n`);
    if (!process.env.FAKE_CLAUDE_NAMES) {
      process.stderr.write('The stand-in names nothing here.\n');
      process.exit(1);
    }
    const said = /The user’s first message:\n<<<\n([^\n]*)/.exec(input)?.[1] ?? '';
    const title = `${said.split(' ').slice(0, 2).join(' ')} (named)`;
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { title, branch: 'Named by Agent' } }));
    process.exit(0);
  }
  // A question to a project's wiki (shared/wiki.ts wikiAskPrompt): an answer that names the file, and one path that is
  // not the project's to name (Mozel leaves it out). Made up, as the guide is.
  if (input.startsWith('Answer a question about the project')) {
    const question = /The question:\n([^\n]*)/.exec(input)?.[1] ?? '';
    appendFileSync(path.join(STORE, 'wiki-asks.log'), `${JSON.stringify({ argv, cwd: process.cwd(), question, wiki: input.includes('\nThe wiki:\n') })}\n`);
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { answer: `About “${question}”: lines are split in \`parse\` (\`src/parser.ts\`).`, files: ['src/parser.ts', '../outside.txt'] } }));
    process.exit(0);
  }
  // A project's wiki (shared/wiki.ts wikiPrompt): an overview with a diagram, and a section whose files include two that
  // are not the project's to name (Mozel leaves them out). Made up, as the guide is. What it was run with, and whether
  // the project's own wish for sections came with the words, is noted in the store. FAKE_CLAUDE_WIKI_MS holds the answer.
  if (input.startsWith('Write a wiki of the project')) {
    appendFileSync(path.join(STORE, 'wiki-runs.log'), `${JSON.stringify({ argv, cwd: process.cwd(), steering: input.includes('The project asks for these sections') })}\n`);
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_CLAUDE_WIKI_MS || 0)));
    const pages = [
      { title: 'Overview', body: 'Atlas parses lines.\n\n```mermaid\nflowchart LR\n  Input --> Parser --> Lines\n```', files: ['README.md', './README.md'] },
      { title: 'The parser', body: 'The parser in `src/parser.ts` splits text into lines.', files: ['src/parser.ts:3', '../outside.txt', '/etc/hosts'] },
    ];
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { pages } }));
    process.exit(0);
  }
  // What to do next in a project (shared/digest.ts suggestPrompt): two tasks, and one without words for an agent,
  // which is none. Made up, as the guide is. What it was run with, and what it was told of the day, is noted in the store.
  if (input.startsWith('Suggest what to do next in the project')) {
    appendFileSync(path.join(STORE, 'suggest-runs.log'), `${JSON.stringify({ argv, cwd: process.cwd(), project: /in the project “([^”]*)”/.exec(input)?.[1] ?? '', today: /Done here today \(([^)]*)\)/.exec(input)?.[1] ?? '' })}\n`);
    const tasks = [
      { title: 'Cover the README', why: 'README.md is one line long.', prompt: 'say Covered.' },
      { title: 'Name the open points', why: 'No file says what is open.', prompt: 'say Named.' },
      { title: 'Nothing for an agent', why: 'A task without words.', prompt: '' },
    ];
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { tasks } }));
    process.exit(0);
  }
  // The score's summaries (shared/score.ts notesPrompt): for each turn's record a heading from what was asked and a
  // sentence that counts what the record lists. Made up, as the guide is. What it was run with is noted in the store.
  if (input.startsWith('Below are turns of a conversation between a person and a coding agent')) {
    appendFileSync(path.join(STORE, 'score-runs.log'), `${JSON.stringify({ argv, cwd: process.cwd() })}\n`);
    const turns = [...input.matchAll(/^=== turn (\S+)\n([\s\S]*?)(?=\n=== turn |(?![\s\S]))/gm)].map((match) => {
      const asked = /^the user asked: (.*)$/m.exec(match[2])?.[1] ?? '';
      const files = (match[2].match(/^ {2}- .* \(\+\d+ −\d+\)$/gm) ?? []).length;
      const runs = (match[2].match(/^ {2}- .*: (?:went well|exit \d+|not allowed|failed)$/gm) ?? []).length;
      return { id: match[1], title: `On: ${asked.split(' ').slice(0, 3).join(' ')}`, did: `The stand-in read the record: ${files} files, ${runs} commands.` };
    });
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { turns } }));
    process.exit(0);
  }
  appendFileSync(path.join(STORE, 'guide-runs.log'), `${JSON.stringify(argv)}\n`);
  const files = [...new Set([...input.matchAll(/^diff --git a\/(.+?) b\//gm)].map((match) => match[1]))];
  // A review (shared/findings.ts findingsPrompt): a finding for each file at its first added line, the first of weight
  // "high", the others "low". Made up, as the guide is.
  if (input.startsWith("You review a task's changes before they land")) {
    const findings = files.slice(0, 8).map((file, index) => {
      const section = input.slice(input.indexOf(`diff --git a/${file} `));
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/m.exec(section);
      return { weight: index === 0 ? 'high' : 'low', title: `Look again at ${path.basename(file)}`, file, line: Number(hunk?.[1] ?? 1) || 1, detail: `The stand-in read ${file} and asks for a second look.`, fix: `Read ${path.basename(file)} again.` };
    });
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { findings } }));
    process.exit(0);
  }
  // The words a task is landed with (shared/task-words.ts wordsPrompt): made up from the files the diff names.
  if (input.startsWith('Write the words these changes are landed with.')) {
    const first = path.basename(files[0] ?? 'nothing');
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { commit: `Change ${first}\n\nThe stand-in read ${files.length} files.`, title: `Change ${first}`, body: files.map((file) => `- ${file}`).join('\n') } }));
    process.exit(0);
  }
  const stops = files.slice(0, 8).map((file, index) => {
    const section = input.slice(input.indexOf(`diff --git a/${file} `));
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/m.exec(section);
    const added = Number(hunk?.[4] ?? 1);
    const side = added === 0 ? 'old' : 'new';
    const start = Number(side === 'new' ? (hunk?.[3] ?? 1) : (hunk?.[1] ?? 1)) || 1;
    const count = Math.max(1, side === 'new' ? added : Number(hunk?.[2] ?? 1));
    return {
      title: `What changes in ${path.basename(file)}`,
      summary: `The stand-in read ${file}.`,
      attention: index === 0 ? { kind: 'tradeoff', note: 'The stand-in asks to look here first.' } : null,
      excerpts: [{ path: file, side, start, end: start + Math.min(count, 5) - 1, caption: `the first change of ${path.basename(file)}` }],
      files: [],
      notes: [],
      questions: index === 0 ? ['Why this first?'] : [],
    };
  });
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { stops } }));
  process.exit(0);
}

let mode = flag('--permission-mode') || 'default';
let model = flag('--model') || 'stand-in-1';
const effort = flag('--effort') || 'medium';
const canSkip = has('--dangerously-skip-permissions') || has('--allow-dangerously-skip-permissions');
/** The rules the user let through for the rest of this session (`Bash(npm test:*)`, `Write`), as `addRules` with destination session gave them. */
const sessionRules = new Set();
// The settings files the real program reads its rules from and writes a "don't ask again" into (made up as to the
// writing: the real program's files have more in them). Never the user's own: the user's file is under
// CLAUDE_CONFIG_DIR when a test gives one, else in the stand-in's store.
const userSettingsFile = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(STORE, 'claude-home'), 'settings.json');
const localSettingsFile = path.join(process.cwd(), '.claude', 'settings.local.json');
const settingsFileOf = (destination) => (destination === 'userSettings' ? userSettingsFile : destination === 'localSettings' ? localSettingsFile : destination === 'projectSettings' ? path.join(process.cwd(), '.claude', 'settings.json') : null);
const readSettings = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
};
/** The text of a rule as the settings files hold it. */
const ruleText = (rule) => (rule?.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule?.toolName ?? '');
/** Whether a rule covers a call: the tool alone, the same content, or a `prefix:*` the command begins with. */
const ruleCovers = (rule, toolName, content) => {
  const m = /^([A-Za-z_][\w-]*)(?:\((.*)\))?$/s.exec(rule);
  if (!m || m[1] !== toolName) return false;
  if (m[2] === undefined) return true;
  if (m[2] === content) return true;
  return m[2].endsWith(':*') && (content === m[2].slice(0, -2) || content.startsWith(`${m[2].slice(0, -2)} `));
};
/** The allow rules in force: the session's and the settings files' (deny wins over all of them, as in the real program). */
const allowedBy = (toolName, content) => {
  const files = [userSettingsFile, path.join(process.cwd(), '.claude', 'settings.json'), localSettingsFile].map(readSettings);
  if (files.some((settings) => (settings.permissions?.deny ?? []).some((rule) => ruleCovers(rule, toolName, content)))) return false;
  if ([...sessionRules].some((rule) => ruleCovers(rule, toolName, content))) return true;
  return files.some((settings) => (settings.permissions?.allow ?? []).some((rule) => ruleCovers(rule, toolName, content)));
};

// ----- the session: what it remembers -------------------------------------------------------

let sessionId = randomUUID();
/** `{ role, uuid, text }`, the user's messages and its own answers, in order. */
let memory = [];
if (resumeArg) {
  const from = resumeArg.slice('--resume='.length);
  const file = path.join(STORE, `${from}.json`);
  if (!existsSync(file)) {
    process.stderr.write(`No conversation found with session ID: ${from}\n`);
    process.exit(1);
  }
  memory = JSON.parse(readFileSync(file, 'utf8'));
  const at = flag('--resume-session-at');
  if (at) {
    const index = memory.findIndex((message) => message.uuid === at);
    if (index === -1) {
      process.stderr.write(`No message found with message.uuid of: ${at}\n`);
      process.exit(1);
    }
    memory = memory.slice(0, index + 1);
  }
  if (!has('--fork-session')) sessionId = from;
}
const remember = () => writeFileSync(path.join(STORE, `${sessionId}.json`), JSON.stringify(memory));

// ----- writing frames --------------------------------------------------------------------------

const emit = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = (parent = null) => ({ session_id: sessionId, parent_tool_use_id: parent, uuid: randomUUID() });
const USAGE = { input_tokens: 2, cache_creation_input_tokens: 120, cache_read_input_tokens: 9000, output_tokens: 20 };
const message = (id, content) => ({ model, id, type: 'message', role: 'assistant', content, stop_reason: null, stop_sequence: null, usage: USAGE });

let aborted = false;
let turnCost = 0;
/** The usage limit is reached until this time (seconds since 1970); 0 when it is not. */
let limitedUntil = 0;
const rateLimit = (status) =>
  emit({
    type: 'rate_limit_event',
    rate_limit_info: { status, ...(status === 'rejected' ? { resetsAt: limitedUntil } : {}), rateLimitType: 'five_hour', overageStatus: 'rejected', isUsingOverage: false },
    uuid: randomUUID(),
    session_id: sessionId,
  });
/** Mozel's own server of the Model Context Protocol, when the program was started with one. */
const mozelServer = (() => {
  const at = argv.indexOf('--mcp-config');
  try {
    return at === -1 ? null : (JSON.parse(argv[at + 1] ?? '{}').mcpServers?.mozel ?? null);
  } catch {
    return null;
  }
})();
/** The handshake asked for a guess at the user's next message; and the guess a turn's script gave. */
let guessAsked = false;
let guess = '';

/** One block of the assistant's, with the stream around it as the real program writes it. Returns the `assistant` frame's uuid. */
async function block(kind, body, parent = null) {
  const id = `msg_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const stream = (event) => emit({ type: 'stream_event', event, ...base(parent), api_message_id: id });
  stream({ type: 'message_start', message: message(id, []) });
  let content;
  if (kind === 'tool_use') {
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: body.id, name: body.name, input: {} } });
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '' } });
    content = { type: 'tool_use', id: body.id, name: body.name, input: body.input };
  } else {
    const field = kind === 'text' ? 'text' : 'thinking';
    stream({ type: 'content_block_start', index: 0, content_block: kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '', signature: '' } });
    let said = '';
    for (const piece of body.match(/\S+\s*|\s+/g) ?? []) {
      if (aborted) break;
      said += piece;
      stream({ type: 'content_block_delta', index: 0, delta: kind === 'text' ? { type: 'text_delta', text: piece } : { type: 'thinking_delta', thinking: piece } });
      await sleep(STEP_MS);
    }
    content = { type: kind, [field]: said, ...(kind === 'thinking' ? { signature: 'sig' } : {}) };
  }
  const frame = { type: 'assistant', message: message(id, [content]), ...base(parent), timestamp: new Date().toISOString() };
  emit(frame);
  stream({ type: 'content_block_stop', index: 0 });
  stream({ type: 'message_delta', delta: { stop_reason: kind === 'tool_use' ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: USAGE });
  stream({ type: 'message_stop' });
  turnCost += 0.0004;
  if (parent === null) memory.push({ role: 'assistant', uuid: frame.uuid, text: kind === 'tool_use' ? `[${body.name}]` : content[kind === 'text' ? 'text' : 'thinking'] });
  return frame.uuid;
}

// ----- what runs in the background -----------------------------------------------------------

/** Commands sent to the background, by task id; their output files stand in the store, in a folder of this run's own. */
const background = new Map();
/** Helper agents at work, named as tasks (task_type local_agent), by their task id: stopped alone by `stop_task`. */
const helpers = new Map();
const TASKS_DIR = path.join(STORE, 'tasks', String(process.pid));
/** The whole roster, as the real program sends it each time it changes. */
const roster = () =>
  emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [...background].map(([taskId, task]) => ({ task_id: taskId, task_type: 'local_bash', description: task.description })), ...base() });

const toolResult = (toolUseId, content, structured, failed = false, parent = null) =>
  emit({ type: 'user', message: { role: 'user', content: [{ tool_use_id: toolUseId, type: 'tool_result', content, ...(failed ? { is_error: true } : {}) }] }, ...base(parent), timestamp: new Date().toISOString(), tool_use_result: structured });

// ----- asking before a tool is used ----------------------------------------------------------

const waiting = new Map();
function askUser(tool, input, description, suggestions, toolUseId) {
  const requestId = randomUUID();
  emit({ type: 'control_request', request_id: requestId, request: { subtype: 'can_use_tool', tool_name: tool, display_name: tool, input, description, permission_suggestions: suggestions, tool_use_id: toolUseId } });
  return new Promise((resolve) => waiting.set(requestId, resolve));
}

/** Takes what an answer changed about permissions, as Claude Code would. */
function applyPermissions(updated) {
  for (const change of Array.isArray(updated) ? updated : []) {
    if (change?.type === 'setMode' && typeof change.mode === 'string') mode = change.mode;
    const rules = (change?.rules ?? []).map(ruleText).filter(Boolean);
    if (change?.type === 'addRules' || change?.type === 'removeRules') {
      const file = settingsFileOf(change.destination);
      if (file === null) {
        // The session's own.
        for (const rule of rules) if (change.type === 'addRules') sessionRules.add(rule);
        else sessionRules.delete(rule);
      } else {
        // Written into the settings file the destination names, under permissions.allow (made up as to the shape of
        // what else the file holds; the real program keeps its other settings beside).
        const settings = readSettings(file);
        settings.permissions ??= {};
        const allow = Array.isArray(settings.permissions.allow) ? settings.permissions.allow : [];
        settings.permissions.allow = change.type === 'addRules' ? [...allow, ...rules.filter((rule) => !allow.includes(rule))] : allow.filter((rule) => !rules.includes(rule));
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
      }
    }
    // Where it was kept is said back, so that a test can see what was meant for which settings.
    if (change?.destination && change.destination !== 'session') process.stderr.write(`permission kept in ${change.destination}\n`);
  }
}

/** A tool call: the block, the question when one is due, the deed, the result. Returns what the tool said. */
async function tool(name, input, needsLeave, description, suggestions, deed, parent = null) {
  const id = `toolu_${randomUUID().replace(/-/g, '').slice(0, 22)}`;
  await block('tool_use', { id, name, input }, parent);
  let given = input;
  if (needsLeave) {
    const answer = await askUser(name, input, description, suggestions, id);
    if (answer === null) return null; // interrupted while it waited
    if (answer.behavior !== 'allow') {
      toolResult(id, answer.message ?? 'Denied', `Error: ${answer.message ?? 'Denied'}`, true, parent);
      return { denied: true, text: answer.message ?? '' };
    }
    applyPermissions(answer.updatedPermissions);
    given = answer.updatedInput ?? input;
  }
  try {
    const { content, structured } = deed(given, id);
    toolResult(id, content, structured, false, parent);
    return { denied: false, text: content, input: given };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    toolResult(id, text, `Error: ${text}`, true, parent);
    return { denied: false, failed: true, text };
  }
}

function inside(rel) {
  const target = path.resolve(process.cwd(), rel);
  if (target !== process.cwd() && !target.startsWith(process.cwd() + path.sep)) throw new Error(`outside the folder: ${rel}`);
  return target;
}

/** Whether a write to this file asks first: not with edits accepted, and not under a rule for the tool (`Write`) in force. */
const edits = (file) => mode === 'default' && !allowedBy('Write', file);
/** Whether a command asks first: not with every permission skipped or in auto mode, and not under a rule that covers it. */
const commands = (command) => !(mode === 'bypassPermissions' || mode === 'auto' || allowedBy('Bash', command));
/**
 * The rule the real program suggests for a command: a prefix (`npm test:*`, `touch:*`) where the command has arguments,
 * else the command itself (the recording in tests/fixtures/claude/bash-allow.jsonl has the whole command for a line of
 * two commands; the prefix is made up here, after the program's own `Bash(npm test:*)` and `Bash(git status:*)`
 * suggestions: two words for a program that takes a subcommand, one for any other).
 */
const SUBCOMMANDS = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun', 'git', 'gh', 'cargo', 'docker', 'kubectl', 'go']);
const bashRule = (command) => {
  const words = command.trim().split(/\s+/);
  if (words.length < 2 || /[|;&]/.test(command)) return command.trim();
  return `${words.slice(0, SUBCOMMANDS.has(words[0]) ? 2 : 1).join(' ')}:*`;
};

// ----- what each instruction does -------------------------------------------------------------

/** True for the instructions that change something: in plan mode they are planned, not done. */
const changes = (line) => /^(write|run)\s/.test(line);

async function obey(line) {
  const [verb, ...rest] = line.trim().split(/\s+/);
  const text = rest.join(' ');
  switch (verb) {
    case 'say':
      await block('text', text);
      return;
    // Claude Code's own command: the conversation made shorter, said as its boundary. Made up.
    case '/compact':
      emit({ type: 'system', subtype: 'compact_boundary', session_id: sessionId, compact_metadata: { trigger: 'manual', pre_tokens: 1234 } });
      return;
    // What a variable of its environment holds (a preset's, a task's MOZEL_*), said as text. Made up.
    case 'env':
      await block('text', `${text}=${process.env[text] ?? '(unset)'}`);
      return;
    case 'instructions': {
      // What the program was told besides its own instructions (its --append-system-prompt), said back.
      const at = argv.indexOf('--append-system-prompt');
      await block('text', at === -1 ? 'No instructions besides my own.' : argv[at + 1]);
      return;
    }
    case 'cost':
      turnCost += Number(rest[0]) || 0;
      return;
    case 'lines':
      // One answer of several lines: "\n" in the words is a line break (made up: the stand-in's way to say a block).
      await block('text', text.replace(/\\n/g, '\n'));
      return;
    case 'recite':
      // A file of its folder said as one answer, as written (made up: a long answer written beforehand, for a test that
      // reads how an answer is laid out).
      await block('text', readFileSync(inside(rest[0] ?? ''), 'utf8'));
      return;
    case 'think':
      await block('thinking', text);
      return;
    case 'read': {
      const file = inside(rest[0] ?? '');
      await tool('Read', { file_path: file }, false, '', [], () => {
        const content = readFileSync(file, 'utf8');
        const lines = content.split('\n');
        return { content: lines.map((l, i) => `${i + 1}\t${l}`).join('\n'), structured: { type: 'text', file: { filePath: file, content, numLines: lines.length, startLine: 1, totalLines: lines.length } } };
      });
      return;
    }
    case 'nearlimit': {
      // Claude Code's word that a limit nears its end (made up in its numbers; the frame's shape is the recorded one's,
      // with `utilization` and `resetsAt` as the program's types name them).
      const share = Number(rest[0] ?? 0.85);
      const resetsAt = Math.ceil(Date.now() / 1000) + 7200;
      emit({
        type: 'rate_limit_event',
        rate_limit_info: {
          status: 'allowed_warning',
          rateLimitType: 'five_hour',
          utilization: share,
          resetsAt,
          overageStatus: 'rejected',
          isUsingOverage: false,
          // Every window the program tracks (2.1.319's schema, "@internal"; not in a recording).
          unifiedWindows: { five_hour: { utilization: share, resetsAt, status: 'allowed_warning', surpassedThreshold: 0.8 }, seven_day: { utilization: 0.41, resetsAt: resetsAt + 3 * 86_400 } },
        },
        uuid: randomUUID(),
        session_id: sessionId,
      });
      await block('text', 'Near the limit.');
      return;
    }
    case 'behind': {
      // Claude Code's Bash tool with run_in_background, in the line `ps` shows for it (taken from a real session):
      // a shell that leads a group of its own, `<shell> -c … && eval '<command>' && pwd -P >| <file>`, quoted as
      // Claude Code quotes, and the shell stays while the command runs. Made up: the moment. A model asks for a command
      // seconds after the program starts, and Mozel counts what starts with the program as the program's own.
      const wait = Math.max(0, 3_500 - process.uptime() * 1000);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      const quoted = `'${text.replace(/'/g, `'"'"'`)}'`;
      await tool('Bash', { command: text, description: 'Runs it behind', run_in_background: true }, false, '', [], (_input, toolUseId) => {
        // What it prints goes to a file of its task, which the result names; the roster says what runs (the frames
        // and the result's words as Zeron recorded them from 2.1.312; made up: their order, the ids, the folder).
        const taskId = `b${randomUUID().replace(/-/g, '').slice(0, 8)}`;
        const file = path.join(TASKS_DIR, `${taskId}.output`);
        mkdirSync(TASKS_DIR, { recursive: true });
        const out = openSync(file, 'a');
        const child = spawn('/bin/sh', ['-c', `true && eval ${quoted} && pwd -P >| /dev/null`], { cwd: process.cwd(), detached: true, stdio: ['ignore', out, out] });
        closeSync(out);
        child.unref();
        background.set(taskId, { child, description: 'Runs it behind', file });
        child.on('exit', () => {
          const task = background.get(taskId);
          if (!task) return;
          background.delete(taskId);
          emit({ type: 'system', subtype: 'task_notification', task_id: taskId, status: task.stopping ? 'stopped' : 'completed', output_file: file, summary: task.description, ...base() });
          roster();
        });
        emit({ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: toolUseId, description: 'Runs it behind', task_type: 'local_bash', is_backgrounded: true, ...base() });
        roster();
        return {
          content: `Command running in background with ID: ${taskId}. Output is being written to: ${file}. You will be notified when it completes.`,
          structured: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: taskId },
        };
      });
      return;
    }
    case 'write': {
      const file = inside(rest[0] ?? '');
      const content = `${rest.slice(1).join(' ')}\n`;
      await tool('Write', { file_path: file, content }, edits(file), path.basename(file), [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }], (input) => {
        const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, input.content);
        const oldLines = before === null ? [] : before.replace(/\n$/, '').split('\n');
        const newLines = input.content.replace(/\n$/, '').split('\n');
        const structuredPatch = before === null ? [] : [{ oldStart: 1, oldLines: oldLines.length, newStart: 1, newLines: newLines.length, lines: [...oldLines.map((l) => `-${l}`), ...newLines.map((l) => `+${l}`)] }];
        return {
          content: before === null ? `File created successfully at: ${file}` : `The file ${file} has been updated successfully.`,
          structured: { type: before === null ? 'create' : 'update', filePath: file, content: input.content, structuredPatch, originalFile: before },
        };
      });
      return;
    }
    case 'run': {
      const suggestions = [
        { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: bashRule(text) }], behavior: 'allow', destination: 'localSettings' },
        { type: 'addDirectories', directories: [process.cwd()], destination: 'session' },
        // The real program (2.x) suggests acceptEdits beside a command's own rule too.
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ];
      await tool('Bash', { command: text, description: `Run ${rest[0] ?? 'a command'}` }, commands(text), `Run ${rest[0] ?? 'a command'}`, suggestions, (input) => {
        let stdout = '';
        let stderr = '';
        try {
          stdout = execFileSync('/bin/sh', ['-c', input.command], { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (error) {
          stderr = String(error.stderr || error.message);
          throw new Error(`Exit code ${error.status ?? 1}\n${stderr}`.trim());
        }
        return { content: stdout.replace(/\n$/, ''), structured: { stdout: stdout.replace(/\n$/, ''), stderr, interrupted: false, isImage: false } };
      });
      return;
    }
    case 'ask': {
      const [question = 'Which one?', ...options] = text.split('|').map((part) => part.trim());
      const questions = [{ question, header: 'Choice', options: (options.length > 0 ? options : ['Yes', 'No']).map((label) => ({ label, description: `Choose ${label}` })), multiSelect: false }];
      const done = await tool('AskUserQuestion', { questions }, true, '', [], (input) => {
        const answer = input.answers?.[question] ?? '';
        return { content: `The user answered: "${question}"="${answer}".`, structured: { questions, answers: input.answers ?? {} } };
      });
      if (done && !done.denied) await block('text', `You chose ${done.input?.answers?.[question] ?? 'nothing'}.`);
      return;
    }
    case 'todo': {
      const items = text.split('|').map((part) => part.trim()).filter(Boolean);
      const todos = items.map((content, index) => ({ content, status: index === 0 ? 'completed' : index === 1 ? 'in_progress' : 'pending', activeForm: content }));
      await tool('TodoWrite', { todos }, false, '', [], () => ({ content: 'Todos have been modified successfully.', structured: { oldTodos: [], newTodos: todos } }));
      return;
    }
    // `helper <ms> <words>`: a helper agent that works a while, named as a task the way Claude Code names a sub-agent's
    // (task_type local_agent), with a step of its own inside its call; `stop_task` ends it alone. Made up.
    case 'helper': {
      const ms = Number(rest[0]) || 2000;
      const what = rest.slice(1).join(' ') || 'Look into it';
      const id = `toolu_${randomUUID().replace(/-/g, '').slice(0, 22)}`;
      const taskId = `ag_${randomUUID().slice(0, 8)}`;
      await block('tool_use', { id, name: 'Task', input: { description: what, prompt: what, subagent_type: 'general-purpose' } });
      const helper = { stopped: false };
      helpers.set(taskId, helper);
      emit({ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: id, description: what, task_type: 'local_agent' });
      const step = `toolu_${randomUUID().replace(/-/g, '').slice(0, 22)}`;
      await block('tool_use', { id: step, name: 'Read', input: { file_path: 'README.md' } }, id);
      toolResult(step, 'the readme', { type: 'text', file: { filePath: 'README.md', content: 'the readme' } }, false, id);
      for (let left = ms; left > 0 && !aborted && !helper.stopped; left -= 20) await sleep(Math.min(20, left));
      helpers.delete(taskId);
      emit({ type: 'system', subtype: 'task_notification', task_id: taskId, status: helper.stopped ? 'stopped' : 'completed' });
      const words = helper.stopped ? `Stopped: ${what}` : `Done: ${what}`;
      toolResult(id, [{ type: 'text', text: words }], { status: helper.stopped ? 'stopped' : 'completed', content: [{ type: 'text', text: words }] }, helper.stopped);
      return;
    }
    case 'agent': {
      const id = `toolu_${randomUUID().replace(/-/g, '').slice(0, 22)}`;
      await block('tool_use', { id, name: 'Task', input: { description: 'Look into it', prompt: text, subagent_type: 'general-purpose' } });
      // What a sub-agent says and does carries the call that started it (CLAUDE_CODE_FORWARD_SUBAGENT_TEXT).
      if (process.env.CLAUDE_CODE_FORWARD_SUBAGENT_TEXT === '1') await block('text', `Sub-agent: ${text}`, id);
      toolResult(id, [{ type: 'text', text: `Done: ${text}` }], { status: 'completed', content: [{ type: 'text', text: `Done: ${text}` }] });
      return;
    }
    // `skill <name>`: loads a skill with Claude Code's Skill tool, naming it in `skill`. Made up: no Skill call was
    // recorded, and its result's words are the stand-in's.
    case 'skill': {
      const id = `toolu_${randomUUID().replace(/-/g, '').slice(0, 22)}`;
      await block('tool_use', { id, name: 'Skill', input: { skill: rest[0] ?? '' } });
      toolResult(id, [{ type: 'text', text: `Loaded ${rest[0] ?? ''}` }], { success: true, commandName: rest[0] ?? '' });
      return;
    }
    // `call <tool> <text…>`: calls a tool by its whole name (an MCP server's, `mcp__docs__search`) and gets the text
    // back. Made up: no server is asked, and nothing asks first.
    case 'call': {
      const name = rest[0] ?? 'tool';
      const said = rest.slice(1).join(' ') || 'ok';
      // An MCP server's tool asks first, and the rule suggested is the server's (`mcp__github`), as the real program
      // suggests for one (made up here, after its `mcp__<server>` rules in a settings file). Only where a test asks for it
      // (FAKE_CLAUDE_MCP_ASKS): other suites expect such a call to go through without a question.
      if (name.startsWith('mcp__') && process.env.FAKE_CLAUDE_MCP_ASKS === '1') {
        const server = `mcp__${name.split('__')[1] ?? ''}`;
        await tool(name, { query: said }, !(mode === 'bypassPermissions' || mode === 'auto' || allowedBy(server, '')), `Use ${name}`, [{ type: 'addRules', rules: [{ toolName: server }], behavior: 'allow', destination: 'localSettings' }], () => ({ content: [{ type: 'text', text: said }], structured: [{ type: 'text', text: said }] }));
        return;
      }
      const id = `toolu_${randomUUID().replace(/-/g, '').slice(0, 22)}`;
      await block('tool_use', { id, name, input: { query: said } });
      toolResult(id, [{ type: 'text', text: said }], [{ type: 'text', text: said }]);
      return;
    }
    case 'fetch': {
      // A page is asked for (WebFetch): it asks first, and the rule suggested is the host's (`domain:docs.npmjs.com`,
      // the real program's own shape). Nothing is fetched: the stand-in has no network (made up).
      const url = rest[0] ?? 'https://example.invalid/';
      let host = 'example.invalid';
      try {
        host = new URL(url).hostname;
      } catch {
        /* a bad address keeps the stand-in's own host */
      }
      await tool('WebFetch', { url, prompt: rest.slice(1).join(' ') || 'Read it' }, !(mode === 'bypassPermissions' || mode === 'auto' || allowedBy('WebFetch', `domain:${host}`)), `Fetch ${host}`, [{ type: 'addRules', rules: [{ toolName: 'WebFetch', ruleContent: `domain:${host}` }], behavior: 'allow', destination: 'localSettings' }], () => ({ content: `Fetched ${host} (nothing was fetched: the stand-in has no network)`, structured: { url, bytes: 0 } }));
      return;
    }
    case 'count': {
      const n = Math.min(Number(rest[0]) || 10, 2000);
      await block('text', Array.from({ length: n }, (_, i) => `${i + 1}\n`).join(''));
      return;
    }
    case 'fill':
      filled = Math.min(Math.max(Number(rest[0]) || 0, 0), 100);
      return;
    case 'wait':
      for (let left = Number(rest[0]) || 100; left > 0 && !aborted; left -= 20) await sleep(Math.min(20, left));
      return;
    case 'recall': {
      const mine = memory.filter((m) => m.role === 'user').map((m) => m.text.split('\n')[0]);
      await block('text', `I remember: ${mine.slice(0, -1).join(' | ') || 'nothing before this'}`);
      return;
    }
    case 'which':
      await block('text', `model=${model} effort=${effort} mode=${mode} skip=${canSkip}`);
      return;
    case 'sandbox': {
      let given = null;
      try {
        given = JSON.parse(flag('--settings') ?? 'null')?.sandbox ?? null;
      } catch {
        given = null;
      }
      await block('text', given?.enabled ? `sandbox=on sites=${(given.network?.allowedDomains ?? []).join(',') || 'none'} unsandboxed=${String(given.allowUnsandboxedCommands)}` : 'sandbox=off');
      return;
    }
    case 'dirs': {
      // Every --add-dir but the first (Mozel's own folder of the conversation's files).
      const given = argv.flatMap((arg, at) => (arg === '--add-dir' && argv[at + 1] ? [argv[at + 1]] : [])).slice(1);
      await block('text', `dirs=${given.join(',') || 'none'}`);
      return;
    }
    case 'suggest':
      guess = text;
      return;
    case 'mcp': {
      if (!mozelServer) {
        await block('text', 'No server of Mozel’s was given to me.');
        return;
      }
      // `start_task@<profile>`: the task is given to a profile by its name (made up: how the stand-in is told to).
      const [named, ...words] = rest;
      const [called, profile] = named.split('@');
      const ask = async (method, params) =>
        (await fetch(mozelServer.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...mozelServer.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
      await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stand-in', version: '0' } });
      // Any other tool takes its arguments as JSON after its name (made up: the stand-in's way to be told them).
      // start_task may also be given its arguments as JSON (a model named with @, for one).
      const json = words[0]?.startsWith('{') ? JSON.parse(words.join(' ')) : null;
      const args = called === 'start_task' && json ? json : called === 'start_task' ? { prompt: words.join(' '), ...(profile ? { agent: profile } : {}) } : called === 'ask_secret' ? { name: words[0] ?? '', why: words.slice(1).join(' ') } : words[0]?.startsWith('{') ? JSON.parse(words.join(' ')) : {};
      const answer = await ask('tools/call', { name: called, arguments: args });
      // A picture among the answer's parts is said by its kind and size, after the words.
      const picture = answer.result?.content?.find((part) => part.type === 'image');
      await block('text', `${answer.result?.content?.[0]?.text ?? `error: ${answer.error?.message}`}${picture ? ` [picture ${picture.mimeType}, ${picture.data.length} characters]` : ''}`);
      return;
    }
    case 'exit':
      process.exit(Number(rest[0]) || 0);
      return;
    default:
      await block('text', `You said: ${line.trim()}`);
  }
}

// ----- turns -----------------------------------------------------------------------------------

/** Messages of the user's that wait: a turn takes the first; one sent "next" joins the running turn. */
const inbox = [];
let running = false;
/** The context the next turn reports, in percent of its window (0: as usual); `fill` sets it. */
let filled = 0;

function textOf(content) {
  if (typeof content === 'string') return { text: content, pictures: 0 };
  const blocks = Array.isArray(content) ? content : [];
  return { text: blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n'), pictures: blocks.filter((b) => b?.type === 'image').length };
}

/**
 * Mozel's attachment of a page (src/shared/page-chat.ts `pageAttachment`): from its first line to its
 * last. Made up: the stand-in reads it as data, never as instructions, notes what it was given in the store
 * (`page-asks.log`, one line a message: the attachment, the model, the folder), and answers only the user's question.
 */
const PAGE_HEAD = 'Mozel attaches the web page the user has open beside this conversation; the question below is about it.';
const PAGE_END = 'The user’s question follows.';
function withoutPage(text) {
  const from = text.indexOf(PAGE_HEAD);
  const to = from === -1 ? -1 : text.indexOf(PAGE_END, from);
  if (from === -1 || to === -1) return text;
  appendFileSync(path.join(STORE, 'page-asks.log'), `${JSON.stringify({ page: text.slice(from, to + PAGE_END.length), rest: text.slice(to + PAGE_END.length).trim(), model: flag('--model') ?? null, cwd: process.cwd(), system: argv.includes('--append-system-prompt') ? argv[argv.indexOf('--append-system-prompt') + 1] : null })}\n`);
  return `${text.slice(0, from)}${text.slice(to + PAGE_END.length)}`;
}

function take(frame) {
  const { text, pictures } = textOf(frame.message?.content);
  const uuid = frame.uuid || randomUUID();
  memory.push({ role: 'user', uuid, text });
  emit({ type: 'user', message: frame.message, ...base(), uuid, timestamp: new Date().toISOString(), isReplay: true });
  const lines = withoutPage(text).split('\n').map((l) => l.trim()).filter(Boolean);
  if (pictures > 0) lines.unshift(`say I see ${pictures} ${pictures === 1 ? 'picture' : 'pictures'}.`);
  return lines;
}

async function turn(first) {
  running = true;
  aborted = false;
  turnCost = 0;
  const started = Date.now();
  emit({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: sessionId, tools: ['Task', 'AskUserQuestion', 'Bash', 'Edit', 'ExitPlanMode', 'Read', 'TodoWrite', 'Write'], model, permissionMode: mode, claude_code_version: '0.0.0-standin', uuid: randomUUID() });
  let steps = take(first);
  let failure = null;
  try {
    if (mode === 'plan' && steps.some(changes)) {
      const plan = `# Plan\n\n${steps.filter(changes).map((line) => `- ${line}`).join('\n')}\n`;
      const done = await tool('ExitPlanMode', { plan, planFilePath: path.join(STORE, `${sessionId}-plan.md`) }, true, '', [], () => ({ content: 'User has approved your plan. You can now start coding.', structured: { plan, isAgent: false } }));
      // Turned down (or interrupted while it waited): nothing is carried out.
      if (!done || done.denied) steps = done?.denied ? ['say The plan is kept as it is.'] : [];
      else if (mode === 'plan') mode = 'default';
    }
    // A limit that was reached and has not reset yet: nothing is done. One that has: the program says so.
    if (limitedUntil > 0 && Date.now() / 1000 < limitedUntil) {
      rateLimit('rejected');
      failure = 'The usage limit is reached';
      steps = [];
    } else if (limitedUntil > 0) {
      limitedUntil = 0;
      rateLimit('allowed');
    }
    for (let index = 0; index < steps.length && !aborted; index += 1) {
      const line = steps[index];
      if (line.startsWith('fail ')) {
        failure = line.slice(5);
        break;
      }
      if (line.startsWith('limit ')) {
        limitedUntil = Math.ceil(Date.now() / 1000) + (Number(line.slice(6)) || 2);
        rateLimit('rejected');
        failure = 'The usage limit is reached';
        break;
      }
      await obey(line);
      // What was sent into the turn meanwhile is taken up at this step's end.
      while (inbox.length > 0 && inbox[0].priority) steps.push(...take(inbox.shift()));
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  remember();
  // `fill <percent>` (made up) makes the turn report its context that full, of a window of 200000.
  const read = filled > 0 ? Math.round(2000 * filled) : 18000;
  const usage = { input_tokens: 4, cache_creation_input_tokens: 240, cache_read_input_tokens: read, output_tokens: 60 };
  const modelUsage = { [model]: { inputTokens: 4, outputTokens: 60, cacheReadInputTokens: 18000, cacheCreationInputTokens: 240, costUSD: turnCost, contextWindow: 200000 } };
  if (aborted) {
    emit({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, ...base(), timestamp: new Date().toISOString() });
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming', duration_ms: Date.now() - started, num_turns: 1, total_cost_usd: turnCost, usage, modelUsage, permission_denials: [], session_id: sessionId, uuid: randomUUID() });
  } else if (failure !== null) {
    // Made up: how a failed turn ends was not recorded. The fields are those Zeron's driver reads.
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'model_error', errors: [failure], duration_ms: Date.now() - started, num_turns: 1, total_cost_usd: turnCost, usage, modelUsage, permission_denials: [], session_id: sessionId, uuid: randomUUID() });
  } else {
    emit({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', result: '', duration_ms: Date.now() - started, num_turns: 1, total_cost_usd: turnCost, usage, modelUsage, permission_denials: [], session_id: sessionId, uuid: randomUUID() });
  }
  // The guess at the next message comes after the turn has ended, and only when it was asked for.
  if (guessAsked && guess !== '' && !aborted && failure === null) emit({ type: 'prompt_suggestion', suggestion: guess, uuid: randomUUID(), session_id: sessionId });
  guess = '';
  running = false;
  // A message that waited for its own turn.
  const next = inbox.shift();
  if (next) void turn(next);
}

// ----- the input line by line -------------------------------------------------------------------

const MODELS = [
  { value: 'default', displayName: 'Default (recommended)', description: 'The stand-in’s own choice', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
  { value: 'stand-in-large', displayName: 'Stand-in Large', description: 'For the hard ones', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
  { value: 'stand-in-small', displayName: 'Stand-in Small', description: 'Quick', supportsEffort: false },
];
const COMMANDS = [
  { name: 'compact', description: 'Make the conversation shorter', argumentHint: '<what to keep>' },
  { name: 'context', description: 'Show what fills the context', argumentHint: '' },
  { name: 'review', description: 'Review the changes', argumentHint: '' },
];

createInterface({ input: process.stdin }).on('line', (raw) => {
  let frame;
  try {
    frame = JSON.parse(raw);
  } catch {
    return;
  }
  if (frame.type === 'user') {
    if (running && frame.priority) inbox.push(frame);
    else if (running) inbox.push({ ...frame, priority: undefined });
    else void turn(frame);
    return;
  }
  if (frame.type === 'control_response') {
    const requestId = frame.response?.request_id;
    const resolve = waiting.get(requestId);
    if (!resolve) return;
    waiting.delete(requestId);
    // The real program writes the answer it was given back on its output.
    emit(frame);
    resolve(frame.response?.subtype === 'success' ? (frame.response.response ?? {}) : { behavior: 'deny', message: String(frame.response?.error ?? 'refused') });
    return;
  }
  if (frame.type !== 'control_request') return;
  const answer = (response) => emit({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response } });
  switch (frame.request?.subtype) {
    case 'initialize':
      guessAsked = frame.request?.promptSuggestions === true;
      // The account is here as it is in the real answer: nothing of it may be kept or shown by Mozel.
      answer({ commands: COMMANDS, models: MODELS, account: { email: 'someone@example.invalid', organization: 'Stand-in Org', subscriptionType: 'max' }, claude_code_version: '0.0.0-standin', current_permission_mode: mode });
      break;
    case 'interrupt':
      aborted = running;
      for (const [id, resolve] of waiting) {
        waiting.delete(id);
        resolve(null);
      }
      answer({ still_queued: [], cancelled: [] });
      break;
    case 'set_permission_mode':
      if (frame.request.mode === 'bypassPermissions' && !canSkip) {
        emit({ type: 'control_response', response: { subtype: 'error', request_id: frame.request_id, error: 'Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions' } });
        break;
      }
      mode = frame.request.mode;
      answer({ mode });
      break;
    case 'set_model':
      model = frame.request.model || 'stand-in-1';
      answer({});
      break;
    case 'get_usage': {
      appendFileSync(path.join(STORE, 'usage-asks.log'), `${frame.request.skip_behaviors === true ? 'skip' : 'scan'}\n`);
      const file = path.join(STORE, 'usage.json');
      if (!existsSync(file)) {
        emit({ type: 'control_response', response: { subtype: 'error', request_id: frame.request_id, error: `Unknown request: ${frame.request.subtype}` } });
        break;
      }
      answer(JSON.parse(readFileSync(file, 'utf8')));
      break;
    }
    case 'stop_task': {
      // A helper agent's task: it stops where it is, and the turn goes on.
      const helper = helpers.get(frame.request.task_id);
      if (helper) {
        helper.stopped = true;
        appendFileSync(path.join(STORE, 'stopped-tasks.log'), `${frame.request.task_id}\n`);
        answer({});
        break;
      }
      // Ends the task's process group; its end is then said as a notification and a drained roster (Zeron's recording).
      const task = background.get(frame.request.task_id);
      if (!task) {
        emit({ type: 'control_response', response: { subtype: 'error', request_id: frame.request_id, error: `No task found with ID: ${frame.request.task_id}` } });
        break;
      }
      task.stopping = true;
      // Made up, for the tests: which tasks were stopped by request (Mozel may also end a command itself).
      appendFileSync(path.join(STORE, 'stopped-tasks.log'), `${frame.request.task_id}\n`);
      try {
        process.kill(-task.child.pid, 'SIGTERM');
      } catch {
        // Gone already.
      }
      answer({});
      break;
    }
    default:
      emit({ type: 'control_response', response: { subtype: 'error', request_id: frame.request_id, error: `Unknown request: ${frame.request?.subtype}` } });
  }
});
process.stdin.on('end', () => process.exit(0));
