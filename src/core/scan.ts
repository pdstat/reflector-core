import type { ExtensionError } from "#core/check";
import type { CodecSdk } from "#core/codec";
import type { InputSourceSdk } from "#core/inputSource";
import type { GadgetRule } from "#core/enricher";
import type { ExtensionSettingsSdk } from "#core/extensionSettings";
import type { EngineHooks } from "#core/hooks";
import type { Exchange, ProbeSpec } from "#core/http";
import type { EngineOptions } from "#core/options";
import type { EngineState } from "#core/state";
import type { TransportCapabilities } from "#core/transport";

/** Writes one line of a scan's log. */
export type Log = (message: string) => void;

/** One scan: its place in the probe queues, its log, and how it ends early. */
export interface Scan {
  readonly id: number;
  readonly startedAt: number;
  readonly log: Log;
  /** Aborted, with the reason, when the scan's results cannot be trusted. */
  readonly signal: AbortSignal;
  /** Aborts the scan; the first reason given is the one kept. */
  readonly abort: (reason: string) => void;
  firstDispatchAt?: number;
  /** Until when its repeat probes wait behind other probes; set when the first is queued. */
  repeatsHeldUntil?: number;
}

/** Whether a probe is of a value new to its endpoint, or repeats a seen one on another visit. */
export type ProbeKind = "first" | "repeat";

/** A scan that has not been aborted. */
export function createScan(scanId: number, startedAt: number, log: Log): Scan {
  const controller = new AbortController();
  return {
    id: scanId,
    startedAt,
    log,
    signal: controller.signal,
    abort: (reason) => {
      controller.abort(reason);
    },
  };
}

/** Whether the scan was aborted; a call, so a check after an await reads it again. */
export function isAborted(scan: Scan): boolean {
  return scan.signal.aborted;
}

/** Why the scan was aborted, if it was. */
export function abortReason(scan: Scan): string | undefined {
  return scan.signal.aborted ? String(scan.signal.reason) : undefined;
}

/**
 * Runs `undo` when the scan is aborted, or now if it already was: state recorded as if the
 * scan would finish (e.g. params marked as tested) is released, so a later scan redoes it.
 */
export function whenAborted(scan: Scan, undo: () => void): void {
  if (scan.signal.aborted) {
    undo();
    return;
  }
  scan.signal.addEventListener("abort", undo, { once: true });
}

/** The rejection of every send of a scan that was aborted. */
export class ScanAbortedError extends Error {
  constructor(readonly reason: string) {
    super(`Scan aborted: ${reason}`);
    this.name = "ScanAbortedError";
  }
}

export function isScanAborted(error: unknown): error is ScanAbortedError {
  return error instanceof ScanAbortedError;
}

/** What `work` resolves to, or `fallback` when the scan is aborted before it ends. */
export async function unlessAborted<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isScanAborted(error)) {
      return fallback;
    }
    throw error;
  }
}

/** What a scan's analysis code uses: the hooks, the options, the state, and probes. */
export interface ScanSdk extends CodecSdk, InputSourceSdk, ExtensionSettingsSdk {
  hooks: EngineHooks;
  options: EngineOptions;
  state: EngineState;
  /** `kind` is "first" when not given. */
  requests: { send: (spec: ProbeSpec, kind?: ProbeKind) => Promise<Exchange> };
  capabilities: TransportCapabilities;
  scan: Scan;
  /** The contributed gadget rules, in order. */
  gadgetRules: readonly GadgetRule[];
  /** The extensions that threw during the scan, in the order they did. */
  errors: ExtensionError[];
}
