import type { Codec } from "#core/codec";
import { DEFAULT_EXTENSIONS } from "#core/extensions";
import { DEFAULT_ENGINE_OPTIONS, type EngineOptions } from "#core/options";
import { createEngineState, type EngineState } from "#core/state";
import type { LimitSettings } from "#net/probeLimiter";

// The options and state fakeScanSdk scans with, in place of the plugin's stores. Vitest
// loads this module afresh per test file, so each file starts from the defaults.

const DEFAULT_LIMITS: LimitSettings = { concurrency: 2, rps: 5 };

let options: EngineOptions = { ...DEFAULT_ENGINE_OPTIONS };
let limits: LimitSettings = { ...DEFAULT_LIMITS };
let state = createEngineState(() => limits);

const CODECS: readonly Codec[] = DEFAULT_EXTENSIONS;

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
