// Dictation: speaking into a conversation's field. Mozel records from the microphone only
// between two presses of the user's (the sign in the field), hands the sound to a program on
// this machine that the user named in Settings, and writes what that program prints into the
// field. Nothing is sent anywhere by Mozel, and no program is named unless the user names one.
//
// This file is the rules without I/O: how the user's command line becomes a program and its
// arguments, what a sound file looks like, and what of the program's words is the transcript.

import { stripAnsi } from './ansi.ts';

/** How long one dictation may be: enough for a long message, short enough to stay one file of a few megabytes. */
export const DICTATION_MAX_MS = 120_000;

/**
 * Voice mode hears a pause: sound above VOICE_LEVEL (the root mean square of a frame, from -1 to 1)
 * for VOICE_SPOKEN_MS in all, then VOICE_PAUSE_MS below it, looked at every VOICE_STEP_MS.
 */
export const VOICE_LEVEL = 0.02;
export const VOICE_STEP_MS = 100;
export const VOICE_SPOKEN_MS = 400;
export const VOICE_PAUSE_MS = 1500;
/** What a speech program wants: one channel, sixteen thousand samples a second, sixteen bits each. */
export const DICTATION_RATE = 16_000;
/** The largest sound file main takes (the longest dictation, with room to spare), and the same as base64. */
export const WAV_MAX_BYTES = 44 + (DICTATION_MAX_MS / 1000 + 5) * DICTATION_RATE * 2;
export const WAV_MAX_BASE64 = Math.ceil(WAV_MAX_BYTES / 3) * 4;
export const TRANSCRIPT_MAX = 20_000;
/** Where the sound file's path goes in the user's command line; without it, the path is the last argument. */
export const FILE_MARK = '{file}';

/**
 * A command line as the user wrote it, taken apart the way a shell would for plain words:
 * blanks part the words, single and double quotes keep them together, a backslash takes the
 * next character as it is (not inside single quotes). Nothing is run through a shell: no
 * variables, no pipes, no globbing. A quote that is never closed takes the rest of the line.
 */
export function splitCommand(line: string): string[] {
  const words: string[] = [];
  let word = '';
  let has = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word += ch;
    } else if (ch === '\\' && i + 1 < line.length) {
      word += line[i + 1]!;
      has = true;
      i += 1;
    } else if (quote === '"') {
      if (ch === '"') quote = null;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || word !== '') words.push(word);
      word = '';
      has = false;
    } else word += ch;
  }
  if (has || word !== '') words.push(word);
  return words;
}

/**
 * The program and its arguments for one sound file: the user's words with the file's path
 * where the mark stands (as one argument, whatever the path holds), or at the end where it
 * stands nowhere. A leading `~/` is the user's home. Null when the line names no program.
 */
export function dictationArgv(line: string, file: string, home: string): { program: string; args: string[] } | null {
  const words = splitCommand(line).map((word) => (word === '~' ? home : word.startsWith('~/') ? `${home}${word.slice(1)}` : word));
  const program = words[0];
  if (!program || program.includes(FILE_MARK)) return null;
  const rest = words.slice(1);
  const marked = rest.some((word) => word.includes(FILE_MARK));
  return { program, args: marked ? rest.map((word) => word.split(FILE_MARK).join(file)) : [...rest, file] };
}

/** A sound file as it must be: RIFF, WAVE, plain 16-bit samples of one channel at the rate above, and no larger than a dictation can be. */
export function isDictationWav(bytes: Uint8Array): boolean {
  if (bytes.length < 44 || bytes.length > WAV_MAX_BYTES) return false;
  const text = (at: number): string => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return text(0) === 'RIFF' && text(8) === 'WAVE' && text(12) === 'fmt ' && view.getUint16(20, true) === 1 && view.getUint16(22, true) === 1 && view.getUint32(24, true) === DICTATION_RATE && view.getUint16(34, true) === 16 && text(36) === 'data';
}

/** Samples (one channel, -1 to 1, at the rate above) as a WAV file. */
export function wavOf(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const put = (at: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) bytes[at + i] = text.charCodeAt(i);
  };
  put(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, DICTATION_RATE, true);
  view.setUint32(28, DICTATION_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  return bytes;
}

/**
 * What a speech program printed, as words for the field: the times some of them write before
 * each line (`[00:00:00.000 --> 00:00:02.500]`) go, what they print for no speech at all
 * (`[BLANK_AUDIO]`, `(silence)`) goes, the lines become one, and it is cut to a size.
 */
export function transcriptOf(printed: string): string {
  return stripAnsi(printed)
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\[\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\]\s*/, '').trim())
    .filter((line) => line !== '' && !/^[[(][A-Za-z_ ]+[\])]$/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TRANSCRIPT_MAX);
}
