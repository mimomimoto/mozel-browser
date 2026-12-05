# 0010. The agent made visible, and the last gaps

Date: 2026-11-17. Status: accepted; the new surfaces are designed in a study before they are
built.

## 1. The requirement (2026-11-17)

Of the gaps left in 0007 (section 5), all four offered were chosen for building, and five new
requirements were added: the agent's state should be readable as a picture; the harness (skills,
`AGENTS.md`-style instruction files, hooks and the other settings written in words) should be drawn
in a form a person reads easily, and changed by giving instructions there; Mozel's parts and the
agent should work together seamlessly; filters should tidy the tabs (with room for more ideas of
that kind); and the interface should keep cognitive load as low as possible.

The four chosen gaps:

1. **A settled task's worktree cleared after a time**: only when nothing in it would be lost
   (merged, or pushed as it stands, with no uncommitted change); a setting, kept by default; a
   conversation brought back makes its worktree again from its branch.
2. **Outside agents sign in through the browser** (T3 Code's way) instead of a key copied by hand;
   the door stays on 127.0.0.1 and closed unless opened; what comes through it still asks first.
   Removed later with the keys for agents outside Mozel: the door answers
   Mozel's bridge and the conversations Mozel started, and no web page at all.
3. **Another app's window in the field** (T3 Code's snap-shot, Zeron's appshots): the "not now" of
   2026-11-16 is lifted; it asks the system for screen recording when first used.
4. **The small rest**: GitCafe's base and issues, Bitbucket's issues, quiet Markdown signs and
   italics in the field, a dialog of a frame from another site in a lent tab, what is left
   running on Windows.

The new requirements:

5. **The harness as a picture, and steered from it**: what an agent is given (its instruction
   files such as `CLAUDE.md` and `AGENTS.md`, skills, hooks, MCP servers, settings and leaves,
   Mozel's own standing words and memory), drawn so that a person reads it at a glance, and
   changed by saying what should change there.
6. **The agent's state as a picture**: what it is doing, waiting for, has left running and has
   changed, without reading the transcript.
7. **Seamless links between Mozel's parts and the agent**: tabs, editors, terminals, reviews,
   pages handed to it and back.
8. **Filters that tidy the tabs**, and more ideas of that kind.
9. **The least cognitive load possible**: a standing rule for every surface above.

## 2. The order of work

- 5, 6 and 8 are new surfaces: a design study first, several named concepts on the real app to
  choose from, as the earlier studies were; 7 and 9 are judged in the same study, as qualities of
  each concept. Each reference's own way is read in its source before a concept leans on it, and a
  gap against them is written "not built yet".
- 1 to 4 are built in that order meanwhile, each with its tests proven on the build before and its
  pictures.

## 3. The choices from the study (2026-11-17)

- **The harness: H1 · Layers.**
- **The agent's state: S1 · Beads that speak.**
- **The list: none of the three concepts.** Instead: filters of the sidebar's tabs by their kind
  (pages, editors, conversations with agents, terminals), and other filters that make the tabs
  tidier and easier to read, looked for in the references and built.

Order: S1 first (it changes the rows every filter shows), then the filters, then H1.

## 4. Where it stands (2026-11-17, evening)

| Item | Built | Not built yet |
|---|---|---|
| 1. Settled worktrees cleared | the rule, kept by default; Clear Now with its report, a project's own rule, unused folders listed | T3 Code's "delete worktrees with deleted threads" (Mozel's put-away task takes its worktree already) |
| 2. Sign-in through the browser | OAuth for the door; real Claude Code and Codex signed in (since removed) | — |
| 3. Another app's window | "A Window…" under the clip; its windows front to back with their apps and icons, and a system-wide key that takes the window in front into the field over any app | — (its text is read through accessibility) |
| 4. The small rest | GitCafe's base and issues, italics and quiet signs, a frame's dialogs, "Leave this page?" in a lent tab, Windows' running things (not run on Windows) | Bitbucket's issues (no endpoint in its API) |
| 5. The harness | H1 layers, MCP servers, Check for Contradictions, the context window, a change said in words | other ACP agents' own files (the Gemini CLI's and OpenCode's are read, and both are asked; settings and hooks are changed by saying) |
| 6. The agent's state | S1 beads that speak, on the rail | — |
| 8. Filters | by kind and by need, copies; what a filter shows put into a folder or closed with Undo | a project as a scope, labels, a filter kept across a restart (arranged by need) |
