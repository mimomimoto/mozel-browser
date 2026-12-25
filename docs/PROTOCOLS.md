# Protocols

Which protocols Mozel speaks, what it keeps to, and what it leaves out.

## Model Context Protocol (MCP): Mozel as a server

The door: `src/main/door.ts` (HTTP), `src/shared/door.ts` (messages), `src/shared/mozel-mcp.ts` (the window's tools). On
`127.0.0.1` only, closed unless the user opens it ([SECURITY.md](SECURITY.md), "The app's own doors"). The agents of T3 Code and
Orca reach it through a bridge on standard input and output, `src/main/mozel-bridge.ts`. `tests/mcp-conformance.test.ts` checks
the shapes over HTTP for each kind of caller.

| Rule | State |
|---|---|
| `initialize`: revisions 2025-11-25, 2025-06-18, 2025-03-26; the client's where it is spoken, else the newest | Kept |
| `MCP-Protocol-Version` that names another revision: 400, with those spoken | Kept |
| JSON-RPC 2.0: a request's id is never null; no batches | Kept |
| A notification or a client's answer: 202, no body; GET: 405 (no server stream) | Kept |
| Tools: list and call, `annotations` on each; an unknown one is -32602; one that fails says so with `isError` | Kept |
| Resources where offered (`mozel://guide`, `mozel://state`): list, read, templates (none); an unknown one is -32002 | Kept |
| `ping`, `instructions` | Kept |
| Prompts, `resources/subscribe`, OAuth | Not offered |
| The stateless revision 2026-07-28 | Not spoken: a client that asks for it is told those that are |

## The hosts of conversations

- **T3 Code**: its own orchestration protocol over a WebSocket on this Mac (`src/main/t3/`). The version is checked at every
  connect; one Mozel does not know is said in Settings.
- **Orca**: its runtime protocol, sealed end to end (`src/main/orca/`). The version is checked at every connect.
