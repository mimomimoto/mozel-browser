// Every AI call Mozel makes goes through the chosen host (docs/SECURITY.md, "AI only through a host; no AI credentials
// in Mozel"); Mozel never reads, keeps, forwards or checks an AI credential, calls no model's API, and starts no
// agent's program to get an answer. Checked over the text of src/ and scripts/ (a model API's host, a credential's
// name, a file that starts programs that is not on the list below with its reason) and by what the engine does when it
// is sent to.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AgentEngine } from '../src/main/agent/engine.ts';
import { EMPTY_CATALOG, type AgentDriver } from '../src/main/agent/driver.ts';
import { ENGINE_STARTS_NOTHING } from '../src/shared/ai-rule.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

/** Every source file of the app and its scripts, by its path from the repository's root. */
function sources(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|mts|mjs|js|cjs)$/.test(name)) out.set(path.relative(ROOT, full).split(path.sep).join('/'), readFileSync(full, 'utf8'));
    }
  };
  walk(path.join(ROOT, 'src'));
  walk(path.join(ROOT, 'scripts'));
  return out;
}

/** The hosts of models' APIs and providers' sign-in services: Mozel speaks to none of them. */
const MODEL_HOSTS =
  /\b(api\.anthropic\.com|console\.anthropic\.com|api\.claude\.ai|claude\.ai\/api|api\.openai\.com|auth\.openai\.com|chatgpt\.com\/backend-api|generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|cloudcode-pa\.googleapis\.com|bedrock-runtime|api\.mistral\.ai|api\.groq\.com|openrouter\.ai\/api|api\.x\.ai|api\.deepseek\.com|api\.cohere\.(ai|com)|api\.together\.xyz|api\.fireworks\.ai|api-inference\.huggingface\.co|api\.perplexity\.ai|api\.cursor\.(sh|com)|opencode\.ai\/zen|(localhost|127\.0\.0\.1):11434)\b/i;

/** The names AI credentials and providers' login state go by: none is named by Mozel's code. */
const CREDENTIAL_NAMES =
  /\.credentials\.json|["'`/]auth\.json\b|oauth_creds\.json|google_accounts\.json|Claude Code-credentials|\b(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_GENAI_API_KEY|OPENROUTER_API_KEY|MISTRAL_API_KEY|GROQ_API_KEY|XAI_API_KEY|DEEPSEEK_API_KEY|AWS_BEARER_TOKEN_BEDROCK)\b|\bapiKeyHelper\b|\bprimaryApiKey\b|\boauthAccount\b|\b(auth status|login status|auth list)\b/;

/** An agent's program started by its name: never (a program named in a preset or a terminal is the user's own). */
const NAMED_AI_START = /\b(spawn|spawnSync|execFile|execFileSync|exec|execSync|startLineProcess)\(\s*["'`](claude|codex|gemini|opencode|cursor-agent|goose|qwen|aider|amp|crush|droid|copilot)["'`]/;

/** What may start a program at all (child_process, node-pty, Electron's utility process, the engine's line process). */
const STARTS = /(from |import\(|require\()["'](node:)?child_process["']|(from |import\(|require\()["']node-pty["']|\bstartLineProcess\(|\butilityProcess\.fork\(/;

/**
 * Every file that may start a program, with why it may. `ai`: it can start an agent's program, and does so only through
 * Mozel's engine (`AgentEngine.session()`), which refuses before any driver starts (`refuse`, checked below).
 */
const MAY_START: Record<string, { why: string; ai?: true; notPublic?: true }> = {
  'src/main/drag-picture.ts': { why: 'the system’s osascript, once on a drop, to read the drag pasteboard’s picture' },
  'src/main/first-run.ts': { why: 'Spotlight’s mdfind, on the first-run sheet only, to ask whether a host’s app is installed by its bundle id (never started)' },
  'src/main/agent/claude-driver.ts': { why: 'the engine’s driver of Claude Code', ai: true },
  'src/main/agent/codex-driver.ts': { why: 'the engine’s driver of Codex', ai: true },
  'src/main/agent/acp-driver.ts': { why: 'the engine’s driver of ACP agents', ai: true },
  'src/main/agent/line-process.ts': { why: 'the drivers’ process (starts what a driver names)', ai: true },
  'src/main/agent/keeper-client.ts': { why: 'starts Mozel’s own keeper (signed); the keeper runs Claude Code only on a run the engine starts', ai: true },
  'src/keeper/runs.ts': { why: 'the keeper’s run of Claude Code, on Mozel’s run.start only (the engine’s kept driver)', ai: true },
  'src/keeper/main.ts': { why: 'the keeper: caffeinate while a run is kept' },
  'src/keeper/notify.ts': { why: 'the keeper’s notifier (Mozel Alerts)' },
  'src/main/agent/behind.ts': { why: 'ps and lsof of what an agent left running' },
  'src/main/agent/index-lock.ts': { why: 'lsof of git’s index lock' },
  'src/main/agent/writer-lock.ts': { why: 'ps of a writer a lock names' },
  'src/main/agent/shell-env.ts': { why: 'the user’s login shell, for the user’s own environment (terminals, the user’s commands)' },
  'src/main/agenda.ts': { why: 'Mozel’s EventKit helper (Reminders, Calendar)' },
  'src/main/plugins.ts': { why: 'Claude Code’s `plugin` command on the user’s press (managing its files, not asking it): the user’s decision' },
  'src/main/mcp-resources.ts': { why: 'an MCP server of the user’s for a widget, after the user allowed it; no model, its sampling refused' },
  'src/main/app.ts': { why: 'git, gh, `open -a`, a `!` command in the user’s shell, and `<program> --version` for Settings (no model, no sign-in)' },
  'src/main/azure.ts': { why: 'the user’s az' },
  'src/main/forgejo.ts': { why: 'the user’s tea' },
  'src/main/gitlab.ts': { why: 'the user’s glab' },
  'src/main/pull-request.ts': { why: 'the user’s gh and other hosts’ programs' },
  'src/main/git.ts': { why: 'git' },
  'src/main/git-write.ts': { why: 'git' },
  'src/main/harness-history.ts': { why: 'git' },
  'src/main/dictation.ts': { why: 'the transcription program the user named in Settings' },
  'src/main/downloads.ts': { why: 'xattr (quarantine)' },
  'src/main/evals.ts': { why: 'an eval’s own check command' },
  'src/main/foreground.ts': { why: 'ps of a terminal’s foreground job' },
  'src/main/one-password.ts': { why: 'the user’s 1Password CLI, for the user’s own secrets' },
  'src/main/vaults.ts': { why: 'the user’s password managers, for the user’s own secrets' },
  'src/main/t3/link.ts': { why: '`open -b` T3 Code’s app, and T3’s own `t3 auth pairing create` on the user’s press (a pairing code of T3’s, no model)' },
  'src/main/host-kit/link.ts': { why: '`open -b` a host’s own app by its bundle id (the host kit’s, docs/decisions/0016-host-kit.md)' },
  'src/main/orca/link.ts': { why: '`open -b` Orca’s app' },
  'src/main/pty.ts': { why: 'terminals: the user’s shell, or a terminal preset the user opens' },
  'src/main/simulator.ts': { why: 'xcrun simctl' },
  'src/main/system-windows.ts': { why: 'osascript (the windows’ list)' },
  'src/main/window-text.ts': { why: 'osascript (a window’s text, by Accessibility)' },
  'src/main/widget-sources.ts': { why: 'gh, glab, ps, nettop for widgets' },
  'scripts/keeper-build.mjs': { why: 'build: codesign' },
  'scripts/package.mjs': { why: 'build: package, sign, notarize, smoke' },
  'scripts/release.mjs': { why: 'release' },
  'scripts/test-tmp.mjs': { why: 'tests: node --test in a temp folder of its own (npm test); ps for what a run left running' },
  'scripts/tour.mjs': { why: 'docs: screenshots with a stand-in' },
  'scripts/export-public.mjs': { why: 'release: git ls-files for the public export', notPublic: true },
};

test('no model’s API and no provider’s sign-in service is spoken to: their hosts appear nowhere in src/ or scripts/', () => {
  const found = [...sources()].flatMap(([file, text]) => (MODEL_HOSTS.test(text) ? [`${file}: ${MODEL_HOSTS.exec(text)![0]}`] : []));
  assert.deepEqual(found, []);
});

test('no AI credential and no provider’s login state is named: no credentials file, no key variable, no sign-in check', () => {
  const found = [...sources()].flatMap(([file, text]) => (CREDENTIAL_NAMES.test(text) ? [`${file}: ${CREDENTIAL_NAMES.exec(text)![0]}`] : []));
  assert.deepEqual(found, []);
});

/**
 * The agents' own session logs (`~/.claude/projects`, `~/.codex/sessions`, and since 2026-12-04 every agent CLI's:
 * `~/.gemini/tmp`, `~/.qwen/projects`, `~/.copilot/session-state`, OpenCode's `~/.local/share/opencode` database): who may name them, with why
 * (docs/SECURITY.md, "AI only through a host"): Mozel may read them for their token counts only (usage figures, model,
 * time, folder), never a message's words, never a credential, no network.
 */
const MAY_READ_LOGS: Record<string, string> = {
  'src/shared/agent-logs.ts': 'the token counts of a log line: usage figures, model, time and folder only',
  'src/main/agent-logs.ts': 'reads the logs as they grow for those counts, keeps counts and hashes only',
  'src/main/cli-sessions.ts': 'the sessions’ list for an import the user presses',
  'src/shared/harness.ts': 'the auto memory’s folder name under ~/.claude/projects (the harness map; no log is read)',
};
const NAMES_LOGS = /\.claude['"/, ]+projects|\.codex['"/, ]+sessions|\.gemini['"/, ]+tmp|\.qwen['"/, ]+projects|\.copilot['"/, ]+session-state|\.local['"/, ]+share['"/, ]+opencode/;

test('the agents’ session logs are named only where the list says why; the token reader takes usage fields only and starts nothing', () => {
  const files = sources();
  const naming = [...files].filter(([, text]) => NAMES_LOGS.test(text)).map(([file]) => file);
  assert.deepEqual(naming.filter((file) => !MAY_READ_LOGS[file]), [], 'a new file names the agents’ logs: put it on MAY_READ_LOGS with why');
  assert.deepEqual(Object.keys(MAY_READ_LOGS).filter((file) => !naming.includes(file)), []);
  for (const file of ['src/shared/agent-logs.ts', 'src/main/agent-logs.ts']) {
    const text = files.get(file)!;
    // No network, no program, no console output of what was read.
    assert.doesNotMatch(text, /\b(fetch|net\.request|https?\.request|WebSocket)\(|from ['"]node:(https?|net|child_process)['"]|console\.(log|info|debug)\(/, file);
  }
  // The reader takes these fields of a line and nothing else (shared/agent-logs.ts).
  const reader = files.get('src/shared/agent-logs.ts')!;
  const taken = [...reader.matchAll(/(?:record|message|usage|payload|info|advisor|u|row)\['([a-z_A-Z]+)'\]/g)].map((m) => m[1]!);
  // Every field the reader takes is taken through one of those names (a new variable would hide a field from this list).
  assert.deepEqual([...reader.matchAll(/\b([a-zA-Z]+)\['[a-z_A-Z]+'\]/g)].map((m) => m[1]!).filter((name) => !['record', 'message', 'usage', 'payload', 'info', 'advisor', 'u', 'row'].includes(name)), []);
  const allowed = new Set([
    'type', 'message', 'usage', 'timestamp', 'model', 'id', 'requestId', 'cwd', 'iterations', 'input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens', 'payload', 'response_id', 'info', 'total_token_usage', 'last_token_usage', 'total_tokens',
    // Gemini CLI, Qwen Code (2026-12-04).
    'tokens', 'total', 'input', 'output', 'thoughts', 'tool', 'messages', 'uuid', 'usageMetadata', 'totalTokenCount', 'promptTokenCount', 'candidatesTokenCount', 'thoughtsTokenCount',
    // OpenCode's rows: the columns main/agent-logs.ts asks for.
    'at', 'reasoning', 'cache_read', 'cache_write',
    // GitHub Copilot CLI's session start and shutdown.
    'data', 'context', 'modelMetrics', 'inputTokens', 'outputTokens',
  ]);
  assert.deepEqual([...new Set(taken)].filter((key) => !allowed.has(key)), []);
  // OpenCode's database is asked for these fields of a message's JSON and nothing else: its words never leave it.
  const main = files.get('src/main/agent-logs.ts')!;
  const asked = [...main.matchAll(/json_extract\(m\.data, '([^']+)'\)/g)].map((m) => m[1]!);
  assert.ok(asked.length > 0);
  const paths = new Set(['$.model.id', '$.modelID', '$.role', '$.time.completed', '$.path.cwd', '$.tokens.total', '$.tokens.input', '$.tokens.output', '$.tokens.reasoning', '$.tokens.cache.read', '$.tokens.cache.write']);
  assert.deepEqual([...new Set(asked)].filter((one) => !paths.has(one)), []);
  // Nothing else of a row's data is selected whole.
  assert.doesNotMatch(main, /SELECT[^;]*\bm\.data\s+AS|SELECT\s+\*/);
  assert.match(main, /new DatabaseSync\(file, \{ readOnly: true \}\)/);
});

test('every file that can start a program is on the list with its reason; none starts an agent’s program by its name', () => {
  const files = sources();
  const starting = [...files].filter(([, text]) => STARTS.test(text)).map(([file]) => file);
  assert.deepEqual(
    starting.filter((file) => !MAY_START[file]),
    [],
    'a new file starts programs: put it on MAY_START with why, or route its AI through the host',
  );
  // A file on the list that starts nothing any more leaves it (the list is the truth). One that is kept out of the public
  // repository may be absent.
  assert.deepEqual(
    Object.keys(MAY_START).filter((file) => !starting.includes(file) && !(MAY_START[file]!.notPublic && !files.has(file))),
    [],
  );
  assert.deepEqual([...files].flatMap(([file, text]) => (NAMED_AI_START.test(text) ? [`${file}: ${NAMED_AI_START.exec(text)![0]}`] : [])), []);
  // The one-shot asks start nothing: through the host only.
  assert.equal(STARTS.test(files.get('src/main/agent/once.ts')!), false);
});

test('the engine, the one way to an agent’s program left in Mozel, is made with its refusal, once, in app.ts', () => {
  const files = sources();
  const made = [...files].filter(([, text]) => /new AgentEngine\(/.test(text)).map(([file]) => file);
  assert.deepEqual(made, ['src/main/app.ts']);
  const app = files.get('src/main/app.ts')!;
  const block = app.slice(app.indexOf('new AgentEngine({'), app.indexOf('new AgentEngine({') + 2_000);
  assert.match(block, /\n\s+refuse: \(\) => ENGINE_STARTS_NOTHING,\n/);
  // A driver's session is started in one place: the engine's `session()`, behind the refusal (the keeper's run is asked
  // for by the kept driver, which only that place starts).
  const starts = [...files].filter(([, text]) => /\bdriver\.start\(\{/.test(text)).map(([file]) => file);
  assert.deepEqual(starts, ['src/main/agent/engine.ts']);
  const engine = files.get('src/main/agent/engine.ts')!;
  const session = engine.slice(engine.indexOf('private async session(live: Live)'), engine.indexOf('live.session = driver.start({'));
  assert.match(session, /const refused = this\.deps\.refuse\?\.\(\) \?\? null;\n\s+if \(refused\) \{\n\s+live\.problem = refused;\n\s+return null;/);
});

test('sent to with its refusal, the engine starts no driver and asks none for its models: the turn fails with the words', async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-refuse-')));
  const calls: string[] = [];
  const driver: AgentDriver = {
    id: 'claude',
    capabilities: { steer: false } as AgentDriver['capabilities'],
    start: () => {
      calls.push('start');
      throw new Error('a driver was started');
    },
    catalog: () => {
      calls.push('catalog');
      return Promise.resolve(EMPTY_CATALOG);
    },
  };
  const engine = new AgentEngine({
    dir,
    presets: () => [{ id: 'p', name: 'Claude Code', command: '/bin/echo', args: [], driver: 'claude' }],
    drivers: { claude: driver },
    environment: () => Promise.resolve({}),
    find: (command) => Promise.resolve(command),
    event: () => undefined,
    changed: () => undefined,
    refuse: () => ENGINE_STARTS_NOTHING,
  });
  await engine.load();
  const thread = engine.create({ presetId: 'p', cwd: dir, title: 'An old conversation' });
  await engine.send(thread.id, { text: 'go on' }).catch(() => undefined);
  for (let i = 0; i < 200 && engine.thread(thread.id)?.turns.at(-1)?.status !== 'failed'; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(engine.thread(thread.id)?.turns.at(-1)?.error, ENGINE_STARTS_NOTHING);
  assert.deepEqual(await engine.catalog('p'), { ...EMPTY_CATALOG });
  assert.deepEqual(calls, []);
  await engine.shutdown();
});

/**
 * No provider is asked for plan usage: no file names a provider's login (its Keychain item, its credentials or auth
 * file) or a provider's usage endpoint. Plan usage comes only as the hosts and the session logs report it.
 */
test('no provider is asked for plan usage: no login of a provider and no usage endpoint is named anywhere', () => {
  const NAMES = /Claude Code-credentials|\.credentials\.json|["'`/]auth\.json\b|claudeAiOauth|api\.anthropic\.com|chatgpt\.com\/backend-api|\/api\/oauth\/usage|\/wham\/usage|ChatGPT-Account-Id|anthropic-beta|oauth-2025-04-20/;
  assert.deepEqual([...sources()].flatMap(([file, text]) => (NAMES.test(text) ? [`${file}: ${NAMES.exec(text)![0]}`] : [])), []);
});
