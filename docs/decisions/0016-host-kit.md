# 0016. A host kit: what the links to T3 Code, Orca and Paseo do alike, written once

Date: 2026-11-27 · Status: accepted; step 0 and Paseo (P1–P7, P-real) done, Orca and T3 to come (see "Progress") ·
Builds on 0014 (the T3 link), the `AgentHost` interface (`src/shared/agent-hosts.ts`), and the links to Paseo and Orca.

**2026-11-28:** Mozel no longer links with Paseo. Its link, the kit's first user, was
removed; the kit itself (`main/host-kit/`, `shared/host-kit/`) stays for the next host. What follows is the record as
it was written: Paseo's files, and the parts of the kit that were planned but not built (discovery helpers,
capabilities, the conformance suite), are named without their folders.

Read on the development branch of 2026-11-27. Every number below was counted by a script over that tree (the method is under
"How it was counted"); a number marked "≈" is an estimate of code not yet written, and says what it is made of.

## Question

Requirement (2026-11-27): each host costs Mozel its own code. Keep an adapter per host, but make everything that can be
common common; a new host starts on the common part and adds only what it lacks; the existing links must not break;
one host at a time, Paseo first, then Orca, T3 last. First an audit and a plan.

So: what do the three links do alike, function by function; what differs because the hosts' protocols differ; what
would a common piece look like and which hook would each host write; how many lines would leave each host; in what
steps, each landing alone with its suites green and its real program checked.

## What there is today

| Part | Files | Lines |
| --- | --- | ---: |
| T3 Code | `src/main/t3/{auth,branch,client,link,side}.ts`, `src/shared/t3-{pull,shell,thread,wire}.ts` | 4,902 |
| Orca | `src/main/orca/{bots-ipc,bots,client,credential,e2ee,link}.ts`, `src/shared/orca-{bots-ipc,bots,shell,thread,wire}.ts` | 4,325 |
| Paseo | `src/main/paseo/{auth,client,link,sent-pictures}.ts`, `src/shared/paseo-{agent,wire}.ts` | 2,503 |
| Common | `src/shared/agent-hosts.ts` (465), `src/shared/agent.ts` (2,558); `src/main/agent-hosts.ts` (the registry, 152) | 3,175 |
| Stand-ins | `e2e/fixtures/{t3,orca,paseo}-fake.mjs` (1,381 + 718 + 703); `orca-bots-fake.mjs` (496) | 3,298 |

Of these, some code is one host's alone by its nature and is out of this plan: Orca's bots (1,288 lines in four files)
and its end-to-end sealing (`e2ee.ts`, 381); T3's branch and pull-request features (`branch.ts` 609, `t3-pull.ts`
239) and the side store (`side.ts` 214, decision 0015). What is comparable across the three is the link itself: Paseo
2,503, Orca 2,656, T3 3,840.

Three facts shape the order of the work:

- **The common part already lives partly in T3's files.** Paseo and Orca import `driverOfInstance`, `summaryOfLine`
  and `taskOfLine` from `shared/t3-shell.ts` (lines 273–372), `shortId` and `fitsMozelId` from `shared/t3-wire.ts`
  (135–156), `SocketLike`/`SocketMaker` from `main/t3/client.ts` (8–16) and `Sealer` from `main/t3/auth.ts` (16–21);
  `main/host-stand-in.ts` imports the first two. The other way round, `limitsOfT3` (T3's `usageLimits`) sits in the
  common `shared/agent-hosts.ts` (211–233). About 136 lines are common in fact and T3's by place; 23 are T3's in fact and
  common by place.
- **The interface is common already; its implementations are not.** `AgentHost` (`shared/agent-hosts.ts` 357–462)
  has 61 members. Each link implements every one it must by hand, including 16 (Paseo) and 14 (Orca) of five lines or
  fewer that only refuse in words or answer "none" because the host lacks the verb.
- **The window is host-blind already.** Settings draws one block per card (`renderer/components/settings.ts`
  `hostBlocks`, 800–809), the sidebar and the intercept go through the registry. What names hosts outside their folders
  is small: `HOST_IDS`/`HOST_INFO`, `HOST_SECTIONS` (`shared/ipc.ts:462`), one boolean per host in Settings
  (`main/settings.ts` 4 lines, `shared/ipc.ts` 2), and in `main/app.ts` the construction of each link (22 to 31 lines
  each, 11 of them the same three times: the sealer, `stateChanged`, `listChanged`, `event`, `attention`, 3386–3403,
  3422–3438, 3451–3465) and the enable switch in three places (356, 5030, 7683).

## Function by function

Ranges are `file:first–last` of each member, its doc comment included. "Alike" is the similarity of the member with
the one of the same name in the most similar other link (see "How it was counted"): 1.00 is the same code with the
host's name changed.

### A. Discovering the host on this machine

| | Paseo | Orca | T3 |
| --- | --- | --- | --- |
| Where it is | an address (`MOZEL_PASEO_URL`, default `ws://127.0.0.1:6767/ws`), `readDaemonUrl` refuses any but loopback (`paseo-wire.ts:114–130`) | its record `orca-runtime.json`: websocket transport's port, pid alive (`orca/link.ts:235–265`, 31 lines) | its record `userdata/server-runtime.json` (`t3/link.ts:306–314`, `readRuntime` in `t3-wire.ts:247–264`, loopback origin only) |
| Says who it is | `server_info` in the hello | `status.get`: version, protocol, capabilities (`orca/link.ts:290–306`) | `/.well-known/t3/environment`: version, protocol, capabilities, environment id (`t3/link.ts:333–351`) |
| Open door probe | `/api/status` 200/401 (`paseo/link.ts:286–290`) | — | — |

Alike: reading a JSON record from a host's folder without throwing (5 lines in Orca, 8 in T3; Paseo reads `paseo.pid`
the same way, `paseo/auth.ts:22–33`) and asking whether a pid lives (Orca 6 lines; T3 does not ask, it tries the
descriptor). Different for a real reason: where each host writes its record and what is in it. Common piece:
`readRecord(file)` and `pidAlive(pid)` in `host-kit/discovery.ts` (≈20 lines); the host keeps its own parser.
Lines that leave the hosts: Paseo 6, Orca 10, T3 6.

### B. Pairing and credentials

| | Paseo | Orca | T3 |
| --- | --- | --- | --- |
| What is pasted | the daemon's password, or nothing (Paseo's own `local-credential` is read) | an access link: endpoint, device token, Orca's public key to pin | a pairing link or code, exchanged for a DPoP-bound token (`t3/auth.ts`, 1–125) |
| Kept as | `PaseoPasswordStore` (`paseo/auth.ts:36–77`, 42 lines) | `OrcaCredentialStore` (`orca/credential.ts:16–61`, 46) | `CredentialStore` (`t3/auth.ts:127–175`, 49) |
| `pairWith` | 302–315 (0.54) | 350–367 (0.54) | 416–428 (0.25), plus `pairQuickly`, `reachable`, `pairToken` 435–475 |
| `forget` | 317–325 (0.35) | 369–384 (0.83) | 476–489 (0.83) |

The three stores are one class: a file of the profile written atomically (0600), `{version: 1, sealed}` with
safeStorage, a cache, `has()` without opening the Keychain, refusing to keep anything unsealed. They differ only in
what is sealed (a string; a JSON record each validates). **One difference is a fault:** only Orca checks the cache
again after its `await` (`orca/credential.ts:38`); in T3's and Paseo's `read()` a read that began before a pairing
was written puts the older value back in the cache (likely; not reproduced). Common piece: `SealedStore<T>` with
`encode`/`decode` hooks (≈45 lines). **Paseo's file seals the password as it is, not as JSON**, so its hooks are the
identity: a store that JSON-parsed it would read every kept password as none. Lines that leave: Paseo 39, Orca 41,
T3 43; plus the sealer object, the same line three times in `app.ts`.

`pairWith` has a shared skeleton (write the credential, disconnect, wait for a connect under way, enable, reset the
backoff, connect, throw the state's words if it did not take): Paseo 8 lines, Orca 10, T3 none (it pairs over HTTP
first). Different for a real reason: what a paste is and how it becomes a credential.

### C. Connecting, reconnecting, the state Settings shows

| Member | Paseo | Orca | T3 | Alike |
| --- | --- | --- | --- | --- |
| `setState` | 176–181 | 164–169 | 234–239 | 0.67–0.83 |
| `setEnabled` | 183–199 | 171–189 | 241–260 | 0.82–0.89 |
| `wake` | 205–216 | 195–205 | 266–278 | 0.91 |
| `retry` (backoff 2 s doubling to 30 s) | 218–227 | 207–216 | 280–289 | 1.00 |
| `disconnect` | 229–237 | 218–233 | 291–304 | 0.64–0.70 |
| `connect` (one at a time) | 239–244 | 267–272 | 316–321 | 1.00 |
| `connectOnce` | 246–284 (39) | 274–334 (61) | 323–399 (77) | 0.35–0.40 |
| `lost` | 292–300 | 336–348 | 405–414 | 0.73–0.74 |
| `whyNot` | 927–943 | 964–982 | 1421–1441 | 0.65–0.94 |
| `shutdown`, `on`, `state`, `working` | 1001–1008 | 1028–1035 | 1785–1794 | 0.67–1.00 |

All three are the same machine: off / not-running / needs-pairing / connecting / connected / protocol / error; a
generation number that every late answer is checked against; a backoff; a wake that asks an open socket whether it is
alive. `connectOnce` differs in its middle (find the host, prove who Mozel is, the hello) and is alike at its ends
(guard, generation, socket kept, backoff reset, follow, connected; on failure, the state from the error): 12 lines in
each. **One difference is a fault:** T3's `connectOnce` does not check the generation after `follow` or in its
`catch` (`t3/link.ts:385–399`); Paseo (267–268) and Orca (312–313) do. Turning T3 off while it connects can end at
"Connected" or "error" while it is off (likely; not reproduced). Common piece: the state machine in a base class with
the hooks `discover()`, `open(found, generation)`, `follow(socket, generation)`, `refusal(error)` (state, words,
whether to forget the credential, whether to retry) and `alive(socket)` (wake's question). Lines that leave: Paseo
108, Orca 117, T3 112.

### D. The socket

| | Paseo | Orca | T3 |
| --- | --- | --- | --- |
| Frames | JSON `{type, …}`, `session` envelopes, `requestId` | JSON RPC `{id, method, params}` inside a sealed channel | Effect RPC: `Request`, `Chunk` + `Ack`, `Exit`, `Interrupt` |
| Liveness | ping every 10 s, lost after 35 s silent | `status.get` after 20 s silent, lost after 3 misses | ping every 15 s, lost after 45 s |
| Streams | events pushed to listeners | `stream()` until `{type:'end'}`, `unsubscribe` | `stream()` until `Exit`, `Interrupt` |

Alike, nearly word for word: wiring the socket's events, `close`, `write`, decoding a text frame, ending every waiting
call when the socket ends, a call with a timeout, a stream with `stop` and `ended` (Orca's and T3's `stream` are the
same shape). Measured as lines found verbatim in another client, host names masked: Paseo 48 of 130 code lines, Orca
53 of 173, T3 55 of 117. Common piece: `KitSocket` (≈120 lines): the waiting table, timeouts, liveness as a policy
(`{ ping: frame, everyMs, lostAfterMs }` or `{ probe: () => call, afterMs, misses }`), close and end; the host keeps
its framing (`encode`, `decode` → answer / chunk / end / event) and its hello or handshake (Orca's E2EE stays in
`OrcaSocket`). Lines that leave: Paseo 48, Orca 50, T3 52.

### E. The lists: projects, threads, rows

| Member | Paseo | Orca | T3 | Alike |
| --- | --- | --- | --- | --- |
| reading the lists | `follow` 327–365, `heard` 367–433, `keep` 435–445, `placeFor` 447–455 | `follow` 386–443, `refreshLists` 454–480, `rebuildLines` 481–517 | `follow` 491–601, `stillThere` 603–615, `keepLine` 617–630 | 0.03–0.17 |
| `projectList`, `projectOfRoot` | 461–467 | 519–525 | 632–639 | 0.33–1.00 |
| `threads` | 477–486 | 535–543 | 641–650 | 0.44–0.89 |
| `line`, `owns` | 488–497 | 545–553 | 652–655, 1362–1366 | 0.44–0.75 |
| `summaries` | 499–507 | 555–564 | 657–693 (sub-agents' helpers) | 0.32–0.78 |
| `tasks` | 509–511 | 566–568 | 695–698 | 0.67 |

How each host lists is its own (Paseo: three requests and pushed updates; Orca: three calls every 20 s, a status
stream, client events; T3: one shell stream). What is done with a list is the same: lines by the host's id, the root of
each from its project, the rows and summaries from `summaryOfLine`/`taskOfLine`, and **attention for a thread nobody
follows** (it asks, it finished, it failed). That last rule is written three times and **differs**: Orca (507–509) and
T3 (624–629) wait while the host still runs work the turn left (`held`, 2026-11-27); Paseo (`keep`, 440–444) says
"Finished" as soon as the turn ends, and nothing when the background work ends. Common piece: a line book (projects,
lines, `threads`, `line`, `owns`, `summaries`, `tasks`, `keepLine` with one attention rule) with hooks `rootOf(line)`,
`summaryOf?(line, summary)` (T3's helpers) and `quick?(line)` (T3's "No project"). Lines that leave: Paseo 32, Orca 46,
T3 28.

### F. Following a conversation

| Member | Paseo | Orca | T3 | Alike |
| --- | --- | --- | --- | --- |
| `Mirror` (the followed thread) | 52–64 | 52–66 | 95–118 | 0.75–0.79 |
| `facts` (unfollowed, from the line) | 518–529 | 574–585 | 723–740 | 0.76–0.80 |
| `placeholder` | 531–536 | 587–591 | 742–745 | 0.22–0.40 |
| `view` | 538–553 | 593–608 | 747–771 | 0.49–0.52 |
| `thread`, `trim` (16 at most) | 555–563 | 610–621 | 773–784 | 0.62–1.00 |
| tail / snapshot / catch-up | `load` 629–654, `catchUp` 656–687, `resubscribe` 603–627 | `subscribe` 629–695 | `subscribe` 843–853, `took` 855–881, `readHistory` 982–1002, `inherit` 908–953, `fillOutputs` 1004–1015 | 0.00–0.18 |
| `rebuild` | 689–698 | 697–708 | 894–902 | 0.25–0.63 |
| `tellAgain`, `apply`, `applyQuiet` | 700–722 | 710–728 | 955–972 | 0.84–1.00 |
| `changed` / `heard` (attention of a followed thread) | 724–730 | 740–748 | 974–980 | 1.00 (Orca, T3) |
| `hold` (work left after the turn) | 732–743 | 730–738 | 883–892 | 0.82 |
| `draft` | 908–911 | 947–950 | 1385–1388 | 1.00 |

The mirror's life is the same in all three: made at the first `view`, at most 16 kept (the least recently viewed idle
ones go), numbered events to the page, a skipped number to make the page read the whole thread again, a reset that
rebuilds from a placeholder, a stream of events applied one by one, attention when a followed turn ends. How a thread is
read is each host's: Paseo's timeline tail and cursors; Orca's journal with an epoch, a fence and a cursor; T3's
snapshot, history pages, forks and withheld outputs. Common piece: a follower inside the base class (`view`, `facts`,
`thread`, `trim`, `rebuild`, `apply`, `applyQuiet`, `tellAgain`, `hold`, `heard`, and `reset(threadId, mirror,
events)` / `take(threadId, mirror, events)` for the two shapes every follow path ends in), with the hooks
`startFollowing(threadId, mirror)`, `stopFollowing(mirror)`, `catalogOf(mirror)`, `agentLabel(mirror)`,
`conversationCapabilities()`, `decorate?(event)` (Paseo's sent pictures) and `afterReset?(mirror)` (T3's history,
fork and outputs). Lines that leave: Paseo 95, Orca 106, T3 96.

### G. Sending, answering, configuring

`send`, `answer`, `configure`, `interrupt`, `image`, `providerChoices`, `launch` speak each host's commands and stay
the host's (alike 0.03–0.38 for every one of them). Alike: `need(threadId)` (the host's own id, an open socket, the
mirror; 4 of 7 lines) and the start of `answer` (the mirror, the request still open). Lines that leave: Paseo 19,
Orca 13, T3 14.

### H. Thread verbs, archive and the rest

| Verb | Paseo | Orca | T3 |
| --- | --- | --- | --- |
| rename, archive, remove | host commands (0.75) | host commands | host commands |
| settle, unarchive, snooze, snoozeTimes, pin, autoSettle, fork, queued, turnFiles, createFromThread, ensureScratch, archivedOf, scratchProject, isScratch, scopesAsked | refuse in words or answer none (16 members, 3–5 lines each) | the same (14) | T3 has them all |
| markUnread, seen, search, turnDiff | refuse or a few lines | host commands or refuse | host commands |
| git and pull requests, tags, rollback, merge back, issues, scheduled tasks, usage, refs, worktrees | — | — | T3's own (`t3/link.ts:1551–1784`, 234 lines, out of `AgentHost`) |
| bots | — | `orca/link.ts:1051–1084` and `bots.ts` | — |

Common piece: default implementations of every `AgentHost` verb that refuse with the host's words from a table
(`lacks: { settle: 'Paseo has no settle: archive the agent instead', … }`), and `capabilities()` as the host's `true`s
over a table of `false`s. A unit test checks that a capability is false exactly where the host has words for its lack,
so the two cannot drift. Lines that leave: Paseo 44 + 13 (capabilities) + 7 (`openApp`), Orca 31 + 13 + 6, T3 14 + 3 + 7.

### I. Wire events into Mozel's `AgentEvent`s

`paseo-agent.ts` (840), `orca-thread.ts` (844) and `t3-thread.ts` (1,023) read three different wires and
should stay three files: 14 %, 7 % and 13 % of their code lines are found verbatim in another of them. What is alike is
how an entry is told only when it changed: the same `Told` record (`paseo-agent.ts:221–226`, `t3-thread.ts:97–103`),
and the same code for a tool call (`tool` → `tool-output` as it grows → `tool-done` once: `paseo-agent.ts:626–650`
and `t3-thread.ts:833–853`), a thought, a notice, a to-do list and a user's message. Orca tells by revision
(`orca-thread.ts:121–122`), so it shares the notice and the end of a call only. Also the same in two or three: the value
readers `rec`, `str`, `strOr`, `num`, `ms`, `list` (6 to 7 lines each), `jsonWords` (Paseo 29–38, T3 975–984),
`QUESTION_TOOLS`. Common piece: an `EventTeller` (≈70 lines: `user`, `text` whole or appended, `thinking`, `tool`
with output and end, `notice`, `todos`, `forget()`), the readers and `jsonWords` (≈20). Lines that leave: Paseo 62,
Orca 16, T3 55. Already common and used by all three: `describeTool`, `toolKindOf`, `diffOfTexts`, `oneLine`
(`shared/agent.ts`).

### J. Errors in words, frames, pictures, limits, providers

Errors in words are each host's (`rejectionWords`, `refusalWords`, `causeWords`, the words of `refusal(error)`) and
stay so; the kit only carries them to `setState`. Frames (`frame`) and limits (`limits`) are T3's; sent pictures
(`sent-pictures.ts`) are Paseo's, which keeps none; a provider switch (`providerChoices`, `configure` with `instance`)
is T3's, and the other two say why not in one line each.

### K. Stand-ins and tests

The three stand-ins are built from recordings of the real programs and should stay three in what they say. What they
share is transport: `wsFrame` and `readWsFrame` are the same 29 lines in all three (`paseo-fake.mjs:669–697`,
`orca-fake.mjs:689–717`, `t3-fake.mjs:1346–1374`), the upgrade and read loop is alike (14 lines each: Paseo 491–534,
Orca 463–500, T3 1056–1108), and so are listening on 127.0.0.1, reading a JSONL recording and running by itself.
Common piece: `host-kit-fake.mjs` (retired with the Paseo link; ≈85 lines: `serveSockets({ path, onText, onOpen, onClose })`,
`wsFrame`, `readWsFrame`, `recording(file)`, `runAlone()`); 49 lines leave each stand-in. In the specs that start a
host (27 files), 141 lines declare the same helpers (`bridge`, `state`, `threads`, `itemOf`, `row`, `conv`, `field`,
`ask`, `you`, `hostState`); an `host-kit.ts` of ≈25 lines takes them as each spec is touched.

The link specs and unit tests are 40–44 % (e2e) and 13–16 % (unit) alike line for line, mostly setup. What none of
them has is one suite every host must pass: today a fault in the state machine is found host by host (the Paseo
0.17.4 shape change, and the rule that every link needs a quit-and-open test, were both found that way).

## Decision (proposed)

1. **Keep one adapter per host, on a kit.** The kit is code every adapter uses; it knows no host's protocol. What a
   host's protocol says (where the host is, how Mozel proves itself, its frames, its lists, how a thread is read, every
   command) stays in the host's adapter, as hooks the kit calls.
2. **The kit's pieces** (new files; names to be confirmed in the first step):

   | Piece | File | ≈ Lines | Host writes |
   | --- | --- | ---: | --- |
   | Ids and rows (moved, not new) | `src/shared/host-kit/rows.ts`, `ids.ts` | 122 moved | — |
   | Capabilities and lacks | `host-kit/capabilities.ts` | 40 | its `true`s and its words for each lack |
   | Event teller and readers | `src/shared/host-kit/teller.ts` | 90 | which wire item is which entry |
   | Socket base | `src/main/host-kit/socket.ts` (with `SocketLike`, moved) | 120 + 8 | `encode`, `decode`, hello or handshake, liveness policy |
   | Sealed store | `src/main/host-kit/sealed-store.ts` (with `Sealer`, moved) | 45 + 6 | `encode`/`decode` of its credential |
   | Discovery helpers | `host-kit/discovery.ts` | 20 | where its record is and what it says |
   | Link base: state machine, lines, follower, default verbs | `src/main/host-kit/link.ts` | 510 | the hooks below |
   | Stand-in harness | `host-kit-fake.mjs` | 85 | its protocol, from a recording |
   | Spec helpers | `host-kit.ts` | 25 | — |
   | One suite for every host | `host-kit-conformance.test.ts` | ≈250 | a factory: its link and its stand-in |

   The link base is `abstract class HostLink<S extends KitSocket, M extends KitMirror> implements AgentHost`. A host
   extends it and writes:

   ```ts
   protected readonly has: Partial<AgentHostCapabilities> & Pick<AgentHostCapabilities, 'pairing'>;
   protected readonly lacks: Partial<Record<HostVerb, string>>;           // words for each verb it lacks
   protected discover(): Promise<Found | { kind: AgentHostStateKind; said: string }>;
   protected open(found: Found, generation: number): Promise<S>;         // socket, hello or handshake, credential
   protected follow(socket: S, generation: number): Promise<void>;       // lists and pushes, calling keepLine()
   protected refusal(error: unknown): { kind: AgentHostStateKind; said: string; forget?: boolean; retry?: boolean };
   protected alive(socket: S): Promise<unknown>;                         // wake's question
   protected clearLists(): void;
   protected stateOf(kind: AgentHostStateKind): Partial<AgentHostState>; // origin, version, label, scopes, notice
   protected rootOf(line: HostLine): string;
   protected newMirror(line: HostLine): M;
   protected startFollowing(threadId: string, mirror: M): void;          // ends in reset() and take()
   protected stopFollowing(mirror: M): void;
   protected catalogOf(mirror: M): AgentCatalog;
   protected agentLabel(mirror: M): string;
   protected conversationCapabilities(): AgentCapabilities;
   // and every verb it has: send, interrupt, answer, configure, launch, rename, archive, remove, …
   ```

   The kit keeps the generation and the mirror's identity across every `await` it runs (`guard(generation, threadId,
   mirror)`), so a host's own async paths ask the same question in one call.
3. **What stays each host's, by its protocol**: wire codecs (`*-wire.ts`), the readers of its lists and threads
   (`*-shell.ts`, `paseo-agent.ts`, `*-thread.ts`), its socket's framing and handshake (Orca's E2EE, T3's DPoP, Paseo's
   hello), its credential's shape and its pairing, every command it sends, its errors in words, and its own features
   (T3's git, pull requests, issues, schedules, side store; Orca's bots; Paseo's sent pictures).
4. **The three differences found are made one rule each, by a failing test first** (see "Open questions"): the T3
   connect's generation checks, the stores' re-check after reading, and attention while work the turn left still runs.
5. **Common code stops living in T3's files**, in the first step, with T3's files re-exporting it so that no line of
   T3's logic changes before T3's own turn.

## Adding a fourth host on the kit

1. Its id in `HOST_IDS`, its name and mark in `HOST_INFO` and `assets/hosts/` (with its NOTICE), its section in
   `HOST_SECTIONS`, its switch in Settings (`main/settings.ts`, `shared/ipc.ts`), its construction in `main/app.ts`
   through the shared deps (≈38 lines in all, ≈10 if Settings keeps hosts in one map: open question 3).
2. Record the real program first: every frame both ways of one real session, secrets masked (as
   `tests/fixtures/{t3,orca,paseo}/`), and its schemas read from its own source. Nothing written from memory.
3. `shared/<id>-wire.ts`: its frames, its record on disk, its credential, its words for refusals.
4. `shared/<id>-thread.ts`: its thread into `AgentEvent`s through the teller; its list rows into `HostLine`s.
5. `main/<id>/client.ts`: `KitSocket` with its framing and liveness.
6. `main/<id>/link.ts`: `extends HostLink`, the hooks above, the verbs it has, words for the ones it lacks.
7. A `SealedStore` for its credential, if it has one.
8. `e2e/fixtures/<id>-fake.mjs` on the harness, played from the recording.
9. The conformance suite with its factory (on/off, refused credential, lost socket and backoff, a connect overtaken by
   a turn-off, the follow cap, attention, quit and open again), then its own unit tests from the recording, then
   `e2e/<id>-link.spec.ts`, then one real run.
10. The allowlist in `tests/ai-through-hosts.test.ts` if it starts anything; `docs/SECURITY.md` for its link.

## Migration, one host at a time

Each step is one commit (or two: the kit piece, then the host on it) on a branch of its own per host
(`refactor/host-kit-paseo`, then `-orca`, then `-t3`), in a worktree outside the shared tree, with a draft PR per host.
Before each step: `npm run typecheck`, `npm run lint`, the unit tests named, then the e2e suites named one per call
with `--max-failures=1` after `uptime`. After any step that touches what runs at start-up: start the
app once by hand and read its output before any suite. Only the suites of what changed run in a round; the full run
once per host, before its PR.

A step that changes behaviour (marked **behaviour**) gets its test first, proven to fail on the code before it (a
`git archive` copy of it); every other step is a refactor that the existing suites must pass unchanged,
before and after.

### Step 0. The common part out of T3's files (no behaviour)

Move `driverOfInstance`, `summaryOfLine`, `taskOfLine` (`t3-shell.ts:273–372`), `shortId`, `fitsMozelId`
(`t3-wire.ts:135–156`), `SocketLike`, `SocketMaker` (`t3/client.ts:8–16`), `Sealer` (`t3/auth.ts:16–21`) into the
kit; `t3-shell.ts`, `t3-wire.ts`, `t3/client.ts`, `t3/auth.ts` re-export them. Paseo, Orca and `host-stand-in.ts`
import from the kit. Grep `tests/` and `e2e/` for every moved name and path first (tests read sources as text).
Unit: `agent-hosts`, `host-held`, `host-stand-in`, `host-words`, `paseo-link`, `paseo-chat-gaps`, `orca-link`,
`orca-chat-gaps`, `orca-thread`, `t3-link`, `t3-subagents`, `ai-through-hosts`. E2E: `sidebar-hosts`, `inbox`.

### Paseo

| Step | What | Suites |
| --- | --- | --- |
| P1 | `SealedStore` + Paseo's password on it; its file read as the old build wrote it (a file made by the old build is a fixture) | unit `paseo-link`, `host-pairing`; e2e `host-pairing`, `paseo-link` (the password tests) |
| P2 | `KitSocket` + `PaseoSocket` on it (ping policy 10 s / 35 s) | unit `paseo-link`, `paseo-chat-gaps`; e2e `paseo-link` (the lost socket) |
| P3 | `HostLink` state machine, default verbs, capabilities table, `openApp` + Paseo on it; allowlist entry moves to the kit file | unit `paseo-link`, `agent-hosts`, `host-words`, `ai-through-hosts`; e2e `paseo-link`, `sidebar-hosts`, `host-pairing` |
| P4 | Line book + Paseo; **behaviour**: Paseo's attention waits for `held` as Orca's and T3's do | unit `paseo-link`, `host-held`; e2e `paseo-link`, `inbox`, `strip-elsewhere` |
| P5 | Follower + Paseo (`load`, `catchUp`, `resubscribe` end in `reset` and `take`) | unit `paseo-link`, `paseo-chat-gaps`, `host-held`; e2e `paseo-link` (quit and open again) |
| P6 | Teller and readers + `paseo-agent.ts` on them | unit `paseo-link` (the recording), `paseo-chat-gaps`; e2e `paseo-link` |
| P7 | Stand-in harness + `paseo-fake.mjs`; `host-kit.ts` for `paseo-link.spec.ts`; the conformance suite with Paseo as its first host | unit `paseo-link`, `host-kit-conformance`; e2e `paseo-link`, `host-pairing`, `sidebar-hosts` |
| P-real | `paseo-real.spec.ts` against a running Paseo (0.17.4), on Haiku | — |

### Orca

| Step | What | Suites |
| --- | --- | --- |
| O1 | `OrcaCredentialStore` on `SealedStore` | unit `orca-link`, `host-pairing`; e2e `orca-link` (pairing) |
| O2 | `OrcaSocket` on `KitSocket` (probe policy 20 s, 3 misses; E2EE stays in its framing) | unit `orca-link`, `orca-e2ee`, `orca-chat-gaps`; e2e `orca-link` |
| O3 | Orca on `HostLink`; `readRuntime` on the discovery helpers; `call()` kept for the bots | unit `orca-link`, `orca-bots`, `ai-through-hosts`; e2e `orca-link`, `orca-bots`, `sidebar-hosts` |
| O4 | Orca's lines (list + status merged in `rebuildLines`) on the line book | unit `orca-link`, `host-held`; e2e `orca-link`, `inbox`, `strip-elsewhere` |
| O5 | Orca's `subscribe` on the follower | unit `orca-link`, `orca-chat-gaps`; e2e `orca-link`, `orca-bots` (a bot's chat stands elsewhere) |
| O6 | `orca-thread.ts` on the teller where it tells notices and ends of calls | unit `orca-thread`, `orca-chat-gaps` |
| O7 | `orca-fake.mjs` on the harness; Orca in the conformance suite | unit `orca-link`, `orca-bots`, `host-kit-conformance`; e2e `orca-link`, `orca-bots` |
| O-real | `e2e/orca-real.spec.ts` and `e2e/orca-bots-real.spec.ts` against a running Orca | — |

### T3 Code, last

| Step | What | Suites |
| --- | --- | --- |
| T1 | `CredentialStore` on `SealedStore` (the DPoP key, the environment id); **behaviour**: the re-check after reading, for T3 and Paseo both | unit `t3-link`, `host-pairing`; e2e `t3-link` (pairing, renewal), `host-pairing` |
| T2 | `T3Socket` on `KitSocket` (Ack, Interrupt in its framing; ping 15 s / 45 s) | unit `t3-link`; e2e `t3-link`, `t3-conversation` |
| T3 | T3 on `HostLink` (descriptor, renewal, ticket in `open`); **behaviour**: generation checks after `follow` and in the `catch` | unit `t3-link`, `t3-provider-switch`, `host-limits`, `ai-through-hosts`; e2e `t3-link`, `t3-main`, `sidebar-hosts`, `host-pairing` |
| T4 | T3's shell on the line book (sub-agents' helpers as its `summaryOf` hook; `stillThere`, side store and branch hooks kept) | unit `t3-link`, `t3-subagents`, `t3-side`, `host-held`; e2e `t3-main`, `t3-phase1`, `inbox`, `strip-elsewhere`, `page-chat-t3` |
| T5 | T3's `subscribe`/`took` on the follower (`readHistory`, `inherit`, `fillOutputs` as `afterReset`) | unit `t3-link`, `t3-tools-shown`; e2e `t3-conversation`, `t3-chat`, `t3-input`, `t3-conversation-typing`, `t3-conversation-width`, `t3-conversation-window`, `t3-paste-peek`, `t3-provider-switch` |
| T6 | `t3-thread.ts` on the teller | unit `t3-link`, `t3-tools-shown`, `t3-subagents`; e2e `t3-conversation`, `t3-chat` |
| T7 | `t3-fake.mjs` on the harness; T3 in the conformance suite; `limitsOfT3` into T3's files; the re-exports of step 0 removed | unit `host-kit-conformance`, `host-limits`, all `t3-*`; e2e `t3-link`, `t3-branch`, `t3-main` |
| T-real | `t3-real`, `t3-chat-real`, `t3-main-real`, `t3-phase1-real`, `t3-branch-real` against a running T3 Code | — |

## Risks, and how each step guards against them

| Risk | Guard |
| --- | --- |
| A file of the profile read differently (`paseo-link.json` seals the bare password; `t3-link.json`, `orca-link.json` seal JSON; `paseo-client-id.json`) and a pairing silently lost | Each store's step reads a file written by the old build (kept as a fixture) and the user's own file is never rewritten by a read; file names unchanged |
| Work after an `await` acting on a world that moved on (seen before: a checkpoint written for a removed conversation; T3's connect) | The kit's `guard()` after every await it runs; the conformance suite turns a host off during its connect and during a follow |
| A host's reply changes shape (Paseo 0.17.4's `{agent, project}`) | The kit reads no wire; every host keeps its own parsing; a quit-and-open test per host in the conformance suite |
| The stand-ins grow apart from the real programs | The harness shares only transport; each host's real run at the end of its steps, against the installed version |
| A behaviour change hidden in a refactor (attention, generations, the store's cache) | Each is a step of its own, marked, its test failing first on the code before; every other step must pass the existing suites unchanged |
| Tests that read sources as text, and the allowlist (`tests/ai-through-hosts.test.ts` names `paseo/link.ts`, `orca/link.ts`, `t3/link.ts` for `open -b`) | Grep `tests/` and `e2e/` for moved names and paths before each step; the allowlist entry moves with `openApp` to the kit file |
| A test helper's "same" lines hide a difference (selectors per host: `.st-paseo-state`) | `host-kit.ts` takes the host's id; a spec is moved to it only when its own step touches it |
| Another branch's change rides along in a commit (a working tree shared by parallel work) | Worktree per host branch; files staged by name; `git diff --cached` read as lines in a call of its own |
| A loaded machine makes e2e fail at random steps | `uptime` before e2e; one suite per call; `--max-failures=1` |
| T3 last means T3's files re-export kit code for a while | The re-exports are listed in step 0 and removed in T7; a unit test names them so none is forgotten |

## Expected result

| | Lines now | Leave for the kit | ≈ Hook lines added | ≈ After |
| --- | ---: | ---: | ---: | ---: |
| Paseo | 2,503 | 486 | 20 | 2,040 |
| Orca | 4,325 (link 2,656; bots and E2EE 1,669) | 480 | 20 | 3,865 |
| T3 Code | 4,902 (link 3,840; branch, pulls, side 1,062) | 449, and 136 moved out in step 0; 23 move in | 20 | 4,360 |
| Kit (new) | — | — | — | ≈ 835 new + 136 moved |
| `main/app.ts` host wiring | 3 × 11 alike | 22 | 14 (one deps helper) | −19 |
| Stand-ins (three fakes) | 2,802 | 147 | 85 (harness) | 2,740 |
| Spec helpers (27 specs) | 141 | ≈ 115 | 25 | ≈ 50 |

Per area, lines of `link.ts` / lines that leave (the other files are counted in their own rows above):

| Area | Paseo | Orca | T3 |
| --- | --- | --- | --- |
| Words and capabilities | 52 / 22 | 51 / 21 | 71 / 12 |
| State machine, connect, reconnect | 170 / 108 | 203 / 117 | 223 / 112 |
| Discovery | 5 / 0 (+6 in `auth.ts`) | 31 / 10 | 9 / 6 |
| Pairing | 23 / 8 | 34 / 26 | 73 / 14 |
| Lists and rows | 176 / 32 | 174 / 46 | 240 / 28 |
| Following a conversation | 239 / 95 | 200 / 106 | 285 / 96 |
| Sending and answering | 105 / 19 | 123 / 13 | 278 / 14 |
| Thread verbs and launch | 98 / 44 | 111 / 31 | 200 / 14 |
| The host's own | 51 / 3 | 66 / 3 | 248 / 3 |
| Socket client (`client.ts`) | 210 / 48 | 264 / 50 | 185 / 52 |
| Credential store | 84 / 39 | 61 / 41 | 175 / 43 |
| Wire to events (teller, readers) | 840 / 62 | 844 / 16 | 1,023 / 55 |

In sum: about 1,400 lines leave the three hosts and about 970 come into the kit (136 of them moved as they are), so
`src/` shrinks by about 500 lines. That is not the gain to expect. The gains are:

- **A fourth host costs about a fifth less.** A host like Paseo was 2,503 lines and a 703-line stand-in. On the kit,
  what it writes is its protocol: a wire (≈190), a thread reader (≈780), link hooks and verbs (≈720), its socket's
  framing (≈160), its credential (≈45): ≈1,900 lines, a stand-in of ≈650, ≈38 lines elsewhere. It gets the state
  machine, backoff, generations, follow cap, attention, refusals in words, the store and the conformance suite already
  tested.
- **A fault is fixed once.** The three found here (T3's generations, the stores' cache, Paseo's early "Finished") each
  exist because the same code was written three times.

## How it was counted

- Members: a script cut each `link.ts`, `*-thread.ts`/`paseo-agent.ts` and client into class members and top-level
  declarations (each with its doc comment; the ranges above). Each member was compared with the member of the same
  name in the other two files: code lines only (comments and blank lines dropped), whitespace collapsed, `T3`, `Orca`,
  `Paseo` masked; similarity is Python's `difflib.SequenceMatcher` ratio over those lines, the higher of the two
  pairs.
- What leaves a host: a member with similarity ≥ 0.80 leaves whole; 0.50–0.79 leaves that share of its lines (a
  skeleton in the kit, a hook left behind); below 0.50 nothing; a verb of 5 lines or fewer that only refuses leaves
  all but one line (its words in the `lacks` table). Corrections by hand: `capabilities` keeps its `true`s and three
  lines (Paseo and Orca have 11, T3 21); `pairingWords` stays whole; `openApp` keeps one line; added by hand from the
  ranges named above: the ends of `connectOnce` (12 each), the attention of unfollowed lines (Paseo 3, Orca 5, T3 5),
  the generation guard and resubscription at the end of `follow` (5 each), `reset`/`take` (Paseo 8, Orca 11, T3 8),
  Paseo's `changed` (7) and `need` (4), discovery (Paseo 6, Orca 10, T3 6).
- Clients, stores, stand-ins, spec helpers: lines found verbatim (host names masked, lines over 12 characters, not
  comments) in another file of the same kind, then read by eye; the stand-ins' framing was compared with `diff`.
- The second measure, as a check: of each `link.ts`'s code lines, Paseo 290 of 663 (43 %), Orca 342 of 732 (46 %),
  T3 322 of 1,112 (28 %) appear verbatim in another link. The first measure takes 331, 373 and 299 of those files,
  which agrees.
- Not counted: the hook lines each host will add (estimated at 20), the kit's own tests, and the conformance suite
  (≈250 lines, new).

## Progress

Answers to the open questions (2026-11-27): step 0 first; the three differences made the safe way, each with a test that fails
on the code before (a connect overtaken never ends at "Connected"; the credential cache never takes back an older
value read while a pairing was written; "Finished" only when the host has no work left from the turn); one switch per
host in Settings, as today; real checks per host on Haiku; spec helpers moved only in the specs a
step touches; `NO_HOST_WORDS` names all three hosts. Status: accepted for step 0 and Paseo (P1–P7); Orca and T3 later.
Lines are `wc -l`, as above.

| Step | What was done | Lines |
| --- | --- | --- |
| 0 | `shared/host-kit/rows.ts` (`driverOfInstance`, `summaryOfLine`, `taskOfLine`; typed on `HostLine`/`HostProject`), `shared/host-kit/ids.ts` (`shortId`, `fitsMozelId`), `main/host-kit/socket.ts` (`SocketLike`, `SocketMaker`), `main/host-kit/sealed-store.ts` (`Sealer`). T3's four files re-export them (`tests/host-kit-reexports.test.ts` names each); Paseo, Orca and `host-stand-in.ts` import from the kit. `rows.ts` still imports T3's preset (the default its callers override) and `pullOfLink` until T7. | T3's files −129 (t3-shell 372 → 270, t3-wire −19, client −5, auth −3); kit 157; Paseo 2,503 (imports only) |
| P1 | `SealedStore<T>` (`main/host-kit/sealed-store.ts`) with an `encode`/`decode`/`cannotSeal` codec; `PaseoPasswordStore` is one (identity codec: the password sealed as it is). **Behaviour**: a read that began before a pairing or a forget was written keeps what was written (Orca's re-check, now the kit's); `tests/host-kit-sealed-store.test.ts` failed on the code before at "round 0: the read gave the older value" and passes. Files the old build wrote (`tests/fixtures/host-kit/paseo-link*.json`, made by the build before the kit) read as they were, unrewritten. | Paseo `auth.ts` 84 → 55 (−29); kit +59 (`sealed-store.ts` 9 → 68) |
| P2 | `KitSocket<W>` (`main/host-kit/socket.ts`): the socket's events, a text frame decoded, the waiting table with timeouts (`wait`, `take`), liveness as a policy (`{ ping, everyMs, lostAfterMs }` or `{ probe, afterMs, misses }`), one end that rejects every waiting call. `PaseoSocket` extends it: its frames, its hello, its ping (10 s / 35 s). New `tests/host-kit-socket.test.ts` (a stand-in socket: answer, timeout, end, both policies). No behaviour change. | Paseo `client.ts` 210 → 153 (−57); kit +133 (`socket.ts` 11 → 144) |
| P3 | `HostLink<S, F>` (`main/host-kit/link.ts`): the state machine (`setEnabled`, `wake`, `retry`, `disconnect`, one `connect` at a time, `lost`, `reconnect` for a pairing), `whyNot` from the host's `why` table, `ready()`, `capabilities()` as the host's `has` over a table of `false`s, the lacking verbs refused from its `lacks` table, `openApp` by `bundleId`. Paseo writes `discover`, `makeSocket`, `greet`, `follow`, `refusal`, `alive`, `clearLists`, `stateOf`, `dropped`. The allowlist entry for `open -b` moved from `paseo/link.ts` to the kit's file. **Behaviour**: a connect overtaken while it found the host (turned off during its first await) ends there; Paseo had the fault too, not only T3 (`host-kit-link.test.ts` failed on the code before: `'connected' !== 'off'`). **Wording**: `NO_HOST_WORDS` is now "Conversations need a host: turn on T3 Code, Orca or Paseo in Settings › Agents" (a test names every host; `e2e/t3-phase1.spec.ts` follows). | Paseo `link.ts` 1,042 → 855 (−187); kit +368 (`link.ts`) |
| P4 | The line book in `HostLink`: `projects` and `lines` (by the host's id), `keepLine` with one attention rule, `dropLine`, `projectList`, `projectOfRoot`, `threads`, `line`, `owns`, `summaries`, `tasks`; hooks `preset`, `ownIdOf`, `rootOf`, `followed`, `followedSummary`, `failedLine`. Paseo keeps each agent's record (`agents`) and gives the kit its line. **Behaviour**: an agent nobody follows says "Finished" only when the background work its turn left has ended, as Orca's and T3's lines do (`host-kit-link.test.ts` failed on the code before: `['done']` where `[]` was expected while the work ran). The stand-in gained `backgroundElsewhere`. | Paseo `link.ts` 855 → 833 (−22); kit `link.ts` 368 → 451 (+83) |
| P5 | The follower in `HostLink<S, F, M extends KitMirror>`: `mirrors`, `view`, `thread`, `trim` (16 at most), `followed`, `followedSummary`, `reset` (a thread read whole: rebuilt, told again, held), `take` (events applied, what changed said), `tellAgain`, `apply`, `hold`, `draft`; hooks `placeholder`, `newMirror` (from `blankMirror`), `opened`, `conversationCapabilities`, `catalogOf`, `agentLabel`, `decorate` (Paseo's sent pictures), `rebuilt` (Paseo's "requires attention" as read). Paseo's `load` ends in `reset`, its `catchUp` and pushes in `take`. No behaviour change. | Paseo `link.ts` 833 → 744 (−89); kit `link.ts` 451 → 599 (+148) |
| P6 | `EventTeller` (`shared/host-kit/teller.ts`: `user`, `text` streamed or whole, `thinking`, `thoughtEnd`, `notice` done or running, `todos`, `tool` with its output and its end, `forget`) and the readers (`shared/host-kit/readers.ts`, a file of its own rather than inside `teller.ts`: `rec`, `list`, `str`, `strOr`, `num`, `ms`, `jsonWords`, `QUESTION_TOOLS`). `paseo-agent.ts` tells every entry through it; which wire item is which entry stays Paseo's. New `tests/host-kit-teller.test.ts`. No behaviour change (the recorded runs in `paseo-link.test.ts` give the same events). | `paseo-agent.ts` 840 → 776 (−64); kit +145 (`teller.ts` 116, `readers.ts` 29) |
| P7 | The stand-in harness `host-kit-fake.mjs` (`acceptSocket` for the upgrade and the frames, `wsFrame`, `readWsFrame`, `recordingLines`, `runAlone`); `paseo-fake.mjs` on it, its protocol unchanged. `host-kit.ts` (`hostSpec(app, hostId)`: bridge, state, threads, the host's block, a row, the conversation's parts), taken by `paseo-link.spec.ts`. `host-kit-conformance.test.ts`, one suite every host passes through a factory, Paseo the first: on and off, a refused and a right credential, a lost socket back by itself, a connect overtaken by a turn-off, the follow cap of 16, "Finished" after the work a turn left, quit and opened again (7 cases). | `paseo-fake.mjs` 710 → 660 (−50); `paseo-link.spec.ts` 336 → 322 (−14); harness 86, spec helpers 31, conformance 225 |

After P7, Paseo is 2,055 lines (2,503 before: −448, −18 %; 0016 estimated ≈2,040). The kit is 1,093 lines in `src/`
(rows 113, ids 24, readers 29, teller 116, socket 144, sealed store 68, link 599) and 117 in `e2e/`; 0016 estimated
≈835 new + 136 moved.

**P-real, Paseo (2026-11-27).** `paseo-real.spec.ts`, on Claude Haiku (6 agent turns a run, plus Paseo's own
title helper), against a Paseo 0.17.4 daemon that was running and open (`/api/status` 200); nothing of its settings
was changed (the spec adds its scratch project and
removes it at the end). The spec now also stops before the plan turn unless the session still names Haiku, and checks
the plan turn's model after it.

| Run | Result | Models seen |
| --- | --- | --- |
| 1 | 1 of 7, then stopped: Mozel's side passed (agent made on Haiku, its permission under its call); Paseo's own web client, driven beside it for pictures, did not open the agent (it looks for the workspace by the run's tag, and Paseo 0.17.4 named the workspace "Write hi to new text file"), so the check of Paseo's page timed out. Not a fault of the link. | the test's agent: `claude-haiku-5-5` only |
| 2 | 7 of 7 with Paseo's web client left out (`MOZEL_PASEO_APP` pointing nowhere; the spec's own observer still checks Paseo's side through the daemon's protocol) | the test's agent: `claude-haiku-5-5` only |

In both recordings the only other model is that of an agent already running on the machine (`claude-opus-5-5`),
listed by Paseo and not started by the spec. Left open: the spec's `webOn` should find the agent another way than by the tag in
the workspace's name.

## Open questions (answered under "Progress")

1. **Step 0 before Paseo.** The common code that lives in T3's files today would move first, with T3's files
   re-exporting it so that T3's logic is untouched until its turn. Is that within "one host at a time"?
2. **Three differences: one rule each, or as they are?** Recommended: one rule, each in a step of its own with its
   test failing first.
   - Attention while work the turn left still runs: Paseo says "Finished" at once (and nothing when the work ends);
     Orca and T3 wait for it.
   - T3's connect does not check whether it was overtaken (turned off, a newer connect) after following and in its
     `catch`; Paseo's and Orca's do.
   - A stored credential read while a pairing is written: Orca keeps the new one; T3 and Paseo may keep the old one.
3. **Settings' switch per host.** Today one boolean per host (`settings.t3`, `paseo`, `orca`), so each host touches
   Settings, the IPC schema and three places of `app.ts`. Keep it, or one map `hosts: { t3: true, … }` with the old
   keys read once?
4. **Real runs.** Each host ends with its real program (Paseo-real 1 spec, Orca 2, T3 5), on Haiku. How many runs per
   spec?
5. **The spec helpers** (141 lines in 27 specs): only in the link specs a step touches (proposed), or all 27 at once?
6. `NO_HOST_WORDS` (`main/agent-hosts.ts:19`) still says "Conversations need T3 Code" with three hosts: change it to
   name every host, in step P3?
