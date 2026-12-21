import type { EngineState } from "#core/state";

/** What an extension can be configured with: its defaults, and what is wrong with a value. */
export interface ExtensionOptions<O> {
  readonly defaults: O;
  /** What is wrong with the merged options, checked once at `createEngine`. */
  problems?(options: O): string[];
}

/** The options and state an extension may declare (docs/adr/0025). */
export interface Configurable<O, S> {
  readonly id: string;
  readonly options?: ExtensionOptions<O>;
  /** A fresh state, made the first time the extension is used with an `EngineState`. */
  createState?(): S;
}

/** The scan context that carries each extension's options and the ids the engine runs. */
export interface ExtensionSettingsSdk {
  /** Each configurable extension's options: its defaults with the host's merged over them. */
  readonly extensionOptions: ReadonlyMap<string, unknown>;
  readonly extensionIds: ReadonlySet<string>;
}

/** The options `extension` runs with: the host's merged over its defaults. */
export function optionsOf<O>(
  extension: Configurable<O, unknown>,
  sdk: Partial<ExtensionSettingsSdk>,
): O {
  const given = sdk.extensionOptions?.get(extension.id);
  // The engine merged the host's options over these defaults and checked them at creation.
  return (given ?? extension.options?.defaults) as O;
}

/** The state `extension` keeps in `state`, made on first use. */
export function stateOf<S>(extension: Configurable<unknown, S>, state: EngineState): S {
  if (!state.extensions.has(extension.id)) {
    state.extensions.set(extension.id, extension.createState?.());
  }
  // Only `extension.createState` sets the entry under its id.
  return state.extensions.get(extension.id) as S;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// `given` over `defaults`; the defaults alone when it is not an object, reported elsewhere.
function merged(defaults: unknown, given: unknown): unknown {
  if (!isPlainObject(given)) {
    return defaults;
  }
  return isPlainObject(defaults) ? { ...defaults, ...given } : given;
}

function optionProblems(extension: Configurable<unknown, unknown>, options: unknown): string[] {
  try {
    return (extension.options?.problems?.(options) ?? []).map(
      (problem) => `"${extension.id}": ${problem}`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [`"${extension.id}": checking its options threw: ${message}`];
  }
}

function givenProblem(
  extension: Configurable<unknown, unknown> | undefined,
  extensionId: string,
  given: unknown,
): string | undefined {
  if (extension === undefined) {
    return `options are given for "${extensionId}", which is not an extension of this engine`;
  }
  if (extension.options === undefined) {
    return `"${extensionId}" takes no options`;
  }
  return isPlainObject(given) ? undefined : `the options for "${extensionId}" are not an object`;
}

/**
 * Each configurable extension's options, the host's `given` merged over its defaults, and
 * every problem with them: options for an extension the engine lacks or one that takes none,
 * and what each extension's `problems` finds.
 */
export function resolveExtensionOptions(
  extensions: readonly Configurable<unknown, unknown>[],
  given: Readonly<Record<string, unknown>> = {},
): { options: Map<string, unknown>; problems: string[] } {
  const byId = new Map(extensions.map((extension) => [extension.id, extension]));
  const problems = Object.entries(given).flatMap(([extensionId, value]) => {
    const problem = givenProblem(byId.get(extensionId), extensionId, value);
    return problem === undefined ? [] : [problem];
  });
  const options = new Map<string, unknown>();
  for (const extension of extensions) {
    if (extension.options === undefined) {
      continue;
    }
    const value = merged(extension.options.defaults, given[extension.id]);
    options.set(extension.id, value);
    problems.push(...optionProblems(extension, value));
  }
  return { options, problems };
}
