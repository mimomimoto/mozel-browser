#!/usr/bin/env node
// Stand-in for a speech-to-text program (whisper.cpp and the like), for the dictation tests. It takes a sound file as
// its last argument or after `-f`, reads its header and prints timed lines as such programs do. It prints how long the
// sound was, so a test can tell that a recording of the right kind arrived. Modelled on whisper.cpp's documented output.
//
//   FAKE_TRANSCRIBER=fail     ends with an error, as a program does that cannot read its model
//   FAKE_TRANSCRIBER=silent   prints what is printed for a recording without speech
//   FAKE_TRANSCRIBER_LOG      a file that gets one line of JSON per run: the arguments, and
//                             whether the sound file was there

import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const at = args.indexOf('-f');
const file = at !== -1 ? args[at + 1] : args[args.length - 1];
const log = process.env.FAKE_TRANSCRIBER_LOG;
if (log) appendFileSync(log, `${JSON.stringify({ args, file, there: Boolean(file) && existsSync(file) })}\n`);

if (process.env.FAKE_TRANSCRIBER === 'fail') {
  process.stderr.write('whisper_init: loading the model\nerror: the model could not be read\n');
  process.exit(2);
}
if (!file || !existsSync(file)) {
  process.stderr.write(`error: no such file: ${file}\n`);
  process.exit(1);
}
const bytes = readFileSync(file);
const text = (from) => bytes.subarray(from, from + 4).toString('latin1');
if (text(0) !== 'RIFF' || text(8) !== 'WAVE') {
  process.stderr.write('error: not a WAV file\n');
  process.exit(1);
}
const channels = bytes.readUInt16LE(22);
const rate = bytes.readUInt32LE(24);
const bits = bytes.readUInt16LE(34);
const seconds = bytes.readUInt32LE(40) / (rate * channels * (bits / 8));
if (process.env.FAKE_TRANSCRIBER === 'silent') {
  process.stdout.write('[00:00:00.000 --> 00:00:02.000]  [BLANK_AUDIO]\n');
  process.exit(0);
}
const stamp = (s) => `00:00:${String(Math.floor(s)).padStart(2, '0')}.${String(Math.round((s % 1) * 1000)).padStart(3, '0')}`;
process.stdout.write(`\n[${stamp(0)} --> ${stamp(Math.min(seconds / 2, 59))}]   Heard ${channels} channel at ${rate} hertz,\n[${stamp(Math.min(seconds / 2, 59))} --> ${stamp(Math.min(seconds, 59))}]   ${seconds >= 0.2 ? 'and wrote it down.' : 'and it was very short.'}\n`);
