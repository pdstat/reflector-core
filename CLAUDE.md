# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

reflector-core (`@pdstat/reflector-core`) is the detection and probing engine of Reflector++
(https://github.com/pdstat/CaidoReflectorPP), a Caido plugin: it finds HTTP parameter
reflections, resolves their context, detects encodings and confirms breakouts with probes. It
runs in any JavaScript host; the host supplies the transport, options and hooks
(`docs/adr/0023-extract-reflector-core.md`).

## Commands

```bash
pnpm install

# Committed tests with coverage; when coverage rises, the thresholds in vitest.config.ts are
# rewritten to the new floor: commit them (docs/adr/0020)
pnpm test

# A single test file
npx vitest run tests/<filename>.test.ts

# The gitignored real-traffic fixtures, on the maintainer's machine (docs/adr/0028)
pnpm test:real

# Scan the replay fixtures and large pages in QuickJS, against quickjs-budgets.json
# (docs/adr/0027); --update rewrites the budgets
node scripts/check-quickjs.ts

# Type-check (tests, the engine under tsconfig.engine.json, scripts, lint rules), lint, format
pnpm typecheck
pnpm lint
pnpm format:check

# Unused files, exports and dependencies (knip), duplicated source (jscpd)
pnpm knip
pnpm duplication

# src/ imports nothing host-specific and bundles for a browser
node scripts/check-engine.ts

# Compile to dist/, then check what npm would publish and that Node loads it (docs/adr/0024)
pnpm build && node scripts/check-package.ts

# The project's own lint rules (eslint-rules/)
pnpm test:eslint-rules

# Property tests with random seeds, as the weekly job does
FC_SEED=random FC_NUM_RUNS=10000 pnpm test:properties

# Mutation-test the deterministic core, then check each file's score against
# mutation-thresholds.json; --ratchet raises thresholds
pnpm test:mutation && node scripts/check-mutation-scores.ts

# Install the git hooks, once per clone
prek install
```

## Decisions and CI

Decisions about tooling, structure and conventions are Architecture Decision Records in
`docs/adr/`; read the relevant one before changing what it covers, and add a new one to change
a decision. Conventions that a linter, hook or CI job enforces are not repeated here: the CI jobs
are in `.github/workflows/ci.yml` (docs/adr/0014), the hooks in `.pre-commit-config.yaml`.

## Layout

- `src/core/` — the API: `engine.ts` (`createEngine`, `scan`), `transport.ts`, `scan.ts`,
  `options.ts`, `hooks.ts`, `state.ts`, `extensions.ts` (`DEFAULT_EXTENSIONS`),
  `extensionSettings.ts` (their options and state), `codec.ts`,
  `inputSource.ts`, `check.ts` and `enricher.ts` (enrichers and severity rules) with their
  runners, the request interfaces (`http.ts`), types, constants
- `src/analysis/` — detection: body reflection (`bodyReflection/`), headers, input sources,
  cache, SSTI, CRLF, JSONP, scoring and the markdown report (`reporting.ts`)
- `src/payload/` — context detection and probe payloads for HTML, JS and JSON responses
- `src/net/` — the per-domain probe limiter
- `src/stores/`, `src/utils/` — tested-param stores held in `EngineState`, helpers
- `src/index.ts`, `tests/testing.ts` — the public entry points, the package root and `./testing`
  (docs/adr/0026); a new public name goes there and into `tests/publicApi.test.ts`
- `tests/` — Vitest tests; `tests/fakes/scan.ts` holds the public `scanWith` and `fakeTransport`
- `examples/` — extensions written against the public entry points only, tested here
- `contracts/` — the REFLECTOR_DATA schema and the context corpus

`src/` uses no Node, DOM or Caido API and imports only itself and browser-safe packages
(`node-html-parser`, `tldts`); `engine-globals.d.ts` declares the host globals it uses.
Source is imported through `package.json` `imports`, such as `#analysis/contextMap`
(docs/adr/0016); the repo's tools read the `.ts` files through the `reflector-core-source`
condition, and the published package resolves to `dist/` (docs/adr/0024).

## Testing

Vitest with `describe`/`it`/`expect`/`vi` as globals. Property tests (`tests/*.property.test.ts`,
docs/adr/0010) run with one fixed seed in every run, set in `tests/fastCheckSetup.ts`; a weekly
job runs them with random seeds. Mutation tests (docs/adr/0009) run Stryker over the files in
`stryker.config.json`, weekly and on demand, in the shards `mutation-shards.json` defines. On
WSL, run Stryker from a checkout on the Linux filesystem: under `/mnt/` it times out.

Contract tests (docs/adr/0011) guard the outputs other programs read:

- Every `REFLECTOR_DATA` block a test builds is validated against
  `contracts/reflector-data.schema.json` by `tests/contracts/setup.ts`. A field or value change
  means a schema change in the same PR.
- `contracts/context-corpus/expected.json` holds the context of each case in `cases.json`. When
  detection changes a context, `tests/contracts/contextCorpus.test.ts` fails; rewrite the file
  with `npx vitest run tests/contracts -u` and review its diff.

Real-traffic fixtures are in `tests/replay/fixtures/real/`, a local git repository of their own
that this one ignores. Never commit, copy or quote them here: the repository is public. After a
deliberate change, commit it in that local repository.

A detection change is run on them, and by Reflector++ against its deliberately vulnerable test
server (vuln-reflector), before release, with Reflector++ linked to this clone's `dist/`
(Reflector++'s CLAUDE.md, "Engine").

## Releasing

1. A PR sets the new `version` in `package.json`: a major for a breaking change to an
   entry point or the REFLECTOR_DATA schema, a minor for an addition or a detection change, a
   patch otherwise (docs/adr/0026). Merge it.
2. On the merged `main`, tag and push: `git tag -a vX.Y.Z -m X.Y.Z && git push origin vX.Y.Z`.
3. `.github/workflows/release.yml` checks the tag against `package.json`, runs the checks and
   publishes with provenance. npm trusts that workflow (trusted publishing): there is no npm
   token, and the package refuses token publishes (docs/adr/0024).
4. Check it: `npm view @pdstat/reflector-core@X.Y.Z dist.attestations`, then pin `X.Y.Z` in
   Reflector++.

## Context detection is mirrored in param-repeater

param-repeater (https://github.com/pdstat/param-repeater) labels reflections with this engine's
canonical context names, using a Java port of `payload/responseBodyPayloadGenerator.ts`,
`analysis/bodyReflection/contextResolution.ts`, `analysis/contextMap.ts`,
`analysis/bodyReflection/context.ts`, `payload/jsResponseBodyPayloadGenerator.ts`,
`payload/jsQuoteTable.ts`, `payload/tagPositions.ts` and `analysis/xmlSse.ts`. When a change moves
a context, the context corpus test fails; its diff is what to tell that side. There, `scripts/reflector-parity/generate.sh /path/to/reflector-core` re-runs this code over its
parity corpus (it bundles `src/` under the `reflector-core-source` condition).
