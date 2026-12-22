# 0025. Extension API

## Status

Accepted

## Context

ADR-0023 opens the engine to contributors through `Check`, `Enricher`, `InputSource`, `Codec`
and `SeverityRule`, with the built-ins registered the same way. Today `scanExchange` in
`src/core/engine.ts` hard-codes the pipeline: header, body, input-source and cache checks run in
parallel behind one body gate, the Content-Type body context and SSTI then use the params the
header and body checks saw reflected, and delivery, cacheability and JSONP registration enrich
the results in turn. Options are one flat `EngineOptions`, state is fixed fields of
`EngineState`, and every module is importable by deep path, so all of it is public API.

## Decision

**Registration.** `createEngine({ options, transport, hooks, state, extensions })` takes the
extensions as a list; an engine never changes after it is created. The core exports
`DEFAULT_EXTENSIONS`, its own checks, enrichers, sources, codecs and rules: an integrator
passes it, adds to it or filters it by id. Nothing is registered implicitly.

**Ids.** Every extension has an id: plain for the core's (`responseBody`, `ssti`, `cacheability`),
`owner/name` for a contributed one (`acme/graphql`). The id keys the extension's options, its
state and its errors. `createEngine` rejects a duplicate id.

**Options.** The settings several extensions share (`extendedProbes`, `noSniffContentTypes`,
`checkJsResponseReflections`) stay in `EngineOptions`. An extension declares its own as
`options: { defaults, problems?(options) }`; the integrator's `extensionOptions`, by id, are
merged over the defaults and reach it as `ctx.options`. `createEngine` checks them all and throws
once, listing every problem. No option switches a built-in off: the integrator leaves it out,
and `cacheHeaders` probes request headers only with the `header` source and reads response
headers only with `responseHeaders`. Codecs are pure and take neither options nor state.

**State.** An extension that remembers across scans declares `createState()`. The host-held
`EngineState` keeps one value per extension id, made on first use, so state outlives an engine;
an extension sees its own as `ctx.state`. What several extensions share, and the CSPs and JSONP
callbacks read before any runs, are fields of `EngineState`.

**Check.** `{ id, needs?, optionalNeeds?, applies?(exchange, ctx), run(ctx) }`. `run` resolves to
`{ reflections, echoed? }`: what it found, and the params it saw echoed, for the checks that
need them. A need that did not apply or failed reads as one that found nothing. `optionalNeeds`
may be absent from the engine and then read the same, so `ssti` still runs when an integrator
leaves out `responseHeaders`. `ctx` holds the exchange, `send(spec)` (through the state's limiter and
the scan's abort signal), the transport's capabilities, the hooks, the check's options and
state, `shouldIncludeUnconfirmed`, and `needs`: the results of the checks it named. The engine
runs every check whose needs are met in parallel, and rejects a missing or circular need at
`createEngine`. `applies` is the check's own gate; the core exports the body gate it uses
today as a helper. A check that does not apply is skipped, not reported. `ScanSdk` stays
internal. The Content-Type body context is an engine step after the checks, not an extension:
it probes, and it grades the `responseHeaders` reflections by the params `responseHeaders` and
`responseBody` saw echoed, rewriting another check's output.

**Enricher.** `{ id, enrich(reflections, ctx) }`, run in list order, each on the previous one's
output, after the severity rules. It may change or add fields of a reflection, never drop or add
one: the engine compares the counts. `ctx` holds the exchange and the hooks, with no `send`: what
probes is a check. `enrich` may return a promise. The engine's own are `delivery`,
`cacheability`, `jsonp` and `gadgets`, the last flagging each reflection's gadget from its final
severity.

**GadgetRule.** `{ id, gadget(reflection, ctx) }`: a gadget or nothing, for a confirmed
reflection the engine's own rules give none. The `gadgets` enricher runs them in list order and
the first that names one wins.

**Contributed results.** A context or gadget is one of the engine's own or `owner/name`; the
engine never interprets a contributed one. A reflection may carry `assessment`, the report's text
for a contributed context, and `extra`, JSON values by extension id, copied to the report and to
REFLECTOR_DATA. The engine checks what contributed checks and enrichers return against that
contract; its own are held to it by the contract tests (ADR-0011).

**InputSource.** `{ id, sources, enumerate(spec, ctx), inject(spec, param, value) }`: it finds
params and puts a probe value back. A param's `source` is one of the names in `sources`, each
with its value form (`plus`, `percent`, `decoded` or `verbatim`), which decides how the engine
matches the value and encodes a probe. The engine's own keep their names (`URL`, `Cookie`, ...);
a contributed source's are `owner/name`.

**Codec.** `{ id, encode(value), decode(text) }`: a named, reversible encoding. It covers the
decodings the engine detects (`plus`, `url3`, `entity`, `js`, `nfkc`, `css`, `percentU`, case
folding) and the wrappings re-applied to probes (`base64`, `base64url`, `jwt`). The encoded
forms of single breakout chars (`transforms.ts`) stay internal with context detection.

**SeverityRule.** `{ id, severity(reflection, ctx) }`: a tier or nothing, for a confirmed
reflection (an unconfirmed one stays `info`). The severity is the highest of the checks' and the
rules': a contributed rule can raise a finding, never lower it. The rules of
`src/analysis/scoring.ts` are not one: the checks score with what the reflection does not keep
(response header names, CORS exposure), so they stay inside the checks, and no host can leave
them out. Rules run after the checks, before the enrichers, so a raised finding still meets the
delivery cap.

**Failures.** `ScanResult` carries `errors: { extension, stage, message }[]`, complete or
aborted. A check or source that throws is recorded and the scan goes on without it, a severity
rule that throws or returns no tier, or a gadget rule that returns no gadget, is not asked again
in that scan. A contributed check's reflection that breaks the contract is dropped alone; an
enricher that throws, or changes the count, is recorded and its output dropped, the reflections
kept. Abort is not an error: it still aborts the whole scan.

**Public entry.** The package root, `@pdstat/reflector-core`, exports `createEngine`, the result
and extension types, `DEFAULT_EXTENSIONS` and the helpers extensions use. Deep imports keep
working through 0.x; at 1.0 `exports` keeps only the root, `./testing/*` and `./contracts/*`.

During 0.x the signatures above may change as the built-ins move onto them; they are fixed at
1.0.

## Alternatives considered

- `engine.use(extension)` after creation: an engine could change between scans, options could
  not all be validated at once, and the plugin builds one engine per scan anyway.
- Built-ins always on, switched off by options: an integrator could not replace one, and the
  engine would hold extensions the list does not show.
- Fixed phases (independent checks, then dependent ones) or a shared context checks await:
  phases cannot say which results a check uses, and awaiting hides dependency cycles until a
  scan hangs.
- Flat options: contributed checks would add fields to a type the core owns.
- One engine-level gate: the cache check already ignores it, and a contributed check would
  have to fit it.
- Highest tier over separate rules, or first rule by priority: either changes today's
  severities or lets a contributed rule lower a finding.
- Deep paths as the documented API: semver would cover every file.

## Consequences

Steps 16 to 19 of the plan (Reflector++'s `docs/reflector-core-plan.md`) move codecs, input sources,
checks, enrichers and severity onto these interfaces, each with an empty vuln-reflector suite diff.
Reflector++ moves from deep imports to the package root, and maps its settings onto per-extension
options. A contributed check is trusted code, run without a sandbox (ADR-0023), but cannot reach the
limiter, the other extensions' state or the abort signal except through its context.
