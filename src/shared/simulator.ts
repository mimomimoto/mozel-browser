// The iOS Simulator beside a conversation: its screen shown in a drawer a few times a second, from
// `xcrun simctl io <device> screenshot`; handed to the front conversation as a picture; a device
// booted on a press. Pure: parses what simctl prints. Taps and keys are not sent: simctl cannot, and
// the tools that can (idb, AXe) are not bundled.

export interface SimDevice {
  udid: string;
  name: string;
  /** "iOS 27.1", from the runtime's identifier. */
  runtime: string;
  booted: boolean;
}

/** A device's UDID as simctl gives it. */
export const SIM_UDID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
/** Refresh interval while the drawer is open and visible. */
export const SIM_FRAME_MS = 400;
/** Pictures larger than this are skipped. */
export const SIM_FRAME_MAX = 6_000_000;

/** "com.apple.CoreSimulator.SimRuntime.iOS-27-1" → "iOS 27.1". */
export function runtimeName(key: string): string {
  const last = key.split('.').pop() ?? key;
  const match = /^([A-Za-z]+)-(\d+(?:-\d+)*)$/.exec(last);
  return match ? `${match[1]} ${match[2]!.replace(/-/g, '.')}` : last;
}

/** iPhones and iPads from `simctl list devices available -j`: booted first, then by runtime (newest first) and name. */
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

/** The image type from a picture's first bytes, for its data URL; null for anything else. */
export function pictureType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}
