# Contributing

There are two ways to add detection:

- **An extension in your own package.** It uses the public API, has an id `owner/name`, and a host
  adds it to its list. This suits most ideas, and needs no change here.
- **A change to the engine**, by a pull request to this repo: a missed or wrong finding, a new
  built-in, or something the extension API cannot do yet. Open an issue first for a new built-in or
  an API change.

## Setup

Node 22 and pnpm.

```bash
pnpm install
pnpm test
prek install # the git hooks, once per clone
```

`CLAUDE.md` lists every command and the layout of the source.

## Choosing an extension kind

| You want to                                                     | Kind           |
| --------------------------------------------------------------- | -------------- |
| Send probes, or report something new                            | `Check`        |
| Find params somewhere the engine does not look                  | `InputSource`  |
| Recognise an encoding a server undoes, or a value is wrapped in | `Codec`        |
| Raise the severity of some findings                             | `SeverityRule` |
| Mark a finding as useful in a chain                             | `GadgetRule`   |
| Add data to findings, without probing                           | `Enricher`     |

`docs/adr/0025-extension-api.md` defines each one. All are types of the package root.

## A worked example

[`examples/debugParamCheck.ts`](examples/debugParamCheck.ts) is a complete check. It resends a GET
with `debug=1`, then `debug=true`, and reports a stack trace the page did not show before:

- **`id`** is `acme/debug-param`. Use your own name before the slash.
- **`options`** holds the values it sends, with defaults. `problems` refuses an empty list when the
  engine is created.
- **`createState`** makes the set of pages already probed. The engine keeps it across scans.
- **`applies`** skips a page already probed, and one that shows a stack trace anyway.
- **`run`** copies the request with `toSpec()`, changes the copy, and sends it with `ctx.send`. Only
  `ctx.send` keeps to the host's rate limits and stops when the scan is aborted.
- **The reflection it returns** has a context of its own, `acme/stack-trace`, with `assessment` as
  the report's text, `evidence` from the probe response, and `extra` for data other tools can read.

A host runs it beside the engine's own:

```ts
createEngine({ ...config, extensions: [...DEFAULT_EXTENSIONS, DEBUG_PARAM_CHECK] });
```

[`examples/debugParamCheck.test.ts`](examples/debugParamCheck.test.ts) tests it with
`@pdstat/reflector-core/testing`, which sends nothing to a network: `fakeTransport` answers the
probes and keeps them in `sent`, and `scanWith` runs one scan. Its first test also checks the
finding against the REFLECTOR_DATA contract, with `reflectorDataBlockProblems` from
`@pdstat/reflector-core/testing/contract`, which needs `ajv`.

An extension that throws does not stop the scan. Assert that `result.errors` is empty, or a broken
check looks like one that found nothing.

## Pull requests

- Add a test that fails without the change. For a finding that was missed or wrong, a replay fixture
  (`tests/replay/*.fixture.ts`) models the server that showed it.
- Never include captured traffic, real hosts, tokens or personal data. Rewrite the case with
  invented names and values.
- `src/` uses no Node, DOM or host API; `node scripts/check-engine.ts` checks it.
- Hosts such as Caido run the engine in QuickJS, many times slower than Node, and one long turn
  freezes their UI. Await `hooks.yieldToHost()` before heavy work, and search a body once per scan,
  not once per match. `node scripts/check-quickjs.ts` holds each replay fixture to its budget in
  `quickjs-budgets.json`; a new fixture needs `--update` ([ADR 0027](docs/adr/0027-quickjs-budget.md)).
- A name added to or removed from the public API changes `tests/publicApi.test.ts`; say why in the
  pull request.
- CI must pass. Run `pnpm typecheck`, `pnpm lint` and `pnpm test` before you push.
