import { runFixture, type ReplayFixture } from "./replayHarness.js";
import attachmentFixture from "./content-disposition.fixture.js";

// The fixture with other headers, on a host of its own.
function served(name: string, headers: Record<string, string>): ReplayFixture {
  return {
    ...attachmentFixture,
    name,
    request: { ...attachmentFixture.request, host: `${name}.example` },
    baseline: {
      ...attachmentFixture.baseline,
      headers: { "Content-Type": "text/html; charset=utf-8", ...headers },
    },
    reflection: {
      source: "URL",
      param: "q",
      bodyTemplate: "File content for __REFLECT__",
      escape: {},
    },
  };
}

async function severities(fixture: ReplayFixture): Promise<string[]> {
  const { body } = await runFixture(fixture);
  return body.map(({ severity }) => severity);
}

describe("markup in a response the browser downloads", () => {
  test("is not rated as XSS, and the filename control is still found", async () => {
    const { body, header } = await runFixture(attachmentFixture);
    expect(body.filter(({ severity }) => severity !== "low" && severity !== "info")).toEqual([]);
    expect(header.map(({ context }) => context)).toContain(
      "Content-Disposition Control (filename)",
    );
  });

  test("inline, or with no disposition, it is rendered: high", async () => {
    expect(await severities(served("inline", { "Content-Disposition": "inline" }))).toEqual([
      "high",
    ]);
    expect(await severities(served("no-disposition", {}))).toEqual(["high"]);
  });

  test("a param that sets the disposition type can have it rendered: high", async () => {
    const fixture = served("type-control", { "Content-Disposition": "attachment" });
    const request = { ...fixture.request, query: "q=REFLECTED&how=attachment" };
    expect(await severities({ ...fixture, request })).toEqual(["high"]);
  });

  test("a script response runs from a script tag all the same: critical", async () => {
    const fixture = served("script", {
      "Content-Disposition": "attachment",
      "Content-Type": "application/javascript",
    });
    const script = `var name = "__REFLECT__";`;
    expect(
      await severities({
        ...fixture,
        baseline: { ...fixture.baseline, body: script.replace("__REFLECT__", "REFLECTED") },
        reflection: { ...fixture.reflection, bodyTemplate: script },
      }),
    ).toEqual(["critical"]);
  });
});
