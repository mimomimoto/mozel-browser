# 0012. A keeper for the agents: they go on when Mozel closes

Date: 2026-11-21 · Status: designed and its open questions answered (section 10), nothing built

## Question

Requirement (2026-11-21): agents that are running must not stop when Mozel is closed, and above all
they must survive a crash of Mozel.

The design chosen is **B: a separate keeper program** that owns the agents' programs, over keeping
Mozel itself running in the background (A). It needs a local connection between Mozel and the keeper:
a socket in a file that only the user can use, with a key, never a network port. That connection is
an exception to "Mozel listens on no port", decided on 2026-11-21 and recorded here.

This record designs it. Nothing in the code changes with it. It carries out the last point of an
earlier plan for Mozel's processes ("keep the agent host replaceable by a socket, and move it out of
Electron into a resident process in time"); that plan's step of an agent host in a `utilityProcess`
is replaced by this keeper.

## What happens today (read from the code of 2026-11-21)

- **How a program runs.** `src/main/agent/line-process.ts` spawns each conversation's program (`claude`,
  `codex app-server`, an ACP agent) from Mozel's main process, `detached` (a process group of its own), with
  `stdio: ['pipe', 'pipe', 'pipe']`. The drivers (`src/main/agent/{claude,codex,acp}-driver.ts`, `rpc.ts`) and
  translators (`src/shared/agent-{claude,codex,acp}.ts`) turn its lines into `AgentEvent`s; the engine
  (`src/main/agent/engine.ts`) applies them to the thread (`reduceThread`), saves it to
  `<profile>/agents/<id>.json` (debounced 0.4 s; a turn's start, its end and a command's start at once), and sends
  them to the page in bursts of 30 ms. A program at rest is ended after 15 min (`restIdle`) and resumed with the next
  message.
- **A quit.** `before-quit` asks when a turn runs ("quitting cuts them off"), then `behind.shutdown()` ends what
  agents left running and `agents.shutdown()` writes `agents/go-on.json` (the turns cut off) and stops every program
  (SIGTERM to its group, SIGKILL after 3 s). At the next start, Settings › Agents › After a quit decides: *They go
  on* (each is sent `GO_ON_AFTER_CLOSE`) or *They wait* (each waits for its Go On).
- **A crash.** The program's stdin reaches its end and its next write meets a closed pipe. Measured with a stand-in
  (below, M1): end of input 2 ms after its parent was killed, EPIPE on the next write 19 ms after, and it ended. A
  program that is blocked in a command lives on until it writes (`one-writer.spec.ts`, since retired); the conversation's lock
  (`agents/locks/<id>.json`, `writer-lock.ts`) has it ended before its conversation's next program starts, a git lock
  it left is moved aside (`index-lock.ts`), and the agent is told what it was doing (`shared/cut-turn.ts`). The turn
  is lost; the conversation is not.
- **What the programs keep themselves.** Claude Code: `~/.claude/projects/<folder>/<session>.jsonl`, resumed with
  `--resume=<id>`. Codex: `~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-…-<id>.jsonl`, a thread resumed by its id. An
  ACP agent: `session/load` where it offers it (`src/main/cli-sessions.ts`, `docs/PROTOCOLS.md`). This is what a cut
  turn goes on from today, and what a keeper crash goes on from in this design.

## The decision, in short

1. **A keeper** (`Mozel.app/Contents/Helpers/mozel-keeper`): plain Node, built as a single executable, signed with
   Mozel's own identity, one per profile, started by Mozel detached. It owns the programs of the conversations Mozel
   draws, and the drivers that speak to them. Everything else stays in Mozel.
2. **One Unix socket** in the profile (`<profile>/keeper/k.sock`, the socket 0600 in a 0700 folder), length-prefixed
   JSON, and a key that only Mozel can unseal (the Keychain), proved by both sides before anything is said. No
   port.
3. **A journal a run.** Every event the keeper's driver emits is appended to that run's journal at once, so a Mozel
   crash, quit or update loses nothing: Mozel's thread file remembers the last event it holds, and Mozel replays the
   rest when it opens again.
4. **A keeper crash ends the turns it held**, as a Mozel crash does today, and they go on through the program's own
   session. Keeping the agents alive through a keeper crash as well is measured and designed (files and FIFOs), and
   left for later.
5. **While Mozel is closed**: running turns finish, requests wait, the keeper tells the user by a notification that
   names no command; Mozel's door is closed and an agent's call to it fails to connect; messages that wait their
   turn, goals and kept tasks wait for Mozel.

## 1. What runs where

### The keeper process

- **What it is.** Plain Node, not Electron: Electron's own binary cannot run as Node in a packaged Mozel (the
  `RunAsNode` fuse is off, `scripts/package.mjs`, and must stay off: whoever could run code as Mozel's binary would
  inherit what the Keychain and macOS grant to Mozel). Not a `utilityProcess` either: it is a child of Chromium's
  browser process and goes with it (the point of the whole design). The runtime is the official Node of Electron's
  major (Electron 45.3.1 carries Node 24.22.2, measured), built as a single executable application (SEA) so that the
  binary runs the keeper's code and nothing else, then signed with Mozel's Developer ID, the hardened runtime and
  `packaging/entitlements.keeper.plist` (only `allow-jit` and `allow-unsigned-executable-memory`, as the helpers
  have: no `get-task-allow`, no `disable-library-validation`, no `allow-dyld-environment-variables`, all three of
  which the official Node binary carries, measured). Identifier `com.mimomimoto.mozel.keeper`.
- **What it costs.** The official Node binary is 113 MB on disk (Node 22.23.4 here; 37 MB gzipped), against 275 MB
  for the installed Mozel.app and 124 MB for the alpha.5 zip: about +41 % on disk and +30 % to download (M9). The
  keeper's own code is the three drivers and what they import: 136 KB bundled, 73 KB minified, 15 files, nothing
  but `node:` modules (M8). It loads in 8 ms and the process holds about 45 MB (M8); each agent program holds its
  own, as today.
- **In a build from source and in the tests** the keeper is `dist/keeper/index.cjs` run by Electron's binary with
  `ELECTRON_RUN_AS_NODE=1` (the fuses are flipped only when packaging), so the end-to-end tests run it unpackaged.
- **How it starts.** Mozel spawns it, by the absolute path inside its own bundle (never from `PATH`, the profile or
  an environment variable in a packaged build), `detached` (a session of its own), with a small fixed environment
  (`HOME`, `USER`, `LOGNAME`, `TMPDIR`, `LANG`, `PATH=/usr/bin:/bin:/usr/sbin:/sbin`; no `NODE_OPTIONS`, nothing of
  Mozel's), stdin `/dev/null`, stdout and stderr to `keeper.log`, and descriptor 3 a pipe on which Mozel writes the
  key (32 bytes) and closes it. In a packaged build, before it first spawns a keeper, Mozel checks the keeper's
  signature against a requirement that names Mozel's team and the keeper's identifier (`codesign --verify --strict -R=…`:
  24 ms for a helper app, 445 ms for a binary of Node's size, M10).

  | | Spawned by Mozel (chosen) | A launchd LaunchAgent with KeepAlive |
  |---|---|---|
  | Restarted after a crash | No: Mozel starts one when it next needs it | Yes, but a keeper restarted from nothing holds no runs (their pipes died with it), so it saves nothing |
  | The key | Handed over on an inherited pipe, never on disk in the clear | launchd cannot hand it over: it would lie in a file every program of the user can read, or need a Keychain ACL set from native code |
  | Who macOS asks in the agents' name (TCC) | Mozel, as today: responsibility follows the spawn chain (M7, measured with a detached child that outlived its parent) | The keeper itself, a second name in Privacy & Security (not tried) |
  | What the user sees | Nothing new | "Background Items Added", an entry in Login Items; `SMAppService` is native code Electron does not offer |
  | After Mozel is removed | Nothing left running once its work ends | A job that points at a missing program |
  | A socket that outlived its keeper | Handled by the keeper at start (below) | launchd owns the socket and makes it |

- **Its files**, all in `<profile>/keeper/` (the folder 0700, every file 0600, written whole as Mozel's are):

  | File | Written by | What it holds |
  |---|---|---|
  | `k.sock` | the keeper | the socket (section 2) |
  | `keeper.json` | the keeper, made with `O_EXCL` | its pid, when it started, its version and protocol: one keeper a profile (stale when the pid is gone or began at another time, as `writer-lock.ts` tells) |
  | `key.sealed` | Mozel | the key, sealed with `safeStorage` (the Keychain item "Mozel Safe Storage" that already seals cookies) |
  | `keeper.log` | the keeper | kinds of events, ids, counts and error codes; never words, environment, arguments or keys; 1 MB and one older copy |
  | `runs/<run>/run.json` | the keeper | the run: conversation, driver, program's path, folder, pid, process group, start, the translator's mark, state, how it ended. It is the conversation's lock while the keeper holds the run |
  | `runs/<run>/events.jsonl` | the keeper | the journal (section 3) |

- **When it ends by itself.** 60 s after it has no run and no Mozel connected (a quick restart of Mozel finds it).
  On Mozel's `retire`, as soon as it has no run (an update). On SIGTERM (logout, restart, the user): it ends its
  programs (SIGTERM to each group, SIGKILL after 2 s), writes and syncs every journal, marks the turns it cut, and
  exits. After 24 h without Mozel it ends the programs at rest (no turn running, nothing asked) and exits when none
  is left; a turn at work or waiting for the user is never cut by the keeper.

### The split

| Part | Where | Why |
|---|---|---|
| Spawning a program, its process group, `gentle` priority, `claudeEnvironment` | keeper (`line-process.ts` as it is) | The programs must not be Mozel's children |
| Holding its stdin, stdout, stderr | keeper | Whoever holds the pipes decides whether the program lives (M1) |
| Driver and translator: frames in, events out; the program's own control requests answered | keeper (`*-driver.ts`, `rpc.ts`, `shared/agent-*.ts` as they are) | The protocol's state (Claude's waiting control requests, Codex's and ACP's open requests and ids, the translator's per-run mark) lives where the pipes are |
| Requests the program asks and waits on (permissions, questions, plans) | keeper holds them open; Mozel shows and answers them | They must outlive Mozel; Mozel's answer goes to the keeper |
| What prints secrets withheld before anything is written (`withheldEvent`) | keeper, fed by the run's own `tool` events | The journal is a file: nothing it holds may be what the engine would never keep |
| The journal, and its replay | keeper | Section 3 |
| Notifications while no Mozel is connected; the Mac kept awake while a turn runs (`caffeinate -i -w <keeper>`, when "Keep the Mac awake" is on) | keeper | Mozel is not there |
| Threads, `reduceThread`, saving, the page's events and their numbering | Mozel (engine) | The model and the UI are Mozel's |
| The turn queue, goals, reports to a lead, team talk, kept tasks' pickup, held messages | Mozel | Beginning a turn needs a checkpoint, the cut-note, the token budget and the handoff: all Mozel's (open question 1) |
| Checkpoints, the cut-note, moving a stale `index.lock` aside | Mozel | Mozel's hardened Git runner and the thread's record |
| Approvals' sliders and Mozel's own rules for Codex (`approvals.ts`, `weigh`) | Mozel | They read settings files and the profile; a request waits for them |
| The door, secrets asked for, lent tabs and terminals, page marks | Mozel | They are Mozel's surfaces |
| What an agent left running (`behind.ts`, `ps` and `lsof` by the run's pid) | Mozel | As today, from the pid the keeper reports |
| The light model's one-shot questions (`agent/once.ts`: score summaries, wiki, review guides, suggestions) and the catalog handshake | Mozel | They live for seconds, belong to a surface, and are asked again after a crash |
| Usage, the score, summaries, notifications while Mozel is open, every window | Mozel | |

### What changes in Mozel

- `src/main/agent/keeper-client.ts`: finds the keeper or starts it, authenticates, sends and receives, pings every
  5 s, notices a keeper that does not answer in 15 s (said in the window; never killed while it holds runs).
- `src/main/agent/kept-driver.ts`: an `AgentDriver` whose sessions are runs in the keeper (`KeptSession implements
  DriverSession`). The engine keeps calling the same interface. The few synchronous answers come from facts the
  proxy already has: `setAccess` (false only for Full access in a program started without it), `setModel` (false
  only for another effort), `stopHelper` (the helpers made stoppable by `tool-stoppable` events), `stopTask` (the run
  lives), `pid` (from the start's reply), `can` (sent by the keeper as a fact). One call becomes a promise:
  `lastSentPermissions`, which comes back with the answer's reply.
- `engine.ts`: at `load()`, a live run of the keeper is adopted for its conversation (`live.session` is the
  `KeptSession`; its `generation` moves on) and followed from the conversation's mark; no `WriterLocks.take` for a kept
  run (`run.json` is its lock) and `writers.clear` never ends a program the keeper holds; `shutdown()` stops no kept
  run; while replaying, `attention` is not called (the keeper told the user already). The thread file gains
  `kept: { run, n }` beside `thread`, written in the same atomic write.
- `src/keeper/` (new): `main.ts` (the key from descriptor 3, `keeper.json`, the socket), `runs.ts` (a run: the
  driver session, its journal, its state at rest or not), `journal.ts`, `notify.ts`. `src/shared/keeper-wire.ts`
  (new): framing, message schemas, the handshake; pure, unit-tested.
- `scripts/build.mjs` builds `dist/keeper/index.cjs`; `scripts/package.mjs` makes the SEA, places it in
  `Contents/Helpers/` and signs it before the app.
- The quit (section 4) and Settings › Agents (section 8).

## 2. The connection

### Where, and who may connect

- **The path.** `<profile>/keeper/k.sock`: 67 bytes for a usual profile, 71 for "Mozel Dev". Electron 45's
  Node refuses a socket path longer than 104 bytes (`EINVAL` at 105, M2; Node 26 here takes 253, Node 22 254: the
  limit moves with libuv, so Mozel keeps to 100). Where the profile's path would make it longer (a profile given
  with `--user-data-dir` in a deep folder), the socket is `$TMPDIR/mozel-keeper-<first 12 hex of sha256 of the
  profile's real path>/k.sock` (81 bytes here), the way Chromium already keeps Mozel's own `SingletonSocket` in
  `$TMPDIR/scoped_dir…/` and links it from the profile (seen in a real profile). Both sides work the path out
  the same way; the keeper is also given it as an argument.
- **Modes.** The folder is made 0700; the socket is put to 0600 at once after `listen()` (Node makes it 0755 under
  the usual umask, M3). The folder's mode is what keeps others out between the two steps. Measured as the owner:
  a socket of mode 000 refuses with `EACCES`, and so does a socket in a folder of mode 000 (M3). Before it listens
  and before Mozel connects, each checks with `lstat` that the folder is a folder (not a link), is the user's, and
  gives nothing to group or others; otherwise it stops and says so.
- **The peer.** macOS names a socket's peer (`LOCAL_PEERCRED` gave the uid, `LOCAL_PEERPID` the pid, measured with
  Python, M4), but Node has no call for it, and a native addon would be a new package. Not built: the folder's
  mode keeps other users out, and the key below decides between programs of the same user, which a uid check
  could not tell apart anyway.
- **A stale socket.** A socket file outlives its keeper: after a SIGKILL its path refuses connections
  (`ECONNREFUSED`) and `listen()` on it fails with `EADDRINUSE` (M3). The keeper, holding `keeper.json`, connects
  first: a refusal means the file is stale, and it removes it and listens; an answer means another keeper lives,
  and it exits. Every 60 s the keeper checks that its socket is still its own (same inode), and listens again if
  it is not (a `$TMPDIR` that was tidied).

### The key, and the handshake

- **The key.** 32 bytes made by Mozel the first time it starts a keeper for the profile, kept as
  `keeper/key.sealed` (`safeStorage`; read when the keeper is first needed, never at startup, where a Keychain
  prompt would block the main thread). The keeper holds it in memory only, from descriptor 3, read and closed before its first
  program starts (so no agent inherits it). Another program of the user can read the sealed file but not unseal
  it without the Keychain asking the user, as for cookies and passwords. A test profile runs with
  `--use-mock-keychain`.
- **The handshake.** Mozel sends `hello` (its protocols, its version, a nonce of 32 bytes); the keeper answers
  `hello` (its protocol, version and build, its own nonce, and `HMAC-SHA256(key, "keeper" ‖ nonceM ‖ nonceK)`);
  Mozel checks it (the keeper holds the key) and sends `auth` with `HMAC-SHA256(key, "mozel" ‖ nonceK ‖ nonceM)`;
  the keeper checks it with `timingSafeEqual`. The key itself never crosses the socket, so a program that sat at
  the path learns nothing. Before `auth` only `hello` and `auth` are taken; anything else, a wrong MAC, or no
  `auth` within 2 s closes the connection; three failures in a minute make the keeper refuse for 10 s and write a
  line in its log. One authenticated Mozel at a time: a second is told `busy` and closed (a dev or test profile
  skips Electron's single-instance lock, `src/main/index.ts`).

### Frames, versions, messages

- **Frames.** A 4-byte big-endian length, then that many bytes of UTF-8 JSON, one object with a type `t`. At most
  4 MiB: a longer length closes the connection before anything is read into memory; a length of 0, bytes that are
  not JSON, JSON that is not an object, an unknown `t` or a field of the wrong kind close it too. Pictures never go
  through it: `run.send` names their files (the engine keeps them in `<profile>/agents/<id>/`), and the keeper reads
  them itself, only inside that folder (real paths) and at most 5 MB each, as the engine does now.
- **Versions.** `hello` names the protocol (1 to begin with; 2 since 2026-11-21, which added `run.askUsage` and a
  keeper that asks the plan's usage only when told). Mozel speaks its own and the one before; a keeper
  speaks one. Four messages never change shape in any version, so that any Mozel can see and stop any keeper's
  work: `hello`, `runs.list`, `run.stop`, `retire`. The journal's lines carry a version of their own.
- **Mozel to the keeper** (each with `req`, answered by `reply` or `error`):

  | Message | What it carries | What the keeper does |
  |---|---|---|
  | `config` | notifications on or off, "Keep the Mac awake", the agents' names | keeps them for while Mozel is closed |
  | `run.start` | `run`, `thread`, `driver` (`claude` in phase 1), `program` (an absolute path), `args`, `cwd`, `env`, `launch` (the `DriverLaunch` as today, the door's address and token in it), the conversation's title | refuses a second live run for the same conversation (`busy`, with its run), spawns, replies with the pid |
  | `run.send` | the user's message id, text, pictures by path, `steer` | `session.send` |
  | `run.interrupt`, `run.answer`, `run.setAccess`, `run.setModel`, `run.setMode`, `run.setOption`, `run.compact`, `run.stopHelper`, `run.stopTask`, `run.taskOutput`, `run.forgetLeave` | as the `DriverSession` calls | the same call on the run's session; `answer`'s reply carries what the program was told to remember |
  | `run.askUsage` (protocol 2) | `run` | asks the program for the plan's usage (`get_usage`) by no rule of its own: Mozel keeps the rules (`src/main/agent/usage-rules.ts`); replies `ok: false` once the program refused the request. Sent only to a keeper of 2 |
  | `run.title` | a new title | for its notifications |
  | `run.stop` | | ends the program (as `session.stop`) |
  | `runs.list` | | every run it holds or has on disk: conversation, driver, pid, start, state, the last event's number, the door's grant (from memory), facts |
  | `run.follow` | `run`, `after` | sends every event after `after` from the journal, then each new one as it comes, then once `caught-up` |
  | `ack` | `run`, `n` | Mozel's thread file holds every event up to `n`: what is acknowledged and ended may go |
  | `ping` | | `pong` |
  | `retire` | | exits once it holds no run |

- **The keeper to Mozel**: `ev` (`run`, `n`, `at`, the `AgentEvent`), `exited` (`run`, `n`, the end of the
  program's error output), `catalog` (`run`, the catalog the handshake gave), `facts` (`run`, `can`), `caught-up`,
  `reply`, `error`, `pong`.
- **Validation on both sides.** The keeper checks every message against its schema (`src/shared/keeper-wire.ts`,
  in the style of the IPC channels' schemas in `src/shared/ipc.ts`): `program` an absolute path to a regular,
  executable file; `cwd` an absolute folder that is there; `env` names of the form `[A-Za-z_][A-Za-z0-9_]*`, values
  strings, 4,096 at most; `args` strings, 256 at most; ids of Mozel's own form; a run that is not there is an
  `error`. Mozel checks what the keeper sends the same way: each event against the shape of its type, with the
  engine's own sizes (`TEXT_MAX`, `OUTPUT_MAX`, `DIFF_MAX`), so that a journal from another version or a damaged
  file is data, never a crash.

### Why this keeps the spirit of "Mozel listens on no port"

The rule is there so that nothing reaches Mozel from the network or from a web page. The keeper adds no port, on
the loopback or anywhere: a Unix socket is a file, no web platform API opens one (fetch, WebSocket and the rest
speak to hosts), and Mozel's navigation policy refuses `file:` to web pages. Its folder keeps other users out, and
its key keeps out every program of the user that is not Mozel. Nothing outside Mozel is told how to use it: it is
not a door, and no agent, page, rule or outside program is ever given its path or key. The rule added to
Mozel's security defaults, after the door's, when the keeper is built:

> - Mozel and its keeper (`src/keeper/`; the agents' programs run in it, so that a crash, an update or a quit of
>   Mozel does not stop them) speak over one Unix socket in the profile (`keeper/k.sock`, 0600 in a 0700 folder),
>   never a network port (decided 2026-11-21): each side proves it holds the key Mozel keeps sealed
>   in the Keychain before anything else is said, the keeper takes orders from Mozel alone, and no page, agent or
>   other program is ever given the path or the key. `docs/decisions/0012-agent-keeper.md`, `docs/SECURITY.md`,
>   "The keeper".

## 3. Durability

### The journal

- `runs/<run>/events.jsonl`, one line an event: `{"v":1,"n":17,"at":1763712000000,"e":{…}}`, `n` counted from 1
  in each run; the program's end is a line of its own (`"x":{"said":…}`). Streamed words are put together before
  they are written as the engine puts them together for the page: consecutive `text`, `thinking` and `tool-output`
  of one entry within 50 ms are one line, written before any other event.
- **When it is written.** Each line at once, with one `write` (6 µs a line here, M5). That alone survives any
  process's end: two writers killed with SIGKILL in the middle of a stream left 33,471 and 48,450 whole lines, none
  broken and nothing after the last line break (M5). A crash of Mozel or of the keeper loses nothing written.
- **When it is synced.** A sync on this Mac costs 5.0 ms (300 in 1.5 s with Node's `fsync`; libuv asks macOS for
  `F_FULLFSYNC`, a flush to the drive, as its source is remembered, and the 5 ms fits it), so not every line: at a turn's start and end, at a request, at a command's start
  (the moments the engine already writes at once), at the program's end, and otherwise at most once a second while
  lines come. At most the last second of streamed words is lost to a power cut or a kernel panic, and never a
  turn's start, end or request.
- **Where Mozel stands.** The thread file holds `kept: { run, n }` in the same atomic write as the thread (debounced
  0.4 s, as now). After a crash the file holds a thread and the number of the last event in it, together; Mozel asks
  the keeper for everything after `n`. Mozel sends `ack` after each such write; a run's folder goes 24 h after its run
  ended and its last event was acknowledged.
- **A disk that is full.** A line that cannot be written is kept in memory (32 MB a run at most); past that the
  keeper stops reading the program's output, so the program waits on its pipe (a Rust program blocks; a Node
  program holds its writes in its own memory), and nothing is dropped. Mozel, when connected, says so in the
  conversation. Writing is tried again every 10 s.
- **Not the raw stream.** The journal holds events, not the program's raw lines: raw lines would keep what a
  command that prints secrets printed (the engine never keeps it, `docs/SECURITY.md`, "What prints secrets is not
  kept"), and replaying raw lines would need the driver beside the journal, which is where the keeper already is.

### When the keeper itself crashes

Its programs' pipes are the keeper's. What becomes of a program when the process holding its pipes is killed was
measured with a stand-in that writes a line every 50 ms (M1):

| The program's stdin, stdout | After a SIGKILL of the holder |
|---|---|
| pipe, pipe (today) | its input ends at once (2 ms), its next write fails with EPIPE (19 ms) and it ends |
| pipe, a file | its input ends (2 ms); it goes on writing to the file to the end (all 200 lines, 9.5 s) |
| a FIFO it holds open for reading and writing, a file | no end of input; a line a new holder writes 1.5 s later arrives; all 200 lines in the file |
| FIFOs both ways, each held open by the program | no end of input, no EPIPE; a new reader gets what waited in the FIFO and what follows (72 lines in 1.5 s) |

So the system lets a program outlive its holder. What does not survive is the protocol's state in the dead
keeper's memory: the requests the program waits on and the ids to answer them by, Codex's and ACP's open requests,
the half-built message, the translator's per-run mark. A new keeper would have to rebuild them by replaying every
line in both directions with every random id and clock reading of the first run, the same way: a second
invariant on all three drivers.

**Chosen: a keeper crash ends the turns it held, and they go on with the program's own session.** Pipes as today
(no change in how the programs behave, so every run of the real programs so far still holds). Mozel sees the
connection close and starts a new keeper (after 1 s, then 2 s and 4 s; after three in ten minutes it stops and
says so in the window). The new keeper finds the old runs on disk with no
one holding them, ends what is left of their process groups by the rule `writer-lock.ts` keeps (the same group, a
command line that runs that program, a start within 5 s of the one written down), and lists them as lost. Mozel
applies what their journals hold, then `exited` ("Mozel's keeper stopped"): the turn is cut, and goes on as a cut
turn does today, with the cut-note and the Go On (or by itself, by "After a quit"). It is no worse than a Mozel
crash today, and the keeper is the smaller target: no Chromium, no pages, no GPU, no native module, only Node and
the drivers.

**For later (phase 4, if a keeper crash is ever seen):** the program's stdout to a file in `runs/<run>/`, its stdin a
FIFO it holds open itself, and a driver that can be rebuilt from its run's two directions. Its test is already
clear: kill the keeper at every frame boundary of the recordings in `tests/fixtures/claude/` and compare the rebuilt
state with the one that ran.

### Updates

- The keeper's version is Mozel's build; its protocol is the number in `hello`.
- **Mozel updates while agents run.** Quitting for the update cuts nothing (section 4). The old keeper keeps running
  from the old bundle's binary (not tried with a real Squirrel swap: a running program keeps its file while it is
  open; how ShipIt moves the bundles was not read). The new Mozel connects: the same protocol or the one before, it
  adopts the runs and starts new ones there too; when the old keeper holds no run it is sent `retire`, and the next
  run starts a keeper of the new build. A keeper older than that is listed and stopped through the four messages
  that never change, and its runs are followed again from their journals once they end.
- **The keeper is updated only when idle**: never killed for an update while it holds a run.

## 4. While Mozel is closed

- **A turn that runs** finishes in the keeper, its events in the journal.
- **Requests and questions wait**, held open by the keeper's driver (the program waits as it waits for the user
  today). A request that one of Mozel's rules for Codex would answer by itself also waits (phase 2): the rules are
  Mozel's. How long the programs themselves wait for an answer was not tried.
- **Notifications.** When no Mozel is connected and its settings let it, the keeper says, at most once a run every
  30 s and six a minute in all:
  - title `Mozel`, subtitle the agent's name, text "“<the conversation's title, 60 characters at most>” asks for
    your approval. Open Mozel to answer." (a question: "asks you something"; a plan: "has a plan for you"),
  - "“…” finished." for a turn that ended well, "“…” stopped: its turn failed." for one that did not; a turn the
    user stopped says nothing.

  Never the command, a path, a file, the agent's words or anything it printed. With `/usr/bin/osascript` and a
  fixed script; the words go in as arguments (`on run argv`), never as part of the script. Measured: exit 0 in
  161 ms, nothing on stderr; the notification settings' list held 136 apps before and after, with no Script Editor
  in it (nor Mozel's own `com.mimomimoto.mozel`). Whether the notification was shown, and under which name, is not
  seen: that takes a look at the screen, the first step of phase 1. Such notifications are known to come under
  Script Editor's name and to open Script Editor when pressed (from reports, not tried). Phase 3 replaces them with
  a small signed helper of Mozel's own, as Chrome has its "Alerts" helper (open question 2).
- **The door is closed.** An agent's call to Mozel's MCP server (`start_task`, `ask_secret`, a lent tab's tools)
  finds no one at `127.0.0.1:<port>` and fails to connect. Not served by the keeper (it would be a second listener
  on a port, which this design does not accept, and what the door does needs Mozel), and not queued (it would need a
  listener too, and would hold the agent's turn for as long as Mozel is closed). The tools' descriptions say it
  (`shared/door.ts`): "Mozel's tools answer only while Mozel is open; a call that cannot connect means Mozel is
  closed: go on without it, and say so in your answer." When Mozel opens again, the door opens at the port it had
  (it already tries that port first), and each live run's token, which the keeper kept in memory, is given back to
  it, so the same program's calls work again. If the port is taken, the run's program is started again at its next
  turn, with the new address, going on with its session.
- **Secrets asked for** (`ask_secret`) cannot be asked while Mozel is closed; one that waited when Mozel crashed
  fails with its HTTP connection, and its card is gone, as the door already ends what waits on it.
- **What waits for Mozel**: a message that waits its turn, a held message whose time has come, a goal's next turn,
  reports to a lead, kept tasks' pickup, the light model's summaries. They go when Mozel opens and the engine sees
  the turn end (open question 1).
- **A program at rest** is not ended for being idle while Mozel is closed (it may have left a server the user is
  using, and only Mozel can tell); after 24 h without Mozel, see "When it ends by itself".
- **The Mac kept awake.** While a turn runs and "Keep the Mac awake" is on, the keeper runs `/usr/bin/caffeinate -i
  -w <keeper>` (an assertion against idle sleep, measured in `pmset`, M11), ended when no turn runs.
- **Quitting.** With the keeper on, Quit does not ask about agents and cuts nothing: their programs, and what they
  left running, go on. The Mozel menu gains "Quit and Stop Agents", which stops every run, and their turns are cut
  as a quit cuts them today ("After a quit" applies).

## 5. Reconnecting

1. Mozel starts, reads `<profile>/keeper/keeper.json`; if it names a live keeper, connects (the path of section 2); if not,
   starts one when the first conversation needs a program (or at once when `runs/` holds runs to account for).
2. Unseals the key, runs the handshake. A keeper it cannot authenticate is never spoken to: Mozel says so and,
   asked, ends it (its pid and start from `keeper.json`).
3. `runs.list`. For each run: the conversation it belongs to adopts it (`KeptSession`), and Mozel sends
   `run.follow` with the `n` of `kept` in that thread's file (0 when the run is newer than the file).
4. The keeper sends every event after it, from the journal, then each new one live, then `caught-up`. It counts the
   follower in before it reads the journal, so nothing falls between the two.
5. The engine applies them through `fromDriver` as if they had just come: a turn that ended meanwhile runs its
   `afterTurn` then (its second checkpoint is taken late: if the user changed files meanwhile, they are in it;
   said in the turn), and what waited its turn goes next. `attention` is not called for what came before
   `caught-up`.
6. A run that ended while Mozel was closed is followed to its `exited`, then acknowledged and let go. A run the
   keeper lost (its crash, a reboot) ends with "the keeper stopped" or "the Mac restarted", and its turn is cut.
7. One line goes into each conversation in which something happened meanwhile: "Mozel was closed from 14:02 to
   14:09: the agent went on."

**Duplicates and order.** Each run's events are numbered without gaps; Mozel applies an event only when its `n` is
one more than the last it applied and drops what it has; the thread file and its `n` are written together, so a
crash between them cannot happen. A conversation has one run at a time, and its runs are followed in the order they
started.

**Several windows** (being built in main): one connection, owned by main's `KeeperClient`; windows never speak to
the keeper. What the engine tells goes to every window as `agent:event` does now.

## 6. Security review

| Threat | What it could do | What stops it |
|---|---|---|
| Another local user | Connect, read the journals or the key | The folder is 0700 and the socket 0600 (both refuse, M3); the profile is 0700 already; the sealed key needs this user's Keychain. Root is out of scope, as everywhere in `docs/SECURITY.md` |
| A program of the same user | What it can do already: run the user's agents itself, read `~/.claude` and `~/.codex`, read Mozel's thread files and now the journals (they hold what the thread files hold), kill Mozel or the keeper, write the settings for the next start, use the door with the mozel command's key (whose tasks ask first). What the keeper must not make easier: answering a request, putting words into a conversation as the user, reading the environment and secrets given to an agent, starting a program with a conversation's door token | Nothing is said on the socket before both sides prove the key, which is sealed by the Keychain item only Mozel's signature reads without the user being asked; the keeper never sends an environment back; an impostor at the path learns a nonce and nothing else; a copy of the keeper's binary started by anyone else has no key; the hardened runtime keeps debuggers and `DYLD_*` out of a packaged keeper (Apple's documentation). An agent is such a program too: it is never given the key or the path, and the key's descriptor is closed before the first program starts |
| A web page in Mozel | Reach the keeper | No web API opens a Unix socket; `file:` is refused to pages; the chrome page is told neither the path nor the key, and no IPC channel reaches the keeper: only main's `KeeperClient` |
| A malformed message | Crash or confuse either side | Length checked before reading (4 MiB), strict schemas on both sides, an unknown type closes the connection, a damaged journal line is skipped and said; a unit test of the framing and a fuzz of the parser |
| A stale socket file | Make Mozel talk to nobody, or to a program that took the path | Refused connections mean stale (M3); the keeper takes `keeper.json` before it removes the file; Mozel authenticates whatever answers |
| The keeper's binary replaced | Run other code with the key | Mozel starts only the binary at its own bundle's path, after checking its signature against Mozel's team and the keeper's identifier (M10); the bundle is sealed and notarized; macOS keeps other programs from changing a notarized app's bundle without the user's leave (App Management, Apple's documentation, not tried) |
| The environment and secrets given to agents | Leak through files, logs or the socket | The environment goes over the socket once, in `run.start`, and lives in the keeper's memory; it is never written, logged or sent back; the journal holds events after the secret filter; the log holds kinds and ids; the door's token is in memory and goes back only to an authenticated Mozel (it is on Claude Code's command line, as today, `docs/SECURITY.md`, "How an agent Mozel started is given its token") |
| A Mozel whose main process a page took over | Command the keeper | Nothing new: such a process can start programs already |

`docs/SECURITY.md` gains a section "The keeper" (under "The app's own doors"), and "Agents with a conversation"
says that programs are started by the keeper; "Files on disk" names the journals.

## 7. Failure cases

| Case | What happens | What the user sees |
|---|---|---|
| Mozel crashes, is killed or quits | The keeper goes on; requests wait; notifications | When Mozel opens: each conversation as it went on, one line saying Mozel was closed |
| Mozel is updated | The same; the old keeper is retired when idle | The same |
| The keeper crashes | Its programs end (EOF, EPIPE: M1) or are ended by the next keeper; Mozel starts a new keeper (1, 2, 4 s; stops after three in ten minutes) | The turns it held are cut: Go On, or on by themselves ("After a quit") |
| An agent's program crashes | As today: `exited`, journaled, the turn fails with what the program said | As today |
| The Mac sleeps | Everything stops and goes on at wake; idle sleep is held off while a turn runs ("Keep the Mac awake"); how the programs' connections to their providers come back was not tried | Nothing, or a turn that failed on its provider's connection, as today |
| The Mac restarts or the user logs out | The keeper gets SIGTERM (as every process of the session does; not tried): ends its programs, syncs its journals, marks the cut turns. Agents never survive a restart | When Mozel opens: each cut turn as after a quit ("After a quit": they go on, or wait for Go On), "cut off: the Mac restarted" |
| The disk is full | Lines held in memory up to 32 MB a run, then the program waits on its pipe; nothing dropped | "The disk is full: the agent waits until there is room" in the conversation |
| Two Mozel on one profile (only a dev or test profile can) | The second is told `busy` | The second runs no agent and says why |
| Two profiles | Two keepers, two sockets, nothing shared | Nothing |
| The keeper does not answer (a loop) | Mozel says so after 15 s and never ends it by itself while it holds runs; ended only when the user says so | "Mozel's keeper does not answer", with Stop It |

## 8. Migration and phases

The switch: Settings › Agents, "Keep working when Mozel closes" ("Agents run in a small program of Mozel's own, so
a quit, an update or a crash of Mozel does not stop a turn. A restart of the Mac does."). macOS only (Mac first, as
decided on 2026-11-17); hidden on Windows and Linux.

**Phase 1: the keeper with Claude Code only, the switch off by default.** Everything in sections 1 to 7 for the
Claude driver; Codex and ACP conversations run in Mozel as today. The first step is one look at how an osascript
notification is shown on a real screen. Tests, each proven on the build before (a `git archive`
copy of ace3cbe), where it must fail at the line that names the fault:

- `tests/keeper-wire.test.ts`: a frame split over chunks and several in one chunk; exactly 4 MiB taken, one byte
  more closes without reading; length 0; bytes that are not JSON; JSON that is not an object; an unknown type; a
  message before `auth`; the handshake with the right key, a wrong key, a replayed nonce, a reply that comes late.
- `tests/keeper-journal.test.ts`: append and read after `n`; a last line without its line break is dropped; a
  damaged line is skipped and counted; what a secret-printing command printed is not in the file; `ack` and the
  folder's going.
- `tests/kept-driver.test.ts`: the engine against a `KeptSession` over an in-memory socket pair; replay from a mark
  applies each event once and in order; `attention` is not called before `caught-up`.
- `keeper.spec.ts` (since retired with the engine), with the stand-in `e2e/fixtures/fake-claude.mjs` (it ends at the end of its input, as the
  real one is assumed to: not tried):
  - Mozel's main process is killed with SIGKILL in the middle of a turn (`say before`, `wait 8000`, `count 50`): the
    stand-in still runs; Mozel opened again with the same profile shows the turn end with 1 to 50, each once, in
    order, and the line that says Mozel was closed. On the build before, the turn is cut.
  - The same while a `write` waits for approval: after the restart the request is shown, is answered, and the turn
    ends with the file written.
  - The keeper is killed with SIGKILL in the middle of a turn: the turn is cut, the stand-in is gone (or ended by
    the next keeper), Go On goes on in the same session (`recall`).
  - Quit with a turn at work: no question, the turn finishes while Mozel is closed, its end is in the conversation
    when Mozel opens; "Quit and Stop Agents" cuts it as a quit does today.
  - An update's restart (the stand-in updater of `e2e/update-restart.spec.ts`): the turn is not cut.
- `keeper.spec.ts`, its socket test (security): the socket is 0600 in a 0700 folder of the user's; a connection without
  the key, with a wrong MAC, or with a frame too large is closed and is told no run; a message before `auth` is
  refused; a second Mozel is told `busy`; a stale socket file is replaced; the keeper's log holds none of the words,
  the environment variable given for the test, or the door token.

**Phase 2: Codex and ACP.** Their drivers move to the keeper (the RPC peer with them). The same e2e cases with
`fake-codex.mjs` and `fake-acp.mjs`, plus a request of each held across a kill of Mozel: Codex's command approval and
its plan, ACP's `session/request_permission`. The keeper's memory and CPU measured with five stand-ins streaming,
and with one real run of each program.

**Phase 3: on by default.** After phases 1 and 2 have run on a Mac in daily use for a week with no keeper crash in
its log. The notifier helper replaces osascript (open question 2). "After a quit" is reworded for
what it then governs (a restart of the Mac, a keeper that stopped). The packaged build's smoke check starts the SEA
once.

## 9. Alternatives considered

| | Why not |
|---|---|
| **A. Keep Mozel running in the background** (windows closed, a menu-bar item) | It does not help with the main risk: a crash of Mozel's main process (Chromium, every page's IPC, node-pty, 488 IPC handlers) takes the agents with it, and an update still restarts it |
| **C. tmux** | The agents speak JSON lines over their stdin and stdout; through tmux they would get a terminal (echo, line editing, 1,024 bytes a line in canonical mode, escape codes) and Mozel would read them back by scraping a pane, with no back-pressure. tmux is not on every Mac (Mozel's terminals use it only where it is), and its server is one process too |
| **Electron's `utilityProcess`** | A child of Chromium's browser process; it goes with Mozel (the thing to avoid). Kept in mind for other hosts, not for this one |
| **An Electron helper app with its own bundle id as the keeper** (Mozel's framework, `LSUIElement`) | It would cost nothing on disk, but puts Chromium's browser process into the one process whose job is not to crash, is an app that App Nap may slow, needs an asar and a Chromium profile of its own, and how Electron's helper binary starts without `--type` is not known (not tried). The open question 3 is the place to choose it instead |
| **A LaunchAgent** (KeepAlive, socket activation) | Section 1: a restart brings no runs back, the key cannot be handed over, it is a second name in Privacy & Security and an item in Login Items |
| **Agents that outlive the keeper too** (stdout to a file, stdin a FIFO, the driver rebuilt by replay) | Measured possible (M1), and kept for phase 4: it needs every driver to be rebuilt the same way from its run's record, a second invariant on all three, for a process that is much less likely to crash than Mozel |
| **The keeper as the dumb holder, the drivers in Mozel** | A Mozel crash would then lose the requests' state, and rebuilding it is the same replay problem moved into Mozel |
| **The whole engine in the keeper** | The engine changes with nearly every feature and leans on Mozel's tasks, approvals, door and settings; in the keeper, every such change would need a keeper that can only be updated when idle |

## 10. Open questions

1. **While Mozel is closed, should a message that waits its turn, a goal's next turn or a kept task start?** As
   designed they wait for Mozel: a running turn goes on, nothing new begins. To start them, beginning a turn
   (checkpoint, cut-note, budget) moves into the keeper as well.
2. **Notifications while Mozel is closed**: osascript in phase 1 (shown under Script Editor's name, and a press opens
   Script Editor, from reports), and in phase 3 a small signed helper app of Mozel's own, which System Settings ›
   Notifications lists under a name of its own (for example "Mozel Alerts")?
3. **The size**: plain Node adds about 113 MB to the app and 37 MB to each download (+41 % and +30 %). Acceptable,
   or should phase 1 first try the Electron helper app (no size, Chromium inside, unknowns above)?

**Answered, 2026-11-21:**
1. **Wait for Mozel.** While Mozel is closed the keeper finishes what runs; a waiting message, a goal's next turn and a
   kept task begin when Mozel is back. Beginning a turn stays in Mozel.
2. **A notifier of Mozel's own from the start**, not osascript: a small signed helper app that macOS lists under
   Mozel's name, whose notification opens Mozel at the conversation. Built with phase 1, not phase 3.
3. **Plain Node, and the size**: +113 MB on disk and +37 MB per download are accepted.

## Measurements (2026-11-21, this Mac, Apple Silicon, load average 9 to 14)

No real agent was run.

| | What was done | What it showed |
|---|---|---|
| M1 | A stand-in program (Node, a line to stdout every 50 ms, reading stdin) started `detached` by a stand-in keeper, which was then killed with SIGKILL; four ways of wiring its stdin and stdout | Table in section 3. Pipes: end of input at +2 ms, EPIPE and the end at +19 ms. Stdout to a file: it ran on (200 lines, 9.5 s). A FIFO held open by the program itself: no end of input, a new writer's line arrived. FIFOs both ways: no EPIPE, a new reader got 72 lines in 1.5 s |
| M2 | `listen()` and `connect()` on Unix sockets of growing path lengths, in three runtimes | Electron 45.3.1's Node 24.22.2 (libuv 1.52.1): up to 104 bytes, `EINVAL` at 105. Node 26.13.0 (libuv 1.53.0): up to 253, `EINVAL` at 254. Node 22.23.4 (libuv 1.51.0): 254 worked, the longest tried |
| M3 | A socket's mode and folder mode as the owner; a server killed with SIGKILL | `listen()` made it 0755 under umask 022. Mode 000: `EACCES`; mode 0600: connected; folder 000: `EACCES`. After the kill the file stays, connect is `ECONNREFUSED`, `listen()` on it `EADDRINUSE` |
| M4 | `LOCAL_PEERCRED` and `LOCAL_PEERPID` from Python; Node's socket for a call | The owner's uid and the peer's pid; Node has no such call |
| M5 | 300 appends of a 220-byte line four ways; two writers killed with SIGKILL while appending without a sync | Write only 6 µs a line; `fsync` each 5.0 ms; `fdatasync` each 4.7 ms; `fsync` every 50 lines 108 µs a line. The kills left 33,471 and 48,450 whole lines, none broken, nothing after the last line break |
| M6 | One notification through `/usr/bin/osascript`, words as arguments | Exit 0 in 161 ms, nothing on stderr; 136 apps in the notification settings before and after, Script Editor not among them. Whether it was shown: not seen |
| M7 | `responsibility_get_pid_responsible_for_pid` (read only) of a detached `sleep` whose parent shell had ended | Reparented to launchd (ppid 1), its responsible process was still the app that started the chain (iTerm2) |
| M8 | esbuild of the three drivers and `withheldEvent`, loaded in plain Node and in Electron's Node | 15 files, 136 KB (73 KB minified), imports only `node:child_process`, `node:crypto`, `node:fs/promises`, `node:os`, `node:path`. Loaded in 8 ms; 45 MB resident in Node 22, 63 MB in Electron's Node |
| M9 | Sizes and entitlements | Official Node 22.23.4 arm64: 113,002,944 bytes, 37,072,879 gzipped, signed with `get-task-allow`, `disable-library-validation`, `allow-dyld-environment-variables`, `allow-jit`, `allow-unsigned-executable-memory`, `disable-executable-page-protection`. Mozel.app 275 MB, alpha.5 zip 124,010,030 bytes. Node 26 offers `--build-sea`; the Homebrew build here says "Single executable application is disabled" |
| M10 | `codesign --verify --strict -R=<requirement>` | Mozel Helper.app 24 ms, Mozel.app 50 ms, the 113 MB Node binary 445 ms; the wrong team refused in 136 ms |
| M11 | `caffeinate -i` | An assertion `PreventUserIdleSystemSleep` "caffeinate command-line tool" in `pmset -g assertions` |

**Not tried:** how the real Claude Code and Codex end when their input ends mid-turn, and how long they wait for an
answer; whether a SEA honours `NODE_OPTIONS` (the design does not lean on it); a real Squirrel update with a keeper
running; which name macOS asks in once Mozel has quit while its keeper runs; whether the osascript notification is
shown and under which name; App Management's protection of the bundle; the Electron helper app as the keeper; a
LaunchAgent; `launchctl procinfo` (it needs root).
