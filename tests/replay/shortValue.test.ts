import { generateReport } from "#analysis/reporting";
import { checkBodyReflections } from "#analysis/bodyReflection/bodyReflection";
import { fakeResponse, fakeScanSdk } from "#fakes/caido";
import { replayExchange, runFixture, type ReplayFixture, required } from "./replayHarness.js";

// A value of 2 chars or fewer is swapped for a random one before it is probed (a "2" matches
// too much of any page). The body searched for it must then be the response to that swap.

// A matcher is typed any; held as unknown it goes into toMatchObject without an unsafe assignment.
const URL_ATTRIBUTE_CONTEXT: unknown = expect.stringMatching(/URL Attribute/);

function canonicalPage(value: string): ReplayFixture {
  function page(input: string) {
    return (
      `<html><head><link rel="canonical" href="https://news.example/list?page=${input}"></head>` +
      `<body><p>Page 2 of 12</p><a href="?page=3">next</a></body></html>`
    );
  }
  return {
    name: `short-value-${value}`,
    request: { query: `page=${value}`, host: `short-${value}.example`, path: "/list" },
    baseline: { code: 200, headers: { "Content-Type": "text/html" }, body: page(value) },
    reflection: { source: "URL", param: "page", bodyTemplate: page("__REFLECT__") },
  };
}

describe("a short value", () => {
  test.each(["2", "12"])("page=%s in a quoted href is found and confirmed", async (value) => {
    const { body } = await runFixture(canonicalPage(value));
    expect(body.find((param) => param.name === "page")).toMatchObject({
      confirmed: true,
      severity: "high",
      context: URL_ATTRIBUTE_CONTEXT,
    });
  });

  test("a one-char value in HTML text is found", async () => {
    const fixture: ReplayFixture = {
      name: "short-value-text",
      request: { query: "q=a", host: "short-text.example", path: "/search" },
      baseline: {
        code: 200,
        headers: { "Content-Type": "text/html" },
        body: "<p>Results for a</p>",
      },
      reflection: { source: "URL", param: "q", bodyTemplate: "<p>Results for __REFLECT__</p>" },
    };
    const { body } = await runFixture(fixture);
    expect(body.find((param) => param.name === "q")).toMatchObject({
      confirmed: true,
      severity: "high",
    });
  });

  // Its matches index the response to the random value: in the page reported they point at
  // whatever text happens to stand there.
  test("the report quotes the response that carries the random value, not the page", async () => {
    const fixture = canonicalPage("7");
    const { body } = await runFixture(fixture);
    const found = required(body.find((param) => param.name === "page"));
    const report = generateReport(found, fixture.baseline.body ?? "");
    expect(found.evidence).toContain(`page=${String(found.value)} got a 200`);
    expect(found.evidence).toContain(`list?page=${String(found.value)}"`);
    expect(report).toContain("**Probe response:**");
    expect(report).not.toContain("**Snippets:**");
  });

  test.each([
    [
      "after",
      "**Probe response:**",
      (term: string, sort: string) => `<i>${sort}</i><p>${term}</p>`,
    ],
    ["before", "**Snippets:**", (term: string, sort: string) => `<p>${term}</p><i>${sort}</i>`],
  ])("a longer value %s it is quoted where it stands", async (where, section, page) => {
    const host = `short-${where}.example`;
    const reported = page("refval123", "1");
    const { request, response } = replayExchange({
      name: host,
      request: { query: "q=refval123&s=1", host, path: "/search" },
      baseline: { code: 200, headers: { "Content-Type": "text/html" }, body: reported },
      reflection: { source: "URL", param: "q" },
    });
    const sdk = fakeScanSdk((spec) => {
      const sent = new URLSearchParams(spec.getQuery());
      const body = page(sent.get("q") ?? "", sent.get("s") ?? "");
      return Promise.resolve({
        request,
        response: fakeResponse({ code: 200, body, headers: { "Content-Type": ["text/html"] } }),
      });
    });
    const found = await checkBodyReflections({ request, response }, sdk);
    const report = generateReport(required(found.find((param) => param.name === "q")), reported);
    expect(report).toContain(section);
    expect(report).toContain("<p>refval123</p>");
  });
});
