import type { EngineHooks } from "#core/hooks";
import type { Exchange } from "#core/http";
import type { AnalyzedReflectedParameter, SeverityTier } from "#core/types";

/** What an enricher or severity rule reads during one scan; it cannot probe. */
export interface EnricherContext {
  readonly exchange: Exchange;
  readonly hooks: EngineHooks;
}

/**
 * A pass over a scan's reflections after its checks (docs/adr/0025), run in list order on the
 * previous one's output. It may change or add fields of a reflection, never drop or add one.
 */
export interface Enricher {
  readonly kind: "enricher";
  readonly id: string;
  readonly label: string;
  enrich(
    reflections: readonly AnalyzedReflectedParameter[],
    ctx: EnricherContext,
  ): AnalyzedReflectedParameter[] | Promise<AnalyzedReflectedParameter[]>;
}

/**
 * A severity for a confirmed reflection, or none (docs/adr/0025). The engine keeps the highest
 * of the checks' severity and every rule's: a rule can raise a finding, never lower it.
 */
export interface SeverityRule {
  readonly kind: "severityRule";
  readonly id: string;
  readonly label: string;
  severity(reflection: AnalyzedReflectedParameter, ctx: EnricherContext): SeverityTier | undefined;
}
