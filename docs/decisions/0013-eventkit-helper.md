# 0013. The Mac's Reminders and Calendar through a helper Mozel starts: who macOS asks

Date: 2026-11-22 · Status: built (the helper, its packaging, the widgets); a run against real Reminders and Calendar data not yet made

## Question

Requirement (2026-11-22): a to-do list and a calendar as dashboard widgets. To-dos come from the Mac's Reminders (a tick
completes the reminder, and through iCloud it is done on the iPhone too), the calendar from the Mac's Calendar with every
account macOS has, Mozel's automations in the same timeline; both read through Apple's EventKit by a small helper bundled
with Mozel, no API keys, no sign-in. For people who do not use a Mac, Mozel keeps its own to-do list and calendar.

Electron has no EventKit. A helper of Swift does. Reminders and Calendars are guarded by macOS (TCC): the first access
asks the user, in the name of **the app macOS holds responsible** for the process, with that app's words from its
`Info.plist`, and lists that app under System Settings › Privacy & Security. So the question is not only how the helper
is built but who it is to macOS.

## Decision

1. **`Contents/Helpers/mozel-eventkit`**: a plain program (not an app bundle), `packaging/eventkit/main.swift` compiled
   with `swiftc` (`scripts/eventkit-build.mjs`; Xcode's tools, no package), with `packaging/eventkit/Info.plist` linked
   into its `__TEXT,__info_plist` (identifier `com.mimomimoto.mozel.eventkit` and the usage words). Signed with Mozel's
   identity, the hardened runtime, its own identifier, and one entitlement:
   `com.apple.security.personal-information.calendars` (`packaging/entitlements.eventkit.plist`).
2. **Mozel's main process starts it** (`child_process.spawn`, by its absolute path, after its signature was checked
   against a requirement written into the sealed archive: Mozel's team and the helper's identifier, as the keeper's,
   `main/agenda.ts`). One request a run: one JSON line in, one out (`shared/eventkit.ts` checks every answer). A small
   fixed environment (`PATH` only).
3. **So macOS holds Mozel responsible**, asks in Mozel's name with Mozel's words, and lists Mozel. Mozel's own
   `Info.plist` carries `NSRemindersFullAccessUsageDescription` and `NSCalendarsFullAccessUsageDescription` (macOS 14 and
   later) and `NSRemindersUsageDescription` and `NSCalendarsUsageDescription` (12 and 13); Mozel's entitlements carry
   `com.apple.security.personal-information.calendars`, which tccd asks of the responsible app under the hardened
   runtime.
4. **macOS is asked only on the user's press**: a read that finds a service not allowed answers where macOS stands and
   asks nothing (`status`, `reminders`, `events` never call a request); only `request` asks, and only a press on Allow
   Access on a widget's face sends it. The widgets are not on a board a profile begins with, and they are read only while
   a window shows the board: at start-up the helper is not even started.
5. **Elsewhere** (Windows, Linux), and on the Mac in Mozel's own tests (`MOZEL_OWN_AGENDA=1`, a build from source only):
   Mozel's own list and calendar in the profile (`agenda.json`, versioned, written whole). A build from source never
   runs a real helper by itself: only a stand-in a test names (`MOZEL_EVENTKIT_HELPER`), so no run from source brings up
   macOS's question.

## Why not the helper as an app of its own, opened through LaunchServices

| | Started by Mozel (chosen) | Its own app, opened with `open` |
|---|---|---|
| Who macOS asks in the name of | Mozel (M1, M3) | The helper itself (M2): a second name in Privacy & Security, its own words, a question the user cannot place |
| The user's answer | One for Mozel; a reset of Mozel's (System Settings, `tccutil reset … com.mimomimoto.mozel`) covers it | Its own; Mozel cannot say which name to look for |
| How Mozel speaks to it | Pipes Mozel holds; one request, one answer, an exit code | `open --stdin/--stdout` with files, or a socket or an XPC service it would have to set up; LaunchServices decides when it starts |
| Signature and seal | Inside Mozel's sealed bundle; its requirement checked before the first start | The same, but launched by LaunchServices, which Mozel cannot hold to a requirement first |
| Precedent in Mozel | The keeper (0012, M7: responsibility follows the spawn chain) | Mozel Alerts (0012), which must be an app: notifications need a bundle of their own |

A helper app would be right if it had to be its own name to macOS (as the notifier must); this one must not.

## What was measured (2026-11-22, macOS 26.6.2, Apple Silicon, load average 7 to 10)

No real reminder or event was read or written; no question of macOS was brought up.

| | What was done | What it showed |
|---|---|---|
| M1 | A plain Electron app (a copy of Electron's own, ad hoc signed, its bundle id changed, nothing of Mozel's), opened through LaunchServices (`open -n -g -a`); its main process `child_process.spawn`s a probe that reads `responsibility_get_pid_responsible_for_pid` (read only) | The probe's parent and its responsible process were both the Electron app's main process (its path in the bundle) |
| M2 | The same probe as an app bundle of its own, opened with `open -n -g -a` | Parent launchd (1); responsible for itself |
| M3 | The real `mozel-eventkit` (built as the package builds it), asked `{"v":1,"op":"status"}`, once from the app of M1 and once from a shell in iTerm2. `status` is `EKEventStore.authorizationStatus(for:)`, a check that asks nothing and reads no data | From the app of M1: Reminders and Calendars `not-determined` (an identity macOS had never been asked for). From iTerm2: both `denied`. The same binary, two answers: the status is the responsible app's, not the helper's |
| M4 | `strings` of `/System/Library/PrivateFrameworks/TCC.framework/Support/tccd` | It holds `NSCalendarsFullAccessUsageDescription`, `NSRemindersFullAccessUsageDescription`, the older two, "Deny for missing Hardened Runtime Entitlement", the hardened runtime's entitlement names `personal-information.calendars`, `.addressbook`, `.photos-library`, `device.camera`, `device.audio-input`, `automation.apple-events` (none for Reminders), and the words "This app has crashed because it attempted to access privacy-sensitive data without a usage description" |
| M5 | EventKit's headers in Xcode's SDK | `requestFullAccessToReminders` and `requestFullAccessToEvents` from macOS 14 (`requestAccessToEntityType:` before); statuses 0 to 4 (not determined, restricted, denied, full access, write only); `authorized` is full access's old name |
| M6 | The helper given requests that are not ones (not JSON, version 2, an unknown operation, an unknown service) | One line each, `bad-request`, exit 0; none reached EventKit. A malformed `complete` reached the access check first and answered `denied` (iTerm2's status, M3) |
| M7 | Calendar.app's `Info.plist` and strings | It declares the `ical` scheme and has `canHandleURL:`; the form `ical://ekevent/<id>?method=show&options=more` (the one other apps use) is not in its strings |
| M8 | The packaged build (`node scripts/package.mjs --out <folder> --no-keeper --no-dmg`, ad hoc), `codesign` of the helper and the app | Checked when the helper was built (its record is not part of this document) |

## Not tried (each needs one run on a real Mac with real data)

- macOS's question itself: that it names **Mozel** and shows Mozel's words, that the answer holds for the helper, and that
  Mozel then appears under Privacy & Security › Reminders and › Calendars. M1 to M4 say it will; only the real run shows
  it. The same for "Mozel may only add events" (write only), which a user can choose in System Settings.
- Whether tccd asks `personal-information.calendars` of the responsible app for Reminders too (M4 found no other name;
  the entitlement is there either way).
- Whether EventKit inside the helper reads the usage words from the helper's own embedded `Info.plist` or only tccd from
  Mozel's (both carry them).
- A real reminder completed, and seen done on the iPhone through iCloud; a reminder added to the default list.
- Opening an event in Calendar with `ical://ekevent/<eventIdentifier>?method=show&options=more` (the form is not
  documented by Apple; if it does not open the event, Calendar opens at its own place and nothing else happens).
- macOS 12 and 13 (the older request): the build targets 12.0; only 26 was at hand.
- Windows and Linux (Mac first): the own store is tested on the Mac through `MOZEL_OWN_AGENDA`.

## Consequences

- A packaged build without the helper (`--no-eventkit`), or whose helper's signature does not meet its requirement, says
  so on the widget in one line; nothing else breaks.
- Mozel's entitlements gain `personal-information.calendars`; its `Info.plist` gains four usage descriptions. Neither
  asks anything by itself.
- `docs/SECURITY.md`, "The to-do and calendar widgets", holds the rules: what is read, when, what is kept, what is sent
  (nothing by Mozel; iCloud syncs Reminders and Calendar as it always does).
