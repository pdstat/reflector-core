import type { Configurable } from "#core/extensionSettings";
import type { EngineHooks } from "#core/hooks";
import type { Exchange } from "#core/http";
import type { AnalyzedReflectedParameter, GadgetType, SeverityTier } from "#core/types";

/** What an enricher or severity rule reads during one scan; it cannot probe. */
export interface EnricherContext<O = unknown, S = unknown> {
  readonly exchange: Exchange;
  readonly hooks: EngineHooks;
  /** The extension's options: the host's merged over its defaults. */
  readonly options: O;
  /** The extension's state, kept across scans. */
  readonly state: S;
}

/**
 * A pass over a scan's reflections after its checks (docs/adr/0025), run in list order on the
 * previous one's output. It may change or add fields of a reflection, never drop or add one.
 */
export interface Enricher<O = unknown, S = unknown> extends Configurable<O, S> {
  readonly kind: "enricher";
  readonly label: string;
  enrich(
    reflections: readonly AnalyzedReflectedParameter[],
    ctx: EnricherContext<O, S>,
  ): AnalyzedReflectedParameter[] | Promise<AnalyzedReflectedParameter[]>;
}

/**
 * A severity for a confirmed reflection, or none (docs/adr/0025). The engine keeps the highest
 * of the checks' severity and every rule's: a rule can raise a finding, never lower it.
 */
export interface SeverityRule<O = unknown, S = unknown> extends Configurable<O, S> {
  readonly kind: "severityRule";
  readonly label: string;
  severity(
    reflection: AnalyzedReflectedParameter,
    ctx: EnricherContext<O, S>,
  ): SeverityTier | undefined;
}

/**
 * A gadget for a confirmed reflection the engine's own rules give none, or nothing
 * (docs/adr/0025). The first rule in the list that names one wins.
 */
export interface GadgetRule<O = unknown, S = unknown> extends Configurable<O, S> {
  readonly kind: "gadgetRule";
  readonly label: string;
  gadget(
    reflection: AnalyzedReflectedParameter,
    ctx: EnricherContext<O, S>,
  ): GadgetType | undefined;
}
