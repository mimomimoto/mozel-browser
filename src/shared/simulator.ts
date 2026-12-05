// The iOS Simulator beside a conversation (Claude Code's desktop app has a pane that streams the device and takes
// taps): its screen shown in a drawer, a few times a second, from `xcrun simctl io <device> screenshot`;
// handed to the conversation in front as a picture; a device started on a press. Pure: what simctl printed, read.
// Taps and keys are not sent: simctl has no way to, and the tools that do (idb, AXe) are not Mozel's to add.

export interface SimDevice {
  udid: string;
  name: string;
  /** "iOS 27.1", from the runtime's identifier. */
  runtime: string;
  booted: boolean;
}

/** A device's id as simctl gives it. */
export const SIM_UDID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
/** How often the drawer asks for the screen while it is open and in sight. */
export const SIM_FRAME_MS = 400;
/** A picture larger than this is not taken. */
export const SIM_FRAME_MAX = 6_000_000;

/** "com.apple.CoreSimulator.SimRuntime.iOS-27-1" → "iOS 27.1". */
export function runtimeName(key: string): string {
  const last = key.split('.').pop() ?? key;
  const match = /^([A-Za-z]+)-(\d+(?:-\d+)*)$/.exec(last);
  return match ? `${match[1]} ${match[2]!.replace(/-/g, '.')}` : last;
}

/** The iPhones and iPads of `simctl list devices available -j`: the booted first, then by runtime (newest first) and name. */
export function simDevicesFrom(raw: unknown): SimDevice[] {
  const runtimes = (raw as { devices?: unknown } | null)?.devices;
  if (!runtimes || typeof runtimes !== 'object') return [];
  const list: SimDevice[] = [];
  for (const [key, devices] of Object.entries(runtimes as Record<string, unknown>)) {
    if (!/SimRuntime\.(iOS|iPadOS)-/.test(key) || !Array.isArray(devices)) continue;
    for (const device of devices) {
      const d = device as Record<string, unknown>;
      const udid = typeof d['udid'] === 'string' ? d['udid'] : '';
      const name = typeof d['name'] === 'string' ? d['name'].slice(0, 80) : '';
      if (!SIM_UDID.test(udid) || name === '' || d['isAvailable'] === false) continue;
      list.push({ udid, name, runtime: runtimeName(key), booted: d['state'] === 'Booted' });
    }
  }
  const version = (runtime: string): number[] => (runtime.split(' ')[1] ?? '').split('.').map(Number);
  return list.sort((a, b) => {
    if (a.booted !== b.booted) return a.booted ? -1 : 1;
    const [va, vb] = [version(a.runtime), version(b.runtime)];
    for (let i = 0; i < Math.max(va.length, vb.length); i += 1) if ((vb[i] ?? 0) !== (va[i] ?? 0)) return (vb[i] ?? 0) - (va[i] ?? 0);
    return a.name.localeCompare(b.name);
  });
}

/** What a picture's first bytes say it is, for its data address; null for anything else. */
export function pictureType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}
