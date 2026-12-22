import { checkBodyReflections } from "#analysis/bodyReflection/bodyReflection";
import { buildReplaySdk, replayExchange, required } from "./replayHarness.js";
import chanceFixture from "./short-value-chance.fixture.js";

test("an unconfirmed reflection counts the param's own copies, not chance matches", async () => {
  const sdk = buildReplaySdk(chanceFixture);
  const body = await checkBodyReflections(replayExchange(chanceFixture), sdk, true);
  const found = required(body.find((param) => param.name === "name"));
  expect(found.confirmed).toBe(false);
  expect(found.matches).toHaveLength(5);
  expect(found.reflectionCount).toBe(1);
});
