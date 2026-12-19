// macOS permissions for the microphone, camera and screen. A yes in Mozel's own card is not enough
// for a page to hear or see anything: macOS keeps its own answer for the app (TCC), and Electron
// neither asks for it nor waits for it. Asked too late, a recording runs on silence while macOS's
// prompt is still up. So main asks macOS first, after the user's yes and before the page gets the
// device, and says where to allow it when macOS says no. The rules are pure for unit tests; the calls
// are in main/system-access.ts.

/** What macOS asks the user for on Mozel's behalf. */
export type SystemKind = 'microphone' | 'camera' | 'screen';

/** The System Settings pane where each is allowed (macOS 13 and later read these URLs). */
export function privacyPaneOf(kind: SystemKind): string {
  const name = kind === 'microphone' ? 'Privacy_Microphone' : kind === 'camera' ? 'Privacy_Camera' : 'Privacy_ScreenCapture';
  return `x-apple.systempreferences:com.apple.preference.security?${name}`;
}

/** The devices a page's `media` request names (Electron's `mediaTypes`), as macOS knows them. */
export function devicesOf(mediaTypes: readonly string[]): Array<'microphone' | 'camera'> {
  const out: Array<'microphone' | 'camera'> = [];
  if (mediaTypes.includes('audio')) out.push('microphone');
  if (mediaTypes.includes('video')) out.push('camera');
  return out;
}

