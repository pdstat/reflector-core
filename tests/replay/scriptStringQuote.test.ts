import { runVariant } from "./variantOf.js";
import chanceFixture from "./js-chance-quote.fixture.js";

describe("a value that also stands by chance in a string with another quote", () => {
  test("is labelled with the quote around the param's own copy", async () => {
    const { found } = await runVariant(chanceFixture, {
      name: "chance-encoded",
      escape: { custom: encodeURIComponent },
    });
    expect(found.context).toBe('Script String (")');
    expect(found.severity).toBe("low");
  });

  test("and that quote, raw, is the breakout", async () => {
    const { found, report } = await runVariant(chanceFixture, {
      name: "chance-raw",
      template: `<script>var a='display:none';var h="__REFLECT__";</script>`,
      escape: { custom: (value) => value.replace(/[<\\]/g, "") },
    });
    expect(found.context).toBe('Script String (")');
    expect(found.severity).toBe("critical");
    expect(report).toContain('Test: `"-alert(1)-"`');
  });
});
