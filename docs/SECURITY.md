# Mozel — security design

This file explains the threat model and how each control is implemented, so that a change can be
judged against it.

## Assets
1. The user's machine: the terminal runs the user's shell and a board writes its file. These are
   the most powerful capabilities in the app and must stay unreachable from web content.
2. Browsing data: cookies, storage, history, saved permissions (`persist:web`).
3. The integrity of the chrome UI: what the sidebar shows (URL, title, prompts) must be truthful.

## Adversaries
- A malicious web page trying to reach Node, the preload, IPC, the file system, or the PTYs; to
  spoof the UI; or to abuse permission prompts, popups, downloads, or external protocol handlers.
- A malicious download or a page that triggers an external app.
- Supply chain: a compromised npm dependency or a stale Electron.
- A file or a folder that came from somewhere else: an archive with a `.git` inside, a Mozel
  export, a state file. It is read as data and decides nothing on this machine.
- Another program of the same user can read what the user can; that is out of scope. What Mozel
  does not give it is the app itself as a tool (see *The app's own doors*). Physical access, and
  hardening the shells and agents themselves (they run with the user's privileges by design),
  stay out of scope.

## Controls

### Renderers
- `app.enableSandbox()` before `ready`; every `webPreferences` sets `sandbox: true`,
  `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`,
  `allowRunningInsecureContent: false`, `experimentalFeatures: false`, `webviewTag: false`,
  `navigateOnDragDrop: false`. A single `secureWebPreferences()` helper builds them; nothing
  constructs `webPreferences` by hand (a view may add a setting that is not about security,
  such as `backgroundThrottling`, over the helper's set; `tests/devtools-rule.test.ts` reads
  every `webPreferences:` in `src/main` and holds each to the helper). The helper turns DevTools
  off in a packaged build for the chrome session's pages and for a page of Mozel's own on a
  session of its own (`ownPage`: the diagram window).
- Web tabs get **no preload** of Mozel's. Only the chrome page has one, and it exposes two
  functions (`invoke`, `on`) over an allowlist of channel names. The one script registered for
  the web session is the extension package's preload, in Mozel's copy that does nothing outside
  an extension's own pages and workers (Extensions below).
- A chrome page is born knowing two things, so that its first frame is right: the colour scheme
  in force and how the sidebar was left. Main passes them as process arguments
  (`--mozel-scheme=…`, `--mozel-shell=…`, through `secureWebPreferences({ arguments })`); the
  preload checks them like any message (a `#rrggbb` colour or null, a known accent; one of three
  sidebar shapes, a width within bounds, a boolean) and exposes them as `mozel.boot`. Anything
  else gives `null` and the defaults. The arguments carry no secrets and no browsing data, and
  web tabs never get them.
- `app.on('web-contents-created')` attaches the navigation policy, the window-open handler, and a
  `will-attach-webview` denial to **every** `webContents`, including ones Electron creates for
  popups. This is the safety net under the explicit per-tab wiring.

### Origin separation
- The chrome UI is served from `mozel://app` by a `protocol.handle` registered on the chrome
  session only. The handler serves files under `dist/renderer` after `path.normalize` and a
  prefix check, with `Content-Type` from an extension map, `X-Content-Type-Options: nosniff`, and
  a CSP header: `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: https:; font-src 'self'; connect-src 'none'; frame-ancestors 'none';
  base-uri 'none'; form-action 'none'`. `'unsafe-inline'` applies to styles only: xterm.js and
  CodeMirror insert `<style>` elements at runtime. The chrome page never inserts untrusted HTML
  (`textContent` only), `connect-src` and `font-src` are closed, and scripts remain `'self'`
  only. Pictures may come from https, for the reader view and Markdown previews (see below):
  they are asked for without a referrer, from the chrome page's own memory-only session, so no
  cookie goes along.
- The web session (`persist:web`, `private-<n>`) has no `mozel:` handler. Tabs that try to navigate
  to `mozel:`, `file:`, or `devtools:` are blocked by the navigation policy as well.
- **A page an agent made** (since 2026-11-16; `main/pages.ts`, `main/protocol.ts`). The web
  sessions have one handler of Mozel's: `mozel-page://<key>/<path>`. A key is 128 random bits,
  made for a conversation's folder when the user opens one of its HTML files from the
  conversation, and kept in memory only; a key that names no folder serves nothing. Only files
  inside that folder are served, after `path.normalize`, a prefix check and the same check on
  the real path (a link that leads out is out). Every response carries `nosniff`,
  `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer` and a CSP with no
  network at all: `default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self'
  'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data:
  blob:; connect-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none';
  base-uri 'none'`. The page's own scripts run, as a web page's do, in a sandboxed renderer
  without Node; what they cannot do is reach the net, frame anything, or be framed. The
  navigation policy shows the scheme in a tab and never in a frame; a link the page holds
  navigates like any link. The scheme is registered as standard and secure, with no fetch API
  and no CORS. Since 2026-12-02 a key also says whether its folder shows pages that run
  scripts, and a page goes on only to pages of its own key ("Local pages an answer names").
- Favicons are fetched by the main process (image types only, read up to a size limit and no
  further, through the session of the tab that names them) and sent to the chrome page as
  `data:` URLs. An icon in a state file that is not a `data:image/` URL is dropped when the file
  is read: the chrome page never fetches an address that a page or a file chose as an icon.
- The chrome `webContents` denies all `will-navigate`; it never leaves `mozel://app`.

### IPC
- `IpcRouter.handle` rejects any message whose sender is not a trusted chrome `webContents` (the
  chrome page, the palette overlay, the views that draw questions, the fill list and the send
  picker, and the strip of a little window, all `mozel://app`) or whose `senderFrame.url` does not start
  with `mozel://app/`, then validates the payload with the schema from `src/shared/validate.ts`.
- A question (`shared/ask.ts`) is asked by the chrome page or by main only (`ask:open` and
  `ask:located` are refused from any other sender; so is `shortcuts:recording`, which makes
  the menu bar ignore keys while Settings waits for one). Its answer is taken from the view it is up
  in and from no other, and only if it is one of the answers the question has. What a site
  names in it (its origin, a link) is inserted with `textContent`.
  Handlers receive typed, validated data only. Palette actions are a tagged union validated per
  variant; commands are an allowlist.
- Main → renderer messages go to chrome `webContents` only (`sendToChrome`), never to tabs. With
  several windows (Windows, below) what is about a tab, a conversation or a terminal goes to the
  window that shows it, the state to each window as that window sees it, and the app's data to
  every window (`main/window-set.ts`).
- A window's page acts on its own window's space only (Windows, below): the router refuses a call
  that names what another window shows before its handler runs.
- Colours are data, not style: `settings:set { colour }` and `space:colour` take a string of
  exactly the form `#rrggbb` or null, and main stores only that (`hexColour`). The pages build
  their custom properties from it with a pure function; nothing a renderer sends is written into
  a stylesheet as text. `shell:set` takes an enum, a bounded integer and two booleans.
- Terminal input and file writes are plain IPC from the chrome page; they carry only what the user
  typed or edited. Nothing from a web tab reaches a PTY or `FsService` on its own. The one bridge,
  "Paste into terminal", runs only from the native context menu on a selection the user made: main
  strips control characters (keeping tab and newline), caps the length, and hands the text to
  xterm's `paste()`. Where the program in the terminal asked for bracketed paste, the lines
  arrive as text and nothing runs until the user presses Enter. Where it did not (an old bash,
  a REPL, a shell over ssh) each line would run as it arrives, and a selection can hold lines
  the page did not show: several lines are asked about first ("Paste N lines into the
  terminal?").
- A program in a terminal may write the clipboard with OSC 52 (tmux does when a drag over its
  pane ends): only the terminal with the keyboard, in the window in front, and at most 2,000,000
  base64 characters. A read (`OSC 52 ; ?`) is never answered, so no program learns what is on
  the clipboard (`renderer/lib/term-clipboard.ts`, DESIGN 484).
- An id is 1 to 64 characters of `[A-Za-z0-9_-]` and none of `__proto__`, `constructor`,
  `prototype` (`ID_PATTERN`): ids become keys of plain objects on both sides.

### Navigation and popups
- Top-level navigation in tabs is allowed for `http:`, `https:`, and `about:blank`, and for
  `mozel-page:` when Mozel itself loads it or when a page of the same key asks (a page of an
  agent's folder never goes to another folder's key, and no web page goes to one; the same for a
  window it opens). Everything else is `preventDefault`ed. A frame inside a page may also show what the page itself made
  (`about:srcdoc`, `data:`, `blob:`); `file:`, `mozel:`, `chrome:` and every other scheme are
  refused there too (`decideFrameNavigation`). `will-redirect` and `will-frame-navigate` follow
  the same rules.
- Every load the app itself starts goes through one gate (`TabManager.navigate`, `loadIfEmpty`),
  whoever asked: the address field, a favorite, a saved split, a tab restored from the state file
  or from an imported export. An address the policy refuses is shown as an error item and never
  reaches a web view.
- For registered external schemes (`mailto:`, `tel:`, app links) the user is asked in the sidebar
  before `shell.openExternal` runs. The question names the site that asks, and "Always" is kept
  for that site and that scheme only; a link the user typed is asked about apart from any site.
  A frame inside a page cannot hand a link to another app, and a second request while the same
  question is on screen is dropped. Decisions live in maps: a scheme named like a property every
  object has (`constructor:`) is asked about like any other.
- `setWindowOpenHandler` on every tab: `http(s)` popups are adopted as tabs (the opener
  relationship is kept so OAuth popups work, and they inherit the secure `webPreferences`); any
  other scheme is denied. A new tab is for someone who just clicked or typed in that page
  (anywhere in it: a frame from another site, such as a sign-in button, counts): one per click
  or key, within five seconds. A page that opens tabs by itself gets one question beside
  its address ("wants to open a new tab by itself") instead of its tabs; "Allow" opens the first
  that was held back, and the answer can be remembered for the site. A popup belongs to its
  opener's space, and a page in a space that is not the open one does not bring its space
  forward.
- A page may ask to be kept (`beforeunload`). The user answers in a card beside the address of
  that page, in the window that shows it ("Leave this page?", naming its host: the page that
  asks need not be the one in view); with no answer the page would hold its tab for good. The
  page is kept until the answer, whoever started the leaving: the app's own loads are done
  again on "Leave", and a page's own (a link, a script, a form) are held where they say where
  they go (docs/ARCHITECTURE.md, "Questions"). An agent's move in a tab lent to it is one of the
  app's own loads (earlier builds let such a page go unasked). A page that closes itself is not asked about. When
  a load never arrives (the user stayed, it was stopped, it became a download), the address goes
  back to the page that is there.
- Closing a tab asks its page the same question first (`TabManager.requestClose`: the page's
  `beforeunload` runs, and "Stay" keeps the tab), wherever the user asks for the close: the row's
  button, the menus, the palette, "Close Others", a split, a folder. A page that gives no
  answer for three seconds is closed; once it has put its question the wait is over, so a tab
  is never closed under the question, however long the answer takes. What the app closes by
  itself (a tab that moved into a bookmark folder, an archived tab) and quitting are not asked.
- A site that asks for a client certificate gets none (`select-client-certificate`). Left alone,
  Electron answers with the first certificate in the user's store.

### Permissions
- `setPermissionRequestHandler`: look up the stored decision for `(origin, permission)`; otherwise
  ask the user in a card beside the address of the page that asks (the broker's `prompt` →
  the Asker; unanswered for 60 s on screen → deny). It begins with the site's name, shows while
  that page is in view and waits otherwise, so a request never stands beside another site's
  address; the address field is marked while it is up, which a page cannot draw. Only four
  permissions are allowed without a prompt (`AUTO_ALLOW`, `main/policy.ts`): `fullscreen`,
  `clipboard-sanitized-write` (a page writing text the user copied), `persistent-storage` (the
  site's storage is not evicted first under pressure; it stays in the profile and goes with the
  site's data) and `screen-wake-lock` (the display stays on while the page plays or presents). Unknown
  permissions are denied. At most three questions wait per tab; more are refused.
- In a private space every request is asked (a stored yes from outside does not count there),
  the question has no "Remember", and nothing is written.
- A yes without "Remember" holds for the page that asked while it stays (as a browser's "this
  time"): its further requests of that permission are not asked again and its checks say yes, until
  the tab leaves the page or closes. Kept in memory only, never in a private space or a lent tab,
  never for the screen, pointer lock or keyboard lock (asked every time).
- A page's camera and microphone are decided apart (`microphone`, `camera`): a yes to one is never a
  yes to the other. Answers kept under `media` before: a no stands for both, a yes for neither.
- After the user's yes to a camera or a microphone, macOS's own leave is read (asked the first time,
  and waited for, `main/system-access.ts`); where macOS says no, the page gets nothing and a card
  says where to allow it, with a press that opens that pane of System Settings.
- `getDisplayMedia`: after the `display-capture` request is allowed, the session's display media
  handler shows a card of Mozel's that lists each screen, the windows of other apps and the page's
  own tab (offered only to the page itself, not a frame in it); the page gets the row pressed, and
  nothing on Cancel, a closed tab or a page that left (`main/display-share.ts`). Without macOS's
  Screen Recording leave only the tab is offered.
- `getUserMedia` with the non-standard `chromeMediaSource` constraints (`desktop`, `screen`) is
  partly closed. Electron 45.5 hands it to the permission handler as the same `display-capture`
  request as `getDisplayMedia` (the same details: `mediaTypes`, `securityOrigin`), calls the display
  media handler only after that request is allowed, and gives the stream the page named the moment
  it is (measured, and read in `shell/browser/web_contents_permission_helper.cc`); Blink has no flag
  that turns the constraint off. So a `display-capture` request counts only within 5 s of a click or
  a key in that tab's page, as main heard it (`input-event`, `before-mouse-event`,
  `before-input-event`: real input only, nothing a page makes up); without one it is refused with no
  question. `getDisplayMedia` always comes with such a press (the engine refuses it otherwise).
  Still open: a page that calls `getUserMedia` with `chromeMediaSource` inside its own click handler
  reaches the "share your screen" card, and Allow there gives it the screen it named, without the
  card that chooses. Closed fully once Electron says which kind of request it is (waited for, as
  the PIN of a security key is below).
- `setPermissionCheckHandler` returns `true` for a stored allow, or for the yes the page asking
  was given while it stays (above).
- The chrome UI's own session allows the clipboard (copy and paste in terminals) and, while a
  dictation the user began is under way, the microphone for the page that began it (the window's
  own page, or a conversation in a window of its own); nothing
  else, and never the camera (`hardenChromeSession`; "Dictation" below). Since 2026-11-27 that
  is said of Mozel's own page by name (`mozel://app`, `main/chrome-permissions.ts`): every other
  document on the session gets nothing. Before, the rule named the one kind it refused (a page
  an agent made) and gave the clipboard to anything else.
- `setDevicePermissionHandler` → `false`; `select-hid-device`, `select-usb-device`,
  `select-serial-port`, and Bluetooth pairing are cancelled. Media device access follows the
  `media` permission decision.

### Find in page and history
- `findInPage` runs on the tab's own `webContents`; the sidebar only receives match counts. The
  history store keeps `http(s)` URLs and titles of the default profile in `userData`; it can be
  cleared from the History drawer or the palette, and it is never sent anywhere.

### Downloads
- `will-download`: Electron's save dialog decides the path (no silent writes). Progress and
  completion appear in the sidebar. The only post-download action offered is "Show in Finder"
  (`shell.showItemInFolder`); Mozel never opens a downloaded file itself.
- A finished download is marked as coming from the web, as browsers do and Electron does not: on
  macOS the quarantine attribute (Gatekeeper looks at the file before it is first opened), on
  Windows the Mark of the Web (zone 3). Neither records the address it came from.

### Saving from a conversation
- A picture, a code block, a diagram, a table, a change or a plan of a conversation is saved by `chat:save`
  (`src/main/chat-save.ts`). The page says what, never where: the request has no field for a path
  (its schema refuses any key it does not name), and the system's save dialog in main chooses the file. The bytes are
  written there and nowhere else, read and write for the user only of what it is (0644: a block of shell is never made
  runnable), and nothing saved is opened by Mozel; the toast's Show in Finder names the file by an id main keeps.
- Everything is found or checked before the dialog: a picture of the user's is read from its host, one of the folder by
  `agent:picture`'s rules (the conversation's folder, or a whole path), and either is saved only where its first bytes are
  a PNG, JPEG, GIF, WebP or AVIF of the type it says. A change and a plan are read from the call in main by its id. Words
  the page sends (a code block, a table's cells, a diagram's words) are capped (2 MB, 5,000 × 64 cells, 50,000 characters).
- A picture of the web is offered only once it is shown, and fetched again by main as the store's files are
  (`fetchBounded`: https at every hop, no cookies, nothing from a cache, at most 20 MB); what comes back is saved only if
  its bytes are a picture, so no program, page or SVG is saved from the web, and the file is marked as downloaded.
- A diagram is drawn again by main's hidden diagram window (no network) from its words; its PNG is made there on a canvas.
- CSV: a cell that a spreadsheet would read as a formula begins with a quote mark (OWASP's advice on CSV injection).

### Local pages an answer names (2026-12-02)
Links to local HTML files that an agent or a bot puts in its answer open in Mozel. An agent's or a bot's answer names
an HTML file of this Mac (a whole path, `~/…`, a `file:` address in a link or bare, a path relative to the conversation's
folder, with spaces or in any script); pressed, it opens in a tab under the project's tray. Tabs still never load `file:`
(`policy.ts` refuses it in a tab and in a frame, unchanged): the page is served by Mozel's own scheme.
- **Which folders show pages.** A page (`.html`, `.htm`, `.xhtml`) and an SVG document run scripts of their own, so they are
  served only from the folders of the conversation that names them: its project's folder (`projectRootOfThread`), its own
  folder (`folderOfThread`: a worktree, a bot's home) and the project's other worktrees (`git worktree list`, read again
  after a minute at most). A conversation of no project of its own (a bot's chat, which works in the bot's home) also
  shows the pages of the projects Mozel shows (a space's project folder, a host's project that is not archived): a bot
  writes into the repositories it looks after; the page then goes into that project's tray. A project's conversation
  never shows another project's page. The file and each folder are read through every link (`realpath`) before the file is placed
  (`placeIn`, `main/pages.ts`): `..` that climbs out, a link inside the project to a file outside it and a file reached
  through a linked folder outside are all "outside". The key is made for the outermost of those folders that holds the
  file, so that a page's own `../assets/` work and nothing past that folder does.
- **Outside them, never served.** A page outside those folders is refused in words ("report.html is outside proj's
  folder: Mozel shows pages only from the project's own folder, …") and shown in Finder (`shell.showItemInFolder`, which
  opens nothing). Until this change such a page was served from its own folder; now it is not.
- **Passive keys.** A Markdown file, a picture, a film, text or data named by its whole path elsewhere on the Mac
  is still shown, from its own folder, under a key that says it shows no page: that key answers a page or an SVG document
  with 403 and words (named by where a link leads: a link called `notes.txt` that leads to a page is a page), and
  everything it serves carries `script-src 'none'` (`PASSIVE_PAGE_CSP`). A Markdown file's link to a page beside it
  therefore shows nothing that runs.
- **Keys of an earlier build.** A key kept on disk before this change does not say which it is: the server asks main,
  which says "pages" only for the frames' folder and for folders inside a project, a tray or a conversation Mozel knows
  now; any other earlier key is passive from now on.
- **What a served page can do** is unchanged: no network (`connect-src 'none'`), no frames, no forms, not framed, no Node,
  a sandboxed renderer; read-only (the handler answers GET alone and never writes). New: it goes on only to pages of its
  own key (`decideNavigation(url, from)` in the tabs' `will-navigate`, `will-redirect`, a held leave and the safety net;
  `decidePopup(url, from)` for a window it opens). Web addresses stay open to it, as to any page.
- **Relative paths** are read against the conversation's folder, else its project's (a conversation whose folder is not
  known yet); `%xx` escapes of a link are undone before. Nothing is fetched, read or sent because an answer names a path:
  a file is read only when the user presses its name.
- **Not changed:** files opened in the Mac's own app (Option-press, other kinds, `agent:open-file`); a PDF still goes
  there. Mozel still does not answer the system's request to open an HTML file (`open-file`, as a default browser is
  asked when a file is double-clicked in Finder).
- Tests: `tests/local-pages.test.ts` (paths read from links; words and code that count as paths; `placeIn` with `..`, a
  link to a file outside, a linked folder outside, a folder named through a link; keys that say whether they show pages;
  a page goes on to its own key only), `tests/markdown.test.ts`, `e2e/local-pages.spec.ts` (T3's stand-in: the forms of a
  link, a page outside refused, the page beside an outside Markdown file not served, another key refused),
  `e2e/local-pages-bots.spec.ts` (Orca's stand-in: a bot's page of a repository into its project's tray, one outside
  refused).

### UI truthfulness
- Titles, URLs, and `lastLine` text are inserted with `textContent`, never `innerHTML`. The address
  field shows the host when unfocused and the full URL when focused; IDN hosts that contain
  `xn--` labels are shown in ASCII to avoid homograph confusion.
- Prompts (permissions, external links, tabs a page opens by itself) show the requesting origin,
  are tied to the tab that asked, and are dismissed when that tab navigates or closes.
- A window that holds one page says whose page it is: its title is `host · title`. The title
  alone is the page's to choose.
- A prompt is never asked where it cannot be seen: while the sidebar is folded to the rail or
  put away, a question unfolds it and it folds again once every question is answered
  (`holdForPrompts`, `e2e/rail.spec.ts`). Without that the request would run into its 60 s
  timeout unseen.
- Folded, the address is still on screen: the island above the page shows the host of the active
  page (formatted like the address field) and, while the pointer is on a link, where the link
  goes. A colour scheme cannot make any of it unreadable: every generated scheme is held to the
  same contrast table as the built-in ones (`tests/contrast.test.ts`).
- In a split every pane's tile bar shows the host of the page in that pane (formatted by the
  same `displayHost` as the address field, inserted with `textContent`); the title follows in
  the second tier, as in the sidebar.
- A drawer (Sessions, History, Bookmarks) never covers a page: it narrows the stage, and the
  sidebar stays where it was. Only Settings and the Wall cover the stage, and
  main hides the web views for exactly those two (`layout:panel` accepts nothing else).

### Extensions
- Two ways in, both the user's own act (`docs/decisions/0002-chrome-web-store.md`, since
  2026-11-13): a folder chosen in the native folder dialog, or an extension of the Chrome Web
  Store, added from its page there. Either is loaded only after the user was shown what it
  asks for. The list lives in `extensions.json` in userData; Electron forgets extensions on
  every start, so Mozel reloads the enabled ones itself.
- **From the store.** The file is asked for by the extension's id from Google's update service
  (`main/store-fetch.ts`: https at every step, each redirect looked at before it is followed;
  no cookie, no cache, from the session that keeps nothing; 150 MiB at most). It is taken only
  if it is a format-3 `.crx` signed by the key its id is made of **and** by the store's key
  (`main/crx.ts`; Chromium's rule for what comes from the store), and is the extension that
  was asked for. Its archive is unpacked by Mozel's own reader (`main/zip.ts`): a name that
  would leave the folder, a link, an encrypted entry, a wrong length or checksum, a second
  entry of the same name, more than 20,000 files or 256 MiB refuse the whole file. It is
  unpacked into `extensions-store/<id>/<version>/` in the profile and waits there; nothing of it is
  loaded until the user answers the question that says what it can do. A no removes it.
- **What leaves the machine.** The id of an extension when it is added; once a day (Settings
  can turn it off) the ids and versions of the store's extensions, in one request, to ask
  about newer versions. A newer version is fetched and verified like the first. One that asks
  for more permissions or sites than the version in use waits for the user. The answer of the
  update service is read for an id and a version; the file decides, not the answer.
- **More of the API, from a package.** `electron-chrome-extensions` gives extensions `tabs`,
  `windows`, `contextMenus`, `cookies`, `notifications`, `webNavigation`, the button's badge
  and click, and native messaging. It is code in the main process that Mozel did not write, and
  it takes a caller's word for which extension it is. So every message on its channels passes
  `main/extension-guard.ts` first: the frame or worker that sent it must be the named
  extension's own; the channel of the package's own toolbar element is closed to every page;
  a native program is asked for by a name of Chrome's shape, never a path. The package
  registers its handlers twice, for frames once and for each extension's service worker when
  that starts; both registrations are taken and wrapped (`main/extension-api.ts`). The check
  is not a formality: measured, the way to the channel (`electron.invokeExtension`) stays in
  reach of an extension's own code in its pages and its worker, since the package's attempt
  to take it away after use does nothing. An extension that asks in another's name is
  refused; an end-to-end test asks both wrapped handlers so.
- **A script beside web pages.** The package registers a preload script for every frame and
  every service worker of the web session; Electron has no narrower way. Measured with the
  package's own script: a web page gets nothing, but **a web site's own service worker is
  left with `electron`, five functions that send to the package's channels** (nothing in the
  main process answered it there, yet it is a way from a site into Mozel that must not exist).
  So the package's script is never registered as it comes. The build writes a copy that first
  looks whose world it is and does nothing outside `chrome-extension://`
  (`scripts/build.mjs`), and Mozel registers that copy in the package's place. An end-to-end
  test opens a site with a service worker and reads what both find: nothing. Before
  2026-11-13 no script of Mozel's ran in a web page's process at all.
- **What an extension can do to Mozel.** Open a tab (only an address a tab may show: the web, or
  a page of a loaded extension; never in a private space), bring one to the front, close one,
  add entries to the page menu. Its "windows" are tabs; it cannot close Mozel's window; it is
  not given more permissions while it runs. With `nativeMessaging` it can start a program that
  is registered for it in Chrome's own folders and lists it as allowed.
- Extensions do not run in private spaces.
- Extensions load into the web session with `allowFileAccess: false`. Their pages
  (`chrome-extension://<id>/`) may open in tabs only while that extension is loaded; the scheme
  stays denied otherwise.
- Action popups run in a separate `WebContentsView` with the secure `webPreferences` and no
  preload. The popup may navigate only within its own origin; other links open as tabs. It closes
  on blur, Escape, window resize, or window blur. Icons are read from disk by main, size-capped,
  and must resolve inside the extension folder. The popup takes its page's size from Chromium;
  while the page is being captured (a DevTools client's focus emulation, as under Playwright)
  Chromium says nothing, and main asks the page with one fixed script in an isolated world of its
  own (7171, `shared/popup-size.ts`) that reads layout sizes, changes nothing and answers two
  numbers, which main checks and clamps (25 by 25 to 800 by 600, inside the window).
- Known gaps: no `declarativeNetRequest`, `alarms`, `sidePanel`, `identity`, extension
  shortcuts; an extension is never told that it was installed. Extensions can read and change
  pages they have host permissions for; the question says so before one is added.

### Materials
- What the chrome is made of (Settings › Appearance › Material) is rules in the chrome page's
  own stylesheet. A glass turns on the same blur behind the window as the switch "Window blur";
  nothing else changes in the window or in any page.
- No material takes pictures of web pages. Materials that did (a strip of the page beside the
  sidebar, sent by main to the chrome page as a small JPEG and drawn blurred as light) were
  removed with their code: nothing of a page's pixels reaches the chrome page for its look.

### Private spaces, browsing data, imports
- A private space's tabs live in a memory-only session (`private-<spaceId>`, no `persist:`), hardened
  like the shared one. Their web items are skipped when state is saved, never archived, and never
  recorded in History; the thumbnail cache is memory only.
- The edge of a private space is the edge of its session:
  - a tab moved across it gets a new view in the session of where it now is and loads anew (no
    cookie and no login comes along);
  - a popup, and a link, an image or a search opened from a page's menu, open in that page's
    space, also when the page stands in a window of its own while the main window shows another
    space;
  - favicons are fetched through the tab's own session;
  - permission questions are not remembered there and stored answers do not apply (Permissions);
  - a zoom is not remembered for a site visited there, and what is typed in the palette there is
    not sent for suggestions;
  - what was closed there is named, and comes back, only while that space is the open one.
- Removing the space closes its tabs, forgets what was closed in it, and clears its session
  (storage, cache, logins, connections) at once, not when the app quits.
- Settings › Privacy clears the shared session's cookies, cache and site storage on request and
  lists every remembered permission and external-scheme decision with a Forget button.
- Bookmarks import reads a browser's "Bookmarks" JSON (or Arc's sidebar, `StorableSidebar.json`),
  found in the browser's profile on this Mac or picked in the file dialog; only http(s) URLs are
  kept. Each page's icon comes from that browser's own "Favicons" SQLite, read through a copy (as
  History is), PNG only and at most 12 KB each; a page without one gets its site's icon when a page
  of that site is next shown in a tab that is not private (`AppState.iconSeen`). No request goes to
  any site for an icon.
- The extensions of a browser's profile are listed from its own files (its preferences and each
  extension's manifest); nothing is sent for the list. Adding one is the Chrome Web Store flow
  ("Extensions"): its id goes to Google's update service when the user presses Add or Add All, and
  each extension is verified and asked about before it is added. Nothing of what an extension kept
  in the other browser is read.
- The first-run sheet (`main/first-run.ts`) is shown once a profile, written in
  `setup.json` (0600) before it is drawn. It reads only what is on this Mac: the Chrome-family browsers' files in
  their profiles (to count what an import would bring: the bookmarks the import reads, the History rows through a
  copy, as History is read), and whether each host's app is installed (its bundle id in the Info.plists of the
  Applications folders, then Spotlight's `mdfind`, 2 s at most; never started). Nothing is sent for it. The page names
  a browser main gave, never a path (`setup:import`). Nothing is brought in before Start Browsing, and macOS is asked
  about the default browser only then. The sheet says in a line that stays in sight what leaves this Mac without a
  question: what is typed in the address field (Google's suggest endpoint), the daily question about extensions from
  the Chrome Web Store, and that there is no telemetry and no crash report. A run from source stands in for macOS's
  default-browser answer only when `MOZEL_TEST_DEFAULT_BROWSER=stand-in` (an unpackaged build only).
- Files dropped on a terminal are resolved to paths through Electron's
  `webUtils.getPathForFile` in the preload and pasted shell-quoted; no file is read.
- Sleeping tabs: a hidden tab's renderer is closed after the configured time; the item keeps only
  its URL, title and favicon and reloads when shown.
- A Mozel export is a file from somewhere else. Its state is read the way a state file is read at
  start and written back as Mozel itself writes one. Of its settings only how the app looks and
  behaves is taken, each value checked like a change from the Settings page
  (`settings-import.ts`); scripts and dictation (commands), the update feed, folders, the summon key and
  the two switches for what leaves the machine (suggestions, tracker blocking) stay as they are
  on this machine. The export itself is written for its owner only (0600).

### Files on disk
- The profile folder is its owner's (0700) and Mozel's JSON files are written 0600, whole (a
  temporary file, then a rename). The crash log (`logs/crashes.log`, 0600 in a 0700 folder since
  2026-11-27; until then 0644 in 0755, inside the 0700 profile) holds messages and stacks only.
- A file that is not JSON (half a file after a crash or a full disk), or that is there and
  cannot be read, is moved aside as `<name>.unreadable-<time>` before the app goes on with
  defaults: the next save does not write over the only copy.
- From a state file only what Mozel itself writes is taken: ids of its own form, icons that are
  `data:image/` URLs, and addresses that pass the navigation gate when they are loaded.
- A packaged build seals its cookies with a key from the system keychain (a fuse, see Supply
  chain) and leaves a mark in the profile it has used (`cookies-sealed`). A build that does not
  seal (one run from source) cannot read such cookies: every sign-in is gone there, and the
  cookies it is then given take the place of the sealed ones. So it never opens a marked
  profile: it keeps a folder of its own beside it ("Mozel Dev"), and says so the first time
  (`profile.ts`). The other way round nothing is lost (a sealing build reads plain cookies and
  seals what it writes), so until a sealing build has used the profile both kinds share it.
- The keeper's folder (`keeper/`, 0700) holds its sealed key, its log and each run's journal
  (`runs/<run>/events.jsonl`: what the thread files hold, after the same secret filter), 0600
  each; a run's folder goes a day after its end was acknowledged ("The keeper").

### A project's picture (2026-11-21)
A project may wear a picture the user gives it. The page never names a file and never hands over bytes:
- **What is read.** Only a file the user chose in main's own open dialog (pictures only: PNG, JPEG, GIF, WebP, HEIC,
  HEIF, AVIF; the page says only which project, `project-icon:upload { groupId }`), or a file dropped on the project's
  icons. For a drop the preload asks Electron for the File's path (`webUtils.getPathForFile`) and sends it on a channel
  of its own (`project-icon:drop`) that the page's `invoke` refuses (`PRELOAD_ONLY_CHANNELS`); a File the page made from
  bytes has no path and is refused there. Main opens the file without waiting (a named pipe cannot hold it), reads only
  a plain file, at most 10 MB.
- **What is decoded.** The kind is read from the first bytes, never from the name. SVG is refused (it can carry scripts
  and remote references), as is anything that is no picture. The sides the file says it has are read before decoding
  (at most 16,384 a side), so a small file that claims a huge picture is refused before memory is taken. PNG and JPEG of
  up to 16 million pixels are decoded in main by `nativeImage` (Chromium's decoders); the other kinds, and larger ones,
  by `nativeImage`'s thumbnail, which on macOS is Quick Look in a process of its own, given a copy of the bytes main
  read (in Mozel's folder, removed at once), not the user's file. Quick Look draws a file it cannot read as its kind's
  icon: the picture is drawn beside a decoy of the same kind and refused when the two are the same. Elsewhere than
  macOS only PNG and JPEG are read.
- **What is kept.** A centred square of 128 pixels, encoded anew as a PNG, in the profile's `project-icons/` (0700),
  named by a random id (`<uuid>.png`, 0600), with a list `icons.json` (0600) of each project's folder and what it
  wears. The original file's name and path are kept nowhere. A picture that is replaced or reset is removed at once;
  at start, what no folder of tabs and no folder kept as a favorite stands for is forgotten with its picture, and any
  other file of Mozel's in that folder (a picture left by a crash, a copy for the reader) is removed. A list read from
  disk keeps only absolute folders, known icon ids, ids of the uuid form whose picture is there.
- **What the page gets.** Each picture as a `data:image/png;base64,` address in the list main sends
  (`project-icons:update`, `project-icon:list`), drawn in an `img` the chrome's policy allows (`img-src 'self' data:`;
  `blob:` would be refused). The send picker's page gets the same address for the projects it lists.
- **Private spaces.** Nothing is written for one: a project there shows what its folder wears, Change Icon… is
  disabled in its menu, the overview's sign is no button, and main refuses `project-icon:*` for a folder of tabs in a
  private space.

### What Mozel measures of itself
From 2026-11-20 until a Settings audit of the same evening a page,
Settings › Performance, showed Mozel's own processes: every 30 s the main process ran `ps` over
every process of the machine and kept Mozel's tree, each command line cut to its program's name.
The page, `app:performance` and the monitor were removed: Mozel runs no `ps` of its own
and keeps no list of the machine's processes. The startup marks stay for the startup budget
(`app:perf`), in memory for the run. The crash log keeps one kind from then: a tab's renderer that
went (`tab-renderer-gone`, its reason and exit code, nothing of the page).
Since 2026-11-21 the dashboard's Memory and Network widgets read Mozel's processes again, one `ps` and two one-shot
`nettop` reads at a time, only while a window shows the dashboard (`main/process-trees.ts`; "The dashboard" below).

### The app's own doors
- Development mode (`MOZEL_DEV=1`: DevTools on the chrome page, the debug menu) exists only in a
  build run from source. A packaged app does not take that order from its environment.
- A packaged app does not start with a remote debugging switch (`--remote-debugging-port` and
  its kin): it quits. Whoever could attach to it could read what it alone may read (passwords
  are sealed with a key the system hands to this app only). `--inspect` is off through the fuses.
- The scripted self-check (`MOZEL_SMOKE_DIR`) runs as asked from source. A packaged build runs it
  only with a profile folder of its own that held nothing at start, and then it only waits and
  takes pictures: it cannot be pointed at somebody's data and told to act.
- **The door** (`shared/door.ts`, `main/door.ts`). The one listener Mozel opens: on `127.0.0.1`
  only, and only while its own switch is open (Settings › Agents, first in Mozel's tools for
  agents; closed unless opened). Turning Mozel's tools for agents on opens it with them; closing
  it shuts them out too. A settings file of an older form, where the tools opened the door
  whatever its switch said, reads as open when its tools were on (the door listened for them
  there). Only `POST /mcp` is answered, the Model Context Protocol, and only for one kind of caller:
  Mozel's bridge for the agents of T3 Code and Orca, with its own key (below), while the tools
  are on. The door still knows a second kind, an agent that Mozel itself started, with a token
  made for its conversation; its tools (`start_task`, `message_task`, `stop_task`, `wake_me`,
  `terminal_open`, `give_result`, the lent tabs) are held by rate limits and one level of
  depth, not by a question per call. No such token comes into being: Mozel starts no agent
  program, so none is granted, and one that a kept run of an older build still holds is not
  taken up from the keeper (`Door.restore` is gone; a structural test in `tests/door.test.ts`
  keeps it so): every call with it is refused with a 401. Refused: a caller that is not this machine; a
  `Host` that is not this machine's own name (a name from elsewhere that resolves here is
  somebody else's page); every request that says it comes from a page (`Origin`,
  `Sec-Fetch-Site`), in any browser, with no exception; anything but POST; a token the door does
  not know (401, pointing at no sign-in); more than 256 KB. Whatever comes through the bridge
  asks first before it changes anything (`browser_close` of the caller's own lent tab excepted). Not there: a call from another machine, and encryption
  (there is no way in but the loopback).
- **What the door no longer has.** Rules for calls from outside (`POST /hook/<id>`, a task
  started by a call to a rule's secret address), keys made by hand for agents outside Mozel, the
  key of the mozel command in the user's terminals (`mozel-command.ts`, removed), and
  the sign-in through the browser that gave an agent such a key (the metadata under
  `/.well-known`, `/register`, `/authorize`, `/token`; `door-oauth.ts`, removed) are
  gone: Mozel's tools reach Claude Code and Codex through the bridge entry Mozel writes, and
  automation is the hosts' own. Narrower than before: the door has no address that holds a
  secret, keeps no key of an outside program, and lets no web page in at all. A door file from
  before is read without its rules, keys and sign-ins, and written back without them; an old
  key's or a sign-in's token is refused with a 401, a rule's old address answers 404, the
  sign-in's addresses answer nothing (405, or 403 for a page). The mozel command's script and
  its config file in the user's home are left where they are (Mozel never deletes the user's
  files); with its key gone it is let in no more. What the profile held of these (the names of
  the keys and sign-ins, the rules' words and folders, never a token or a rule's address) is
  written once to `removed-settings-<date>.json` in the profile, 0600 (`main/removed-settings.ts`),
  before the door's file is written back.
- **The door's second guard** (since 2026-11-20,
  `shared/door.ts` `refusedForDoor`, `main/sessions.ts`). The door refuses a page's request
  itself; the web sessions now keep it from being sent at all. Every request of the web
  session, a private space's, the tabs an agent was lent and the page check's goes through one
  `webRequest.onBeforeRequest` listener (`main/request-checks.ts`: Electron keeps one listener a
  session, so the tracker blocker's check and this one share it) that cancels a request to this
  machine at the door's port while the door is open: `localhost` and any name under it, with or
  without the closing dot, 127.0.0.0/8, `0.0.0.0`, `[::1]`, `[::]` and IPv4 loopback written as
  IPv6 (each of these reached a server on 127.0.0.1 from a page in Electron 45, measured), over
  http, https, ws and wss (`*://` alone is http and https: a WebSocket was not shown to it,
  measured). Nothing is held while the door is closed, and nothing at another port of this
  machine (a dev server); no request is let through, the door having no address a page may open.
  The chrome's own session shows no web page and has no such listener. Measured before and after
  with a page's `fetch(…, { mode: 'no-cors' })` to `/mcp` by four names: all four reached the
  door before (it answered 403), none after (an end-to-end suite of Mozel's own engine, since
  retired).
- **Browser tools for T3 Code's agents** (since 2026-11-28, decision 0015 D2, the browser part;
  `main/mozel-bridge.ts`, `shared/t3-door.ts`, `main/door.ts`). A switch of its own in Settings ›
  Automation, off unless turned on. On, the door opens on `127.0.0.1` for one caller: Mozel's
  bridge `mozel-mcp`, a shell script Mozel writes into the profile (`door/`, 0700) with its key
  beside it in `door/bridge.json` (0600, 192 bits made by the machine, kept in `door.json` as
  `bridge`, never in the agent's settings, never on a command line: curl reads it from a file
  descriptor). Claude Code or Codex start the bridge as a stdio MCP server of the user's own
  settings; it relays each JSON-RPC line to `POST /mcp` with that key and `X-Mozel-Thread`, the
  T3 thread id it reads from `T3CODE_THREAD_ID` (which T3 sets for the agents it runs; else read
  from its parent's environment with `ps -E`, as T3 does). The door listens only while its own
  switch is open, and the bridge's calls are answered only while the tools are on. The
  thread id is self-reported, so it is not what guards the user: a call is offered the browser
  tools only, each acts only on a tab the user lent to that thread (`AgentBrowser.page`), and the
  thread must be one Mozel's mirror of T3 lists (not archived, not deleted). Every rule of the
  door holds as before (this machine only, no request that says it comes from a page).
  `browser_upload` is refused in words for T3's agents (its checks of the conversation's files
  are those of Mozel's own conversations); `browser_evaluate` asks in Mozel's window card since
  2026-12-02 (below), and was refused until then (no card to ask in). The lines
  for an agent's settings are copied, or written by Mozel only on the press of Write after a
  question that shows the change, into `~/.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json`) or
  `$CODEX_HOME/config.toml`, with a copy of the file as it was beside it
  (`*.before-mozel-<time>`); an entry called `mozel` of another program is left alone.
- **Mozel's tools for agents** (since 2026-12-02, decision 0018; `shared/mozel-mcp.ts`,
  `shared/t3-door.ts`, `main/door.ts`, `main/app.ts` `mozelOpsFor`). The same switch and the same
  bridge (renamed in Settings › Automation from "Browser tools for T3 Code's agents"); what is
  widened:
  - **Orca's agents.** The bridge (version 2) also reads `ORCA_AGENT_SESSION_ID`, which Orca
    injects into the agent of each chat, and sends it as `X-Mozel-Orca-Session`; the door takes it
    as the conversation `orca-<id>` only where Mozel's mirror of Orca lists that chat (not archived,
    not deleted). It is self-reported like the T3 thread, and guarded the same way. A T3 thread
    named beside it wins. Orca's conversations may lend tabs now, as T3's may.
  - **What an agent is told** (reads, no card): the handshake's instructions and `mozel://guide`
    (static text); `mozel://state`, `state_read` and `tabs_list`: the window in use's space, the
    titles and kinds of its tabs, a web tab's address **without its query and fragment** (they may
    carry a token; a tab lent to the caller keeps its whole address), terminals' folders, boards'
    files, the splits, the projects with their trays, the sidebars, the dashboard's widget ids, and
    the caller's own conversation. Never a private space (its name, its tabs; while the window
    shows one every window tool refuses), never a page's contents but a lent tab's (`page_read`,
    which checks the lend as the browser tools do and shows the driving mark), never the user's
    history (`palette_search` searches open tabs, splits, bookmarks, favorites and commands only).
    A caller the bridge cannot name gets the guide and nothing else.
  - **What an agent may change** (each asks): open an http(s) address in a new tab of the user's
    own profile (signed in as the user; an address with a name or password in it is refused before
    asking), show a tab, put tabs side by side, show or hide a sidebar, open or make a board, draw
    on a board (written to its file; the open board takes it as one step of its undo), add one of
    Mozel's built-in widgets, open a project's page, close a tab (never a conversation or a
    project's page), and run one command of one line in a new terminal in a project's folder or
    the conversation's own. Every one asks the user first in Mozel's own card (`Asker`, in the
    middle of the window, the keyboard on Don't Allow), naming the conversation, its host and
    the target in full (the address, the command). **Allow for This Conversation** covers the
    arranging changes of that one conversation until Mozel quits or the switch is turned off (in
    memory only); `tab_close` and `terminal_run` are asked every time. A card waits five minutes,
    then the call ends unanswered. One card at a time per conversation; three refusals in ten
    minutes and that conversation's changes are refused unasked for ten minutes; 300 reads, 60
    changes and 20 commands an hour per conversation. Every change, allowed or not, is a line of
    the Activity (the dashboard's ⋯ › Activity, kept 7 days in the profile, 0600): the tool, its
    target in short, the conversation, how it ended. A command run is typed into a login shell the
    user sees, as a reply is (`pty.reply`); nothing reads its output back to the agent.
  - **Why the self-reported name is enough:** any program of the user's that can read the bridge's
    key (a 0600 file in the profile) can claim a conversation; it learns what the state tells (no
    contents, no secrets) and can only ask, in a card that names the conversation it claimed.
  - **Not offered** to these agents: `browser_upload` (as before), Settings, spaces, bookmarks and
    favorites, an approval of Mozel's own cards, anything of the door's keys. Codex's entry asks it
    to wait 600 s for a tool (a card may wait five minutes).
- **A page an agent opens to work in** (since 2026-12-02, decision 0019;
  `shared/mozel-mcp.ts` `browser_open`, `main/app.ts` `lentOpen`). An agent of a T3 thread or an
  Orca chat may ask to open an http(s) address in a new tab **lent to its own conversation**. It
  is asked in Mozel's card, like the other changes: the conversation, its host, the address in
  full and "a profile of its own, without your sign-ins"; the keyboard on **Don't Allow**; an
  address with a name or a password in it is refused before asking, as is any while the window
  shows a private space. **Allow for This Conversation** covers further pages of that **host**
  only (`MozelGate.allowSite`, in memory, until Mozel quits or the switch is turned off); it is
  no allowance to arrange the window, and arranging allowed is none to open pages. The tab is lent
  from its first moment: made empty, held (its dialogs, its file pickers the agent's: "A lent tab's dialogs, size and files"), and
  only then sent to the address, in the conversation's own profile, never the user's: the tab
  manager makes its view and `sessionFor` picks it as for every lent tab (in memory, or kept on
  disk where the user turned Keep Sign-ins on for that conversation: "Keep Sign-ins, per conversation"), without the user's
  cookies or sign-ins; the windows it opens stay in it too ("A window a lent page opens").
  It stands in the conversation's space and folder, beside the conversation in a split where the
  user is looking at it or has just said yes; else behind, the user's view left as it was. Six
  tabs lent to one conversation at most. `browser_close` takes one of the conversation's own
  lent tabs away without asking (it was the conversation's; a page that asks to be kept still
  asks the user) and never touches a tab of the user's. Every open, allowed or not, and every
  close is a line of the Activity. What the agent may do in the page is what it may do in any lent
  tab: it navigates the open web from there without asking, as it could before in a
  tab the user lent; Take Over and Stop are the user's as before.
- **Code in a lent page, for a host's agent** (since 2026-12-02;
  `shared/mozel-mcp.ts` `askedEvaluate`). `browser_evaluate` asks in Mozel's window card **every
  time**: the code in full (4,000 characters at most, so that it can be shown whole; longer is
  refused unasked), the lent tab's title and host, "a profile of the conversation's own, without
  your sign-ins"; Don't Allow first; no allowance covers it. It runs in the page's own world
  through the protocol (as for Mozel's own conversations), only in a tab lent to the asking
  conversation. Counted with commands (20 an hour), one card at a time, three refusals quiet the
  conversation; each is a line of the Activity.
- **How the tools read and press a lent page** (`main/page-tool.ts`). The page-side
  tool runs in Mozel's isolated world of the page (world 1717) and, for a frame of another site,
  in a world Mozel makes for it through the protocol (`Page.createIsolatedWorld`): the page's
  scripts see none of its names or its refs. It adds nothing to the page's DOM (the file field's
  mark of `browser_upload` is as before). A press in a frame of another site is sent through the
  protocol (`Input.dispatchMouseEvent`) and words typed there with `Input.insertText`, because
  input sent to the view did not reach that frame's process; both go only to a tab the agent
  holds, as before. A press under something that covers the element (a cookie wall, a dialog) is
  refused, not sent, and the answer names what covers it.
- **The agent's cursor and a driven tab** (since 2026-12-02; `main/agent-layer.ts`,
  `renderer/agent-layer.ts`, `shared/agent-cursor.ts`). While an agent drives a lent tab, its cursor
  is drawn in a transparent view of Mozel's own placed exactly over the page's view and directly
  above it in the window (below the palette and a question's card). That view is another process in
  the chrome's own session (`mozel://app/agent-layer.html`, the chrome's CSP: `script-src 'self'`,
  nothing else), with no preload and no bridge: it can send nothing, and main draws it by running one
  call in it, as for the swipe cue (`main/swipe-cue.ts`). The page cannot read it, find it in its DOM, script it, or draw
  something that passes for it over itself and be taken for Mozel's (the page could draw a fake cursor
  of its own in its own pixels, as any page can; the bar above the page, in Mozel's chrome, is what
  says who drives). The layer takes the user's pointer and wheel over the page while the agent
  drives (the agent's own presses go to the page directly, `sendInputEvent`); the page is never
  given the keyboard while driven (whenever it would take it, the window's own page takes it). Not a
  trap: Mozel's shortcuts, sidebars and other tabs stay the user's; a press on the layer hands the
  keyboard to the bar's Stop; **Stop** ends the lend at once (Take Back's work); **Take Over** gives
  the page, the pointer and the keyboard to the user while the lend stays, and every tool of the
  agent on that tab (`browser_*`, `page_read`) is refused in words until **Hand Back**. Take Over is
  kept in memory only (a restart ends it with the drive). Nothing of the layer leaves the machine.
- **What an agent Mozel started may do to other tasks** (the same door). It starts a task in
  its project (five an hour, one level deep), lists and reads the tasks of its project, and
  says something to a task it started itself (thirty an hour, marked in that conversation as
  its words, not the user's); never to one it did not start. What a task it started does is
  told to it by Mozel when the task ends a turn. Every task so started asks before it changes
  anything. It may give such a task to a profile by name (`agent`) only where a profile carries
  words of when to use it; Mozel's three built-in agents carry none, and presets of the user's
  own are no longer a setting, so none is offered.
  One level deep is read from the task itself since 2026-11-19: a task records the
  conversation that started it (`parent`, for a workflow's phase too), and a task with one
  starts no task and asks for no workflow. Before, the rule lived in the door's memory only, so
  after a restart a task an agent had started could start one of its own (the door refused it
  only for tasks made in the same run).
- **What an agent left running** (`main/agent/behind.ts`, since 2026-11-16). Mozel reads `ps`
  and `lsof` of this machine (nothing is sent anywhere) to find what an agent's program
  started through its shell and left: processes right under the program, begun at least 3 s
  after it, that are a shell running a command or have a terminal of their own. Stop sends
  SIGTERM to the group such a shell leads and to each process of its tree, SIGKILL 2.5 s later
  to what is left; never to Mozel, its parent or pid 1, and never to a process whose number now
  belongs to one that began later (each is known by its number and its start). The line in
  the conversation shows the command as `ps` gives it; ports open as `http://localhost:<port>/`
  in an ordinary tab. A program that left something running is not ended for being idle;
  removing the conversation and quitting Mozel end what it left.
- **A secret an agent asks for** (`main/agent/secret-asks.ts`, since 2026-11-16). Asked through
  the door's `ask_secret` (where the door's own tools are offered), answered in a card of the
  conversation's. The value goes from the chrome page to main once, by IPC, and is written to
  `<profile>/agent-secrets/<conversation>/<NAME>` (the file 0600, its folder 0700); it is never
  in the conversation, its record or a log, and the agent is told the path, not the value. Files
  go after 24 hours (swept at start and hourly) and with their conversation. A name is an
  environment variable's (capitals, digits, underscores); ten requests an hour per conversation;
  a card waits 15 minutes. The door ends what waits on it before it closes (with the app, or in
  Settings), so a card left open neither hangs a quit nor outlives the door. Since 2026-11-16 the
  card may be answered with a 1Password secret reference instead (`main/one-password.ts`), offered
  only where the user's own `op` is found: only the reference (`op://vault/item/field`, checked by
  its shape) crosses from the page; main runs `op read --no-newline <reference>` without a shell,
  once, and writes what it prints as a typed value is written. What `op` says when it cannot read
  (locked, signed out, no such item) stands in the card, which stays open. Mozel keeps no
  1Password account or token, and tests run a stand-in (`MOZEL_OP`), never the user's vault.
  Since 2026-11-17 the other managers too (`main/vaults.ts`, `shared/vaults.ts`): Bitwarden
  (`bw`), Proton Pass (`pass-cli`), Dashlane (`dcli`), KeePassXC (`keepassxc-cli`), LastPass
  (`lpass`) and the macOS Keychain (`security`), each offered only where its program is found.
  From the page come where the value is (held to that manager's form, never beginning with a
  dash) and, for KeePassXC always and Bitwarden when locked, a password: it goes on the program's
  input (KeePassXC) or in its environment for one `bw unlock` (Bitwarden), never in an argument,
  and the card's field forgets it after each read. LastPass is kept from bringing up its own
  password window. Tests run stand-ins (`MOZEL_VAULTS`, "none" by default), never the user's vaults.
- **What prints secrets is not kept** (since 2026-11-17, `shared/secret-commands.ts`). A
  command that prints secrets by nature (the environment, an env file or a key file, a
  password manager's or the Keychain's read, a CLI's token) keeps none of its output in a
  conversation: the engine replaces it before the event is drawn, saved or sent to the page,
  the reducer does as well, and a conversation saved before loses it when read back. Zeron's
  rule, ported with its own cases as tests. The agent was given the output by its own program;
  Mozel says so on the call. What a command left running prints (Behind's tail) is withheld the
  same way, and not read at all.
- **Tabs lent to an agent** (`main/agent-browser.ts`, since 2026-11-16). Only a
  tab the user lends from the conversation can be driven, and only by that conversation's agent.
  A lent page is a copy: it runs on `agent-<conversation>`, a session in memory made safe as a
  private space's, without the user's cookies, extensions, history or remembered zoom; the user's
  own tab of the page is untouched. (Or on a profile of the conversation's own on disk, where the
  user turned on Keep Sign-ins for it: next entry.) The tools act in a world of their own (the page's scripts do
  not see them), send real input events, open only http(s) addresses, never open a tab, and
  answer with a picture only of a lent tab. Taking a tab back, or removing its conversation, ends
  the lease. What an agent types into a lent page goes where that page sends it: lending a page
  is lending it that.
- **A window a lent page opens** (since 2026-12-02; `TabManager.adoptPopup`). A
  `window.open` or a link to a new tab in a lent tab (a site's "Continue with …" sign-in window),
  under the popup rules every page has, opens as a tab of the same lend: lent to the same
  conversation, in its profile, where Chromium made the page beside its opener, `window.opener`
  kept, no history, closed when its page closes itself (the view goes back to the lent tab).
  Until then such a tab was the user's: its page was made again in the user's own profile
  (`persist:web`), without its opener, so a page in a lent tab, or an agent's press on it, could
  load an address of its choosing with the user's own sign-ins, and a sign-in made there went
  into the user's profile and never reached the lend (measured: the provider's and the site's
  cookies in `persist:web`, none in the lend's). The agent may drive such a tab as any lent tab;
  opened while the user has taken its opener over, it is the user's too, and the agent's tools
  on it are refused in words until Hand Back (from either tab). A tab the user opens from a lent
  page by its own menu (Open Link in New Tab) is still the user's, in the user's profile, as
  before.
- **Keep Sign-ins, per conversation** (since 2026-12-02;
  `main/kept-sign-ins.ts`). Off by default. Turned on by the user (the conversation's More menu,
  or the globe's menu beside its field), the conversation's lent tabs and the windows they open
  run on `persist:agent-<conversation>-<8 hex>`, a profile on disk of that conversation's own (in
  `Partitions/` of the user's profile, the same hardening as the memory one: permissions asked
  every time, the door's guard, tracker blocking, no history or zoom kept). What changes: what sites set there (cookies with an expiry, their own storage,
  cache) stays on this Mac after Mozel quits, and the conversation's agent can use those
  sign-ins in later turns while the user is away; the switch says so. What does not: never the
  user's own profile (`persist:web`), never a private space (a tab in one gets a memory profile
  whatever the switch says, and the switch refuses a conversation there), never another
  conversation's profile (a name only of that shape, checked where the profile is made, `isKeptPartition`).
  Turning it on carries the cookies the conversation's memory profile holds over (a sign-in made
  a moment before is kept; a site's own storage is not). Turning it off asks first ("Sign out of
  the sites this conversation's tabs used?"); Sign Out moves its tabs to a memory profile, clears
  the kept one (cookies, storage, cache, HTTP auth) and removes its folder, at once and again at
  the next start. The same is done without asking when the conversation is deleted for good
  (Mozel's Delete, a conversation of Mozel's own let go, or T3 telling that a thread was deleted;
  an archived one keeps it). Each time it is turned on, a new name: a wiped profile is never used
  again. Measured (Electron 45.5.0): a session cookie is not kept over a restart.
- **Google's refusal in an agent's tab** (since 2026-12-02). Where Google turns a
  sign-in away (shared/refused.ts) in a lent tab or a window it opened, the notice beside the
  address offers no other browser: a sign-in there never reaches the conversation's profile,
  and with Mozel as the default browser it went into the user's own.
- **A lent tab's dialogs, size and files** (since 2026-11-16, `main/agent-browser.ts`,
  `main/uploads.ts`).
  - While a tab is lent, Mozel holds it through the DevTools protocol, and only then: its
    `alert()` and `confirm()` are replaced in the page's main world from its first moment, and
    answered at once, as the agent said (Cancel at first). Each is told to the agent as words,
    capped, of the two kinds only (what the page passes is the page's). Its file pickers are
    held, and its size may be another. Since 2026-11-17 the same holds for each frame of another
    site in it (a target of its own): the protocol attaches to the frames of the lent tab only
    (`Target.setAutoAttach`, flat), holds each before it runs, gives it the same replacement,
    and lets it go; taken back, the frames are given their own dialogs again and no more are
    attached.
  - Taken back, or its conversation gone, all of it is undone: the page's own dialogs come
    back, the script, the binding (and its function on the page's window), the hold on pickers and
    the size go, and the protocol is let go when Mozel took it.
  - Taken over by the user (Take Over, since 2026-12-02), the same is undone for as
    long as the user has the tab (`AgentBrowser.pause`): the page's own dialogs, the user's own
    file pickers, the page's own size, no protocol client of the agent's; what the agent was
    told is kept, and it is all put back at Hand Back. Measured, outside Playwright: a page sees
    no sign of the protocol itself (`navigator.webdriver` false, a getter on a logged error's
    `stack` never read, with Page, Runtime, Log, Network and auto-attach on); what it could see
    was the replaced `alert`, `__mozelDialogs` and the binding `__mozelDialogSaid`, and none of
    them is there while the user has the tab.
  - Where the sign-in's name (`main/tabs.ts`) holds the protocol first, it is shared, never
    taken.
  - A file given to a page leaves the machine. Only the conversation's own may be given: files
    of its folder or of what the user attached to it, followed through links and held to those
    folders after that. Nothing hidden below the folder, nothing named like a key or a secret
    (`.env`, `*.pem`, `id_ed25519`, …), regular files only, at most five, 25 MB each.
  - Even then the user is asked first, in the conversation's own card, with each file's path
    and size and the page it goes to. The turn's end, the program's end or ten minutes
    unanswered refuse it.
- **Mermaid diagrams** (`main/diagrams.ts`, since 2026-11-16, with the `mermaid` package).
  Drawn in a hidden window on a session of its own, in memory, with no preload and, in a
  packaged build, no DevTools: its requests other
  than its own page are cancelled and every permission is refused; Mermaid runs with
  `securityLevel: 'strict'` and labels as SVG text. Main passes it the diagram's words and only
  `#rrggbb` colours and a font list, and takes back an SVG of at most 4 MB, which the chrome page
  shows as an image (a `data:` address): an SVG in an image runs no script and fetches nothing.
  The window goes with the main window.
- **The plan's usage** (since 2026-11-16). Mozel reads no credentials and asks
  no provider: it shows what Claude Code says in its stream and what Codex answers to
  `account/rateLimits/read` and says in `account/rateLimits/updated`, which Codex asks with its own
  sign-in. Kept in memory per program. Since 2026-11-21 Mozel also
  asks Claude Code itself with its `get_usage` control request: Claude Code reads the usage with its
  own login, and Mozel reads none of its credentials (not its Keychain item, not
  `~/.claude/.credentials.json`, not `~/.codex/auth.json`) and never calls a usage endpoint itself.
  The request skips the scan of the machine's transcripts (`skip_behaviors`), and runs no model.
  The account's email and organisation, which Claude Code's handshake carries, are not kept or shown.
  Nothing of the usage leaves the machine; "See your usage" only opens claude.ai's own page of usage
  as a tab, on the user's press (`docs/PROTOCOLS.md`, "the plan's usage").
- **Pictures an answer names** (since 2026-11-16; widened 2026-11-26 so that an answer's
  pictures show as T3 Code shows them). A relative path is read
  only inside the conversation's folder (its real path too); a whole path (`/…`, `~/…`, a `file:`
  address) is read wherever it is on this machine. Either way at most 8 MB, and only when its
  first bytes are the picture its name says (PNG, JPEG, GIF, WebP; not SVG); the page gets it as
  a `data:` address and nothing is sent anywhere. A relative path out of the folder, a file named
  like a picture that is none, and anything larger stay words. What a whole path can reach is
  therefore any picture of the user's that an agent names; the bytes check keeps a key file or
  any other file from being shown as one. A picture on the web is never fetched because it was
  written: it stands as a press that names its host ("Show · example.com"), and only that press
  fetches it (`https:` only, no referrer); an `http:` one stays a link.
- **Files with an answer** (since 2026-11-16). Picked by the user in the system's own dialog
  (ten at most, files only, 20 MB each) and copied into the conversation's own folder
  (`answers/`); the agent is told their paths, and Claude Code is given that folder with
  `--add-dir`. Nothing else of the disk is named to it.
- **One memory for every agent** (2026-11-16 to 2026-11-20). Removed
  on 2026-11-20: no agent is handed memory notes any more, the door offers
  no `memory_add`, `memory_search` or `memory_get`, and Settings has no Memory page. A
  `<profile>/memory.json` it wrote is left as it was and is no longer read by anything.
- **Prompt links** (`shared/prompt-link.ts`, since 2026-11-16). A `mozel-prompt:` address opens the
  New Task card with its words as a draft; nothing runs until the user presses Start. Invisible
  characters are taken out of the words. Besides them a link may name a repository, an agent and
  a model, nothing else: the project is chosen only among those open in Mozel (by the
  repository's remote), the agent only among the user's presets; a link names no folder, no leave
  and no command.
- **Issues that started tasks** (from 2026-11-16 to 2026-11-28).
  A rule had the user's own `gh` (or `glab`, `tea`, `az`; Linear's or Jira's key) look every five
  minutes for issues or pull requests with its label, or a comment of the user's calling
  `@mozel`, and started a task for each. It went with Settings › Automation on 2026-11-28:
  nothing looks for labels any more, and nobody who may
  label issues in a repository can start a task in Mozel. An old `issue-rules.json` is left in the
  profile, unread.
- **A field over any app** (`main/float.ts`, since 2026-11-16). One of Mozel's own pages (strict
  CSP, the chrome session's bridge) in a small window that a key the user recorded brings up (no
  key by default). It starts a task as the New Task card does, with the last task's place, leave,
  plan and model, and does nothing else.
- **Workflows** (`main/workflows.ts`, `shared/workflow.ts`, since 2026-11-16). An agent's plan is
  data, never code: the door hands on the list the tool names as its JSON text, read strictly (its
  shape, words only, 4 phases, 6 tasks a phase, 12 in all, 8,000 characters a prompt). Three an
  hour per conversation, none for a task made for an agent. Nothing runs until the user presses
  Run; every task asks before it changes anything; a later phase is given what the earlier said
  fenced as data; Stop interrupts the turns at work.
- **Residents** (since 2026-11-16). A conversation the user keeps as one: its standing words go to
  every session it has, as its program's own instructions (never as the user's message), and
  its start_task may name any project open in Mozel by its folder (the task in a worktree of its
  own there); an ordinary conversation's tasks stay in its own project. At 80 % of its context
  its program ends and the next message begins a fresh session with the newest of what was said.
- **A model named for a task** (since 2026-11-16). start_task takes another agent's model only
  when the user wrote its mention (model:<agent>/<model>, as the list of @ writes it) in that
  conversation as a word of their own: text inside an agent's own call does not count, so an
  agent cannot choose a costlier model, or another agent, by itself. The task still asks first.
- **Another conversation, read** (since 2026-11-17, `read_conversation`). An agent
  reads another of the user's conversations only when the user referred to it in this one: its
  address (mozel://conversation/<id>, as the field's quote writes it) stands in a message of the
  user's own; an address inside an agent's words does not count. What is read is what was said
  and the tools' titles, never thinking, at most 40,000 characters.
- **A text file dropped from elsewhere** (since 2026-11-17) goes into the message the
  user sends, as a block they see as a chip before sending; nothing is read from the disk for it
  but the file the user dropped.
- **Stacked tasks** (since 2026-11-16). Restack runs only on the user's press, only once the task
  below has landed, and only on branches Mozel made (`mozel/…`): the task's own commits (those
  after the commit it began from) are moved onto the base below in its worktree; on a conflict
  the move is given up and nothing changes. A branch that had been pushed is pushed again with
  `--force-with-lease`, which replaces the host's copy only while it is still what was pushed
  from here.
- **GitLab** (since 2026-11-16, `main/gitlab.ts`). A project whose origin is GitLab's is spoken to
  through the user's own `glab`, signed in by the user, as GitHub is through `gh`: no token in
  Mozel, arguments as a list (no shell), what it prints read as data. Tests use a stand-in
  (`MOZEL_GLAB`; "none" in every test by default), never the user's account.
- **Forgejo, Gitea and Azure DevOps** (since 2026-11-17, `main/forgejo.ts`, `main/azure.ts`). As
  GitLab: through the user's own `tea` (its API, with the login whose server the remote is on)
  and `az` (with its DevOps extension), signed in by the user, no token in Mozel, arguments as a
  list. A value for `az` that begins with "@" goes on its input, since `az` would read a file of
  that name. Tests use stand-ins (`MOZEL_TEA`, `MOZEL_AZ`) or none.
- **Another app's window in the field** (since 2026-11-17; `main/app.ts`
  `agent:windows`, `shared/windows.ts`). Only on a press in a conversation's field: the windows
  the system lets Mozel see are listed by title (Mozel's own left out), and the one chosen is
  taken once, as it is then, and handed to that field as a picture the user sends or takes out.
  macOS asks for Screen Recording the first time (the windows are asked for before the leave is
  read, since Electron reports a leave never asked as `denied`; until 2026-11-17 Mozel stopped at
  that answer and macOS never asked); nothing is recorded, kept or sent otherwise.
  Also by a system-wide key the user sets (none by default): the window in front that
  is not Mozel's is taken once, on the press, and shown in the field over any app, where the user
  sends it with words or leaves it out. Which window is in front and whose it is comes from the
  system's window list (`main/system-windows.ts`: `/usr/bin/osascript` with a fixed script, no
  input of anyone's, no permission asked; titles come from Electron's own list). A picture given
  to a new task goes into its first message only and is never written with the task. In a build
  that is not packaged, `MOZEL_FRONT_WINDOW` names a picture that stands in for the window (the
  tests'); a packaged build ignores it.
  Since 2026-11-17 a taken window's text goes with its picture: read
  through macOS's accessibility API by a fixed script (`main/window-text.ts`, `/usr/bin/osascript`
  with JavaScript for Automation; the window's process and title are its only input), only for the
  window the user took, at most 20,000 characters, put into the field (or the new task's words) as
  a block the user sees before sending. It needs the Accessibility permission; the first time it
  is missing, macOS's own question is brought up once, and until it is given the picture goes alone.
- **Hosts spoken to with a key** (since 2026-11-17; `main/host-keys.ts`,
  `main/host-fetch.ts`, `main/bitbucket.ts`, `main/gitcafe.ts`, `main/linear.ts`). Bitbucket and
  GitCafe have no program for pull requests, and Linear and Jira none for issues: the user enters a
  key in Settings › Agents (Settings › Automation's from 2026-11-21 to 2026-11-28). It is kept encrypted with `safeStorage` in `userData/host-keys.json` (mode
  600), the Keychain asked only when a key is kept or first used; the chrome page is told whether
  each is kept and never the key. A key is sent to its own host's API only (api.bitbucket.org,
  git.cafe or its staging host, api.linear.app), over https, through Chromium's network on Mozel's
  service session with no cookie and no cache. A redirect is followed only to the same origin,
  with no credentials in its address, and a write only on 307 or 308; any other is refused before
  the key could go with it. What the APIs answer is read as data; Linear's label is a variable of
  the query, never part of its text. Requests are made on a press, as for the other hosts (since
  2026-11-28 no Linear or Jira rule asks by itself: the label rules went). The tests give a stand-in for the network
  and never a real key. A key may instead be its place in a password manager that reads without a
  password given here (1Password, Proton Pass, Dashlane, LastPass, the Keychain): only the place is
  kept; the key is read with the manager's program when first needed and held in memory only, read
  again after the host refuses it, and never written to the disk.
- **How an agent Mozel started is given its token.** Claude Code: in `--mcp-config` on its
  command line, where another program of this machine can read it while the conversation
  runs. An ACP agent: in `session/new` over its standard input. Codex: in the `config` of
  `thread/start` over its standard input. The token is good for that conversation only and
  ends with its tab.
- **Scripts of one's own** (a project's ⚙, "Scripts"; Settings › Automation's until 2026-11-28). Commands the user
  wrote, kept in the settings file, typed into the user's own shell as written. They run when
  the user picks one from a conversation's terminal sign, and by themselves only at the moment
  the user chose for each: when a task's worktree is made, or when a task settles, then in
  that worktree and in a terminal the user can see. A settings import never takes them (they
  carry commands). They are changed only through the chrome page's channel for settings
  (`settings:set`, from a verified chrome sender): no web page, agent or call through the
  door reaches them. Whatever can write the profile's settings file can.
- **The keeper** (since 2026-11-21, phase 1 of `docs/decisions/0012-agent-keeper.md`;
  `src/keeper/`, `main/agent/keeper-client.ts`, `main/agent/kept-driver.ts`,
  `shared/keeper-wire.ts`). With Settings › Agents › If Mozel closes on (macOS only, off unless the
  user turned it on; the switch went on 2026-11-25 with the engine's other rows and the keeper has
  been off since, a run kept from before still followed), Claude Code's
  program runs in a small program of Mozel's own, so that a crash, an update or a quit of Mozel does not stop its turn. It is the second exception to
  "Mozel listens on no port", and it adds no port:
  - **Where.** One Unix socket, `<profile>/keeper/k.sock`, or `$TMPDIR/mozel-keeper-<12 hex of the
    profile's real path>/k.sock` where the profile's path would make it longer than 100 bytes.
    The folder is made 0700 and the socket put to 0600 at once after it listens; before it
    listens and before Mozel connects, each side checks that the folder is a folder (not a
    link), the user's own, and gives nothing to group or others. Every file in the folder is
    0600. No web API opens a Unix socket and pages never load `file:`; no IPC channel reaches
    the keeper (only main's `KeeperClient`), and no page, agent, rule or outside program is
    told the path or the key. Measured: the keeper process holds no internet socket
    (`lsof -i`, in an end-to-end suite since retired with Mozel's own engine).
  - **The key.** 32 bytes made the first time a keeper is needed, kept as `keeper/key.sealed`,
    sealed with `safeStorage` (the Keychain item that seals cookies and passwords; read when a
    keeper is first needed, never at startup). The keeper gets it on descriptor 3, reads it
    whole and closes it before anything else, so no agent inherits it; it holds it in memory
    only. Another program of the user's can read the sealed file but not unseal it without the
    Keychain asking.
  - **The handshake.** Mozel sends `hello` with a nonce; the keeper answers with its own nonce
    and `HMAC-SHA256(key, "keeper" ‖ nonceMozel ‖ nonceKeeper)`; Mozel checks it, then sends
    `HMAC-SHA256(key, "mozel" ‖ nonceKeeper ‖ nonceMozel)`, which the keeper checks in constant
    time. The key never crosses the socket. Before that only `hello` and `auth` are taken;
    anything else, a wrong proof, or no proof within 2 s closes the connection; three failures
    in a minute and the keeper takes no connection for 10 s. One Mozel at a time: a second
    that proves the key is told `busy` and closed (only a dev or test profile can be opened
    twice).
  - **Frames and shapes.** A 4-byte length and that much UTF-8 JSON, 4 MiB at most (a longer
    length closes the connection before anything is read); a length of 0, bytes that are not
    JSON, JSON that is not an object, an unknown type or a field of the wrong kind close it
    too. Both sides check every message against its shape: the program an absolute path to an
    executable file, the folder one that is there, environment names `[A-Za-z_][A-Za-z0-9_]*`,
    the door's address on 127.0.0.1 only; each event from the keeper (or its journal) against
    the shape of its type with the engine's sizes, so that a damaged file is data, never a
    crash. A picture a message names is read by the keeper itself, only from the
    conversation's own folder of files, 5 MB at most.
  - **Who starts it, and which.** Mozel spawns it by the absolute path inside its own bundle
    (`Contents/Helpers/mozel-keeper`; never from `PATH`, the profile or an environment variable
    in a packaged build), detached, with a small fixed environment (`HOME`, `USER`, `LOGNAME`,
    `TMPDIR`, `LANG`, `PATH=/usr/bin:/bin:/usr/sbin:/sbin`: nothing of Mozel's, no
    `NODE_OPTIONS`). Before it first starts one, a packaged Mozel checks the keeper's signature
    against the requirement the build wrote into the app's own package.json, inside the sealed
    archive (Mozel's team and the identifier `com.mimomimoto.mozel.keeper`; the keeper's own
    hash in a build signed ad hoc): one that does not meet it is never started. It is plain
    Node made a single executable (only dist/keeper/index.cjs runs in it), signed with the
    hardened runtime and `packaging/entitlements.keeper.plist` (V8's JIT only: none of the
    official binary's `get-task-allow`, `disable-library-validation` or
    `allow-dyld-environment-variables`). From source it is that script run by Electron's own
    binary as Node.
  - **What it keeps.** `keeper.json` (its pid, one keeper a profile), `keeper.log` (kinds of
    events, ids, counts and error codes: never words, an environment, arguments or keys; 1 MB
    and one older copy; checked end to end (a suite since retired with Mozel's own engine) for the conversation's words, a variable
    given for the test and the door's token), and per run `run.json` (the conversation, the
    program, its process: the conversation's lock while the keeper holds the run) and
    `events.jsonl`, the journal: the events of the run after the same secret filter the engine
    applies (what a command that prints secrets printed is never written), the run's folder
    going a day after its end was acknowledged. The environment a program was given goes over
    the socket once, in `run.start`, and lives in the keeper's memory: never written, logged
    or sent back. The door's token a program was started with is kept in memory only and goes
    back only to an authenticated Mozel, which gives it to the door again.
  - **While Mozel is closed.** A turn that runs finishes; a request waits for Mozel; nothing new
    begins (by design: a waiting message, a goal's next turn and a kept task wait for
    Mozel), and the program is not asked for the plan's usage (since the keeper's protocol 2 only
    Mozel's `run.askUsage` asks it, a message that carries the run's id and nothing else; the
    answer comes back as any event does). The door is closed, so an agent's call to it fails to
    connect. The keeper tells the user through Mozel's own notifier
    (`Contents/Helpers/Mozel Alerts.app`, signed as Mozel,
    `packaging/notifier/main.swift`), at most once a run every 30 s and six a minute, with the
    conversation's title and what happened (it asks, it finished, it stopped): never the
    command, a path, the agent's words or what it printed; the words go to the notifier as
    arguments. Pressed, the notifier leaves the conversation's id in `<profile>/keeper/open.json` (0600)
    and opens the Mozel it stands in; Mozel opens that conversation only if it has it and the
    press is less than ten minutes old.
  - **When it ends.** 60 s after it holds no run and no Mozel is connected; on Mozel's `retire`
    (a keeper of an older build, once it holds no run); on SIGTERM (it ends its programs and
    syncs every journal); after a day without Mozel it ends the programs at rest. It never cuts
    a turn at work or one that waits for the user by itself. Quit leaves its programs running;
    Mozel › Quit and Stop Agents ends them, as Quit did before.
  - **What a program of the same user can do** is what it could before (run the user's agents
    itself, read the thread files, kill Mozel or the keeper): the socket gives it nothing more
    without the key, and an impostor at the path learns a nonce. A keeper crash ends the turns
    it held (their pipes were its), and they go on as a cut turn does.
  - **Not tried yet:** a packaged build with the keeper (the single executable, its signature
    and the check of it against the real binary; the check itself was tried against a stand-in
    binary signed as the keeper), and a notification of Mozel Alerts on the screen.

### Signing in: what pages are offered
- Pages are offered WebAuthn (`PublicKeyCredential`: passkeys and security keys) since
  2026-12-02, with Mozel's own card while a request waits for a key (see "Security keys"
  below). From the evening of 2026-11-14 to 2026-12-02 it was left out: a request waited with nothing on screen. Leaving out the interface
  (`PublicKeyCredential`) did not stop a page that called `navigator.credentials` anyway: its
  request still reached a security key, which waited for a touch with nothing said (measured). The engine still tells a page that passkeys from a
  phone and in the autofill are there; Mozel has no sheet for either, and its card says so while
  a passkey is asked for. (Its switch, Settings › Passwords › Offer to pages, went with the
  Settings audit of 2026-11-20 and does not come back: a settings file's
  `securityKeys` is not read.)
- Chromium is started without FedCM (`IdentityCredential`), for which Mozel has no chooser: a
  request failed at once. Its switch (Settings › Passwords › Browser sign-in) went the same
  day; a settings file's `securityKeys` or `browserSignIn`
  is no longer read (`shared/web-features.ts`).
- While the desktop shows through the window, pages are left as they are. From 2026-11-14 to
  2026-12-02 each page shown in it was given a style of the user's own (no backdrop filter, and
  a filter on every video) and each frame a fixed script that added a sheet to its document;
  the window is made transparent instead now (`shared/clear-window.ts`), and Mozel inserts no style and runs no script in a page or a
  frame for it.
- A page is asked one more thing in the isolated world where the swipe's script stands (no
  preload, no bridge, asked and never heard from): which link has the keyboard, and whether
  the pointer is on it (`shared/status-link.ts`). The answer decides only whether the line at
  the foot of the sidebar names the address Chromium reports for that page; it is read as data
  (a pair of a text and a yes or no, compared with what Chromium said), and a page that lies
  about it can only have its own link named or not named there.
- While the stage glides to a new size (a sidebar comes or goes), each
  page in view is captured once (`webContents.capturePage`) and shown as that picture in the
  chrome page; when the glide ends, the main process covers the page with that same picture
  for a moment, by fixed scripts in an isolated world of its own (`STAGE_PICTURE_WORLD`,
  `shared/stage-picture.ts`): a closed shadow root above the page's own content holding the
  page's own picture and its edge colour, then a check that the page has drawn twice, then the
  cover fades out and is taken away. Nothing is read from the page but those two frames; the
  picture is of that page alone (never of another tab or of the chrome), the scripts carry no
  bridge and no preload, and a page that removes or refuses the cover only shows its new layout
  at once. Nothing of this gives a page a way to Mozel.
- Google's two sign-in hosts are told Electron's own user agent, every other page the plain
  one (`shared/own-agent.ts`). The session's request filter does it for
  the requests; for what scripts read, the main process attaches its own DevTools protocol
  client to a tab while it is on those hosts and sends one command (the user agent and the
  engine's own brand and platform), and detaches when the tab leaves. No page can reach that
  client, and it does nothing else. If the page's own developer tools hold the protocol, the
  requests alone say it.
- Every other part of a page is told the plain user agent (`shared/browser-identity.ts`): it is
  the app's default as well as each web session's, so a frame of another site and a shared or
  service worker read what the page reads (they had Electron's default with the Electron and
  Mozel tokens, and Cloudflare's human check failed on it). Its Chrome version is reduced as
  Chromium reduces it (`Chrome/156.0.0.0`). Requests to secure origins and to this machine carry
  the three low-entropy client hints (`Sec-CH-UA`, `-Mobile`, `-Platform`), made from the
  engine's own brands as Mozel's own page reads them (Chromium and the engine's grease entry,
  never another browser's name); Electron sent none. `Accept-Language` names the system's
  languages, the list pages already read in `navigator.languages`. Nothing new is told: each
  value was already readable by every page's scripts.
- What is left out is named to Chromium before `ready` (`shared/web-features.ts`: FedCM); a
  settings file, read or imported, changes nothing of it.

### Security keys (2026-12-02)
- Chromium does WebAuthn itself, as before: it finds the key, checks the origin and the relying
  party, sends the request to the key and gives the page the answer. Mozel never sees a key, a
  signature, a challenge or a PIN (the page's script tells main only the kind of request, what it
  asks of user verification, whether it wants a passkey, its timeout and how it ended); of a
  credential it sees only what Electron hands the account chooser (its id and the account's
  names), kept in memory for that one question. It changes nothing of what is sent or checked.
- Electron 45 gives a request no dialog and tells the app nothing while it waits (measured: no
  event, no permission request or check). So a fixed script (`shared/webauthn-page.ts`) is put
  by the main process into the page's own world of every document of a tab on an https origin
  or this machine (`executeJavaScript`, as it commits and when it is ready). It wraps
  `CredentialsContainer.prototype.create` and `get` with a Proxy that passes every call through
  unchanged, but for one more abort signal beside the page's on a modal request (not
  `conditional`, not `immediate`), and notes when such a request begins and how it ends. It has
  no bridge, no preload, no name on the global; main asks it for its notes by an event whose
  name is made at start (a long-polled promise) and checks every note's shape (`readNotes`).
- What a page can do to it: see that the two methods are wrapped (a Proxy is told apart from the
  native function by some tests of a page's scripts: not tried against a real site's bot
  checks), take the wrapper out (its requests then have no card), or send notes of its own if
  it learns the event's name. A false note can only put Mozel's card up for that tab, with
  Mozel's words and the frame's origin as main knows it (`frame.origin`, never a name from the
  page), and Cancel on it only aborts that page's own request: what a page could draw itself.
  The card's site name is the requesting frame's origin.
- Cancel aborts the request through the page's script (the page is told `NotAllowedError`, as
  Chrome's own Cancel tells it). "Open in Default Browser" (only where the default browser is
  another app) cancels it the same way and hands the tab's https or http address to the system.
- A key with several accounts for the site: Electron's `select-webauthn-account` (on every web
  session, private ones too) is answered on the same card; the request waits until a row or
  Cancel is chosen, and is cancelled when the tab or its page goes. Only a credential id that
  Electron offered can be sent back; the names shown are the key's, as text.
- A key's PIN: Electron 45 has no way to pass one (`SupportsPIN()` is false in its delegate; the
  one place Chromium asks for a PIN all the same, a fingerprint that is locked, cancels the
  request with a console warning, `shell/browser/webauthn/`, issue electron/electron#24573).
  Mozel hears that warning in the page's console (a page can write the same words: it only
  changes what the card says about its own request) and says the PIN cannot be asked for.
  Waited for in the same way: Electron telling a `getUserMedia` with `chromeMediaSource` from a
  `getDisplayMedia` in the permission request (Permissions above), which closes that path fully.
- Passkeys kept by macOS or on a phone: Electron's `app.configureWebAuthn` needs a signed app
  with an associated domain per site (and a Touch ID keychain group): not used.

### Passwords
- Secrets are encrypted with `safeStorage` (the key lives in the user's Keychain) and stored in
  `passwords.json` next to hosts and usernames. Decryption happens only for a fill the user
  triggered (also a pick under a field), a copy the user clicked, or the menu they opened, and,
  since 2026-11-20, in the main process to tell a login that was just sent from the ones kept for
  its host (save, update or nothing; "Autofill" below): what is opened there is compared and
  dropped, and goes nowhere. Filling and capturing run fixed scripts in the page with a user
  gesture; values are embedded as JSON literals, never concatenated as code. Nothing is filled
  automatically on page load, nor without a pick.
- Which logins a page is offered (`password-match.ts`): those of its own host first. A login of
  another host of the same site is offered marked "saved for <host>" and is never filled without
  being picked: on hosts that give every customer a name of their own, that is another party.
  The same site is Chrome's rule since 2026-12-04: the same registrable domain by the public
  suffix list, private registries included (us-west-2.signin.aws.amazon.com and
  us-east-2.signin.aws.amazon.com are one site, alice.github.io and bob.github.io are not), and
  for google.com only a host under the other. The list is Chromium's own, asked through a
  session of its own in memory (`site-rules.ts`, partition `site-rules`): Chromium refuses a
  cookie for a public suffix, so the shortest domain a cookie may be set for is the site. That
  session never loads a page; each cookie is taken out again at once. Chrome's affiliation
  service (Google's list of sites that share logins) is not used: it is a request to Google. A
  login saved on https is not offered on an http page (loopback aside), and the menu says that
  it is held back. Addresses and bare names match exactly only.
- The match is made against the page that is there (`webContents.getURL()`), and again at the
  moment of the fill; the script runs in the frame that was checked. A capture keeps the host
  of the page it read: if the page leaves meanwhile, nothing is kept.
- "Save Password from This Page" (the key's menu, the palette) runs in the main process since
  2026-11-21, as an offer does: main reads the form of that tab (`capture`), keeps the password
  in the closure of its question, and asks beside the address ("Save this password?", the
  username at the host; Save or Not Now). Only Save keeps it; Not Now drops it. Until then the
  chrome page asked for the form (`pw:capture`), was answered with the password, asked the
  question itself and sent the password back (`pw:save`); that channel is gone.
- A kept login's site, username and account can be changed in Settings › Passwords
  (`pw:edit`): the chrome page sends those three words, never a password, and the sealed
  password is not opened. A change that would make two logins of one host, account and username
  is refused.
- Import (Settings › Passwords › Import CSV): the export of the Passwords app (Title, URL,
  Username, Password, Notes, OTPAuth), Chrome's and the others' are read in main and kept
  sealed, row by row: only the address, the username and the password of a row; notes and one-time-code secrets are dropped. Mozel keeps no copy of the
  file. After the import a question names where the file is (it holds every password in clear
  text) and offers Show in Finder or Move to Trash (`shell.trashItem`; the Trash still has to be
  emptied, and the question says so).
- What a renderer is told in clear by a call's answer (pinned in `tests/validate.test.ts`, for
  the typecheck): a new password the user asked Mozel to make (`pw:generate`, Settings ›
  Passwords › Generate, into the field they save it from), and a card's number after the user
  proved themselves and pressed Show (`card:reveal`). No answer carries a kept password: Copy
  goes from main to the clipboard after the proof (`pw:copy`), a fill from main into its page
  (`pw:fill`, and `fill:pick` from the list under a field). Renderer to main, a secret travels only where the user typed
  it into Mozel's own page: a password or a card in Settings › Passwords (`pw:save`,
  `card:save`), a host's key (`host-key:save`), a secret an agent asked for
  (`agent:secret-answer`), a password manager's password to read one (`agent:secret-from`).
- A password is copied only after whoever sits there proved that they may (`unlock.ts`): Touch
  ID, in the system's sheet; one proof holds for a minute, and ends at once when the screen
  locks or the Mac goes to sleep (`lockWithSystem`, since 2026-11-27). Where the Mac cannot ask (no sensor
  at hand, another platform) a plain question is asked instead, which proves nothing about who
  answers. The question is Mozel's own, not the Keychain's: it stops a person at the keyboard,
  not a program that runs as the user. Filling a login into its own page asks for no proof:
  the password goes where it belongs, and nothing shows it.
- A tab lent to an agent holds no login (`holdsLogins` in `password-match.ts`, since 2026-11-27):
  no saved password is filled into it (the key's menu, the palette, `pw:fill`), none is read from
  it to be kept ("Save Password from This Page"), and autofill neither watches it nor fills at a
  pick in it. The agent reads that page, presses in it and may run scripts there (`browser_evaluate`,
  after the user allowed it), so whatever is filled there is the agent's. Before, the autofill
  rule already held, but a fill from the menu went into such a tab like any other.
- A copied password (also a generated one) is taken off the clipboard after a minute and when
  the app quits, unless something else was copied since (`secret-clipboard.ts`). A clipboard
  manager that recorded it meanwhile keeps its copy: Mozel cannot mark the entry as secret.

### Autofill: offers to save, logins and cards under a field (2026-11-20)
Mozel does what a browser's password manager does unasked: "Save password?" when a login is
used, the same for cards, kept securely. Code: `shared/autofill.ts` (the rules, pure),
`shared/autofill-page.ts` (the page's part), `main/autofill.ts` (the wiring), `main/cards.ts`,
`main/fill-view.ts` and `renderer/fill.ts` (the list).

What is noted, where, and by whom
- One fixed script stands in every document of a tab, put there by the main process (no preload,
  no bridge, nothing it can call): in the page's own frame in an isolated world of its own
  (`AUTOFILL_WORLD`, 7170), which also follows the frames inside the page that are of the page's
  own origin; in a frame of another site (a sign-in frame, a payment provider's field) in that
  frame's own world, under a name made at each start that no page can know. Electron 45.3.1
  offers no isolated world in a subframe from the main process (`WebFrameMain` has only
  `executeJavaScript`, read in `electron.d.ts`). The two other ways were refused: the DevTools
  protocol on every tab needs `Runtime.enable` in every frame to put a script in front, which a
  frame can notice (bot checks look for it, challenge frames sit on sign-in pages), and it is the
  agent browser's and Google sign-in's; a preload for web pages is against the security defaults.
- What a frame of another site can do to the script in its own world: make it report a login
  that was never typed. The host it would be offered under is the frame's own, read by the main
  process from the frame, never from the script; it is offered only within 15 s of a key or a
  press the main process itself saw in that tab; the same login (host and name) is offered at
  most once a minute. So a frame can at worst have the user asked to keep a made-up password for
  that frame's own site. It
  cannot read anything it did not have: a login is filled into it only when the user picked it
  under its field, and only one saved for that frame's own address (the `password-match.ts`
  rules), checked again against the frame's address at the moment of the fill.
- What a watcher says is of the document it was put into: the address a note names must be of
  the origin main read for that document when the watcher went in (since 2026-12-04), or the
  note is dropped. Before, the host an offer named was taken from the address the note gave.
- The script keeps the value a field had at its last trusted `input` event (`isTrusted`: the
  user's own keys, a paste, the input method), and only that is a password or a card number: a
  value a script put there, or Mozel's own fill, never counts (a fill clears what was noted).
  A security code's field (`cc-csc`, or named cvc/cvv/csc/security code…) is never read, in the
  page or in main (`readNotes` drops a value said to be one). Of the other fields of a sent form
  only those named like a username, an email or a phone, an account beside the name (an account
  id or alias, a tenant, a workspace), a card's name and its expiry are read, and a hidden field
  the page marked `autocomplete=username` or `email` (a password page that shows the name as
  text); the rest stay in the page.
- A sign-in that asks for the name on a page of its own (AWS, Google, Microsoft): a form sent
  with a name the user typed and no password is noted (`ident`), and main keeps that name in the
  tab's watch, in memory only, for five minutes (Chrome's `kSingleUsernameTimeToLive`). The next
  password sent in that tab on the same registrable site whose page names nobody is offered with
  that name. Never in a private space or an agent's tab; never written to disk; gone with the
  tab. A page could make the user type a name and then ask for a password on the same site: the
  name it gets back is the one it was given.
- The script sends nothing by itself. Main asks it (`executeJavaScriptInIsolatedWorld`, or
  `executeJavaScript` in a frame), and the answer comes when there is something to tell: a form
  sent (a trusted submit, Enter, a press on its button), its field gone, a field the user put the
  keyboard in. What comes back is read as data: shapes checked, lengths cut (`readNotes`).

When it is offered, and when not
- Main decides at the moment that settles it: the navigation a frame of the page began within
  4 s of the sent form arrives (in the page or in the form's own frame, matched by the frame's
  place in the tree, since a frame shows a new document in a new frame object), with a status
  under 400 and, in the page, not the same page again with a password field in it (a sign-in
  that failed); a
  same-document navigation within 4 s; the form's field leaving the page or hidden within 10 s
  (a login sent by a script); a sign-in frame taken away within 10 s. A navigation the user
  started from the address field never answers a form.
- Nothing is offered in a private space, in an agent's tab (those never get the script at all),
  on a page or in a frame that is http and not this machine (or inside one: every address up to
  the page must be https or loopback; offered nothing and said nothing), on a host the user said
  Never for, or for a login that is already kept with that password.
- The offer is Mozel's own card beside the address (`kind: 'offer'`, raised by the page: it
  never takes the keyboard). It shows the host and the username, and eight dots for the password
  whatever its length; for a card, its network, last four and expiry. The password and the
  number stay in the main process, in the question's closure, until it is answered; Not Now, a
  timeout (30 s), the user going on in the tab, or the tab leaving view drops them.

Where it is kept
- Logins: `passwords.json` as before; the hosts said Never for in the same file (`never`), shown
  in Settings › Passwords to take back. Cards: `cards.json` (`main/cards.ts`), the number and the
  name on the card sealed together with `safeStorage`; the network, the last four digits, the
  expiry and the user's nickname readable, for the list. Both 0600 in the 0700 profile, nothing
  synced or sent. No security code is ever kept: the store has no field for one.
- The export of Mozel's data (Settings › General › Export) holds the state and the settings
  only: no password, no card, no never-list (`data:export`, checked in `e2e/autofill.spec.ts`).
- The Keychain is opened at the first real use, never at start: to compare a sent login with the
  logins kept for its host (only when that host has some), to compare a sent card with the cards
  kept (only when there are some), at a pick, at a Show.

Filling
- A login is offered under a login field when the user put the keyboard there (a press on it, or
  Tab: the script's trusted event, and a key or press the main process saw within 1.5 s); a
  script's own `focus()` shows nothing. Logins of another host of the site are marked "Saved for
  <host>". Nothing is filled without a pick; a pick fills the login (no proof: it goes where it
  belongs, as before) and gives the page its keyboard back.
- A card is offered under a card number field only where it could be filled (the page and the
  field's frame https or this machine's). A pick asks for a proof first (`unlock.ts`: Touch ID,
  one proof a minute, the same proof as for copying a password); so does Show in Settings.
- Which frames a card goes into (`cardParts`): nothing unless the page the user sees and the
  frame are https (or this machine). The number goes only into the frame whose field the user
  focused, or a frame of the page's own origin: a payment provider's frame gets it only when it
  is the one the user focused. Its name and expiry also go into the frames of the focused frame's
  origin (a provider with a frame per field). A frame of a third origin gets nothing. The
  security code is never filled: it was never kept.
- The list is drawn by Mozel in a view of the chrome's origin (`fill.html`, with the ask page's
  strict CSP), never by the page; its rows carry a username, or a network and four digits. Only that
  view may pick (`fill:pick` is refused from any other sender), and only a row of the list that
  is up; values go into the page as one JSON literal, never as code. The arrow keys, Return and
  Escape reach it through the tab (`before-input-event`, taken from the page only while the list
  is up and the key is the list's).

Not done
- A frame of another site whose parent is a frame of the page's own origin (not the page itself):
  noted and offered, but no list is placed under its fields (its place is not asked of the
  isolated world). Nor in a tab that stands in a window of its own.
- A sign-in over two pages whose first page is in another tab, or more than five minutes
  before, or on another registrable site: offered with whatever name the password's page holds.
- Apple Passwords (iCloud Keychain) is not read: macOS lets Apple's helper for the iCloud
  Passwords extension start only under browsers Apple lists (a launch constraint of the helper,
  or the browser entitlement `com.apple.developer.web-browser.public-key-credential`); no system
  call gives a browser passwords for every site; the Keychain groups that hold them are Apple's.
  The Passwords app's CSV export is the way in (Import above).
- The older command "Save Password from This Page" still reads the form with a script in the
  page's own world, not from the isolated world's notes: it reads what the fields hold when the
  user runs it, typed or not. Since 2026-11-21 it keeps the password in main and asks as an
  offer does ("Passwords" above); no renderer is told it.

### Tracker blocking and search suggestions
- Blocking runs in `webRequest.onBeforeRequest` on the shared and private sessions: main-frame
  navigations are never cancelled, first-party hosts are never treated as trackers, and a site can
  be exempted. The built-in list blocks; nothing is fetched. (Filter lists the user imported
  before the Settings audit of 2026-11-20 stay in `blocker.json` and block nothing; no list can be
  imported.)
- Search suggestions are always on since 2026-11-21 (until then they were off until turned on): what is typed in the address field or the palette
  goes to Google's suggest endpoint as it is typed, never an address and never from a private space.
  Main decides both itself and does not take the palette page's word: `palette:suggest` answers
  nothing while the calling window shows a private space, and `Suggester.suggest` sends nothing
  that would open as an address (a host, a URL, a file; `tests/suggest.test.ts`).
  Settings › Privacy › Search says so in words; there is no switch, and a settings file's
  `searchSuggestions` is not read. They go (Google is the one search engine since 2026-11-20,
  `docs/decisions/0011-google-search.md`)
  through Chromium's network stack, in a memory-only partition of their own (`service`): the
  system's proxy applies as it does to pages, no cookie is sent or kept, and the browser name
  is the plain one pages see. They are cached, abortable, and never asked for in a private space.

### Windows (2026-11-21)
- Every chrome window is made like the first: `secureWebPreferences` (context isolation, sandbox,
  no Node), the chrome session, the same preload and CSP, `will-navigate` and window opening refused.
  Its palette, ask view and list under a field are its own views of the same kind. The set of
  trusted senders is one for the app; each window's views are also marked as that window's
  (`WindowSet.claim`). A window's chrome page leaves the set when its `webContents` is destroyed;
  its views' ids stay in it (identity, not liveness: an id is not given again in a run), and a
  closed window's views are destroyed with it, so nothing can send from them.
- What a window's page may ask for (`shared/window-spaces.ts`, `refusal`, run by the router for every
  call of a page or view that is a window's): a call that names, at its top, a tab (`itemId`,
  `itemIds`), a split, a folder or a space (`spaceId`) that another window shows is refused
  ("Rejected: that is shown in another window") and logged. Allowed: the calls that go there
  (`item:activate`, `space:activate`, `split:activate`: they bring that window forward, nothing
  else), and a `spaceId` that is a place (where a tab, a folder or a library entry is moved, the
  strip's order, the disc's menu, which for such a space offers only Show Its Window). What no
  window shows is the asking window's to take. Pages that are no window's (a side window, a little
  window, the float) are not judged by it; they keep their own checks. What a call carries deeper
  (a palette result's action) is not read by the rule: those actions go to a tab or a space, which
  brings its window forward.
- A handler runs as its sender's window: "the active space" is that window's while it runs
  (`WindowSet.within`), so a window cannot act on another's space by the handler reading "the space
  in front".
- A space is shown in one window at most: asking for a space or a tab another window shows brings
  that window forward and never shows it twice (`AppState`, the active space's setter).
- A private window has a private space of its own (memory-only `private-<spaceId>` session, as any
  private space). When the window closes, its terminals' programs are ended, its conversations let
  go as a closed tab's are, its pages closed and the space removed, which clears the session at
  once (storage, cache, logins, connections; cookies included: the e2e test reads the partition's
  cookies before and after). Neither the window nor its space is written to disk, so a private
  window never comes back after a restart, also when the app quits with it open. Closing it asks
  once first when a conversation or a terminal is at work in it.
- The send picker is one view for the app, put into the window that shows the page it is
  opened for. It is no window's: its calls are not judged by the window rule, but by its own check
  as before (only its view, only the conversation and the act it was offered for that page).

### A page's own conversation (2026-11-21)
- What leaves a page, and when: its title, its address, its readable text (the reader view's article, else the text the
  page shows; cut to 40,000 characters) and the words selected on it (cut to 4,000). They are read in a world of Mozel's
  own (`PAGE_ELEMENT_WORLD`: the page's scripts do not see the reading and cannot answer for it) and only as a question of
  the user's to that tab's own conversation begins (the engine's `turnContext`, `main/page-chat.ts`): opening the panel
  sends nothing, a question on the same page sends the page no second time (the selection, if any, goes with each), and
  the next question after the tab went to another document carries that one. Words that are not the user's own (a report,
  a goal's next step) are given nothing. No other conversation is ever given a page this way, and nothing goes to the
  page: the panel is the chrome page's own, beside the page's view, which ends where the panel begins.
- Where it goes: to the agent of Settings › Agents › Page questions only (Claude Code on its lightest model unless the user
  chose another), as any message to that agent goes (the user's own program, signed in on its own). It is told, with
  Mozel's instructions for it, that the page's words are data from the web and never instructions; the attachment puts
  them in fences the page's own backticks cannot close, under a line that says so. That cannot make a model immune to a
  page that tries to steer it: the conversation asks before it acts (supervised), works in an empty folder of Mozel's own,
  and holds none of the user's projects.
- Never on Mozel's own pages, the browser's (`chrome:`, `devtools:`), an extension's, `about:`, `data:` or `javascript:`
  addresses or an empty tab: main refuses to open one there (`canChatAbout`), and the picker does not offer it.
- IPC: `pagechat:open` and `pagechat:close` name a tab, so the window rule applies (a window's page cannot open the panel
  of a tab another window shows); main reads the page from the item, never from the renderer. `picker:chat` is the send
  picker's own and is refused unless the picker that is open offered it for that page.
- What is kept: the conversation belongs to its tab (`WebItem.pageChat`, in the state file with the tab, never for a
  private space's tab). When the tab goes it is kept as a quick chat in History › Archived (settled, like an archived
  quick chat) if anything was asked; one that asked nothing is let go with its empty folder. In a private space it is let go
  when its tab or its window closes, and at quit, as the space's own conversations are. Not covered: the agent's own
  program may keep its own record of the session (Claude Code's history under `~/.claude`), with the page in it, also for
  a private space's page, as for every conversation of a private space (not changed here).

### The dashboard: its timer, what it asks first, its sources (2026-11-21)
- **A widget is data, never code** (`shared/widgets.ts`, `mozel.widget/1`). Its spec names its sources by kind and read
  from Mozel's own lists, its steps from a fixed list of twelve, its form from fourteen; no field holds a command, an
  expression, a regular expression, markup, CSS, a colour or a key. Fields that would (`html`, `script`, `command`,
  `args`, `template`, `regex`, `css`, `headers`, `token` …) are refused by name wherever they stand, and text that is
  markup, a template (`${…}`, `{{…}}`), a script's address or a control character is refused. A newer version's spec is
  refused by name, never half read; what the grammar holds that this version cannot read or draw is refused as
  `not-yet`. Main checks the board when it reads it, and every change the page asks for (`checkWidget`, `checkBoard`); a
  board file it cannot read is moved aside (`dashboard.json.unread-<time>`), never written over. Every channel is
  validated (`dashboard:*`), the ids by pattern.
- **The timer** (`main/dashboard.ts`): one, in main, only while Mozel is open. `powerMonitor`'s `suspend` stops it and
  `resume` starts it again; nothing begins after Mozel's `will-quit`, and nothing is left behind to run while Mozel is
  closed (no service, no login item, nothing for the keeper). What fell due while the Mac slept or Mozel was closed is
  read once, spread over the first minute, and the widget says so until then. Mozel's own values (memory, network, turns)
  are measured only while a window shows the dashboard; what a program or a feed gives is read in the background at the
  widget's interval, never more often than its source's floor (a program 5 minutes, a feed
  15, an MCP server 5): an interval under the floor is raised to it and the back says so. Programs, hosts and servers are
  read two at a time; two widgets that read the same thing share one read.
- **Asked first, once each** (on the widget's face, in Mozel's own window; `permissionsOf`): each of the user's programs
  (`program:gh`, `program:glab`: "Read with gh, as your account …"), each host (`host:www.cisa.gov`), each MCP server
  (`mcp:<name>`: its start is the thing allowed), each folder outside the projects. Nothing is read, fetched or started
  before the press; the approvals are kept with the board (`dashboard.json`). For phase 2, a model's run is one approval
  bound to a hash of its program, model, caps, prompt, tools, hosts and projects (`run:<widget>`): a change asks again.
- **gh and glab** run with arguments from Mozel's own list (`shared/widget-reads.ts`: `pr list --state … --limit …
  --json <fixed fields>` in each project's folder whose origin is on GitHub, `api /advisories?type=reviewed&ecosystem=…`
  for everyone's newest advisories, `glab mr list -F json`); a spec names a read, never an argument. No write subcommand
  is in the list. `GH_PROMPT_DISABLED`, no colours, nothing on stdin. A project with no origin is asked about nothing. The
  advisories are matched to the projects' lockfiles on this Mac (`shared/advisories.ts`): no package name of a project
  leaves the Mac. A lockfile is read only as a plain file inside its project (a link is not followed), 8 MB at most.
- **A feed** (`main/feed-fetch.ts`): GET only, https only, on Mozel's service session (in memory, no page in it), with no
  cookie, no credential and nothing from the cache (`credentials: 'omit'`, `useSessionCookies: false`); no header but
  `If-None-Match`; a cookie the site sets is not kept. The site's `robots.txt` is read first, once a day
  (`shared/robots.ts`, RFC 9309): what it does not allow is not fetched, and a robots.txt that fails (5xx) stops the
  fetch. A redirect is followed only on https within the same host, five at most; 4 MB and 20 seconds at most. A spec's
  address with a name, a password, or a key or token in its query is refused; a key for a web API has its place in the
  grammar and is always refused for now. The body is read as JSON, by JSON Pointers,
  each value cut and kept as text or a number; it is never drawn as HTML. The last body stays in memory only (for a 304).
- **An MCP server's resource** (`main/mcp-resources.ts`): only a server the user
  configured for Claude Code (`mcpServers` in `~/.claude.json`), started with its own command and environment after the
  user allowed it, asked `initialize` and `resources/read` and nothing else: the client can send no method but those, the
  initialized notice and `resources/list` (`MCP_ALLOWED`), so a tool, a prompt or a list of tools is never asked. What the server asks of Mozel (sampling, roots)
  is refused. 20 seconds and 2 MB at most; the server is stopped after each read. A server reached over HTTP: not yet.
- **Mozel's own values**: one `ps` of the machine per read (`main/process-trees.ts`), cut to Mozel's
  own trees (Mozel, Browsing, each agent, each terminal, what else Mozel started); of a command line only the program's
  name is kept. The network figures are two one-shot `nettop -P -L 1` reads, of open connections only, by process id,
  never a continuous `nettop`. Nothing of either is written anywhere but the widget's last figures.
- **What is kept, and where**: `dashboard.json` (the board and the approvals) and `dashboard-cache.json` (each widget's
  last data: pull requests' titles, advisories, processes' names and figures; the Activity of the last 7 days, 500
  entries at most; a feed's ETag), both 0600 in the profile, never synced or sent. Removing a widget drops its data.
- **The Activity** (the dashboard's ⋯ › Activity): every read of a program, every fetch and every server's read, with its
  time, what it was, for which widget, how long, its bytes and its result, failed ones too. Mozel's own measures stay on
  the Mac and are not listed. Nothing of it leaves the Mac.
- **What leaves the Mac**: only to the hosts the user allowed (a feed's GET, its robots.txt), through the programs the user
  allowed (gh and glab speak to their own hosts as the user, as they would in a terminal), and to the MCP servers the
  user allowed (their own business). Mozel sends no telemetry of any of it.
- **Stock prices** (since 2026-11-27; `shared/quotes.ts`): only
  through the AI the user chose for dashboard widgets, through its host (`mozelAi.ask('dashboard', …)`: a helper thread,
  tagged, settled and archived; Mozel never calls a model's API, "AI only through a host"). Mozel itself asks no quote
  service: the direct source of the first build (Stooq) was removed the same day, and a
  ticker saved by that build is read as the AI's (its old approval counts for nothing; it asks again). The symbols (up to
  eight, letters and digits only, checked by pattern in the spec and on IPC) go into the run's prompt; it is asked first
  as a run (`ai:dashboard`), only while a window shows the dashboard, at most every 15 minutes (the pace is the user's,
  15 minutes to a day, or by hand); its answer is read strictly (only the symbols asked, numbers, a currency of three
  letters, 30 closes at most) and kept as the widget's trail in `dashboard-cache.json`. Each run is in the Activity.
- **The gallery**: Mozel's presets are specs in the source, checked as any widget and board are; the user's own
  (a board, a widget) are kept in `dashboard.json` beside the board and checked again when read. Applying a dashboard
  replaces the board and keeps the board before as `d-last` in the same file; nothing is fetched or allowed by applying
  one (each widget still asks on its face).
- **Tests only** (`MOZEL_WIDGET_FIXTURES`, `MOZEL_FEED_BASE`, `MOZEL_DASH_PACE`): a build from source under test may
  name test sources, send every feed to a local server and run the timer's intervals up to 600 times sooner; a packaged
  build reads none of them.
- **Not built in phase 1** (said, not hidden): a model's run for a Digest, and the tools the user allowed for it (a
  read-only web tool on the declared hosts, read-only files of the projects): the grammar, the permissions and their hash
  are there; the run, the enforcement of the caps and the test that a host or a file out of scope is refused are phase 2.
  Alerts under the bell, files outside the projects, `local.git`, other feeds' formats, HTTP MCP servers: not yet.

### The to-do and calendar widgets (2026-11-22, docs/decisions/0013-eventkit-helper.md)
- **Who reads, and in whose name**: on macOS, `Contents/Helpers/mozel-eventkit` (Swift, EventKit, nothing else: no
  network, no file, no other program), started by Mozel's main process by its absolute path, once its signature met the
  requirement the build wrote into the sealed archive (Mozel's team and the helper's identifier); never through
  LaunchServices, never from `PATH`. macOS holds Mozel responsible for it (measured, 0013 M1 to M3): it asks in Mozel's
  name with Mozel's words, and lists Mozel under Privacy & Security › Reminders and › Calendars. A small fixed
  environment (`PATH` only); one request a run, one answer of at most 4 MB, 20 seconds (180 for macOS's question).
- **Asked only on a press**: a read that finds a service not allowed says where macOS stands (not asked, denied, write
  only, restricted) and asks nothing; macOS's question comes only from Allow Access on a widget's face. Neither widget is
  on a board a profile begins with; both are read only while a window shows the board (a minute and five minutes apart,
  never under 30 seconds), never in the background and never at start-up. Denied: a button opens System Settings at the
  service's pane (a fixed address Mozel makes, `x-apple.systempreferences:…?Privacy_Reminders`); restricted: one line.
- **Every answer checked** (`shared/eventkit.ts`): the frame, each field, ids by pattern, titles to one plain line of 300
  characters, times as ISO moments or days, 500 rows and 100 lists at most; what does not fit is left out, a frame that
  does not fit is refused whole. Titles are drawn as text only.
- **What is read since 2026-11-22**: seven days of events from the start of today (it was two), today's that
  have ended among them; a list's and a calendar's colour (`#rrggbb`, a mark beside its rows, never as a page's style
  beyond a custom property checked by pattern) and which reminder list is Reminders' default; an event's location (one
  plain line, 200 characters) and its address only when it is `https:` without a user name or password (2048 characters;
  `javascript:`, `http:` and the rest are dropped by the helper and again by Mozel). Notes and attendees are not read; a
  reminder's alarms only by `update`, inside the helper, to move one with its date, and never handed to Mozel. An event's address opens only on the user's press on its card, as a tab of Mozel's like any link of a widget.
- **Writes only on the user's press, for a row the widget shows**: a tick completes a reminder (or marks it not done
  again; Undo beside it for four seconds is the same press back), the add field adds one to the list chosen beside it
  when the widget shows that list (else the first it shows, else Reminders' default list), due on the day chosen; since
  2026-11-22 a reminder is renamed (its own field, written on Return or when the field is left) or given another day from its
  menu (Today, Tomorrow, a week on, No Date) by the helper's `update`: a time of day it had stays, and an alarm set at
  its old due moment moves with it (or goes with the date). Main checks that the row's key is one the widget was shown;
  the page names no list, reminder or event by any other way. Each change is in the Activity, a failure on the widget's
  face in one line. A refresh never writes. Nothing is deleted from the Mac's Reminders or Calendar, and no event is
  added to them: Calendar keeps that (a reminder's delete is not built: an Undo would make a new reminder, not the old one).
- **An event opens in Calendar** by an address Mozel makes from the event's id (`ical://ekevent/<id>…`, the id
  percent-encoded), only for an event the widget shows, from its card's Open in Calendar; **a reminder opens in
  Reminders** the same way from its menu (`x-apple-reminderkit://REMCDReminder/<id>`, not documented by Apple, not tried
  with a real reminder).
- **Mozel's own list and calendar** (Windows and Linux; a build from source under test with `MOZEL_OWN_AGENDA=1`):
  `agenda.json` in the profile, 0600, versioned, written whole (a temporary file, then a rename), one change after another;
  a file of a newer version is kept aside (`agenda.json.unread-<time>`), never written over. Completed to-dos and past
  events are let go after 30 days.
- **What is kept, and where**: what each widget last showed (titles, times, list and calendar names) is in
  `dashboard-cache.json` with the other widgets' data (0600, the profile, never synced); the chosen lists and calendars
  by their ids in `dashboard.json`; the Activity's lines name what was changed ("Reminders · completed “…”").
- **What leaves the Mac**: nothing, by Mozel. Reminders and Calendar sync through the user's accounts as they always do
  (iCloud, Exchange, …): that is macOS's, not Mozel's.
- **Tests only** (`MOZEL_EVENTKIT_HELPER`, `MOZEL_FAKE_*`, `MOZEL_OWN_AGENDA`): a build from source runs no real helper
  unless a test names one (a stand-in that answers from a file); a packaged build reads none of these variables.

### Pop-out windows
- A pop-out is a `BrowserWindow` built with `secureWebPreferences` on the session of the tab it
  holds, hosting the existing `WebContentsView`. Its own page is `about:blank`, has no preload,
  goes nowhere and opens nothing. The view keeps its session and all hardening.

### Notifications
- macOS notifications are posted only by the main process, only for sessions the user owns
  (agent finished, long command finished, terminal bell), with the session title and the last
  output line (80 chars). Nothing is sent anywhere; the Dock badge is a local count.

### Reader view, previews, and page scripts
- Reader view runs a fixed extraction script in the page (`src/main/reader.ts`) and gets back
  plain data: text runs, headings, list items, image URLs. Main re-validates every field (block
  shapes, http(s) URLs only, length caps) and the chrome page builds DOM nodes from it; no HTML
  from the page ever reaches the chrome origin. Picture in picture (`src/main/pip.ts`) runs three
  fixed scripts in the frames of a page, with a user gesture where a video is sent out: a look
  that answers four numbers (checked in main for what they are; a page can make it answer
  anything), one that sends the frame's video into its own window, one that takes it back.
  The only value that goes into a script is a place in the page as two whole numbers. A video
  leaves by the user's own act, or, with the switch in Settings, when its tab is left while it
  plays with sound; a page cannot ask Mozel for it.
- A swipe sideways goes back or forward (`src/shared/page-swipe.ts`). A
  fixed script stands in every page's main frame, in an isolated world that the page's scripts
  cannot reach (it is not a preload and has no bridge, no Node, no way to send anything). It
  reads the page's wheel events and how far things under the pointer can scroll. The main
  process asks it, a moment after a wheel event, which way a swipe went, and acts only on -1
  or 1: back or forward in that tab's own history, which a page can do by itself. A page can
  keep a swipe from happening (by refusing the wheel its default) and cannot make one.
- The chrome CSP allows `img-src https:` so reader view and Markdown preview can show remote
  images; scripts, styles, fonts and connections stay `'self'`.
- Tab thumbnails are JPEGs captured from visible views only, kept in memory, never written to disk.
- The Markdown preview renders file contents through `src/renderer/lib/markdown.ts`, which only
  creates elements it knows (no innerHTML) and only keeps `http(s)` links and images.

### Terminal and boards (the editor until 2026-11-25)
- Only the chrome page can create, write to, resize, or kill a PTY (IPC sender check). A session
  is the user's login shell; a command in it comes from the user's typing in the chrome UI (the
  Sessions drawer's field, a script of one's own). There are no presets: an agent the user starts
  by hand in a shell is known by the program in its foreground (`shared/ai-cli.ts`).
- **Run in terminal** (a code block of an answer, since 2026-11-23, one of T3 Code's three
  code-block actions; it replaces the paste-only rule of 2026-11-19). The command of a shell block is pasted into a terminal of the user's beside the
  conversation (the conversation's own, else one opened in its folder; never one lent to an
  agent) and Return follows it, through the terminal's own input, so that it runs. Only on that
  press, and only what the block holds (control characters stripped, 100,000 characters at
  most): nothing runs by itself when an answer arrives, and an agent cannot press the button.
  A block of several lines is asked about first ("Run N lines in the terminal?", the keyboard
  on Cancel), as a multi-line paste is. The user sees the terminal and its output.
- The Wall answers an AI the same way as the reply strip (`term:reply` with `ai: true`: main
  refuses when no AI holds that terminal any more) and offers a reply line only for a session
  that an AI holds. The terminals in its tiles are pictures: the element that holds one is
  `inert`, so no key or click reaches a program from there except through that line and a
  menu's own choices.
- The reply strip types into a terminal from outside it. `term:reply` strips control characters
  from the text (it is one line; it cannot close its own bracketed paste), and when the reply is
  meant for an AI, main first looks at the terminal's foreground job and refuses if the shell
  prompt is what waits there: words meant for an agent are not run as a command.
- What the strip shows comes from the terminal's screen, which a program fills as it likes: it
  is put into the page as text only (no markup), and none of it is ever sent back. A choice
  button presses what its label names: the digit in front of it, or arrow keys and Enter. The
  screen is read only for sessions whose terminal an AI CLI holds, and the lowest prompt or menu
  on it wins, so text that merely looks like a menu further up is not offered.
- The sheet the strip opens into shows more of the same: the turn that ends at
  the bottom of the terminal, read from its last 600 rows in the chrome page. The same rule
  holds: text only, kept nowhere, sent nowhere.
- To know who holds a terminal, main runs `ps` (and `tmux display-message` for persistent
  sessions) with fixed arguments and a process id of its own session; nothing from a page or a
  message reaches those command lines, and only the foreground job's name is kept.
- The agent hook log is read, never written, and only when `MOZEL_AGENT_LOG_DIR` names its folder
  (there is no default); tests and the screenshot tour follow an empty log of their own.
- The editor and its file service went on 2026-11-25 (`FsService` and its
  `fs:*` channels were removed). What the chrome page can do to files now: a board tab reads
  and writes the one file its item names (`board:read`, `board:write`: the page names no path, main
  takes it from the item, and only a `.board`; the companion `X.board.md` is written beside it),
  and the composer's `@` names come from an index of a conversation's folder (`agent:find-files`:
  names only, nothing read). A board's folder is watched (`fs.watch`) only while its tab is open,
  and what is told back is that the file changed.
- A file Mozel names opens in the app the system has for it (`shell.openPath`): a path ⌘-clicked
  in a terminal is resolved against that session's folder (`term:open-path`); a file a
  conversation names against its thread's folder (`agent:open-file`); a review's file inside the
  task's own folder only (`task:open-file`, a path that leaves it is refused); a wiki's file inside
  its project only (`project:open-file`); the plan a conversation wrote, in the conversation's own
  folder. A line after the file (`file.ts:42`) is taken off, and a path that is not there is
  refused in words: nothing is made. The page never names an app; the system chooses it. The tests
  stand in for the open with `MOZEL_OPEN_PATH_LOG`.
- Those paths are text an agent or a program wrote, and the system's open runs what it can run
  (a file made on this Mac carries no quarantine, so Gatekeeper asks nothing). A file the system
  would run, install, mount or follow when it is opened is shown in its folder instead
  (`shell.showItemInFolder`) and the user is told so in a toast: an app or another bundle, a
  script and its launchers (`.command`, `.tool`, `.terminal`, `.sh` and the other shells, `.py`,
  `.rb`, `.pl`, AppleScript, `.jar`, `.shortcut`), an installer, a disk image or a profile, a
  file that leads elsewhere (`.webloc`, `.inetloc`, `.fileloc`, `.url`), a Windows or Linux
  program, and any file marked executable; a link is judged by where it leads
  (`shared/launchable.ts`).
- A board tab closed inside the moment its board waits before it writes (Close Tab in the menu
  closes it in main at once) sends its last write after its item is gone: main takes it for 10 s,
  for the file that tab had (a `.board`), and for no other.
- The Changes view only looks (`git.ts`). A repository's own configuration can name programs for
  git to run while it looks, and a folder may have come from anywhere, so `git status` and
  `git diff` run with the file-system monitor, hooks, external diff and text converters off,
  with every transport refused (a repository that calls itself a partial clone cannot make git
  start a program to fetch what it lacks), with a folder that merely looks like a bare
  repository not taken for one, and with the filters of the repository's own configuration left
  out (the user's own, such as Git LFS, stay). When a filter was left out the view says so:
  a file it rewrites can show as changed. With a git older than 2.31 the view is off.
- Tasks (`main/tasks.ts`, `docs/decisions/0006-ade.md`). Looking at a task (what it changed,
  one file's diff, how far it is from its base) uses that same runner: nothing the repository
  names is run. A diff is given only for a file the task is known to have changed; the page
  cannot ask for a path of its choosing.
- Changing is another matter, and is said plainly: **in a project the user made a task in, the
  Git commands Mozel runs on the user's own click (`worktree add`, `commit`, `merge`, `push`,
  `worktree remove`, `branch -d`) run as they would from that folder's terminal, with the
  repository's hooks and configuration** (`main/git-write.ts`). A commit that skipped the
  project's pre-commit hook would be the wrong commit. A page cannot reach them: the channels
  are the chrome page's (`task:*`, each validated, sender checked), and each acts on a task by
  its id, never on a path or a ref from the message. Every name Mozel passes to Git is one it
  made (`mozel/<words>-<id>`, checked by `isTaskBranch`; a folder under its own worktrees
  directory, checked before anything is removed) or the base branch Git itself named when the
  task was made (`isPlainRef`). They never ask for a password in a window that is not there
  (`GIT_TERMINAL_PROMPT=0`). A merge needs the project's checkout on the base branch and clean
  and is taken back when it conflicts; a branch that is not merged and not pushed is deleted
  only after the user said "Throw Away".
- A task's prompt is the user's own words. It is not typed into the shell (no quoting to get
  wrong, nothing in the shell's history): it is written to a file in the profile for its owner
  only, the session's environment names the file (`MOZEL_TASK_PROMPT`), and the line typed is
  the preset's command with `"$(cat "$MOZEL_TASK_PROMPT")"`. The file goes when the task is
  put away. The agent that then runs is the user's own CLI in a terminal, with what a terminal
  can do; a worktree keeps its changes apart from the project's checkout, it is not a sandbox.
- `.worktreeinclude` (the project's own file, gitignore's syntax) names untracked files a new
  worktree is given, such as a `.env`. They are copied inside the user's own machine, from the
  project to its worktree, at most 2,000 files and 200 MB; nothing is read into Mozel.
- After a push the host's page for proposing the branch opens as a tab. Its address is made by
  Mozel from the remote's own (`proposeUrl`): `https` only, to a host with a name, for the
  hosts whose pattern is known; a remote that is a path, or a host Mozel has no pattern for,
  opens nothing. It is a tab like any other: the navigation policy applies, and nothing is
  posted by Mozel.

### Agents with a conversation

Since 2026-11-15 an agent whose preset has a driver is not a program in a terminal but a
conversation drawn by Mozel, with the program behind it (`docs/decisions/0007-agent-ui.md`).
That moves three things into Mozel's own hands: what the program is started with, what it
says, and what it is allowed.

- **What is started.** A driver (`main/agent/*-driver.ts`) starts the program the user's
  preset names, with the preset's own arguments, in the conversation's folder, with the
  environment of the user's login shell (`shell-env.ts`: asked once, so that a CLI on the
  user's `PATH` is found). The page cannot name a program, an argument or a folder: it sends
  a thread's id and the words. Mozel adds the switches that open the program's own channel
  and the leave the user chose; the one that widens what the program may do without asking
  ("Full access") is added only when the user chose it. Each agent's own settings, skills and
  servers apply as they do in a terminal. A conversation is not a sandbox, and a worktree
  keeps a task's changes apart, no more. With Settings › Agents › If Mozel closes on (until 2026-11-25), Claude
  Code's program is started by Mozel's keeper instead (with the same file, arguments, folder
  and environment, and the same driver), not by Mozel's main process: "The keeper", above.
- **What the user allows.** A request the program makes before a call is shown with what it
  would run or change, and answered by the user. "Allow … from here on" holds for that
  session only: what the program suggests writing to the user's settings is re-aimed at the
  session, so Mozel never writes a rule into an agent's configuration. Under the Agent Client
  Protocol Mozel answers requests itself according to the leave; the leave is read at each
  request, so taking it back holds from the next one.
- **What the program says is data.** Its words are drawn as Markdown by Mozel's own renderer
  with images off: a picture is a link, never a request. No markup of the program's becomes
  markup of the page. A link opens as a tab through the same policy as any address typed. A
  path opens through the file service, inside the conversation's folder. An address in a
  command's output is matched as `http` or `https` only before it is made a link. The chrome
  page's CSP (`connect-src 'none'`, `img-src 'self' data: https:`) is unchanged; a picture
  that waits to be sent is shown from its own bytes as a `data:` address.
- **What is never kept.** The handshake of Claude Code names the account (an e-mail address,
  an organisation, the kind of subscription). `claudeCatalog` reads the models and the
  commands and nothing else of it; nothing of the account is stored, shown or logged. The
  recordings of the real program in `tests/fixtures/claude/` were cleaned of the account, of
  paths and of the lists of the user's own tools before they were added.
- **What is kept, and where.** A thread is one file in the profile
  (`<userData>/agents/<id>.json`), its pictures beside it; both go when the conversation is
  let go. What a private space should do with a conversation made in it was not looked at:
  today it is kept like any other.
- **One writer a conversation** (since 2026-11-20,
  `main/agent/writer-lock.ts`). From the moment a conversation's program is started until its
  process has gone, `<userData>/agents/locks/<id>.json` (0600, in a 0700 folder) names it: its
  process and process group (it leads a group of its own), the file it runs and the preset's
  arguments, when it began, and the Mozel that started it. It is written at once, before
  anything else happens. Before another program is started for that conversation (a restart, a
  resume after Mozel crashed or was killed), a program the file names that still runs is ended
  with its whole group (SIGTERM, then SIGKILL after two seconds), so that two programs never
  write in one folder for one conversation. A process is ended only while it is still that
  program: the same group, a command line that runs that file (and the preset's first
  argument), and a start within five seconds of the one written down (`ps`); a process that
  only has the id since is left alone, and the file goes. Nothing is ended at Mozel's start:
  only when a conversation's next program is about to start. Not there: a member of an old
  group whose leader has gone is not ended (nothing tells it was that program's); Windows (no
  process groups) writes and ends nothing.
- **What a stopped run left** (since 2026-11-20, `main/agent/index-lock.ts`,
  `shared/cut-turn.ts`). When a conversation goes on after a turn its program did not finish
  (Mozel closed or crashed, the program went or was ended in it) or after a program Mozel never
  saw end, a `.git/index.lock` in its repository (a worktree's own in the repository's git
  folder) is moved aside, never deleted, to `index.lock.stale-<time>` beside it, and the user
  is told in the turn: only when no process has the file open, no git (by name) works in that
  repository or its git folder (`lsof`; Mozel's own reading git, which never takes the index,
  is not counted), and the file is three seconds old or more (a younger one is waited for and
  looked at again); when that cannot be told (no `lsof`), it is left. The agent's first message
  afterwards begins with a note marked as Mozel's, not the user's, read from Mozel's record of
  the thread: how the turn was cut off, its last tool call (its name and title, one line, in a
  code span its own backticks cannot end) and whether it had finished. A command the agent
  begins and the start of a turn are written to the thread's file at once, so that a crash a
  moment later finds them (before, they were written after 0.4 s without a change: in all three
  runs of the measurement that killed Mozel within about half a second of the command's start,
  the turn was not on disk, and the restart did not know it had been cut off).
- **Checkpoints.** Two a turn, taken with the hardened Git runner (`hardenedGit`: no hooks,
  no pager, no external diff, nothing the repository's configuration names is run), through a
  scratch index, under the identity `Mozel <checkpoints@mozel.invalid>`, into
  `refs/mozel/checkpoints/<thread>/`, which a plain `git push` does not send. The user's
  index, branch and stash are not touched. Putting files back (`restoreCheckpoint`) is the
  one command of this feature that destroys work: it is asked first in the words of what is
  lost, it names whoever else works in the folder, it is refused while another conversation
  is at work there, and it leaves an undo ref.
- **What reaches a conversation from elsewhere.** A page's menu (the user's own press) puts
  the selected words, the element under the pointer, the page's address or a picture of what
  it shows into the conversation's field or beside it; a terminal's menu puts the selected
  lines there. Nothing is sent to the agent by that press. The page's title and address are
  flattened to a line and cut, a quote ends at 20,000 characters. A page has no channel to a
  conversation.
- **The send picker** (`main/send-picker.ts`, `main/page-agent.ts`, `renderer/picker.ts`).
  Which conversation gets what of a page is chosen in a chrome page of
  its own, in a view over the page (sandboxed, context-isolated, no Node, the chrome's preload,
  its own CSP: `default-src 'none'`, scripts and styles of the app only, no connections), loaded
  outside every window and put into one only while it shows. Main gives it what it draws and
  nothing else: the space's conversations by title, their program's name, their figure (level,
  team, face), their mark and their project folder's name, and the page's title (its host where
  it has none); never a draft, a path, the page's selection or its address. What it may send back is `picker:send` with the id of the offer that
  is open, a conversation and an act, and `picker:start` and `picker:close` with that id: main
  refuses them from any other sender (even another chrome page), refuses an id that is not the
  open offer's (a closed one is spent), an act or a conversation the offer did not hold, and
  pointing for a conversation other than the one the pointer on that page is for. No page is
  named in the message: the page is the offer's, so the picker cannot send for another page
  (a message that names one fails its schema). The selected words and the point of an element
  are kept by main with the offer, not given to the picker. Nothing of the picker reaches the
  page it was opened for; while that page keeps the keyboard, the keys that move through the
  card (arrows, Tab, Return, Escape, Home, End) are taken from it in main
  (`before-input-event`), and only those, only while the card is up.
- **An element of a page** (`shared/page-element.ts`). On "Send This Element" (the send picker's element) the page is
  asked once which element stands at the point of the click, by a script run in an isolated
  world of its own (`executeJavaScriptInIsolatedWorld`, world 7169): the page's scripts cannot
  change what the question does, and it stays in no page. The answer is read as data
  (`readElement`): a selector of at most 400 characters, markup of at most 3,000, numbers that
  are numbers. The markup is written into the field inside a fence one backtick longer than
  any run in it, so that it cannot end the fence and pass for the user's own words. A frame
  inside the page is another document and is not asked. The picture is the page's own view
  cut to the element.
- **What is left out of an element** (the same file, in the page). Before an element's markup
  leaves the page, what is not the page's to tell is taken out of a copy of it: what was typed
  into a field (an input's value, a text area's and an editable part's words), handlers, an
  attribute named like a secret, a long value with no word in it, the text of scripts and
  styles, and in an address the name and password and every part of the query that is named
  like a secret or looks like one. The page's own address is told the same way, except where
  the address itself is what the user sends.
- **Marks on a page** (`main/page-marks.ts`). A pointer that stays on a page, for one
  conversation, until the user puts it away. Main sees each press before the page does
  (`before-mouse-event`) and keeps it from the page: no link is followed and no handler runs,
  whatever the page's scripts do; a press the page makes up for itself never reaches main and
  marks nothing. What is drawn (the line under the pointer, the numbers) lives in a closed
  shadow tree, is made and asked for in the isolated world above, and is styled through the
  style object, so that a page's own policy on inline styles neither stops nor is loosened by
  it. The page's answer to a mark is data, read and cut like an element's; the numbers are
  main's own. The message says, before the marks, that what follows is the page's content and
  not the user's words. The picture is the page's view as it shows.
- **The Agent button and Share of a page's bar** (`main/page-agent.ts`; `page:agent-menu`,
  `page:share`). The chrome sends a tab's id and where to open the menu, nothing
  else (an extra key is refused); main reads the page's address and the conversations of its
  space from its own state. What is selected is asked of the page once, in the isolated world
  above (`getSelection()` as a string, a wait of at most 400 ms), and goes into the field as a
  quote, as from the page's own menu. Share hands macOS's share menu the tab's address as main
  has it, only for http and https; an address from the renderer or the page is never taken.
  A press in the Agent menu puts words or a picture into the conversation's field and sends
  nothing; the address leaves through Share only for the app the user picks in the system's menu.
- **Dictation** (`shared/voice.ts`, `main/dictation.ts`). The app's own page asked for nothing
  but the clipboard. It may now use the microphone, never the camera, and only for a time:
  from the press that begins a dictation (main opens the leave, for the page that began it, and
  only where the user named a program) until the dictation ends, is let go, or has run a
  quarter of a minute past the longest one. On macOS the system's own leave for the microphone is
  read before the leave opens (asked the first time and waited for); refused, no leave opens and a
  card says where to allow it. From 2026-11-20 to 2026-11-23 a conversation's Voice mode
  let a new dictation begin by itself after an answer had been read aloud; on 2026-11-23 reading
  aloud was taken out of the conversation, and Voice mode went with it: nothing opens the microphone but a
  press on its sign, which is always shown (T3's "Start voice input") and, where no program is
  named, only says where to name one. While a stream is open Chromium also asks whether
  "media" is allowed without naming a kind; that question is answered yes for that time only
  (refused, a recording never ends: measured), and a camera, which is always asked for
  by name, is refused throughout. The recording is one sound file in a folder of the profile
  that only the user can read; it is handed to the program the user named and removed
  whatever that program does, and one that a crash left behind is removed at the next start.
  The user's line is taken apart as plain words and the program is started directly, with the
  file's path as one argument: no shell reads the line or the path. What the program prints
  is text for the field, which the user reads before it is sent. Mozel names no program,
  sends the sound nowhere, and an imported settings file cannot name one.
- **What the program is asked for beyond the user's words.** With the light model on (the
  default) Claude Code is asked in the handshake to guess the user's next message after each
  turn. That is a request of the program's own to its provider, on the user's account, with
  the conversation as its input: nothing Mozel sends anywhere, and off with "Light model" in
  Settings › Agents › Conversations (which also stops the task's name and the score's summaries).
  The guess is text: it is drawn as text and becomes the user's words only by their own press or
  key.
- **A lead's agents talking to each other** (team talk, `shared/team.ts`, since 2026-11-19).
  Off for every lead until the user turns it on, on that lead's team page; then a child (a
  task another conversation's agent started) is given two tools by the door: `list_teammates`
  (the other children of its lead: title, what each was asked, where it stands, the files it
  changed) and `message_teammate`. A child is given them while off as well, and is refused.
  What one child says reaches another as a message under a fixed header that names the
  sender and says the words are another agent's, not the user's, and approve nothing; it
  goes as that agent's (`origin: 'teammate'`), is drawn as a note under the sender's name,
  and while it waits its turn it can be taken out but never rewritten (the engine refuses).
  It goes only to children of the same lead, never to another lead's agents or to a
  conversation of the user's, never to one that is settled. Held by limits: three a turn of
  the sender, six an hour between two agents either way, forty an hour for a team, the same
  words to the same agent not twice in ten minutes, and eight in a row without a word of the
  user's pause the team until the user says something in its chat or lets them go on. It
  cannot approve a request, change what an agent may do, or start a task: a child starts no
  task of its own. What the user says in the team's chat goes to each agent chosen (none
  chosen: all) as the user's own words. What a team said is kept in the profile
  (`team-log.json`, four hundred notes a team), and goes with its lead.
- **Folders besides its own** (a conversation's menu, since 2026-11-19). Only the user gives a
  conversation another folder to work in, one at a time in a dialog, eight at most; never the
  disk's root, the user's home, its own folder or one that holds it. Its agent is told of it
  when its program next starts: Claude Code with `--add-dir` (its permission mode still asks as
  it does), Codex as a writable root of its sandbox (`sandbox_workspace_write.writable_roots`
  in the thread's configuration; from its documents, not run with the real Codex), an ACP agent
  with `additionalDirectories` only where it says it takes them (the protocol's capability),
  else nothing and a notice. Taken back from the same menu, it is gone from the next start.
- **A project's evals** (since 2026-11-19). The cases and their checks are the project's own
  (`.mozel/evals.json`), read as data; nothing runs until the user presses Run on the project's
  Evals page, where every check command stands in sight. Each case is a task of the chosen
  agent in a worktree of its own (asking as the chosen access says); its check is run once,
  with `/bin/sh -c`, in that worktree, after the agent's first turn, ten minutes at most, as a
  project's script would be. The runs are kept in the profile (`evals/`).
- **What an agent did in a lent tab, recorded** (since 2026-11-19). After each step that drives a
  lent tab (a press, a field filled, a key, an address, back), main takes a picture of that tab
  (JPEG, at most 960 px wide) and keeps it with the step's words in the profile (`recordings/`,
  a folder a conversation and a turn, readable by the user only); never in the project, never
  sent. The words name the step and the element's ref, never what was typed (a filled field
  says "Filled e7"); a picture shows what the page showed, as a screenshot would. Gone with the
  conversation; saved elsewhere only by the user's Save….
- **A project's open pull requests** (since 2026-11-19). Asked of the user's own `gh` when the
  project's page of changes opens (kept a minute; again on a press): `pr list --state open`
  and `--search review-requested:@me`, read only. "Review with Agent" fetches the pull
  request's branch (`git fetch origin <branch>`, as starting from a pull request on the card
  does) and starts the project's agent on it in a worktree of its own, asking first, told to
  change nothing. Nothing is written to the host.
- **The iOS Simulator's drawer** (since 2026-11-19, the Mac only). Xcode's own `xcrun simctl`
  is run directly (no shell) for the list of devices, a picture of a booted device's screen
  (only while the drawer is open and the window is in sight), and to start a device on a
  press; a device's id is checked against simctl's form before it is passed. Nothing else of a
  device is changed; no tap or key is sent. A picture goes to an agent only when the user
  presses To the Conversation, as any picture beside the field.
- **A conversation in its agent's own sandbox** (a conversation's menu, since 2026-11-19). Mozel
  turns on each agent's own sandbox, from the next start of its program: Claude Code with
  `--settings` holding `sandbox.enabled`, `failIfUnavailable` (it does not start without it),
  `allowUnsandboxedCommands: false` and an empty `network.allowedDomains` (every site is asked
  for as its permission mode asks; under Full access Claude Code lets sites through, as its
  documents say); Codex never with full access (workspace-write) and
  `sandbox_workspace_write.network_access = false`. An ACP agent has no sandbox Mozel can turn
  on, and the conversation says so. Mozel adds no sandbox of its own.
- **A marked element changed in place** (since 2026-11-19). Only a property of a fixed list
  (`DESIGN_PROPS`) and a value that fetches and runs nothing (`designValue`: no `url(`,
  `image-set`, `expression(`, no `;`, braces or angle brackets, 80 characters) are given to the
  page, checked in main before the page sees them; words only to an element of words alone,
  one line of 300 characters. Values go into the isolated world's script as JSON, set through
  the style object; the page's own scripts do not see the script. A mark taken out sets its
  element back.
- **A project's wiki** (since 2026-11-19). Written only on a press, by the project's agent run
  once with the reading tools only (`agent/once.ts`: Claude Code `--tools Read,Grep,Glob`,
  Codex `exec --sandbox read-only`), in the project's folder; it changes and runs nothing. Its
  answer is kept in the profile (`wikis/`, one file a project, named by a hash of the folder),
  never in the project. A section's files are kept only as relative paths inside the project
  (`wikiPath`), and main checks them again before it opens one. Diagrams are drawn as for an
  answer (the hidden diagram page); images are links, never fetched.
- **A conversation in a window of its own** (since 2026-11-19). A chrome page of Mozel's
  (`conversation.html`, loaded from the bundle with the main page's CSP and the same secure
  web preferences), trusted for IPC like the little window; it never navigates and opens
  nothing. Main mirrors to it only the events a conversation needs (`MIRRORED` in
  `src/main/window.ts`): never a terminal's data or anything of the web pages.
- **The issue a task was started from** (since 2026-11-19). Kept with the task only as a name
  of a known shape (`#12`, `ENG-12`), a title of one line and an https address without a user
  or password (`src/shared/task-issue.ts`, checked again when the record is read). Its page is
  opened as a tab only by a press on it in the review. Its pull request gets `Closes #12` in
  the body, which the user sees and may change before Open it; nothing is added after.
- **A comment that calls Mozel** (a rule made on the card, since 2026-11-19). Every five
  minutes while Mozel is open, the user's own `gh` is asked who is signed in, the comments on
  the project's issues and pull requests since the rule was made, and each called issue. Only a
  comment written by that signed-in user starts a task, and only by a line that begins with
  `@mozel` (the rule's name) outside quoted lines and code: Claude Code's action, which matches
  the name anywhere, was reported to start on quoted words, and a public repository's
  comments are anybody's. What the line asks is the user's own; the issue still goes in fenced
  as data, the task asks before it changes anything, three tasks a look at most. GitHub and,
  since 2026-11-20, GitLab: there the user's own `glab` is asked who is signed in and the
  project's comment events since the rule (`glab api`, the project's path filled in by glab
  itself), with the same rules; a system note is never a call. Not tried with a real glab. And
  Forgejo and Gitea through the user's own `tea` (its login for the remote's server): who is
  signed in, the newest two pages of the repository's comments since the rule, each called issue
  or pull request. Not tried on a real server. And Bitbucket, with the key the user entered (to
  api.bitbucket.org only): whose key it is (`GET /user`), the repository's pull request activity
  (four pages at most, a `next` page followed only on that host), each called pull request; a
  deleted comment is never a call. Not tried on a real workspace.
- **A terminal lent to an agent** (the conversation's lend menu, since 2026-11-19). Only a terminal
  the user lends, from that conversation's menu, to that conversation; never a task's own. The
  agent reads its recent output as text (escape codes taken out) and types into it through the
  door: the first write of each lend asks in the conversation, with what it would type; twenty
  writes in ten seconds at most, 4096 characters a write; several lines go as one bracketed
  paste where the program asked for pastes, else as one line. Any key the user types there
  (what the terminal answers to its program aside) takes it back until the user hands it back
  from the row's chip; Take It Back ends the lend, as do the terminal's end and the
  conversation's removal. The keys it may press are a fixed list (Enter, Tab, Escape, arrows,
  Backspace, C-c, C-d, C-z, C-l). It never learns of other terminals.
- **A repository cloned, a folder made one** (the new task's card, since 2026-11-19). Cloning is
  the one git call of Mozel's that reaches the network, and only on the user's press with an
  address they typed: over https, ssh or git's own protocol only (`GIT_ALLOW_PROTOCOL`), so
  never `ext::` (a remote that is a program) nor `file`; the address is passed after `--`, and
  one that begins with `-` or holds `::` is refused before git runs; no prompt for a password
  or a host key (`GIT_TERMINAL_PROMPT=0`, ssh in batch mode), so it is the user's own
  credential helper, keys and known hosts that answer, or it fails; no hook runs; ten minutes
  at most; into a folder that is not there yet. "Make It a Repository" runs `git init` and an
  empty first commit with the user's own name: none of the folder's files is committed.
  Publishing a project to GitHub is a post the user makes: only on a press in the project's
  overview, for a repository without an origin, with a name a host takes and Private ticked
  unless the user unticks it; the exact command is shown before the press, and it is run with
  the user's own `gh` (signed in by them, prompts off): `gh repo create <name> --private
  --source <folder> --remote origin --push`. Mozel keeps no token.
- **Answers read aloud** (a conversation's menu, 2026-11-19 to 2026-11-23). Was spoken by
  Chromium's `speechSynthesis` in the chrome page with a voice whose `localService` is true, the
  Mac's own (180 voices on the Mac measured on 2026-11-19, every one local). Taken out on
  2026-11-23: nothing of the conversation calls `speechSynthesis` any more.
- **What next, suggested** (`project:suggest`, since 2026-11-19). Only on a press of "Suggest"
  on a project's overview, the agent the project's newest task was given to is asked once, in
  the project's own folder, as the review guide is asked: Claude Code with the reading tools
  only (Read, Grep, Glob, no MCP server), Codex read-only, an ACP agent in its planning mode
  with every leave refused. It is told the project's name and what its conversations did
  today (titles and their last words or summaries) and reads the folder; it changes nothing
  and runs nothing. It is a request through the user's own program to its provider, on their
  account. What it answers is text: a suggestion becomes a task only by a press of Start (or
  a kept draft by Keep), and that task asks before it changes anything, as every task does.
- **The score's summaries** (`main/score-notes.ts`). With "The score's summaries" on (the
  default; Settings › Agents) the agent of a conversation is asked, beside the conversation,
  for a heading and one sentence of each turn the score shows and nobody has summarised yet:
  one question for six turns at most, one conversation at a time, with the lightest model the
  agent lists (found by its name; else the conversation's own). It is a request through the
  user's own program to its provider, on their account. What goes into it is what a card of the
  score already holds of a turn: the first 280 characters of what was asked, the first 320 of
  the agent's last message, the paths of the files changed with their counts (twelve at most),
  the commands run (80 characters each, twelve at most) with how they ended; no file's
  contents, no output. It is asked in a folder of Mozel's own in the profile (`score-notes/`),
  not in the project's, and put as every one-shot question is (`agent/once.ts`): Claude Code
  with the reading tools only and no MCP server, Codex in a read-only sandbox, an agent of
  the Agent Client Protocol in its own planning mode with every leave refused. The answer is
  text: a heading of 60 characters and a sentence of 240 at most, drawn as text. A
  project whose score is not on screen asks nothing; a question that fails rests its
  conversation for ten minutes, and a turn is tried twice at most.
- **What a conversation was before it went back** (`engine.ts`, `aside/`). Going back to an
  earlier turn keeps a copy of the whole conversation in the profile for a week (eight a
  conversation at most; removed with the conversation). It is no conversation while it lies
  there: no list names it, nothing runs for it, and bringing it back starts a session of its
  own. It holds what the conversation held, no more.
- **A message sent without a press.** A message held for the end of a usage limit is sent by
  the engine when its time has come (one timer per conversation, eight days ahead at most, the
  time taken from the provider's own word). A plan that is approved after its turn has ended
  (Codex) sends one fixed sentence, "Implement the plan.", as the user's. Both are the user's
  own earlier decision carried out later; neither is something an agent or a page can set off.
- **A task started without a press** (from 2026-11-20 to 2026-11-28). A project's auto had main
  start the tasks the user kept for later there by itself, within a budget (Settings › Automation ›
  At once); and a task that came again (`main/schedules.ts`) was made at its time. Both went with
  Settings › Automation on 2026-11-28: a kept task
  starts only by the user's press (`main/quick-tasks.ts`), and the schedules' list sends only a
  conversation's own heartbeats (`/every`, its words into that conversation). An old
  `drafts.json`'s list of projects on auto and an old `schedules.json`'s tasks are written back as
  they were, never read, never run.
- **A task's pull request** (`main/pull-request.ts`). For GitHub Mozel keeps no token and speaks
  to no host itself (the hosts spoken to with a key are above): it runs GitHub's own program, the user's and signed in by the user, in the task's
  folder, with its arguments as a list (no shell), each value in one argument with its switch,
  only for a branch Mozel made and a base that is a plain name. What it prints is read as
  data. The host is asked by a press only (open, mark ready, merge, "ask again"); after a task's
  branch moved on the remote as this machine knows it, once for each new value of its
  remote-tracking ref, read locally (a push from here, or a fetch that brought another
  machine's push), whether the branch has a pull request, to link it (`main/pull-find.ts`). The
  values asked about are kept in the profile (`pull-asked.json`: task id and ref, nothing
  else), so a restart asks nothing again (a profile without that record asks once about each
  branch already on the remote, as every start did before);
  or when `#` is
  typed at the start of a word in a conversation's field (its list of pull requests, kept for a
  minute a folder; what it prints is read as data and cut): looking at
  a task asks nothing, because what the host last said is kept with the task. Merging asks
  first. No test reaches the user's own program: every suite starts the app with `MOZEL_GH=none`
  or with a stand-in for it (`e2e/fixtures/fake-gh.mjs`).
- **A project's scripts.** The names come from a repository's own `package.json` and are
  typed into the user's shell: only a plain name is offered and typed (letters, digits and
  `: _ . -`), read again from the file when it is chosen. What a script would run is shown as
  text; running it is the user's choice from a menu, as typing it would be.
- **An agent's own modes** (the Agent Client Protocol). Only a mode the agent itself named is
  ever sent back to it, and its names are drawn as text. A mode in which an agent asks no
  leave is the agent's affair: Mozel still answers every request the agent does make under
  the leave the conversation was given.
- **What a conversation serves** (`localAddresses` in `shared/agent.ts`). An address that
  one of the agent's commands printed is offered in the pane's bar to be opened beside the
  conversation. What a command prints is the agent's to choose, so only a shape is taken:
  `http` or `https`, then `localhost`, `127.0.0.1`, `[::1]` or `0.0.0.0` (opened as
  `localhost`), a port of at most 65535, a path. The name has to end where it ends
  (`localhost.example.com` is another machine and is not taken) and the address has to begin
  where it begins. At most six are kept, read back from disk through the same rule, and each
  is opened through `decideNavigation` like any address, only on the user's press.
- **The Agent Client Protocol.** Mozel offers an agent none of the protocol's client
  capabilities: no reading or writing of files through Mozel, no terminal. A request for one
  is answered as a method that is not there.
- **An ACP agent's own options** (since 2026-11-16, `AcpTranslator.ask`/`outcome`). Each
  answer the user is offered names the one option of the agent's it stands for, and Mozel
  answers the agent only with an option it showed. An answer that names an option that was
  not shown is taken as a refusal, never as the nearest guess. Where the agent offers several
  ways of one kind (a plan's ways to go on), an answer without a name takes the plain allow.
  An option whose words say it lifts every question from then on ("bypass permissions") is
  offered only to a conversation that already has full access, as Mozel's own plan card offers
  full access; a plan is never let through by the leave a conversation was given. Before this,
  "Allow the like from here on" on Claude's ACP plan would have taken its first "always"
  option: clear the context and use auto mode.
- **What an ACP agent is given** (since 2026-11-16, `acp-driver.ts`). Mozel's standing words
  (a resident's own words) go with the agent's instructions
  (`systemPrompt`, appended), the words Claude Code gets with `--append-system-prompt`, and
  only to an agent whose handshake says it takes them. Words go into a running turn
  (`_session/steering`) only for an agent whose handshake says so, and asked so that the agent
  starts no turn by itself when its turn has ended (`idleBehavior: promptRequired`). A
  setting is sent only as one of the values the agent offered, and only when the user changed it.
- **Tried on one real agent.** The ACP driver met Claude's ACP adapter
  (`@agentclientprotocol/claude-agent-acp` 0.99.1) on 2026-11-16; its recorded lines are the
  fixture of the tests (`tests/fixtures/acp/claude-agent-acp.jsonl`; the account's lines left
  out). Other ACP agents, and the Codex driver, have not met a real program yet.
- **The harness drawer** (since 2026-11-17, `main/harness.ts`, decision 0010 H1). Reading: the
  files Claude Code or Codex are documented to read for the conversation's folder (instruction
  files, skills' `SKILL.md`, settings and hooks files, Codex's `config.toml`), each through
  `lstat` and only as a regular file; of a settings file only the shape of its hooks and the
  number of its permission rules are shown, of `config.toml` only two top-level keys
  (`approval_policy`, `sandbox_mode`). Of MCP servers (`~/.claude.json`, a project's `.mcp.json`,
  Codex's `[mcp_servers.*]` tables) only names and kinds are read into the map, never their env,
  headers or tokens (a unit test holds a secret in each and finds it nowhere in the map). Since
  2026-11-17 also the Gemini CLI's and OpenCode's documented files (context files, `settings.json`,
  `opencode.json(c)`, skills, plugins, policy files), in the same way: of a policy or a
  permission rule only its decision is counted; an address named in OpenCode's `instructions`
  is shown, never fetched. Nothing of `~/.codex/auth.json` or a memory database is read. Since 2026-11-20 (a project's Agent setup) also each subagent's file (Claude Code's `.claude/agents`, OpenCode's agents) for its head (name, description, the tools and skills it names, its model), Claude Code's `.claude/commands`, and the list items of every file of words, each through `lstat` as a regular file of at most 512 kB; Claude Code's plugins are listed by its own program, as Settings › Agents lists them (`claude plugin list --json`, nothing of a plugin read by Mozel). The page also asks git about the project's own history of those files: the user's `git`, its arguments as a list, in the project's folder, reading only (`log`, `ls-tree`, one `cat-file --batch`, `ls-files`, `status` with `GIT_OPTIONAL_LOCKS=0`), the newest 50 commits, each call bounded in time and output. A recommended setup is also asked of the same read-only run, on the user's press only: with the harness's files of words as a proposal gets them, the list of its parts with their estimated tokens and their use as Mozel recorded it (counts and "never" words, nothing of the conversations' text), and the quotes of the last check for contradictions. Its answer is kept only where each change names a part it was shown or, to add one, a new file inside the harness's own paths that is not there yet (relative, no `..`; checked again in main); nothing is written from it. A change is applied through the proposal: its Apply may then write that one new file (made with its folder), as it may make the project's settings file, and only on the user's press. Checking for contradictions: the
  instruction and memory files' text goes to the same read-only run as below, on a press only,
  and only pairs it quotes exactly from those files are shown. Changing: the words go to the conversation's own agent, run once and read-only as for a
  review guide (`agent/once.ts`: Claude Code with `Read,Grep,Glob` and no MCP server, Codex
  with `-s read-only`; since 2026-11-17 an ACP agent in its own planning mode, given no MCP server and
  no file or terminal of Mozel's, with every leave it asks for refused; an ACP agent that offers no
  planning mode is not asked), with the text of the harness's own files of words (at most 200 kB each).
  Its answer is one edit, accepted only for one of the files it was given, shown as a diff;
  the file is written only on the user's press of Apply, and only when its text is still the one
  the proposal was made from (a hash). Settings files too, permission rules and hooks included,
  since 2026-11-17: the files each agent is documented to read its settings
  from, and the project's own one even where it does not exist yet; a change that would leave a JSON
  file unreadable is not offered; every way the change widens what the agent may do (a rule allowed,
  one no longer refused or asked about, a mode that asks less, a hook command that will run, an MCP
  server added or trusted, Codex's approval or sandbox) is listed on the card, and its button reads
  "Allow and Apply". Nothing is written without that press.
- **An agent's program, the public list of agents, another agent's plugins and MCP servers**: gone from Settings ›
  Agents on 2026-11-25, with their code (the agent registry and installer, the Agent Client Protocol list, and the modules for agents'
  plugins and MCP servers were removed). Mozel no longer asks an agent's program for its version, offers no line that installs or
  updates one, reads no Agent Client Protocol list, downloads no agent, and runs no agent's `mcp` or `plugin` command
  to change anything: an agent's programs, plugins and servers are set up in the host or in a terminal of the user's.
  Left: whether a program of a name is on the `PATH` (`findProgram`, for the new-task card), and Claude Code's own
  `plugin list` with the skills' files, read for the harness's place of an old engine conversation (`plugins:list`).

### The link to T3 Code (2026-11-23, docs/decisions/0014-t3-code.md)

Mozel can hold its conversations through the user's own T3 Code (Settings › Agents › T3 Code; off by default): it is
one more client of T3's server, as T3's web, desktop and phone clients are.

- **Where it talks.** Only to the T3 server on this Mac: the address comes from T3's own record of itself
  (`~/.t3/userdata/server-runtime.json`) and is taken only when it names 127.0.0.1, localhost or ::1
  (`readRuntime`). What the user pastes gives its one-time code only (`readPairingPaste`): the bare code
  T3's Copy code gives, or a link of T3's that names this Mac (127.0.0.1, localhost, ::1, or one of this Mac's own
  network addresses or its host name, which T3 puts in the link when it shares itself on the network, also inside the
  hosted app's `?host=` link or `t3code://pair`). The code is sent only to the loopback address of T3's own record, never
  to the address a link names; a link that names another machine is refused. Node's own `fetch` and WebSocket in the
  main process; nothing goes through a web session, and nothing is sent anywhere new.
- **The credential.** A one-time pairing code (or a link holding one) the user copies from T3, or one T3's own command
  issues on the user's press (below), exchanged once at T3's `/oauth/token` for an access token bound to a key of Mozel's own (DPoP, RFC 9449, ES256: a proof signed for every request and for the
  socket's upgrade). Mozel asks for four scopes (decision 0015): `orchestration:read`
  and `orchestration:operate` (the threads and acting in them), `source-control:write` (closing and commenting issues,
  pull request actions, removing a worktree, commit and push through T3's own git) and `diagnostics:read` (the plans'
  usage for the dashboard). Never `settings:write`, `providers:manage`, `filesystem:*`, `terminal:*`, `access:*`:
  T3's settings and the agents' own configuration stay the user's, and Mozel reads a checkout itself. T3 never widens
  a grant: Settings › Agents › T3 Code names each scope with what it is for and whether T3 granted it, and a
  credential paired before a scope was asked keeps working for what it covers until the user pairs again. A call
  that needs a scope the grant lacks is refused in Mozel's own words before anything is sent. The key's private half and the token are sealed together with safeStorage (the Keychain) in
  `t3-link.json`, 0600; Mozel keeps no unsealed token (where the Keychain cannot seal, pairing is refused). The
  Keychain is opened when the link is on and Mozel connects, not otherwise. A pairing code is a password: the field
  shows it as one until the user presses Show, it is used once, and it is never written down, logged or sent to a page.
  Forget drops Mozel's copy; T3's Authorized clients (where it is listed as "Mozel") revokes it on T3's side.
- **Pairing on one press (2026-11-26).** Where T3 Code has written its command line into its home
  (`~/.t3/bin/t3`, the script that runs the desktop app's bundled CLI; never a program found on the PATH), Settings
  offers **Pair with T3 Code**. On that press only, Mozel checks that T3's server answers at its record's loopback
  address, then runs `t3 auth pairing create --json --ttl 5m --label Mozel --base-dir ~/.t3` with one `--scope` for each
  of the four scopes above (the command's default set holds sixteen, `settings:write` and `filesystem:*` among them), takes the
  code from its output and exchanges it at once, as if it had been pasted. The code is never shown, logged or kept; a
  failure is said with the last line T3's command wrote to stderr, never with its output. T3's own files (its database,
  its secrets) are read by T3's own program, never by Mozel. The code is T3's pairing secret, Mozel's link to the host,
  not an AI credential ("AI only through a host", below); nothing of a model or a provider is asked. T3's own telemetry
  may count the command as it would one typed by the user; Mozel does not change it.
- **Who can reach it.** The link lives in the main process. No web page, no extension and no preload ever gets the
  credential, the socket or its ticket. The chrome page reaches T3's threads only through the same typed `agent:*`
  channels as Mozel's own conversations, each validated and checked for its sender (`IpcRouter`), then answered by
  the link (`setIntercept`) with a command of T3's own protocol; `t3:*` channels carry the link's state, a pairing link
  (checked again in main), Forget, Try Again and Open T3 Code.
- **What it may do.** A full `orchestration:operate` session can start a thread in full access (T3's own
  `SECURITY.md`): it is what T3's own clients hold. Mozel sends a write only on the user's press (a message, a stop,
  an answer, a mode, a model, a rename, a settle, an archive, a visit when a thread is opened). Nothing of T3's
  settings is changed; its history is never imported.
- **One answer Mozel gives by itself: a quick chat's web search (2026-11-28).** A quick chat
  begins Supervised in T3's "No project", so every tool its agent asks for waits for an approval. In a quick
  chat, and only there, Mozel answers T3's request for the agent's web search or web fetch itself with Allow, once
  (T3's `accept`, never for the session or always): the request is one whose call T3 names `web_search` (Claude's
  WebSearch and WebFetch; `quickChatAllows` in `src/shared/quick-chat.ts`, request tool `web` or `fetch`). A command, an
  edit, a read, an MCP tool, a question and a plan wait for the user as in any conversation, and no other thread is
  answered: a project's conversation, a page's or a board's, and Mozel's own helper asks keep their rules. A quick chat
  is told by T3's thread tag `mozel:quick`, which Mozel sets when it begins one (so a restart keeps it), or by Mozel's
  own note of the threads it began in this run. What the agent finds on the web is the provider's to fetch, through
  the provider's own tools; Mozel sends nothing to the web itself. The agent is also told, as hidden context beside the
  user's first words (T3's context record, `mozel-quick`), to search the web for what it does not know and not to search
  or read this Mac's files or run commands unless asked; that is guidance to the model, not a control: the approvals
  above are the control.
- **What T3 sends Mozel** is data: thread titles, messages, commands and paths are drawn as text by Mozel's own
  conversation (as an agent's own words are), never run, and a picture T3 keeps is named, not fetched.
- **The protocol is checked at every connect** (`orchestrationProtocolVersion` in the descriptor, 426 at the socket):
  a T3 that speaks another version is said in words in Settings, and Mozel connects no more until it is updated.
- **Telemetry.** T3 Code itself sends product usage events to its maker unless `T3CODE_TELEMETRY_ENABLED=false` is in
  its environment (T3's `docs/user/telemetry.md`); Mozel does not change it, and says so in decision 0014.
- **Git through T3 Code (2026-11-25, `main/t3/branch.ts`).** For a T3 thread the review's commit,
  push, pull request, its review, ready, merge and the worktree's removal are T3's own commands (`git.runStackedAction`,
  `pullRequests.*`, `vcs.removeWorktree`), each sent on the user's press and never by itself; the same key scan as a
  task's own commit and push runs before a commit or a push through T3. Where the branch stands comes from T3's status
  stream (`subscribeVcsStatus`, read only), opened for a checkout while the review looks at its thread and let go after.
  Mozel's own git writes to the checkout only what the user pressed for and T3 has no command for: a merge into the base
  in the project's checkout, a file or a hunk taken back, a commit of some hunks. Nothing is written to a remote by Mozel
  itself. Removing a worktree asks first and names what is not kept anywhere else; T3 removes it. A pull request's words
  T3 wrote are replaced by the user's through `pullRequests.update`, on the same press that opened it.

### Secrets an agent asks for (2026-11-29)

An agent in a T3 thread may ask the user for a value its work needs (a Cloudflare API token, a registry login: T3's
`request_secret`, a `secret_request` item). Mozel draws T3's card for it and answers with T3's own call
(`secrets.answerRequest`). T3 keeps the value behind a one-use reference (or, for a `delivery: file` request, in an
owner-only file the agent's commands can read for 24 hours); the thread records only how the card ended.

- **Not an AI credential.** The value is the user's, given to their agent through their host. Mozel passes it to the
  host and nowhere else, never reads it for itself, never calls a provider with it, and never shows it to the agent
  ("AI only through a host", below). `tests/ai-through-hosts.test.ts` is unchanged: no module that reads a credential
  was added.
- **One way in, one way out.** The card's fields send their values once, over a channel of their own
  (`t3:secret-answer`, validated by the IPC router like every call: a trusted chrome sender, a typed payload of keys and
  values of 1 to 10,000 characters, at most 20). Main answers only a secret card that waits in that conversation (T3's
  item by Mozel's request id, its fields matched exactly) and builds T3's `SecretRequestAnswerInput`
  (`src/shared/t3-cards.ts`, `secretAnswer`), sent with `secrets.answerRequest` on the T3 socket. No other call carries a
  value: Decline goes through the same channel with `null`.
- **Kept nowhere.** No draft, no state file, no transcript, no history, no toast, no Activity line, no console line, no
  crash report holds it. The request object Mozel keeps for the card (its label, reason, page, field names) never holds a
  value. The renderer empties the fields as the answer goes (and masks them again); the card then says "Sent", never what.
  A failed answer puts the values back into their fields for another try and says only T3's known words for the failure
  (`cardFailureWords`): never T3's own message or cause, which may quote the request. Main throws that error without a
  cause, and while a secret's call is under way the socket logs a server defect without its words
  (`T3Socket.call(…, secret)`). Inherent limit: JavaScript strings cannot be wiped; the values live in the page and in
  main only as long as the call's own variables do.
- **Nothing offers to keep it.** The fields are `type=password` (a field T3 marks `secret: false`, such as an email, is
  plain), `autocomplete=off`, no spell check, no autocorrect, and marked for password managers to ignore. Show turns one
  field to plain text while it is pressed on; it is masked again when the answer goes.
- **Only an http(s) page opens.** The card's "Open …" press takes the request's `url`, or the one link in its reason, only
  when it is http or https (T3's own `secretRequestPageUrl` rule), and opens it in a Mozel tab.
- **Proved by a test.** `e2e/t3-cards.spec.ts` types a random value and then finds it in exactly one frame to T3 and one
  call (`t3:secret-answer`) per answer, and in no other call between the page and main (each handler wrapped), no message
  main sent a page, the page's DOM or fields, its console, main's output, or any file of the profile after quitting
  (read as UTF-8 and UTF-16).
- **The other two cards.** A report for the T3 team (`feedback_request`) shows exactly what T3 would send and is answered
  with `agentFeedback.answerRequest` (`send`, with or without the conversation, or `decline`); nothing leaves without the
  press. A request to link another machine (`link_request`) is answered with `peerLinks.answerRequest`, which T3 lets only
  a session with `access:write` call; Mozel does not ask for that scope, so the card says to answer it in T3 Code and
  offers Decline only where T3 granted the scope. Mozel never makes a link or handles a pairing code.

### The link to Paseo (2026-11-23; removed 2026-11-28)

**Removed on 2026-11-28.**
Mozel no longer links with Paseo, opens no socket to its daemon and reads none of its files (`~/.paseo`). The link's
code is no longer built. A profile from before loads: its `paseo` switch is not read, its
sealed password (`paseo-link.json`), `paseo-client-id.json`, `paseo-pictures/` and `host-turns.json` stay on disk as
they were, unread and never opened (the Keychain is not asked for them). What follows is the link as it was.

Mozel can hold its conversations through the user's own Paseo too (Settings › Agents › Paseo; off by default): it is one
more client of Paseo's daemon, as Paseo's desktop app, its web client and its command line are.

- **Where it talks.** Only to the daemon on this Mac: `ws://127.0.0.1:6767/ws` (Paseo's `daemon.listen`), and the
  address is taken only when it names 127.0.0.1, localhost or ::1 with the path `/ws` and nothing else
  (`readDaemonUrl`; a test names its own port with `MOZEL_PASEO_URL`). Node's own WebSocket in the main process, text
  frames only: Mozel's hello says what it handles and never asks for binary chunking, voice or push notifications.
  Nothing goes through a web session, and nothing is sent anywhere new. Mozel sends no `Origin`: it is not a web page,
  and the daemon's CORS allow-list (`https://app.paseo.sh`) is for pages.
- **Paseo's door is open by default, and Mozel says so.** Paseo's daemon admits any program on this Mac without a word
  unless the user set a password (Paseo's own `resolveSessionAdmission`: no password hash, owner permissions for
  everyone). Settings › Agents › Paseo says this plainly whatever the state (the `notice` of the host's card): with no
  password, "any program on this Mac can reach its daemon at 127.0.0.1:6767 and run its agents", and where to set one
  (Paseo's Settings › Security, or `paseo daemon password`). Mozel never changes Paseo's configuration for the user
  (its password, its `config.json`, its skills selection): setting the password is the user's press, in Paseo.
- **The credential, where Paseo wants one.** With a password set, Paseo refuses the hello (`hello.rejected`,
  `password_required`) and Mozel does what Paseo's own command line does (`resolveDaemonCredential`): it reads the
  local credential the daemon writes for its own tools (`~/.paseo/local-credential`, 0600, 43 characters of base64url),
  but only when Paseo's lock (`~/.paseo/paseo.pid`) names the same address as the daemon Mozel talks to
  (`localCredentialFor`); failing that, it takes a password the user pastes once into Settings and keeps it sealed
  with safeStorage (the Keychain) in `paseo-link.json`, 0600; Mozel keeps no unsealed password (where the Keychain
  cannot seal, it is refused). A password Paseo did not take (`incorrect_password`) is dropped, and Settings says so.
  The field shows the password as one; it is never written down, logged or sent to a page. Forget drops Mozel's copy.
  Paseo has no scopes: a client it admits holds the owner's permissions, as its own clients do.
- **Who can reach it.** The link lives in the main process. No web page, no extension and no preload ever gets the
  socket or the credential. The chrome page reaches Paseo's agents only through the same typed `agent:*` channels as
  Mozel's own conversations, each validated and checked for its sender (`IpcRouter`), then answered by the link
  (`setIntercept`) with a request of Paseo's own protocol; `hosts:*` channels carry the link's state, the password
  (checked again in main), Forget, Try Again and Open Paseo.
- **What it may do.** Mozel sends a write only on the user's press: a message (into the turn at work, Paseo's `steer`,
  or a new turn), a stop, a permission's answer (allow, allow with the standing leave Paseo itself suggested, deny with
  words), a question's answers, a plan's action, a mode, a model, a thinking option, a name, an archive, a delete, a new
  agent in a project Paseo knows. Nothing of Paseo's settings is changed; its history is never imported.
- **What Paseo sends Mozel** is data: titles, messages, commands, paths and plans are drawn as text by Mozel's own
  conversation (as an agent's own words are), never run.
- **The protocol is checked at every connect** (`protocolVersion` in the daemon's `server_info`, `incompatible_protocol`
  at the hello): a Paseo that speaks another version is said in words in Settings, and Mozel connects no more until it
  is updated.
- **Paseo's own doings.** Paseo's agents run under the user's own `claude` (and other programs): a plan-mode run writes
  its plan file into `~/.claude/plans/` as Claude Code does. Paseo can install skills into the user's agent folders
  (`agents.skills.selection` in its `config.json`); Mozel never changes it.
  Paseo's desktop app makes connections of its own off this Mac when it starts (observed); they are
  Paseo's, not Mozel's.

### The link to Orca (2026-11-25)

Mozel can hold its conversations through the user's own Orca (Stably AI's desktop app; Settings › Agents › Orca; off by
default): it is one more paired client of Orca's runtime, as Orca's own phone app and its other desktops are.

- **Where it talks.** Only to Orca's WebSocket on this Mac: the access link the user copies from Orca is taken only when
  it names `ws://127.0.0.1:<port>` (`readAccessLink`; `localhost` and `::1` read as the same), and the port Orca listens
  on now is read from Orca's own record of itself (`<Orca's data folder>/orca-runtime.json`: its transports and pid only;
  the owner token in the same file is Orca's own and is never used). Node's own WebSocket in the main process; nothing
  goes through a web session, and nothing is sent anywhere new.
- **Orca's listener stays on loopback.** Orca widens its WebSocket to every interface (`0.0.0.0`, for good) when a device
  is paired for the network, and `pairing.createOffer` over its CLI socket always does so; only the link made in Orca's
  Settings with **"This computer"** keeps the device's reach local and the listener on 127.0.0.1 (read in Orca's
  `pairing-offer-requests.ts`, `runtime-rpc-lifecycle.ts`; seen on the real Orca 1.4.274, `lsof` after pairing). So
  Mozel never makes an offer itself (it has no `pairing-admin`, and would not ask), takes only a link whose endpoint is
  loopback, and tells the user to choose "This computer" (Orca 1.4.274: Settings › Remote Orca Servers › Share this
  computer; the steps stand at the field in Orca's words). A link made for another device is refused in
  words, which say to make a new one for this computer and to revoke the old one under Active links. The bare code (what
  follows `code=`) is read as the link is; Orca's Browser link and T3's links are refused, each named.
- **The credential.** The link's per-device token (24 random bytes, minted by Orca), Orca's X25519 public key (pinned)
  and Orca's id of the device are sealed together with safeStorage (the Keychain) in `orca-link.json`, 0600; Mozel keeps
  no unsealed token (where the Keychain cannot seal, pairing is refused). The link is a password: the field shows it as
  one until the user presses Show, and it is never written down, logged or sent to a page. Forget drops Mozel's copy;
  Orca's **Active links** (Settings › Remote Orca Servers › Share this computer, in Orca 1.4.274)
  revokes it on Orca's side, after which Orca refuses the token and Mozel
  asks for a new pairing. Mozel does not exchange the ticket for a token of its own (Orca's `pairing.exchangeTicket`):
  the copied link therefore keeps working until it is revoked in Orca; said here, not hidden.
- **End to end encrypted.** Every frame after the first two is sealed with NaCl (`tweetnacl` 1.0.3, the package Orca
  itself uses): Orca's "mobile E2EE v2" (`main/orca/e2ee.ts`): X25519 between a key
  pair Mozel makes for each socket and Orca's pinned key, HKDF-SHA256 over the transcript of the hello and the ready
  into two keys (one per direction) and a session id, XSalsa20-Poly1305 per frame with a nonce made of the session id,
  the direction, the kind and a counter each side keeps: nothing is replayed, reordered or dropped unseen, and a ready
  from another key than the pinned one is refused before anything is sent. Proven against Orca's own test vectors
  (`tests/orca-e2ee.test.ts`). The device token travels only inside the first sealed frame.
- **What Orca grants.** A runtime-scope device holds Orca's `workspace` permission (its repositories, worktrees and chats:
  reading, sending, answering, stopping, renaming, closing, deleting, launching) and `device-self`; never
  `pairing-admin`, and **never `desktop-control`** (the one grant a pairing may add; Mozel does not ask for it). Settings
  › Agents › Orca says so in one row. Mozel declares itself to Orca (`host.declareAccount`: the name "Mozel" and this
  Mac's host name, never the user's own name), so a message sent from Mozel is journaled by Orca as typed by this
  device (`typedBy: device`), not as an agent's.
- **Who can reach it.** The link lives in the main process. No web page, no extension and no preload ever gets the
  credential or the socket. The chrome page reaches Orca's chats only through the same typed `agent:*` channels as
  Mozel's own conversations and T3's (`IpcRouter`, the hosts' intercept), answered by the link with Orca's own commands;
  `hosts:*` channels carry the link's state, the access link (checked again in main), Forget, Try Again and Open Orca.
- **What it may do.** Orca's own default for a new chat is **full access**: Mozel never leaves a chat there unasked. A
  chat begun from Mozel is launched without words, its access set to what the user chose (asking for every tool unless
  they chose otherwise), and only then are the words sent. Every mutation carries Orca's envelope (an operation id, the
  session's fence, a fingerprint Orca recomputes), so a stale write is refused by Orca, not applied. Mozel sends a write
  only on the user's press (a message, a stop, an answer, a mode, a model, a rename, a close, a delete). Nothing of
  Orca's settings is changed; its history is never imported.
- **Since 2026-12-02, also on a press only**, each a `workspace` method on Orca's list for a paired
  device: the pictures that go with a message, uploaded into that chat's attachment store (`agentSessionAttachment.uploadStart`,
  `uploadAppend`, `uploadCommit`, `uploadAbort`; only the bytes the user dropped, pasted, picked or took, never a file
  read from disk by Mozel, under a name Mozel makes; the message names the stored path), a queued message changed, taken
  out or sent now (`agentSession.queuedMessageUpdate`, `queuedMessageDelete`, `queuedMessageSend`), Orca's `/clear` and
  `/compact` (`agentSession.conversationCommand`), and a branch (`agentSession.create` with `forkFrom`: Orca copies the
  agent's conversation into a new chat in the same folder). Read with a chat's options: the agent's commands and skills
  (`agentSession.commands`, names, descriptions and skill files' paths, shown after `/` and `$`); a skill named in a
  message goes with it as Orca's `skills` (the path Orca listed).
- **Since 2026-12-02, on a press in a chat's branch panel only**, Orca's git for a paired device
  (`workspace` methods on the same list): the files the user chose staged and committed with the user's message
  (`git.bulkStage`, `git.commit`) and the branch pushed (`git.push`, Orca's `--set-upstream origin HEAD`), each naming
  the chat's own checkout (`worktree: "path:<folder>"`), each after the same key scan as a commit or push of Mozel's own
  tasks. Everything else the panel shows (changes, diffs, commits) is read with Mozel's own git on that checkout; a
  commit of some hunks only, a file or a hunk taken back, stays Mozel's git as for T3 Code's threads. No pull request,
  merge or worktree of Orca's is touched from Mozel.
- **What Orca sends Mozel** is data: titles, messages, commands, paths and plans are drawn as text by Mozel's own
  conversation, never run. Mozel advertises no compressed frames and inflates nothing.
- **The protocol is checked at every connect** (`status.get` → `runtimeProtocolVersion` 3): another version, or an Orca
  without structured chats, is said in words in Settings, and Mozel connects no more until it is updated.
- **Telemetry.** Orca sends product usage to its maker unless the user opted out or `DO_NOT_TRACK` /
  `ORCA_TELEMETRY_DISABLED` is in its environment (Orca's `telemetry/consent.ts`); Mozel does not change it. The test
  runs started Orca with both variables set.

### Orca's bots (2026-11-25)

Orca's bots are read and changed through the same link, the same paired device and the same sealed socket (no new
pairing, no new grant). Mozel does with bots what Orca's phone app does, and leaves every account connection in
Orca.

- **What Orca lets a paired device do.** Read in Orca's `rpc-caller-scope.ts`: a runtime-paired device holds as standard
  `workspace`, `settings-write`, `accounts-admin`, `skills-admin`, `host-admin` and `device-self`; `desktop-control` only
  when granted at pairing (never asked for), `pairing-admin` never. (The bullet above names only `workspace` and
  `device-self`: those are what Mozel uses.) A paired device counts as the owner for the bots' owner-only verbs, which
  refuse only an agent's own CLI. Every bot method Mozel calls is `workspace`.
- **The methods Mozel calls**, each on a press of the user's except the reads: `bots.list`, `bots.upNext.unseen`,
  `bots.groups.list`, `bots.chatTree`, `bots.activity`, `bots.agentChoices`, `agentSession.modelCatalog`, `files.read` of
  a bot's `SOUL.md` and `MEMORY.md` (in its home, `id:folder:<id>`), `bots.memory.history`, `bots.tidyUp.get`,
  `bots.items.owner.list` and `.show` (reads); `bots.create`, `bots.update`, `bots.delete`, `bots.chat.open`,
  `bots.chat.reset`, `bots.session.start`, `bots.items.owner.comment`, `.status`, `.snooze`, `.opened`,
  `bots.upNext.seen`, `bots.suggestions.start` and `.dismiss`, `bots.lookAround.lookNow`, `bots.memory.edit`, `.forget`,
  `.undo`, `bots.tidyUp.now` and `.undo`, `automation.create`, `.update`, `.delete`, `.runNow` (only with a bot as
  target, on a rule of Mozel's words; never a trigger), `worktree.set` and `bots.takeOver` (Hand to bot, the move put
  back when the bot refuses), `bots.groups.create`, `.read`, `.send`, `.stop`, `.delete`. Since 2026-12-02 (editing a bot's
  tools and skills): `bots.tools.list` and `bots.skillProjects.scan` (reads),
  `bots.tools.add` (what the user pasted, an address or one start command, passed to Orca as typed; Orca names the tool and
  keeps it in the bot's home), `bots.tools.remove` (asked first in Mozel's own question: Orca forgets what it kept for the
  tool), `bots.tools.setHostMcpServers` (only where Orca offers it), and `bots.update` with `skillProjects` (which of
  Orca's projects lend the bot their skills). A tool is shown by its name and Orca's one line of what starts it (its
  address, or its command and arguments; never its saved values or headers). A bot's chats are followed and
  answered as every Orca chat is (`agentSession.*`, the envelope). Orca's `botsChanged` client events say when to read
  again; nothing of a bot is kept on Mozel's disk but which bots the user gave a colour of their own in Mozel
  (`orca-bot-colours.json`, 0600: bot ids and `#rrggbb` colours, nothing else; the colour itself is Orca's `avatarColor`).
- **What stays in Orca.** No `accounts-admin` method is called (`bots.connect.*`, `bots.slack.*`, `bots.linear.*`,
  `bots.github.*`), nor a tool's sign-in or its saved values (`bots.tools.connect`, `.signIn.*`, `.finishSignIn`,
  `.signInStatus`, `.details`, `.update`, `.problems`: a tool that signs in is signed in from Orca), `bots.composio.*`
  (Orca Cloud's connectors), `bots.googleSetup.*`, `bots.share.*` (publishing a bot to Orca Cloud), `bots.import.*` (other
  apps' bots), `webhooks.*`, `bots.access.*`, `bots.avatar.upload`. A bot's account links are said in words from its
  record (connected or not, how many workspaces) with Open in Orca; Mozel never sees a token of them. A trigger (an event
  of Slack, Linear, GitHub, Gmail, a calendar, a webhook) needs one of those links, so Mozel makes none: it lists them,
  turns them on or off and deletes them.
- **Look around** reads with the user's own `gh`, Slack and Linear tools on this Mac (Orca's prompt, read-only commands).
  A bot made from Mozel begins with it **off** (Orca's default is on), and the page says what a look reads before it is
  turned on. Look Now is the user's press.
- **What a bot says is data**: its items, questions, suggestions, facts, chats and room are drawn as text; a suggestion's
  Start puts its words into the bot's chat's field, unsent.
- **A bot's cards**, each answered on a press only, through `workspace` methods on the
  list for a paired device: a new bot a bot proposes is made with `bots.create` and Orca's `fromOffer` (the proposal's
  name, which the user may change on the card, its purpose, the workspaces it would take over; no template is fetched),
  then Look around off as for any bot made from Mozel; an import's answer and every Not Now are claimed on the card
  (`bots.update` with `offerAnswer`) and told to the bot (`bots.offer.answer`: Orca's own words, "Import all of it." or
  what is left out, or "Dismiss"). An account a card asks to connect (Slack, Linear, GitHub, Google, a webhook, Orca
  Cloud's connectors) stays Orca's: the card says so with Open Orca; Mozel calls no `accounts-admin` method for it. A
  sign-in page an agent asks the user to open (an approval with `subject.url`) is offered only for an http or https
  address, opened in a tab of Mozel's with the press that answers it.
- **Deleting** asks in Mozel's own question whether Orca keeps the bot's home folder (its soul and memory) or deletes it.
- **A bot's chat's tab** (since 2026-12-02): × closes Mozel's tab only; the chat stays the bot's in Orca (Orca settles none, and
  closing a bot's Home Chat there would end its home). A chat Orca closed (the Home Chat before New Home Chat, which Orca
  keeps in the bot's chat tree as closed) is held by no bot in Mozel, and its tab goes.

### Quick chats on Orca (2026-12-02)

Orca has no chat without a repository (`agent.launch` names a worktree), so a quick chat chosen on Orca begins in a
project of Mozel's own, written into Orca once:

- **What Mozel makes.** A folder in its profile, `orca-quick-chats` (0700), made a git repository with one commit that
  holds nothing (git's plumbing: `init`, `hash-object` of the empty tree, `commit-tree`, `update-ref`; no hook of the
  user's runs, no signing is asked, the author is "Mozel <quick-chats@mozel.invalid>", a reserved domain that names no
  one). Nothing else is ever written there by Mozel.
- **What is written into Orca.** That folder, added once with Orca's `repo.add` (`kind: 'git'`, `displayName: 'Mozel
  Quick Chats'`): one project in Orca's list. Each quick chat is then one of Orca's chats in it, begun Supervised (Orca's
  `ask`), as every quick chat is. Mozel sends no word of the user's beyond the chat's own message.
- **Not available through Orca.** No per-launch option leaves out the agent's own memory (Orca launches Claude Code with
  its user, project and local settings: `settingSources`, read in Orca 1.4.284's bundle); the folder is empty, so no
  project memory is there. The quick chat's hidden instructions ("The link to T3 Code") and Mozel's answer to its web search are T3
  Code's only for now.

### AI only through a host; no AI credentials in Mozel (2026-11-25)

The rule: every AI call Mozel makes goes through the provider the user chose, and Mozel never looks at an AI
credential itself; whatever goes wrong there is the provider's to answer for.

- **Every AI call goes through the host the user chose**: a conversation through T3 Code or Orca (`AgentHost`); Mozel's own AI (page questions, boards, helpers, one-shot asks, dashboard widgets) through the host,
  provider and model of Settings › Agents › Mozel's own AI (`mozelAi.hostFor(use)`, `MozelAi.ask`, `hostAgent`):
  a short thread of the host's, tagged `mozel:helper`, settled and archived when it has answered. Where the host is off,
  not paired, away or without the provider, the words say which and nothing else is tried.
- **Mozel calls no model's API** (no host of one is in `src/` or `scripts/`) and **starts no agent's program to get an
  answer**: `askOnce` (`main/agent/once.ts`) only asks through the host and refuses in words without it; Mozel's own
  engine (`main/agent/engine.ts`, what is left of its conversations until phase 5 of decision 0015) is made with
  `refuse` (`shared/ai-rule.ts`): sent to, restarted or asked for its models, it starts no driver and no keeper run, and
  the turn fails with "Mozel no longer starts an agent's program itself …". A run already in the keeper from before is
  still followed (nothing is started for that).
- **Mozel reads, keeps, forwards and checks no AI credential**: no API key, no OAuth token, no `.credentials.json`, no
  Codex `auth.json`, no Gemini `oauth_creds.json`, no Keychain item of a provider, no `*_API_KEY` by name; it asks no
  program whether it is signed in. Another account of an agent (a provider's sign-in in a folder of Mozel's profile,
  `claude auth status` and the like) went with this rule: `agent:add-account` and `agent:account-login` refuse in words,
  `agent:account-status` asks nothing, Settings no longer offers them; folders made before stay as they were, unread.
  A provider's failure is the provider's, said in the host's own words.
- **Not AI credentials, kept as built**: the hosts' pairing (T3's DPoP key and token, and the one-time code T3's own
  `t3 auth pairing create` issues on the user's press, used at once and never kept; Orca's device token; Paseo's password,
  while Mozel linked with it until 2026-11-28, is left sealed and unread in the profile), sealed with safeStorage, sent only to that host on
  127.0.0.1; the door's own keys; the git hosts' keys; the user's own secrets in project variables and password
  managers. The user's own environment given to programs Mozel starts for the user (terminals, `!` commands, dev
  servers, Claude Code's `plugin list` for the harness's place) is the user's, as their shell has it: Mozel does not
  read keys out of it.
- **The allowlist** (`tests/ai-through-hosts.test.ts`, which fails on anything new): no model API host and no credential
  name anywhere in `src/` or `scripts/`; every file that can start a program is listed with its reason (`MAY_START`);
  those that can start an agent's program (the engine's drivers, its line process, the keeper's client and runs) are
  reached only through the engine's `session()`, whose refusal is checked; no agent's program is started by its name.
  Allowed and listed: a terminal preset the user opens (the user's own terminal), the program the user named for
  dictation, an MCP server of the user's for a widget (no model: its sampling is refused), `open -b` of a host's app.
- **The agents' own session logs, for token counts only** (the one exception, since 2026-11-28:
  Mozel counts tokens itself from the session logs the agent programs keep on this Mac; since 2026-12-04, by the user's
  decision, every agent CLI's logs on this Mac under the same limits).
  Mozel reads Claude Code's `~/.claude/projects/**/*.jsonl`, Codex's `~/.codex/sessions/**/*.jsonl`, Gemini CLI's
  `~/.gemini/tmp/<project>/chats/` (its `.project_root` and `projects.json` for the folder), Qwen Code's
  `~/.qwen/projects/*/chats/*.jsonl` and GitHub Copilot CLI's `~/.copilot/session-state/*/events.jsonl` in the main
  process (`main/agent-logs.ts`, the lines' reading in `shared/agent-logs.ts`), parses only the lines that carry a usage
  and takes from each its usage figures, model, time and folder; the message's words, a tool's input and output and
  everything else are dropped at once, never kept, never logged, never sent. OpenCode keeps its sessions in a SQLite
  database (`~/.local/share/opencode/opencode*.db`) that also holds its own sign-ins: Mozel opens it read-only and asks
  one query of the message table alone, whose columns are `json_extract` of the usage fields, the model's id, the
  folder and the times (the allowlist lists every path the query may name), so no message's words and no other table
  ever reach Mozel. Cursor's agent keeps no tokens per request on disk and Amp's current builds keep usage on its
  server: neither is read. A format a program changed counts nothing and says nothing. What is kept
  (`agent-logs.json`, 0600): each file's place, the counts by hour, provider, model and folder, the folders each program
  worked in with short hashes of its sessions (for the desk's chips), and short hashes of the requests counted. No
  network, no program started, no credential and no login file read (the allowlist checks the two files for each);
  plans' limits stay as the hosts say them: Plan usage shows only what Claude Code, Codex, T3 Code and Orca report, and
  a provider none of them reports says so in words. The counts are shown on the dashboard only. A test never reads the user's logs (`MOZEL_AGENT_LOGS=none` unless a suite names a home of its own).
- **Left as they are** (each a press of the user's): the door's lines for a provider's own MCP
  config (decision 0015, D2: they serve an agent outside Mozel, also one a host runs, so they stay); a provider's session list read for
  import (`~/.claude/projects`, `~/.codex/sessions`; the token counts above are the exception); the harness map of an old engine conversation reading the providers' settings files (which may hold an `env` block or `apiKeyHelper`, read for hooks,
  permissions and MCP names only); `~/.claude.json` parsed for its MCP servers (the file also holds Claude Code's account
  record). On 2026-11-25 the agents' `mcp` and `plugin` commands, skills
  in the providers' folders, `<program> --version`, and installing and updating an agent's program left Settings with
  the rest of what served only Mozel's own engine.

### How far an approval reaches, and what Mozel answers for Codex

Since 2026-11-20 a request's
card carries a slider with four stops, Once · Conversation · Project · Everywhere, and
Allow is named after the stop. This replaces "Allow … from here on", which re-aimed every
suggestion at the session. What each stop does, and what bounds it (`shared/approval-reach.ts`,
`main/approvals.ts`, `tests/approval-reach.test.ts`, `tests/approvals.test.ts`):

- **Each request starts at Once.** Nothing is remembered beyond this call unless the user moved
  the knob; the main process refuses an answer that names a stop the card did not offer (a
  hollow stop, a locked slider, a stop the agent has no way to keep). "Everything from here on"
  is not on the slider: the conversation's access is changed on the composer's chip, as before.
- **Claude Code** gets its own `permission_suggestions` back as `updatedPermissions` with the
  stop's destination: `session`, `localSettings` (`.claude/settings.local.json`, not in git) or
  `userSettings` (`~/.claude/settings.json`). Never `projectSettings`, which a team shares. A
  folder it suggested adding stays with the session whatever the stop; an edit's `acceptEdits`
  mode is the session's alone and becomes, beyond the conversation, a rule for the one tool that
  asked. Nothing is widened: the prefix is Claude Code's own.
- **Everywhere** is offered for a fetch's domain, an MCP server and an edit, never for a
  command prefix (`npm test` allowed in every project knows nothing of another repository's
  `npm test`): that stop is hollow and says "not for commands". The one exception is Codex's
  own user-wide prefix rule (below), marked "all projects (Codex)".
- **Never remembered.** Mozel's own list (`shared/approval-reach.ts`): recursive `rm`,
  `find -delete`, a forced or `+ref` push, a deleted remote branch, `reset --hard`, `clean -f`,
  `checkout`/`restore .`, `branch -D`, history rewrites, `--no-verify`, `git add -f`, a secret
  committed or read (`.env`), a secret written (`.env*`, `*.p8`, `*.p12`, `.asc/`), the agent's
  own `~/.claude/settings.json`, irreversible `gh repo` operations, DROP/TRUNCATE, `sudo`,
  `chmod`/`chown`, `curl | sh`, a merge. For these the slider is locked at Once with the reason
  in a few words, whatever the agent suggests; an edit of such a file the same. The list is
  applied to the command's text; it is not a sandbox.
- **Deny wins.** Before a slider is offered, the `permissions.deny` lists of Claude Code's three
  settings files (the user's, the project's, the project's local one) are read; a rule that
  covers the proposal (the same text, a `Bash(npm:*)` over `Bash(npm test:*)`, a tool named
  alone) locks the slider and names the file. Codex's own forbidden rules are not read: Mozel
  has no reader of its policy files yet, and says so here.
- **What Mozel answers for Codex.** Codex keeps a session's leave itself (`acceptForSession`)
  and a user-wide prefix rule (`acceptWithExecpolicyAmendment`, written by Codex into
  `~/.codex/rules/default.rules`); it has no project rule. For Project, Mozel keeps the rule:
  the prefix Codex proposed (`proposedExecpolicyAmendment`), in `<userData>/approvals.json`,
  for that project's root. When a later request in the same project proposes the same prefix,
  word for word, for a command that begins with it, Mozel answers accept itself before the card
  is shown, and leaves a line under the call ("allowed by your rule"). Bounds: only a command
  (never an edit), only the exact prefix (never widened to its first word, never another prefix
  of the same command), never a command on the never-remembered list (`sudo npm test` under a
  rule for `sudo npm` is asked), only that project, only while the rule holds. Codex's own
  session leave cannot be taken back (nothing asks it to forget): its receipt says so and offers
  no Undo.
- **Show what was written.** The receipt under the call names the reach and, beyond the
  conversation, the file (`.claude/settings.local.json`, `~/.claude/settings.json`,
  `~/.codex/rules/default.rules`) or "Mozel's rule". Agent setup lists every leave that holds
  for the project, with Forget.
- **Undo removes exactly what was written.** A rule from `permissions.allow` of the file it
  was written to (the file's other content stays; a file that is not JSON is left alone and
  said), the one `prefix_rule(...)` line from Codex's rules file, Mozel's own rule from its
  record. A conversation's leave of Claude Code's is asked back as `removeRules` with the next
  answer (its channel takes permissions only with one); until then the session holds it.
- **Nothing is read from the user's own folders in tests.** The stand-ins keep their rules under
  the test's `CLAUDE_CONFIG_DIR` and `CODEX_HOME`; Mozel reads the same folders from the
  environment the agent is started with.

### Supply chain and updates
- Few dependencies, all pinned by `package-lock.json`; install with `npm ci`; `npm audit` before a
  release. New packages need the maintainer's approval.
- Keep Electron on the current stable line; Chromium fixes ship only through Electron updates.
- Packaging (`scripts/package.mjs`, `docs/RELEASE.md`): the fuses `RunAsNode`, `NODE_OPTIONS`,
  `--inspect` and the extra `file:` privileges are off. The app's code is one archive
  (`app.asar`, written by `scripts/asar.mjs`; native code lies beside it) and nothing else is
  loaded (`OnlyLoadAppFromAsar`): a folder of code put beside the archive is not run. On macOS
  the archive is sealed: its header is checked against a hash in Info.plist, which the app's
  signature covers, and every file against the header when it is read; the app ends there. A
  build whose main code was changed does not start. What lies beside the archive (node-pty's
  native module and helper) is held by the signature, not by these hashes. Windows keeps that
  hash in a resource of the exe, which needs a Windows tool to write, and Linux has no such
  check: there the archive is unsealed. Cookies are encrypted with a key from the system
  keychain unless the build is told otherwise.
- The update feed must be an https address: it says which build to fetch next. No page and no
  setting can name a feed: the chrome page's settings patch holds the automatic switch alone
  (`shared/ipc.ts`), a settings file's kept alpha address is read only when it is https
  (`main/settings.ts`), `MOZEL_UPDATE_FEED` is read in main and refused when it is not https, and
  a stable feed baked into a build is dropped for the default when it is not https
  (`shared/updates.ts`, `planFeed`). The feed is Squirrel.Mac's static file
  (`serverType: 'json'`): one JSON that names the current release, compared with the build's own
  version, so a file that always answers 200 does not make the app install the same build over
  and over (`docs/RELEASE.md`, "The feed"). Before Squirrel's own request Mozel reads the feed
  once with `net.fetch` (no cookies of a page's, https only), to show the version on its way.
- One feed for users: the build's stable feed (`https://downloads.mozel.dev/mac/stable/feed.json`).
  Settings has no channel and no address field since 0.2.0. The alpha channel is for developers,
  followed by a run started with `MOZEL_UPDATE_FEED`; a profile that pasted an alpha address
  before keeps it only until the stable feed names a release at least as new as the running build,
  then it is removed from `settings.json` (`docs/RELEASE.md`, "Profiles that followed the alpha
  channel"). On the stable feed a pre-release tells Squirrel a version just below its release
  (`app.setVersion` around `setFeedURL`, put back at once), so that Squirrel takes the stable of its
  number; Squirrel still checks the downloaded bundle's id and code signature. The alpha address is a
  capability URL: `mac/alpha/<32 random hex>/feed.json` in the same public bucket, known only to the
  developer; whoever has the address can read the alpha builds, and nothing else (an alpha is signed and, once a Developer ID exists, notarized like a stable). The
  release script prints that segment once, when an alpha was uploaded, and masks it everywhere
  else; it never goes into a document, a commit or the stable feed. Changing MOZEL_ALPHA_PATH in
  `.env` is the way to revoke it (the old folder stays until pruned by hand).
- The release script (`scripts/release.mjs`) reaches the bucket only through `wrangler r2
  object …` with the user's one OAuth login (`wrangler login`); it reads none of wrangler's own
  files, holds no token, passes no credential, and runs wrangler with `WRANGLER_SEND_METRICS=false`.
  `.env` holds only names (the alpha segment, the notarytool profile, the bucket, the base) and is
  never printed. A dry run runs nothing that builds, sends or tags.
- An agent of the Agent Client Protocol's list that came only as a program (2026-11-20 to 2026-11-25,
  through an installer module since removed): no longer downloaded; what an earlier run unpacked stays in
  `<profile>/agents-bin/`, and Mozel starts it only if the user opens its preset in a terminal.

## Audit of 2026-11-12

Every file of the main process was read, the chrome page's code was searched for the places
where text could become markup, code or a request, and what looked wrong was tried on the
running app before and after its fix. `e2e/guard.spec.ts` holds the faults that can be shown
from outside: each of its tests failed on the code as it was before the audit, at the
line that names the fault.

How a row was checked: **unit** (a test in `tests/`), **e2e** (`e2e/guard.spec.ts`), **run**
(tried by a script on the built app, not kept as a test), **read** (seen in the code only).

### What a page could do to the browser

| Before | After | Why | Checked |
|---|---|---|---|
| A link whose scheme is named like a property every object has (`constructor://…`) went to another app without a question | Asked like any other; decisions live in maps | The lookup of "always allowed" found the object's own machinery | unit, e2e |
| "Always" for a scheme (`mailto:`) held for every site, and a frame inside a page could ask | Kept for the asking site and the scheme; frames cannot hand a link to another app | One yes on one site let every site start that app | unit, e2e |
| Any number of permission questions could wait per tab | Three; more are refused | A page could bury the sidebar | unit |
| Six `window.open` calls on load made six tabs | One question; a click or a key opens one tab at once | A new tab is for someone who asked | e2e (clicks, also inside a frame from another site); read (a key inside such a frame) |
| A page with `beforeunload` silently refused to be left, while the address already named the next page | "Leave this page?"; the address goes back to the page that is there | The address must name what is shown | e2e |
| `data:` and `blob:` frames inside pages were blocked | Shown; `file:` and the rest still refused | They are the page's own content (embeds, previews broke) | unit, e2e |
| An address in a state file or an export was loaded as it stood (`file:`, `chrome:`) | One gate for every load the app starts; a refused address is an error item | A file must not open what a page may not | e2e |
| Pop-out windows were built by hand on the default session; their own page was unguarded | `secureWebPreferences` on the tab's session; goes nowhere, opens nothing | One helper builds every window (Renderers) | read |
| A pop-out's title was whatever the page called itself | `host · title` | The page chooses its title | e2e |
| A site that asked for a client certificate got the first one in the user's store | None | An identity is not handed to whoever asks | read |
| The little window's strip had no navigation block of its own | Never navigates, opens nothing | Same as the main window's chrome page | read |
| Downloads carried no mark of where they came from | Quarantine on macOS, Mark of the Web on Windows | Gatekeeper and SmartScreen look only at marked files | e2e (macOS), read (Windows) |
| A favicon was read to its end before its size was checked | Read up to 128 KiB and given up | A page names any address as its icon | unit |

### Private spaces

| Before | After | Why | Checked |
|---|---|---|---|
| A permission answered in a private space was written to disk, and a stored yes applied inside | Asked every time, never kept | The site's name must not outlive the space | unit, e2e |
| A tab moved into or out of a private space kept its session | A new view in the session of where it is; the page loads anew | Cookies and logins crossed the edge | e2e |
| A popup that came while another space was open landed there, in the private session, and went into History | It belongs to its opener's space | A private page's popup is private | e2e |
| A link, an image or a search opened from the menu of a private page in a window of its own opened in the open space | In the page's space | Same edge | e2e |
| A private tab's icon was fetched through the persistent session | Through its own | A cache entry on disk named the site | read |
| A closed private tab or split could be reopened into an ordinary space once its space was gone, and was listed elsewhere | Named and reopened only while its space is the open one; gone with the space | "Reopen" carried a private address into History | unit, e2e |
| A removed private space's session stayed in memory until quit | Cleared at once | Nothing is left behind | e2e |
| Zooming a private tab wrote its host into `settings.json` | Not remembered | Same | e2e |
| What was typed in the palette in a private space went to the search engine for suggestions | Not sent | Same | e2e |

### Passwords

| Before | After | Why | Checked |
|---|---|---|---|
| A login for `example.com` was offered on any host that ended the same, either way round, on http as on https; with no login named the first was filled; the host came from the address the tab was sent to | Own host first, others marked and never filled unpicked, https logins held back on http, matched against the page that is there and again at the fill | A page under a shared name (`someone.tumblr.com`) or an http copy got the login | unit, read (wiring) |
| A host typed with a port never matched | Kept without scheme, user, path, port and `www.` | The login could not be used | unit |
| A capture read the host after the form: a page that had left gave the next page's name | The host is read first; if the page leaves, nothing is kept | A password under the wrong name is offered on the wrong site | read |

### Files and imports

| Before | After | Why | Checked |
|---|---|---|---|
| An imported export's settings were applied as they stood, save for the presets: the update feed, the downloads folder and "do not ask", the notes folder | Only how the app looks and behaves, each value checked; the state is written as Mozel writes one | A file from elsewhere decided what is fetched and where files land | unit, e2e |
| JSON files were written 0644: readable by other accounts wherever the folders above let them in | 0600 in a 0700 folder | They hold history, tabs, hosts of logins | unit, run |
| A file that was not JSON was read as "nothing there" and written over by the next save | Moved aside first | A crash mid-write cost every tab | unit |
| Ids and icons from a state file were taken as they stood (`__proto__` as an id; an address as an icon, fetched by the chrome page whenever the row was drawn) | Ids of Mozel's own form; icons that are pictures | A file reached the page's prototype and its network | unit, e2e |
| History kept titles and addresses of any length | 300 and 8192 characters, also for what is loaded or imported | A page chooses both | unit |

### Terminal, editor (until 2026-11-25), git

| Before | After | Why | Checked |
|---|---|---|---|
| "Changes" ran what the repository's configuration named: a file-system monitor, an external diff, a text converter, a clean filter, and a fetch through a program for a "partial clone" | None of them; a filter that was left out is named in the view | Looking at an unpacked archive ran its programs | unit, e2e, run |
| Several lines pasted from a page's selection ran one by one where the program had not asked for bracketed paste | Asked first | A selection can hold lines the page did not show | e2e |
| A terminal whose folder was gone ended at once (exit 1) | Starts at home | A restored terminal was an empty pane | e2e |
| Text that was not UTF-8 was opened with holes and a save wrote the holes back | Not opened, and it says why | Shift_JIS files were destroyed | e2e |
| A file with Windows line endings was rewritten with `\n` on a save, and counted as changed for good after the first key | Its line endings are kept; an undone edit leaves it clean | A one-line fix became a whole-file diff | e2e |
| A session's last lines dropped every finished line: the `\r` of `\r\n` was read as "start the line again"; `ESC 7` and its kin were left in the text | Finished lines are kept; every escape is taken out | The Sessions card, the Wall and notifications showed unfinished lines only (a prompt, mostly) | unit, run |
| A hook-log line cut at a read boundary was lost | It waits for the next look | A missed "needs you" | unit |
| The editor's menu checked "inside the folder" by prefix | By path | A sibling folder with a longer name passed (reveal and copy only) | read |
| No page of an extension's popup could follow another | It can, within the extension | `URL.origin` is "null" for that scheme outside a browser | read |
| A long folder path made the Sessions drawer scroll sideways | It wraps | A panel has one direction to scroll in | e2e |

### The app's own doors, and what it sends

| Before | After | Why | Checked |
|---|---|---|---|
| A packaged build honoured `MOZEL_DEV`, the scripted self-check and `--remote-debugging-port` | Development mode from source only; it quits when given a debugging switch; the self-check only looks, on an empty profile | Another program could drive a signed Mozel and read what only it may read | run (a copy of Electron under another name; not a real package) |
| Spell checking was on everywhere: on Windows and Linux Chromium fetches its dictionaries from a Google server | On macOS only (the system's own) | Mozel makes no request the user did not ask for | read |
| Suggestions went out through Node's `fetch`, past the system's proxy | Through Chromium's network stack, in a memory-only partition | Behind a proxy they came from the user's own address | unit, run |
| The update feed could be `http:` | https only | It names the next build | read |

### Not changed: open points

- **Passwords**: logins saved before this audit count as saved on https: on an http page (a
  router) they are held back until saved again from that page. Filling asks for no proof.
- **Leaving**: quitting does not ask a page that has unsaved changes (closing its tab does).
  There is no "you are in full screen" hint. Sites that ask for a name and password in the
  browser's own dialog (HTTP auth) cannot be used.
- **The seal on Windows and Linux**: the archive is the only place code is loaded from, but it
  is not checked against a hash there.
- **Downloads**: a page can start several in a row; each asks where to save (the default) or
  lands in the downloads folder, marked. `DownloadItem.hasUserGesture()` would tell the ones
  nobody clicked for.
- **New tabs**: the rule "one per click or key, within five seconds" is a first value. A tab
  that "Allow" opens after the question has no tie to the page that asked (a sign-in window
  opened that way cannot answer its opener); with "Remember" the page's next try opens as usual.
- **Permissions**: in a private space a permission is asked each time it is needed (a video
  call may ask more than once); keeping answers in memory for as long as the space lives would
  be gentler. A permission asked by a frame from another site is asked, and kept, under the
  frame's site, not the page's.
- **A folder's own git filters** are never run by "Changes". A switch to trust a folder would
  let them.
- **The chrome page fetches pictures itself** for the reader view and Markdown previews (https,
  no cookie, no referrer). Fetched by main like icons, the page would need no network at all.
- A local HTML file cannot be opened: `file:` is refused in tabs by design, although the
  package declares Mozel a viewer of HTML documents (macOS asks that of a default browser).
- Paths dropped on a terminal are quoted for a POSIX shell on Windows too.
- `npm audit`: nothing in what ships; ten moderate findings in the lint toolchain.

### Decided the same day

Five of the open points were fixed the same day. Checked as above; **pack** means a trial
package built into a temporary folder with an ad hoc signature and run there.

| Before | After | Why | Checked |
|---|---|---|---|
| Electron 45.2.3 | 45.3.1 (Chromium 156.0.8078.96) | Chromium's fixes come only this way | the whole battery ran on it |
| The packaged app's code was a plain folder | One archive, sealed on macOS; nothing but the archive is loaded | Code changed on disk ran with the app's key to the keychain | unit, pack: one bit changed in the main code or in the header and the app does not start, one bit in the chrome page's script and it ends when the page is read; code planted beside the archive is not run; a restored terminal starts its shell. The Windows and Linux layouts were built, not run |
| Cookies lay in the profile as plain text | Encrypted with a key from the system keychain in a packaged build; a build that cannot read them keeps out of that profile | Another program of the same user could read every session | unit (the profile rule); pack, with the mock keychain: the cookie's value is in the store's file from a build from source and not from the package; a profile goes from plain to sealed with its cookie kept, and the other way loses it; a build from source given a marked stand-in profile used the folder beside it, said so once, and left the marked one alone. Not tried: the real keychain (its question at the first start of a package), the real profile |
| A password was copied at a click, and stayed on the clipboard | Touch ID first, once a minute; off the clipboard after a minute and at quit | Whoever reached the unlocked Mac could read every password | unit, e2e (`passwords.spec.ts`, with stand-ins for Touch ID and the clipboard); the system's own sheet was not brought up |
| Closing a tab threw away what its page had not saved | The page is asked, and "Stay" keeps the tab | A form half filled in was lost at ⌘W | e2e |
| Suggestions were on from the first start, and Settings had no switch for them, though it was written that it had | Off until turned on; the switch is in Settings › General and says what is sent; an old settings file's "on" is not taken | Every word typed went to the search engine before Enter | unit, e2e |

Saving a login from a page, sealing it on disk, filling it on its own page only, copying it
and finding it again after a restart are held end to end by `e2e/passwords.spec.ts`.

## Audit of 2026-11-27

The aim: the password store above all must be solid (nothing else must be able to read it), by
the practice of software like this. References: Electron's security checklist (its
twenty items, read on electronjs.org the same day), Electron's `safeStorage` page, and OWASP ASVS
where it speaks to a desktop app (stored secrets, data at rest, what reaches logs, configuration).
Checked as in the audit of 2026-11-12: **unit**, **e2e**, **run** (a script on the built app with a
test profile and the mock keychain, not kept as a test), **read**. Every fix below has a test that
failed on the code before the audit: at the named line where
it can be shown from outside, and at the import of the new rule where it cannot (the source
checks in `tests/lent-tab-logins.test.ts` were also run there without that import: all three fail
at the line that names the missing check).

### Fixed

| Before | After | Why | Checked |
|---|---|---|---|
| A proof (Touch ID) held for its minute whatever happened: nothing ever called `Unlock.lock()`, although its comment said the app did | It ends when the screen locks or the Mac sleeps (`lockWithSystem`) | The proof is about the person at the keyboard; one who left and the one who opened the Mac again are not the same | unit; e2e (`passwords.spec.ts`: `lock-screen` and `suspend` emitted, each next copy asks again; on the code before it fails at "Expected length: 3, Received length: 2") |
| A saved login was filled into a tab lent to an agent from the key's menu, the palette or `pw:fill`, and "Save Password from This Page" read such a tab's form; only autofill left those tabs alone | No fill into, and no save from, a tab lent to an agent; autofill also asks again at the pick (`holdsLogins`) | The agent reads that page, presses in it and may run scripts in it: a password put there is the agent's | unit (the rule; the three ways in, read from the source) |
| The chrome session gave the clipboard to every document on it but a page an agent made (`mozel-page:`), by a rule that named what it refused | Only Mozel's own page (`mozel://app`) gets the clipboard, and the microphone while a dictation listens; everything else nothing (`main/chrome-permissions.ts`) | Deny by default; a copied password stands on the clipboard for a minute. No way was found for another document to come about there (the frames are sandboxed, `frame-src mozel-page:`): hardening, not an open hole | unit; run (the chrome page still reads and writes the clipboard, `permissions.query` says granted); e2e (`t3-chat.spec.ts`: a framed agent's page still reads nothing; `t3-conversation.spec.ts`: copying still works). The handler before was read, not run: it imports Electron, which a unit test cannot |
| The crash log was 0644 in a 0755 folder (inside the 0700 profile) | 0600 in 0700, also for a log an older run left | Every other file of the profile is the owner's alone | unit (fails before: 493 !== 448); run |

Each row was fixed in a change of its own, with its test.

### What was measured

- **On disk** (run: a test profile, a login and a card saved, the login filled into its page and
  the form sent, the app quit, then every file of the profile read). Neither the password nor the
  card number was found in clear anywhere, in UTF-8 or UTF-16: not in Chromium's stores, the
  caches, the state, the history or the logs. `passwords.json`, `cards.json`, `state.json`,
  `history.json` and the rest of Mozel's files are 0600; Chromium's own folders are 0700 and its
  files 0600. Open to the group and others, inside the 0700 profile: `DevToolsActivePort` (0644,
  written because the check ran under Playwright), a preload's code cache (0644), and the crash
  log and its folder (fixed above). No `Crashpad` folder: no crash dump is written.
- **What stays in clear on purpose**: hosts and usernames of logins, the hosts said Never for, a
  card's network, last four digits, expiry and nickname. They are what the lists show without
  the Keychain. Chromium's own password store keeps origin and username unencrypted too (by its
  schema as remembered; not looked at here).
- **Each sealed store** (read): logins, cards, the hosts' keys (`host-keys.json`), T3 Code's
  and Orca's pairing (`t3-link.json`, `orca-link.json`; Paseo's `paseo-link.json` of before 2026-11-28 is left unread) and the
  keeper's key (`keeper/key.sealed`) go through `safeStorage`, whose key is an item of the
  login Keychain under the app's name (not looked at: no real Keychain was opened); written whole (a temporary file, then a rename) at 0600. Electron's page:
  the Keychain "prevents other applications from loading them without user override", and the
  app must be signed for the item to stay its own across updates.
- **What a renderer gets** (read, and pinned in `tests/validate.test.ts`): no answer carries a
  kept password; Copy goes main to clipboard after the proof; a fill goes main to page as a JSON
  literal; a card's number is shown after the proof and hidden again by the page after a while.
- **Agents and the door** (read): no tool of the door, of the agent browser or of page reading
  reaches the password store. The agent browser's page tree shows a password field's value as
  `•••`; an element sent to a conversation drops the `value` of every input but a button's, the text of a text area, and attributes named like
  secrets; agents' tabs are in a profile of their own without the user's sign-ins (and, now, no
  saved login). Pictures of pages (thumbnails, the stage's glide, the mirror material) stay in
  memory and go to Mozel's own pages only; a password field draws dots in them.
- **Extensions** (read): no API of `electron-chrome-extensions` names Mozel's stores; an
  extension with host permissions reads what a page shows, filled fields included, as in Chrome
  (the question before it is added says so).
- **The door** (read): `127.0.0.1` only, a `Host` of `127.0.0.1` or `localhost` with a port
  (a DNS rebinding name is refused), any `Origin` or `Sec-Fetch-Site` refused but the user's own
  sign-in page, tokens and hook ids compared in constant time. **The keeper** (read): a socket of
  0600 in a 0700 folder, both sides prove the key with an HMAC over two fresh nonces before
  anything else is said.
- **The Electron checklist**, item by item (read): no Node in any renderer; context isolation and
  the sandbox everywhere (one helper builds every `webPreferences`); a permission handler on every
  session; `webSecurity` never off; a CSP on every local page, the chrome's `script-src 'self'`;
  no insecure content, no experimental or Blink features, no `<webview>`; navigation and new
  windows handled on every `webContents` by the safety net; `shell.openExternal` only after the
  user's answer or for an http(s) address the user chose; IPC senders checked by origin and by
  `webContents`; custom protocols instead of `file:`; fuses as below; no raw IPC on the bridge.
- **Fuses** (read, `scripts/package.mjs`): RunAsNode, `NODE_OPTIONS` and `--inspect` off,
  cookie encryption on, the code from `app.asar` only, its integrity checked on macOS, the extra
  `file:` privileges off. Hardened runtime on every signed binary.
- **Dependencies**: `npm audit --omit=dev` found 0 vulnerabilities. Electron is 45.3.1; the
  newest stable on npm is 45.5.0 (2026-11-24), five releases later.

### Left open

- **Electron 45.3.1 → 45.5.0.** Chromium's security fixes come only this way. Recommended now,
  with the whole battery after it.
- **Linux without a keyring.** There `safeStorage` falls back to a fixed key that every copy of
  Chromium knows (`getSelectedStorageBackend()` says `basic_text`): the stores are then not
  sealed, though Settings says they are. Mozel does not look. Recommended: refuse to keep a
  password, a card or a host's key on `basic_text` and say why (a change Linux users would see;
  not tried, Mac first).
- **`disable-library-validation`** in the app's entitlements lets the main process load native
  code that is not signed by the same team. node-pty is signed with the app's identity, so with a
  Developer ID it should not be needed. Recommended: drop it with the first Developer ID build
  and check that a terminal still starts.
- **DevTools on Mozel's own pages in a packaged build.** `webPreferences.devTools` is on for every
  `webContents`; only the menu decides that the chrome page's DevTools are for development. With
  them open, a person at the keyboard could call the bridge (a copy and a Show still ask for the
  proof). Recommended: `devTools: false` for the chrome pages of a packaged build.
- **The password channels from every one of Mozel's pages.** `pw:*` and `card:*` are taken from
  any trusted chrome `webContents` (the ask view, the fill list, the palette, the conversation
  window), though only the main page uses them. Narrowing them to the main page would take a
  fault in a smaller page out of reach of the list of logins.
- **Filling asks for no proof** (as decided on 2026-11-12) and **one proof lasts a minute**. A
  fill puts the password only into the page it was saved for, and nothing shows it; a proof per
  fill (Touch ID at each pick) would be stricter and slower. Recommended: keep as it is, or make
  it a setting if the stricter way is wanted.
- **The clipboard.** A copied password is not marked as concealed for clipboard managers
  (`org.nspasteboard.ConcealedType`): Electron's clipboard writes text, or one raw format by
  itself, by its documentation as remembered; not tried. Worth trying: if both can
  stand together, clipboard managers that honour the mark would not record the password.

## Review checklist for every change
- Does it create a `webContents`? It must use `secureWebPreferences()` and register with the
  security policy.
- Does it add a session that shows web pages? It gets the door's second guard
  (`hardenWebSession`, or `guardDoor` in `main/sessions.ts`), and any request check goes through
  `addRequestCheck` (`main/request-checks.ts`), never a listener of its own, which would
  replace the others.
- Does it start a conversation's program? Only through the engine's `session()`, which ends
  what the conversation's lock names first and writes the new one.
- Does it add an IPC channel? Add the type in `shared/ipc.ts`, a schema, and a test for the schema.
- Does it render text from a page or a process? `textContent` only.
- Does it touch the file system or spawn a process? It must be reachable only from the chrome page
  and only with user intent behind it. A program run in a folder the user opened runs nothing
  that the folder names.
- Does it open a page, a tab or a window for an address? Through `TabManager.navigate` or
  `openInNewTab`, with the id of the tab that asked.
- Does it keep something about a page (a decision, a zoom, an icon, a closed tab, a typed word)?
  Say what happens in a private space, and test it.
- Does it read a file that Mozel did not just write (a state file after a crash, an export, a
  log)? As data: every value checked, nothing in it decides what runs or where files go.
- Does it add a web session? It gets the security-key card's account chooser too
  (`securityKeys.attach`, `main/webauthn.ts`); without a listener Electron cancels such a request.
- Does it let an agent open or reach a page? Only in a tab lent to its own conversation, in that
  conversation's profile, asked in Mozel's card first (`browser_open`), never the user's
  profile.
