# Contributing to Mozel

Thanks for your interest in Mozel. This file explains how to set up the project, what to run before
you open a pull request, and the rules every change has to keep.

Mozel is young, and macOS (Apple Silicon) is the only supported platform for now. Changes that
keep Windows and Linux building are welcome; changes that only matter there may wait.

Before starting on a larger change, please open an issue first so that we can agree on the
direction. For security problems, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Setup

- macOS on Apple Silicon.
- Node.js 26 (`.nvmrc`; with nvm: `nvm use`).
- Xcode Command Line Tools if you package the app.

```sh
git clone https://github.com/mimomimoto/mozel-browser.git
cd mozel-browser
npm ci
npm run dev        # build and start in development mode
```

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the process model and the source layout, and
[docs/SECURITY.md](docs/SECURITY.md) before touching anything in `src/main/` that handles IPC,
navigation, permissions, sessions, the door, the keeper or extensions.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Builds and starts Mozel in development mode (from source only; a packaged build ignores it) |
| `npm run build` | Bundles main, preload and renderer into `dist/` with esbuild |
| `npm start` | Starts the built app (`electron .`) |
| `npm run watch` | Rebuilds on change |
| `npm run typecheck` | `tsc --noEmit` over the whole project |
| `npm run lint` | ESLint (type-aware) |
| `npm test` | Unit tests (`node --test` over `tests/`), each run in a temp folder of its own |
| `npm run check` | Typecheck, lint and unit tests together |
| `npm run package` | Packages the app into `release/`, signed with a certificate from your keychain if there is one and ad hoc otherwise (`--no-sign` skips signing; see [docs/RELEASE.md](docs/RELEASE.md)) |
| `node scripts/third-party-notices.mjs` | Regenerates [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) after a dependency changes (`--check` only compares) |

## The build loop

Before you open a pull request:

1. `npm run typecheck`
2. `npm run lint`
3. `npm test` (unit tests; `npm test -- tests/<name>.test.ts` runs only the files named)
4. `npm run build`
5. Start the app (`npm run dev`) and look at the change yourself. For a visible change, attach
   screenshots taken from a fresh profile (for example `MOZEL_USER_DATA=$(mktemp -d) npm run dev`),
   never from a profile with your own data in it.

`npm run check` runs steps 1 to 3 together. CI runs them, and the build, on every pull request.

### Tests

- Unit tests live in `tests/` and run with `node --test` on Node's native TypeScript support. Pure
  logic belongs in `src/shared/` or in pure modules of `src/main/` so that it can be tested there.
- Tests never talk to a real AI provider, a real host or your own accounts: hosts and agents' programs are played by
  local stand-ins (`tests/fixtures/`).
- A bug fix comes with a test that fails without the fix.

## Commits and pull requests

- Work on a branch (`feat/…`, `fix/…`, `docs/…`, `chore/…`) from `main`.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/):
  `feat|fix|docs|refactor|test|chore|perf|build|ci(scope): summary`, imperative mood, summary in
  lower case, 50 characters or fewer. One logical change per commit.
- Open the pull request as a draft while it is in progress. Describe what changed, why, how you
  tested it, and anything a reviewer should look at closely. Fill in the template.
- Pull requests are squash-merged by a maintainer.
- Do not add npm packages without discussing it in an issue first. Prefer Electron and Node
  built-ins. Dependencies are pinned by `package-lock.json`; install with `npm ci`. After a
  dependency changes, run `node scripts/third-party-notices.mjs` and commit the updated
  `THIRD_PARTY_NOTICES.md` (CI checks it).
- Never commit secrets, signing certificates (`.p12`, `.p8`) or `.env` files.

## Security defaults that must not be weakened

These rules hold for every change. A pull request that needs to relax one must say so in its
description and explain why; it will not be merged without that discussion.

- Every window and view uses `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`
  and `webSecurity: true`. Web pages never get Node or a privileged preload. Each tab is a
  `WebContentsView` owned by the main process; do not use the `<webview>` tag or `BrowserView`.
- The only script that runs beside web content is the preload of `electron-chrome-extensions`, in
  the restricted copy that `scripts/build.mjs` writes (it does nothing outside an extension's own
  pages and workers). Every message on that package's channels passes `src/main/extension-guard.ts`.
- The chrome UI talks to the main process only through a narrow, typed `contextBridge` API. Every
  IPC message and its sender are validated.
- Navigation (`will-navigate`), new windows (`setWindowOpenHandler`), permission requests and
  downloads are handled explicitly: denied by default, and the user is asked in Mozel's own UI.
- The chrome UI loads from the app bundle through the `mozel://` protocol, never from a remote URL,
  with a strict Content Security Policy.
- Mozel listens on no port except the door (`src/main/door.ts`): `127.0.0.1` only, closed unless the
  user opens it, refusing every request that says it comes from a web page, and asking before
  anything that comes through it changes anything.
- Mozel and its keeper speak only over the Unix socket in the profile folder, after both sides prove
  they hold the sealed key. No page, agent or other program is given the path or the key.
- The chrome page gets the clipboard, and the microphone only while a dictation the user started is
  running. Never the camera.
- AI only through a host: every AI call goes through the host the user chose. Mozel never reads,
  keeps, forwards or checks an AI credential, never calls a model's API, and never starts an agent's
  program to get an answer. The narrow exceptions are listed in docs/SECURITY.md and held by
  `tests/ai-through-hosts.test.ts`.
- No telemetry, analytics or crash reporting that leaves the machine. Browsing data stays local and
  is never synced or uploaded. Private spaces use a non-persistent session partition. Anything new
  that Mozel sends over the network on its own needs a discussion first and a line in the README's
  Privacy section.
- Keep Electron current: Chromium security fixes reach Mozel only through Electron updates.

## Interface conventions

- Interface text is in English and uses Git's own terms where Git is involved.
- Platform differences stay behind `process.platform` in main and `src/renderer/lib/platform.ts` in
  the renderer. Menu accelerators use `CommandOrControl`.
- Changes driven by the keyboard do not animate (`keyboardDriven()`), and motion respects Reduce
  Motion.
- Check contrast and both appearances (light and dark) for any visible change.

## Licence

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
