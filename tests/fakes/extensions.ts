import { createEngine, type ScanResult } from "#core/engine";
import type { Check } from "#core/check";
import type { Extension } from "#core/extensions";
import { standardHooks } from "#core/hooks";
import type { Exchange, ProbeSpec } from "#core/http";
import { DEFAULT_ENGINE_OPTIONS } from "#core/options";
import { createEngineState } from "#core/state";
import { CAIDO_CAPABILITIES } from "#core/transport";
import type { AnalyzedReflectedParameter } from "#core/types";
import { fakeExchange, fakeRequest, fakeResponse } from "#fakes/caido";

const PAGE = "<html><body><p>nothing echoed here</p></body></html>";

/** How the fake site behind `scanWith` answers. */
export interface ScanSetup {
  sent?: ProbeSpec[];
  signal?: AbortSignal;
  query?: string;
  body?: string;
  // The probe responses echo the `q` param, as the scanned one does.
  isEchoing?: boolean;
  // Every response also names a download after `q`.
  isNamingDownload?: boolean;
}

function queryValue(query: string): string {
  return new URLSearchParams(query).get("q") ?? "";
}

function echoOf(spec: ProbeSpec): string {
  return `<html><body><p>${queryValue(spec.getQuery())}</p></body></html>`;
}

function page(body = PAGE, download?: string) {
  const headers: Record<string, string[]> = { "Content-Type": ["text/html"] };
  if (download !== undefined) {
    headers["Content-Disposition"] = [`attachment; filename="${download}.csv"`];
  }
  return fakeResponse({ body, headers });
}

/** A confirmed medium reflection of `name`. */
export function finding(name: string): AnalyzedReflectedParameter {
  return { name, matches: [], context: "acme", severity: "medium", confirmed: true };
}

/** A contributed check. */
export function check(checkId: string, run: Check["run"], extra: Partial<Check> = {}): Check {
  return { kind: "check", id: checkId, label: checkId, run, ...extra };
}

/** A check run that finds `names`. */
export function found(...names: string[]): Check["run"] {
  return () => Promise.resolve({ reflections: names.map(finding) });
}

/** Scans a page of a fake site with an engine over `extensions`. */
export function scanWith(
  extensions: readonly Extension[],
  setup: ScanSetup = {},
): Promise<ScanResult> {
  const { sent = [], signal, query = "", body = PAGE, isEchoing = false } = setup;
  function download(from: string): string | undefined {
    return setup.isNamingDownload === true ? queryValue(from) : undefined;
  }
  const engine = createEngine({
    options: DEFAULT_ENGINE_OPTIONS,
    transport: {
      capabilities: CAIDO_CAPABILITIES,
      send: (spec) => {
        sent.push(spec);
        return Promise.resolve(
          fakeExchange(page(isEchoing ? echoOf(spec) : body, download(spec.getQuery()))),
        );
      },
    },
    hooks: standardHooks(() => undefined),
    state: createEngineState(() => ({ concurrency: 4, rps: 0 })),
    extensions,
  });
  const exchange: Exchange = {
    request: fakeRequest({ url: `http://checks.example/page${query}` }),
    response: page(body, download(query)),
  };
  return engine.scan(exchange, { shouldIncludeUnconfirmed: false, ...(signal ? { signal } : {}) });
}

/** The names of a complete scan's reflections. */
export function names(result: ScanResult): string[] {
  return result.status === "complete" ? result.reflections.map((param) => param.name) : [];
}
