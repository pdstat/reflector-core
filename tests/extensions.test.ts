import type { Codec } from "#core/codec";
import { createEngine } from "#core/engine";
import { DEFAULT_EXTENSIONS, extensionProblems, type Extension } from "#core/extensions";
import { standardHooks } from "#core/hooks";
import { DEFAULT_ENGINE_OPTIONS } from "#core/options";
import { createEngineState } from "#core/state";
import { CAIDO_CAPABILITIES } from "#core/transport";
import { fakeExchange, fakeResponse } from "#fakes/caido";

function codecWithId(codecId: string): Codec {
  return { kind: "codec", id: codecId, label: codecId, decode: ({ value }) => value };
}

function engineWith(extensions: readonly Extension[]) {
  return createEngine({
    options: DEFAULT_ENGINE_OPTIONS,
    transport: {
      capabilities: CAIDO_CAPABILITIES,
      send: () => Promise.resolve(fakeExchange(fakeResponse())),
    },
    hooks: standardHooks(() => undefined),
    state: createEngineState(() => ({ concurrency: 1, rps: 0 })),
    extensions,
  });
}

describe("extensionProblems", () => {
  test("the defaults and a contributed codec have none", () => {
    expect(extensionProblems([...DEFAULT_EXTENSIONS, codecWithId("acme/rot13")])).toEqual([]);
  });

  test("an empty list has none", () => {
    expect(extensionProblems([])).toEqual([]);
  });

  test.each([
    ["a plain id that is not built in", "rot13", /not one of the engine's own/],
    ["an owner with a capital", "Acme/rot13", /not an extension id/],
    ["two slashes", "acme/x/rot13", /not an extension id/],
    ["an empty name", "acme/", /not an extension id/],
    ["an empty id", "", /not an extension id/],
  ])("%s is rejected", (_name, codecId, message) => {
    expect(extensionProblems([codecWithId(codecId)])).toEqual([expect.stringMatching(message)]);
  });

  test("a repeated id is reported", () => {
    const [plus] = DEFAULT_EXTENSIONS;
    const extensions = [...DEFAULT_EXTENSIONS, codecWithId(plus?.id ?? "")];
    expect(extensionProblems(extensions)).toEqual([`"plus" is registered twice`]);
  });
});

describe("createEngine", () => {
  test("accepts the defaults", () => {
    expect(() => engineWith(DEFAULT_EXTENSIONS)).not.toThrow();
  });

  test("throws once, listing every problem", () => {
    expect(() => engineWith([codecWithId("rot13"), codecWithId("Bad/id")])).toThrow(
      /Cannot create the engine:\n- "rot13".*\n- "Bad\/id"/,
    );
  });
});
