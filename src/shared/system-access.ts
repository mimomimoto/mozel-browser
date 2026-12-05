// What macOS lets Mozel use: the microphone, the camera, the screen. A yes in Mozel's own card is not enough for a page
// to hear or see anything: macOS keeps its own answer for the app (TCC), and Electron neither asks for it nor waits for it.
// Asked too late, a recording runs on silence while macOS's question is still up. So main asks macOS first, after the
// user's yes and before the page gets the device, and says where to allow it when macOS says no. Pure, so the rules are
// unit-tested; the calls themselves are in main/system-access.ts.

/** What macOS asks the user for, in Mozel's name. */
export type SystemKind = 'microphone' | 'camera' | 'screen';

/** macOS's answers, as Electron's `getMediaAccessStatus` gives them. */
export type SystemStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';

const KINDS: readonly SystemKind[] = ['microphone', 'camera', 'screen'];
const STATUSES: readonly SystemStatus[] = ['not-determined', 'granted', 'denied', 'restricted', 'unknown'];

/** The pane of System Settings where each is allowed (macOS 13 and later read these addresses). */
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

/** A stand-in for macOS's answer: what it says now, and what it would answer if asked. */
export interface StandIn {
  status: SystemStatus;
  answer: boolean;
}

/**
 * The tests' stand-ins (`MOZEL_SYSTEM_ACCESS`, read only by a build that is not packaged): `microphone=granted`,
 * `camera=denied`, `screen=granted`; `ask:granted` or `ask:denied` stands for a question macOS has not asked yet and
 * the answer the user would give. Anything else in the text is left out.
 */
export function standInsFrom(text: string | undefined): Map<SystemKind, StandIn> {
  const out = new Map<SystemKind, StandIn>();
  for (const part of (text ?? '').split(',')) {
    const [name = '', said = ''] = part.split('=').map((word) => word.trim());
    if (!(KINDS as readonly string[]).includes(name)) continue;
    const kind = name as SystemKind;
    if (said === 'ask:granted' || said === 'ask:denied') out.set(kind, { status: 'not-determined', answer: said === 'ask:granted' });
    else if ((STATUSES as readonly string[]).includes(said)) out.set(kind, { status: said as SystemStatus, answer: said === 'granted' });
  }
  return out;
}
