import type { ExtensionError } from "#core/check";
import { createEngine } from "#core/engine";
import { DEFAULT_EXTENSIONS, extensionProblems, type Extension } from "#core/extensions";
import { standardHooks } from "#core/hooks";
import type { Exchange, ProbeSpec } from "#core/http";
import type { FoundParam, InputSource, ValueForm } from "#core/inputSource";
import { DEFAULT_ENGINE_OPTIONS } from "#core/options";
import { createEngineState } from "#core/state";
import { CAIDO_CAPABILITIES } from "#core/transport";
import type { RequestParameter } from "#core/types";
import { fakeExchange, fakeRequest, fakeResponse, fakeSpec } from "#fakes/caido";
import { testEngine } from "#fakes/engine";
import { enumerateRequestParameters } from "#utils/params";
import { encodeForSource, mutateParamValue } from "#utils/query";
import { HEADER_SOURCE_ID, PATH_SOURCE_ID, REQUEST_SOURCES } from "#utils/requestSources";

const TOKEN_HEADER = "X-Token";
const TOKEN_SOURCE = "acme/token";
// Left out so the token and query are the only params.
const LEFT_OUT: ReadonlySet<string> = new Set([HEADER_SOURCE_ID, PATH_SOURCE_ID]);

function withoutHeaderAndPath<T extends { id: string }>(extensions: readonly T[]): T[] {
  return extensions.filter((extension) => !LEFT_OUT.has(extension.id));
}

// A contributed source: the X-Token request header, a value the server reads as sent.
function tokenSource(overrides: Partial<InputSource> = {}): InputSource {
  return {
    kind: "inputSource",
    id: "acme/token",
    label: "the X-Token header",
    sources: { [TOKEN_SOURCE]: "verbatim" },
    enumerate: (spec) => {
      const value = spec.getHeader(TOKEN_HEADER)?.[0];
      return value ? [{ key: "token", value, source: TOKEN_SOURCE }] : [];
    },
    inject: (spec, _param, value) => {
      spec.setHeader(TOKEN_HEADER, value);
    },
    ...overrides,
  };
}

function sdkWith(inputSources: readonly InputSource[]) {
  const log = vi.fn<(message: string) => void>();
  const errors: ExtensionError[] = [];
  return {
    log,
    sdk: {
      hooks: standardHooks(log),
      options: DEFAULT_ENGINE_OPTIONS,
      state: createEngineState(() => ({ concurrency: 1, rps: 0 })),
      codecs: testEngine.codecs,
      inputSources,
      errors,
    },
  };
}

function tokenSpec(query = ""): ProbeSpec {
  return fakeSpec({
    url: `https://acme.test/page${query}`,
    headers: { [TOKEN_HEADER]: "tok12345" },
  });
}

describe("enumerating with a contributed input source", () => {
  test("its params follow the built-ins', with the method, status and declared form", () => {
    const { sdk } = sdkWith([...withoutHeaderAndPath(REQUEST_SOURCES), tokenSource()]);
    const params = enumerateRequestParameters(tokenSpec("?q=hello"), sdk, 201, false);
    expect(params.map((param) => [param.source, param.form])).toEqual([
      ["URL", "plus"],
      [TOKEN_SOURCE, "verbatim"],
    ]);
    expect(params[1]).toMatchObject({ method: "GET", code: 201, key: "token", value: "tok12345" });
  });

  test("a param of a source it did not declare is dropped and logged", () => {
    const stray: FoundParam = { key: "x", value: "stray-value", source: "acme/other" };
    const { sdk, log } = sdkWith([tokenSource({ enumerate: () => [stray] })]);
    expect(enumerateRequestParameters(tokenSpec(), sdk, 200, false)).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('undeclared source "acme/other"'));
  });

  test("a source that throws gives no params, and the others still run", () => {
    const broken = tokenSource({
      enumerate: () => {
        throw new Error("boom");
      },
    });
    const { sdk, log } = sdkWith([...withoutHeaderAndPath(REQUEST_SOURCES), broken]);
    const params = enumerateRequestParameters(tokenSpec("?q=hello"), sdk, 200, false);
    expect(params.map((param) => param.source)).toEqual(["URL"]);
    expect(sdk.errors).toEqual([{ extension: "acme/token", stage: "enumerate", message: "boom" }]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("acme/token failed (enumerate): boom"),
    );
  });

  test("tracking skips a param already tested at the endpoint", () => {
    const { sdk } = sdkWith([tokenSource()]);
    expect(enumerateRequestParameters(tokenSpec(), sdk, 200, true)).toHaveLength(1);
    expect(enumerateRequestParameters(tokenSpec(), sdk, 200, true)).toEqual([]);
  });
});

describe("injecting through a contributed input source", () => {
  function tokenParam(form: ValueForm): RequestParameter {
    return {
      key: "token",
      value: "tok12345",
      source: TOKEN_SOURCE,
      form,
      method: "GET",
      code: 200,
    };
  }

  test.each([
    ["verbatim", "<x y>"],
    ["decoded", "<x y>"],
    ["plus", "%3Cx%20y%3E"],
    ["percent", "%3Cx%20y%3E"],
  ] as const)("a %s value gets the probe encoded as %s", (form, expected) => {
    const spec = tokenSpec();
    const param = tokenParam(form);
    const { sdk } = sdkWith([tokenSource()]);
    mutateParamValue(spec, param, encodeForSource(param, "<x y>"), sdk);
    expect(spec.getHeader(TOKEN_HEADER)).toEqual([expected]);
  });
});

describe("extensionProblems for input sources", () => {
  test("the built-ins and a contributed source with an owner/name source have none", () => {
    expect(extensionProblems([...DEFAULT_EXTENSIONS, tokenSource()])).toEqual([]);
  });

  test("a contributed source may not declare a plain name", () => {
    const extensions: Extension[] = [tokenSource({ sources: { URL: "plus" } })];
    expect(extensionProblems(extensions)).toEqual([
      expect.stringContaining('"acme/token" declares source "URL"'),
    ]);
  });

  test("a source declared twice is reported", () => {
    const twin = tokenSource({ id: "acme/twin" });
    expect(extensionProblems([tokenSource(), twin])).toEqual([
      `source "${TOKEN_SOURCE}" is declared by both "acme/token" and "acme/twin"`,
    ]);
  });
});

// A page that echoes the X-Token header into its HTML.
function echoTokenPage(token: string) {
  return fakeResponse({
    body: `<html><body><p>${token}</p></body></html>`,
    headers: { "Content-Type": ["text/html"] },
  });
}

describe("a scan with a contributed input source", () => {
  test("finds and confirms its param's reflections, each reported with its source", async () => {
    const engine = createEngine({
      options: DEFAULT_ENGINE_OPTIONS,
      transport: {
        capabilities: CAIDO_CAPABILITIES,
        send: (spec) =>
          Promise.resolve(fakeExchange(echoTokenPage(spec.getHeader(TOKEN_HEADER)?.[0] ?? ""))),
      },
      hooks: standardHooks(() => undefined),
      state: createEngineState(() => ({ concurrency: 4, rps: 0 })),
      extensions: [...withoutHeaderAndPath(DEFAULT_EXTENSIONS), tokenSource()],
    });
    const exchange: Exchange = {
      request: fakeRequest({
        url: "http://token.example/page",
        headers: { [TOKEN_HEADER]: "tok12345" },
      }),
      response: echoTokenPage("tok12345"),
    };
    const result = await engine.scan(exchange, { shouldIncludeUnconfirmed: false });
    const reflections = result.status === "complete" ? result.reflections : [];
    expect(reflections.map((reflected) => [reflected.name, reflected.source])).toContainEqual([
      "token",
      TOKEN_SOURCE,
    ]);
    expect(reflections.every((reflected) => reflected.source === TOKEN_SOURCE)).toBe(true);
    expect(reflections).toContainEqual(
      expect.objectContaining({ confirmed: true, severity: "high", context: "html" }),
    );
  });
});
