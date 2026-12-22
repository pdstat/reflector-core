// The program scripts/check-quickjs.ts runs in QuickJS: a full scan of each fixture. Each call
// it makes is one turn of the host's event loop. The globals come first: modules use them.
import { runNextTimer } from "./quickjsGlobals.js";
import { createEngine, type ScanResult } from "#core/engine";
import { DEFAULT_EXTENSIONS } from "#core/extensions";
import { standardHooks } from "#core/hooks";
import { DEFAULT_ENGINE_OPTIONS } from "#core/options";
import { CAIDO_CAPABILITIES } from "#core/transport";
import { freshState } from "#fakes/scan";
import { LARGE_PAGES } from "./largePages.js";
import { buildReplaySdk, replayExchange, type ReplayFixture } from "./replayHarness.js";

interface Outcome {
  found: number;
  problem?: string;
}

function outcomeOf(result: ScanResult): Outcome {
  if (result.status === "aborted") {
    return { found: 0, problem: `the scan was aborted: ${result.reason}` };
  }
  const [error] = result.errors;
  const found = result.reflections.length;
  return error === undefined ? { found } : { found, problem: JSON.stringify(error) };
}

// Each response arrives on a turn of its own, as a network's would.
function scanFixture(fixture: ReplayFixture): Promise<ScanResult> {
  const server = buildReplaySdk(fixture);
  const engine = createEngine({
    options: { ...DEFAULT_ENGINE_OPTIONS, ...fixture.config },
    transport: {
      capabilities: CAIDO_CAPABILITIES,
      send: async (spec) => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        return server.requests.send(spec);
      },
    },
    hooks: standardHooks(() => undefined),
    state: freshState(),
    extensions: DEFAULT_EXTENSIONS,
  });
  return engine.scan(replayExchange(fixture), { shouldIncludeUnconfirmed: true });
}

let outcome: Outcome | undefined;

/** What the runner calls, as the global `replay`. */
export function installReplay(committed: readonly ReplayFixture[]): void {
  const fixtures = [...committed, ...LARGE_PAGES];
  const replay = {
    names: () => JSON.stringify(fixtures.map((fixture) => fixture.name)),
    start: (index: number) => {
      const fixture = fixtures[index];
      if (fixture === undefined) {
        throw new Error(`No fixture ${String(index)}`);
      }
      outcome = undefined;
      scanFixture(fixture).then(
        (result) => {
          outcome = outcomeOf(result);
        },
        (error: unknown) => {
          outcome = { found: 0, problem: String(error) };
        },
      );
    },
    turn: runNextTimer,
    outcome: () => JSON.stringify(outcome ?? null),
  };
  Object.assign(globalThis, { replay });
}
