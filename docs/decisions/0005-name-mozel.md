# ADR 0005 — The name is Mozel

Date: 2026-11-14 (night) · Status: accepted: **Mozel**

**Decision.** A day after the app became Muv (ADR 0003), the name changes again, to Mozel. It is
written "Mozel" in text and lowercase in the wordmark, and everything follows as last time: the
app, its code and documents, the repository, the folder. Muv was itself shared by several other
apps; Mozel was preferred as a name of the app's own.

## What the rename took
- Every tracked text file but the recordings of other programs, which do not hold the name: the
  name in its three forms (Muv, muv, MUV). With it the package and product name, the bundle id,
  the chrome's scheme (`mozel://`), the bridge (`window.mozel`), the environment variables
  (`MOZEL_…`), the tmux server (`-L mozel`), the build and the release workflow.
- The wordmark, which is drawn and not typed: five letters in the icon's strokes
  (`renderer/lib/brand.ts`). The icon itself is an m and stays.
- A profile left under a former name moves to the new one at the first start: the folder of
  the later name first (`Muv`, then `MIMO`), with the paths inside it; not one a packaged build
  sealed, nor one a running copy of the former app holds (`carryOver` in `main/profile.ts`).
  The web session is `persist:web` under either name, so sign-ins come along with the folder.
- A file exported under a former name is still taken (`data:import`).
- Not carried: secrets kept with the system's key ("Muv Safe Storage"), which the renamed app
  cannot read. On the day there were none, and a build run from source does not seal its
  cookies. No terminal session was kept on the tmux server of the old name.
- Not changed by this repository: a `.env` or repository secrets that name `MUV_…` keys (the
  build reads `MOZEL_…`).
