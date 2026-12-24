import { DEFAULT_EXTENSIONS } from "#core/extensions";
import type { HttpResponse, ProbeSpec } from "#core/http";
import { fakeRequest } from "#fakes/caido";
import { fakePage, fakeTransport, scanWith } from "#fakes/scan";
import { generateReport } from "#analysis/reporting";

// Servers that use a Referer only when it is a URL, as every browser's is.

const HOME = "https://shop.example/home";

async function scanned(render: (referer: string) => HttpResponse) {
  const response = render(HOME);
  const sent: string[] = [];
  const result = await scanWith(DEFAULT_EXTENSIONS, {
    request: fakeRequest({ url: "https://shop.example/page", headers: { Referer: [HOME] } }),
    response,
    transport: fakeTransport((spec: ProbeSpec) => {
      const referer = spec.getHeader("Referer")?.[0] ?? "";
      sent.push(referer);
      return render(referer);
    }),
    shouldIncludeUnconfirmed: false,
  });
  const reflections = result.status === "complete" ? result.reflections : [];
  const found = reflections.find(({ name }) => name === "header:Referer");
  const report = found ? generateReport(found, response.getBody()?.toText() ?? "") : "";
  return { found, sent, report };
}

function scriptOf(referer: string, isTaken: boolean): HttpResponse {
  return fakePage(isTaken ? `<script>var from = '${referer}';</script>` : "<p>Welcome</p>");
}

describe("a Referer echoed only when it is a URL", () => {
  test("is confirmed from a URL on another site", async () => {
    const { found, report } = await scanned((referer) =>
      scriptOf(referer, /^https?:\/\//.test(referer)),
    );
    expect(found).toMatchObject({ confirmed: true, severity: "critical" });
    expect(report).toContain("Test: `https://evil.com/'-alert(1)-'`");
    expect(report).toContain("only when it is a URL");
  });

  test("controls the host of a link it is written in", async () => {
    const { found, report } = await scanned((referer) =>
      fakePage(/^https?:\/\//.test(referer) ? `<a href="${referer}">Back</a>` : "<p>Welcome</p>"),
    );
    expect(found).toMatchObject({ context: "URL Host Control (link)", severity: "medium" });
    expect(report).toContain("Test: `https://evil.com/`");
  });

  test("is not reported when only the site's own pages are echoed", async () => {
    const { found, sent } = await scanned((referer) =>
      scriptOf(referer, referer.startsWith("https://shop.example/")),
    );
    expect(found).toBeUndefined();
    expect(sent.some((referer) => /^https:\/\/\w+\.invalid\//.test(referer))).toBe(true);
  });
});
