# Security policy

Mozel is a web browser that also runs shells and coordinates coding agents, so its security
boundaries matter. Thank you for helping to keep them sound.

## Reporting a vulnerability

**Please do not report security problems in public issues, discussions or pull requests.**

Report them privately through GitHub's private vulnerability reporting:
[Report a vulnerability](https://github.com/mimomimoto/mozel-browser/security/advisories/new)
(the repository's **Security** tab › **Report a vulnerability**).

Please include:

- the Mozel version (Settings › About) and the macOS version,
- what an attacker controls (a web page, an extension, a file, another local program, …) and what
  they gain,
- steps or a proof of concept that reproduces it, ideally with a minimal local page,
- whether you have shared it with anyone else.

What to expect:

- an acknowledgement within 7 days,
- an assessment and, if confirmed, a plan for a fix within 30 days where possible,
- credit in the advisory and release notes if you want it.

Please give us a reasonable time to ship a fix before disclosing details publicly. Mozel is
maintained by a small team, so timelines are best effort.

## Supported versions

Mozel is young and updates itself. Only the latest release (and the `main` branch) receives security fixes; older
builds are not patched. Chromium security fixes reach Mozel only through Electron updates, so a
report that is fixed by updating Electron is still welcome: tell us the Chromium issue if you know it.

| Version | Supported |
| --- | --- |
| Latest release and `main` | Yes |
| Anything older | No |

## Scope

In scope: anything that lets a party cross one of the boundaries Mozel promises to keep. In
particular:

- **Web content reaching the app.** A web page, frame, popup or service worker that gets Node, IPC,
  a privileged preload, the file system, a terminal, or the chrome UI's origin (`mozel://`); that
  spoofs what the chrome shows (address, title, prompts); or that bypasses the navigation,
  permission, download or external-protocol rules.
- **The door.** Mozel's only network listener: an HTTP server on `127.0.0.1`, closed unless the user
  opens it in Settings (rule hooks and an MCP endpoint for agents Mozel started). Ways for a web page
  (in any browser) or another machine to reach it, to get past its token checks, or to make it change
  something without asking the user.
- **The keeper.** The helper process that keeps agents' programs running, reached over one Unix
  socket in the profile folder with a key sealed in the Keychain. Ways for another party to talk to
  it, impersonate Mozel, or learn its path or key.
- **Extensions.** Chrome Web Store extensions and the `electron-chrome-extensions` channels: an
  extension or a web page reaching APIs or channels it should not, or escaping the checks in
  `src/main/extension-guard.ts`.
- **Lending tabs to agents.** An agent acting on a tab it was not lent, acting after the user took
  over or stopped it, reading a page it was not given, or reaching a private space.
- **Secrets Mozel holds.** Saved passwords, cards, host pairing secrets and keys leaving the
  sealed store, a renderer, or the clipboard in ways the design does not allow; AI credentials
  being read, kept or sent anywhere other than the two narrow uses documented in
  [docs/SECURITY.md](docs/SECURITY.md).
- **Packaging and updates.** Getting a signed build to run code that is not in its archive, to
  accept a debugging switch, or to install an update from a non-https feed.
- **Data from elsewhere.** Imported settings, a profile, a board file, a project folder or an
  archive that makes Mozel run something or change something on this machine.

## Out of scope

- Other programs running as the same macOS user. They can already read what the user can; Mozel
  does not defend its files against them (it does refuse to be driven by them, see above).
- Physical access to an unlocked machine.
- The behaviour of the shells, agents and hosts themselves (Claude Code, Codex, T3 Code, Orca, …):
  they run with the user's privileges by design. Report their problems to their own projects.
  How Mozel passes data to and from them is in scope.
- Chromium or Electron vulnerabilities that are already fixed upstream but not yet in Mozel's
  Electron version: please still tell us, but report the bug itself to Chromium or Electron.
- Builds made from modified source, development mode (`MOZEL_DEV=1`, from source only), and
  Windows or Linux builds, which are not supported yet.
- Missing hardening without a demonstrated impact (headers on pages Mozel does not serve, rate
  limits on endpoints that are closed by default, and similar).
- Social engineering, and anything that needs the user to paste attacker-supplied commands into a
  terminal.

## Design

The threat model and the implementation of every control are described in
[docs/SECURITY.md](docs/SECURITY.md). A change that weakens one of the security defaults listed in
[CONTRIBUTING.md](CONTRIBUTING.md) needs an explicit discussion in its pull request.
