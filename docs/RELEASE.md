# Releasing Mozel

Builds are made on a Mac, signed with a Developer ID, notarized, and uploaded to a Cloudflare R2 bucket (`MOZEL_R2_BUCKET`),
served at a public https base (`MOZEL_PUBLIC_BASE`; written `<public base>` below). The defaults of both are in
`scripts/release-lib.mjs`. The app's updater reads the one feed baked into the build.

```sh
npm run release:stable                  # asks first, then: version, build, notarize, upload, prune, tag
npm run release:rollback                # puts the feed before this one back (a second time undoes it)
npm run release:<any> -- --dry-run      # prints the plan; builds, sends and tags nothing
```

No other script sends anything anywhere; `scripts/package.mjs` alone only writes into `release/`.

## First-time setup

1. **A Developer ID Application certificate** (Apple Developer Program; Xcode › Settings › Accounts › Manage Certificates).
   `security find-identity -v -p codesigning` lists it.
2. **A notarytool profile**: `xcrun notarytool store-credentials <profile> --apple-id <apple id> --team-id <team>`, which asks
   for an app-specific password and keeps it in the keychain.
3. **wrangler login**: `npx wrangler login` opens a browser window once.
4. **`.env`** (git-ignored; the scripts read it and print none of it):
   ```
   MOZEL_NOTARY_PROFILE=<profile>
   # optional: MOZEL_R2_BUCKET=<bucket>   MOZEL_PUBLIC_BASE=https://<download host>
   ```

No secret is read by the scripts: Apple's are in the notarytool profile, Cloudflare's in wrangler's own login. A release
refuses to start without a Developer ID, without notarization, with a dirty working tree, or for a version already tagged.

## What a release does

1. **Version**: package.json's, bumped in a commit of its own first.
2. **Notes**: `docs/release-notes/<version>.md`, written for users. Without it the release stops before the build.
3. **Build**: `scripts/package.mjs --notarize --smoke`. The app that was built is started once, hidden, and the release stops
   when it does not draw its window.
4. **Read the bucket**: `manifest.json` (which builds are there) and the current `feed.json`.
5. **Upload**, in this order: the zip, the DMG, `mac/Mozel-latest.dmg` and `mac/latest.json`, the feed that was there as
   `feed.previous.json`, `manifest.json`, and `feed.json` last, so that the feed never names a file that is not there yet. A
   failed upload leaves the feed untouched.
6. **Prune**: builds beyond three, oldest first, never the one the feed names or the one before it.
7. **Tag** `v<version>` locally, not pushed.

```
mac/stable/Mozel-<version>-arm64.zip    the update
mac/stable/Mozel-<version>-arm64.dmg
mac/stable/feed.json                    what the app reads
mac/stable/feed.previous.json           for a rollback
mac/stable/manifest.json                the script's own record (wrangler cannot list a bucket)
mac/Mozel-latest.dmg                    the site's download button
mac/latest.json                         { version, dmg, dmgVersioned, zip, pub_date, notes }
```

The versioned files are sent with a year of `Cache-Control`; a build released again under the same number stays the old one at
the edge until it is purged there.

## The feed

Electron's `autoUpdater` on macOS is Squirrel.Mac. Its server mode wants a server that answers 204 when there is nothing new;
a file always answers 200 and would be installed again and again. So the feed is Squirrel's static format
(`setFeedURL({ url, serverType: 'json' })`), which Squirrel compares with the app's version itself:

```json
{
  "currentRelease": "0.1.1",
  "releases": [
    { "version": "0.1.1", "updateTo": { "version": "0.1.1", "url": "<public base>/mac/stable/Mozel-0.1.1-arm64.zip", "name": "0.1.1", "notes": "…", "pub_date": "…", "sha256": "…", "size": 123456789 } }
  ]
}
```

- Equal to the running version, or older: nothing happens. Otherwise the entry named by `currentRelease` is fetched, and its
  bundle id and code signature are checked.
- Squirrel orders versions with `NSNumericSearch`, in which `0.1.1` comes before `0.1.1-rc.1`. A build with a pre-release
  suffix therefore tells Squirrel a version just below its own release (`squirrelVersionForStable`, `src/shared/updates.ts`).
- `CFBundleShortVersionString` is the version. `CFBundleVersion` is `major.minor.(patch × 100 + 99)`: three rising integers.

In the app, Settings › About › Updates has a switch for automatic checks (at start and every six hours) and the status, with
Check Now or Restart to Update. `MOZEL_UPDATE_FEED=<https address>` makes one run of a packaged build follow another feed, for
trying a build before it is released; no page and no setting can name one.

## Building one platform

`scripts/package.mjs` builds from Electron's prebuilt distribution, without a packaging dependency.

```sh
npm run package                                          # this Mac: .app, DMG, zip, feed.json in release/
npm run package:smoke                                    # the same, started once with a picture taken
node scripts/package.mjs --out <folder> --no-dmg         # somewhere else than release/
node scripts/package.mjs --platform win32 --arch x64     # a zip for Windows, made on macOS
```

`MOZEL_SIGN_IDENTITY` names a codesign identity; the default is the first Developer ID in the keychain, else Apple
Development, else an ad hoc signature (`-`). `MOZEL_VERSION`, `MOZEL_BUNDLE_ID` and `MOZEL_FEED_BASE` override the rest.
`.github/workflows/release.yml` builds unsigned artifacts for macOS, Windows and Linux; only macOS is released.

On macOS the script

1. bundles the code (`npm run build`) and copies Electron.app under Mozel's name, with its `Info.plist` and the licence notices;
2. makes the icon from `assets/icon-1024.png` (`npm run icon` draws that from `assets/icon.svg`; run it after changing the
   drawing);
3. packs `dist/`, a trimmed `package.json` and node-pty into one archive, `app.asar`, with native files beside it, and writes
   the archive's hash into `Info.plist`;
4. flips Electron's fuses: no `RunAsNode`, `NODE_OPTIONS` or `--inspect`, code from the archive only, its integrity checked,
   cookies encrypted;
5. signs from the inside out with the hardened runtime (`packaging/entitlements*.plist`) and verifies;
6. notarizes and staples (`--notarize`), and makes the zip, the DMG and the feed.

`npm run build` writes `dist/THIRD_PARTY_NOTICES.md` from what was bundled (`scripts/third-party-notices.mjs`).

### Two kinds of build, two profiles

A packaged build encrypts cookies with a key from the Keychain and leaves a mark in the profile. A build from source
(`npm run dev`) cannot read them, so it never opens such a profile: it uses the folder beside it, "Mozel Dev", which starts
empty. `MOZEL_USER_DATA` names a profile outright.

## Keychain prompt

The first time a packaged app starts, macOS asks whether Mozel may use the "Mozel Safe Storage" key: click Always Allow. It is
asked again only when the signing identity changes. Start a packaged build in a test with `--use-mock-keychain`, as the smoke
step does.

## Crash log

`~/Library/Application Support/Mozel/logs/crashes.log` holds uncaught errors and lost processes (message and stack only).
Nothing is sent anywhere.
