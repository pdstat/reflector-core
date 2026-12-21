import { scanSdkOf, type Check, type CheckContext, type CheckResult } from "#core/check";
import { createEngine, type ScanResult } from "#core/engine";
import { DEFAULT_EXTENSIONS, extensionProblems, type Extension } from "#core/extensions";
import { standardHooks } from "#core/hooks";
import type { Exchange, ProbeSpec } from "#core/http";
import { DEFAULT_ENGINE_OPTIONS } from "#core/options";
import { createEngineState } from "#core/state";
import { CAIDO_CAPABILITIES } from "#core/transport";
import type { AnalyzedReflectedParameter } from "#core/types";
import { fakeExchange, fakeRequest, fakeResponse } from "#fakes/caido";

const PAGE = "<html><body><p>nothing echoed here</p></body></html>";

interface ScanSetup {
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

function finding(name: string): AnalyzedReflectedParameter {
  return { name, matches: [], context: "acme", severity: "medium", confirmed: true };
}

function check(checkId: string, run: Check["run"], extra: Partial<Check> = {}): Check {
  return { kind: "check", id: checkId, label: checkId, run, ...extra };
}

function found(...names: string[]): Check["run"] {
  return () => Promise.resolve({ reflections: names.map(finding) });
}

function scanWith(extensions: readonly Extension[], setup: ScanSetup = {}): Promise<ScanResult> {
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

function names(result: ScanResult): string[] {
  return result.status === "complete" ? result.reflections.map((param) => param.name) : [];
}

describe("running checks", () => {
  test("a contributed check's reflections come after the engine's own", async () => {
    const result = await scanWith([...DEFAULT_EXTENSIONS, check("acme/one", found("one"))]);
    expect(result).toMatchObject({ status: "complete", errors: [] });
    expect(names(result)).toEqual(["one"]);
  });

  test("a check gets the results of the checks it needs", async () => {
    let seen: Readonly<Record<string, CheckResult>> = {};
    const second = check(
      "acme/second",
      (ctx) => {
        seen = ctx.needs;
        return Promise.resolve({ reflections: [] });
      },
      { needs: ["acme/first"] },
    );
    await scanWith([second, check("acme/first", found("first"))]);
    expect(seen["acme/first"]?.reflections.map((param) => param.name)).toEqual(["first"]);
  });

  test("a need that failed or did not apply reads as one that found nothing", async () => {
    const needs: Array<Readonly<Record<string, CheckResult>>> = [];
    const reader = check(
      "acme/reader",
      (ctx) => {
        needs.push(ctx.needs);
        return Promise.resolve({ reflections: [] });
      },
      { needs: ["acme/broken", "acme/off"] },
    );
    const broken = check("acme/broken", () => Promise.reject(new Error("boom")));
    const off = check("acme/off", found("never"), { applies: () => false });
    await scanWith([reader, broken, off]);
    expect(needs).toEqual([
      { "acme/broken": { reflections: [] }, "acme/off": { reflections: [] } },
    ]);
  });

  test("a check that does not apply is skipped without an error", async () => {
    const result = await scanWith([check("acme/off", found("never"), { applies: () => false })]);
    expect(result).toMatchObject({ status: "complete", reflections: [], errors: [] });
  });

  test("a check that throws is recorded and the others' reflections are kept", async () => {
    const result = await scanWith([
      check("acme/broken", () => Promise.reject(new Error("boom"))),
      check("acme/fine", found("fine")),
      check("acme/picky", found("never"), {
        applies: () => {
          throw new TypeError("bad gate");
        },
      }),
    ]);
    expect(names(result)).toEqual(["fine"]);
    expect(result.errors).toEqual([
      { extension: "acme/picky", stage: "applies", message: "bad gate" },
      { extension: "acme/broken", stage: "run", message: "boom" },
    ]);
  });

  test("a check's probes go through the engine's transport", async () => {
    const sent: ProbeSpec[] = [];
    const prober = check("acme/prober", async (ctx) => {
      const spec = ctx.exchange.request.toSpec();
      spec.setQuery("probe=1");
      await ctx.send(spec);
      return { reflections: [] };
    });
    await scanWith([prober], { sent });
    expect(sent.map((spec) => spec.getQuery())).toEqual(["probe=1"]);
  });

  test("an abort while a check probes aborts the scan, not just the check", async () => {
    const host = new AbortController();
    const prober = check("acme/prober", async (ctx) => {
      host.abort();
      await ctx.send(ctx.exchange.request.toSpec());
      return { reflections: [finding("late")] };
    });
    const result = await scanWith([prober], { signal: host.signal });
    expect(result).toMatchObject({ status: "aborted", errors: [] });
  });

  test("scanSdkOf refuses a context the engine did not make", () => {
    const foreign = { needs: {} } as unknown as CheckContext;
    expect(() => scanSdkOf(foreign)).toThrow("This check needs a context made by the engine");
  });
});

// The scanned page and every probe response echo `q` in the body.
const ECHO: ScanSetup = {
  query: "?q=zqvechoed",
  body: "<html><body><p>zqvechoed</p></body></html>",
  isEchoing: true,
};

describe("the engine's own checks", () => {
  function reader(seen: Array<Readonly<Record<string, CheckResult>>>): Check {
    return check(
      "acme/reader",
      (ctx) => {
        seen.push(ctx.needs);
        return Promise.resolve({ reflections: [] });
      },
      { needs: ["responseHeaders", "responseBody"] },
    );
  }

  test("a check that needs them sees the params the body echoed", async () => {
    const seen: Array<Readonly<Record<string, CheckResult>>> = [];
    const result = await scanWith([...DEFAULT_EXTENSIONS, reader(seen)], ECHO);
    expect(result.errors).toEqual([]);
    expect(seen[0]?.["responseBody"]?.echoed?.map((param) => param.key)).toEqual(["q"]);
    expect(seen[0]?.["responseHeaders"]?.echoed).toEqual([]);
  });

  test("a header reflection is graded by what the body echoes", async () => {
    const result = await scanWith(DEFAULT_EXTENSIONS, { ...ECHO, isNamingDownload: true });
    const contexts =
      result.status === "complete" ? result.reflections.map((param) => param.context) : [];
    expect(contexts).toContain("Content-Disposition Control (filename, body reflection)");
  });

  test("leaving out the body check also needs the template check left out", async () => {
    const withoutBody = DEFAULT_EXTENSIONS.filter((extension) => extension.id !== "responseBody");
    expect(extensionProblems(withoutBody)).toEqual([
      '"ssti" needs "responseBody", which is not a check of this engine',
    ]);
    const neither = withoutBody.filter((extension) => extension.id !== "ssti");
    const result = await scanWith(neither, ECHO);
    expect(result).toMatchObject({ status: "complete", errors: [] });
  });
});

describe("extensionProblems for checks", () => {
  test("a need no check provides is reported", () => {
    const extensions = [check("acme/a", found(), { needs: ["acme/missing"] })];
    expect(extensionProblems(extensions)).toEqual([
      '"acme/a" needs "acme/missing", which is not a check of this engine',
    ]);
  });

  test("checks that need each other are reported", () => {
    const extensions = [
      check("acme/a", found(), { needs: ["acme/b"] }),
      check("acme/b", found(), { needs: ["acme/a"] }),
    ];
    expect(extensionProblems(extensions)).toEqual([
      "checks need each other: acme/a -> acme/b -> acme/a",
    ]);
  });

  test("a check that needs itself is reported", () => {
    const extensions = [check("acme/a", found(), { needs: ["acme/a"] })];
    expect(extensionProblems(extensions)).toEqual(["checks need each other: acme/a -> acme/a"]);
  });

  test("createEngine throws on them", () => {
    expect(() => scanWith([check("acme/a", found(), { needs: ["acme/a"] })])).toThrow(
      /checks need each other/,
    );
  });
});
