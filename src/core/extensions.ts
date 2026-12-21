import type { Codec } from "#core/codec";
import { SERVER_DECODINGS } from "#utils/serverDecodings";
import { WRAPPINGS } from "#utils/wrapped";

/** What an engine is extended with (docs/adr/0025). */
export type Extension = Codec;

/** The engine's own extensions, in the order it uses them. */
export const DEFAULT_EXTENSIONS: readonly Extension[] = Object.freeze([
  ...SERVER_DECODINGS,
  ...WRAPPINGS,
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

/** Every problem with an engine's extensions: ids that are malformed, taken or repeated. */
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
  return problems;
}
