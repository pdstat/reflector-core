import type { Enricher, SeverityRule } from "#core/enricher";
import type { ScanResult } from "#core/engine";
import { DEFAULT_EXTENSIONS } from "#core/extensions";
import type { AnalyzedReflectedParameter, SeverityTier } from "#core/types";
import { check, scanSite } from "#fakes/extensions";

function reflection(
  name: string,
  severity: SeverityTier,
  extra: Partial<AnalyzedReflectedParameter> = {},
): AnalyzedReflectedParameter {
  return { name, matches: [[0, 1]], context: "acme/found", severity, confirmed: true, ...extra };
}

// A contributed check that finds `reflections` as they are.
function finds(...reflections: AnalyzedReflectedParameter[]) {
  return check("acme/finds", () => Promise.resolve({ reflections }));
}

function rule(ruleId: string, severity: SeverityRule["severity"]): SeverityRule {
  return { kind: "severityRule", id: ruleId, label: ruleId, severity };
}

function enricher(enricherId: string, enrich: Enricher["enrich"]): Enricher {
  return { kind: "enricher", id: enricherId, label: enricherId, enrich };
}

function reflections(result: ScanResult): AnalyzedReflectedParameter[] {
  return result.status === "complete" ? result.reflections : [];
}

function severities(result: ScanResult): Record<string, SeverityTier> {
  return Object.fromEntries(reflections(result).map((param) => [param.name, param.severity]));
}

describe("severity rules", () => {
  test("a rule raises a confirmed finding and never lowers one", async () => {
    const result = await scanSite([
      finds(reflection("raised", "low"), reflection("kept", "critical")),
      rule("acme/high", () => "high"),
    ]);
    expect(severities(result)).toEqual({ raised: "high", kept: "critical" });
  });

  test("the highest of several rules wins, and none leaves the finding as it was", async () => {
    const result = await scanSite([
      finds(reflection("one", "low")),
      rule("acme/none", () => undefined),
      rule("acme/medium", () => "medium"),
      rule("acme/high", () => "high"),
    ]);
    expect(severities(result)).toEqual({ one: "high" });
  });

  test("an unconfirmed finding stays info", async () => {
    const unconfirmed = reflection("maybe", "info", { confirmed: false });
    const result = await scanSite([finds(unconfirmed), rule("acme/high", () => "high")]);
    expect(severities(result)).toEqual({ maybe: "info" });
  });

  test("a rule that throws or returns no tier is recorded once and dropped", async () => {
    let asked = 0;
    const result = await scanSite([
      finds(reflection("one", "low"), reflection("two", "low")),
      rule("acme/broken", () => {
        asked += 1;
        throw new Error("boom");
      }),
      rule("acme/odd", () => "severe" as SeverityTier),
      rule("acme/medium", () => "medium"),
    ]);
    expect(asked).toBe(1);
    expect(severities(result)).toEqual({ one: "medium", two: "medium" });
    expect(result.errors).toEqual([
      { extension: "acme/broken", stage: "severity", message: "boom" },
      {
        extension: "acme/odd",
        stage: "severity",
        message: 'returned "severe", not a severity tier',
      },
    ]);
  });

  test("rules run before the enrichers, so the gadget follows the raised severity", async () => {
    const tagName = reflection("tag", "low", { context: "Tag Name" });
    const plain = await scanSite([...DEFAULT_EXTENSIONS, finds(tagName)]);
    expect(reflections(plain)[0]?.gadget).toBe("name-control");
    const raised = await scanSite([
      ...DEFAULT_EXTENSIONS,
      finds(tagName),
      rule("acme/high", () => "high"),
    ]);
    expect(reflections(raised)[0]).toMatchObject({ severity: "high" });
    expect(reflections(raised)[0]?.gadget).toBeUndefined();
  });
});

describe("enrichers", () => {
  test("enrichers run in list order, each on the previous one's output", async () => {
    const result = await scanSite([
      finds(reflection("one", "low")),
      enricher("acme/first", (found) =>
        found.map((param) => ({ ...param, context: "acme/first" })),
      ),
      enricher("acme/second", (found) =>
        Promise.resolve(found.map((param) => ({ ...param, context: `${param.context}-second` }))),
      ),
    ]);
    expect(reflections(result).map((param) => param.context)).toEqual(["acme/first-second"]);
    expect(result.errors).toEqual([]);
  });

  test("one that throws or changes the count is recorded and its output dropped", async () => {
    const result = await scanSite([
      finds(reflection("one", "low")),
      enricher("acme/broken", () => Promise.reject(new Error("boom"))),
      enricher("acme/dropper", () => []),
      enricher("acme/nothing", () => undefined as unknown as AnalyzedReflectedParameter[]),
      enricher("acme/fine", (found) => found.map((param) => ({ ...param, context: "acme/fine" }))),
    ]);
    expect(reflections(result).map((param) => param.context)).toEqual(["acme/fine"]);
    expect(result.errors).toEqual([
      { extension: "acme/broken", stage: "enrich", message: "boom" },
      { extension: "acme/dropper", stage: "enrich", message: "returned 0 reflections for 1" },
      {
        extension: "acme/nothing",
        stage: "enrich",
        message: "returned no array reflections for 1",
      },
    ]);
  });

  test("an enricher cannot change the reflections it was given in place", async () => {
    const result = await scanSite([
      finds(reflection("one", "low")),
      enricher("acme/pusher", (found) => {
        (found as AnalyzedReflectedParameter[]).push(reflection("extra", "high"));
        return [...found];
      }),
    ]);
    expect(reflections(result).map((param) => param.name)).toEqual(["one"]);
    expect(result.errors).toMatchObject([{ extension: "acme/pusher", stage: "enrich" }]);
  });

  test("an enricher sees the scanned exchange", async () => {
    let host = "";
    await scanSite([
      finds(reflection("one", "low")),
      enricher("acme/host", (found, ctx) => {
        host = ctx.exchange.request.getHost();
        return [...found];
      }),
    ]);
    expect(host).toBe("checks.example");
  });
});
