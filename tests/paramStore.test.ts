import { createEngineState } from "#core/state";
import { testEngine } from "#fakes/engine";
import type { TrackedParam } from "#stores/trackedParam";
import { TESTED_VALUE_WINDOW, UNCONFIRMED_VALUE_CAP } from "#core/constants";

function testLimits() {
  return { concurrency: 2, rps: 0 };
}

function makeParam(over: Partial<TrackedParam> = {}): TrackedParam {
  return {
    key: over.key ?? "k",
    value: over.value,
    source: over.source ?? "URL",
    method: over.method ?? "GET",
    code: over.code ?? 200,
    visit: over.visit,
  };
}

const ENDPOINT = "http://ex/page";

let state = createEngineState(testLimits);

describe("TestedParamStore", () => {
  beforeEach(() => {
    state = createEngineState(testLimits);
  });

  test("the plugin's engine state forgets every tested param on reset()", () => {
    const param = makeParam({ key: "t1", value: "v" });
    testEngine.state.bodyParams.addParam(ENDPOINT, param);
    testEngine.resetState();
    expect(testEngine.state.bodyParams.paramTested(ENDPOINT, param)).toBe(false);
  });

  test("paramTested false before add then true after", () => {
    const store = state.bodyParams;
    const param = makeParam({ key: "t1", value: "v" });
    expect(store.paramTested(ENDPOINT, param)).toBe(false);
    store.addParam(ENDPOINT, param);
    expect(store.paramTested(ENDPOINT, param)).toBe(true);
  });

  test("value-sensitive: a different value is a distinct test (money, then money')", () => {
    const store = state.bodyParams;
    store.addParam(ENDPOINT, makeParam({ key: "q", value: "money" }));
    expect(store.paramTested(ENDPOINT, makeParam({ key: "q", value: "money'" }))).toBe(false);
    expect(store.paramTested(ENDPOINT, makeParam({ key: "q", value: "money" }))).toBe(true);
  });

  test("markConfirmed: after a confirmed finding, later values dedupe by name", () => {
    const store = state.bodyParams;
    const payload = makeParam({ key: "qs", value: "money'" });
    store.addParam(ENDPOINT, payload);
    store.markConfirmed(ENDPOINT, payload);
    expect(store.paramTested(ENDPOINT, makeParam({ key: "qs", value: "brandnew" }))).toBe(true);
    expect(store.paramTested(ENDPOINT, makeParam({ key: "other", value: "x" }))).toBe(false);
  });

  test.each([
    ["code", { code: 500 }],
    ["method", { method: "POST" }],
    ["source", { source: "Cookie" }],
    ["endpoint", {}],
  ])("a different %s is a separate identity", (field, over) => {
    const store = state.bodyParams;
    const base = makeParam({ key: "c", value: "v" });
    store.addParam(ENDPOINT, base);
    store.markConfirmed(ENDPOINT, base);
    const endpoint = field === "endpoint" ? "http://ex/other" : ENDPOINT;
    expect(store.paramTested(endpoint, makeParam({ key: "c", value: "v", ...over }))).toBe(false);
  });

  test(`keeps only the ${String(TESTED_VALUE_WINDOW)} most recent values per param`, () => {
    const store = state.bodyParams;
    for (let i = 0; i <= TESTED_VALUE_WINDOW; i++) {
      store.addParam(ENDPOINT, makeParam({ value: `v${String(i)}` }));
    }
    expect(store.paramTested(ENDPOINT, makeParam({ value: "v0" }))).toBe(false);
    expect(store.paramTested(ENDPOINT, makeParam({ value: "v1" }))).toBe(true);
    expect(
      store.paramTested(ENDPOINT, makeParam({ value: `v${String(TESTED_VALUE_WINDOW)}` })),
    ).toBe(true);
  });

  test("release: forgets the released values and confirmations only", () => {
    const store = state.bodyParams;
    const paramA = makeParam({ key: "a", value: "1" });
    const paramB = makeParam({ key: "b", value: "2" });
    store.addParam(ENDPOINT, paramA);
    store.addParam(ENDPOINT, paramB);
    store.markConfirmed(ENDPOINT, paramA);
    store.release(ENDPOINT, [paramA]);
    expect(store.paramTested(ENDPOINT, paramA)).toBe(false);
    expect(store.paramTested(ENDPOINT, makeParam({ key: "a", value: "other" }))).toBe(false);
    expect(store.paramTested(ENDPOINT, paramB)).toBe(true);
    expect(() => {
      store.release("http://ex/unknown", [paramA]);
    }).not.toThrow();
  });
});

describe("unconfirmed-value cap", () => {
  beforeEach(() => {
    state = createEngineState(testLimits);
  });

  function fill(contexts: string[], count = UNCONFIRMED_VALUE_CAP): boolean[] {
    const store = state.bodyParams;
    const tripped: boolean[] = [];
    for (let i = 0; i < count; i++) {
      tripped.push(
        store.recordUnconfirmed(
          ENDPOINT,
          makeParam({ key: "tok", value: `t${String(i)}` }),
          contexts,
        ),
      );
    }
    return tripped;
  }

  test(`caps after ${String(UNCONFIRMED_VALUE_CAP)} distinct unconfirmed values, reporting the trip once`, () => {
    const store = state.bodyParams;
    const tripped = fill(["html-attr"], UNCONFIRMED_VALUE_CAP - 1);
    expect(tripped.every((isTripped) => !isTripped)).toBe(true);
    expect(store.capped(ENDPOINT, makeParam({ key: "tok", value: "new" }), ["html-attr"])).toBe(
      false,
    );
    expect(
      store.recordUnconfirmed(ENDPOINT, makeParam({ key: "tok", value: "last" }), ["html-attr"]),
    ).toBe(true);
    expect(store.capped(ENDPOINT, makeParam({ key: "tok", value: "new" }), ["html-attr"])).toBe(
      true,
    );
    expect(
      store.recordUnconfirmed(ENDPOINT, makeParam({ key: "tok", value: "more" }), ["html-attr"]),
    ).toBe(false);
  });

  test("the same value recorded twice counts once", () => {
    const store = state.bodyParams;
    for (let i = 0; i < UNCONFIRMED_VALUE_CAP + 2; i++) {
      store.recordUnconfirmed(ENDPOINT, makeParam({ key: "tok", value: "same" }), ["html"]);
    }
    expect(store.capped(ENDPOINT, makeParam({ key: "tok", value: "x" }), ["html"])).toBe(false);
  });

  test("a value reflecting in a new set of contexts is still probed", () => {
    const store = state.bodyParams;
    fill(["html-attr"]);
    expect(store.capped(ENDPOINT, makeParam({ key: "tok" }), ["html-attr", "html"])).toBe(false);
    expect(store.capped(ENDPOINT, makeParam({ key: "tok" }), ["js"])).toBe(false);
  });

  test("context order and duplicates do not matter", () => {
    const store = state.bodyParams;
    fill(["b", "a"]);
    expect(store.capped(ENDPOINT, makeParam({ key: "tok" }), ["a", "b", "a"])).toBe(true);
  });

  test("a confirmed param counts as capped everywhere", () => {
    const store = state.bodyParams;
    store.markConfirmed(ENDPOINT, makeParam({ key: "tok" }));
    expect(store.capped(ENDPOINT, makeParam({ key: "tok" }), ["anything"])).toBe(true);
  });

  test("a param confirmed in one set of contexts is still probed in others", () => {
    const store = state.bodyParams;
    const param = makeParam({ key: "tok", value: "a" });
    store.markConfirmed(ENDPOINT, param, ["b", "a"]);
    store.markConfirmed(ENDPOINT, param, ["c"]);
    const later = makeParam({ key: "tok", value: "later" });
    expect(store.isConfirmed(ENDPOINT, later)).toBe(false);
    expect(store.paramTested(ENDPOINT, later)).toBe(false);
    expect(store.capped(ENDPOINT, later, ["a", "b"])).toBe(true);
    expect(store.capped(ENDPOINT, later, ["c"])).toBe(true);
    expect(store.capped(ENDPOINT, later, ["a"])).toBe(false);
    store.release(ENDPOINT, [param]);
    expect(store.capped(ENDPOINT, later, ["a", "b"])).toBe(false);
  });

  test("a value is tested once per set of contexts", () => {
    const store = state.bodyParams;
    const param = makeParam({ key: "tok", value: "a" });
    store.addParam(ENDPOINT, param);
    expect(store.testedIn(ENDPOINT, param, ["html"])).toBe(false);
    store.addParam(ENDPOINT, param, ["html"]);
    expect(store.testedIn(ENDPOINT, param, ["html"])).toBe(true);
    expect(store.testedIn(ENDPOINT, param, ["js"])).toBe(false);
    expect(store.testedIn(ENDPOINT, makeParam({ key: "tok", value: "b" }), ["html"])).toBe(false);
    store.release(ENDPOINT, [param]);
    expect(store.testedIn(ENDPOINT, param, ["html"])).toBe(false);
  });

  test("a value is tested once per visit, and each visit counts towards the cap", () => {
    const store = state.bodyParams;
    const visits = ["view=a", "view=b", "view=c", "view=d"].map((values) =>
      makeParam({ key: "tok", value: "same", visit: store.visit(ENDPOINT, values).visit }),
    );
    for (const param of visits.slice(0, UNCONFIRMED_VALUE_CAP)) {
      expect(store.capped(ENDPOINT, param, ["html"])).toBe(false);
      store.addParam(ENDPOINT, param, ["html"]);
      store.recordUnconfirmed(ENDPOINT, param, ["html"]);
      expect(store.testedIn(ENDPOINT, param, ["html"])).toBe(true);
    }
    expect(store.capped(ENDPOINT, visits.at(-1) as TrackedParam, ["html"])).toBe(true);
    store.release(ENDPOINT, visits.slice(0, 1));
    expect(store.capped(ENDPOINT, visits.at(-1) as TrackedParam, ["html"])).toBe(false);
  });

  test("release un-counts the released values", () => {
    const store = state.bodyParams;
    fill(["html"]);
    store.release(ENDPOINT, [makeParam({ key: "tok", value: "t0" })]);
    expect(store.capped(ENDPOINT, makeParam({ key: "tok" }), ["html"])).toBe(false);
  });

  test("body and header stores are independent", () => {
    fill(["html"]);
    state.bodyParams.markConfirmed(ENDPOINT, makeParam({ key: "tok" }));
    expect(state.headerParams.capped(ENDPOINT, makeParam({ key: "tok" }), ["html"])).toBe(false);
    expect(state.headerParams.paramTested(ENDPOINT, makeParam({ key: "tok", value: "t0" }))).toBe(
      false,
    );
  });
});

describe("visits", () => {
  test("a set of values keeps its number on its endpoint, up to the window", () => {
    const store = createEngineState(testLimits).bodyParams;
    const { visit, isNew } = store.visit(ENDPOINT, "view=a");
    expect(isNew).toBe(true);
    expect(store.visit(ENDPOINT, "view=a")).toEqual({ visit, isNew: false });
    const others = [store.visit(ENDPOINT, "view=b"), store.visit("other", "view=a")];
    expect(others.map((other) => other.isNew)).toEqual([true, true]);
    expect(new Set([visit, ...others.map((other) => other.visit)]).size).toBe(3);
    for (let i = 0; i < TESTED_VALUE_WINDOW; i++) {
      store.visit(ENDPOINT, `step=${String(i)}`);
    }
    expect(store.visit(ENDPOINT, "view=a").isNew).toBe(true);
    expect(store.visit(ENDPOINT, `step=${String(TESTED_VALUE_WINDOW - 1)}`).isNew).toBe(false);
  });
});
