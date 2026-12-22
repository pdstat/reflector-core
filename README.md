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

The package is ES modules compiled to JavaScript, with type declarations. Before 1.0.0 a minor
version may change the API: pin an exact version.

## Use

Requests and responses are objects with the narrow method interfaces in `src/core/http.ts`.
Until the public entry point is added, modules are imported by path:

```ts
import { createEngine } from "@pdstat/reflector-core/core/engine";
import { DEFAULT_EXTENSIONS } from "@pdstat/reflector-core/core/extensions";
import { standardHooks } from "@pdstat/reflector-core/core/hooks";
import { DEFAULT_ENGINE_OPTIONS } from "@pdstat/reflector-core/core/options";
import { createEngineState } from "@pdstat/reflector-core/core/state";

const engine = createEngine({
  options: DEFAULT_ENGINE_OPTIONS,
  transport, // { capabilities, send(spec, { signal, timeouts }) }
  hooks: standardHooks(console.log),
  state: createEngineState(() => ({ concurrency: 2, rps: 5 })),
  extensions: DEFAULT_EXTENSIONS,
});
const result = await engine.scan({ request, response }, { shouldIncludeUnconfirmed: false });
```

`result.status` is `complete`, with every reflection found, or `aborted`, with the reason.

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

## Development

`pnpm install`, then `pnpm test`, `pnpm typecheck`, `pnpm lint`. `CLAUDE.md` lists every
command; decisions are in `docs/adr/`. A tag `vX.Y.Z` matching `package.json` publishes that
version (`docs/adr/0024-publish-compiled-javascript.md`).

## License

MIT
