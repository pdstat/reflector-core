import { HEADER_CHECK_ID } from "#analysis/checks";
import type { Check } from "#core/check";
import type { Enricher, SeverityRule } from "#core/enricher";
import { DEFAULT_EXTENSIONS } from "#core/extensions";
import type { ProbeSpec } from "#core/http";
import type { InputSource } from "#core/inputSource";
import { check as makeCheck, found, names, scanSite } from "#fakes/extensions";
import { freshState } from "#fakes/scan";
import { fakeResponse } from "#fakes/caido";
import { HEADER_SOURCE_ID } from "#utils/requestSources";

interface CountOptions {
  step: number;
  label: string;
}
interface CountState {
  total: number;
}
type Seen = Array<{ options: CountOptions; total: number }>;

const COUNT_ID = "acme/count";

// A check that adds `step` to its state on every scan and notes what it was given.
function counter(seen: Seen, checkId = COUNT_ID): Check<CountOptions, CountState> {
  return {
    kind: "check",
    id: checkId,
    label: checkId,
    options: {
      defaults: { step: 1, label: "plain" },
      problems: ({ step }) => (step > 0 ? [] : [`step is ${String(step)}, not above 0`]),
    },
    createState: () => ({ total: 0 }),
    run: (ctx) => {
      ctx.state.total += ctx.options.step;
      seen.push({ options: ctx.options, total: ctx.state.total });
      return Promise.resolve({ reflections: [] });
    },
  };
}

function creating(extensionOptions: Readonly<Record<string, unknown>>) {
  return () => scanSite([...DEFAULT_EXTENSIONS, counter([])], { extensionOptions });
}

interface Tagged {
  tag: string;
}
interface Calls {
  calls: number;
}

describe("extension options", () => {
  test("the defaults are used, and the host's are merged over them", async () => {
    const seen: Seen = [];
    await scanSite([counter(seen)]);
    await scanSite([counter(seen)], { extensionOptions: { [COUNT_ID]: { step: 5 } } });
    expect(seen.map(({ options }) => options)).toEqual([
      { step: 1, label: "plain" },
      { step: 5, label: "plain" },
    ]);
  });

  test.each([
    ["an id the engine lacks", { "acme/other": {} }, '"acme/other", which is not an extension'],
    ["an extension that takes none", { ssti: {} }, '"ssti" takes no options'],
    ["a codec", { plus: {} }, '"plus" takes no options'],
    ["a value that is no object", { [COUNT_ID]: 5 }, '"acme/count" are not an object'],
    ["what the extension refuses", { [COUNT_ID]: { step: 0 } }, '"acme/count": step is 0'],
  ])("createEngine reports options for %s", (_what, extensionOptions, message) => {
    expect(creating(extensionOptions)).toThrow(message);
  });

  test("every problem is listed at once, and a value of the wrong type is not checked", () => {
    let message = "";
    try {
      void creating({ "acme/other": {}, ssti: {}, [COUNT_ID]: null })();
    } catch (error) {
      message = String(error);
    }
    expect(message.split("\n- ").slice(1)).toEqual([
      'options are given for "acme/other", which is not an extension of this engine',
      '"ssti" takes no options',
      'the options for "acme/count" are not an object',
    ]);
  });

  test("a problems check that throws is reported", () => {
    const broken: Check = {
      ...counter([]),
      options: {
        defaults: {},
        problems: () => {
          throw new Error("boom");
        },
      },
    };
    expect(() => scanSite([broken])).toThrow('"acme/count": checking its options threw: boom');
  });
});

describe("extension state", () => {
  test("it is kept across engines over one EngineState, and apart by id", async () => {
    const state = freshState();
    const seen: Seen = [];
    const other: Seen = [];
    await scanSite([counter(seen), counter(other, "acme/other")], { state });
    await scanSite([counter(seen)], { state });
    expect(seen.map(({ total }) => total)).toEqual([1, 2]);
    expect(other.map(({ total }) => total)).toEqual([1]);
  });

  test("a fresh EngineState starts it afresh", async () => {
    const seen: Seen = [];
    await scanSite([counter(seen)]);
    await scanSite([counter(seen)]);
    expect(seen.map(({ total }) => total)).toEqual([1, 1]);
  });

  test("a createState that throws fails only its own extension", async () => {
    function createState(): never {
      throw new Error("no state");
    }
    const broken: Check = { ...counter([]), createState };
    const rule: SeverityRule = {
      kind: "severityRule",
      id: "acme/rule",
      label: "rule",
      createState,
      severity: () => "critical",
    };
    const seen: Seen = [];
    const fine = makeCheck("acme/fine", found("one"));
    const result = await scanSite([broken, rule, fine, counter(seen, "acme/other")]);
    expect(names(result)).toEqual(["one"]);
    expect(seen).toHaveLength(1);
    expect(result.errors).toEqual([
      { extension: COUNT_ID, stage: "run", message: "no state" },
      { extension: "acme/rule", stage: "severity", message: "no state" },
    ]);
  });

  test("rules, enrichers and input sources get their own options and state too", async () => {
    const seen: string[] = [];
    const settings = {
      options: { defaults: { tag: "default" } },
      createState: () => ({ calls: 0 }),
    };
    function note(name: string, ctx: { options: Tagged; state: Calls }) {
      ctx.state.calls += 1;
      seen.push(`${name} ${ctx.options.tag} ${String(ctx.state.calls)}`);
    }
    const rule: SeverityRule<Tagged, Calls> = {
      ...settings,
      kind: "severityRule",
      id: "acme/rule",
      label: "rule",
      severity: (_reflection, ctx) => {
        note("rule", ctx);
        return undefined;
      },
    };
    const enricher: Enricher<Tagged, Calls> = {
      ...settings,
      kind: "enricher",
      id: "acme/enricher",
      label: "enricher",
      enrich: (reflections, ctx) => {
        note("enricher", ctx);
        return [...reflections];
      },
    };
    const source: InputSource<Tagged, Calls> = {
      ...settings,
      kind: "inputSource",
      id: "acme/source",
      label: "source",
      sources: { "acme/source": "verbatim" },
      enumerate: (_spec, ctx) => {
        note("source", ctx);
        return [];
      },
      inject: () => undefined,
    };
    const finds = makeCheck("acme/finds", found("one"));
    const responseHeaders = DEFAULT_EXTENSIONS.filter((each) => each.id === HEADER_CHECK_ID);
    await scanSite([...responseHeaders, finds, rule, enricher, source], {
      extensionOptions: { "acme/rule": { tag: "mine" } },
    });
    expect(seen).toEqual(["source default 1", "rule mine 1", "enricher default 1"]);
  });
});

describe("leaving a built-in out", () => {
  async function forwardingProbes(...leftOut: string[]): Promise<ProbeSpec[]> {
    const sent: ProbeSpec[] = [];
    const kept = DEFAULT_EXTENSIONS.filter((extension) => !leftOut.includes(extension.id));
    await scanSite(kept, { sent });
    return sent.filter((spec) => spec.getHeader("X-Forwarded-Host") !== undefined);
  }

  test("without the header source, no forwarding header is probed", async () => {
    expect(await forwardingProbes()).not.toHaveLength(0);
    expect(await forwardingProbes(HEADER_SOURCE_ID)).toHaveLength(0);
  });

  test("without responseHeaders, a forwarding header echoed in a header is not reported", async () => {
    function redirect(spec: ProbeSpec) {
      const host = spec.getHeader("X-Forwarded-Host")?.[0] ?? "cache.example";
      return fakeResponse({
        code: 302,
        body: "<html><body>moved</body></html>",
        headers: { "Content-Type": ["text/html"], Location: [`https://${host}/next`] },
      });
    }
    const withoutHeaders = DEFAULT_EXTENSIONS.filter(
      (extension) => extension.id !== HEADER_CHECK_ID,
    );
    const all = await scanSite(DEFAULT_EXTENSIONS, { respond: redirect });
    expect(names(all)).toContain("header:X-Forwarded-Host");
    const without = await scanSite(withoutHeaders, { respond: redirect });
    expect(names(without)).toEqual([]);
  });

  test("the endpoints a built-in check probed are remembered in the EngineState", async () => {
    const state = freshState();
    const sent: ProbeSpec[] = [];
    await scanSite(DEFAULT_EXTENSIONS, { state, sent });
    const first = sent.length;
    expect(first).toBeGreaterThan(0);
    await scanSite(DEFAULT_EXTENSIONS, { state, sent });
    expect(sent).toHaveLength(first);
  });
});
