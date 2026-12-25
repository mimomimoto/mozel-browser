// macOS permission state for the microphone, the camera and the screen. Other platforms have no such permission.

import { systemPreferences } from 'electron';

/** One request to macOS per device at a time: a second request waits for the first answer. */
const asking = new Map<'microphone' | 'camera', Promise<boolean>>();

/**
 * Whether macOS lets Mozel use the device. If never asked, macOS shows its prompt now and the answer is awaited
 * before any page may record.
 */
export function mayUseDevice(kind: 'microphone' | 'camera'): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(true);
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
 * Whether macOS lets Mozel see the screen and other apps' windows. Electron reports "denied" before macOS has ever
 * asked, so read this after a request for the window list, which is what triggers the macOS prompt.
 */
export function screenAllowed(): boolean {
  if (process.platform !== 'darwin') return true;
  return systemPreferences.getMediaAccessStatus('screen') === 'granted';
}
