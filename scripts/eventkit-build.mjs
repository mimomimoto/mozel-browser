// Mozel's helper for the Mac's Reminders and Calendar in a packaged macOS build (docs/decisions/0013-eventkit-helper.md),
// made by scripts/package.mjs before the app is signed, as the keeper's helpers are (scripts/keeper-build.mjs):
//
// - `mozel-eventkit`: packaging/eventkit/main.swift compiled with swiftc (Xcode's command line tools; no package), with
//   packaging/eventkit/Info.plist linked into its __TEXT,__info_plist (its identifier and the usage words), into
//   Contents/Helpers. Signed with the hardened runtime, the identifier com.mimomimoto.mozel.eventkit and
//   packaging/entitlements.eventkit.plist.
//
// `helperRequirement` is the code requirement Mozel checks the helper's signature against before it first starts it
// (main/agenda.ts), written into the app's own package.json inside the sealed archive, as the keeper's is.

import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { cdhashOf } from './keeper-build.mjs';

export const EVENTKIT_ID = 'com.mimomimoto.mozel.eventkit';

/** mozel-eventkit, compiled for the target; `work` holds the Info.plist it is linked with. */
export async function buildEventKitHelper({ root, arch, out, version, work, step, sh }) {
  step('building mozel-eventkit (the Reminders and Calendar helper)');
  await rm(out, { force: true });
  await mkdir(work, { recursive: true });
  await mkdir(path.dirname(out), { recursive: true });
  const plist = path.join(work, 'Info.plist');
  await cp(path.join(root, 'packaging/eventkit/Info.plist'), plist);
  sh('plutil', ['-replace', 'CFBundleShortVersionString', '-string', version, plist], { quiet: true });
  sh('plutil', ['-lint', plist], { quiet: true });
  const target = `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos12.0`;
  sh('xcrun', ['swiftc', '-O', '-swift-version', '5', '-target', target, '-framework', 'EventKit', '-framework', 'Foundation', '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist, '-o', out, path.join(root, 'packaging/eventkit/main.swift')]);
  return out;
}

/**
 * The requirement a helper's signature must meet: Mozel's team and the helper's identifier for a build signed with a
 * certificate, its own hash for one signed ad hoc (which runs on this Mac only). Null for an unsigned build.
 */
export function helperRequirement({ identityName, file, id }) {
  if (!identityName) return null;
  if (identityName === '-') {
    const hash = cdhashOf(file);
    return hash ? `identifier "${id}" and cdhash H"${hash}"` : null;
  }
  const team = /\(([A-Z0-9]{10})\)\s*$/.exec(identityName)?.[1];
  if (!team) throw new Error(`no team in the signing identity "${identityName}"`);
  return `identifier "${id}" and anchor apple generic and certificate leaf[subject.OU] = "${team}"`;
}
