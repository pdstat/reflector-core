import { runVariant, strip } from "./variantOf.js";
import literalFixture from "./js-template-literal.fixture.js";

function script(code: string): string {
  return `<html><body><script>${code}</script></body></html>`;
}

describe("a value inside a template literal's ${...}", () => {
  test("in a string there, the string's own quote ends it", async () => {
    const { found, report } = await runVariant(literalFixture, { name: "expression-string" });
    expect(found.context).toBe('Script String (")');
    expect(found.severity).toBe("critical");
    expect(report).toContain('Test: `"</script><svg onload=alert(1)>`');
  });

  test("a backtick does not end that string", async () => {
    const { found } = await runVariant(literalFixture, {
      name: "expression-string-sealed",
      escape: strip(/["\\</]/g),
    });
    expect(found.severity).not.toBe("critical");
  });

  test("after the expression it is in the template again", async () => {
    const { found } = await runVariant(literalFixture, {
      name: "expression-after",
      template: script('const msg = `Hello ${"a"} __REFLECT__`;'),
    });
    expect(found.context).toBe("JS Template Literal");
  });
});
