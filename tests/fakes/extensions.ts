import type { ScanResult } from "#core/engine";
import type { Check } from "#core/check";
import type { Extension } from "#core/extensions";
import type { HttpResponse, ProbeSpec } from "#core/http";
import type { EngineState } from "#core/state";
import type { Transport } from "#core/transport";
import type { AnalyzedReflectedParameter } from "#core/types";
import { fakeRequest, fakeResponse } from "#fakes/caido";
import { fakeTransport, freshState, scanWith } from "#fakes/scan";

const PAGE = "<html><body><p>nothing echoed here</p></body></html>";

/** How the fake site behind `scanSite` answers. */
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

function recordingTo(sent: ProbeSpec[], transport: Transport): Transport {
  return {
    ...transport,
    send: (spec, options) => {
      sent.push(spec);
      return transport.send(spec, options);
    },
  };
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
export function scanSite(
  extensions: readonly Extension[],
  setup: ScanSetup = {},
): Promise<ScanResult> {
  const { response, answer } = siteOf(setup);
  const transport = fakeTransport(setup.respond ?? answer);
  const request = fakeRequest({ url: `http://checks.example/page${setup.query ?? ""}` });
  const { signal, state = freshState(), extensionOptions, sent } = setup;
  return scanWith(extensions, {
    request,
    response,
    transport: sent ? recordingTo(sent, transport) : transport,
    state,
    extensionOptions,
    signal,
  });
}

/** The names of a complete scan's reflections. */
export function names(result: ScanResult): string[] {
  return result.status === "complete" ? result.reflections.map((param) => param.name) : [];
}
