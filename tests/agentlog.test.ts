import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeLines, defaultLogFile, parseLine, projectKey, stateFor } from '../src/main/agentlog.ts';

test('hook log lines parse into events; bad lines are ignored', () => {
  const event = parseLine('{"ts": "2026-11-09T22:17:37+0000", "event": "PreToolUse", "session": "eabaf909", "project": "apps/mozel", "tool": "Bash", "detail": "npm test"}');
  assert.ok(event);
  assert.equal(event.event, 'PreToolUse');
  assert.equal(event.project, 'apps/mozel');
  assert.equal(event.tool, 'Bash');
  assert.equal(new Date(event.ts).getUTCHours(), 22);
  assert.equal(parseLine('not json'), null);
  assert.equal(parseLine('{"event": 1}'), null);
});

test('events map to agent phases: tools, thinking, waiting, done', () => {
  const at = Date.parse('2026-11-09T22:17:37Z');
  const base = { ts: at, session: 's', project: 'apps/mozel', tool: '', detail: '' };
  assert.deepEqual(stateFor({ ...base, event: 'PreToolUse', tool: 'Edit', detail: 'state.ts' }), { phase: 'tool', tool: 'Edit', detail: 'state.ts', at });
  assert.equal(stateFor({ ...base, event: 'PostToolUse' })?.phase, 'thinking');
  assert.equal(stateFor({ ...base, event: 'UserPromptSubmit' })?.phase, 'thinking');
  assert.equal(stateFor({ ...base, event: 'Stop' })?.phase, 'waiting');
  assert.equal(stateFor({ ...base, event: 'Notification', detail: 'Permission needed' })?.detail, 'Permission needed');
  assert.equal(stateFor({ ...base, event: 'SessionEnd' })?.phase, 'done');
  assert.equal(stateFor({ ...base, event: 'SomethingElse' }), null);
});

test('projectKey matches the hook logger: the last two path segments', () => {
  assert.equal(projectKey('/Users/me/work/apps/mozel'), 'apps/mozel');
  assert.equal(projectKey('/tmp/x/'), 'tmp/x');
  assert.equal(projectKey('/'), '');
});

test('a line that is still being written waits for the next look', () => {
  const whole = '{"event":"Stop","project":"apps/mozel"}\n{"event":"PreToolUse","project":"apps/mozel"}\n';
  const half = '{"event":"Notification","proj';
  const first = completeLines(Buffer.from(whole + half, 'utf8'));
  assert.deepEqual(first.lines.map((line) => parseLine(line)?.event), ['Stop', 'PreToolUse']);
  assert.equal(first.consumed, Buffer.byteLength(whole), 'the half line is not taken: it is read again when it is whole');
  // The rest arrives: read from where the whole lines ended.
  const rest = 'ect":"apps/mozel","detail":"日本語"}\n';
  const second = completeLines(Buffer.from(half + rest, 'utf8'));
  assert.equal(parseLine(second.lines[0]!)?.event, 'Notification');
  assert.equal(parseLine(second.lines[0]!)?.detail, '日本語');
  assert.equal(second.consumed, Buffer.byteLength(half + rest));
  // Nothing whole yet; and a "line" of a megabyte is not one of the log's.
  assert.deepEqual(completeLines(Buffer.from(half)), { lines: [], consumed: 0 });
  assert.deepEqual(completeLines(Buffer.alloc(1_000_001, 0x61)), { lines: [], consumed: 1_000_001 });
});

test('the hook log is off unless MOZEL_AGENT_LOG_DIR names its folder', () => {
  const before = process.env['MOZEL_AGENT_LOG_DIR'];
  try {
    delete process.env['MOZEL_AGENT_LOG_DIR'];
    assert.equal(defaultLogFile(), null);
    process.env['MOZEL_AGENT_LOG_DIR'] = '/tmp/agent-log';
    assert.equal(defaultLogFile(), '/tmp/agent-log/events.jsonl');
  } finally {
    if (before === undefined) delete process.env['MOZEL_AGENT_LOG_DIR'];
    else process.env['MOZEL_AGENT_LOG_DIR'] = before;
  }
});
