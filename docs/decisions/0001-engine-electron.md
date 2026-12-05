# ADR 0001 — Engine and app framework: Electron

Date: 2026-11-08 · Status: accepted

## Question
Mozel must be Chromium-based, run on macOS first, embed a terminal, an editor, and a tmux-like agent
manager, and be built and maintained by one person with security as a first-class goal. Which
engine/framework should it be built on? The answer was to come from research, not assumption.

## Options compared (state of the ecosystem, November 2026)

| Option | Engine currency | Fit for a browser shell | Terminal / editor / agents | Effort for one person | Security posture |
|---|---|---|---|---|---|
| **Electron 45** | Chromium 156 (Chrome stable is 157 since 2026-11-03). New major every 8 weeks, 3 lines supported, Chromium security fixes backported in patch releases. | `WebContentsView` (official since v30) exists precisely for multi-view, browser-like apps. Used by Min, Polypane, Sizzy, Beaker. | Node in the main process: `node-pty` (N-API prebuilt, verified to load under Electron's Node 24), xterm.js, CodeMirror, Agent/MCP SDKs in TypeScript. | Low. One language (TypeScript), one toolchain, huge body of docs and answers. | Well-documented model (sandbox, contextIsolation, IPC validation, fuses). The app code is memory-safe JS/TS. |
| **CEF (Chromium Embedded Framework)** | Tracks Chromium branches closely (CEF 150 builds in July 2026). | Designed for embedding Chromium in a native app, not for shipping a browser; Alloy bootstrap removed in M128, extensions "largely untested" in the Chrome runtime. | No Node. PTY and file access are easy in Swift/C, but xterm.js/CodeMirror need a custom scheme plus a native message router; agents need native process management. | High. C++ API; Swift bindings are either stale (`CEF.swift`, Chrome 95 era) or weeks old (`CefSwift`, June 2026). Bundle = framework + helper apps. | Chromium's sandbox is the same, but the glue is C++/Swift with manual memory and IPC handling: more surface for the author's own mistakes. |
| **Qt WebEngine** | Qt 6.10.1 ships a Chromium 134 base with security backports taken from 142: months behind. | Falkon proves it can host a browser. | C++/Python stacks; no Node. | Medium. | Disqualifying for a security-focused browser: the base engine lags by many majors even when patched. |
| **Tauri 2 / Wails 3 / Electrobun / Neutralino** | System WebView = WKWebView on macOS (WebKit, not Chromium). Electrobun offers CEF as a beta option; Tauri's CEF integration is not official (July 2026) and its Servo-based Verso is experimental. | Multi-webview is unstable in Tauri 2; WKWebView cannot customise the network stack, has no Chrome DevTools, no Chromium extensions. | Rust/Go/Bun back ends can spawn PTYs, but the front end would still be WebKit. | Medium. | Fine for apps, but it is not the Chromium browser Mozel is meant to be. |
| **Chromium fork (Arc/Dia's ADK, Wavebox, Brave, Vivaldi)** | Current by construction. | The "real browser" route; Wavebox left Electron for it to get full extensions and performance. | Anything, in C++. | Prohibitive: 100+ GB checkout, hours per build, a rebase every two weeks now that Chrome ships every two weeks. Arc itself is being wound down. | Full control, full responsibility. |

## Decision
Build Mozel on **Electron** (currently 45.x), with the comparison above as its basis. Electron is the only mature option that bundles a current Chromium
*and* a Node runtime, which is exactly the combination Mozel's terminal, editor, and agent manager
need, and it is the only one a single developer can keep current with Chromium's new two-week
cadence by bumping one dependency.

## Known limitations we accept (and the plan for each)
- **Chrome extensions**: only a subset of the API, unpacked extensions only, no Web Store, must be
  reloaded at startup. Plan: no extension support in v0.x; ad blocking through `session.webRequest`
  with filter lists later (a new package); password autofill via the macOS keychain
  or an existing manager.
- **Widevine DRM** (Netflix, Spotify Web, Disney+): not in Electron. castLabs' "Electron for
  Content Security" fork exists but is best-effort. Plan: accept the gap; DRM video stays in Safari.
- **Size and memory**: Electron adds ~200 MB on disk and a Node process. Plan: accept; the machine
  Mozel is first built for is a developer Mac.
- **No Safe Browsing, sync, or built-in password manager**: expected for a personal browser; local
  history/bookmarks are planned.

## Consequences
- Security work concentrates on the Electron checklist (`docs/SECURITY.md`): sandbox everywhere,
  typed and validated IPC, origin-separated chrome UI, explicit permission/navigation/download
  policy, fuses at packaging time, Electron kept on the newest stable line.
- Revisit this decision only if (a) Electron stops tracking Chromium within a few weeks of a
  release, or (b) a Chromium-based runtime with a Node-class back end reaches production quality
  (watch Electrobun's CEF mode and Tauri's CEF/Verso work).

## Addendum 2026-11-14 — Google's sign-in does not accept an Electron browser

Found, not decided. Signing in to Google in Mozel fails; the page says "This browser or
app may not be secure". A stand-alone Electron 45.3.1 app set up as Mozel's pages are, driven by
nothing from outside, is sent to `/v3/signin/rejected` as soon as any address is entered (four
runs of four, with an address that is nobody's). Google judges the browser, not the account.
(All four runs were started without WebAuthn and FedCM, as Mozel was that morning; with them on
it was not measured. WebAuthn is on again since the same evening, and a sign-in in Mozel with it
on met the same refusal. So it does weigh on the engine: the ways out are compared in
`0004-engine-and-google-sign-in.md`, which proposes and does not decide.)

This is a consequence of the engine that the comparison above did not weigh: a browser on
Electron cannot be signed in to a Google account, so Gmail, Docs, YouTube with an account and
"Sign in with Google" on other sites stay outside Mozel, unless Mozel presents itself as something
it is not (not built). A Chromium fork (the row above) is what Google accepts. This addendum
records the consequence; it does not change the decision.

## Addendum 2026-11-09 — Chrome extensions: stay on Electron

Once Chrome extensions came up, the question was whether a Chromium fork would be better. Compared
again with the extension question in front:

| Route | Extension support | Cost to keep current | Cost to Mozel's own features |
|---|---|---|---|
| Electron (current) | Subset: content scripts, storage, runtime messaging, parts of `tabs`, `webRequest` (documented as fully supported), MV3 service workers. No toolbar UI, no `declarativeNetRequest`, no Web Store. Mozel draws action buttons and popups itself. | Bump one dependency; the Electron team tracks Chromium. | None. |
| CEF with a Swift/ObjC shell | Chrome extension API only with the Chrome bootstrap *and* Chrome-style windows; Alloy-style windows get none. | CEF tracks Chromium; Mozel's main process would be rewritten in Swift/C++. | PTY, file service, IPC and the agent manager re-implemented natively; the HTML/TS chrome UI could be kept. |
| Chromium fork (Brave, Vivaldi, Arc style) | Complete. | 100+ GB checkout, hours per build, a rebase for every Chromium release (every two weeks); maintainers describe single rebases taking days. | Everything in C++/Views. |

Decision: **stay on Electron**. Extensions are offered as *unpacked folders the user picks*, loaded
on the web session at start, with the manifest's permissions shown before confirmation
(`src/main/extensions.ts`, Settings › Extensions). Action popups are hosted in a `WebContentsView`
anchored to the dock (`src/main/extpopup.ts`). Ad and tracker blocking will be built into Mozel
rather than delegated to an extension. Revisit CEF only if three or more extensions that Mozel's
users depend on cannot work under Electron's API subset.

Sources for the addendum: https://www.electronjs.org/docs/latest/api/extensions ,
https://groups.google.com/g/cef-announce/c/s1WaovAopFo ,
https://forum.vivaldi.net/topic/77476/maintaining-a-chromium-fork ,
https://blogs.igalia.com/dape/2024/09/13/maintaining-chromium-downstream-update-strategies/

## Sources
- Electron 45 release notes: https://www.electronjs.org/blog/electron-45-0
- Electron release timelines and support policy: https://www.electronjs.org/docs/latest/tutorial/electron-timelines
- Electron Chrome extension support: https://www.electronjs.org/docs/latest/api/extensions
- Electron WebContentsView: https://www.electronjs.org/docs/latest/api/web-contents-view
- Chrome 157 stable, 2026-11-03, and the two-week cadence: https://chromereleases.googleblog.com/2026/
- CEF project and Chrome-runtime transition: https://github.com/chromiumembedded/cef/issues/3685 ,
  https://github.com/obsproject/obs-browser/pull/523
- CEF Swift bindings: https://github.com/lvsti/CEF.swift (Chrome 95 era), CefSwift (June 2026)
- Tauri on CEF and Verso: https://x.com/TauriApps/status/1819623706697605236 ,
  https://v2.tauri.app/blog/tauri-verso-integration/ , https://github.com/tauri-apps/cef-rs/releases
- Qt WebEngine Chromium versions: https://wiki.qt.io/QtWebEngine/ChromiumVersions
- Electron alternatives in 2026 (Electrobun, Wails 3, Tauri): https://teamdev.com/mobrowser/blog/top-5-electron-alternatives-in-2026/
- Wavebox: Electron → Chromium fork: https://github.com/wavebox/waveboxapp
- Arc/Dia status: https://www.theregister.com/software/2026/10/23/arc-browser-on-its-way-out-as-makers-suggest-an-alternative/5305114
- castLabs Electron for Content Security (Widevine): https://github.com/castlabs/electron-releases
- Browsers built on Electron: https://github.com/Rajaniraiyn/awesome-electron-browsers
