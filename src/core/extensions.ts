import type { Codec } from "#core/codec";
import type { InputSource } from "#core/inputSource";
import { REQUEST_SOURCES } from "#utils/requestSources";
import { SERVER_DECODINGS } from "#utils/serverDecodings";
import { WRAPPINGS } from "#utils/wrapped";

/** What an engine is extended with (docs/adr/0025). */
export type Extension = Codec | InputSource;

/** The engine's own extensions, in the order it uses them. */
export const DEFAULT_EXTENSIONS: readonly Extension[] = Object.freeze([
  ...SERVER_DECODINGS,
  ...WRAPPINGS,
  ...REQUEST_SOURCES,
]);

const PLAIN_ID = /^[a-z][A-Za-z0-9-]*$/;
/** The form of a contributed extension's id, "owner/name". */
export const CONTRIBUTED_ID = /^[a-z0-9][a-z0-9-]*\/[a-z][A-Za-z0-9-]*$/;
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

/**
 * Every problem with an engine's extensions: ids that are malformed, taken or repeated, and
 * input sources' names that are malformed or declared twice.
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
  return [...problems, ...declaredSourceProblems(extensions)];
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
