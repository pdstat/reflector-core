import { BUILT_IN_CHECKS } from "#analysis/checks";
import { BUILT_IN_ENRICHERS } from "#analysis/enrichers";
import { allNeedsOf, type Check } from "#core/check";
import type { Codec } from "#core/codec";
import { CONTRIBUTED_ID } from "#core/contributed";
import type { Enricher, GadgetRule, SeverityRule } from "#core/enricher";
import type { InputSource } from "#core/inputSource";
import { REQUEST_SOURCES } from "#utils/requestSources";
import { SERVER_DECODINGS } from "#utils/serverDecodings";
import { WRAPPINGS } from "#utils/wrapped";

/** What an engine is extended with (docs/adr/0025). */
export type Extension = Codec | InputSource | Check | SeverityRule | GadgetRule | Enricher;

/** The engine's own extensions, in the order it uses them. */
export const DEFAULT_EXTENSIONS: readonly Extension[] = Object.freeze([
  ...SERVER_DECODINGS,
  ...WRAPPINGS,
  ...REQUEST_SOURCES,
  ...BUILT_IN_CHECKS,
  ...BUILT_IN_ENRICHERS,
]);

const PLAIN_ID = /^[a-z][A-Za-z0-9-]*$/;
const BUILT_IN_IDS: ReadonlySet<string> = new Set(
  DEFAULT_EXTENSIONS.map((extension) => extension.id),
);

function idProblem(extensionId: string): string | undefined {
  if (PLAIN_ID.test(extensionId)) {
    return BUILT_IN_IDS.has(extensionId)
      ? undefined
      : `"${extensionId}" is not one of the engine's own: name a contributed one "owner/name"`;
  }
  return CONTRIBUTED_ID.test(extensionId)
    ? undefined
    : `"${extensionId}" is not an extension id: use "owner/name", the owner in a-z, 0-9 and "-"`;
}

// The source names an input source declares that are not its to declare: a contributed
// source's must be "owner/name".
function sourceNameProblems(inputSource: InputSource): string[] {
  if (BUILT_IN_IDS.has(inputSource.id)) {
    return [];
  }
  return Object.keys(inputSource.sources)
    .filter((name) => !CONTRIBUTED_ID.test(name))
    .map((name) => `"${inputSource.id}" declares source "${name}": name it "owner/name"`);
}

function declaredSourceProblems(extensions: readonly Extension[]): string[] {
  const problems: string[] = [];
  const declaredBy = new Map<string, string>();
  for (const inputSource of inputSourcesOf(extensions)) {
    problems.push(...sourceNameProblems(inputSource));
    for (const name of Object.keys(inputSource.sources)) {
      const other = declaredBy.get(name);
      if (other !== undefined) {
        problems.push(`source "${name}" is declared by both "${other}" and "${inputSource.id}"`);
      }
      declaredBy.set(name, inputSource.id);
    }
  }
  return problems;
}

function missingNeedProblems(check: Check, checks: ReadonlyMap<string, Check>): string[] {
  return (check.needs ?? [])
    .filter((need) => !checks.has(need))
    .map((need) => `"${check.id}" needs "${need}", which is not a check of this engine`);
}

// The needs no check provides, and each cycle of needs, found by walking every check's needs.
function needProblems(extensions: readonly Extension[]): string[] {
  const checks = new Map(checksOf(extensions).map((check) => [check.id, check]));
  const problems: string[] = [];
  const done = new Set<string>();
  function visit(check: Check, path: readonly string[]): void {
    if (path.includes(check.id)) {
      problems.push(`checks need each other: ${[...path, check.id].join(" -> ")}`);
      return;
    }
    if (done.has(check.id)) {
      return;
    }
    problems.push(...missingNeedProblems(check, checks));
    for (const need of allNeedsOf(check)) {
      const needed = checks.get(need);
      if (needed !== undefined) {
        visit(needed, [...path, check.id]);
      }
    }
    done.add(check.id);
  }
  for (const check of checks.values()) {
    visit(check, []);
  }
  return problems;
}

/**
 * Every problem with an engine's extensions: ids that are malformed, taken or repeated, input
 * sources' names that are malformed or declared twice, and checks' missing or circular needs.
 */
export function extensionProblems(extensions: readonly Extension[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const extension of extensions) {
    const problem = idProblem(extension.id);
    if (problem !== undefined) {
      problems.push(problem);
    }
    if (seen.has(extension.id)) {
      problems.push(`"${extension.id}" is registered twice`);
    }
    seen.add(extension.id);
  }
  return [...problems, ...declaredSourceProblems(extensions), ...needProblems(extensions)];
}

/** The codecs among `extensions`, in their order. */
export function codecsOf(extensions: readonly Extension[]): readonly Codec[] {
  return extensions.filter((extension): extension is Codec => extension.kind === "codec");
}

/** The input sources among `extensions`, in their order. */
export function inputSourcesOf(extensions: readonly Extension[]): readonly InputSource[] {
  return extensions.filter(
    (extension): extension is InputSource => extension.kind === "inputSource",
  );
}

/** The checks among `extensions`, in their order. */
export function checksOf(extensions: readonly Extension[]): readonly Check[] {
  return extensions.filter((extension): extension is Check => extension.kind === "check");
}

/** The severity rules among `extensions`, in their order. */
export function severityRulesOf(extensions: readonly Extension[]): readonly SeverityRule[] {
  return extensions.filter(
    (extension): extension is SeverityRule => extension.kind === "severityRule",
  );
}

/** The gadget rules among `extensions`, in their order. */
export function gadgetRulesOf(extensions: readonly Extension[]): readonly GadgetRule[] {
  return extensions.filter((extension): extension is GadgetRule => extension.kind === "gadgetRule");
}

/** The enrichers among `extensions`, in their order. */
export function enrichersOf(extensions: readonly Extension[]): readonly Enricher[] {
  return extensions.filter((extension): extension is Enricher => extension.kind === "enricher");
}
