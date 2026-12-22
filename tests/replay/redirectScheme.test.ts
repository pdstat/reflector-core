import { generateReport } from "#analysis/reporting";
import { runFixture, required } from "./replayHarness.js";
import schemeFixture from "./redirect-scheme.fixture.js";

describe("a value that is the scheme of a redirect", () => {
  test("raw : and / let it name another host: the payload does", async () => {
    const { header } = await runFixture(schemeFixture);
    const found = required(header.find((param) => param.name === "q"));
    const report = generateReport(found);
    expect(found.redirectPosition).toBe("scheme");
    expect(report).toContain("Open redirect — the value starts the URL");
    expect(report).toContain("Test: `https://evil.com/`");
  });

  test("without them it only picks a scheme: no payload", async () => {
    const { header } = await runFixture({
      ...schemeFixture,
      request: { ...schemeFixture.request, host: "scheme-only.example" },
    });
    const found = required(header.find((param) => param.name === "q"));
    const report = generateReport({ ...found, aggressive: ["?", "#"] });
    expect(report).toContain("Scheme injection");
    expect(report).not.toContain("Test:");
  });
});
