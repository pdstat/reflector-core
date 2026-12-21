import type { Codec } from "#core/codec";
import type { EngineHooks } from "#core/hooks";
import type { ProbeSpec } from "#core/http";
import type { Configurable } from "#core/extensionSettings";
import type { RequestParameter } from "#core/types";

/**
 * How a server reads a value: wire text it URL-decodes, "+" a space for `plus` and kept for
 * `percent`; held decoded, the source encoding it on injection; or `verbatim`, read as sent.
 */
export type ValueForm = "plus" | "percent" | "decoded" | "verbatim";

/** A param as an input source finds it: the engine adds the method, status and form. */
export type FoundParam = Omit<RequestParameter, "method" | "code" | "form">;

/** What an input source reads besides the request. */
export interface SourceContext<O = unknown, S = unknown> {
  readonly codecs: readonly Codec[];
  readonly method: string;
  /** The source's options: the host's merged over its defaults. */
  readonly options: O;
  /** The source's state, kept across scans. */
  readonly state: S;
}

/**
 * Where a request carries params, and how a probe value is put back (docs/adr/0025).
 *
 * `sources` names each `source` its params carry, with that value's form. `inject` gets the
 * probe already encoded for the form: URL-encoded for `plus` and `percent`, raw otherwise.
 */
export interface InputSource<O = unknown, S = unknown> extends Configurable<O, S> {
  readonly kind: "inputSource";
  readonly label: string;
  readonly sources: Readonly<Record<string, ValueForm>>;
  enumerate(spec: ProbeSpec, ctx: SourceContext<O, S>): FoundParam[];
  inject(spec: ProbeSpec, param: RequestParameter, value: string, hooks: EngineHooks): void;
}

/** The input sources a scan reads, in order. */
export interface InputSourceSdk {
  readonly inputSources: readonly InputSource[];
}

/** The input source that declares `source`, if any. */
export function sourceDeclaring(
  inputSources: readonly InputSource[],
  source: string,
): InputSource | undefined {
  return inputSources.find((inputSource) => Object.hasOwn(inputSource.sources, source));
}
