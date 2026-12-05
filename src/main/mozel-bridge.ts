// `mozel-mcp`: Mozel's door as an MCP server on stdio, for the agents T3 Code and Orca run (docs/decisions/0015-engine-to-t3.md,
// D2.1; docs/decisions/0018-mozel-mcp.md). Claude Code and Codex start it as a server of the user's own settings; it relays
// each JSON-RPC line it reads on stdin to the door over HTTP on 127.0.0.1 and writes the door's answer as a line on stdout.
//
// What it sends besides the message: the door's key, read from a file beside it in Mozel's profile (readable by the
// user only), never from its arguments or from the agent's settings; the T3 thread it runs for, from `T3CODE_THREAD_ID`,
// which T3 sets in the environment of the agents it runs; and the Orca chat, from `ORCA_AGENT_SESSION_ID`, which Orca
// injects (each else read from its parent's environment, as T3 itself reads it back, `ps -E`). The key goes to curl on a
// file descriptor, never on a command line. A call may wait for the user's answer in Mozel's card (five minutes at most):
// curl waits a little longer.
//
// A shell script: the packaged app cannot run as Node (its RunAsNode fuse is off), and sh, curl and plutil are on every
// Mac. Mozel writes it into its profile whenever the door opens with
// the bridge on, so it always names the door's port of now.

import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BRIDGE_NAME } from '../shared/t3-door.ts';

/** What marks the file as the one Mozel wrote. */
export const BRIDGE_MARK = '# mozel-mcp 2';

/** A path as the user reads it: ~ for the home folder. */
export function tilde(file: string): string {
  const home = os.homedir();
  return file === home || file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
}

/** Where the bridge and its key live in a profile. */
export function bridgePaths(userData: string): { dir: string; script: string; config: string } {
  const dir = path.join(userData, 'door');
  return { dir, script: path.join(dir, BRIDGE_NAME), config: path.join(dir, 'bridge.json') };
}

/** Writes the bridge and where it reaches the door with what key: the folder and the key for the user only. */
export async function installBridge(access: { url: string; token: string }, where: { dir: string; script: string; config: string }): Promise<void> {
  await mkdir(where.dir, { recursive: true, mode: 0o700 });
  await chmod(where.dir, 0o700);
  const key = `${where.config}.${process.pid}.tmp`;
  await writeFile(key, `${JSON.stringify({ url: access.url, token: access.token }, null, 2)}\n`, { mode: 0o600 });
  await chmod(key, 0o600);
  await rename(key, where.config);
  const script = `${where.script}.${process.pid}.tmp`;
  await writeFile(script, BRIDGE_SCRIPT, { mode: 0o700 });
  await chmod(script, 0o700);
  await rename(script, where.script);
}

// Written without a dollar sign before a brace and without a backquote (it is a template of TypeScript's).
export const BRIDGE_SCRIPT = String.raw`#!/bin/sh
${BRIDGE_MARK}
# Mozel's tools for the agents T3 Code and Orca run: an MCP server on stdio that relays each message to Mozel's door
# on this Mac. Written by Mozel (Settings › Agents › Mozel's tools for agents); Mozel writes it anew whenever its
# door opens. It holds no key: the key is in bridge.json beside it, readable by you only.

here=$(cd "$(dirname "$0")" 2>/dev/null && pwd -P)
config=$MOZEL_BRIDGE_CONFIG
[ -n "$config" ] || config=$here/bridge.json

# The T3 thread this agent runs in: T3 names it in the environment of the agents it runs. Where a program between
# hands on a clean environment, it is read from the parent's, as T3 reads it back itself.
thread=$T3CODE_THREAD_ID
if [ -z "$thread" ]; then
  thread=$(ps -E -ww -o command= -p "$PPID" 2>/dev/null | tr ' ' '\n' | sed -n 's/^T3CODE_THREAD_ID=//p' | head -n 1)
fi
case $thread in
  *[!A-Za-z0-9._:-]*) thread= ;;
esac

# The Orca chat this agent runs in: Orca injects it into the agent of each chat, read the same way.
orca=$ORCA_AGENT_SESSION_ID
if [ -z "$orca" ]; then
  orca=$(ps -E -ww -o command= -p "$PPID" 2>/dev/null | tr ' ' '\n' | sed -n 's/^ORCA_AGENT_SESSION_ID=//p' | head -n 1)
fi
case $orca in
  *[!A-Za-z0-9._-]*) orca= ;;
esac

# What comes in, as a string of JSON.
json_string() {
  tr -d '\000-\010\013\014\016-\037' | LC_ALL=C awk 'BEGIN { ORS = ""; printf "\"" } { gsub(/\\/, "\\\\"); gsub(/"/, "\\\""); gsub(/\t/, "\\t"); gsub(/\r/, "\\r"); if (NR > 1) printf "\\n"; print } END { printf "\"" }'
}

# An error for a request (one with an id); a notification is answered by nothing.
fail() {
  [ -n "$1" ] || return 0
  printf '{"jsonrpc":"2.0","id":%s,"error":{"code":-32000,"message":%s}}\n' "$1" "$(printf '%s' "$2" | json_string)"
}

while IFS= read -r line || [ -n "$line" ]; do
  case $line in
    *[![:space:]]*) ;;
    *) continue ;;
  esac
  id=
  if raw=$(printf '%s' "$line" | plutil -extract id raw -o - - 2>/dev/null); then
    case $(printf '%s' "$line" | plutil -type id - 2>/dev/null) in
      string) id=$(printf '%s' "$raw" | json_string) ;;
      integer | float) id=$raw ;;
    esac
  fi
  if [ ! -r "$config" ]; then
    fail "$id" "Mozel's tools are not set up here: turn on Mozel's tools for agents in Mozel (Settings › Agents)."
    continue
  fi
  url=$(plutil -extract url raw -o - "$config" 2>/dev/null)
  token=$(plutil -extract token raw -o - "$config" 2>/dev/null)
  if [ -z "$url" ] || [ -z "$token" ]; then
    fail "$id" "Mozel's key for its tools cannot be read: turn Mozel's tools for agents off and on again in Mozel."
    continue
  fi
  reply=$(printf '%s' "$line" | curl -s --max-time 330 -X POST -H 'Content-Type: application/json' -H 'Accept: application/json' -H @/dev/fd/3 --data-binary @- -w '\n%{http_code}' "$url" 3<<EOF
Authorization: Bearer $token
X-Mozel-Thread: $thread
X-Mozel-Orca-Session: $orca
EOF
) || {
    fail "$id" "Mozel does not answer at its door: is Mozel open, with its door open and Mozel's tools for agents on (Settings › Agents)?"
    continue
  }
  code=$(printf '%s\n' "$reply" | tail -n 1)
  body=$(printf '%s\n' "$reply" | sed '$d')
  [ -n "$body" ] || body="Mozel's door answered $code"
  case $code in
    200) printf '%s\n' "$body" ;;
    202) ;;
    *) fail "$id" "$body" ;;
  esac
done
`;
