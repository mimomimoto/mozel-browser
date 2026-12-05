#!/usr/bin/env node
// A recording of the real Claude Code played back over its stream-json channel: `--replay <fixture>` names one of
// tests/fixtures/claude/*.jsonl (what was written to the program, "in", and what it wrote, "out", in order). No model,
// no network. For tests of what Mozel does with a stream it cannot make up, such as a turn the program begins by
// itself after a helper's end (tests/agent-engine.test.ts, e2e/conversation.spec.ts).
//
// It writes the recorded "out" lines in their order. Where the recording has an "in" message of the user's, it waits
// for Mozel to send one. The handshake is answered at once, whenever it comes (the catalog asks for it alone). The ids
// Mozel gives its own lines (the handshake's request, each message's uuid) take the place of the recorded ones in what
// is written back. After each `result` it waits a moment (`REPLAY_CLAUDE_GAP_MS`, 120 ms): in the recordings what
// followed a turn's end came seconds later, a helper still at work. Other control requests are answered with success
// (made up: none is in the recordings it plays).
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const at = process.argv.indexOf('--replay');
if (at === -1 || !process.argv[at + 1]) {
  process.stderr.write('replay-claude: --replay <fixture> is missing\n');
  process.exit(2);
}
const recorded = readFileSync(process.argv[at + 1], 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line));
const GAP_MS = Number(process.env.REPLAY_CLAUDE_GAP_MS ?? 120);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Recorded id → the id Mozel gave its own line. */
const ids = new Map();
const mapped = (frame) => {
  let text = JSON.stringify(frame);
  for (const [from, to] of ids) text = text.split(from).join(to);
  return text;
};
const write = (text) => process.stdout.write(`${text}\n`);

// The handshake: its recorded request and answer, taken out of the walk.
const handshakeIn = recorded.find((entry) => entry.dir === 'in' && entry.frame.type === 'control_request' && entry.frame.request?.subtype === 'initialize');
const handshakeOut = handshakeIn && recorded.find((entry) => entry.dir === 'out' && entry.frame.type === 'control_response' && entry.frame.response?.request_id === handshakeIn.frame.request_id);
const walk = recorded.filter((entry) => entry !== handshakeIn && entry !== handshakeOut);

const users = [];
let wake = null;
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    return;
  }
  if (frame.type === 'control_request') {
    if (frame.request?.subtype === 'initialize' && handshakeOut) {
      const answer = structuredClone(handshakeOut.frame);
      answer.response.request_id = frame.request_id;
      write(JSON.stringify(answer));
    } else write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id } }));
    return;
  }
  if (frame.type === 'user') {
    users.push(frame);
    wake?.();
  }
});
input.on('close', () => process.exit(0));

const nextUser = async () => {
  while (users.length === 0) await new Promise((resolve) => (wake = resolve));
  wake = null;
  return users.shift();
};

for (const entry of walk) {
  if (entry.dir === 'in') {
    if (entry.frame.type !== 'user') continue;
    const sent = await nextUser();
    if (typeof entry.frame.uuid === 'string' && typeof sent.uuid === 'string') ids.set(entry.frame.uuid, sent.uuid);
    continue;
  }
  write(mapped(entry.frame));
  if (entry.frame.type === 'result') await sleep(GAP_MS);
}
// As the real program: it stays until its input ends.
