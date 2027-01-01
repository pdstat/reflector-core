import type { EngineHooks } from "#core/hooks";
import { tokenizeJs } from "#analysis/jsTokens";
import { Pacer } from "#utils/pacer";

/** Hooks on a clock that moves `msPerLook` each time it is read. */
function clockedHooks(msPerLook = 0) {
  const clock = { ms: 0, yields: 0 };
  const hooks: EngineHooks = {
    log: () => undefined,
    random: () => 0,
    now: () => {
      clock.ms += msPerLook;
      return clock.ms;
    },
    yieldToHost: () => {
      clock.yields++;
      return Promise.resolve();
    },
  };
  return { clock, hooks };
}

describe("Pacer", () => {
  test("yields only once a turn has run 50 ms, then counts from there", async () => {
    const { clock, hooks } = clockedHooks();
    const pacer = new Pacer(hooks);

    clock.ms = 49;
    await pacer.pause();
    expect(clock.yields).toBe(0);

    clock.ms = 50;
    await pacer.pause();
    expect(clock.yields).toBe(1);

    clock.ms = 99;
    await pacer.pause();
    expect(clock.yields).toBe(1);

    clock.ms = 100;
    await pacer.pause();
    expect(clock.yields).toBe(2);
  });
});

describe("tokenizeJs on a large script", () => {
  const script = `var a = "b"; // c\n`.repeat(2_000);

  test("takes several turns and gives the tokens one turn would", async () => {
    const slow = clockedHooks(30);
    const still = clockedHooks();

    const paced = await tokenizeJs(script, slow.hooks);

    expect(slow.clock.yields).toBeGreaterThan(5);
    expect(paced).toEqual(await tokenizeJs(script, still.hooks));
    expect(still.clock.yields).toBe(0);
  });
});
