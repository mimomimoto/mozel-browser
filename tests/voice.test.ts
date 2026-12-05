// Dictation: how the user's command line becomes a program and its arguments, what a sound file
// is, what of a speech program's words is the transcript (shared/voice.ts); and the part that
// keeps the microphone's leave and runs the program (main/dictation.ts), against a stand-in
// program that is really started. No microphone is used here, and nothing leaves the machine.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Dictation } from '../src/main/dictation.ts';
import { DICTATION_RATE, WAV_MAX_BYTES, dictationArgv, isDictationWav, splitCommand, transcriptOf, wavOf } from '../src/shared/voice.ts';

const FAKE = path.join(import.meta.dirname, '..', 'e2e', 'fixtures', 'fake-transcriber.mjs');

test('a command line is taken apart as plain words: blanks part, quotes keep together, nothing is run by a shell', () => {
  assert.deepEqual(splitCommand('whisper-cli -m model.bin -nt -f {file}'), ['whisper-cli', '-m', 'model.bin', '-nt', '-f', '{file}']);
  assert.deepEqual(splitCommand('  "/Apps/My Tools/write" --lang "en GB" \'it\'\\\'\'s\'  '), ['/Apps/My Tools/write', '--lang', 'en GB', "it's"]);
  assert.deepEqual(splitCommand('a\\ b "c \\"d\\"" \'e\\f\' ""'), ['a b', 'c "d"', 'e\\f', '']);
  // What a shell would act on is a word like any other here.
  assert.deepEqual(splitCommand('say $HOME; rm x | cat > y && `id`'), ['say', '$HOME;', 'rm', 'x', '|', 'cat', '>', 'y', '&&', '`id`']);
  assert.deepEqual(splitCommand(''), []);
  assert.deepEqual(splitCommand('open "never closed'), ['open', 'never closed']);
});

test('the sound file’s path is one argument where the mark stands, or the last one; the home folder is spelled out', () => {
  const file = '/profile/dictation/a b; c.wav';
  assert.deepEqual(dictationArgv('whisper-cli -m ~/models/base.bin -nt -f {file}', file, '/Users/ada'), { program: 'whisper-cli', args: ['-m', '/Users/ada/models/base.bin', '-nt', '-f', file] });
  assert.deepEqual(dictationArgv('~/bin/write --in={file} --out={file}.txt', file, '/Users/ada'), { program: '/Users/ada/bin/write', args: [`--in=${file}`, `--out=${file}.txt`] });
  assert.deepEqual(dictationArgv('mlx_whisper --model tiny', file, '/Users/ada'), { program: 'mlx_whisper', args: ['--model', 'tiny', file] });
  // No program, or the file as the program: nothing to start.
  assert.equal(dictationArgv('   ', file, '/Users/ada'), null);
  assert.equal(dictationArgv('{file}', file, '/Users/ada'), null);
});

test('a sound file is one channel of 16-bit samples at sixteen thousand a second, and no larger than a dictation', () => {
  const tone = Float32Array.from({ length: DICTATION_RATE / 2 }, (_, i) => Math.sin((i / DICTATION_RATE) * 2 * Math.PI * 440) * 0.5);
  const wav = wavOf(tone);
  assert.equal(wav.length, 44 + tone.length * 2);
  assert.equal(isDictationWav(wav), true);
  const view = new DataView(wav.buffer);
  assert.deepEqual([view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true), view.getUint32(40, true)], [1, 16000, 16, tone.length * 2]);
  // Loud samples are held at the edge, not wrapped round.
  const loud = new DataView(wavOf(Float32Array.from([2, -2, 0])).buffer);
  assert.deepEqual([loud.getInt16(44, true), loud.getInt16(46, true), loud.getInt16(48, true)], [32767, -32768, 0]);
  // Anything else is no recording of Mozel's: too short, another rate, two channels, too long, other bytes.
  assert.equal(isDictationWav(wav.subarray(0, 40)), false);
  const other = wav.slice();
  new DataView(other.buffer).setUint32(24, 44100, true);
  assert.equal(isDictationWav(other), false);
  const stereo = wav.slice();
  new DataView(stereo.buffer).setUint16(22, 2, true);
  assert.equal(isDictationWav(stereo), false);
  assert.equal(isDictationWav(new Uint8Array(WAV_MAX_BYTES + 1)), false);
  assert.equal(isDictationWav(new TextEncoder().encode('#!/bin/sh\necho no sound here, only words that are long enough to be a header\n')), false);
});

test('of what a speech program prints, the words are the transcript: no times, no marks for silence, one line', () => {
  assert.equal(transcriptOf('\n[00:00:00.000 --> 00:00:02.500]   Make the header calmer,\n[00:00:02.500 --> 00:00:04.000]   and the price larger.\n'), 'Make the header calmer, and the price larger.');
  assert.equal(transcriptOf('Plain words\r\non two lines.\n'), 'Plain words on two lines.');
  assert.equal(transcriptOf('[00:00.000 --> 00:02.000]  [BLANK_AUDIO]\n(silence)\n[ Music ]\n'), '');
  // Colours of a terminal go; brackets inside a sentence stay.
  assert.equal(transcriptOf('\u001b[32mSet [1] in the serif.\u001b[0m'), 'Set [1] in the serif.');
  assert.equal(transcriptOf('w'.repeat(30_000)).length, 20_000);
});

function setUp(command: string, env: Record<string, string> = {}) {
  const dir = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mozel-voice-'))), 'dictation');
  const log = path.join(path.dirname(dir), 'runs.jsonl');
  let now = 1000;
  const dictation = new Dictation({
    command: () => command,
    dir,
    find: (name) => Promise.resolve(name === 'node' ? process.execPath : existsSync(name) ? name : null),
    environment: () => Promise.resolve({ ...(process.env as Record<string, string>), FAKE_TRANSCRIBER_LOG: log, ...env }),
    now: () => now,
  });
  const runs = (): Array<{ args: string[]; file: string; there: boolean }> => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { args: string[]; file: string; there: boolean }) : []);
  return { dictation, dir, runs, later: (ms: number) => (now += ms) };
}
const second = wavOf(new Float32Array(DICTATION_RATE));

test('the microphone’s leave: only with a program that is there, from the press that begins a dictation to its end, and never for long', async () => {
  // No program named, or one that is not there: no dictation begins, and it says why.
  assert.deepEqual(await setUp('').dictation.begin(), { ok: false, message: 'No program is named for dictation: Settings › Agents, “Dictation”' });
  const missing = setUp('no-such-program-anywhere -f {file}');
  assert.deepEqual(await missing.dictation.begin(), { ok: false, message: 'The program for dictation was not found: no-such-program-anywhere' });
  assert.equal(missing.dictation.listening, false);

  const { dictation, later } = setUp(`node ${FAKE} -f {file}`);
  assert.equal(dictation.listening, false);
  assert.deepEqual(await dictation.begin(), { ok: true, message: '' });
  assert.equal(dictation.listening, true);
  // Let go: the leave ends at once.
  dictation.end();
  assert.equal(dictation.listening, false);
  // Forgotten (the page never said that it ended): the leave ends by itself, a little after the longest dictation.
  await dictation.begin();
  later(120_000);
  assert.equal(dictation.listening, true);
  later(15_001);
  assert.equal(dictation.listening, false);
  // Handing the recording over ends it too.
  await dictation.begin();
  await dictation.write(second);
  assert.equal(dictation.listening, false);
});

test('what was recorded is handed to the user’s program as a file, written down, and the file is gone again', async () => {
  const { dictation, dir, runs } = setUp(`node "${FAKE}" -f {file}`);
  assert.equal(await dictation.write(second), 'Heard 1 channel at 16000 hertz, and wrote it down.');
  const run = runs()[0]!;
  // The path was one argument, in the profile's own folder, and the file was there while the program ran.
  assert.deepEqual([run.args.length, run.args[0], run.there, path.dirname(run.file)], [2, '-f', true, dir]);
  assert.match(path.basename(run.file), /^[0-9a-f]{16}\.wav$/);
  assert.deepEqual(readdirSync(dir), []);
  // Without the mark the file is the last argument.
  const last = setUp(`node ${FAKE} --language en`);
  assert.equal(await last.dictation.write(second), 'Heard 1 channel at 16000 hertz, and wrote it down.');
  assert.deepEqual(last.runs()[0]!.args.slice(0, 2), ['--language', 'en']);

  // A recording without speech is no words; a program that fails says so in its own; the file is gone in each case.
  const silent = setUp(`node ${FAKE} {file}`, { FAKE_TRANSCRIBER: 'silent' });
  assert.equal(await silent.dictation.write(second), '');
  const failing = setUp(`node ${FAKE} {file}`, { FAKE_TRANSCRIBER: 'fail' });
  await assert.rejects(failing.dictation.write(second), /^Error: The program for dictation failed: error: the model could not be read$/);
  assert.deepEqual([readdirSync(silent.dir), readdirSync(failing.dir)], [[], []]);
  // A recording that a crash left behind is gone at the next start.
  mkdirSync(failing.dir, { recursive: true });
  writeFileSync(path.join(failing.dir, 'left.wav'), second);
  await failing.dictation.tidy();
  assert.equal(existsSync(failing.dir), false);
  // What is no recording of Mozel's is not handed to anything.
  const other = setUp(`node ${FAKE} {file}`);
  await assert.rejects(other.dictation.write(new TextEncoder().encode('#!/bin/sh\necho this is a script and not a sound, however long it may be made to be\n')), /not a recording Mozel made/);
  assert.equal(other.runs().length, 0);
  assert.equal(existsSync(other.dir), false);
});
