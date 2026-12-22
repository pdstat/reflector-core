import { runFixture, type EscapeSpec, type ReplayFixture, required } from "./replayHarness.js";
import type { AnalyzedReflectedParameter } from "#core/types";
import { generateReport } from "#analysis/reporting";

export interface Variant {
  /** Names the replay and its host, so no two share the engine's per-endpoint state. */
  name: string;
  template?: string;
  escape?: EscapeSpec;
}

/** Runs `fixture` with another page or escaping: its param's body finding, and the report. */
export async function runVariant(
  fixture: ReplayFixture,
  { name, template = fixture.reflection.bodyTemplate ?? "", escape = {} }: Variant,
): Promise<{ found: AnalyzedReflectedParameter; report: string }> {
  const { param } = fixture.reflection;
  const value = new URLSearchParams(fixture.request.query).get(param) ?? "";
  const body = template.replaceAll("__REFLECT__", value);
  const result = await runFixture({
    ...fixture,
    name,
    request: { ...fixture.request, host: `${name}.example` },
    baseline: { ...fixture.baseline, body },
    reflection: { ...fixture.reflection, bodyTemplate: template, escape },
  });
  const found = required(result.body.find((reflected) => reflected.name === param));
  return { found, report: generateReport(found, body) };
}

/** An escaping that removes what `pattern` matches. */
export function strip(pattern: RegExp): EscapeSpec {
  return { custom: (value) => value.replace(pattern, "") };
}
