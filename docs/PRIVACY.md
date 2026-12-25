# Privacy

Browsing data (history, bookmarks, sessions, passwords) stays on your Mac, in the app's profile
folder. Nothing is synced or uploaded. Private spaces use an in-memory session. Mozel has no
telemetry, analytics or crash reporting.

Other things are kept there so that a restart loses nothing: where Back and Forward lead in each tab
and how far its page was scrolled (addresses and titles, written when Mozel quits; pages you clear from
the history go from it), and words you wrote to an agent and have not sent. Neither holds anything of a
private space. The list of what you keep of T3 Code and Orca in the right sidebar is a third file of the
profile: the projects' folders and, of a conversation you archived, its title and its last line.

## What Mozel sends

Besides the pages you open:

| What | Where | When |
| --- | --- | --- |
| Search suggestions: what you type in the address field or the palette (never an address or a path on your Mac, never from a private space) | Google's suggest endpoint | As you type; there is no switch. Google is the one search engine |
| The ids and versions of extensions you installed from the Chrome Web Store | Google's extension update service | Shortly after start, then once a day; Settings › Extensions turns it off |
| The name of a page in view that failed for lack of a network, to see whether the network is back (a DNS lookup only; the site is not contacted) | Your DNS resolver, the same one the page uses | While its "Can't reach" card is on screen and the Mac says it is online: every 2 seconds, after two minutes every 5, after ten every 15, until the page loads. Never for a hidden tab, never when the page goes through a proxy |
| An update check | The release feed at `downloads.mozel.dev` | Packaged builds only, at start and every six hours while Settings › About › Updates › Check for updates automatically is on (the default) |

## AI

Every AI call goes through the host you choose (T3 Code or Orca). Mozel calls no model API itself,
starts no agent program to get an answer, and never reads, stores or forwards an AI credential.

## What Mozel reads on your Mac

Mozel reads the session logs the agent CLIs keep on this Mac, to offer the folders your agents worked
in when you start a task. It takes only the folder and time of each session (no message text, no
token counts, no models), over no network and with no credential:

- Claude Code: `~/.claude/projects`
- Codex: `~/.codex/sessions`
- Gemini CLI: `~/.gemini/tmp`
- Qwen Code: `~/.qwen/projects`
- GitHub Copilot CLI: `~/.copilot/session-state`
- OpenCode: `~/.local/share/opencode` (its database, opened read-only)

The reasons for each, and how each control is built, are in [SECURITY.md](SECURITY.md).
