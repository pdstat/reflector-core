import type { Codec } from "#core/codec";
import { codecsOf, DEFAULT_EXTENSIONS, inputSourcesOf } from "#core/extensions";
import { sourceDeclaring, type InputSource, type ValueForm } from "#core/inputSource";
import { DEFAULT_ENGINE_OPTIONS, type EngineOptions } from "#core/options";
import { createEngineState, type EngineState } from "#core/state";
import type { LimitSettings } from "#net/probeLimiter";

// The options and state fakeScanSdk scans with, in place of the plugin's stores. Vitest
// loads this module afresh per test file, so each file starts from the defaults.

const DEFAULT_LIMITS: LimitSettings = { concurrency: 2, rps: 5 };

let options: EngineOptions = { ...DEFAULT_ENGINE_OPTIONS };
let limits: LimitSettings = { ...DEFAULT_LIMITS };
let state = createEngineState(() => limits);

const CODECS = codecsOf(DEFAULT_EXTENSIONS);
const INPUT_SOURCES: readonly InputSource[] = inputSourcesOf(DEFAULT_EXTENSIONS);
let leftOut: ReadonlySet<string> = new Set();
// The params the engine's checks add, which no input source declares.
const CHECK_FORMS: Readonly<Record<string, ValueForm>> = { ParamName: "plus", RawUrl: "verbatim" };

/** The form the engine gives a param of `source`, as a hand-built param needs it. */
export function formOf(source: string): ValueForm {
  const form = sourceDeclaring(INPUT_SOURCES, source)?.sources[source] ?? CHECK_FORMS[source];
  if (form === undefined) {
    throw new Error(`No built-in source "${source}"`);
  }
  return form;
}

/** The built-in codec `id`, as the engine passes it around. */
export function codec(codecId: string): Codec {
  const found = CODECS.find((each) => each.id === codecId);
  if (found === undefined) {
    throw new Error(`No built-in codec "${codecId}"`);
  }
  return found;
}

export const testEngine = {
  /** The built-in codecs, as createEngine passes DEFAULT_EXTENSIONS to a scan. */
  codecs: CODECS,
  /** The input sources in force: the built-in ones but those left out. */
  get inputSources(): readonly InputSource[] {
    return INPUT_SOURCES.filter((inputSource) => !leftOut.has(inputSource.id));
  },
  /** The ids of the extensions in force: DEFAULT_EXTENSIONS but those left out. */
  get extensionIds(): ReadonlySet<string> {
    const kept = DEFAULT_EXTENSIONS.filter((extension) => !leftOut.has(extension.id));
    return new Set(kept.map((extension) => extension.id));
  },
  /** Scans from now on without the built-in extensions of these ids. */
  leaveOut(...ids: string[]): void {
    leftOut = new Set(ids);
  },
  /** The options in force, read live by fakeScanSdk. */
  get options(): EngineOptions {
    return options;
  },
  setOptions(changes: Partial<EngineOptions>): void {
    options = { ...options, ...changes };
  },
  setLimits(changes: Partial<LimitSettings>): void {
    limits = { ...limits, ...changes };
  },
  get state(): EngineState {
    return state;
  },
  /** A state that remembers nothing; the options and limits stay as set. */
  resetState(): void {
    state = createEngineState(() => limits);
  },
};
