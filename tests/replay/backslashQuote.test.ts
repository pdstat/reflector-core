import { runVariant } from "./variantOf.js";
import escapedFixture from "./js-dquote-escaped.fixture.js";
import type { EscapeSpec } from "./replayHarness.js";

const ESCAPED_QUOTE = String.raw`\"`;

function escaping(sequences: Record<string, string>): EscapeSpec {
  return { map: { '"': "backslash" }, sequences };
}

describe("a JS string whose quote is escaped but whose backslash is not", () => {
  test("with no / a line break and --> take in the page's own quote", async () => {
    const { found, report } = await runVariant(escapedFixture, {
      name: "backslash-line",
      escape: escapedFixture.reflection.escape ?? {},
    });
    expect(found.severity).toBe("critical");
    expect(found.variants?.['"']).toEqual([
      { form: ESCAPED_QUOTE, via: "backslash-quote", layer: "server" },
    ]);
    expect(report).toContain("the server escapes the quote but not the backslash");
    expect(report).toContain(`Test: \`${ESCAPED_QUOTE};alert(1)%0A-->\``);
  });

  test("with a raw / a // comment does", async () => {
    const { report } = await runVariant(escapedFixture, {
      name: "backslash-slash",
      escape: escaping({ "<": "\\x3c" }),
    });
    expect(report).toContain(`Test: \`${ESCAPED_QUOTE};alert(1)//\``);
  });

  test("with neither there is no payload to offer", async () => {
    const { found, report } = await runVariant(escapedFixture, {
      name: "backslash-neither",
      escape: escaping({ "<": "\\x3c", "/": "\\x2f", "\n": " " }),
    });
    expect(found.severity).toBe("critical");
    expect(report).not.toContain("Test:");
  });
});
