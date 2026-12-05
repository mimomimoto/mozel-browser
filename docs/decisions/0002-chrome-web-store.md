# ADR 0002 — Extensions from the Chrome Web Store

Date: 2026-11-13 · Status: accepted

## Question
Requirement: Chrome's own extensions can be installed in Mozel, found in the Chrome Web Store and
added from there. Until this day Mozel kept away from the store by a project rule ("Do not ship …
Chrome Web Store access") and loaded only unpacked folders. How should extensions be found in the store and installed, and how
much of Chrome's extension API should Mozel have?

## What the ground gives
- Electron loads unpacked extensions and has a part of the API by itself: content scripts,
  `chrome.runtime`, `storage`, `scripting`, `i18n`, a part of `tabs`, `management`, and no button
  of any kind. Measured with a probe extension on Electron 45.3.1: `action`, `dom`, `extension`,
  `i18n`, `management`, `permissions`, `runtime`, `scripting`, `storage`, `tabs`.
- The store has no way in for other browsers than its own page, whose "Add to Chrome" speaks to
  an API only Chrome has. An extension's file is fetched from Google's update service by its id.

## Options

| Option | What works | What it costs |
|---|---|---|
| A. Mozel's own installer, Electron's API only | Finding, installing, verifying, updating. Extensions that change pages, popups | No package. Tabs, menus, badges, cookies, notifications missing: many extensions half work |
| **B. A, and `electron-chrome-extensions` for more of the API** | Besides A: `tabs`, `windows`, `contextMenus`, `action` (badge, click), `cookies`, `notifications`, `webNavigation`, native messaging | One package (MIT, one dependency). A channel between extensions and the main process that Mozel did not write, and a script of the package's in every frame of the web session |
| C. `electron-chrome-web-store` as the installer too | The store's own button works | A second package (three dependencies), and installing decided inside it: no question of Mozel's own with the permissions in words before anything runs |
| D. Leave Electron for a Chromium fork | Everything | ADR 0001: not for one person |

## Decision
**B** (2026-11-13), with updates looked for once a day by themselves (a switch in Settings turns
it off).

- The installer is Mozel's own (`main/extensions.ts`, `main/crx.ts`, `main/zip.ts`): an
  extension's page in the store gets "Add to Mozel" beside the address; its file is fetched,
  verified (signed by the key its id is made of, and by the store's key, as Chromium requires),
  unpacked into Mozel's own folder, and added after the user has read what it can do.
- `electron-chrome-extensions` 4.10.0 gives the rest of the API (`main/extension-api.ts`), behind
  a guard of Mozel's (`main/extension-guard.ts`).
- The project rule is changed with this decision: the store is the one service of Google's
  that Mozel talks to, and only for these two things.

## What this changes in Mozel's security, said plainly
- **Requests to Google.** When the user opens the store (a web page like any other), when an
  extension is added (its id), and once a day while extensions from the store are installed
  (their ids and versions). No account, no cookie, from a session that keeps nothing.
- **Code Mozel did not write, in the main process.** The package answers extensions on IPC
  channels of its own and takes the caller's word for which extension it is. Mozel checks every
  such message first: it must come from a frame or worker of the extension it names. This
  matters in practice: the way to those channels stays in reach of an extension's own code
  (measured), so without the check one extension could ask as another.
- **A script beside web pages.** The package registers a preload script for every frame and
  service worker of the web session. As it comes, it gives a web page nothing, but leaves a
  web site's own service worker holding the functions that send to the package's channels
  (measured; found after the decision). Mozel therefore
  registers a copy of its own making that does nothing outside an extension's world, and a
  test holds it to that. Before this, nothing of Mozel's ran in a web page's process at all.
- **Programs on this computer.** With the package an extension that has the `nativeMessaging`
  permission can start a program that is registered for it in Chrome's own way (a password
  manager's helper). The permission is shown in words before the extension is added; the
  program is asked for by a name, never a path, and must list the extension.

## Measured: what five real extensions do in Mozel
Fetched from the real store into a profile of their own, one at a time (2026-11-13, Mozel on
Electron 45.3.1):

| Extension | Added | Button and popup | On a page | Asks for what Mozel lacks |
|---|---|---|---|---|
| Dark Reader 4.9.135 | yes | popup shows | a white page turned dark | alarms, fontSettings |
| JSON Formatter 0.10.2 | yes | has none | a JSON page was formatted | nothing |
| uBlock Origin Lite 2026.1110.1816 | yes | popup shows | its background stops with an error at its start; blocking was not tried (its rules need `declarativeNetRequest`, which is not there) | declarativeNetRequest, offscreen, alarms |
| Bitwarden 2026.10.2 | yes | popup shows its first screens | no sign of it on a login form; errors in its background | alarms, idle, offscreen, sidePanel, webRequest |
| Google Translate 2.0.18 | yes | popup shows, with an error | not tried | offscreen |

Signing in to Bitwarden, translating a page and a page with advertisements were not tried.
The table was made with the package's script as it comes; with Mozel's copy of it in place
Dark Reader was added and tried once more, with the same result.

## Known limits we accept
- No `declarativeNetRequest`: content blockers of today do not block. Mozel's own tracker
  blocking is what there is.
- No `alarms`, `idle`, `offscreen`, `sidePanel`, `identity`, `bookmarks`, `history`,
  `downloads`, `commands` (in name only), `tabGroups`.
- An extension is never told that it was installed (`chrome.runtime.onInstalled` does not fire
  in Electron; measured). One that sets itself up there (its menu entries, its first page)
  starts without them.
- Extensions do not run in private spaces. `storage.sync` stays on this machine.
- The store's own "Add to Chrome" button is not Mozel's way in (the store says "Switch to
  Chrome to install extensions" above it; pressing it was not tried). Mozel's control is beside
  the address.

## Revisit when
- Electron gains `declarativeNetRequest`, or the package gains `alarms`.
- The package stops being kept current with Electron (it follows Electron's majors; last
  release 2026-10-25).
- An extension Mozel's users need requires what is missing: then the question is D again.
