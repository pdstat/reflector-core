# Architecture Decision Records

The format and rules are in [ADR-0001](0001-record-architecture-decisions.md).
`scripts/check-adrs.ts` checks every record in CI. These records were made in
[Reflector++](https://github.com/pdstat/CaidoReflectorPP), where the engine started, and keep
their numbers; the ones about the plugin alone stayed there.

| ADR                                              | Title                                          |
| ------------------------------------------------ | ---------------------------------------------- |
| [0001](0001-record-architecture-decisions.md)    | Record architecture decisions                  |
| [0002](0002-pin-dependencies-and-harden-pnpm.md) | Pin dependencies and harden pnpm               |
| [0003](0003-eslint-as-the-linter.md)             | ESLint as the linter                           |
| [0005](0005-strict-typescript.md)                | Strict TypeScript                              |
| [0006](0006-naming-conventions.md)               | Naming conventions                             |
| [0007](0007-no-magic-numbers-or-strings.md)      | No magic numbers or strings                    |
| [0009](0009-mutation-testing.md)                 | Mutation testing with Stryker                  |
| [0010](0010-property-based-testing.md)           | Property-based testing with fast-check         |
| [0011](0011-contract-tests.md)                   | Contract tests for outputs other programs read |
| [0012](0012-comment-policy.md)                   | Comment policy                                 |
| [0013](0013-prettier-as-the-formatter.md)        | Prettier as the formatter                      |
| [0014](0014-ci-pipeline-and-merge-gates.md)      | CI pipeline and merge gates                    |
| [0015](0015-additional-lint-rules.md)            | Additional lint rules                          |
| [0016](0016-subpath-imports.md)                  | Subpath imports                                |
| [0017](0017-typescript-everywhere.md)            | TypeScript everywhere                          |
| [0018](0018-vitest-as-the-test-runner.md)        | Vitest as the test runner                      |
| [0019](0019-function-declarations.md)            | Function declarations for named functions      |
| [0020](0020-coverage-and-frontend-tests.md)      | Coverage ratchet and frontend test scope       |
| [0021](0021-narrow-caido-interfaces.md)          | Narrow interfaces for Caido's SDK objects      |
| [0022](0022-no-frozen-lint-violations.md)        | No frozen lint violations                      |
| [0023](0023-extract-reflector-core.md)           | Extract the engine into reflector-core         |
| [0024](0024-publish-compiled-javascript.md)      | Publish compiled JavaScript                    |
| [0025](0025-extension-api.md)                    | Extension API                                  |
| [0026](0026-public-entry-points.md)              | Public entry points                            |
| [0027](0027-quickjs-budget.md)                   | A QuickJS budget for each replay fixture       |
| [0028](0028-real-traffic-fixtures.md)            | Real-traffic fixtures stay local               |
| [0029](0029-follow-script-values-in-tokens.md)   | Follow script values in tokens, no parser      |
