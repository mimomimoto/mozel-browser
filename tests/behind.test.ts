import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Behind, cimDate, etimeSeconds, leftBy, parseLsof, parsePs, parseWindowsListeners, parseWindowsProcs, programName, readTail, shellCommand, shellWord, shownCommand, WIN_LISTENERS, WIN_PROCS, windowsShellCommand } from '../src/main/agent/behind.ts';
import type { BehindProcess } from '../src/shared/agent.ts';

// Claude Code's own shell line, as `ps` showed it in a real session (paths shortened): the command is the word after eval.
const CLAUDE_LINE = `/bin/zsh -c source /Users/u/.claude/shell-snapshots/snapshot-zsh-1-x.sh 2>/dev/null || true && setopt NO_EXTENDED_GLOB 2>/dev/null || true && { \\builtin unalias -- 'which'; } >/dev/null 2>&1 || true && eval 'npm run dev -- --port 5173 | sed -E '"'"'s|a|b|'"'"'' && pwd -P >| /tmp/claude-f1b2-cwd`;

test('what ps prints is read: how long, which terminal, the whole line', () => {
  assert.equal(etimeSeconds('00:05'), 5);
  assert.equal(etimeSeconds('01:02:03'), 3_723);
  assert.equal(etimeSeconds('2-03:04:05'), 2 * 86_400 + 3 * 3_600 + 4 * 60 + 5);
  assert.equal(etimeSeconds('soon'), null);
  const procs = parsePs([
    '  100     1   100    10:00 ??       claude --output-format stream-json',
    '  105   100   105    05:00 ??       /bin/zsh -c eval \'npm run dev\'',
    '  107   100   100    03:20 ttys004  npm run watch',
    '  108   100   100    03:20 ?        node server.js',
    'garbage',
  ].join('\n'));
  assert.deepEqual(procs.map((p) => [p.pid, p.ppid, p.pgid, p.seconds, p.tty]), [[100, 1, 100, 600, null], [105, 100, 105, 300, null], [107, 100, 100, 200, 'ttys004'], [108, 100, 100, 200, null]]);
  assert.equal(procs[0]!.command, 'claude --output-format stream-json');
});

test('the command a shell line runs: Claude Code wraps it in eval, Codex passes it to -lc, a sandbox may stand before', () => {
  assert.equal(shellCommand(CLAUDE_LINE), `npm run dev -- --port 5173 | sed -E 's|a|b|'`);
  assert.equal(shellCommand('/bin/zsh -lc npm run dev'), 'npm run dev');
  assert.equal(shellCommand('/bin/bash -c -l source x && eval \'a b\' && pwd -P >| /tmp/f'), 'a b');
  assert.equal(shellCommand('/usr/bin/sandbox-exec -p (version 1)(deny default) -- /bin/zsh -lc cargo watch'), 'cargo watch');
  assert.equal(shellCommand('sh -c python3 -m http.server'), 'python3 -m http.server');
  // No shell, or a shell given no command.
  assert.equal(shellCommand('node server.js'), null);
  assert.equal(shellCommand('/usr/bin/ssh -c aes128-ctr host'), null);
  assert.equal(shellCommand('/bin/zsh -l'), null);
  assert.equal(shellCommand('/bin/zsh'), null);
  assert.equal(shellWord(`'it'"'"'s' rest`), "it's");
  assert.equal(shellWord(`"a \\"b\\""`), 'a "b"');
  assert.equal(shellWord(`'open`), null);
  assert.equal(programName('node /opt/lib/codex/bin/codex.js app-server'), 'codex');
  assert.equal(programName('/opt/lib/codex/vendor/aarch64-apple-darwin/codex/codex app-server'), 'codex');
  assert.equal(programName('claude --print'), 'claude');
});

// A Claude Code process, ten minutes old, with its descendants.
const TREE = parsePs([
  '  100     1   100    10:00 ??       claude --output-format stream-json',
  // Its own: a helper, an MCP server started with npx (and the shell npx runs it in), a shell started with the program.
  '  101   100   100    09:58 ??       caffeinate -i -w 100',
  '  102   100   100    09:59 ??       node /opt/npm/bin/npx-cli.js -y @modelcontextprotocol/server-memory',
  '  103   102   100    09:59 ??       sh -c mcp-server-memory',
  '  104   100   104    09:59 ??       /bin/zsh -c source s.sh && eval \'echo first\' && pwd -P >| /tmp/c',
  // Left by the agent: a server started through its shell (with the server under it), a command in its own terminal.
  '  105   100   105    05:00 ??       /bin/zsh -c source s.sh && eval \'npm run dev\' && pwd -P >| /tmp/c',
  '  106   105   105    04:59 ??       node /work/node_modules/.bin/vite',
  '  107   100   107    03:20 ttys004  npm run watch',
  // Not the agent's.
  '  300     1   300    10:00 ??       /bin/zsh -lc npm start',
  // Codex: its wrapper, its binary under it, and a command its binary runs in a shell.
  '  200     1   200    08:20 ??       node /opt/lib/codex/bin/codex.js app-server',
  '  201   200   200    08:20 ??       /opt/lib/codex/vendor/codex/codex app-server',
  '  202   201   202    01:40 ??       /bin/zsh -lc npm start',
].join('\n'));

test('what an agent left running: its shell and terminal commands, not its own helpers, servers or start, nor anyone else\'s', () => {
  assert.deepEqual(leftBy(TREE, 100).map(({ proc, command }) => [proc.pid, command]), [[105, 'npm run dev'], [107, 'npm run watch']]);
  assert.deepEqual(leftBy(TREE, 200).map(({ proc, command }) => [proc.pid, command]), [[202, 'npm start']]);
  assert.deepEqual(leftBy(TREE, 999), []);
});

test('the ports each process listens on, from lsof', () => {
  const ports = parseLsof('p105\nf20\nn*:5173\nf21\nn[::1]:5173\np106\nf3\nn127.0.0.1:24678\nnbogus\n');
  assert.deepEqual([...ports], [[105, [5173]], [106, [24678]]]);
});

test('the watcher: found when a turn ends, ports from its whole tree, stopped with its group, gone when its process is', async () => {
  let ps = TREE.map((p) => `${p.pid} ${p.ppid} ${p.pgid} ${Math.floor(p.seconds / 60)}:${String(p.seconds % 60).padStart(2, '0')} ${p.tty ?? '??'} ${p.command}`).join('\n');
  const told: Array<[string, BehindProcess[]]> = [];
  const signals: Array<[number, string]> = [];
  const now = 1_000_000_000;
  const behind = new Behind({
    pidOf: (threadId) => (threadId === 't1' ? 100 : null),
    changed: (threadId, list) => told.push([threadId, list]),
    run: (file) => Promise.resolve(file.endsWith('ps') ? ps : 'p106\nf3\nn*:5173\n'),
    kill: (pid, signal) => void signals.push([pid, signal]),
    now: () => now,
    everyMs: 60_000,
  });
  await behind.turnEnded('t1');
  assert.equal(behind.holds('t1'), true);
  assert.deepEqual(behind.list('t1'), [
    { pid: 105, command: 'npm run dev', since: now - 300_000, ports: [5173], output: false, stopping: false },
    { pid: 107, command: 'npm run watch', since: now - 200_000, ports: [], output: false, stopping: false },
  ]);
  assert.equal(told.length, 1);
  // Nothing new: nothing reported again. Another conversation without a program finds nothing.
  await behind.turnEnded('t1');
  await behind.turnEnded('t2');
  assert.equal(told.length, 1);
  assert.equal(behind.holds('t2'), false);
  // Stop: the process group it leads, then each process of its tree, deepest first; reported at once as stopping.
  await behind.stop('t1', 105);
  assert.deepEqual(signals, [[-105, 'SIGTERM'], [106, 'SIGTERM'], [105, 'SIGTERM']]);
  assert.deepEqual(told.at(-1), [
    't1',
    [
      { pid: 105, command: 'npm run dev', since: now - 300_000, ports: [5173], output: false, stopping: true },
      { pid: 107, command: 'npm run watch', since: now - 200_000, ports: [], output: false, stopping: false },
    ],
  ]);
  // Gone: it leaves the list at the next check.
  ps = ps
    .split('\n')
    .filter((line) => !/^10[56] /.test(line))
    .join('\n');
  await behind.reported('t1', []);
  assert.deepEqual(told.at(-1), ['t1', [{ pid: 107, command: 'npm run watch', since: now - 200_000, ports: [], output: false, stopping: false }]]);
  // The pid was reused by a later process: not the one left running, so nothing is sent to it.
  ps = ps.replace(/^107 100 107 3:20/m, '107 100 107 0:02');
  signals.length = 0;
  await behind.turnEnded('t2');
  await behind.stop('t1', 107);
  assert.deepEqual(signals, []);
  assert.equal(behind.holds('t1'), false);
  assert.deepEqual(told.at(-1), ['t1', []]);
});

test('a first turn that leaves nothing does not stop what a later turn leaves from being told', async () => {
  let ps = '  100     1   100    10:00 ??       claude --output-format stream-json\n';
  const told: Array<[string, BehindProcess[]]> = [];
  const behind = new Behind({
    pidOf: () => 100,
    changed: (threadId, list) => told.push([threadId, list]),
    run: (file) => Promise.resolve(file.endsWith('ps') ? ps : ''),
    kill: () => undefined,
    now: () => 1_000_000_000,
    everyMs: 60_000,
  });
  await behind.turnEnded('t1');
  assert.deepEqual(told, []);
  ps += '  105   100   105    05:00 ??       /bin/zsh -c source s.sh && eval \'sleep 300\' && pwd -P >| /tmp/c\n';
  await behind.turnEnded('t1');
  assert.deepEqual(told, [['t1', [{ pid: 105, command: 'sleep 300', since: 1_000_000_000 - 300_000, ports: [], output: false, stopping: false }]]]);
});

test('what the agent reports running behind: found while its turn runs, its output read, Stop asks the agent first and Mozel ends it only if it stays', async () => {
  const ps = TREE.map((p) => `${p.pid} ${p.ppid} ${p.pgid} ${Math.floor(p.seconds / 60)}:${String(p.seconds % 60).padStart(2, '0')} ${p.tty ?? '??'} ${p.command}`).join('\n');
  const signals: Array<[number, string]> = [];
  const asked: string[] = [];
  let program = 100;
  const behind = new Behind({
    pidOf: () => program,
    changed: () => undefined,
    run: (file) => Promise.resolve(file.endsWith('ps') ? ps : ''),
    kill: (pid, signal) => void signals.push([pid, signal]),
    now: () => 1_000_000_000,
    everyMs: 60_000,
    stopTask: (_threadId, taskId) => (asked.push(taskId), true),
    taskOutput: (_threadId, taskId) => Promise.resolve(taskId === 'b1' ? { text: '\u001b[32mready\u001b[0m\r\n10%\r100%\nhttp://localhost:5173/\n', cut: true } : null),
    stopWaitMs: 30,
  });
  // Reported during the turn: the named command is found at once (whatever its spacing); the turn's other processes wait for its end.
  await behind.reported('t1', [{ id: 'b1', command: 'npm  run dev', description: 'Dev server', output: true }]);
  assert.deepEqual(behind.list('t1').map((p) => [p.pid, p.output, p.stopping]), [[105, true, false]]);
  await behind.turnEnded('t1');
  assert.deepEqual(behind.list('t1').map((p) => [p.pid, p.output]), [[105, true], [107, false]]);
  // Its output as a terminal shows it; a process the agent does not report has none.
  assert.deepEqual(await behind.output('t1', 105), { text: 'ready\n100%\nhttp://localhost:5173/', cut: true });
  assert.equal(await behind.output('t1', 107), null);
  // Stop asks the agent; nothing is signalled during its grace period, and the line reads stopping. A second press adds nothing.
  await behind.stop('t1', 105);
  await behind.stop('t1', 105);
  assert.deepEqual(asked, ['b1']);
  assert.deepEqual(signals, []);
  assert.deepEqual(behind.list('t1').map((p) => [p.pid, p.stopping]), [[105, true], [107, false]]);
  // The agent did not end it: after the grace period Mozel does, the group and then the tree.
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(signals, [[-105, 'SIGTERM'], [106, 'SIGTERM'], [105, 'SIGTERM']]);
  // A process the agent does not report is ended by Mozel at once.
  signals.length = 0;
  await behind.stop('t1', 107);
  assert.deepEqual(asked, ['b1']);
  assert.deepEqual(signals, [[-107, 'SIGTERM'], [107, 'SIGTERM']]);
  // A report from a program that has exited names nothing for the next one, even a command with the same text.
  let seen = ps
    .split('\n')
    .filter((line) => !/^20[0-2] /.test(line))
    .join('\n');
  const fresh = new Behind({ pidOf: () => program, changed: () => undefined, run: (file) => Promise.resolve(file.endsWith('ps') ? seen : ''), kill: () => undefined, now: () => 1_000_000_000, everyMs: 60_000 });
  await fresh.reported('t9', [{ id: 'b1', command: 'npm start', description: '', output: true }]);
  assert.deepEqual(fresh.list('t9'), []);
  program = 200;
  seen = ps;
  await fresh.turnEnded('t9');
  assert.deepEqual(fresh.list('t9').map((p) => [p.pid, p.output]), [[202, false]]);
});

test('a command as Codex names it is matched to its process without the login shell around it (Zeron\'s rule)', async () => {
  assert.equal(shownCommand("/usr/bin/zsh -lc 'npm run dev'"), 'npm run dev');
  assert.equal(shownCommand("/bin/bash -lc 'echo '\\''hi'\\'' && sleep 5'"), "echo 'hi' && sleep 5");
  assert.equal(shownCommand('bash -c "cargo watch"'), 'cargo watch');
  assert.equal(shownCommand('echo beta'), 'echo beta');
  assert.equal(shownCommand("python -c 'print(1)'"), "python -c 'print(1)'");
  const ps = TREE.map((p) => `${p.pid} ${p.ppid} ${p.pgid} ${Math.floor(p.seconds / 60)}:${String(p.seconds % 60).padStart(2, '0')} ${p.tty ?? '??'} ${p.command}`).join('\n');
  const behind = new Behind({ pidOf: () => 200, changed: () => undefined, run: (file) => Promise.resolve(file.endsWith('ps') ? ps : ''), kill: () => undefined, now: () => 1_000_000_000, everyMs: 60_000 });
  await behind.reported('t1', [{ id: 'item_1', command: "/bin/zsh -lc 'npm start'", description: '', output: true }]);
  assert.deepEqual(behind.list('t1').map((p) => [p.pid, p.command, p.output]), [[202, 'npm start', true]]);
});

test('the end of a file, from its first whole line', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'behind-tail-'));
  const file = path.join(dir, 'b1.output');
  writeFileSync(file, 'first line\nsecond\nthird\n');
  assert.deepEqual(await readTail(file), { text: 'first line\nsecond\nthird\n', cut: false });
  assert.deepEqual(await readTail(file, 10), { text: 'third\n', cut: true });
  assert.equal(await readTail(path.join(dir, 'none.output')), null);
  assert.equal(await readTail('relative.output'), null);
  assert.equal(await readTail(dir), null);
});

test('what a command left running prints is withheld, as in the conversation, when the command prints secrets by nature', async () => {
  const ps = ['  100     1   100    10:00 ??       claude --output-format stream-json', "  205   100   205    01:00 ??       /bin/zsh -c source s.sh && eval 'printenv; sleep 300' && pwd -P >| /tmp/c"].join('\n');
  let read = 0;
  const behind = new Behind({
    pidOf: () => 100,
    changed: () => undefined,
    run: (file) => Promise.resolve(file.endsWith('ps') ? ps : ''),
    kill: () => undefined,
    now: () => 1_000_000_000,
    everyMs: 60_000,
    taskOutput: () => {
      read += 1;
      return Promise.resolve({ text: 'GITHUB_TOKEN=ghp_xyz\n', cut: false });
    },
  });
  await behind.reported('t1', [{ id: 'b9', command: 'printenv; sleep 300', description: 'Env, then wait', output: true }]);
  assert.deepEqual(behind.list('t1').map((p) => p.pid), [205]);
  const tail = await behind.output('t1', 205);
  assert.equal(tail?.text.startsWith('Not kept: this command prints secrets.'), true);
  assert.equal(JSON.stringify(tail).includes('ghp_xyz'), false);
  assert.equal(read, 0, 'not even read');
});

test('Windows: the processes from PowerShell, the shells agents use there, the ports, and a stop by taskkill (not tried on Windows)', async () => {
  const now = 2_000_000_000_000;
  // PowerShell 5.1 writes a CIM date as /Date(ms)/, PowerShell 7 as an ISO time.
  assert.equal(cimDate('/Date(1999999700000)/'), 1_999_999_700_000);
  assert.equal(cimDate('2033-05-18T03:33:20.000Z'), 2_000_000_000_000);
  assert.equal(cimDate({ value: '/Date(5)/' }), 5);
  assert.equal(cimDate(null), null);
  const procs = JSON.stringify([
    { ProcessId: 100, ParentProcessId: 9, CreationDate: `/Date(${now - 600_000})/`, CommandLine: '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\a\\claude\\cli.js' },
    { ProcessId: 105, ParentProcessId: 100, CreationDate: `/Date(${now - 300_000})/`, CommandLine: '"C:\\Program Files\\Git\\bin\\bash.exe" -c "npm run dev"' },
    { ProcessId: 106, ParentProcessId: 105, CreationDate: `/Date(${now - 299_000})/`, CommandLine: 'node vite.js' },
    { ProcessId: 107, ParentProcessId: 100, CreationDate: `/Date(${now - 200_000})/`, CommandLine: 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -Command "npm run watch"' },
    { ProcessId: 108, ParentProcessId: 100, CreationDate: `/Date(${now - 100_000})/`, CommandLine: 'cmd.exe /c python -m http.server' },
    { ProcessId: 109, ParentProcessId: 100, CreationDate: `/Date(${now - 599_000})/`, CommandLine: 'node mcp-server.js' },
    { ProcessId: 'x', ParentProcessId: 1 },
  ]);
  assert.deepEqual(parseWindowsProcs(procs, now).map((proc) => [proc.pid, proc.ppid, proc.pgid, proc.seconds, proc.tty]), [[100, 9, 100, 600, null], [105, 100, 105, 300, null], [106, 105, 106, 299, null], [107, 100, 107, 200, null], [108, 100, 108, 100, null], [109, 100, 109, 599, null]]);
  // A single row arrives as an object, not a list; empty output is an empty list.
  assert.equal(parseWindowsProcs(JSON.stringify({ ProcessId: 4, ParentProcessId: 0, CreationDate: '/Date(0)/', CommandLine: null }), now)[0]!.command, '');
  assert.deepEqual(parseWindowsProcs('', now), []);
  assert.equal(windowsShellCommand('"C:\\Program Files\\Git\\bin\\bash.exe" -c "npm run dev"'), 'npm run dev');
  assert.equal(windowsShellCommand('pwsh -c npm test'), 'npm test');
  assert.equal(windowsShellCommand('CMD.EXE /C dir'), 'dir');
  assert.equal(windowsShellCommand('node vite.js'), null);
  assert.deepEqual(parseWindowsListeners(JSON.stringify([{ OwningProcess: 106, LocalPort: 5173 }, { OwningProcess: 106, LocalPort: 5173 }, { OwningProcess: 108, LocalPort: 8000 }])), new Map([[106, [5173]], [108, [8000]]]));
  // What the agent's shells started after it and still runs is left behind; its own helper (started with it) is not.
  assert.deepEqual(leftBy(parseWindowsProcs(procs, now), 100, true).map(({ proc, command }) => [proc.pid, command]), [[105, 'npm run dev'], [107, 'npm run watch'], [108, 'python -m http.server']]);

  const calls: Array<[string, string[]]> = [];
  const behind = new Behind({
    platform: 'win32',
    pidOf: () => 100,
    changed: () => undefined,
    run: (file, args) => {
      calls.push([file, args]);
      if (file === 'powershell.exe' && args.join(' ') === WIN_PROCS.join(' ')) return Promise.resolve(procs);
      if (file === 'powershell.exe' && args.join(' ') === WIN_LISTENERS.join(' ')) return Promise.resolve(JSON.stringify([{ OwningProcess: 106, LocalPort: 5173 }]));
      return Promise.resolve('');
    },
    now: () => now,
    everyMs: 60_000,
    stopWaitMs: 0,
  });
  await behind.turnEnded('t1');
  assert.deepEqual(behind.list('t1').map((proc) => [proc.pid, proc.command, proc.ports]), [[105, 'npm run dev', [5173]], [107, 'npm run watch', []], [108, 'python -m http.server', []]]);
  calls.length = 0;
  await behind.stop('t1', 105);
  assert.deepEqual(calls.find(([file]) => file === 'taskkill'), ['taskkill', ['/PID', '105', '/T']]);
  await behind.shutdown?.();
});
