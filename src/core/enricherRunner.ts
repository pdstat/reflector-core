import { bindScanSdk } from "#core/check";
import { recordExtensionError } from "#core/checkRunner";
import type { Enricher, EnricherContext, SeverityRule } from "#core/enricher";
import { optionsOf, stateOf, type Configurable } from "#core/extensionSettings";
import type { Exchange } from "#core/http";
import type { ScanSdk } from "#core/scan";
import { SEVERITY_ORDER, type AnalyzedReflectedParameter, type SeverityTier } from "#core/types";

type Found = AnalyzedReflectedParameter[];

/** The scanned exchange, for the enrichers and severity rules. */
export interface EnrichmentRun {
  exchange: Exchange;
  sdk: ScanSdk;
}

function contextFor(run: EnrichmentRun, extension: Configurable<unknown, unknown>) {
  const { exchange, sdk } = run;
  const ctx: EnricherContext = {
    exchange,
    hooks: sdk.hooks,
    options: optionsOf(extension, sdk),
    state: stateOf(extension, sdk.state),
  };
  bindScanSdk(ctx, sdk);
  return ctx;
}

function isTier(value: unknown): value is SeverityTier {
  return typeof value === "string" && Object.hasOwn(SEVERITY_ORDER, value);
}

// The rule's tier for `reflection`; it throws on a value that is not a tier.
function ruleTier(
  rule: SeverityRule,
  reflection: AnalyzedReflectedParameter,
  ctx: EnricherContext,
): SeverityTier | undefined {
  const tier: unknown = rule.severity(reflection, ctx);
  if (tier === undefined || isTier(tier)) {
    return tier;
  }
  throw new TypeError(`returned ${JSON.stringify(tier)}, not a severity tier`);
}

/**
 * Raises each confirmed reflection to the highest tier `rules` give it. A rule that throws or
 * returns something other than a tier is recorded and not asked again during the scan.
 */
export function applySeverityRules(
  rules: readonly SeverityRule[],
  reflections: Found,
  run: EnrichmentRun,
): Found {
  const working = new Set(rules);
  return reflections.map((reflection) => {
    if (!reflection.confirmed) {
      return reflection;
    }
    let severity = reflection.severity;
    for (const rule of working) {
      try {
        const tier = ruleTier(rule, reflection, contextFor(run, rule));
        if (tier !== undefined && SEVERITY_ORDER[tier] < SEVERITY_ORDER[severity]) {
          severity = tier;
        }
      } catch (error) {
        working.delete(rule);
        recordExtensionError(run.sdk, rule.id, "severity", error);
      }
    }
    return severity === reflection.severity ? reflection : { ...reflection, severity };
  });
}

async function enriched(enricher: Enricher, reflections: Found, ctx: EnricherContext) {
  const out = await enricher.enrich(Object.freeze([...reflections]), ctx);
  if (!Array.isArray(out) || out.length !== reflections.length) {
    const count = Array.isArray(out) ? String(out.length) : "no array";
    throw new TypeError(`returned ${count} reflections for ${String(reflections.length)}`);
  }
  return out;
}

/**
 * Runs `enrichers` in order, each on the previous one's output. One that throws, or returns
 * more or fewer reflections than it was given, is recorded and its output dropped.
 */
export async function runEnrichers(
  enrichers: readonly Enricher[],
  reflections: Found,
  run: EnrichmentRun,
): Promise<Found> {
  let current = reflections;
  for (const enricher of enrichers) {
    try {
      current = await enriched(enricher, current, contextFor(run, enricher));
    } catch (error) {
      recordExtensionError(run.sdk, enricher.id, "enrich", error);
    }
  }
  return current;
}
