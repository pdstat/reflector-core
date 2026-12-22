import type { EnricherContext } from "#core/enricher";
import type { Configurable } from "#core/extensionSettings";
import type { EngineHooks } from "#core/hooks";
import type { Exchange, ProbeSpec } from "#core/http";
import type { ScanSdk } from "#core/scan";
import type { TransportCapabilities } from "#core/transport";
import type { AnalyzedReflectedParameter, RequestParameter } from "#core/types";

/** What a check found: its reflections, and the params it saw echoed for checks that need it. */
export interface CheckResult {
  reflections: AnalyzedReflectedParameter[];
  echoed?: RequestParameter[];
}

/** What a check reads and probes with during one scan. */
export interface CheckContext<O = unknown, S = unknown> {
  readonly exchange: Exchange;
  /** Sends a probe through the engine's limiter; rejects once the scan is aborted. */
  send(spec: ProbeSpec): Promise<Exchange>;
  readonly capabilities: TransportCapabilities;
  readonly hooks: EngineHooks;
  readonly shouldIncludeUnconfirmed: boolean;
  /** The results of the checks named in `needs` and `optionalNeeds`, by id. */
  readonly needs: Readonly<Record<string, CheckResult>>;
  /** The check's options: the host's merged over its defaults. */
  readonly options: O;
  /** The check's state, kept across scans. */
  readonly state: S;
}

/**
 * A detection pass over a scanned exchange (docs/adr/0025). The engine runs every check whose
 * needs have finished, in parallel; one whose `applies` is false is skipped.
 */
export interface Check<O = unknown, S = unknown> extends Configurable<O, S> {
  readonly kind: "check";
  readonly label: string;
  /** The checks this one runs after and reads; `createEngine` rejects a missing one. */
  readonly needs?: readonly string[];
  /** As `needs`, but one the engine lacks reads as a check that found nothing. */
  readonly optionalNeeds?: readonly string[];
  applies?(exchange: Exchange, ctx: CheckContext<O, S>): boolean;
  run(ctx: CheckContext<O, S>): Promise<CheckResult>;
}

/** The ids of every check `check` runs after, required or not. */
export function allNeedsOf(check: Check): string[] {
  return [...(check.needs ?? []), ...(check.optionalNeeds ?? [])];
}

/** Where an extension failed during a scan. */
export type ExtensionStage = "applies" | "run" | "enumerate" | "severity" | "gadget" | "enrich";

/** An extension that threw during a scan; the scan went on without what it would have given. */
export interface ExtensionError {
  extension: string;
  stage: ExtensionStage;
  message: string;
}

type ExtensionContext = CheckContext | EnricherContext;

// The engine's own extensions read the whole scan SDK, which stays internal: it is found from
// the context the engine made.
const SCAN_SDKS = new WeakMap<ExtensionContext, ScanSdk>();

/** Links `ctx` to the scan SDK it was made from. */
export function bindScanSdk(ctx: ExtensionContext, sdk: ScanSdk): void {
  SCAN_SDKS.set(ctx, sdk);
}

/**
 * The scan SDK behind `ctx`, for the engine's own extensions.
 *
 * Throws:
 *   Error: when `ctx` was not made by the engine.
 */
export function scanSdkOf(ctx: ExtensionContext): ScanSdk {
  const sdk = SCAN_SDKS.get(ctx);
  if (sdk === undefined) {
    throw new Error("This extension needs a context made by the engine");
  }
  return sdk;
}
