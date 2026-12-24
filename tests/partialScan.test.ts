import type { ScanResult } from "#core/engine";
import { DEFAULT_EXTENSIONS } from "#core/extensions";
import type { HttpResponse, ProbeSpec } from "#core/http";
import type { EngineState } from "#core/state";
import { SEVERITY_ORDER } from "#core/types";
import { fakeRequest, fakeResponse } from "#fakes/caido";
import { fakePage, fakeTransport, freshState, scanWith } from "#fakes/scan";
import { buildStructuredDataBlock, generateReport } from "#analysis/reporting";

// Scans a rate limit cuts short: what the probes had proven by then is kept.

const HOST = "shop.example";
const BASELINE = "q=hello1234";

type Render = (value: string) => HttpResponse;

interface CutScan {
  result: ScanResult;
  sent: number;
}

async function scanned(render: Render, state: EngineState, answered = Infinity): Promise<CutScan> {
  let sent = 0;
  function respond(spec: ProbeSpec): HttpResponse {
    sent += 1;
    return sent > answered
      ? fakeResponse({ code: 429, body: "Slow down" })
      : render(new URLSearchParams(spec.getQuery()).get("q") ?? "");
  }
  const result = await scanWith(DEFAULT_EXTENSIONS, {
    request: fakeRequest({ url: `https://${HOST}/page?${BASELINE}` }),
    response: render("hello1234"),
    transport: fakeTransport(respond),
    state,
  });
  return { result, sent };
}

function escaped(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);
}

function withHeader(name: string, code: number, body = ""): Render {
  return (value) =>
    fakeResponse({
      code,
      body,
      headers: { "Content-Type": "text/html; charset=utf-8", [name]: value.replace(/\s/g, " ") },
    });
}

const PAGES: Record<string, Render> = {
  "markup in HTML": (value) => fakePage(`<p>${value}</p>`),
  "a script string": (value) => fakePage(`<script>var q='${value}';</script>`),
  "an escaped attribute": (value) => fakePage(`<i title="${escaped(value)}">x</i>`),
  "a link": (value) => fakePage(`<a href="${escaped(value)}">x</a>`),
  "a redirect": withHeader("Location", 302),
  "a redirect that strips a leading slash": (value) =>
    withHeader("Location", 302)(`/${value.replace(/^[/\\]+/, "")}`),
  "a sealed script string": (value) =>
    fakePage(`<script>var q=${JSON.stringify(value).replace(/<\//g, "<\\/")};</script>`),
  "a response header": withHeader("X-Echo", 200, "<p>x</p>"),
};

function summaryOf({ result }: CutScan) {
  return result.reflections.map(({ name, context, severity }) => ({ name, context, severity }));
}

describe.each(Object.entries(PAGES))("a rate limit while probing %s", (_name, render) => {
  test("at any probe leaves only proven findings, and the next scan starts afresh", async () => {
    const whole = await scanned(render, freshState());
    expect(whole.result.status).toBe("complete");
    const ranks = whole.result.reflections.map(({ severity }) => SEVERITY_ORDER[severity]);
    const strongest = Math.min(...ranks, SEVERITY_ORDER.info);
    for (let answered = 0; answered < whole.sent; answered += 1) {
      const state = freshState();
      const cut = await scanned(render, state, answered);
      expect(cut.result).toMatchObject({ status: "aborted", errors: [] });
      for (const reflection of cut.result.reflections) {
        expect(reflection).toMatchObject({
          confirmed: true,
          incomplete: `${HOST} answered HTTP 429`,
        });
        expect(SEVERITY_ORDER[reflection.severity]).toBeGreaterThanOrEqual(strongest);
      }
      state.limiter.resetHost(HOST);
      const again = await scanned(render, state);
      expect(again.result.status).toBe("complete");
      expect(summaryOf(again)).toEqual(summaryOf(whole));
    }
  });
});

describe("a finding of a scan cut short", () => {
  async function cutAfter(render: Render, answered: number) {
    const { result } = await scanned(render, freshState(), answered);
    const [found] = result.reflections;
    if (!found) {
      throw new Error("Expected a finding");
    }
    return found;
  }

  test("says so in the report and in REFLECTOR_DATA", async () => {
    const found = await cutAfter((value) => fakePage(`<p>${value}</p>`), 6);
    expect(found).toMatchObject({ context: "html", severity: "high" });
    expect(generateReport(found, "<p>hello1234</p>")).toContain(
      `Scan incomplete: ${HOST} answered HTTP 429.`,
    );
    expect(buildStructuredDataBlock([found])).toContain('"incomplete":true');
  });

  test("a complete scan's findings carry no mark", async () => {
    const { result } = await scanned((value) => fakePage(`<p>${value}</p>`), freshState());
    expect(result.reflections.every(({ incomplete }) => incomplete === undefined)).toBe(true);
    expect(buildStructuredDataBlock(result.reflections)).not.toContain("incomplete");
  });
});
