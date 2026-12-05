# Marks of the agents' providers

Each file here is the mark of a provider whose agent Mozel shows a conversation of (Claude Code, Codex, Gemini, OpenCode,
Cursor, GitHub Copilot, Amp, Grok, Kiro, Antigravity). Mozel shows it beside the provider's or the model's name:
`src/shared/provider-marks.ts` says which id gets which file, and `src/renderer/lib/provider-mark.ts` draws them.

The marks are taken from the bundled assets of other open-source programs that show them the same way (T3 Code, Paseo,
Orca), unchanged; nothing was fetched from a provider's site or from an icon collection. The marks belong to their owners
and are shown only to name the provider they stand for. The licence texts of the source repositories are in
`packaging/licenses/` (`t3code.LICENSE.txt`, `paseo.LICENSE.txt`, `orca.LICENSE.txt`).

| File | Provider | Source | Licence of the source repository | How Mozel draws it |
| --- | --- | --- | --- | --- |
| `claude.svg` | Claude (Claude Code) | The path of `ClaudeAI` in `apps/web/src/components/Icons.tsx` of [pingdotgg/t3code](https://github.com/pingdotgg/t3code) at commit 9d35540a, in the colour T3 Code draws it (`#D97757`); viewBox as there | MIT, Copyright (c) 2026 T3 Tools Inc. | In its colour |
| `openai.svg` | OpenAI (Codex) | The path of `OpenAI` in the same `Icons.tsx` of T3 Code (drawn there in `fill-current`: black on light, white on dark) | MIT, Copyright (c) 2026 T3 Tools Inc. | One colour, the ink of the words beside it |
| `cursor.svg` | Cursor | The path of `cursorClient.icon` in `packages/provider-cursor/src/client.ts` of T3 Code at the same commit (drawn there in a near-black or near-white by the appearance) | MIT, Copyright (c) 2026 T3 Tools Inc. | One colour, the ink |
| `opencode.svg` | OpenCode | `packages/app/src/assets/acp-provider-icons/opencode.svg` of [getpaseo/paseo](https://github.com/getpaseo/paseo) at commit 182c1aa, byte for byte: the one-colour mark Paseo ships with its catalogue of the Agent Client Protocol registry's agents | Apache License 2.0, Copyright (c) 2025-present Mohamed Boudra; its third-party components stay under their holders' licences | One colour, the ink |
| `copilot.svg` | GitHub Copilot | `packages/app/src/assets/acp-provider-icons/github-copilot-cli.svg` of Paseo at the same commit, byte for byte | As `opencode.svg` | One colour, the ink |
| `amp.svg` | Amp | `packages/app/src/assets/acp-provider-icons/amp-acp.svg` of Paseo at the same commit, byte for byte | As `opencode.svg` | One colour, the ink |
| `grok.svg` | Grok (xAI) | The two paths of `grokClient.icon` in `packages/provider-grok/src/client.ts` of T3 Code at commit 9d35540a (drawn there near-black or near-white by the appearance) | MIT, Copyright (c) 2026 T3 Tools Inc. | One colour, the ink |
| `kiro.svg` | Kiro | `KiroIcon` in `apps/web/src/components/Icons.tsx` of T3 Code at commit 9d35540a: its rounded tile and three paths in their own colours (`#9046FF`, white, black) | MIT, Copyright (c) 2026 T3 Tools Inc. | In its colours |
| `antigravity.png` | Antigravity (Google) | `ANTIGRAVITY_ICON_DATA_URL` in the same `Icons.tsx` of T3 Code, a PNG of 128 × 128 written there as a data address, decoded to its bytes unchanged | MIT, Copyright (c) 2026 T3 Tools Inc. | In its colours |
| `gemini.png` | Gemini (Google) | `src/shared/agent-icons/gemini.png` of [stablyai/orca](https://github.com/stablyai/orca), taken in November 2026, byte for byte (64 × 64, transparent ground) | MIT, Copyright (c) 2026 Lovecast Inc. | In its colours |

Trademarks: Claude and the Claude logo are trademarks of Anthropic. OpenAI, Codex and the OpenAI logo are trademarks of
OpenAI. Gemini, Antigravity and their logos are trademarks of Google LLC. Grok is a trademark of xAI. Kiro is a trademark of
Amazon.com, Inc. or its affiliates. Cursor is a trademark of Anysphere, Inc. GitHub, Copilot and their logos are
trademarks of GitHub, Inc. OpenCode, Amp and their marks belong to their owners. Mozel is not affiliated with, endorsed or
sponsored by any of them.

Safety: the five SVGs from T3 Code are written by Mozel's own script from the path data alone (a `path` with its `d`,
`fill` and `fill-rule`, Kiro's tile a `rect`, in an `svg` with its `viewBox`); the three from Paseo are plain paths. None
holds a script, an event attribute, a `foreignObject`, a `style`, an `href` or any other reference outside itself
(`tests/provider-marks.test.ts` checks every file). They are bundled into the page as data addresses and drawn only as a
CSS background or mask, where an SVG never runs a script or loads anything.

The `ink` marks are the owners' one-colour marks (T3 Code and Paseo draw them in the text's colour too): Mozel fills them
with the colour of the words beside them, so that they read on every material and in both appearances. No mark is
recoloured beyond that, cut, or combined with another.
