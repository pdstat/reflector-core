# 0027. A QuickJS budget for each replay fixture

## Status

Accepted

## Context

Caido runs the engine in QuickJS, on the thread that serves its UI: while one turn of the event loop
runs, the UI is frozen. The same code runs tens of times faster in Node, so a contributor testing
there sees nothing. The stalls users met came from bodies of 1 MB and more, while the replay
fixtures are under 2 KB.

## Decision

`scripts/check-quickjs.ts` runs in CI. It bundles the engine, scans every `*.fixture.ts` and the
generated 1-2 MB pages of `tests/replay/largePages.ts` in `quickjs-emscripten`, and checks the
longest turn of each scan two ways:

- **Work**, counted by QuickJS's interrupt handler. The count does not depend on the machine: in
  this pass the VM's clock runs by work done, and its timers and random numbers are deterministic. Each fixture's count is in
  `quickjs-budgets.json`, and the check fails when one grows by more than 25% (small counts may also
  move by two units).
- **Time**, 2 seconds plus 5 ms for each unit of work allowed. Native string work barely counts as
  work, so only time shows it. This is a second pass, on a real clock, since code that pauses after
  50 ms of native work never would on the first pass's clock. The limit is loose because CI runners
  differ.

A scan that throws, aborts or finds nothing fails too. `node scripts/check-quickjs.ts --update`
rewrites the budgets; the diff shows in review what a change costs.

## Alternatives considered

- Time alone: a limit loose enough for a slow runner misses most regressions.
- Total work of a scan: a long scan that yields does not freeze the UI.
- One limit for every fixture: the large pages would set it, and hide growth in the rest.

## Consequences

The budgets record today's turns; they do not say those turns are short enough. Work that can be split
pauses through `Pacer` (`src/utils/pacer.ts`). One HTML parse cannot: `node-html-parser` runs in one
turn, and slows with the square of the tags a probe leaves open, which sets the largest budget.
WebAssembly runs slower than Caido's native build, so times here are not Caido's.
