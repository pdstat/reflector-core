import { runVariant, strip } from "./variantOf.js";
import attrFixture from "./attr-name-partial.fixture.js";

describe("a value in an attribute or tag name", () => {
  test("a handler in an attribute name takes the focus by itself", async () => {
    const { found, report } = await runVariant(attrFixture, { name: "name-space" });
    expect(found.context).toBe("Attribute Name (partial)");
    expect(found.severity).toBe("high");
    expect(report).toContain("Test: `x tabindex=1 autofocus onfocus=alert(1) x`");
  });

  test("with / as the only separator, each value is quoted to end there", async () => {
    const { report } = await runVariant(attrFixture, {
      name: "name-slash",
      escape: strip(/[\s"]/g),
    });
    expect(report).toContain("Test: `x/tabindex='1'/autofocus/onfocus='alert(1)'/x`");
  });

  test.each([
    ["tag-space", /[<>]/g, "img src=x onerror=alert(1) x"],
    ["tag-slash", /\s/g, "svg/onload=alert(1)"],
  ])("%s: a tag name gets an element that runs", async (name, stripped, payload) => {
    const { report } = await runVariant(attrFixture, {
      name,
      template: `<html><body><__REFLECT__ class="a">hi</__REFLECT__></body></html>`,
      escape: strip(stripped),
    });
    expect(report).toContain(`Test: \`${payload}\``);
  });
});
