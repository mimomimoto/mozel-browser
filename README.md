<p align="center">
  <img src="assets/icon.svg" width="96" height="96" alt="">
</p>

<h1 align="center">Mozel</h1>

<p align="center">
  A calm Mac browser with a workspace for your coding agents.<br>
  <a href="https://mozel.dev">mozel.dev</a> ·
  <a href="https://downloads.mozel.dev/mac/Mozel-latest.dmg">Download for Mac</a> ·
  <a href="https://x.com/mozel_dev">@mozel_dev</a>
</p>

<p align="center">
  <img src="docs/images/browse.png" width="900" alt="The Mozel window: tabs in the left sidebar, a documentation page, and the palette open over it">
</p>

Mozel is a Chromium-based desktop web browser for macOS with a workspace for coding agents built in.
Web pages, terminals, boards (a whiteboard and diagram surface) and conversations with agents live as
tabs side by side in one window. Agents are not run by Mozel itself: their conversations go through a
host you choose, [T3 Code](https://t3.codes) or [Orca](https://orca.dev), and Mozel draws them,
including their approvals, in its own interface.

> **Status: 0.2.1.** Mozel is young and changes quickly; it updates itself.
> macOS 13 or later on Apple Silicon is the target. Windows x64 and Linux x64 builds can be produced
> from the same code but are not tested or offered.

## Highlights

- **A browser first.** Built on Electron (Chromium). Spaces, a sidebar with favorites, bookmarks and
  tabs, splits, private spaces that leave nothing on disk, a password store sealed with the system
  keychain, autofill, tracker blocking, and extensions from the Chrome Web Store.
- **Terminals and boards as tabs.** Shells run in the main process (node-pty) and survive closing
  their view; boards are files you can draw on and let an agent draw on.
- **An agent workspace.** Projects, their conversations and their worktrees in a second sidebar;
  approvals drawn where the request stands; changes and pull requests per task. The conversation is
  run by the host you chose (T3 Code or Orca) with the provider and model you set there.
- **AI only through the host you choose.** Mozel calls no model API itself, starts no agent program
  to get an answer, and never reads, stores or forwards an AI credential. One narrow, local
  exception (token counts from the agents' session logs) is described under [Privacy](#privacy).
- **No telemetry.** No analytics or crash reporting leaves your machine.

## Screenshots

| Agents beside your tabs | A dashboard of your day |
| --- | --- |
| <img src="docs/images/agents.png" alt="Projects and their agents' conversations in the right sidebar, beside a web page"> | <img src="docs/images/dashboard.png" alt="The dashboard: agents at work, to-dos, calendar, advisories and open pull requests"> |

The pictures come from a test instance with a fresh profile and made-up projects, not from anyone's
personal data.

## Install

1. Download [Mozel-latest.dmg](https://downloads.mozel.dev/mac/Mozel-latest.dmg) (macOS 13 or later,
   Apple Silicon). It is signed and notarized by Apple.
2. Open it and drag Mozel to Applications.
3. Start Mozel. One setup sheet, with everything already chosen: the theme and its colour, bookmarks
   and history from another browser, the dashboard's look, whether Mozel is your default browser,
   and T3 Code or Orca if you use one. Every choice can be changed later in Settings.

Mozel checks for a new version every six hours and installs it when you restart; Settings › About ›
Updates turns the check off. What changed in each version is in the
[changelog](https://mozel.dev/changelog/).

To use the agent workspace, install [T3 Code](https://t3.codes) or [Orca](https://orca.dev) and the
agent programs you want to run there (Claude Code, Codex, Gemini CLI, OpenCode and others). Mozel is a
full browser without them.

## Build from source

Requirements:

- macOS on Apple Silicon (other platforms build, but are not tested).
- Node.js 26 (see `.nvmrc`; `package.json` asks for `>=26`). The unit tests rely on Node's native
  TypeScript type stripping.
- Xcode Command Line Tools, only for packaging (the bundled helpers are compiled with `swiftc`).

```sh
git clone https://github.com/mimomimoto/mozel-browser.git
cd mozel-browser
npm ci              # installs exactly what package-lock.json names
npm run dev         # builds and starts Mozel in development mode
```

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run build` | Bundles main, preload and renderer into `dist/` with esbuild |
| `npm start` | Starts the built app (`electron .`) |
| `npm run watch` | Rebuilds on change |
| `npm run typecheck` | `tsc --noEmit` over the whole project |
| `npm run lint` | ESLint (type-aware) |
| `npm test` | Unit tests (`node --test` over `tests/`), each run in a temp folder of its own |
| `npm run check` | Typecheck, lint and unit tests together |
| `npm run e2e` | End-to-end tests: Playwright drives the real app with an isolated profile and local stand-ins. Run `npm run build` first. Needs a desktop session (it opens windows) |
| `npm run package` | Packages the app into `release/`, signed with a certificate from your keychain if there is one and ad hoc otherwise (`--no-sign` skips signing; see [docs/RELEASE.md](docs/RELEASE.md)) |
| `node scripts/third-party-notices.mjs` | Regenerates [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) after a dependency changes (`--check` only compares) |

A few end-to-end specs talk to a real T3 Code or a real model; they skip themselves unless the
environment variables they name are set.

Development mode (`npm run dev`, `MOZEL_DEV=1`) exists only when running from source: a packaged
build ignores it.

## Architecture

Each tab is a `WebContentsView` owned by the main process; the browser chrome (sidebars, palette,
settings, terminals, boards) is a local, sandboxed renderer page that talks to main only through a
narrow, typed `contextBridge` API. Web pages get no preload and no IPC. Long-running agent programs
live in a separate helper process, the keeper, so that a crash, update or quit of Mozel does not
stop them.

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): process model, source layout, data model, IPC.
- [docs/SECURITY.md](docs/SECURITY.md): threat model and how each control is implemented.
- [docs/PROTOCOLS.md](docs/PROTOCOLS.md): MCP, ACP and A2A, and how Mozel keeps to them.
- [docs/decisions/](docs/decisions/): architecture decision records.
- [docs/RELEASE.md](docs/RELEASE.md): packaging, signing, notarization and the update feed.

## Privacy

Browsing data (history, bookmarks, sessions, passwords) stays on your machine, in the app's profile
folder. Nothing is synced or uploaded. Private spaces use an in-memory session.

What Mozel itself sends over the network, besides the pages you open:

| What | Where | When |
| --- | --- | --- |
| Search suggestions: what you type in the address field or the palette (never an address, never from a private space) | Google's suggest endpoint | As you type; there is no switch. Google is the one search engine |
| The ids and versions of extensions you installed from the Chrome Web Store | Google's extension update service | Shortly after start, then once a day; Settings › Extensions turns it off |
| A question about whether a pushed task branch has a pull request | Your Git host, through your own CLI (`gh`, `glab`, …) | Once each time a task's branch moves on the remote (a push from this Mac, or one a fetch brought in); a restart asks nothing again, and a branch never pushed asks nothing |
| An update check | The release feed at `downloads.mozel.dev` | Packaged builds only, at start and every six hours while Settings › About › Updates › Check for updates automatically is on (the default); a run from source contacts nothing |
| What a dashboard widget you added reads (a feed, a site's API, your `gh`) | That widget's source | Only after you approve the source on the widget, at the interval you set |

Mozel also reads the session logs the agent CLIs keep on this Mac for token counts only (figures,
model, time, folder; never message text), with no network: Claude Code's (`~/.claude/projects`),
Codex's (`~/.codex/sessions`), Gemini CLI's (`~/.gemini/tmp`), Qwen Code's (`~/.qwen/projects`),
GitHub Copilot CLI's (`~/.copilot/session-state`) and OpenCode's database
(`~/.local/share/opencode`, opened read-only and asked for the usage fields alone). Details, and the reasons for each, are in [docs/SECURITY.md](docs/SECURITY.md).

## Security

Please do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md) for how to
report one privately and what is in scope.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Everyone taking part is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

Mozel is released under the [MIT License](LICENSE). Third-party components and their licences are
listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); Electron and Chromium ship their own
licence files inside the packaged app.

## Trademarks

Mozel bundles the logos of AI providers and models so that agents can be shown beside their names.
These marks, and the names Chrome, Chromium, Google, Claude, Codex, T3 Code, Orca and any other
product named in this repository, belong to their respective owners. Their use here identifies the
product and does not imply endorsement. The MIT License covers Mozel's code; it grants no rights to
third-party marks.
