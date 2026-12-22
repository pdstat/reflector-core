import { createEngine, type ScanResult } from "#core/engine";
import type { Check } from "#core/check";
import type { Extension } from "#core/extensions";
import { standardHooks } from "#core/hooks";
import type { HttpResponse, ProbeSpec } from "#core/http";
import { DEFAULT_ENGINE_OPTIONS } from "#core/options";
import { createEngineState, type EngineState } from "#core/state";
import { CAIDO_CAPABILITIES } from "#core/transport";
import type { AnalyzedReflectedParameter } from "#core/types";
import { fakeExchange, fakeRequest, fakeResponse } from "#fakes/caido";

const PAGE = "<html><body><p>nothing echoed here</p></body></html>";

/** How the fake site behind `scanWith` answers. */
export interface ScanSetup {
  sent?: ProbeSpec[];
  signal?: AbortSignal;
  /** Kept between scans when given; each scan starts afresh otherwise. */
  state?: EngineState;
  extensionOptions?: Readonly<Record<string, unknown>>;
  /** Answers each probe in place of the page. */
  respond?: (spec: ProbeSpec) => HttpResponse;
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

/** An engine state that remembers nothing and does not limit the rate. */
export function freshState(): EngineState {
  return createEngineState(() => ({ concurrency: 4, rps: 0 }));
}

/** A confirmed medium reflection of `name`. */
export function finding(name: string): AnalyzedReflectedParameter {
  return { name, matches: [[0, 1]], context: "acme/found", severity: "medium", confirmed: true };
}

/** A contributed check. */
export function check(checkId: string, run: Check["run"], extra: Partial<Check> = {}): Check {
  return { kind: "check", id: checkId, label: checkId, run, ...extra };
}

/** A check run that finds `names`. */
export function found(...names: string[]): Check["run"] {
  return () => Promise.resolve({ reflections: names.map(finding) });
}

// The scanned page's response, and what answers each probe.
function siteOf(setup: ScanSetup) {
  const { query = "", body = PAGE, isEchoing = false, isNamingDownload = false } = setup;
  function pageFor(from: string, text: string): HttpResponse {
    return page(text, isNamingDownload ? queryValue(from) : undefined);
  }
  return {
    response: pageFor(query, body),
    answer: (spec: ProbeSpec) => pageFor(spec.getQuery(), isEchoing ? echoOf(spec) : body),
  };
}

/** Scans a page of a fake site with an engine over `extensions`. */
export function scanWith(
  extensions: readonly Extension[],
  setup: ScanSetup = {},
): Promise<ScanResult> {
  const { sent = [], signal, query = "", state = freshState(), extensionOptions } = setup;
  const { response, answer } = siteOf(setup);
  const respond = setup.respond ?? answer;
  const engine = createEngine({
    options: DEFAULT_ENGINE_OPTIONS,
    transport: {
      capabilities: CAIDO_CAPABILITIES,
      send: (spec) => {
        sent.push(spec);
        return Promise.resolve(fakeExchange(respond(spec)));
      },
    },
    hooks: standardHooks(() => undefined),
    state,
    extensions,
    extensionOptions,
  });
  const request = fakeRequest({ url: `http://checks.example/page${query}` });
  return engine.scan(
    { request, response },
    { shouldIncludeUnconfirmed: false, ...(signal ? { signal } : {}) },
  );
}

/** The names of a complete scan's reflections. */
export function names(result: ScanResult): string[] {
  return result.status === "complete" ? result.reflections.map((param) => param.name) : [];
}
