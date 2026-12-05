// Packages Mozel for macOS, Windows and Linux from Electron's prebuilt distribution: the app code
// and node-pty are packed into one archive (app.asar; native code beside it), the executable
// and bundle are renamed, Electron's fuses are flipped in the binary, and the result is zipped
// (plus a signed DMG on macOS). No packaging dependency is installed; Apple's tools sign and
// notarize on macOS.
//
// Usage: node scripts/package.mjs [--platform darwin|win32|linux] [--arch arm64|x64] [--out <folder>]
//                                 [--no-sign] [--notarize] [--no-dmg] [--smoke] [--allow-missing-pty] [--no-keeper]
//                                 [--no-eventkit]
// On macOS the bundle gets Mozel's keeper and its notifier in Contents/Helpers (scripts/keeper-build.mjs; the keeper's
// Node is downloaded once from nodejs.org and checked against packaging/node.json); --no-keeper leaves both out. It
// gets the Reminders and Calendar helper there too (scripts/eventkit-build.mjs); --no-eventkit leaves it out.
// Defaults: the host platform and arch, into release/. A foreign target needs node-pty's
// prebuild for it (shipped for darwin and win32); Linux builds run on Linux (CI), where
// `npm ci` compiles it.
// Env (or .env, never printed): MOZEL_SIGN_IDENTITY, MOZEL_NOTARY_PROFILE, MOZEL_BUNDLE_ID,
// MOZEL_VERSION (the build's version instead of package.json's: an alpha, scripts/release.mjs),
// MOZEL_PUBLIC_BASE (where builds are served; the stable feed baked into the build), MOZEL_FEED_BASE (the folder
// this build's zip will be served from, for release/feed.json), MOZEL_FUSE_COOKIE_ENCRYPTION=0 (cookies are
// sealed unless this says no).

import { execFileSync, spawn } from 'node:child_process';
import { access, chmod, cp, mkdir, mkdtemp, open as openFile, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packAsar } from './asar.mjs';
import { ALERTS_ID, buildKeeperSea, buildNotifier, KEEPER_ID, keeperRequirement } from './keeper-build.mjs';
import { buildEventKitHelper, EVENTKIT_ID, helperRequirement } from './eventkit-build.mjs';
import { bundleVersion, ownCopy, parseVersion, PUBLIC_BASE_DEFAULT, sha256Hex } from './release-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
  const at = argv.indexOf(name);
  return at !== -1 && argv[at + 1] ? argv[at + 1] : fallback;
};

await loadDotEnv(path.join(root, '.env'));
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const electronVersion = JSON.parse(await readFile(path.join(root, 'node_modules/electron/package.json'), 'utf8')).version;
const name = pkg.productName ?? 'Mozel';
// An alpha is built from the same package.json with its own version (x.y.z-alpha.n); release.mjs sets it.
const version = process.env.MOZEL_VERSION || pkg.version;
if (!parseVersion(version)) throw new Error(`MOZEL_VERSION must be x.y.z or x.y.z-alpha.n, not ${version}`);
// The stable channel's feed this build reads (src/shared/updates.ts); the alpha's address is pasted into Settings.
const publicBase = (process.env.MOZEL_PUBLIC_BASE || PUBLIC_BASE_DEFAULT).replace(/\/+$/, '');
const stableFeed = `${publicBase}/mac/stable/feed.json`;
const bundleId = process.env.MOZEL_BUNDLE_ID || 'com.mimomimoto.mozel';
const platform = option('--platform', process.platform);
const arch = option('--arch', process.arch);
const isHost = platform === process.platform && arch === process.arch;
if (!['darwin', 'win32', 'linux'].includes(platform)) throw new Error(`unknown platform ${platform}`);
// Where the build lands. Another folder than release/ leaves what is there alone (a trial build).
const release = path.resolve(option('--out', path.join(root, 'release')));
const stage = path.join(release, `stage-${platform}-${arch}`);
// Cookies are sealed with a key from the system's keychain unless the build is told not to. A
// build that does not seal them must not open a profile whose cookies are sealed: the app
// knows which kind it is (package.json, below) and keeps to a profile of its own (main/profile.ts).
const sealsCookies = process.env.MOZEL_FUSE_COOKIE_ENCRYPTION !== '0';

const step = (msg) => console.log(`[package] ${msg}`);
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Versions/A/Frameworks/LaunchServices.framework/Versions/A/Support/lsregister';
const sh = (cmd, cmdArgs, opts = {}) => execFileSync(cmd, cmdArgs, { stdio: opts.quiet ? 'pipe' : 'inherit', encoding: 'utf8', ...opts });

/** How many times a notarization is sent, and how long one may take before it is ended and sent again. */
const NOTARY_TRIES = 3;
const NOTARY_TRY_MS = 12 * 60 * 1000;
/**
 * Sends a file to Apple's notary service and waits for its answer. A submission that does not finish in NOTARY_TRY_MS is
 * ended and sent again, up to NOTARY_TRIES times: notarytool can sit at "initiating connection to the Apple notary
 * service" for half an hour, and a fresh submission then goes through. An answer that refuses the file (Invalid) is not
 * sent again: it fails at once.
 */
function notarize(file, profile) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      sh('xcrun', ['notarytool', 'submit', file, '--keychain-profile', profile, '--wait'], { timeout: NOTARY_TRY_MS, killSignal: 'SIGTERM' });
      return;
    } catch (error) {
      const timedOut = error && (error.code === 'ETIMEDOUT' || error.signal === 'SIGTERM');
      if (!timedOut || attempt >= NOTARY_TRIES) throw error;
      step(`notarization did not finish in ${NOTARY_TRY_MS / 60000} min (attempt ${attempt} of ${NOTARY_TRIES}): sending it again`);
    }
  }
}

step(`target ${platform}-${arch} (Electron ${electronVersion}, Mozel ${version})`);
step('building');
sh(process.execPath, [path.join(root, 'scripts/build.mjs')]);
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });

const artifacts = [];
if (platform === 'darwin') await packageDarwin();
else if (platform === 'win32') await packageWin32();
else await packageLinux();

// A feed for this one build in Squirrel.Mac's static format (`serverType: 'json'`):
// what release.mjs merges into the channel's feed; by itself a template, with the zip under MOZEL_FEED_BASE.
const feedBase = (process.env.MOZEL_FEED_BASE || `${publicBase}/mac/stable`).replace(/\/+$/, '');
if (platform === 'darwin') {
  const zipFile = path.join(release, `${name}-${version}-${arch}.zip`);
  const zipBytes = await readFile(zipFile);
  const updateTo = { version, url: `${feedBase}/${name}-${version}-${arch}.zip`, name: version, notes: '', pub_date: new Date().toISOString(), sha256: sha256Hex(zipBytes), size: zipBytes.length };
  await writeFile(path.join(release, 'feed.json'), `${JSON.stringify({ currentRelease: version, releases: [{ version, updateTo }] }, null, 2)}\n`);
  artifacts.push(path.relative(root, path.join(release, 'feed.json')));
}
for (const a of artifacts) step(`→ ${a}`);
step('done');

// ----- macOS --------------------------------------------------------------------------------------

async function packageDarwin() {
  const appPath = path.join(stage, `${name}.app`);
  // node_modules/electron/dist exists after Electron's own install script ran; CI runners do not
  // always have it, so fall back to the same download the other platforms use.
  const local = path.join(root, 'node_modules/electron/dist/Electron.app');
  const source = isHost && (await exists(local)) ? local : path.join(await electronDist(), 'Electron.app');
  step('staging Electron.app');
  sh('cp', ['-R', source, appPath]); // cp -R keeps the framework symlinks
  const contents = path.join(appPath, 'Contents');
  await rename(path.join(contents, 'MacOS/Electron'), path.join(contents, `MacOS/${name}`));
  await rm(path.join(contents, 'Resources/default_app.asar'), { force: true });
  await rm(path.join(contents, 'Resources/electron.icns'), { force: true });
  await copyNotices(path.join(contents, 'Resources'), path.dirname(source));
  const frameworks = path.join(contents, 'Frameworks');
  for (const entry of await readdir(frameworks)) {
    const match = /^Electron (Helper.*)\.app$/.exec(entry);
    if (!match) continue;
    const helperName = `${name} ${match[1]}`;
    const from = path.join(frameworks, entry);
    const to = path.join(frameworks, `${helperName}.app`);
    await rename(path.join(from, 'Contents/MacOS', `Electron ${match[1]}`), path.join(from, 'Contents/MacOS', helperName));
    await rename(from, to);
    plutil(path.join(to, 'Contents/Info.plist'), { CFBundleName: helperName, CFBundleDisplayName: helperName, CFBundleExecutable: helperName, CFBundleIdentifier: `${bundleId}.helper` });
  }

  step('writing Info.plist');
  const infoPlist = path.join(contents, 'Info.plist');
  plutil(infoPlist, {
    CFBundleName: name,
    CFBundleDisplayName: name,
    CFBundleExecutable: name,
    CFBundleIdentifier: bundleId,
    // Squirrel compares the feed's currentRelease with this one (the whole version, an alpha's tag included);
    // CFBundleVersion must be up to three integers (Apple), so it carries a number made from it (release-lib.mjs).
    CFBundleShortVersionString: version,
    CFBundleVersion: bundleVersion(version),
    CFBundleIconFile: 'mozel.icns',
    NSHumanReadableCopyright: `© ${new Date().getFullYear()} Mozel`,
    LSApplicationCategoryType: 'public.app-category.productivity',
    NSCameraUsageDescription: 'A web page asked to use the camera. Mozel asks you before it is shared.',
    NSMicrophoneUsageDescription: 'A web page asked to use the microphone, or you began a dictation. Mozel asks you before a page may use it.',
    NSLocationUsageDescription: 'A web page asked for your location. Mozel asks you before it is shared.',
    // The dashboard's to-dos and calendar (docs/decisions/0013-eventkit-helper.md): macOS asks in Mozel's name, with these
    // words, when the user presses Allow on such a widget; the helper Mozel starts is held to Mozel's answer. The full
    // access keys for macOS 14 and later, the older ones for 12 and 13.
    NSRemindersFullAccessUsageDescription: 'Mozel shows your reminders on its dashboard, and completes or adds one when you tick or add it there. Mozel sends none of it anywhere.',
    NSRemindersUsageDescription: 'Mozel shows your reminders on its dashboard, and completes or adds one when you tick or add it there. Mozel sends none of it anywhere.',
    NSCalendarsFullAccessUsageDescription: 'Mozel shows today’s and tomorrow’s events from your calendars on its dashboard, beside its own automations. Mozel sends none of it anywhere.',
    NSCalendarsUsageDescription: 'Mozel shows today’s and tomorrow’s events from your calendars on its dashboard, beside its own automations. Mozel sends none of it anywhere.',
  });
  sh('plutil', ['-replace', 'CFBundleURLTypes', '-json', JSON.stringify([{ CFBundleURLName: 'Web site URL', CFBundleURLSchemes: ['http', 'https'] }]), infoPlist]);
  sh('plutil', ['-replace', 'CFBundleDocumentTypes', '-json', JSON.stringify([{ CFBundleTypeName: 'HTML document', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.html', 'public.xhtml'] }]), infoPlist]);

  step('rendering icon');
  await renderIcns(path.join(contents, 'Resources/mozel.icns'));

  let identity = null;
  if (!flag('--no-sign')) identity = process.env.MOZEL_SIGN_IDENTITY || findIdentity();

  // Mozel's keeper and its notifier (docs/decisions/0012-agent-keeper.md), signed before the app that seals them. The
  // keeper's requirement (Mozel's team and its identifier) goes into the app's own package.json, inside the archive.
  let requirement = null;
  const helpers = path.join(contents, 'Helpers');
  if (!flag('--no-keeper')) {
    await mkdir(helpers, { recursive: true });
    const keeper = await buildKeeperSea({ root, arch, out: path.join(helpers, 'mozel-keeper'), step, sh, licenceOut: path.join(contents, 'Resources/LICENSE.node.txt') });
    const alerts = await buildNotifier({ root, arch, out: path.join(helpers, 'Mozel Alerts.app'), version, icns: path.join(contents, 'Resources/mozel.icns'), step, sh });
    if (identity) {
      const timestamp = identity === '-' ? [] : ['--timestamp'];
      sh('codesign', ['--force', '--sign', identity, ...timestamp, '--options', 'runtime', '--identifier', KEEPER_ID, '--entitlements', path.join(root, 'packaging/entitlements.keeper.plist'), keeper], { quiet: true });
      sh('codesign', ['--force', '--sign', identity, ...timestamp, '--options', 'runtime', '--identifier', ALERTS_ID, alerts], { quiet: true });
      requirement = keeperRequirement({ identityName: identity === '-' ? '-' : describeIdentity(identity), keeper });
      sh('codesign', ['--verify', '--strict', `-R=${requirement}`, keeper]);
      step(`keeper signed; Mozel starts it only when it meets: ${requirement}`);
    } else step('keeper not signed (--no-sign): a build like this one does not start it');
    // The single executable starts (without the keeper's arguments it ends at once).
    if (isHost) sh(keeper, [], { quiet: true });
  } else step('no keeper (--no-keeper)');

  // The Reminders and Calendar helper (docs/decisions/0013-eventkit-helper.md): signed before the app that seals it, its
  // requirement (Mozel's team and its identifier) in the app's own package.json, as the keeper's. Mozel starts it only
  // when its signature meets that.
  let eventkitRequirement = null;
  if (!flag('--no-eventkit')) {
    const eventkit = await buildEventKitHelper({ root, arch, out: path.join(helpers, 'mozel-eventkit'), version, work: path.join(release, 'eventkit'), step, sh });
    if (identity) {
      const timestamp = identity === '-' ? [] : ['--timestamp'];
      sh('codesign', ['--force', '--sign', identity, ...timestamp, '--options', 'runtime', '--identifier', EVENTKIT_ID, '--entitlements', path.join(root, 'packaging/entitlements.eventkit.plist'), eventkit], { quiet: true });
      eventkitRequirement = helperRequirement({ identityName: identity === '-' ? '-' : describeIdentity(identity), file: eventkit, id: EVENTKIT_ID });
      sh('codesign', ['--verify', '--strict', `-R=${eventkitRequirement}`, eventkit]);
      step(`Reminders and Calendar helper signed; Mozel starts it only when it meets: ${eventkitRequirement}`);
    } else step('Reminders and Calendar helper not signed (--no-sign): a build like this one does not start it');
  } else step('no Reminders and Calendar helper (--no-eventkit)');

  const headerHash = await copyAppCode(path.join(contents, 'Resources'), { keeperRequirement: requirement, eventkitRequirement });
  // Electron checks the archive's header against this, and every file in it against the header.
  // The plist is under the app's signature, so the record cannot be changed without breaking it.
  sh('plutil', ['-replace', 'ElectronAsarIntegrity', '-json', JSON.stringify({ 'Resources/app.asar': { algorithm: 'SHA256', hash: headerHash } }), infoPlist]);
  await flipFuses(path.join(frameworks, 'Electron Framework.framework/Electron Framework'));

  if (identity) {
    step(`signing with ${identity === '-' ? 'an ad hoc signature' : describeIdentity(identity)}`);
    await signApp(appPath, identity);
    sh('codesign', ['--verify', '--deep', '--strict', '--verbose=1', appPath]);
  } else step('not signing (--no-sign)');

  if (flag('--notarize')) {
    const profile = process.env.MOZEL_NOTARY_PROFILE;
    if (!profile) throw new Error('--notarize needs MOZEL_NOTARY_PROFILE (xcrun notarytool store-credentials <profile>)');
    if (!identity || identity === '-' || !/Developer ID/.test(describeIdentity(identity))) throw new Error('Notarization needs a Developer ID Application identity');
    step('notarizing (this waits for Apple)');
    const zip = path.join(release, `${name}-${version}-notarize.zip`);
    await rm(zip, { force: true });
    sh('ditto', ['-c', '-k', '--keepParent', appPath, zip]);
    notarize(zip, profile);
    sh('xcrun', ['stapler', 'staple', appPath]);
    await rm(zip, { force: true });
  }

  const zipOut = path.join(release, `${name}-${version}-${arch}.zip`);
  await rm(zipOut, { force: true });
  sh('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zipOut]);
  artifacts.push(path.relative(root, zipOut));
  if (!flag('--no-dmg')) {
    const dmgRoot = path.join(release, 'dmg');
    await rm(dmgRoot, { recursive: true, force: true });
    await mkdir(dmgRoot);
    sh('cp', ['-R', appPath, path.join(dmgRoot, `${name}.app`)]);
    await symlink('/Applications', path.join(dmgRoot, 'Applications'));
    const dmg = path.join(release, `${name}-${version}-${arch}.dmg`);
    await rm(dmg, { force: true });
    sh('hdiutil', ['create', '-volname', name, '-srcfolder', dmgRoot, '-ov', '-format', 'UDZO', dmg], { quiet: true });
    forgetInLaunchServices(path.join(dmgRoot, `${name}.app`));
    if (identity && identity !== '-') sh('codesign', ['--force', '--sign', identity, '--timestamp', dmg]);
    // The disk image is notarized and stapled too, not only the app inside it: Gatekeeper judges a downloaded DMG
    // itself when it is opened (an image that is not notarized reads "Unnotarized Developer ID").
    if (flag('--notarize')) {
      step('notarizing the disk image (this waits for Apple)');
      notarize(dmg, process.env.MOZEL_NOTARY_PROFILE);
      sh('xcrun', ['stapler', 'staple', dmg]);
    }
    await rm(dmgRoot, { recursive: true, force: true });
    artifacts.push(path.relative(root, dmg));
  }
  try {
    if (flag('--smoke')) await smoke(path.join(contents, 'MacOS', name));
  } finally {
    forgetInLaunchServices(appPath);
  }
}

/**
 * Takes a copy of the app that this run made out of LaunchServices' records. macOS hands a link clicked in any app to
 * the copy of the default browser's bundle id with the highest version it has recorded, and it records a bundle that
 * is launched (the smoke run). Left recorded, the copies of a build in release/ (the stage and the DMG's folder),
 * newer than the Mozel in /Applications, would take every link and start as a second Mozel beside the one in use.
 * Only this run's own copies inside its output folder are named here, never
 * /Applications (`ownCopy`); a copy LaunchServices does not know is no error. Launching the stage by hand afterwards
 * records it again.
 */
function forgetInLaunchServices(bundle) {
  const copy = ownCopy(release, bundle);
  if (!copy) throw new Error(`not a copy this run made: ${bundle}`);
  try {
    sh(LSREGISTER, ['-u', copy], { quiet: true });
    step(`LaunchServices forgot ${path.relative(root, copy)}`);
  } catch (error) {
    step(`LaunchServices kept ${path.relative(root, copy)}: ${String(error.message).split('\n')[0]}`);
  }
}

// ----- Windows ------------------------------------------------------------------------------------

async function packageWin32() {
  const dist = await electronDist();
  const dir = path.join(stage, `${name}-${platform}-${arch}`);
  step('staging electron (win32)');
  await cp(dist, dir, { recursive: true });
  await rename(path.join(dir, 'electron.exe'), path.join(dir, `${name}.exe`));
  await rm(path.join(dir, 'resources/default_app.asar'), { force: true });
  await copyNotices(dir, dir);
  await copyAppCode(path.join(dir, 'resources'));
  await flipFuses(path.join(dir, `${name}.exe`));
  // The exe keeps Electron's icon and version resource: editing them needs rcedit (a Windows tool).
  await writeFile(path.join(dir, 'README.txt'), `${name} ${version}\n\nRun ${name}.exe. Windows SmartScreen shows "unknown publisher" for an unsigned app: choose More info → Run anyway.\nSettings live in %APPDATA%\\${name}.\n`);
  const zipOut = path.join(release, `${name}-${version}-${platform}-${arch}.zip`);
  await rm(zipOut, { force: true });
  zipDir(stage, path.basename(dir), zipOut);
  artifacts.push(path.relative(root, zipOut));
  if (flag('--smoke') && isHost) await smoke(path.join(dir, `${name}.exe`));
}

// ----- Linux --------------------------------------------------------------------------------------

async function packageLinux() {
  const dist = await electronDist();
  const slug = name.toLowerCase();
  const dir = path.join(stage, `${slug}-${version}-${platform}-${arch}`);
  step('staging electron (linux)');
  await cp(dist, dir, { recursive: true });
  await rename(path.join(dir, 'electron'), path.join(dir, slug));
  await rm(path.join(dir, 'resources/default_app.asar'), { force: true });
  await copyNotices(dir, dir);
  await copyAppCode(path.join(dir, 'resources'));
  await flipFuses(path.join(dir, slug));
  await cp(path.join(root, 'assets/icon-512.png'), path.join(dir, `${slug}.png`));
  await writeFile(
    path.join(dir, `${slug}.desktop`),
    `[Desktop Entry]\nName=${name}\nComment=${pkg.description}\nExec=${slug} %U\nIcon=${slug}\nTerminal=false\nType=Application\nCategories=Network;WebBrowser;\nMimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;\nStartupWMClass=${name}\n`,
  );
  await writeFile(
    path.join(dir, 'README.txt'),
    `${name} ${version}\n\nRun ./${slug}. Chromium's sandbox needs either unprivileged user namespaces (the default on most distributions) or\nthe SUID helper, set up as root: chown root:root chrome-sandbox && chmod 4755 chrome-sandbox\nTo add a launcher: copy ${slug}.desktop to ~/.local/share/applications/ with Exec and Icon pointing at this folder.\n`,
  );
  await chmod(path.join(dir, slug), 0o755);
  const tarOut = path.join(release, `${name}-${version}-${platform}-${arch}.tar.gz`);
  await rm(tarOut, { force: true });
  sh('tar', ['-czf', tarOut, '-C', stage, path.basename(dir)]);
  artifacts.push(path.relative(root, tarOut));
  if (flag('--smoke') && isHost) await smoke(path.join(dir, slug));
}

// ----- shared steps --------------------------------------------------------------------------------

/**
 * The licence notices a build carries: Electron's own licence and Chromium's notices (LICENSE and LICENSES.chromium.html
 * at the top of Electron's distribution, beside Electron.app on macOS), Mozel's licence, and the build's
 * dist/THIRD_PARTY_NOTICES.md (written by scripts/build.mjs from what esbuild bundled; scripts/third-party-notices.mjs).
 * On macOS the keeper's Node.js LICENSE goes there too (LICENSE.node.txt, buildKeeperSea). Where the distribution was copied into `dest` itself (Windows, Linux), Electron's
 * LICENSE is renamed so that it is not taken for Mozel's.
 */
async function copyNotices(dest, electronRoot) {
  step('copying licence notices');
  const electronLicence = path.join(electronRoot, 'LICENSE');
  if (electronRoot === dest) await rename(electronLicence, path.join(dest, 'LICENSE.electron.txt'));
  else {
    await cp(electronLicence, path.join(dest, 'LICENSE.electron.txt'));
    await cp(path.join(electronRoot, 'LICENSES.chromium.html'), path.join(dest, 'LICENSES.chromium.html'));
  }
  await cp(path.join(root, 'LICENSE'), path.join(dest, 'LICENSE.txt'));
  await cp(path.join(root, 'dist/THIRD_PARTY_NOTICES.md'), path.join(dest, 'THIRD_PARTY_NOTICES.md'));
}

/** Electron's prebuilt distribution for the target, downloaded once into release/cache. */
async function electronDist() {
  const cache = path.join(root, 'release', 'cache');
  const zip = path.join(cache, `electron-v${electronVersion}-${platform}-${arch}.zip`);
  const dir = path.join(cache, `electron-v${electronVersion}-${platform}-${arch}`);
  if (await exists(path.join(dir, 'version'))) return dir;
  await mkdir(cache, { recursive: true });
  if (!(await exists(zip))) {
    const url = `https://github.com/electron/electron/releases/download/v${electronVersion}/${path.basename(zip)}`;
    step(`downloading ${url}`);
    sh('curl', ['-L', '--fail', '--silent', '--show-error', '-o', zip, url]);
  }
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  step('extracting Electron');
  if (process.platform === 'win32') sh('tar', ['-xf', zip, '-C', dir]);
  else sh('unzip', ['-q', zip, '-d', dir]);
  return dir;
}

/**
 * Puts the app's code into `resources` as one archive, app.asar, with what must be a real
 * file (node-pty's native module and its helper programs) beside it in app.asar.unpacked.
 * Returns the hash of the archive's header.
 */
async function copyAppCode(resources, extra = {}) {
  step('copying app code');
  const appDir = path.join(resources, 'app');
  await mkdir(appDir, { recursive: true });
  await cp(path.join(root, 'dist'), path.join(appDir, 'dist'), { recursive: true, filter: (src) => !src.endsWith('.map') });
  // The window's own icon where the system takes it from the window (Windows, Linux): src/main/window.ts.
  await mkdir(path.join(appDir, 'assets'), { recursive: true });
  await cp(path.join(root, 'assets/icon-512.png'), path.join(appDir, 'assets/icon-512.png'));
  // The marks of the hosts of conversations (assets/hosts/NOTICE.md), read by main for Settings: src/main/agent-hosts.ts.
  await cp(path.join(root, 'assets/hosts'), path.join(appDir, 'assets/hosts'), { recursive: true });
  await writeFile(
    path.join(appDir, 'package.json'),
    JSON.stringify({ name: pkg.name, productName: name, version, description: pkg.description, private: true, main: pkg.main, type: pkg.type, mozel: { sealsCookies, stableFeed, ...(extra.keeperRequirement ? { keeperRequirement: extra.keeperRequirement } : {}), ...(extra.eventkitRequirement ? { eventkitRequirement: extra.eventkitRequirement } : {}) } }, null, 2),
  );
  const ptySrc = path.join(root, 'node_modules/node-pty');
  const ptyDst = path.join(appDir, 'node_modules/node-pty');
  await mkdir(ptyDst, { recursive: true });
  await cp(path.join(ptySrc, 'package.json'), path.join(ptyDst, 'package.json'));
  await cp(path.join(ptySrc, 'LICENSE'), path.join(ptyDst, 'LICENSE'));
  await cp(path.join(ptySrc, 'lib'), path.join(ptyDst, 'lib'), { recursive: true, filter: (src) => !src.endsWith('.map') && !src.endsWith('.test.js') });
  const prebuild = path.join(ptySrc, 'prebuilds', `${platform}-${arch}`);
  const built = path.join(ptySrc, 'build/Release');
  if (await exists(prebuild)) {
    await cp(prebuild, path.join(ptyDst, 'prebuilds', `${platform}-${arch}`), { recursive: true, filter: (src) => !src.endsWith('.pdb') });
    const helper = path.join(ptyDst, 'prebuilds', `${platform}-${arch}`, 'spawn-helper');
    if (await exists(helper)) await chmod(helper, 0o755);
  } else if (isHost && (await exists(path.join(built, 'pty.node')))) {
    // Compiled by `npm ci` on this machine (Linux): node-pty looks in build/Release first.
    await cp(built, path.join(ptyDst, 'build/Release'), { recursive: true, filter: (src) => /\.node$|spawn-helper$|Release$/.test(src) });
  } else if (flag('--allow-missing-pty')) {
    step(`WARNING: no node-pty binary for ${platform}-${arch}; the terminal will not work in this build`);
  } else {
    throw new Error(`node-pty has no binary for ${platform}-${arch}. Build on that platform (npm ci compiles it) or pass --allow-missing-pty for a layout check.`);
  }
  step('packing app.asar');
  const packed = await packAsar(appDir, path.join(resources, 'app.asar'), { unpack: (rel) => /\.(node|dll|exe)$|(^|\/)spawn-helper$/.test(rel) });
  await rm(appDir, { recursive: true, force: true });
  step(`app.asar: ${packed.files.length} files inside, ${packed.unpacked.length} beside it`);
  return packed.headerHash;
}

/**
 * Electron fuses live in the binary after a sentinel: one version byte, one count byte, then one
 * ASCII digit per fuse ('0' off, '1' on). Order (v1): RunAsNode, EnableCookieEncryption,
 * EnableNodeOptionsEnvironmentVariable, EnableNodeCliInspectArguments,
 * EnableEmbeddedAsarIntegrityValidation, OnlyLoadAppFromAsar, LoadBrowserProcessSpecificV8Snapshot,
 * GrantFileProtocolExtraPrivileges. Later fuses keep their shipped value.
 */
async function flipFuses(binary) {
  step('flipping fuses');
  const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
  const data = await readFile(binary);
  const at = data.indexOf(sentinel);
  if (at === -1) throw new Error(`fuse sentinel not found in ${path.basename(binary)}`);
  const head = at + sentinel.length;
  if (data[head] !== 1) throw new Error(`unknown fuse wire version ${data[head]}`);
  const count = data[head + 1];
  // Cookies: sealed unless the build was told otherwise (see `sealsCookies` above).
  const cookies = sealsCookies ? '1' : '0';
  // The app's code: only from app.asar (a folder put beside it is not loaded), and on macOS
  // checked against the hash in Info.plist. Windows keeps that hash in a resource of the exe,
  // which needs a Windows tool to write, and Linux has no such check: the archive is still the
  // only place code is loaded from there.
  const integrity = platform === 'darwin' ? '1' : '0';
  const wanted = ['0', cookies, '0', '0', integrity, '1', '0', '0'];
  if (count < wanted.length) throw new Error(`only ${count} fuses present`);
  const before = data.subarray(head + 2, head + 2 + count).toString();
  for (let i = 0; i < wanted.length; i++) data[head + 2 + i] = wanted[i].charCodeAt(0);
  const after = data.subarray(head + 2, head + 2 + count).toString();
  await writeFile(binary, data);
  step(`fuses ${before} → ${after} (RunAsNode off, cookie encryption ${cookies === '1' ? 'on' : 'off'}, NODE_OPTIONS and --inspect off, asar integrity ${integrity === '1' ? 'on' : 'off'}, code from app.asar only, file: privileges off)`);
}

/**
 * The .icns from assets/icon-1024.png, the picture `npm run icon` makes of assets/icon.svg with
 * its transparency (Quick Look would fill what is clear with white). The 16 and 32 px entries come
 * from assets/icon-16.png and icon-32.png, made of assets/icon-small.svg (the icon's small version:
 * the O on Night with a larger disc and a cream one pixel wide).
 */
async function renderIcns(target) {
  const iconDir = path.join(release, 'icon');
  await mkdir(iconDir, { recursive: true });
  const master = path.join(root, 'assets/icon-1024.png');
  const iconset = path.join(iconDir, 'mozel.iconset');
  await rm(iconset, { recursive: true, force: true });
  await mkdir(iconset);
  const small = [
    [16, 'icon_16x16.png'],
    [32, 'icon_16x16@2x.png'],
    [32, 'icon_32x32.png'],
  ];
  for (const [size, file] of small) await cp(path.join(root, `assets/icon-${size}.png`), path.join(iconset, file));
  const sizes = [
    [64, 'icon_32x32@2x.png'],
    [128, 'icon_128x128.png'],
    [256, 'icon_128x128@2x.png'],
    [256, 'icon_256x256.png'],
    [512, 'icon_256x256@2x.png'],
    [512, 'icon_512x512.png'],
    [1024, 'icon_512x512@2x.png'],
  ];
  for (const [size, file] of sizes) sh('sips', ['-z', String(size), String(size), master, '--out', path.join(iconset, file)], { quiet: true });
  sh('iconutil', ['-c', 'icns', iconset, '-o', target]);
}

/** Zips `entry` inside `parent` with the tool each OS has: ditto on macOS, bsdtar elsewhere. */
function zipDir(parent, entry, out) {
  if (process.platform === 'darwin') sh('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', path.join(parent, entry), out]);
  else sh('tar', ['-a', '-cf', out, '-C', parent, entry]);
}

async function smoke(executable) {
  step('smoke: launching the packaged app once');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mozel-pkg-smoke-'));
  const code = await new Promise((resolve) => {
    // The mock keychain keeps macOS from asking whether this (newly signed) binary may read the
    // "Mozel Safe Storage" key; the real first launch asks once.
    const child = spawn(executable, ['--use-mock-keychain'], {
      // (MOZEL_ONBOARDING=0: the picture is of the window, not of the first-run sheet a packaged first start shows.)
      env: { ...process.env, MOZEL_USER_DATA: path.join(dir, 'profile'), MOZEL_ONBOARDING: '0', MOZEL_SMOKE_DIR: dir, MOZEL_SMOKE_STEPS: JSON.stringify([{ wait: 1500 }, { capture: 'packaged' }]) },
      stdio: 'inherit',
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve('timeout');
    }, 60_000);
    child.on('exit', (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  const shot = path.join(dir, 'packaged.png');
  const ok = code === 0 && (await exists(shot));
  if (!ok) throw new Error(`smoke failed: exit ${code}, screenshot ${ok ? 'written' : 'missing'} (${dir})`);
  step(`smoke ok: ${shot}`);
}

// ----- helpers ---------------------------------------------------------------------------------

function plutil(file, values) {
  for (const [key, value] of Object.entries(values)) sh('plutil', ['-replace', key, '-string', value, file], { quiet: true });
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function loadDotEnv(file) {
  if (!(await exists(file))) return;
  for (const line of (await readFile(file, 'utf8')).split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, '$2');
    if (!(match[1] in process.env)) process.env[match[1]] = value;
  }
}

function identities() {
  const out = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  return [...out.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/gm)].map((m) => ({ hash: m[1], name: m[2] }));
}

function findIdentity() {
  const all = identities();
  const pick = all.find((i) => i.name.startsWith('Developer ID Application')) ?? all.find((i) => i.name.startsWith('Apple Development')) ?? all.find((i) => i.name.startsWith('Apple Distribution'));
  if (!pick) {
    step('no signing identity in the keychain: ad hoc signature (runs on this Mac only)');
    return '-';
  }
  if (!pick.name.startsWith('Developer ID')) step('no Developer ID certificate: the app runs here but cannot be notarized or shared');
  return pick.hash;
}

function describeIdentity(id) {
  if (id === '-') return 'ad hoc';
  return identities().find((i) => i.hash === id || i.name === id)?.name ?? id;
}

async function isMachO(file) {
  const info = await stat(file);
  if (!info.isFile() || info.size < 4) return false;
  const fd = await openFile(file, 'r');
  try {
    const buf = Buffer.alloc(4);
    await fd.read(buf, 0, 4, 0);
    return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(buf.readUInt32BE(0));
  } finally {
    await fd.close();
  }
}

async function walkFiles(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

/** Signs inside-out: loose Mach-O files, then frameworks and helpers, then the app itself. */
async function signApp(app, id) {
  const timestamp = id === '-' ? [] : ['--timestamp'];
  const sign = (target, entitlements) => sh('codesign', ['--force', '--sign', id, ...timestamp, '--options', 'runtime', ...(entitlements ? ['--entitlements', entitlements] : []), target], { quiet: true });
  const fw = path.join(app, 'Contents/Frameworks');
  const resourcesApp = path.join(app, 'Contents/Resources/app.asar.unpacked');
  const frameworkDirs = (await readdir(fw)).filter((e) => e.endsWith('.framework')).map((e) => path.join(fw, e));
  for (const dir of frameworkDirs) {
    const versionDir = path.join(dir, 'Versions/A');
    const mainBinary = path.join(versionDir, path.basename(dir, '.framework'));
    for (const file of await walkFiles(versionDir)) {
      if (file === mainBinary || !(await isMachO(file))) continue;
      sign(file);
    }
  }
  // Native files beside the archive; a build without node-pty (--allow-missing-pty) has none.
  for (const file of await walkFiles(resourcesApp).catch(() => [])) if (await isMachO(file)) sign(file);
  for (const dir of frameworkDirs) sign(dir);
  for (const entry of await readdir(fw)) {
    if (!entry.endsWith('.app')) continue;
    const utility = /Helper\.app$/.test(entry);
    sign(path.join(fw, entry), path.join(root, 'packaging', utility ? 'entitlements.helper-utility.plist' : 'entitlements.helper.plist'));
  }
  sign(app, path.join(root, 'packaging/entitlements.plist'));
}
