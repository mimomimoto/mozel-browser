<p align="center">
  <img src="assets/icon.svg" width="96" height="96" alt="">
</p>

<h1 align="center">Mozel</h1>

<p align="center">A calm Mac browser with a workspace for your coding agents.</p>

<p align="center">
  <a href="https://downloads.mozel.dev/mac/Mozel-latest.dmg"><strong>Download</strong></a> ·
  <a href="https://mozel.dev">Website</a> ·
  <a href="https://mozel.dev/changelog/">Changelog</a> ·
  <a href="docs/PRIVACY.md">Privacy</a>
</p>

<p align="center">
  <img src="docs/images/hero.jpg" width="900" alt="The Mozel window over a painting: spaces, favorites and a folder of tabs on the left; a pull request, a terminal running tests, a board and a conversation with an agent side by side; projects with their agents, Orca's bot teams and bots on the right">
</p>

Mozel is a Chromium-based browser for macOS. Web pages, terminals, boards and conversations with your
coding agents are tabs that stand side by side in one window. The agents run in the host you already
use, [T3 Code](https://t3.codes) or [Orca](https://orca.dev); Mozel shows their conversations and
approvals beside your pages.

## What you get

- **A full browser.** Spaces, favorites, bookmarks, splits, private spaces, a password store,
  tracker blocking, security keys with their PIN, and extensions from the Chrome Web Store or
  brought over from another browser.
- **Terminals and boards as tabs.** A shell keeps running when its tab is out of view; a board is a
  file you and your agents can draw on.
- **Your agents beside your pages.** Projects, conversations and worktrees in a second sidebar, with
  approvals shown under the call that asks for them.
- **AI only through your host.** Mozel never calls a model itself and never touches your AI keys.
- **No telemetry.** Nothing is synced or uploaded. See [Privacy](docs/PRIVACY.md) for what Mozel
  sends.

## Install

[Download Mozel](https://downloads.mozel.dev/mac/Mozel-latest.dmg) for macOS 13 or later on Apple
Silicon, open it and drag Mozel to Applications. It updates itself.

For the agent workspace, install [T3 Code](https://t3.codes) or [Orca](https://orca.dev). Mozel is a
full browser without them.

## Development

```sh
git clone https://github.com/mimomimoto/mozel-browser.git
cd mozel-browser
npm ci
npm run dev
```

Node.js 26 is required. See [CONTRIBUTING.md](CONTRIBUTING.md) for the scripts and the build loop,
and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how Mozel is put together.

## Contributing

Issues and pull requests are welcome; please read [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md) first. To report a vulnerability, follow
[SECURITY.md](SECURITY.md) instead of opening an issue.

## License

[MIT](LICENSE). Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<sub>The screenshot comes from a test profile with made-up projects. The painting behind it is Vincent
van Gogh's <i>The Starry Night</i> (1889), in the public domain.</sub>
