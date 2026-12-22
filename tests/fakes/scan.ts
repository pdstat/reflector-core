import { createEngine, type ScanResult } from "#core/engine";
import type { Extension } from "#core/extensions";
import { standardHooks } from "#core/hooks";
import type { HttpRequest, HttpResponse, ProbeSpec } from "#core/http";
import { DEFAULT_ENGINE_OPTIONS, type EngineOptions } from "#core/options";
import { createEngineState, type EngineState } from "#core/state";
import { CAIDO_CAPABILITIES, type Transport } from "#core/transport";
import { fakeExchange, fakeRequest, fakeResponse } from "#fakes/caido";

const PAGE = "<html><body><p>nothing echoed here</p></body></html>";

/** A transport that answers from memory and keeps every probe it was sent. */
export interface FakeTransport extends Transport {
  readonly sent: ProbeSpec[];
}

/** A transport that answers each probe with `respond`. */
export function fakeTransport(respond: (spec: ProbeSpec) => HttpResponse): FakeTransport {
  const sent: ProbeSpec[] = [];
  return {
    sent,
    capabilities: CAIDO_CAPABILITIES,
    send: (spec) => {
      sent.push(spec);
      return Promise.resolve(fakeExchange(respond(spec)));
    },
  };
}

/** An HTML page that echoes no param. */
export function fakePage(body: string = PAGE): HttpResponse {
  return fakeResponse({ body, headers: { "Content-Type": "text/html" } });
}

/** An engine state that remembers nothing and does not limit the rate. */
export function freshState(): EngineState {
  return createEngineState(() => ({ concurrency: 4, rps: 0 }));
}

/** What `scanWith` scans, and with what; every part has a default. */
export interface FakeScan {
  request?: HttpRequest;
  response?: HttpResponse;
  /** Answers every probe with `response` when not given. */
  transport?: Transport;
  /** Kept between scans when given; each scan starts afresh otherwise. */
  state?: EngineState;
  options?: Partial<EngineOptions>;
  extensionOptions?: Readonly<Record<string, unknown>> | undefined;
  shouldIncludeUnconfirmed?: boolean;
  signal?: AbortSignal | undefined;
}

/** Scans one exchange with an engine over `extensions`, sending nothing to a network. */
export function scanWith(
  extensions: readonly Extension[],
  scan: FakeScan = {},
): Promise<ScanResult> {
  const { request = fakeRequest(), response = fakePage(), signal } = scan;
  const engine = createEngine({
    options: { ...DEFAULT_ENGINE_OPTIONS, ...scan.options },
    transport: scan.transport ?? fakeTransport(() => response),
    hooks: standardHooks(() => undefined),
    state: scan.state ?? freshState(),
    extensions,
    extensionOptions: scan.extensionOptions,
  });
  const shouldIncludeUnconfirmed = scan.shouldIncludeUnconfirmed ?? false;
  return engine.scan(
    { request, response },
    signal ? { shouldIncludeUnconfirmed, signal } : { shouldIncludeUnconfirmed },
  );
}
