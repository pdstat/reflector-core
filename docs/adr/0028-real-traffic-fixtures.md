# 0028. Real-traffic fixtures stay local

## Status

Accepted

## Context

Replay fixtures made from captures of real sites catch what synthetic ones miss, but they hold other
people's traffic and this repository is public. They test the engine, and some import its internals.

## Decision

They live in `tests/replay/fixtures/real/` in the maintainer's clone, which `.gitignore` excludes,
with a local git repository of their own that has no remote. `pnpm test:real` runs them; `pnpm test`
and CI do not.

Two checks back up `.gitignore`: `scripts/check-private-fixtures.ts`, a hook and a CI step, fails
when anything there is staged or tracked, and `scripts/check-package.ts` fails when the package
would include any of it.

## Alternatives considered

- Keeping them in Reflector++: engine changes would need the plugin linked to the clone to be tested
  on them, and 1.0.0 closes the deep imports they use.
- A private repository or encrypted files: the captures would leave the machine.

## Consequences

Other contributors cannot run them; a bug found with one needs a synthetic fixture beside it. The
hook stops a commit locally. The CI step runs after a push, so it reports a leak and cannot prevent
one.
