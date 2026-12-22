import { runVariant, strip } from "./variantOf.js";
import cssUrlFixture from "./css-url.fixture.js";

describe("a value in a url() of a style attribute", () => {
  test("the enclosing quote raw ends the attribute: high", async () => {
    const { found } = await runVariant(cssUrlFixture, { name: "url-raw" });
    expect(found.context).toBe('Style Attribute (")');
    expect(found.severity).toBe("high");
    expect(found.aggressive).toContain('"');
  });

  test("without the enclosing quote it stays in the CSS: medium", async () => {
    const { found } = await runVariant(cssUrlFixture, {
      name: "url-no-quote",
      escape: strip(/["<>]/g),
    });
    expect(found.context).toBe("CSS url()");
    expect(found.severity).toBe("medium");
  });

  test("the enclosing quote encoded only ends a CSS string: medium", async () => {
    const template = `<div style="background: url(&quot;__REFLECT__&quot;)">x</div>`;
    const { found } = await runVariant(cssUrlFixture, {
      name: "url-entity",
      template,
      escape: { map: { '"': "htmlentity", "<": "htmlentity", ">": "htmlentity" } },
    });
    expect(found.context).toBe("CSS url()");
    expect(found.severity).toBe("medium");
  });

  test.each([
    ["space", /['"<>]/g],
    ["gt", /['" ]/g],
  ])("unquoted, a raw %s ends the attribute: high", async (what, stripped) => {
    const template = `<div style=background:url(__REFLECT__)>x</div>`;
    const { found } = await runVariant(cssUrlFixture, {
      name: `url-${what}`,
      template,
      escape: strip(stripped),
    });
    expect(found.context).toBe("Style Attribute (unquoted)");
    expect(found.severity).toBe("high");
  });
});
