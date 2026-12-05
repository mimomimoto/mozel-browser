// The two helpers of Mozel's keeper in a packaged macOS build (docs/decisions/0012-agent-keeper.md), made by
// scripts/package.mjs before the app is signed:
//
// - `mozel-keeper`: the official Node.js (packaging/node.json: its version and SHA-256, downloaded at packaging time
//   only, never at the user's runtime) made a single executable application with its own `--build-sea`, so that the
//   binary runs dist/keeper/index.cjs and nothing else. Signed with the hardened runtime, the identifier
//   com.mimomimoto.mozel.keeper and packaging/entitlements.keeper.plist.
// - `Mozel Alerts.app`: packaging/notifier/main.swift compiled with swiftc (Xcode's command line tools; no package),
//   with packaging/notifier/Info.plist and Mozel's icon.
//
// `keeperRequirement` is the code requirement Mozel checks the keeper's signature against before it starts it
// (main/agent/keeper-client.ts `verifySignature`), written into the app's own package.json inside the sealed archive.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, chmod, copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const KEEPER_ID = 'com.mimomimoto.mozel.keeper';
export const ALERTS_ID = 'com.mimomimoto.mozel.alerts';

const exists = (file) =>
  access(file).then(
    () => true,
    () => false,
  );

/**
 * The official Node binary for the target, from release/cache (downloaded once, checked against packaging/node.json's
 * SHA-256 every time it is used). Returns the path of its `bin/node`.
 */
export async function officialNode({ root, arch, step, sh }) {
  const pin = JSON.parse(await readFile(path.join(root, 'packaging/node.json'), 'utf8'));
  const want = pin.sha256[`darwin-${arch}`];
  if (!want) throw new Error(`packaging/node.json names no Node for darwin-${arch}`);
  const name = `node-v${pin.version}-darwin-${arch}`;
  const cache = path.join(root, 'release', 'cache');
  const archive = path.join(cache, `${name}.tar.gz`);
  await mkdir(cache, { recursive: true });
  if (!(await exists(archive))) {
    const url = `https://nodejs.org/dist/v${pin.version}/${name}.tar.gz`;
    step(`downloading ${url}`);
    sh('curl', ['-L', '--fail', '--silent', '--show-error', '-o', archive, url]);
  }
  const got = createHash('sha256').update(await readFile(archive)).digest('hex');
  if (got !== want) {
    await rm(archive, { force: true });
    throw new Error(`${name}.tar.gz does not have the SHA-256 packaging/node.json names (${got}): it was removed, nothing was built from it`);
  }
  step(`Node ${pin.version} (${arch}) checked: SHA-256 ${got.slice(0, 16)}…`);
  const dir = path.join(cache, name);
  const node = path.join(dir, 'bin', 'node');
  // Node's LICENSE (its own and its bundled components' notices) ships beside the keeper: nodeLicence() below.
  if (!(await exists(node)) || !(await exists(path.join(dir, 'LICENSE')))) {
    await mkdir(cache, { recursive: true });
    sh('tar', ['-xzf', archive, '-C', cache, `${name}/bin/node`, `${name}/LICENSE`]);
  }
  return node;
}

/** The LICENSE of the official Node release a keeper is built from (beside its bin/, as the release's archive has it). */
export function nodeLicence(node) {
  return path.join(path.dirname(path.dirname(node)), 'LICENSE');
}

/** The keeper as a single executable: the official Node with dist/keeper/index.cjs inside it. */
export async function buildKeeperSea({ root, arch, out, step, sh, licenceOut }) {
  const node = await officialNode({ root, arch, step, sh });
  // Where the packaged app keeps Node's licence (Contents/Resources: a plain file in Contents/Helpers is not code).
  if (licenceOut) await copyFile(nodeLicence(node), licenceOut);
  const work = path.join(root, 'release', 'keeper');
  await mkdir(work, { recursive: true });
  const config = path.join(work, 'sea-config.json');
  // The executable keeps the main script's path as it was given: a copy beside the config, named relative to it, keeps
  // the build folder out of the app.
  await copyFile(path.join(root, 'dist/keeper/index.cjs'), path.join(work, 'keeper.cjs'));
  await writeFile(config, JSON.stringify({ main: 'keeper.cjs', output: out, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }, null, 2));
  await rm(out, { force: true });
  step('building the keeper (a single executable of Node)');
  sh(node, ['--build-sea', 'sea-config.json'], { cwd: work });
  await chmod(out, 0o755);
  // The official binary's own signature does not hold for the made one: it is signed again below, as Mozel.
  try {
    sh('codesign', ['--remove-signature', out], { quiet: true });
  } catch {
    /* none to remove */
  }
  return out;
}

/** Mozel Alerts.app, compiled for the target. */
export async function buildNotifier({ root, arch, out, version, icns, step, sh }) {
  step('building Mozel Alerts (the keeper’s notifier)');
  await rm(out, { recursive: true, force: true });
  const contents = path.join(out, 'Contents');
  await mkdir(path.join(contents, 'MacOS'), { recursive: true });
  await mkdir(path.join(contents, 'Resources'), { recursive: true });
  const target = `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos12.0`;
  sh('xcrun', ['swiftc', '-O', '-target', target, '-framework', 'AppKit', '-framework', 'UserNotifications', '-o', path.join(contents, 'MacOS', 'Mozel Alerts'), path.join(root, 'packaging/notifier/main.swift')]);
  const plist = path.join(contents, 'Info.plist');
  await cp(path.join(root, 'packaging/notifier/Info.plist'), plist);
  sh('plutil', ['-replace', 'CFBundleShortVersionString', '-string', version, plist], { quiet: true });
  sh('plutil', ['-lint', plist], { quiet: true });
  if (icns) await cp(icns, path.join(contents, 'Resources', 'mozel.icns'));
  return out;
}

/**
 * The requirement the keeper's signature must meet: Mozel's team and the keeper's identifier for a build signed with a
 * certificate, the keeper's own hash for one signed ad hoc (which runs on this Mac only). Null for an unsigned build.
 */
export function keeperRequirement({ identityName, keeper }) {
  if (!identityName) return null;
  if (identityName === '-') {
    // (The keeper is one architecture's binary, as the official Node of each is: one hash names it.)
    const hash = cdhashOf(keeper);
    return hash ? `identifier "${KEEPER_ID}" and cdhash H"${hash}"` : null;
  }
  const team = /\(([A-Z0-9]{10})\)\s*$/.exec(identityName)?.[1];
  if (!team) throw new Error(`no team in the signing identity "${identityName}"`);
  return `identifier "${KEEPER_ID}" and anchor apple generic and certificate leaf[subject.OU] = "${team}"`;
}

/** The CDHash codesign reports of a signed file (it writes its report to its error output); null when there is none. */
export function cdhashOf(file) {
  const report = spawnSync('codesign', ['-dvvv', file], { encoding: 'utf8' });
  return /CDHash=([0-9a-f]{40})/.exec(`${report.stdout ?? ''}${report.stderr ?? ''}`)?.[1] ?? null;
}
