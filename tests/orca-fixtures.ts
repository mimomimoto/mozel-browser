// The recorded traffic of Orca 1.4.271 (tests/fixtures/orca/, recorded over Orca's local socket: nine real runs on
// Claude Haiku in one chat), read back for the tests of the translation, the envelope and the stand-in.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const here = path.join(import.meta.dirname, 'fixtures', 'orca');

type Rec = Record<string, unknown>;

/** Every `agentSession.history` answer that carried something new, in order: `{t, params, result}`. */
export function historyPages(): Array<{ t: string; params: Rec; result: Rec }> {
  return readFileSync(path.join(here, 'history.jsonl'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { t: string; params: Rec; result: Rec });
}

/** The first answer of every other method, and the refusals: `{t, method, params, result?, error?}`. */
export function recordedCalls(): Array<{ t: string; method: string; params: unknown; result?: unknown; error?: unknown }> {
  return readFileSync(path.join(here, 'calls.jsonl'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as { t: string; method: string; params: unknown; result?: unknown; error?: unknown });
}

export function recordedCall(method: string): { params: Rec; result: Rec } {
  const found = recordedCalls().find((one) => one.method === method && one.result !== undefined);
  if (!found) throw new Error(`no recorded answer of ${method}`);
  return { params: (found.params ?? {}) as Rec, result: found.result as Rec };
}
