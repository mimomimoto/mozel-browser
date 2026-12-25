# Mozel — security design

This file says what Mozel protects, from whom, and how each control is built, so that a change can be judged against it.
How to report a problem is in [SECURITY.md](../SECURITY.md).

## What is protected, and from whom

Protected:

1. The user's machine. A terminal runs the user's shell and a board writes its file; these are the most powerful parts of
   the app and stay out of reach of web content.
2. Browsing data: cookies, storage, history, saved logins and cards, remembered permissions.
3. The truth of what the chrome shows: addresses, titles, questions.

Against:

- A web page that tries to reach Node, the preload, IPC, the file system or a terminal; to pass for Mozel's own interface;
  or to abuse permissions, popups, downloads or links to other apps.
- An extension that asks for more than its manifest, or in another's name.
- A file or folder from somewhere else (an unpacked archive with a `.git` inside, an export, a state file): it is read as
  data and decides nothing on this machine.
- A dependency that was tampered with, and an engine that is out of date.

Not against another program of the same user, who can read what the user can, nor against somebody at an unlocked machine.
What Mozel does not give another program is itself as a tool ("The app's own doors"). The shells, agents and hosts run with
the user's rights by design.

## Controls

### Renderers

- `app.enableSandbox()` before `ready`. One helper, `secureWebPreferences()` (`src/main/security.ts`), makes every
  `webPreferences`: `sandbox`, `contextIsolation` and `webSecurity` on; `nodeIntegration`, insecure content, experimental
  features, `<webview>` and navigation by drop off. `tests/devtools-rule.test.ts` holds every `webPreferences:` in
  `src/main` to it.
- A web tab has no preload of Mozel's. The one script registered for the web session is the extension package's preload, in
  a copy that does nothing outside an extension's own pages and workers ("Extensions").
- Mozel's own pages have one preload with two functions, `invoke` and `on`, over an allowlist of channels. DevTools are off
  in them in a packaged build. No page of Mozel's is given the camera or the microphone.
- `web-contents-created` puts the navigation policy, the window-open handler and a denial of `will-attach-webview` on every
  `webContents`, whoever made it. This is the net under the explicit wiring.

### Origin separation

- The interface is served from `mozel://app` by a protocol handler on the chrome session only (`src/main/protocol.ts`):
  files under `dist/renderer`, after a normalised prefix check, with `nosniff` and a CSP: `default-src 'none'; script-src
  'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'none';
  frame-ancestors 'none'; base-uri 'none'; form-action 'none'`. Inline styles are for xterm.js and CodeMirror. Pictures may
  come from https for the reader view and Markdown; they are asked for without a referrer, from a session in memory. The
  page inserts no markup it was given (`textContent` only) and never leaves `mozel://app`.
- Web sessions (`persist:web`, `private-<id>`) have no `mozel:` handler. Theirs is `mozel-page://<key>/<path>`, for files of
  this Mac: pages an agent made and files the user opened by their path ("Local pages").
- Icons are fetched by main (pictures only, read up to a limit, through the tab's own session) and reach the interface as
  `data:` addresses.

### IPC

- `IpcRouter` (`src/main/ipc.ts`) refuses a message whose sender is not one of Mozel's own pages, by `webContents` and by
  the frame's address, then checks its payload against the schema in `src/shared/ipc.ts`. Handlers get typed data only.
- A conversation is a page of its own and shows what an agent wrote. It may call what a conversation needs and nothing else
  (`CONVERSATION_CALLS`, `src/shared/conversation-pane.ts`): it changes no setting, reads no password and no history, and what
  it opens is opened under the rules that hold everywhere. `tests/conversation-calls.test.ts` holds the list to what its code
  calls. A page answers only what it was asked itself.
- A question is answered only from the view it stands in, with one of the answers it has.
- Messages from main go to Mozel's own pages only, never to a tab. With several windows each hears what is about its own
  ("Windows").
- Ids are 1 to 64 characters of `[A-Za-z0-9_-]`, without `__proto__`, `constructor` and `prototype`. Colours are `#rrggbb`
  or nothing; no renderer's text becomes a stylesheet.
- A program in a terminal may write the clipboard (OSC 52) while its terminal has the keyboard; a request to read it is
  never answered.

### Navigation and popups

- A tab goes to `http:`, `https:` and `about:blank`, to a page of an agent's folder within that folder's key, and to a
  `blob:` address of the origin that made it. Everything else is refused (`src/main/policy.ts`). A frame may also show what
  its page made (`about:srcdoc`, `data:`, `blob:`). Redirects follow the same rules, and so does every load Mozel itself
  starts, whatever it came from.
- A link to another app (`mailto:`, `tel:`, …) is asked about, naming the site that asks; "Always" holds for that site and
  that scheme. A frame may hand one over only for a press, under the name of the site whose document asks. A remembered no
  holds for what a page tries by itself; a link the user presses is asked about again. Schemes that mount a disk or run what
  they name (`afp:`, `disk:`, `shell:`, …: Chrome's list and two more) are never handed over, typed or pressed.
- A page opens one new tab per click or key within five seconds; one that opens tabs by itself gets a question beside its
  address. A popup belongs to its opener's space and keeps its opener.
- A page may ask to be kept (`beforeunload`): the user answers beside its address; a page that says nothing for three
  seconds is closed.
- A site that asks for a client certificate gets the one the user picks on a card, or none
  (`src/main/client-certificate.ts`). A server that asks for a name and a password itself is answered on a card too: only
  the site the tab is at, or a proxy, may ask, and nothing is kept beyond the engine's memory.

### Permissions

- Asked on a card beside the address of the page that asks, begun with the site's name, shown only while that page is in
  view, refused after 60 seconds on screen. Allowed without a question: full screen, writing text to the clipboard after a
  press, persistent storage, a screen wake lock (`AUTO_ALLOW`). Unknown permissions are refused; three questions wait per
  tab at most.
- A yes without "Remember" holds while the page stays. In a private space nothing is remembered and no stored answer
  applies.
- Camera and microphone are asked about apart. After the user's yes macOS is asked as well (`src/main/system-access.ts`).
- Sharing the screen shows Mozel's own list of screens, windows and the page's tab (`src/main/display-share.ts`).
- Devices (HID, USB, serial, Bluetooth) are refused to web pages. Mozel's own page gets the clipboard and a security key's
  FIDO interface; never the microphone or the camera (`src/main/chrome-permissions.ts`).

### Downloads

- Main decides the place: the system's dialog or the user's folder. Mozel never opens a downloaded file; it offers to show
  it in the Finder. A finished download is marked as coming from the web, so that Gatekeeper looks at it.

### Saving from a conversation

- `chat:save` (`src/main/chat-save.ts`): the page says what to save, never where; the system's dialog in main says that. A
  picture is saved only when its first bytes are one of the kind it says; one of the web is fetched by main (https, no
  cookies, a size limit) only once it is shown. A block of shell is never made runnable, and a cell a spreadsheet would read
  as a formula is quoted.

### Local pages

- Tabs never load `file:`, and no page leads to a file. An HTML file an answer names is served by `mozel-page:`
  (`src/main/pages.ts`) from the folders of that conversation only: its project, its own folder, the project's worktrees.
  The file and the folders are read through every link first; a page elsewhere is refused and shown in the Finder.
- Such a page runs its scripts in a sandboxed renderer under a CSP without any network, frames or forms, and goes on only
  to pages of its own folder. Other files (Markdown, pictures, text) named by their whole path are shown under a key that
  allows no script.
- What a CSP leaves open is closed by a second rule beside it, Chromium's `Connection-Allowlist` with the page's own key
  and nothing else (`pageConnections`): names looked up ahead, pages fetched ahead, calls (WebRTC), and a page that leaves
  for a website by itself. It holds in the frames and empty windows the page makes, and in a page an agent shows inside a
  conversation, which runs without a press. `tests/local-links.test.ts` holds the words of the rule; it is tried against
  each of those ways before a release.
- A link the user presses in such a page is opened by Mozel, not by the page (`src/shared/local-links.ts`): at once when the
  address stands in the page's file as it is, and after a question that shows the whole of it when a script put it
  together, since it may hold what the script has read. A page that leaves by itself ends on a card that names the address;
  its button goes there.
- A path or `file:` address the user types or pastes (the address field, Paste and Go) opens the same way
  (`src/main/app/local-files.ts`). A page from a folder of no project runs alone: its CSP adds `sandbox` without
  `allow-same-origin`, so it draws the pictures, styles and scripts beside it and can read none of them, as a browser opens
  a local file, and still has no network. It gets no window of its own, and of what a page may ask for, a page of this Mac
  gets the full screen alone. A kind Mozel does not show goes to the system's app for it, and one the system would run is
  only shown in its folder.
- A folder opened so in a private space is kept in memory; its key is written to disk only once something that is written
  there names it (a bookmark, a tab moved out of the space).

### UI truthfulness

- Titles and addresses are inserted as text. An IDN host that holds `xn--` labels is shown in ASCII.
- A question shows the origin that asks and goes when that tab navigates or closes. It is never put where it cannot be seen:
  with the sidebar away the window brings it out.
- A window that holds one page is titled `host · title`; a split's panes each show their host. The host stays in the bar
  while a link's address is shown behind it.
- Every colour scheme, generated ones too, is held to one contrast table (`tests/contrast.test.ts`).

### Extensions

- **Three ways in, each the user's act**: from the extension's page in the Chrome Web Store, from another Chrome-family
  browser on this Mac, or as a folder. The user sees what it asks for first. Extensions do not run in private spaces and
  load without access to files.
- **From the store** (`src/main/extensions.ts`, `src/main/crx.ts`): the file is fetched from Google's update service over
  https, its signature and id are checked, its archive is unpacked with nothing in it trusted. Once a day the ids and
  versions are sent to ask for newer ones (a switch turns that off); one that asks for more waits for the user.
- **From another browser** (`src/main/extension-copy.ts`): copied from that browser's profile with no link followed out of it
  and with limits on size and depth. Nothing checks a signature then, and the question says where the files come from. Its
  id is kept where its manifest carries the key for it.
- **More of the API, from a package.** `electron-chrome-extensions` gives extensions `tabs`, `windows`, `contextMenus`,
  `cookies`, `notifications`, `webNavigation` and the button's state. It takes a caller's word for which extension it is, so
  every message on its channels passes `src/main/extension-guard.ts` first: the frame or worker that sent it must be the
  named extension's own.
- **Its own pages.** A page or a popup of an extension leads to the extension's other pages, in place or in a tab
  (`src/main/policy.ts`). No web page and no other extension leads there.
- **Its script beside web pages.** The package registers a preload for every frame and service worker of the web session. As
  it comes it leaves a web site's service worker with a way to its channels; so the build writes a copy that looks whose
  world it is first (`scripts/build.mjs`), and Mozel registers that one.
- **Requests.** Electron leaves the extensions' `webRequest` and `declarativeNetRequest` without effect while the app itself
  listens to a session's requests, as Mozel does. So the first time an extension that needs them is loaded, Mozel's
  listeners on the web session go (`src/main/request-checks.ts`), and what they did is done by rules of the same engine
  (`src/main/request-path.ts`, `src/shared/own-rules.ts`): trackers, the door's second guard, the client hints, the user
  agent at Google's sign-in. The rules lie in an extension of Mozel's own in the app's signed bundle (`src/own-rules`), with
  no code and no message channel; `tests/own-rules.test.ts` holds them to the JavaScript they stand for. If the engine's
  path cannot be taken, Mozel's listeners come back. The engine does not apply one extension's rules to what another
  requests by itself; such a request at the door's port is refused by the door.
- **Downloads** (`src/main/extension-downloads.ts`) go through Mozel's own list, under a name below the user's folder. An
  extension may fetch the web, its own data, and a blob of its own or of a site's page; never a file of this computer. It
  can remove only what it downloaded, which goes to the Trash.
- **Programs on this computer** (native messaging, `src/main/native-hosts.ts`), as in Chrome: the manifest must ask for it;
  the program is named by a manifest in Chrome's folders or in Mozel's profile that lists the extension; it is started
  without a shell and ends with the page or worker that asked.
- **What an extension can do to Mozel**: open a tab (an address a tab may show, never in a private space), bring one to the
  front, close one, add to the page's menu. It is given no permission beyond its manifest while it runs.
- An extension's popup runs in a view of its own and stays within its origin; it closes when the window loses the focus.
- Not there: `sidePanel`, `identity`, `userScripts`, `onAuthRequired`, tab groups, shortcuts; `tabs.move`, `duplicate`,
  `discard`, `highlight` and `captureVisibleTab`; a page of an extension inside a frame has only what the engine gives it.

### Private spaces, browsing data, imports

- A private space's tabs live on a session in memory, hardened like the shared one. They are not saved, not archived, not in
  the history; no zoom, permission or setting made there is kept; nothing typed there is sent for suggestions. What is
  opened from a private page stays in its space. Removing the space, or closing its window, clears the session at once.
- Imports read another browser's files through a copy and take http(s) addresses only; no request goes out for them. A Mozel
  export is read like a state file: of its settings only how the app looks and behaves is taken, never scripts, folders,
  keys or what leaves the machine.
- Settings › Privacy clears cookies, sign-ins, cache and site storage, and lists every remembered permission.

### Files on disk

- The profile is its owner's (0700); Mozel's files in it are 0600 and written whole. A file that cannot be read is moved
  aside, not written over. From a state file only ids of Mozel's own form, `data:image/` icons and addresses that pass the
  navigation policy are taken.
- A packaged build seals its cookies with a key from the Keychain and marks the profile. A build from source cannot read
  them and keeps a profile of its own (`src/main/profile.ts`).
- A project's picture is chosen in main's dialog or dropped, decoded within limits, and kept as a small PNG made anew
  (`src/main/project-icons.ts`); SVG is refused.
- Logs hold messages and stacks (`logs/crashes.log`) and nothing leaves the machine.

### The app's own doors

- Development mode exists only in a build run from source. A packaged app quits when it is started with a remote debugging
  switch, and `RunAsNode`, `NODE_OPTIONS` and `--inspect` are off in it. The scripted self-check runs in a packaged app only
  on an empty profile, and only looks.
- **The door** (`src/main/door.ts`, `src/shared/door.ts`) is the one listener Mozel opens: on `127.0.0.1`, closed unless the
  user turns it on in Settings › Agents. It answers `POST /mcp` (the Model Context Protocol) and serves one kind of caller:
  Mozel's own bridge for the agents of T3 Code and Orca, with a key of its own (`src/main/mozel-bridge.ts`, a 0600 file).
  Refused: another machine, a `Host` that is not this machine's name, every request that says it comes from a page
  (`Origin`, `Sec-Fetch-Site`), an unknown token, more than 256 KB.
- **Its second guard**: web sessions do not send a request to the door's port at all, by any name of this machine
  (`refusedForDoor`, `src/main/sessions.ts`).
- **What an agent is told through it**: the titles and kinds of open tabs (addresses without query and fragment), splits,
  projects, boards. Never a private space, a page's contents except in a tab lent to it, or the history.
- **What an agent may change through it** (`src/shared/mozel-mcp.ts`) is asked first, in Mozel's own card, naming the
  conversation and the whole address or command, with the keyboard on Don't Allow. "Allow for This Conversation" covers
  arranging the window until Mozel quits; closing a tab, running a command and running code in a page are asked every time.
  Calls are counted, and three refusals quiet a conversation. The conversation's name is the caller's own word: another
  program of the user's with the key can ask in its name, and only ask.
- **A tab lent to an agent** (`src/main/agent-browser.ts`) runs on a session of that conversation's own, without the user's
  cookies, sign-ins or extensions. The agent's tools act in an isolated world and with real input, on http(s) addresses only.
  The page shows who drives; Stop and Take Over are the user's at any time, and no tool acts while the user has the tab.
  Windows such a page opens belong to the same conversation. "Keep Sign-ins" puts that session on disk, for that
  conversation alone. A page that asks for a file gets none from an agent: which files go to a site is the user's to
  choose.

### Signing in: what pages are offered

- Pages are offered WebAuthn, with Mozel's own card while a key is waited for ("Security keys"). FedCM is left out: Mozel has
  no chooser for it (`src/shared/web-features.ts`).
- Google's sign-in hosts are told Electron's own user agent (`src/shared/own-agent.ts`); every other page a plain one, with
  the client hints of the engine (`src/shared/browser-identity.ts`). No other browser's name is used.

### Security keys

- Chromium does WebAuthn itself: it finds the key, checks the origin and answers the page. Electron shows nothing meanwhile,
  so a fixed script in the page (`src/shared/webauthn-page.ts`) tells main that a request waits, and main puts up the card.
  The script has no bridge; its notes are read as data, and the card's site is the frame's origin as main knows it. A page
  that fakes a note can only put up Mozel's card for its own tab.
- **A key's PIN.** Electron cannot pass one. Where a browser that can ask for a PIN would ask this key for it, Mozel does the
  request itself (`src/main/key-path.ts`, `src/main/fido/`). The PIN is typed into Mozel's card, used once to get a token
  from the key (CTAP 2.1), and neither is kept or logged. The origin is main's, the relying party id is checked against the
  Public Suffix List, and the answer is the key's own.
- A frame's request goes to Chromium first, which refuses one its page does not allow. A quiet request (passkeys listed under
  a field) reaches no key: Mozel has no such list and says so to the page.
- The key is reached through WebHID from Mozel's own page, which passes its reports on and gets no other device.
- `logs/security-keys.log` notes how a request went, for finding faults: never the site, an account, an id or a PIN, and
  nothing of a private window.

### Passwords

- Sealed with `safeStorage` (`src/main/passwords.ts`); hosts and usernames stay readable for the list. A password is opened
  for a fill the user picked, for a copy after Touch ID, and in main to tell whether a login that was just sent is new.
  Nothing is filled without a pick, and no answer to a page of Mozel's carries a kept password.
- A page is offered the logins of its own host; one of another host of the same registrable site is marked and never filled
  unpicked (`src/main/password-match.ts`). A login saved on https is held back on http. The match is made against the page
  that is there, and again at the fill.
- One Touch ID holds for a minute and ends when the screen locks or the Mac sleeps. A copied password leaves the clipboard
  after a minute and at quit.
- A tab lent to an agent is given no login and none is read from it.
- An imported CSV is read in main; only address, username and password are taken, and Mozel offers to put the file in the
  Trash.

### Autofill

- One fixed script stands in each document of a tab, in an isolated world where Electron has one
  (`src/shared/autofill-page.ts`). It keeps what the user typed (trusted input only), never a security code, and answers
  only when main asks. The host of an offer is the frame's own as main reads it.
- "Save password?" comes when a sign-in has gone through, never in a private space, in an agent's tab, on plain http, or for
  a host the user said Never for. The password stays in main until the answer.
- Logins and cards are listed under a field after the user put the keyboard there, in a view of Mozel's own; a pick fills
  them. A card asks for Touch ID first, goes only into https frames of the field's own origin or the page's, and its
  security code is never kept.

### Tracker blocking and search suggestions

- A built-in list is held back on the web sessions (`src/main/blocker.ts`); a page itself never is, nor a site's own hosts.
  Nothing is fetched for it, and a site can be let through.
- What is typed in the address field or the palette goes to Google's suggest endpoint, never an address and never from a
  private space; main decides both (`src/main/suggest.ts`), on a session of its own without cookies.

### Windows

- Every window is made like the first. A call that names a tab, a split or a space another window shows is refused
  (`src/shared/window-spaces.ts`), and a handler runs as its sender's window. A space is shown in one window at most.
- A private window has a private space of its own. Closing it ends its terminals and clears its session; it is never
  written to disk.

### Pages: reader view, swipes, pictures

- The reader view, picture in picture, the swipe between pages, the element an agent is shown and the marks on a page are
  fixed scripts in isolated worlds. What they answer is checked as data; none of them gives a page a way to Mozel, and no
  markup of a page reaches the interface.
- The pictures that stand in while the window moves are kept in memory. Diagrams are drawn by Mermaid in a
  hidden window without a network and shown as pictures (`src/main/diagrams.ts`).

### Terminal and boards

- Only Mozel's own page makes, writes to or ends a terminal. Text pasted from a page has its control characters taken out,
  and several lines are asked about first. "Run" on a block of an answer runs on that press alone, in a terminal the user
  sees.
- What a terminal shows is a program's: it is drawn as text, and a reply meant for an agent is refused when the shell's
  prompt is what waits there.
- A board tab reads and writes the one file its item names. A file named in a conversation or a terminal opens in the app the
  system has for it; one that the system would run, install or follow is shown in its folder instead
  (`src/shared/launchable.ts`).
- Looking at a repository runs git without what its own configuration names: monitors, hooks (set in the configuration
  too), external diffs, text converters, filters, merge drivers, signature programs and transports, and none of its
  submodules' either (`src/main/git.ts`). Programs under names of the repository's choosing are looked up before each
  command that could start one; past 300 submodules, what is changed inside them is left alone. Every reader goes through
  that file, and `tests/git-programs.test.ts` calls each on a repository that names them all. Git commands that change
  something run on the user's press, with the repository's hooks, as they would in its terminal (`src/main/git-write.ts`),
  on names Mozel made or git gave.

### Conversations with agents

- A conversation's words, titles, commands and paths are data: Markdown is drawn by Mozel's own renderer, a picture of the
  web stands as a press that names its host, a link opens under the navigation policy.
- What a page or a terminal's menu puts into a conversation's field is sent only by the user. A page has no channel to a
  conversation. Before a part of a page is handed over, typed values, handlers and attributes named like secrets are taken
  out (`src/shared/page-element.ts`).
- A question about a page is told the page's title, address and readable text, for that question and that conversation only,
  fenced and marked as data from the web.
- Output of commands that print secrets by nature is not kept (`src/shared/secret-commands.ts`), and a commit or push is
  looked through for keys first (`src/shared/secret-scan.ts`).

### How far an approval reaches

- An approval holds for this call, or as far as the host offers and the user presses: in T3 Code for the session, or always
  where T3 offers that (`src/shared/approval-reach.ts`); in Orca by Orca's own choices. Mozel remembers no approval itself.

### The link to T3 Code

- Mozel is one more client of the T3 server on this Mac (`src/main/t3/`); off by default. The address comes from T3's own
  record and is taken only when it is a loopback one.
- A one-time code is exchanged for a token bound to a key of Mozel's own (DPoP), for the scopes that reading and acting in
  threads and source control need, never T3's settings, files or terminals. Token and key are sealed together with
  `safeStorage`; where the Keychain cannot seal, pairing is refused.
- The link lives in main. No page, extension or preload gets the credential or the socket. Mozel writes only on the user's
  press, with one exception: a quick chat's web search and fetch are allowed, once each.

### Secrets an agent asks for

- A value an agent asks for through T3 Code is typed into a card and passed to T3 once, over a channel of its own. It is kept
  in no draft, file, log or conversation, and an error never quotes it. It is the user's value for their agent, not an AI
  credential.

### The link to Orca

- Mozel is one more paired device of Orca's runtime on this Mac (`src/main/orca/`); off by default. Only an access link for
  this computer is taken, since pairing for the network would open Orca's listener to it.
- Every frame after the first two is sealed end to end (`src/main/orca/e2ee.ts`, checked against Orca's own test vectors)
  with Orca's key pinned. The device's token is sealed with `safeStorage`; it can be revoked in Orca.
- Mozel uses Orca's `workspace` methods on the user's press and never asks for `desktop-control` or `pairing-admin`. A new
  chat asks before it acts unless the user chose otherwise.
- Quick chats on Orca stand in an empty repository in Mozel's profile, added to Orca once.

### Orca's bots

- The same link and grants (`src/main/orca/bots.ts`). Mozel does with bots what Orca's own phone app does; connecting an
  account (Slack, Linear, GitHub, Google) stays in Orca, and Mozel sees no token of one. What a bot says is data; what it
  proposes happens on the user's press.

### AI only through a host; no AI credentials in Mozel

- Every AI call goes through the host the user chose, T3 Code or Orca (`src/main/mozel-ai.ts`): conversations, and Mozel's own
  uses (page questions, boards, helpers). Where the host is off or away, that is said and nothing else is tried.
- Mozel calls no model's API and starts no agent's program to get an answer. A conversation of no host can only be read
  (`src/main/agent/kept-threads.ts`), and says why (`src/shared/ai-rule.ts`).
- Mozel reads, keeps, forwards and checks no AI credential: no API key, no token, no login file, no Keychain item of a
  provider.
- `tests/ai-through-hosts.test.ts` holds all of this: no model API's host and no credential's name in the source, and a list
  of every file that may start a program, with its reason.
- One narrow use of the agents' own files: Mozel reads the folder and the time of each session from the logs the agents'
  programs keep on this Mac (`src/main/cli-sessions.ts`, `src/main/agent-logs.ts`), to offer those folders when a task is
  started. No message, no figures, no network. [PRIVACY.md](PRIVACY.md) lists the places.
- The hosts' pairing secrets are not AI credentials. They are sealed, and each is sent to its own host only.

### Supply chain and updates

- Few dependencies, pinned by `package-lock.json` and installed with `npm ci`; a new one needs a discussion. Chromium's
  security fixes come only with Electron, which is kept current.
- A packaged app runs code from one archive only, checked against a hash in its signed `Info.plist` on macOS; Windows and
  Linux have no such check. Cookies are sealed with a Keychain key. The hardened runtime is on, with leave to compile
  JavaScript and nothing beyond that: the app loads no code of another signer (`packaging/entitlements.plist`). An Electron
  downloaded for another platform is held against the checksums of the pinned `electron` package.
- The update feed is the one baked into the build, over https; no page and no setting can name another. Squirrel checks the
  update's bundle id and signature. `docs/RELEASE.md` says how a release is made.

## Known limits

- A page that calls `getUserMedia` with Chromium's non-standard `chromeMediaSource` inside its own click handler reaches the
  "share your screen" card and names the screen itself, without Mozel's list. Without a click it is refused.
- Filling a login asks for no proof; copying one and filling a card do.
- A copied password cannot be marked as secret for clipboard managers.
- A list is not placed under a field two frames deep, or in a tab that stands in a window of its own.
- Paths dropped on a terminal are quoted for a POSIX shell on Windows too.

## Review checklist for every change

- Does it create a `webContents`? Through `secureWebPreferences()`, registered with the security policy.
- Does it add a session that shows web pages? It gets the door's second guard (`hardenWebSession` or `guardDoor`,
  `src/main/sessions.ts`) and the security keys' account chooser (`src/main/webauthn.ts`).
- Does it look at the web session's requests, or change them? Through `addRequestCheck` (`src/main/request-checks.ts`), never
  a listener of its own, and with its rule in `src/shared/own-rules.ts`.
- Does it add an IPC channel? The type and the schema in `src/shared/ipc.ts`, and a test for the schema.
- Does it render text from a page or a process? `textContent` only.
- Does it touch the file system or start a process? Only from Mozel's own page, with the user's intent behind it. A program
  run in a folder the user opened runs nothing that the folder names, and it is listed in `tests/ai-through-hosts.test.ts`.
  Git goes through `src/main/git.ts`, and a new reader there is added to `tests/git-programs.test.ts`.
- Does it show a file of this Mac, or a page an agent made? With both rules of `src/main/pages.ts` on every answer, and what
  it leads to opened by Mozel.
- Does it show the user words that will be run or sent to an agent? What cannot be seen in them is refused or taken out
  (`src/shared/unseen.ts`).
- Does it open a page for an address? Through `TabManager.navigate` or `openInNewTab`, with the id of the tab that asked.
- Does it keep something about a page? Say what happens in a private space, and test it.
- Does it read a file Mozel did not just write? As data: every value checked, nothing in it decides what runs or where files
  go.
- Does it let an agent open or reach a page? Only in a tab lent to its own conversation, asked first.
