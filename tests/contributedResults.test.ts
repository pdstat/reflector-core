import { selectReportable } from "#analysis/gadgets";
import { buildStructuredDataBlock, generateReport } from "#analysis/reporting";
import type { Enricher, GadgetRule } from "#core/enricher";
import type { ScanResult } from "#core/engine";
import { DEFAULT_EXTENSIONS, type Extension } from "#core/extensions";
import type { AnalyzedReflectedParameter } from "#core/types";
import { check, finding, scanWith } from "#fakes/extensions";

function finds(...reflections: unknown[]) {
  return check("acme/finds", () =>
    Promise.resolve({ reflections: reflections as AnalyzedReflectedParameter[] }),
  );
}

function rule(ruleId: string, gadget: GadgetRule["gadget"]): GadgetRule {
  return { kind: "gadgetRule", id: ruleId, label: ruleId, gadget };
}

function reflections(result: ScanResult): AnalyzedReflectedParameter[] {
  return result.status === "complete" ? result.reflections : [];
}

function scanAll(...extensions: Extension[]): Promise<ScanResult> {
  return scanWith([...DEFAULT_EXTENSIONS, ...extensions]);
}

const LOW = { ...finding("one"), severity: "low" } as const;
const UNCONFIRMED = { ...finding("one"), severity: "info", confirmed: false } as const;

describe("a contributed check's reflections", () => {
  test.each([
    ["not an object", null, "it is not an object"],
    ["no name", { ...LOW, name: "" }, "it has no name"],
    ["an unknown context", { ...LOW, context: "graphql" }, 'context "graphql" is neither'],
    ["an unknown source", { ...LOW, source: "Token" }, 'source "Token" is neither'],
    ["an unknown gadget", { ...LOW, gadget: "mine" }, 'gadget "mine" is neither'],
    ["an unknown tier", { ...LOW, severity: "severe" }, "it has no severity tier"],
    ["no matches", { ...LOW, matches: [] }, "it has no reflections"],
    ["matches of another type", { ...LOW, matches: 1 }, "matches is not an array"],
    ["a repeated char", { ...LOW, aggressive: ["<", "<"] }, "not a list of distinct strings"],
    ["a confirmed info", { ...LOW, severity: "info" }, "it is confirmed but info"],
    ["an unconfirmed low", { ...LOW, confirmed: false }, "it is unconfirmed but low, not info"],
    ["unconfirmed chars", { ...UNCONFIRMED, aggressive: ["<"] }, "has chars or a gadget"],
    ["an unconfirmed gadget", { ...UNCONFIRMED, gadget: "rfd" }, "has chars or a gadget"],
    ["extra that is no object", { ...LOW, extra: [1] }, "extra is not an object"],
    ["an extra key that is no id", { ...LOW, extra: { graphql: 1 } }, 'extra key "graphql"'],
    ["extra that is not JSON", { ...LOW, extra: { "acme/a": new Map() } }, "not JSON"],
    ["a NaN in extra", { ...LOW, extra: { "acme/a": [{ at: NaN }] } }, "not JSON"],
  ])("%s is dropped alone and recorded", async (_what, broken, message) => {
    const result = await scanWith([finds(broken, finding("kept"))]);
    expect(reflections(result).map((param) => param.name)).toEqual(["kept"]);
    expect(result.errors).toMatchObject([{ extension: "acme/finds", stage: "run" }]);
    expect(result.errors[0]?.message).toContain("reflection 1 dropped: ");
    expect(result.errors[0]?.message).toContain(message);
  });

  test("a cycle in extra is refused, not followed forever", async () => {
    const loop: Record<string, unknown> = {};
    loop["self"] = loop;
    const result = await scanWith([finds({ ...LOW, extra: { "acme/a": loop } })]);
    expect(result.errors[0]?.message).toContain("not JSON");
  });

  test("the engine's labels, contributed names and an unconfirmed info are kept", async () => {
    const kept = [
      { ...LOW, context: "HTML", source: "URL" },
      { ...LOW, source: "acme/token", gadget: "acme/mine" },
      { ...LOW, extra: { "acme/a": { list: [1, "two", null, true] } } },
      UNCONFIRMED,
    ];
    const result = await scanWith([finds(...kept)]);
    expect(result.errors).toEqual([]);
    expect(reflections(result)).toEqual(kept);
  });

  test("a result with no array of reflections fails the check", async () => {
    const broken = check("acme/broken", () => Promise.resolve({ reflections: undefined as never }));
    const result = await scanWith([broken]);
    expect(result).toMatchObject({
      status: "complete",
      errors: [{ stage: "run", message: "returned no array of reflections" }],
    });
  });
});

describe("a contributed enricher's reflections", () => {
  function enricher(change: Partial<AnalyzedReflectedParameter>): Enricher {
    return {
      kind: "enricher",
      id: "acme/enricher",
      label: "enricher",
      enrich: (found) => found.map((param) => ({ ...param, ...change })),
    };
  }

  test("a change that breaks one drops the whole output", async () => {
    const result = await scanWith([finds(LOW), enricher({ severity: "info" })]);
    expect(reflections(result)).toEqual([LOW]);
    expect(result.errors).toEqual([
      {
        extension: "acme/enricher",
        stage: "enrich",
        message: "reflection 1: it is confirmed but info",
      },
    ]);
  });

  test("a problem its input already had is not blamed on it", async () => {
    // Under a built-in id, so its own output is not checked.
    const upstream: Enricher = { ...enricher({ context: "odd label" }), id: "delivery" };
    const extra = { "acme/enricher": 1 };
    const result = await scanWith([finds(LOW), upstream, enricher({ extra })]);
    expect(reflections(result)).toEqual([{ ...LOW, context: "odd label", extra }]);
    expect(result.errors).toEqual([]);
  });

  test("extra data it adds is kept", async () => {
    const extra = { "acme/enricher": "seen" };
    const result = await scanWith([finds(LOW), enricher({ extra })]);
    expect(reflections(result)).toEqual([{ ...LOW, extra }]);
  });
});

describe("gadget rules", () => {
  test("the first rule that names a gadget wins, and the finding is reported as one", async () => {
    const result = await scanAll(
      finds(LOW),
      rule("acme/none", () => undefined),
      rule("acme/first", () => "acme/mine"),
      rule("acme/second", () => "acme/other"),
    );
    const [found] = reflections(result);
    expect(found?.gadget).toBe("acme/mine");
    expect(selectReportable(reflections(result), { logLow: false, logGadgets: true })).toHaveLength(
      1,
    );
  });

  test("the engine's own gadget wins, over a rule's and over one the check set", async () => {
    const tag = { ...LOW, context: "Tag Name" };
    const result = await scanAll(
      finds(tag, { ...tag, gadget: "acme/preset" }),
      rule("acme/rule", () => "acme/mine"),
    );
    expect(reflections(result).map((param) => param.gadget)).toEqual([
      "name-control",
      "name-control",
    ]);
  });

  test("an unconfirmed reflection is not offered to a rule", async () => {
    const result = await scanAll(
      finds(UNCONFIRMED),
      rule("acme/rule", () => "acme/mine"),
    );
    expect(reflections(result)[0]?.gadget).toBeUndefined();
    expect(result.errors).toEqual([]);
  });

  test("a rule that throws or returns no gadget is recorded once and not asked again", async () => {
    let asked = 0;
    const result = await scanAll(
      finds(LOW, { ...LOW, name: "two" }),
      rule("acme/broken", () => {
        asked += 1;
        throw new Error("boom");
      }),
      rule("acme/odd", () => "mine" as "acme/mine"),
      rule("acme/fine", () => "acme/fine"),
    );
    expect(asked).toBe(1);
    expect(reflections(result).map((param) => param.gadget)).toEqual(["acme/fine", "acme/fine"]);
    expect(result.errors).toEqual([
      { extension: "acme/broken", stage: "gadget", message: "boom" },
      { extension: "acme/odd", stage: "gadget", message: 'returned "mine", not a gadget' },
    ]);
  });
});

describe("reporting a contributed finding", () => {
  const contributed: AnalyzedReflectedParameter = {
    ...LOW,
    context: "acme/graphql-error",
    assessment: "The value reaches\n\na GraphQL error",
    gadget: "acme/introspection",
    extra: { "acme/graphql": { query: "a|b`c" } },
  };

  test("the report shows its context, gadget, extra data and own assessment on one line", () => {
    const report = generateReport(contributed);
    expect(report).toContain("### one · acme/graphql-error · Low");
    expect(report).toContain("**Gadget:** `acme/introspection`");
    expect(report).toContain('**acme/graphql:** `` {"query":"a|b`c"} ``');
    expect(report).toContain("> The value reaches a GraphQL error\n");
  });

  test("an assessment is not used for one of the engine's own contexts", () => {
    const report = generateReport({ ...contributed, context: "HTML" });
    expect(report).not.toContain("GraphQL error");
  });

  test.each(["-->", "--!>"])("%s in the data does not end the block early", (ending) => {
    const extra = { "acme/graphql": `a ${ending} b` };
    const block = buildStructuredDataBlock([{ ...contributed, extra }]);
    expect(block.indexOf(ending)).toBe(ending === "-->" ? block.length - 3 : -1);
    const json = block.slice("<!-- REFLECTOR_DATA\n".length, -"\n-->".length);
    expect(JSON.parse(json)).toMatchObject([{ gadgetType: "acme/introspection", extra }]);
  });

  test("empty extra data is left out of the block", () => {
    expect(buildStructuredDataBlock([{ ...contributed, extra: {} }])).not.toContain('"extra"');
  });
});
