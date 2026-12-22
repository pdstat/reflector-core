import { runVariant, strip } from "./variantOf.js";
import metaFixture from "./meta-refresh.fixture.js";

describe("a breakout from a quoted attribute", () => {
  test("from a <meta> refresh, a new tag runs where a focus handler cannot", async () => {
    const { found, report } = await runVariant(metaFixture, { name: "meta-raw" });
    expect(found.severity).toBe("high");
    expect(report).toContain(
      'Test: `" tabindex=1 autofocus onfocus=alert(1)><svg/onload=alert(1)>`',
    );
  });

  test("with no < the handler goes on the element itself", async () => {
    const { report } = await runVariant(metaFixture, {
      name: "input-no-lt",
      template: `<html><body><input value="__REFLECT__"></body></html>`,
      escape: strip(/</g),
    });
    expect(report).toContain('Test: `" tabindex=1 autofocus onfocus=alert(1) x="`');
  });
});
