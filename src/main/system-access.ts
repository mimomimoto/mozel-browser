// macOS's own answers for the microphone, the camera and the screen (shared/system-access.ts). Elsewhere nothing is
// asked here: the system has no such question for an app.

import { app, systemPreferences } from 'electron';
import { standInsFrom, type StandIn, type SystemKind } from '../shared/system-access.ts';

/** The text of the tests' answers last read, and the questions they have answered since (read again when it changes). */
let standInText: string | undefined;
let standInAnswers = new Map<SystemKind, boolean>();

/**
 * The tests' answer for `kind`, in a build that is not packaged (`MOZEL_SYSTEM_ACCESS`, read at each use so that a test
 * may change it); a packaged build always asks macOS. A question asked once stands answered, as macOS's does.
 */
function standIn(kind: SystemKind): StandIn | undefined {
  if (app.isPackaged) return undefined;
  const text = process.env['MOZEL_SYSTEM_ACCESS'];
  if (text !== standInText) {
    standInText = text;
    standInAnswers = new Map();
  }
  const given = standInsFrom(text).get(kind);
  if (!given) return undefined;
  const answered = standInAnswers.get(kind);
  return given.status === 'not-determined' && answered !== undefined ? { status: answered ? 'granted' : 'denied', answer: answered } : given;
}

/** One question to macOS at a time per device: a second request waits for the first answer. */
const asking = new Map<'microphone' | 'camera', Promise<boolean>>();

/**
 * Whether macOS lets Mozel use the device. Never asked, macOS is asked now (its own question, once) and the answer
 * is waited for: only then may a page record anything.
 */
export function mayUseDevice(kind: 'microphone' | 'camera'): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(true);
  const stand = standIn(kind);
  if (stand) {
    if (stand.status !== 'not-determined') return Promise.resolve(stand.status === 'granted');
    standInAnswers.set(kind, stand.answer);
    return Promise.resolve(stand.answer);
  }
  const status = systemPreferences.getMediaAccessStatus(kind);
  if (status === 'granted') return Promise.resolve(true);
  if (status !== 'not-determined') return Promise.resolve(false);
  const already = asking.get(kind);
  if (already) return already;
  const asked = systemPreferences
    .askForMediaAccess(kind)
    .catch(() => false)
    .finally(() => asking.delete(kind));
  asking.set(kind, asked);
  return asked;
}

/**
 * Whether macOS lets Mozel see the screen and other apps' windows. Electron says "denied" also before macOS has ever
 * asked: read it after a request for the windows, which is what brings macOS's question up.
 */
export function screenAllowed(): boolean {
  if (process.platform !== 'darwin') return true;
  const stand = standIn('screen');
  if (stand) return stand.status === 'granted';
  return systemPreferences.getMediaAccessStatus('screen') === 'granted';
}

/** A stand-in names the screen: the tests' sources stand for the real ones, and nothing of the real screen is read. */
export function screenStoodIn(): boolean {
  return standIn('screen') !== undefined;
}
