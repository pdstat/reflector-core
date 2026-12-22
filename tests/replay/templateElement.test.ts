import { runFixture, type EscapeSpec, required } from "./replayHarness.js";
import { generateReport } from "#analysis/reporting";
import templateFixture from "./template-element.fixture.js";

async function finding(name: string, escape: EscapeSpec) {
  const { body } = await runFixture({
    ...templateFixture,
    name,
    request: { ...templateFixture.request, host: `${name}.example` },
    reflection: { ...templateFixture.reflection, escape },
  });
  return required(body.find((param) => param.name === "q"));
}

describe("a value inside a <template> element", () => {
  test("raw < and / close the template: high, with a payload that does so", async () => {
    const found = await finding("template-raw", {});
    expect(found.context).toBe("Template HTML");
    expect(found.severity).toBe("high");
    expect(generateReport(found)).toContain("Test: `</template><img src=x onerror=alert(1)>`");
  });

  test("without / the markup stays in the inert template: medium, no closing tag", async () => {
    const found = await finding("template-no-slash", {
      custom: (value) => value.replace(/\//g, ""),
    });
    expect(found.context).toBe("Template HTML");
    expect(found.severity).toBe("medium");
    const report = generateReport(found);
    expect(report).toContain("runs only if a script clones it");
    expect(report).toContain("Test: `<img src=x onerror=alert(1)>`");
  });
});
