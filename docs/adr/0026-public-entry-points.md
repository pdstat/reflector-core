# 0026. Public entry points

## Status

Accepted

## Context

Every module of `src/` and the published test helpers could be imported by its path, so any rename
was a breaking change, and nothing told an integrator which modules were meant for them.

## Decision

The public API is four entry points:

- `@pdstat/reflector-core` (`src/index.ts`): running the engine, writing extensions, and reading
  and reporting results.
- `./testing` (`tests/testing.ts`): fake requests, responses and transport, `scanWith`, and the
  replay harness. It runs in any JavaScript host.
- `./testing/contract`: checks data against the REFLECTOR_DATA schema. It is apart from `./testing`
  because it needs Node and `ajv`, an optional peer dependency.
- `./testing/setup`: a Vitest setup file that checks every block a host's tests build.

`./contracts/*` serves the schema file. `tests/publicApi.test.ts` lists the values the first two
export. No other path of the package can be imported.

`examples/` holds extensions written against the entry points only. They are tested here and not
published; `CONTRIBUTING.md` explains them.

## Alternatives considered

- Keep the deep paths beside the root: every module stays public API.
- One entry point per area (`/extensions`, `/reporting`): more paths to learn, and a bundler drops
  unused exports from one root as well.
- Export the scan SDK fakes the engine's own tests use: they expose internals that change often.

## Consequences

Tests of engine internals can only live in this repo. Removing or changing an exported name is a major
version, as is a new version of the REFLECTOR_DATA schema. What a scan detects is not part of the
API: a minor or patch version may find more, or grade it differently.
