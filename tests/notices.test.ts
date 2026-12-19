import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceNotice, cycleNotice, dropNotice, keepNotices, NO_NOTICES, pushNotice, type Notices } from '../src/shared/notices.ts';
import { ANSWER_MIN_MS, answered, awaitsReply, finishedWork, replyHeadline, sessionStatus, wentQuiet } from '../src/shared/session-status.ts';

test('the first session that needs the user takes the strip, later ones queue, none twice', () => {
  let n = pushNotice(NO_NOTICES, 'a');
  assert.deepEqual(n, { current: 'a', queue: [] });
  n = pushNotice(n, 'b');
  n = pushNotice(n, 'c');
  n = pushNotice(n, 'b');
  n = pushNotice(n, 'a');
  assert.deepEqual(n, { current: 'a', queue: ['b', 'c'] });
});

test('dismissing or timing out hands the strip to the next in line, then leaves', () => {
  let n: Notices = { current: 'a', queue: ['b', 'c'] };
  n = advanceNotice(n);
  assert.deepEqual(n, { current: 'b', queue: ['c'] });
  n = advanceNotice(advanceNotice(n));
  assert.deepEqual(n, NO_NOTICES);
  assert.deepEqual(advanceNotice(NO_NOTICES), NO_NOTICES);
});

test('a session that stops needing the user leaves the strip or the line', () => {
  const n: Notices = { current: 'a', queue: ['b', 'c'] };
  assert.deepEqual(dropNotice(n, 'b'), { current: 'a', queue: ['c'] });
  assert.deepEqual(dropNotice(n, 'a'), { current: 'b', queue: ['c'] });
  assert.equal(dropNotice(n, 'x'), n, 'unknown ids change nothing');
  assert.deepEqual(keepNotices(n, new Set(['c'])), { current: 'c', queue: [] });
  assert.deepEqual(keepNotices(n, new Set()), NO_NOTICES);
  assert.equal(keepNotices(n, new Set(['a', 'b', 'c'])), n, 'nothing to drop keeps the same object');
});

test('the keyboard walks through the sessions that need the user and wraps around', () => {
  const waiting = ['a', 'b', 'c'];
  let n = cycleNotice(NO_NOTICES, waiting);
  assert.equal(n.current, 'a');
  n = cycleNotice(n, waiting);
  assert.equal(n.current, 'b');
  n = cycleNotice(cycleNotice(n, waiting), waiting);
  assert.equal(n.current, 'a', 'wraps after the last');
  assert.deepEqual(cycleNotice({ current: 'a', queue: ['b', 'gone'] }, ['a', 'b']), { current: 'b', queue: [] }, 'the shown one leaves the line; ended sessions too');
  assert.deepEqual(cycleNotice({ current: 'a', queue: [] }, []), NO_NOTICES, 'nobody waits: the strip goes away');
});

test('a session says the same thing on the Sessions page and in the strip', () => {
  const base = { status: 'idle' as const, exitCode: null, agent: null };
  assert.deepEqual(sessionStatus(base, false), { text: 'idle', tone: 'idle' });
  assert.deepEqual(sessionStatus(base, true), { text: 'waiting for you', tone: 'attention' });
  assert.deepEqual(sessionStatus({ ...base, status: 'exited', exitCode: 2 }, true), { text: 'ended · exit 2', tone: 'exited' });
  const agent = (phase: 'thinking' | 'tool' | 'waiting' | 'done', detail: string | null = null, tool: string | null = null) => ({ ...base, agent: { phase, tool, detail, at: 0 } });
  assert.deepEqual(sessionStatus(agent('thinking'), false), { text: 'thinking', tone: 'running' });
  assert.deepEqual(sessionStatus(agent('tool', 'npm test', 'Bash'), false), { text: 'Bash · npm test', tone: 'running' });
  assert.deepEqual(sessionStatus(agent('waiting', 'Claude needs your permission to use Bash'), false), { text: 'waiting for you · Claude needs your permission to use Bash', tone: 'attention' });
  assert.deepEqual(sessionStatus(agent('waiting', 'Session started'), false), { text: 'waiting for you', tone: 'attention' });
  assert.deepEqual(sessionStatus(agent('done'), false), { text: 'session ended', tone: 'idle' });
});

test('only an AI that has answered brings the strip up; a shell back at its prompt never does', () => {
  // This streak of output ran from 4 000 to 10 000.
  const quiet = { status: 'idle' as const, agent: null, ai: null as string | null, lastOutputAt: 10_000, runningSince: 4_000 };
  const busy = { ...quiet, status: 'running' as const };
  const codex = { ai: 'codex' };
  // No hooks: an AI CLI holds the terminal and its output went quiet after a real streak.
  assert.equal(answered({ ...busy, ...codex }, { ...quiet, ...codex }), true);
  // The same quiet from a shell, or from another program in it: not an answer.
  assert.equal(answered(busy, quiet), false);
  // An echo or a redraw is shorter than an answer.
  assert.equal(answered({ ...busy, ...codex }, { ...quiet, ...codex, runningSince: 10_000 - ANSWER_MIN_MS + 1 }), false);
  // It was already quiet, it is unknown so far, or it has ended.
  assert.equal(answered({ ...quiet, ...codex }, { ...quiet, ...codex }), false);
  assert.equal(answered(undefined, { ...quiet, ...codex }), false);
  assert.equal(answered({ ...busy, ...codex }, { ...quiet, ...codex, status: 'exited' }), false);

  // Hooks: it stopped working (a reply) or asks (a permission), coming from work.
  const hooked = (phase: 'thinking' | 'tool' | 'waiting' | 'done', detail: string | null = null) => ({ ...busy, ai: 'claude', agent: { phase, tool: null, detail, at: 0 } });
  assert.equal(answered(hooked('thinking'), hooked('waiting')), true);
  assert.equal(answered(hooked('tool'), hooked('waiting', 'Needs your permission to use Bash')), true);
  // Waiting already (an idle reminder), a session that only just started, or still at work: nothing new.
  assert.equal(answered(hooked('waiting'), hooked('waiting', 'Waiting for your input')), false);
  assert.equal(answered(undefined, hooked('waiting', 'Session started')), false);
  assert.equal(answered(hooked('done'), hooked('waiting')), false);
  assert.equal(answered(hooked('thinking'), hooked('tool')), false);
  // With hooks the output going quiet says nothing by itself: the agent may be thinking in silence.
  assert.equal(answered(hooked('thinking'), { ...hooked('thinking'), status: 'idle' }), false);
  // Hook state on a terminal that no AI holds (the log names a folder): not an answer from there.
  assert.equal(answered({ ...hooked('thinking'), ai: null }, { ...hooked('waiting'), ai: null }), false);

  // "Went quiet" is the wider net: any AI terminal that stops printing, so that a menu on its screen can be found.
  assert.equal(wentQuiet(hooked('thinking'), { ...hooked('thinking'), status: 'idle' }), true);
  assert.equal(wentQuiet({ ...busy, ...codex }, { ...quiet, ...codex }), true);
  assert.equal(wentQuiet(busy, quiet), false, 'a shell is nobody');
  assert.equal(wentQuiet({ ...quiet, ...codex }, { ...quiet, ...codex }), false);
});

test('the strip says what the hooks say it asks, that it asks, that it replied, or nothing', () => {
  const waiting = (detail: string | null) => ({ agent: { phase: 'waiting' as const, tool: null, detail, at: 0 } });
  // News without hooks, or a hook that only said "stopped".
  assert.equal(replyHeadline({ agent: null }, true, false), 'replied');
  assert.equal(replyHeadline(waiting(null), true, false), 'replied');
  // The hook's own words, when no menu on the screen says it better.
  assert.equal(replyHeadline(waiting('Claude needs your attention'), true, false), 'Claude needs your attention');
  assert.equal(replyHeadline(waiting('Claude needs your permission'), true, true), 'asks');
  // It has only just started (that mark is not news), whether called by hand or not.
  assert.equal(replyHeadline(waiting('Session started'), false, false), '');
  assert.equal(replyHeadline(waiting('Session started'), true, false), '');
  // A menu on the screen is a question, with or without news.
  assert.equal(replyHeadline({ agent: null }, false, true), 'asks');
  assert.equal(replyHeadline({ agent: { phase: 'thinking', tool: null, detail: null, at: 0 } }, false, true), 'asks');
  // Called with ⌘J for an AI that simply waits: no verb.
  assert.equal(replyHeadline({ agent: null }, false, false), '');
});

test('an AI can take a reply when it holds the terminal and is not at work', () => {
  const base = { status: 'idle' as const, agent: null, ai: 'codex' as string | null };
  assert.equal(awaitsReply(base), true);
  assert.equal(awaitsReply({ ...base, status: 'running' }), false);
  assert.equal(awaitsReply({ ...base, ai: null }), false, 'a shell');
  assert.equal(awaitsReply({ ...base, status: 'exited' }), false);
  // Hooks that say it waits are enough, also while something is still being drawn.
  assert.equal(awaitsReply({ ...base, status: 'running', agent: { phase: 'waiting', tool: null, detail: null, at: 0 } }), true);
  // At work according to its hooks and drawing: at work.
  assert.equal(awaitsReply({ ...base, status: 'running', agent: { phase: 'thinking', tool: null, detail: null, at: 0 } }), false);
  // "Thinking" according to its hooks but quiet: it waits (hooks say nothing when a permission is declined).
  assert.equal(awaitsReply({ ...base, agent: { phase: 'thinking', tool: null, detail: null, at: 0 } }), true);
});

test('a shell that finished something out of view gets its mark; one that only printed its prompt does not', () => {
  const running = { status: 'running' as const };
  // Nothing was ever asked of it: the quiet after its first prompt is not news.
  assert.equal(finishedWork(running, { status: 'idle', ai: null, lastSubmitAt: 0 }), false);
  // A line was sent: what went quiet is a command.
  assert.equal(finishedWork(running, { status: 'idle', ai: null, lastSubmitAt: 1_000_000 }), true);
  // An AI that was started as the session's own command is heard without a line from the user.
  assert.equal(finishedWork(running, { status: 'idle', ai: 'claude', lastSubmitAt: 0 }), true);
  // Nothing happened, or it still runs.
  assert.equal(finishedWork({ status: 'idle' }, { status: 'idle', ai: null, lastSubmitAt: 1_000_000 }), false);
  assert.equal(finishedWork(running, { status: 'running', ai: null, lastSubmitAt: 1_000_000 }), false);
  assert.equal(finishedWork(undefined, { status: 'idle', ai: null, lastSubmitAt: 1_000_000 }), false);
});
