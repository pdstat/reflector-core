import type { Exchange, HttpRequest, HttpResponse } from "#core/http";
import type { Check, CheckResult, ExtensionError } from "#core/check";
import { runChecks } from "#core/checkRunner";
import { applySeverityRules, runEnrichers } from "#core/enricherRunner";
import { resolveExtensionOptions, type ExtensionSettingsSdk } from "#core/extensionSettings";
import {
  checksOf,
  codecsOf,
  enrichersOf,
  extensionProblems,
  gadgetRulesOf,
  inputSourcesOf,
  severityRulesOf,
  type Extension,
} from "#core/extensions";
import type { EngineHooks } from "#core/hooks";
import type { EngineOptions } from "#core/options";
import { abortReason, type Scan, type ScanSdk, unlessAborted } from "#core/scan";
import type { EngineState } from "#core/state";
import type { Transport } from "#core/transport";
import type { AnalyzedReflectedParameter } from "#core/types";
import { applyBodyContext } from "#analysis/contentType";
import { BODY_CHECK_ID, HEADER_CHECK_ID } from "#analysis/checks";
import { observeCsp, originOf, withCspBypass } from "#analysis/jsonp";
import { type EncodedSignal, getEncodedSignals } from "#analysis/encodedSignalsStore";

type Found = AnalyzedReflectedParameter[];

/** What an engine is built from; the integrator owns each part (docs/adr/0023). */
export interface EngineConfig {
  options: EngineOptions;
  transport: Transport;
  hooks: EngineHooks;
  /** Kept by the host across engines, so limits and tested params carry over. */
  state: EngineState;
  /** What the engine runs, in order: `DEFAULT_EXTENSIONS`, added to or filtered by id. */
  extensions: readonly Extension[];
  /** Options by extension id, each merged over that extension's defaults. */
  extensionOptions?: Readonly<Record<string, unknown>> | undefined;
}

/** How one exchange is scanned. */
export interface ScanOptions {
  /** Whether unconfirmed reflections are looked for and returned. */
  shouldIncludeUnconfirmed: boolean;
  /** Aborts the scan: its probes stop, and its result is `aborted` with what was found. */
  signal?: AbortSignal;
}

/** An earlier JSONP callback the scanned response's CSP lets run, with its own exchange. */
export interface CspAllowedJsonp {
  request: HttpRequest;
  response: HttpResponse;
  param: AnalyzedReflectedParameter;
}

interface ScanOutcome {
  scanId: number;
  cspAllowedJsonp: CspAllowedJsonp[];
  /** The extensions that threw; the scan went on without what each would have given. */
  errors: ExtensionError[];
}

/**
 * A scan's result: every reflection found, or why the scan was aborted, with the reflections a
 * probe had already confirmed. Each of those has the reason in `incomplete`.
 */
export type ScanResult =
  | (ScanOutcome & {
      status: "complete";
      reflections: AnalyzedReflectedParameter[];
      encodedSignals: EncodedSignal[] | undefined;
    })
  | (ScanOutcome & {
      status: "aborted";
      reason: string;
      reflections: AnalyzedReflectedParameter[];
    });

/** The detection engine: scans exchanges, probing through the transport. */
export interface Engine {
  scan: (exchange: Exchange, options: ScanOptions) => Promise<ScanResult>;
}

// A checked config: every extension's options resolved.
type BuiltEngine = Omit<EngineConfig, "extensionOptions"> & ExtensionSettingsSdk;

const HOST_ABORT = "aborted by the host";

/**
 * An engine over `config`.
 *
 * Throws:
 *   Error: listing every problem with the extensions' ids and declared sources.
 */
export function createEngine(config: EngineConfig): Engine {
  const resolved = resolveExtensionOptions(config.extensions, config.extensionOptions);
  const problems = [...extensionProblems(config.extensions), ...resolved.problems];
  if (problems.length > 0) {
    throw new Error(`Cannot create the engine:\n- ${problems.join("\n- ")}`);
  }
  const engine: BuiltEngine = {
    ...config,
    extensionOptions: resolved.options,
    extensionIds: new Set(config.extensions.map((extension) => extension.id)),
  };
  return { scan: (exchange, options) => scanExchange(engine, exchange, options) };
}

async function scanExchange(
  config: BuiltEngine,
  exchange: Exchange,
  options: ScanOptions,
): Promise<ScanResult> {
  const { request, response } = exchange;
  const cspAllowedJsonp = observeCsp(
    config.state,
    originOf(request),
    response.getHeader("Content-Security-Policy"),
  ).map(({ entry, origins }) => ({
    request: entry.request,
    response: entry.response,
    param: withCspBypass(entry.param, origins),
  }));
  const scan = config.state.limiter.beginScan(config.hooks.log);
  followHostSignal(scan, options.signal);
  const sdk = scanSdk(config, scan);
  const results = await runScanChecks(
    exchange,
    sdk,
    options.shouldIncludeUnconfirmed,
    checksOf(config.extensions),
  );
  const outcome = { scanId: scan.id, cspAllowedJsonp, errors: sdk.errors };
  const reflections = await enrich(config, exchange, sdk, results.flat());
  // A probe failure can be swallowed inside the checks, so the scan's own flag is the
  // authority: an aborted scan's results are partial.
  const reason = abortReason(scan);
  if (reason !== undefined) {
    return { ...outcome, status: "aborted", reason, reflections: provenOnly(reflections, reason) };
  }
  return {
    ...outcome,
    status: "complete",
    reflections,
    encodedSignals: getEncodedSignals(exchange),
  };
}

// What an aborted scan can still say: an unconfirmed reflection may only lack its probes.
function provenOnly(reflections: Found, reason: string): Found {
  return reflections
    .filter(({ confirmed: isConfirmed }) => isConfirmed)
    .map((reflection) => ({ ...reflection, incomplete: reason }));
}

function followHostSignal(scan: Scan, signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    scan.abort(HOST_ABORT);
    return;
  }
  signal?.addEventListener(
    "abort",
    () => {
      scan.abort(HOST_ABORT);
    },
    { once: true },
  );
}

// Every probe of the scan goes through the state's limiter, so none bypasses the limits.
function scanSdk(config: BuiltEngine, scan: Scan): ScanSdk {
  const { extensions, extensionIds, extensionOptions, hooks, options, state, transport } = config;
  return {
    extensionIds,
    extensionOptions,
    codecs: codecsOf(extensions),
    inputSources: inputSourcesOf(extensions),
    gadgetRules: gadgetRulesOf(extensions),
    hooks,
    options,
    state,
    requests: { send: (spec, kind) => state.limiter.send(transport, spec, scan, kind) },
    capabilities: transport.capabilities,
    scan,
    errors: [],
  };
}

async function runScanChecks(
  exchange: Exchange,
  sdk: ScanSdk,
  shouldIncludeUnconfirmed: boolean,
  checks: readonly Check[],
): Promise<Found[]> {
  const results = await runChecks(checks, exchange, sdk, shouldIncludeUnconfirmed);
  const header = results.get(HEADER_CHECK_ID);
  if (header !== undefined) {
    const graded = await unlessAborted(
      () => withBodyContext(sdk, exchange, header, results),
      header,
    );
    results.set(HEADER_CHECK_ID, graded);
  }
  return [...results.values()].map((result) => result.reflections);
}

// The header check's reflections graded by what the body shows, such as a reflected
// Content-Type or Content-Disposition that turns the body into markup.
async function withBodyContext(
  sdk: ScanSdk,
  exchange: Exchange,
  header: CheckResult,
  results: ReadonlyMap<string, CheckResult>,
): Promise<CheckResult> {
  const body = results.get(BODY_CHECK_ID);
  const reflections = await applyBodyContext(
    sdk,
    exchange.request,
    header.reflections,
    { header: header.echoed ?? [], body: body?.echoed ?? [] },
    body?.reflections ?? [],
  );
  return { ...header, reflections };
}

// Contributed severity rules raise what the checks found; the enrichers then add how each
// reflection is delivered and cached, its JSONP correlation and its gadget.
function enrich(config: BuiltEngine, exchange: Exchange, sdk: ScanSdk, found: Found) {
  const run = { exchange, sdk };
  const rated = applySeverityRules(severityRulesOf(config.extensions), found, run);
  return runEnrichers(enrichersOf(config.extensions), rated, run);
}
