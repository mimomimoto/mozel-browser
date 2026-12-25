// The iOS Simulator beside a conversation (shared/simulator.ts) through Xcode's `xcrun simctl`, run directly (no
// shell): listing devices, screenshotting one, and booting one on the user's action. Booting is the only change made to
// a device; no tap or key is sent.

import { execFile } from 'node:child_process';
import { pictureType, SIM_FRAME_MAX, SIM_UDID, simDevicesFrom, type SimDevice } from '../shared/simulator.ts';

interface Deps {
  /** Xcode's `xcrun`, or null when it is not installed. */
  program: () => Promise<string | null>;
  environment: () => Promise<Record<string, string>>;
}

const NOT_THERE = 'Xcode’s simctl is not on this Mac: install Xcode with the iOS platform';

export class Simulator {
  private readonly deps: Deps;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  private async run(args: string[], timeout: number, max: number): Promise<{ code: number; out: Buffer; err: string } | null> {
    const program = await this.deps.program();
    if (!program) return null;
    const env = await this.deps.environment();
    return new Promise((resolve) => {
      execFile(program, ['simctl', ...args], { env, timeout, maxBuffer: max, encoding: 'buffer' }, (error, stdout, stderr) => {
        const code = error ? ((error as { code?: unknown }).code as number | undefined) : 0;
        resolve({ code: typeof code === 'number' ? code : error ? 1 : 0, out: stdout, err: stderr.toString('utf8').trim().split('\n').at(-1)?.slice(0, 300) ?? '' });
      });
    });
  }

  /** The available iPhones and iPads, booted ones first; or why none can be listed. */
  async devices(): Promise<{ ok: true; list: SimDevice[] } | { ok: false; message: string }> {
    const result = await this.run(['list', 'devices', 'available', '-j'], 30_000, 8_000_000);
    if (!result) return { ok: false, message: NOT_THERE };
    if (result.code !== 0) return { ok: false, message: result.err || 'simctl could not list the devices' };
    try {
      return { ok: true, list: simDevicesFrom(JSON.parse(result.out.toString('utf8'))) };
    } catch {
      return { ok: false, message: 'What simctl printed could not be read' };
    }
  }

  /** A screenshot of a booted device, as a data address's parts. */
  async frame(udid: string): Promise<{ mediaType: 'image/png' | 'image/jpeg'; data: string }> {
    if (!SIM_UDID.test(udid)) throw new Error('Not a device of simctl');
    const result = await this.run(['io', udid, 'screenshot', '--type=jpeg', '-'], 10_000, SIM_FRAME_MAX);
    if (!result) throw new Error(NOT_THERE);
    if (result.code !== 0) throw new Error(result.err || 'simctl could not take the screen');
    const mediaType = pictureType(result.out);
    if (!mediaType) throw new Error('simctl gave no picture');
    return { mediaType, data: result.out.toString('base64') };
  }

  /** Boots a device without the Simulator app's window (its screen is shown here). */
  async boot(udid: string): Promise<void> {
    if (!SIM_UDID.test(udid)) throw new Error('Not a device of simctl');
    const result = await this.run(['boot', udid], 120_000, 1_000_000);
    if (!result) throw new Error(NOT_THERE);
    // Already booted counts as success.
    if (result.code !== 0 && !/current state: Booted/i.test(result.err)) throw new Error(result.err || 'simctl could not start it');
  }
}
