// Mozel's ACP translator (shared/agent-acp.ts) fed what a real agent sent: Claude through its ACP adapter
// (@agentclientprotocol/claude-agent-acp 0.99.1), recorded between Mozel and the adapter
// (tests/fixtures/acp/claude-agent-acp.jsonl: a file written after a question, a plan sent back to be planned on,
// a command that ran; paths made neutral, the account's lines left out). Nothing here is made up: what the
// expectations name is in that recording.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ACP_CLIENT, AcpTranslator, acpChosen, acpOptions, acpSettings } from '../src/shared/agent-acp.ts';
import type { AgentEvent, AgentRequest } from '../src/shared/agent.ts';

interface Line {
  ms: number;
  way: 'to-agent' | 'from-agent';
  message: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> };
}
const lines: Line[] = readFileSync(path.join(import.meta.dirname, 'fixtures', 'acp', 'claude-agent-acp.jsonl'), 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line) as Line);
const fromAgent = lines.filter((line) => line.way === 'from-agent').map((line) => line.message);
const updates = fromAgent.filter((message) => message.method === 'session/update').map((message) => message.params?.['update']);
const requests = fromAgent.filter((message) => message.method === 'session/request_permission').map((message) => message.params);
const opened = fromAgent.find((message) => typeof message.result?.['sessionId'] === 'string')!.result!;

/** Every update through one translator, in the order they came; the events of each call by its id. */
function replay(): { translator: AcpTranslator; events: AgentEvent[] } {
  const translator = new AcpTranslator('rec');
  const events = updates.flatMap((update, index) => translator.update(update, index));
  return { translator, events };
}

test('the recording is what the expectations say it is: one session, two questions, three turns', () => {
  assert.equal(requests.length, 2);
  assert.equal(fromAgent.filter((message) => typeof message.result?.['stopReason'] === 'string').length, 3);
  assert.deepEqual(
    fromAgent.filter((message) => typeof message.result?.['stopReason'] === 'string').map((message) => message.result!['stopReason']),
    ['end_turn', 'cancelled', 'end_turn'],
  );
});

test('its other settings, as Mozel draws them under the field: Ultracode and its agent persona, in its own words', () => {
  assert.deepEqual(
    acpOptions(opened['configOptions']).map((option) => [option.id, option.name, option.says, option.category, option.kind, option.value, option.values.map((entry) => entry.value)]),
    [
      ['ultracode', 'Ultracode', 'Dynamic workflows on every task, at any effort level', 'model_config', 'select', 'off', ['on', 'off']],
      ['agent', 'Agent', 'Main-thread agent persona', '', 'select', 'default', ['default', 'web-fetch']],
    ],
  );
  // Recorded before Mozel said it draws booleans: Ultracode came as a select of on and off. It says so now.
  assert.deepEqual(ACP_CLIENT.clientCapabilities.session, { configOptions: { boolean: {} } });
  // A boolean as the protocol has it; a type Mozel does not know is left out.
  assert.deepEqual(
    acpOptions([
      { id: 'fast', name: 'Fast mode', type: 'boolean', currentValue: true, category: 'model_config' },
      { id: 'dial', name: 'Dial', type: 'range', currentValue: 3 },
      { id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'a', options: [{ value: 'a', name: 'A' }] },
    ]),
    [{ id: 'fast', name: 'Fast mode', says: '', category: 'model_config', kind: 'boolean', value: true, values: [] }],
  );
});

test('its settings: fourteen models with the one it runs, how hard it thinks, and its five modes', () => {
  const settings = acpSettings(opened['configOptions']);
  assert.deepEqual(
    settings.map((setting) => [setting.id, setting.category]),
    [
      ['mode', 'mode'],
      ['model', 'model'],
      ['effort', 'thought_level'],
      ['ultracode', 'model_config'],
      ['agent', ''],
    ],
  );
  const chosen = acpChosen(settings);
  assert.equal(chosen.models.length, 14);
  assert.equal(chosen.model, 'haiku');
  assert.deepEqual(chosen.models.find((model) => model.id === 'haiku'), { id: 'haiku', name: 'Haiku 5.5', says: 'Fastest for quick answers', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] });
  assert.equal(chosen.effort, null, 'its own "default" is no choice of the user’s');
  assert.deepEqual(
    chosen.modes.map((mode) => mode.id),
    ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'],
  );
});

test('when it is put into planning it takes another model by itself, and says so as a setting', () => {
  const { translator } = replay();
  // The last settings it said: after "plan", its model is Sonnet (the session began on Haiku).
  assert.equal(acpChosen(translator.settings ?? []).model, 'sonnet');
  assert.equal(acpChosen(translator.settings ?? []).mode, 'plan');
});

test('a file it writes is named by the file, also after a placeholder; a command by its line, with its output out of the fence and its description left out', () => {
  const { events } = replay();
  const named = (id: string): string[] => events.filter((event): event is Extract<AgentEvent, { type: 'tool' }> => event.type === 'tool' && event.id === id).map((event) => event.title);
  // "Preparing file…" first (no file yet), then the file's own name; never "Write hello.txt".
  assert.deepEqual(named('toolu_01SaD67dWYw894kCKepbofei'), ['Preparing file…', 'hello.txt']);
  assert.deepEqual(named('toolu_01SbSHcmASiz2XjTyAR8f4h6'), ['Terminal', 'for i in 1 2 3 4 5 6 7 8 9 10; do echo $i; sleep 1; done']);
  // The change of mode that carries its plan is a plan, as Claude Code's own is, with the plan as what it holds.
  assert.deepEqual(named('toolu_01WaPoPnVVhqF4uXiLZscDW8'), ['Approve Plan', 'A plan']);
  const plan = events.filter((event): event is Extract<AgentEvent, { type: 'tool' }> => event.type === 'tool' && event.id === 'toolu_01WaPoPnVVhqF4uXiLZscDW8').at(-1);
  assert.deepEqual([plan?.tool, plan?.detail.split('\n')[0]], ['plan', '# Plan: add README.md with one heading']);
  const output = events.filter((event) => (event.type === 'tool-output' || event.type === 'tool-done') && event.id === 'toolu_01SbSHcmASiz2XjTyAR8f4h6');
  assert.equal(output.some((event) => event.type === 'tool-output' && event.text.includes('Count to ten')), false, 'what it is for is not what it printed');
  const done = output.find((event) => event.type === 'tool-done');
  assert.equal(done?.type === 'tool-done' ? done.output : null, '1\n2\n3\n4\n5\n6\n7\n8\n9\n10');
});

test('how full its context is comes with every step', () => {
  const { events } = replay();
  const context = events.filter((event): event is Extract<AgentEvent, { type: 'context' }> => event.type === 'context');
  assert.equal(context.length, 14);
  assert.deepEqual(context[0], { type: 'context', used: 22561, window: 1_000_000 });
  assert.deepEqual(context.at(-1), { type: 'context', used: 31556, window: 1_000_000 });
});

test('a file write asks in Mozel’s three words, each standing for one option of the agent’s', () => {
  const translator = new AcpTranslator('rec');
  const asked = translator.ask(requests[0], 'r1', 0);
  assert.equal(asked.kind, 'permission');
  const request = asked;
  assert.equal(request.title, 'hello.txt');
  assert.equal(request.tool, 'edit');
  assert.match(request.diff, /\+hi/);
  assert.deepEqual(
    request.choices.map((choice) => [choice.id, choice.label, choice.option]),
    [
      ['allow', 'Allow', 'allow-once'],
      ['allow-session', 'Allow edits from here on', 'allow-with-updates'],
      ['deny', 'Deny', 'reject'],
    ],
  );
  assert.deepEqual(translator.outcome(requests[0], { requestId: 'r1', choice: 'allow-session', option: 'allow-with-updates' }, request.choices), { outcome: { outcome: 'selected', optionId: 'allow-with-updates' } });
});

test('its plan is a plan to approve, with its own ways to go on in its words; the one that lifts every question only for a conversation with full access', () => {
  const translator = new AcpTranslator('rec');
  const asked = translator.ask(requests[1], 'r2', 0, 'supervised');
  assert.equal(asked.kind, 'plan');
  const plan = asked;
  assert.match(plan.plan, /^# Plan: add README\.md with one heading/);
  assert.deepEqual(
    plan.choices?.map((choice) => [choice.id, choice.label, choice.option]),
    [
      ['allow', 'Yes, manually approve edits', 'exit-plan-default'],
      ['allow-session', 'Yes, clear context (3% used) and use auto mode', 'exit-plan-clear-auto'],
      ['allow-session', 'Yes, and use auto mode', 'exit-plan-auto'],
      ['deny', 'No, keep planning', 'reject'],
    ],
  );
  const full = translator.ask(requests[1], 'r3', 0, 'full') as Extract<AgentRequest, { kind: 'plan' }>;
  assert.deepEqual(
    full.choices?.map((choice) => choice.option),
    ['exit-plan-default', 'exit-plan-clear-auto', 'exit-plan-auto', 'exit-plan-bypass', 'reject'],
  );
});

test('an answer is the option the user pressed; never one that was not shown, never one of several taken for another', () => {
  const translator = new AcpTranslator('rec');
  const plan = translator.ask(requests[1], 'r2', 0, 'supervised') as Extract<AgentRequest, { kind: 'plan' }>;
  const shown = plan.choices ?? [];
  const answer = (choice: 'allow' | 'allow-session' | 'deny', option?: string): unknown => translator.outcome(requests[1], { requestId: 'r2', choice, ...(option ? { option } : {}) }, shown);
  const picked = (optionId: string): unknown => ({ outcome: { outcome: 'selected', optionId } });
  assert.deepEqual(answer('allow-session', 'exit-plan-auto'), picked('exit-plan-auto'));
  // Shown only with full access: named while it was not shown, it is a refusal.
  assert.deepEqual(answer('allow-session', 'exit-plan-bypass'), picked('reject'));
  // "From here on" could be two of them: the plain allow.
  assert.deepEqual(answer('allow-session'), picked('exit-plan-default'));
  assert.deepEqual(answer('allow'), picked('exit-plan-default'));
  assert.deepEqual(answer('deny'), picked('reject'));
  assert.deepEqual(translator.outcome(requests[1], null, shown), { outcome: { outcome: 'cancelled' } });
});

test('a turn the agent ends as cancelled after its plan was sent back ended as it chose; one the user stopped was stopped', () => {
  const ended = (stopped: boolean): string | undefined => {
    const event = new AcpTranslator('rec').ended({ stopReason: 'cancelled' }, 0, stopped).find((entry) => entry.type === 'turn-ended');
    return event?.type === 'turn-ended' ? event.status : undefined;
  };
  assert.equal(ended(false), 'completed');
  assert.equal(ended(true), 'interrupted');
});
