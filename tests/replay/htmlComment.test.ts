import { generateReport } from "#analysis/reporting";
import { runVariant } from "./variantOf.js";
import commentFixture from "./html-comment.fixture.js";

describe("a value in an HTML comment", () => {
  test("raw - > and < close it: high, with a payload that does so", async () => {
    const { found, report } = await runVariant(commentFixture, { name: "comment-raw" });
    expect(found.context).toBe("HTML Comment");
    expect(found.severity).toBe("high");
    expect(report).toContain("HTML comment escape via `-->` + tag injection");
    expect(report).toContain("Test: `--><img src=x onerror=alert(1)>`");
  });

  test("the payload also ends a comment the page never closes", async () => {
    const { report } = await runVariant(commentFixture, {
      name: "comment-unclosed",
      template: "<html><body><p>Saved</p><!-- debug: <__REFLECT__> saved by worker 3",
    });
    expect(report).toContain("Test: `--><img src=x onerror=alert(1)>`");
  });

  test("with no - the comment holds: no payload", async () => {
    const { found } = await runVariant(commentFixture, { name: "comment-no-dash" });
    const report = generateReport({ ...found, aggressive: ["<", ">"] });
    expect(report).toContain("HTML comment reflection");
    expect(report).not.toContain("Test:");
  });
});
