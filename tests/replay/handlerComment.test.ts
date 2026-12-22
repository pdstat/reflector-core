import { runVariant, strip } from "./variantOf.js";
import commentFixture from "./handler-comment.fixture.js";

describe("a value in a // comment of an event handler", () => {
  test("a line break sent as one ends it", async () => {
    const { found, report } = await runVariant(commentFixture, {
      name: "handler-line-break",
      escape: commentFixture.reflection.escape ?? {},
    });
    expect(found.severity).toBe("critical");
    expect(report).toContain("a line break ends it. Test: `%0Aalert(1)//`");
  });

  test("where only a reference to one gets through, the payload sends that", async () => {
    const { found, report } = await runVariant(commentFixture, {
      name: "handler-reference",
      escape: strip(/[\n\r"'<>]/g),
    });
    const form = found.variants?.["\n"]?.[0]?.form ?? "";
    expect(form).toMatch(/^&/);
    expect(report).toContain(`Test: \`${form}alert(1)//\``);
  });
});
