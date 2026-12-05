# 0017. A board's diagrams laid out by Mozel: the AI gives structure, Mozel places and routes

Date: 2026-11-28 · Status: accepted and built (option C on A; no package) · Builds on a board's own conversation and
board tabs.

## Question

Reported 2026-11-28, with a screenshot of a Kubernetes cluster an AI had drawn on a board: diagrams should come out
cleaner; shapes overlapped and the drawing was hard to read. Whatever is needed to lay diagrams out well was to be
designed.

What the screenshot shows, and why (read from `shared/board-ai.ts`, `renderer/components/board.ts` before this change):

| Seen | Cause |
| --- | --- |
| Arrows through boxes and groups (API Server → kubelet through etcd and Worker Node 1) | Every arrow is a straight line from outline to outline; nothing knows what stands between |
| Labels on a box's words (one printed into the middle of "kube-proxy", another run into "etcd") | A label stands at the arrow's middle, wherever that is |
| A label on a group's title ("kubectl" over "Control Plane") | The same; the title is not known as something to avoid |
| Long arrows across another group, two arrows nearly on one line | The AI wrote every coordinate itself, with no view of the result |

The faults are of placement, and the model cannot see what it places. So the fix is to take placement away from it.

## Options

| | (A) Mozel's own layered layout | (B) A library: elkjs (ELK's layered algorithm), or dagre | (C) The AI gives structure only |
| --- | --- | --- | --- |
| What it is | Sugiyama in Mozel: cycles broken, ranks, crossing reduction, coordinates; groups laid out inside out; orthogonal routing (A*) round shapes; labels placed on clear stretches | ELK Layered: compound (nested) nodes, orthogonal routing, ports, label placement, many options. dagre: layered, no nested groups (clusters only roughly), no orthogonal routing | The `board-ops` the AI returns name shapes, the group each stands in (`in`), arrows and labels; no x, y, w, h |
| Quality | Good for the diagrams a conversation draws (tens of shapes, two levels of groups): measured clean on the reported example, both directions | ELK: the best of the three, on any size, with ports and edge bundling. dagre: no better than (A) for groups | Decides nothing alone: it is the input that (A) or (B) needs |
| Cost | 787 lines of pure TypeScript (`shared/board-layout.ts`, counted with `wc -l`), unit-testable | elkjs 0.12.1: EPL-2.0 OR GPL-3.0-or-later; 8.2 MB unpacked, `elk.bundled.js` 1.6 MB and `elk-worker.min.js` 1.6 MB (sizes from the tarball's listing); no dependencies; runs in a Web Worker or in Node, no network. dagre (`@dagrejs/dagre` 3.1.4): MIT, 1.4 MB unpacked, one dependency (`@dagrejs/graphlib`) | The AI's instructions change; the parser takes one more op (`layout`) |
| Risk | Our own code to keep; a corner case (very large boards, many arrows through one channel) routes less well than ELK | A new package, which the project adds only after explicit approval; EPL-2.0 is weak copyleft (changes to ELK's own files must be published; using it is fine); ELK's async API means the board's apply becomes async | Without (A) or (B) nothing changes |

## Decision

**C, laid out by A.** The AI gives structure; Mozel lays it out with its own layered layout, routes the arrows at right
angles and places their labels. No package. B (elkjs) is the upgrade path if real use shows diagrams that (A) draws
badly (very large ones, or a need for ports and bundled edges); it would replace `layoutDiagram` and `routeBoard` behind
the same two functions. **Not installed. If it is ever wanted: `elkjs@0.12.1`** (published 2026-10-28; 0.12.2 of
2026-11-25 is too new to pin), license EPL-2.0 OR GPL-3.0-or-later, 8,230,510 bytes unpacked, integrity
`sha512-IhMYKHE4S2vtx0QrhBP3lYOIKDeIiJXBrdq9MGYkuB8ZHqhrBnHNfSUndjXFewrX1CPK8chwq+2NA0K0hliYuw==`, no dependencies.

**Decided 2026-11-28: no elkjs.** Mozel's own layout stays the only one; the package is not to be proposed again for
this unless the need is raised anew.

## What was built

- `shared/board-layout.ts`:
  - `layoutDiagram(nodes, edges, direction)`: per group, from the innermost out: its members laid out in layers (DFS to
    break cycles, longest-path ranks with sources pulled up to their followers, a placeholder in each rank a long edge
    crosses, twelve barycentre sweeps keeping the order with the fewest crossings, places across by isotonic regression
    to the median of the neighbours); the group then sized to its members plus 24 pt padding and 40 pt at its top for its
    title, and as wide as its title needs. Between two ranks the gap holds the widest label of the edges that cross it.
    Everything on the 8 pt grid.
  - `routeBoard(board)`: for every arrow with `route: 'elbow'`, A* over a sparse grid (the sides of every shape in
    reach, padded 14 pt, the channels' middles, the ports' lines); a state is a crossing and its heading; a bend costs
    30 pt, a stretch another arrow uses or runs beside (closer than 12 pt), or a group's side, costs more. Ports: the
    middle of each side, and at 30 % / 70 % of a box's sides; a port another arrow took costs more. Obstacles: every
    shape that is not an end of the arrow or a group holding an end; the titles of the groups it runs inside. An arrow
    with no way round is drawn straight. Worked out once per board state (a `WeakMap` on the items list).
  - `placeLabel`: on the longest stretch first, its middle first, then sliding by the grid; the first place that lies on
    no shape, no group title, no other label and across no group's side; else the least bad.
  - Word widths are estimated per character (CJK a full em); `labelSize` matches the board's label style.
- `shared/board.ts`: an arrow may carry `route: 'elbow'` (kept in the file; an older Mozel ignores it and draws it straight).
- `shared/board-ai.ts`: every arrow an AI connects is `elbow`; what an answer adds without a place, with the groups made
  of it, is laid out when it is two or more shapes joined by an arrow or a group (else the old column placement); it
  stands at the right of what was on the board. `{"op":"layout","direction":"down"}` turns the drawing; with `ids` it
  tidies shapes already there (with what their groups hold). A shape without a size gets one its words fit. The
  instructions now ask for structure, not places.
- `renderer/components/board.ts`: elbow arrows as polylines through their bends, the head on the last stretch, hit
  testing along every stretch, labels where the router put them, and every arrow masked under every label (the label's
  ground is translucent; a line through its words read as struck out).

What stays as it was: shapes and arrows a user draws (straight), a drawing an AI gives places for, every move a user
makes afterwards (layout happens once, when the drawing lands; routes follow the shapes wherever they are moved).

## Proof

- `tests/board-layout.test.ts` lays out the reported example (`tests/board-k8s-fixture.ts`: 15 shapes, 3 groups, 13
  labelled arrows, rebuilt from the screenshot) left to right and top down, and checks: no shape on another, groups
  apart, every member inside its group with the padding and below the title, no stretch at an angle, no stretch through a
  shape that is not its end or its end's group, none over a group's title, every label on nothing and on no other label;
  and that the check itself names a shape moved onto another.
- `e2e/board-diagram.spec.ts` sends the same drawing as the stand-in's answer and checks the file with the same rules,
  then the window: every label's drawn box against every shape's and every group title's words.
- Pictures (not in the repo): before, the build before this change with the AI's own coordinates; after, this build.

## Limits

- Word widths are estimated: a font much wider than the system's could make a label a few points longer than placed.
- Groups are known from where shapes lie (a shape wholly inside another); routing reads them on boards of up to 400
  shapes, as the renderer does.
- A drawing added to an existing diagram is laid out as its own block beside it; `layout` with ids tidies both together.
