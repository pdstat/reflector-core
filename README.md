# reflector-core

The detection and probing engine of [Reflector++](https://github.com/pdstat/CaidoReflectorPP):
it finds where the parameters of an HTTP request are reflected in the response, works out the
context of each reflection (HTML, attribute, script, JSON, header and more) and how the server
encodes it, and confirms what an attacker can break out with by sending probes.

It is standard JavaScript with no Node, DOM or Caido dependency, so the same engine can run in
Caido, a browser extension or a CLI. The host supplies the transport that sends probes, the
options and the hooks for logging, yielding, randomness and the clock.

```sh
npm install @pdstat/reflector-core
```

The package is ES modules compiled to JavaScript, with type declarations. It follows
semantic versioning over its entry points: this root, `./testing`, `./testing/contract`,
`./testing/setup` and `./contracts/reflector-data.schema.json`. No other path can be imported
(`docs/adr/0026-public-entry-points.md`).

## Use

Requests and responses are objects with the narrow method interfaces in `src/core/http.ts`.
Everything a host or an extension needs is exported by the package root:

```ts
import {
  createEngine,
  createEngineState,
  DEFAULT_ENGINE_OPTIONS,
  DEFAULT_EXTENSIONS,
  standardHooks,
} from "@pdstat/reflector-core";

const engine = createEngine({
  options: DEFAULT_ENGINE_OPTIONS,
  transport, // { capabilities, send(spec, { signal, timeouts }) }
  hooks: standardHooks(console.log),
  state: createEngineState(() => ({ concurrency: 2, rps: 5 })),
  extensions: DEFAULT_EXTENSIONS,
});
const result = await engine.scan({ request, response }, { shouldIncludeUnconfirmed: false });
```

`result.status` is `complete`, with every reflection found, or `aborted`, with the reason and the
reflections a probe had confirmed by then, each marked `incomplete`. The next request with the same
params is scanned in full.

`extensions` lists what the engine runs, `DEFAULT_EXTENSIONS` being its own. A contributed
extension has an id `owner/name`; `createEngine` throws, listing every problem, on an id that is
malformed, repeated, or plain but not built in (`docs/adr/0025-extension-api.md`). The kinds:

- Codecs (`src/core/codec.ts`): the decodings a server may apply before it reflects a value,
  and the wrappings (base64, JWT) a value is unwrapped from and probed inside.
- Input sources (`src/core/inputSource.ts`): where a request carries params, and how a probe is
  put back. Each declares the `source` names its params carry, `owner/name` for a contributed
  one, with the form the server reads the value in.
- Checks (`src/core/check.ts`): detection passes over the scanned exchange, run in parallel once
  the checks each one `needs` have finished. A check that throws is recorded in
  `result.errors` and the scan goes on without it. The engine's own are `responseHeaders`,
  `responseBody`, `ssti` (which reads the first two when present), `inputSources` and `cacheHeaders`.
- Severity rules (`src/core/enricher.ts`): a tier for a confirmed reflection. The highest of
  the checks' and the rules' is kept, so a rule can raise a finding, never lower it.
- Gadget rules (`src/core/enricher.ts`): a gadget for a confirmed reflection the engine's own
  rules give none, `owner/name` for a contributed one.
- Enrichers (`src/core/enricher.ts`): passes over the reflections after the severity rules, in
  list order, that may change their fields but not their number. The engine's own are
  `delivery`, `cacheability`, `jsonp` and `gadgets`, so each reflection comes with its `gadget`.

A contributed check's reflections use the engine's context labels or its own `owner/name`, with
an optional `assessment` for the report and `extra`, JSON data by extension id. One that breaks
the REFLECTOR_DATA contract is dropped and recorded in `result.errors`.

Every kind but codecs can declare `options`, with defaults, and `createState()`. The host sets
options by id, `extensionOptions: { "acme/graphql": { depth: 2 } }`, and the extension reads them
as `ctx.options`; its state is `ctx.state`, kept in the `EngineState` across scans and engines.
To switch a built-in off, leave it out of the list:

```ts
extensions: DEFAULT_EXTENSIONS.filter((extension) => extension.id !== "responseHeaders"),
```

## Test

`@pdstat/reflector-core/testing` has fake requests, responses and transport, and `scanWith`, which
runs one scan with nothing sent to a network. `CONTRIBUTING.md` walks through a complete contributed
check and its test. `./testing/setup` is a Vitest setup file that checks every REFLECTOR_DATA block
your tests build, and `./testing/contract` checks one; both need `ajv`.

## Development

`pnpm install`, then `pnpm test`, `pnpm typecheck`, `pnpm lint`. `CLAUDE.md` lists every
command; decisions are in `docs/adr/`. A tag `vX.Y.Z` matching `package.json` publishes that
version (`docs/adr/0024-publish-compiled-javascript.md`).

## License

MIT
