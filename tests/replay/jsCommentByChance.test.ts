import { runVariant, strip } from "./variantOf.js";
import commentFixture from "./js-comment-by-chance.fixture.js";

describe("a value in a script response's comment that a template literal holds by chance", () => {
  test("is code once */ ends the comment, with a payload that does so", async () => {
    const { found, report } = await runVariant(commentFixture, { name: "js-comment-raw" });
    expect(found.context).toBe("Script");
    expect(found.aggressive).toContain("*/");
    expect(report).toContain("Block comment ended by `*/`");
    expect(report).toContain("Test: `*/;alert(1);/*`");
  });

  test("with no * the comment holds: no template literal breakout is claimed", async () => {
    const run = runVariant(commentFixture, { name: "js-comment-sealed", escape: strip(/\*/g) });
    await expect(run).rejects.toThrow("Expected a finding");
  });

  test("in the template literal itself, the label stays", async () => {
    const { found } = await runVariant(commentFixture, {
      name: "js-comment-template",
      template: "var t = `see __REFLECT__ for more`;",
    });
    expect(found.context).toBe("JS Template Literal");
  });
});
