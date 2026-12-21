# 0024. Publish compiled JavaScript

## Status

Accepted

## Context

The package's `exports` and `imports` pointed at `.ts` files. Bundlers that compile TypeScript
could use that, but Node does not strip types inside `node_modules`, so a CLI on plain Node could
not import the engine. The repo's own tools (Vitest, tsc, ESLint, esbuild) must keep reading the
source, with no build before a test run.

## Decision

`pnpm build` runs `tsc -p tsconfig.build.json`, which emits `.js` and `.d.ts` files to `dist/`
for `src/`, `tests/fakes/`, `tests/replay/replayHarness.ts` and `tests/contracts/setup.ts`.
npm publishes `dist/` and `contracts/reflector-data.schema.json`. A host's Vitest loads
`@pdstat/reflector-core/testing/contracts/setup` to check every REFLECTOR_DATA block its tests
build (docs/adr/0011); it needs `ajv`, an optional peer dependency.
`exports` keeps the deep paths: `./*` maps to `dist/src/`, `./testing/*` to `dist/tests/`.
Each `imports` entry has three targets: the custom condition `reflector-core-source` points at
the `.ts` file, `types` and `default` at `dist/`. tsc (`customConditions`), Vitest
(`ssr.resolve.conditions`) and esbuild in `scripts/check-engine.ts` (`conditions`) set it.
`scripts/check-package.ts`, run in CI after the build, checks what npm would pack and imports
every built module by the package's name.

A tag `vX.Y.Z` that matches `package.json` runs `.github/workflows/release.yml`, which tests,
builds, checks the package and runs `npm publish` with provenance.
npm trusts that workflow (trusted publishing), so no npm token is stored in the repo.

## Alternatives considered

- Publish the `.ts` source: no build step, but plain Node cannot load it.
- A bundler (tsup, Rollup): one file per entry, but the deep paths would need an entry each, and
  tsc already emits the same module graph.
- A TypeScript path alias in place of the condition: the mapping would be repeated in each tool
  (docs/adr/0016).

## Consequences

Anything that runs the source from a checkout, such as param-repeater's parity script, must set
the `reflector-core-source` condition (`node --conditions=reflector-core-source`, `tsx -C`),
or build first. A new `imports` entry needs all three targets. Every exported module is public
API until a public entry point narrows it.
