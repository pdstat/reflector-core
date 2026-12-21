import type { CspSource, JsonpEntry } from "#analysis/jsonp";
import { ProbeLimiter, type Clock, type LimitSettings } from "#net/probeLimiter";
import { ErrorParamsStore } from "#stores/errorStore";
import { TestedParamStore } from "#stores/paramStore";

/**
 * What the engine remembers across scans (docs/adr/0023), so repeat traffic is not probed
 * again. The integrator keeps one per engine, for as long as the engine runs.
 */
export interface EngineState {
  /** Params the body reflection check probed. */
  bodyParams: TestedParamStore;
  /** Params the response-header reflection check probed. */
  headerParams: TestedParamStore;
  /** Params whose probes errored. */
  erroredParams: ErrorParamsStore;
  /** The script-src host sources seen, by page origin. */
  cspPolicies: Map<string, CspSource[]>;
  /** The JSONP callbacks found, by `url|param`. */
  jsonpCallbacks: Map<string, JsonpEntry>;
  /** The per-domain probe queues and limits every scan's sends go through. */
  limiter: ProbeLimiter;
  /** Each extension's own state, by id, made on its first use. */
  extensions: Map<string, unknown>;
}

/** An engine state that remembers nothing yet. The limiter reads `limits` before each
 *  dispatch, so a change applies to probes already queued; `clock` defaults to the host's. */
export function createEngineState(limits: () => LimitSettings, clock?: Clock): EngineState {
  return {
    bodyParams: new TestedParamStore(),
    headerParams: new TestedParamStore(),
    erroredParams: new ErrorParamsStore(),
    cspPolicies: new Map(),
    jsonpCallbacks: new Map(),
    limiter: new ProbeLimiter(limits, clock),
    extensions: new Map(),
  };
}

/** The scan context that carries the engine state to code that reads or records it. */
export type StateSdk = { state: EngineState };
