# Releasing Mozel

Builds are made on a Mac, signed with a Developer ID, notarized, and uploaded to a Cloudflare R2
bucket (`MOZEL_R2_BUCKET`), served at a public https base (`MOZEL_PUBLIC_BASE`; written
`<public base>` below). The defaults of both are `BUCKET_DEFAULT` and `PUBLIC_BASE_DEFAULT` in
`scripts/release-lib.mjs`. The project's site links to the DMG; the app's updater reads the
stable feed baked into the build. There is one channel, stable: Settings › About › Updates has a
switch for automatic checks and the status (below).

| where in the bucket | version | keeps | asks first |
| --- | --- | --- | --- |
| `mac/stable/` and `mac/Mozel-latest.dmg` | `x.y.z` from package.json | 3 builds | always |

Everything goes through `scripts/release.mjs`:

```sh
npm run release:stable                     # asks "Release Mozel x.y.z at <public base>? [y/N]"; version, build, notarize, upload, prune, tag
npm run release:rollback                   # feed.json ← feed.previous.json (and back)
npm run release:<any> -- --dry-run         # prints the plan; builds, sends and tags nothing
```

Nothing is sent anywhere by any other script; `package.mjs` alone only writes into `release/`.

## First-time setup (once)

1. **Developer ID Application certificate.** Join the Apple Developer Program; in Xcode › Settings ›
   Accounts › Manage Certificates › + › *Developer ID Application*. `security find-identity -v -p
   codesigning` then lists `Developer ID Application: <name> (<team>)`.
2. **notarytool profile.** An app-specific password at appleid.apple.com, then once:
   `xcrun notarytool store-credentials <profile> --apple-id <apple id> --team-id <team> --password <app-specific password>`
   and `MOZEL_NOTARY_PROFILE=<profile>` in `.env`. The password lives in the keychain, never in the repo.
3. **wrangler login.** `npx wrangler login` (installed as a dev dependency; a browser window asks you
   to allow it once). The bucket and its custom domain are made with it. `npx wrangler whoami` says
   whether the login holds. No API token, no keychain item.
4. **`.env`** (git-ignored; the scripts read it and print none of it):
   ```
   MOZEL_NOTARY_PROFILE=<profile>
   # optional: MOZEL_R2_BUCKET=<bucket>   MOZEL_PUBLIC_BASE=https://<download host>
   ```

When something is missing the script names the item and the step above, and stops before anything
is built or sent. It refuses to run without a Developer ID identity, without notarization, with
a dirty working tree, or for a version already tagged.

## What a release does

1. **Version.** package.json's version as it stands (bump it in a commit of its own first); refused
   if `v<version>` is tagged. `--version x.y.z` overrides. Nothing edits package.json.
2. **Notes.** The text of `docs/release-notes/<version>.md`, written for users; the release is
   refused before the build when that file is missing or empty. They are `notes` in the feed and in
   `latest.json`.
3. **Build.** `MOZEL_VERSION=… MOZEL_PUBLIC_BASE=… MOZEL_FEED_BASE=… node scripts/package.mjs
   --notarize` (below). A file over wrangler's limit (300 MiB) stops the run before any upload;
   the zip is about 120 MB, the DMG about 132 MB.
4. **Read the bucket.** `manifest.json` (which builds are there, which the feed names, which it named
   before) and the current `feed.json`, with `wrangler r2 object get … --remote`.
5. **Upload, in this order**, each one `wrangler r2 object put <bucket>/<key> --remote
   --content-type …`: the zip, the DMG, `mac/Mozel-latest.dmg` and `mac/latest.json`, the feed that
   was there as `feed.previous.json`, `manifest.json`, and **`feed.json` last**, so the feed never
   names a file that is not there yet. A failed upload stops the run with the feed untouched.
   Versioned files are sent with a year of `Cache-Control`, the JSON files with `no-cache`.
6. **Prune.** Builds beyond 3, oldest first, except the version the feed names and the one before
   it; `wrangler r2 object delete`.
7. **Tag** `v<version>` locally (not pushed) and print the download and feed addresses.

`--dry-run` prints steps 1, 2, 3 (the command), 5, 6 and 7 as a plan and reads nothing from the
bucket (so it cannot know the previous feed or what would be pruned).

### Keys

```
mac/stable/Mozel-0.2.0-arm64.zip        the Squirrel payload
mac/stable/Mozel-0.2.0-arm64.dmg
mac/stable/feed.json                    what the app reads (baked into the build)
mac/stable/feed.previous.json           for a rollback
mac/stable/manifest.json                the script's own record (wrangler cannot list objects)
mac/Mozel-latest.dmg                    the site's download button
mac/latest.json                         { version, dmg, dmgVersioned, zip, pub_date, notes }
```

### Rolling back

`npm run release:rollback` reads `feed.json`, `feed.previous.json` and `manifest.json`, swaps the two
feeds, moves the manifest's `current` and `previous` the other way, and puts the previous DMG back as
`mac/Mozel-latest.dmg` with a new `latest.json`. Apps on the newer build see an older
`currentRelease` and do nothing ("Not downgrading", below); apps that have not updated yet get the
older build. A second rollback undoes the first. Pruning never removes the previous feed's build, so
the rollback target is always there. Without a `feed.previous.json` (the first release) the command
says so and changes nothing.

### Cloudflare, by hand

Only wrangler touches the bucket: `wrangler r2 object put|get|delete <bucket>/<key> --remote` (the
`--remote` flag is needed; without it wrangler works on a local store). `put` reads the file into
one request and refuses files over **300 MiB** (`MAX_UPLOAD_SIZE_BYTES` in wrangler 4.173.1;
`r2 object put --help` does not state it, the error does). The script sets
`WRANGLER_SEND_METRICS=false` so wrangler sends no usage metrics. No object listing exists in
wrangler, hence `manifest.json`.

## The feed

Electron's `autoUpdater` on macOS is Squirrel.Mac. Mozel used its default server mode
(`setFeedURL({ url })`) until 2026-11-20. That mode cannot be served by a static file:

- Squirrel.Mac's README, "Server Support": *"If an update is required your server should respond
  with a status code of 200 OK and include the update JSON in the body. … If no update is required
  your server must respond with a status code of 204 No Content."* And of the JSON: *"Squirrel
  **will** download and install this update, even if the version of the update is the same as the
  currently running version."* (https://github.com/Squirrel/Squirrel.Mac#server-support)
- The source agrees: in `SQRLUpdater.m` the `RELEASESERVER` path returns an empty signal on 204 and
  otherwise hands the body to `updateFromJSONData:` and `downloadAndPrepareUpdate:`; there is no
  version comparison (https://github.com/Squirrel/Squirrel.Mac/blob/master/Squirrel/SQRLUpdater.m).
- A file on R2 always answers 200. So the old feed would have made every Mozel fetch and install
  the same build every six hours. The problem was real.

The static format instead (README, "Update File JSON Format"; Electron:
`setFeedURL({ url, serverType: 'json' })`, https://www.electronjs.org/docs/latest/api/auto-updater):

```json
{
  "currentRelease": "0.2.1",
  "releases": [
    { "version": "0.2.1", "updateTo": { "version": "0.2.1", "url": "<public base>/mac/stable/Mozel-0.2.1-arm64.zip", "name": "0.2.1", "notes": "…", "pub_date": "2026-11-20T12:00:00.000Z", "sha256": "…", "size": 123456789 } },
    { "version": "0.2.0", "updateTo": { "…": "…" } }
  ]
}
```

How Squirrel reads it (`SQRLUpdater.m`, `JSONFILE` mode): `currentRelease` is compared with the
version Electron passed in (`initWithUpdateRequest:forVersion:` with `Browser::GetVersion()`, that
is `app.getVersion()`, the bundle's `CFBundleShortVersionString`). Equal → *"The running client is
already the latest version"*, nothing happens. `[version compare:currentRelease
options:NSNumericSearch] == NSOrderedDescending` → *"Not downgrading"*, nothing happens. Otherwise
the entry of `releases` whose `version` equals `currentRelease` is taken and its `updateTo` fetched.
`name`, `notes` and `pub_date` are "surfaced to your app for display"; `url` is the only required
key. The HTTP status is not looked at in this mode: a 404 fails as an invalid body, not as "no
update".

`NSNumericSearch` orders runs of digits as numbers and a string that is a prefix of another first:
`0.2.9 < 0.2.10`, but also `0.2.1 < 0.2.1-rc.3`. Release builds carry `x.y.z` and never meet the
second case. A build that carries a pre-release suffix (a version set by hand) would take its own
release for older and refuse it, so on the stable feed such a build tells Squirrel a version just
below its release (`squirrelVersionForStable`: `0.2.0-rc.2` → `0.1.999999`), through Electron's
`app.setVersion` around `setFeedURL` (Electron hands Squirrel the version once, when `setFeedURL`
makes Squirrel's updater, `auto_updater_mac.mm`), and puts its own version back at once. Should
Electron ever drop `app.setVersion` (it is not in its typings), the status line says "Mozel 0.2.0 is
out, but this build cannot move to it by itself: download it from mozel.dev" (`main/updater.ts`,
`squirrelCompare` in `shared/updates.ts`). Squirrel checks nothing about the downloaded bundle's
version unless `ElectronSquirrelPreventDowngrades` is set (Mozel does not set it): only its bundle id
and code signature. `release/feed.json` from `package.mjs` is a one-release feed in this format;
`release.mjs` writes the real one.

### Versions

- `CFBundleShortVersionString` = the version: it is what Squirrel compares with `currentRelease`
  (equality by string, order by `NSNumericSearch`) and what `app.getVersion()` shows.
- `CFBundleVersion` = `major.minor.(patch × 100 + 99)`: `0.2.1` → `0.2.199`, `0.2.0` → `0.2.99`.
  Three integers as Apple wants, rising in release order. Squirrel uses it only for a delta's
  `from_version`, which Mozel does not ship; Launch Services uses it to pick the newest copy of a
  bundle.

## In the app: Settings › About › Updates

Two rows. *Automatic*: the switch **Check for updates automatically** (on by default; every six
hours). *Status*: where the updater stands and one button, **Check Now** (off / up to date / error)
or **Restart to Update** (ready). Status lines: "Automatic checks are off", "Checking…",
"Downloading Mozel 0.2.1…", "Mozel 0.2.1 is downloaded · restart to update", "Up to date · checked
12:00", the "cannot move to it by itself" line above, "Error: …", and in a run from source "Updates
work in the packaged, signed app only". No channel, no feed address: the build's stable feed is the
only one a user follows. Settings form 9 reads a file of an older form with automatic checks on (the
file held the old default, off, whether or not anyone touched it); turned off since, it stays off.

### A feed of your own for one run

`MOZEL_UPDATE_FEED=<https address>` makes one run follow that feed instead of the stable one, for
trying a build before it is released. It is read in main only (never from a page or a setting),
must be https (otherwise the status says "Error: MOZEL_UPDATE_FEED must be an https address" and
nothing is fetched), and lasts for that run: start the packaged binary from a terminal, since `open`
and the Dock pass no environment.

```sh
MOZEL_UPDATE_FEED=https://<your host>/feed.json /Applications/Mozel.app/Contents/MacOS/Mozel
```

Restart to Update is a quit like any other: with agents in the middle of
a turn or files unsaved it asks first, puts everything away, and only then installs (`app.ts`,
`update:install`); the conversations cut off go on when the new Mozel opens. Tests:
`tests/updates.test.ts`, `tests/settings.test.ts`, `tests/release.test.ts`.

## Build one platform locally

`scripts/package.mjs` builds every platform from Electron's prebuilt distribution; no packaging
dependency is installed. macOS signing and notarization use Apple's own tools.

```sh
npm run package                                   # host platform (macOS here): .app, dmg, zip, feed.json
MOZEL_VERSION=0.1.1 npm run package              # another version without touching package.json
node scripts/package.mjs --platform win32 --arch x64     # cross-build from macOS: Mozel-<v>-win32-x64.zip
node scripts/package.mjs --platform linux --arch x64 --allow-missing-pty   # layout check only (no terminal)
npm run package:smoke                             # host build, then launches it once and screenshots
MOZEL_SIGN_IDENTITY=- node scripts/package.mjs --out /tmp/mozel-trial --no-dmg --smoke   # a trial: release/ stays as it is
```

`--out <folder>` puts the build somewhere else than `release/` (Electron's downloads stay cached
in `release/cache`). With `MOZEL_SIGN_IDENTITY=-` the trial is signed ad hoc and no certificate
is touched. `.github/workflows/release.yml` still builds the three platforms as artifacts
(`workflow_dispatch`, or a `v*` tag for a draft GitHub release); Windows and Linux are not released
through the bucket yet (Mac first).

What each OS needs to run an unsigned or self-signed build:
- **Windows**: nothing. SmartScreen shows "unknown publisher" once: More info → Run anyway.
- **Linux**: nothing; `tar -xzf`, then `./mozel`. Chromium's sandbox needs unprivileged user
  namespaces (the default on most distributions) or the SUID helper set up as root
  (`chown root:root chrome-sandbox && chmod 4755 chrome-sandbox`). Mozel never disables the sandbox.
- **macOS**: a downloaded app needs Developer ID + notarization to open without a fight;
  otherwise System Settings › Privacy & Security › "Open Anyway" once. Apple policy, not Mozel's.

### macOS steps in detail

What the script does for `--platform darwin` (the default on a Mac):
1. `npm run build` (esbuild, production).
2. Copies `node_modules/electron/dist/Electron.app`, renames the executable and the four helper
   apps to `Mozel …`, writes `Info.plist` (the bundle id from `MOZEL_BUNDLE_ID`, whose default is
   in `scripts/package.mjs`; the versions above;
   `http`/`https` URL schemes for default-browser registration, camera / microphone / location
   usage strings), removes `default_app.asar`, and puts the licence notices into
   `Contents/Resources/`: Electron's `LICENSE` (as `LICENSE.electron.txt`) and
   `LICENSES.chromium.html` from beside `Electron.app`, Mozel's `LICENSE` (as `LICENSE.txt`) and
   the build's `dist/THIRD_PARTY_NOTICES.md` (`copyNotices`; the Windows and Linux folders get the same
   four files next to the executable). `npm run build` writes that file from esbuild's metafiles: every
   npm package whose code was bundled, plus node-pty, with each one's licence files, and the notices of
   Electron, Chromium, Node.js, elkjs's source and the repositories of the bundled marks
   (`scripts/third-party-notices.mjs`, `packaging/licenses/`). node-pty's `LICENSE` goes into the
   archive beside its code, and the keeper's Node.js `LICENSE` into `Contents/Resources/` as
   `LICENSE.node.txt`. Settings › About › Licences opens the notices file.
3. Makes `mozel.icns` from `assets/icon-1024.png` (`sips` + `iconutil`). That picture and `assets/icon-512.png`
   are made from `assets/icon.svg` by `npm run icon` and committed; run it after changing the drawing
   (`tests/icon.test.ts` fails when a picture is older than the drawing).
4. Packs `dist/` (no source maps), a trimmed `package.json` (with `mozel.sealsCookies` and
   `mozel.stableFeed`, the stable feed under `MOZEL_PUBLIC_BASE`), and `node-pty` (its `lib/` and
   the `darwin-arm64` prebuild) into one archive, `Contents/Resources/app.asar`
   (`scripts/asar.mjs`: the format is written out there, no packaging dependency). What must be
   a real file (`pty.node`, `spawn-helper`; on Windows the `.dll` and `.exe` of node-pty) lies
   beside it in `app.asar.unpacked/`. The hash of the archive's header goes into `Info.plist`
   (`ElectronAsarIntegrity`), which the signature covers.
5. Flips the Electron fuses in the framework binary: `RunAsNode` off, `NODE_OPTIONS` off,
   `--inspect` off, `file:` extra privileges off; `OnlyLoadAppFromAsar` on (code is loaded from
   the archive and from nowhere else); on macOS `EnableEmbeddedAsarIntegrityValidation` on (the
   archive is checked against the hash in `Info.plist`, every file against the archive's
   header when it is read: a build whose code was changed does not start, or ends at the file
   that was changed). Windows keeps that hash in a resource of the exe, which needs a Windows
   tool to write, and Linux has no such check, so the integrity fuse is off there. Cookie
   encryption is on: cookies are kept encrypted with the "Mozel Safe Storage" key.
   `MOZEL_FUSE_COOKIE_ENCRYPTION=0` builds without it. (The app was MIMO until 2026-11-14 and Muv
   for that day: packaged builds of those names made keys "MIMO Safe Storage" and "Muv Safe
   Storage", which Mozel does not use. A profile of a former name that such a build sealed stays
   where it is; any other is carried over to the new name at the first start, `carryOver` in
   `src/main/profile.ts`.)
6. Signs inside-out with the hardened runtime: dylibs and helpers inside the frameworks,
   node-pty's native files, the frameworks, the helper apps (`packaging/entitlements.helper*.plist`:
   JIT; the plain helper also camera and microphone), then the app
   (`packaging/entitlements.plist`). Verifies with `codesign --verify --deep --strict`.
7. `--notarize`: zips, submits with `xcrun notarytool … --wait`, staples the ticket. Needs
   `MOZEL_NOTARY_PROFILE` and a Developer ID identity; refused otherwise.
8. Writes the zip (the Squirrel update payload), the DMG (with an Applications link) and
   `feed.json` (one release, static format, `sha256` and `size` of the zip).
9. `--smoke`: runs the packaged binary with an isolated profile and the mock keychain, takes a
   screenshot, expects exit 0. A packaged build runs the self-check only on a profile folder
   that holds nothing yet, and then only waits and takes pictures (`docs/SECURITY.md`, "The
   app's own doors"); it ignores `MOZEL_DEV` and quits when given a remote debugging switch.

### Two kinds of build, two profiles

A build that encrypts cookies leaves a mark (`cookies-sealed`) in the profile it has used.
Going from plain to encrypted loses nothing: Chromium reads the cookies that are there and
encrypts what it writes from then on. The way back does: a build without the fuse (`npm run
dev`, or one made with `MOZEL_FUSE_COOKIE_ENCRYPTION=0`) cannot read encrypted cookies. Such a
build therefore never opens a marked profile. It uses the folder beside it, "Mozel Dev", which
starts empty, and says so once; spaces, tabs and bookmarks come over with Settings › General ›
export and import. Until a packaged build has been started on the profile, `npm run dev` and
the package share `~/Library/Application Support/Mozel` as before. `MOZEL_USER_DATA` names a
profile outright and is used as it is.

## Signing identities and secrets

- `MOZEL_SIGN_IDENTITY`: a codesign identity (SHA-1 or name). Default: the first
  "Developer ID Application" in the keychain, else "Apple Development" (runs on the Mac that
  built it, cannot be notarized or shared), else an ad hoc signature.
- `MOZEL_NOTARY_PROFILE`: the `notarytool` keychain profile (first-time setup, 2).
- `MOZEL_R2_BUCKET`: the bucket (first-time setup, 4).
- `MOZEL_BUNDLE_ID`, `MOZEL_PUBLIC_BASE`, `MOZEL_FEED_BASE`, `MOZEL_VERSION`: optional overrides.
- All of these may sit in `.env` (git-ignored); the scripts read it and print none of it. No
  secret is read by the release script at all: Apple's are in the notarytool profile, Cloudflare's
  in wrangler's own login.

Distribution beyond the building Mac needs a Developer ID Application certificate (Apple Developer
Program) and notarization; with "Apple Development" Gatekeeper refuses the app on other Macs.
Squirrel also requires the running app and the update to be signed; updates run in the packaged
app only.

## Keychain prompt (macOS)

The first time a packaged app **starts**, macOS asks whether Mozel may use the "Mozel Safe
Storage" key in the login keychain (the `electron .` dev binary created it under a different
code signature). Click **Always Allow**. The question comes at start because the cookies are
encrypted with that key (the fuse above): Chromium fetches it when its network service comes
up, and the window waits for the answer. The same key seals saved passwords, so they ask
nothing more. The question comes back once if the signing identity changes; with one
Developer ID it is asked once for good. A build without cookie encryption (`npm run dev`,
`MOZEL_FUSE_COOKIE_ENCRYPTION=0`) touches the Keychain only when a password is saved, filled,
copied or imported. (That the question comes at start follows from how Electron hands the key
to its network service; it has not been observed directly, since test launches use the mock
keychain.)

If such a dialog ever belongs to a process that is already gone (a test launch that was killed
while the prompt was up), typing the password does nothing: SecurityAgent is still showing an
orphaned prompt. Close it with Deny, or `killall SecurityAgent` (it restarts on demand). Test
launches of a packaged build must pass `--use-mock-keychain` (the smoke step does).

## Not tried when this was written (2026-11-20)

The accounts were not set up when the release script was built, so nothing was sent: no wrangler call, no
notarization, no Squirrel run against the real feed. Checked instead: the rules in unit tests
(`tests/release.test.ts`, every wrangler call recorded, none made), the dry run, the Settings flow
with a stand-in updater, and Squirrel's behaviour from its README and source. Open until the first
real release: that wrangler's `put` takes the ~130 MB files as its limit says; that Squirrel accepts
the `sha256`/`size` keys; that the custom domain serves the JSON without caching it (the files are
sent with `no-cache`).

## Default browser

Settings › About › "Make Mozel the default browser" registers the `http` and `https` schemes
(macOS confirms). Links from other apps then arrive through `open-url` and open in the little
window or straight into a tab (Settings › General).

## Crash log

`~/Library/Application Support/Mozel/logs/crashes.log` receives uncaught main-process errors,
unhandled rejections, lost child processes and chrome-renderer crashes (message and stack only).
`running.json` is the run marker: when it is left over, the next start records `unclean-exit`
and offers to show the log. Nothing is sent anywhere.
