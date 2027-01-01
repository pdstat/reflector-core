import { DEFAULT_EXTENSIONS } from "#core/extensions";
import type { ProbeSpec } from "#core/http";
import { fakeRequest, fakeResponse } from "#fakes/caido";
import { fakeTransport, scanWith } from "#fakes/scan";

type Page = (value: string) => string;

// Scans a page that reflects `q`, and counts the probes sent.
async function scanned(host: string, page: Page, type = "text/html") {
  const query = "q=hello1234";
  let probes = 0;
  function respond(sent: string) {
    return fakeResponse({
      code: 200,
      body: page(new URLSearchParams(sent).get("q") ?? ""),
      headers: { "Content-Type": type },
    });
  }
  const { reflections } = await scanWith(DEFAULT_EXTENSIONS, {
    request: fakeRequest({ url: `https://${host}.example.com/page?${query}` }),
    response: respond(query),
    transport: fakeTransport((spec: ProbeSpec) => {
      probes += 1;
      return respond(spec.getQuery());
    }),
  });
  return { found: reflections.find(({ name }) => name === "q"), probes };
}

function paragraph(value: string): string {
  return `<html><body><p>${value}</p></body></html>`;
}

describe("the type a page is served as", () => {
  test.each(["*/*", "text/plain, text/html", "unknown/unknown", ";text/html", "text/html(x)"])(
    "%s: a browser renders the page",
    async (type) => {
      const { found } = await scanned("served", paragraph, type);
      expect(found).toMatchObject({ context: "html", severity: "high", confirmed: true });
    },
  );

  test.each(["text/html, text/plain", "foo/bar", "text/plain"])(
    "%s: a browser does not",
    async (type) => {
      expect((await scanned("served", paragraph, type)).found).toBeUndefined();
    },
  );

  test("*/*: text that is no page is not rendered", async () => {
    const { found } = await scanned("served", (value) => `Results: ${value}`, "*/*");
    expect(found).toBeUndefined();
  });
});

describe("the type of a script", () => {
  function typed(type: string): Page {
    return (value) => `<script type="${type}">var a="${value}"</script>`;
  }

  test.each([
    "text/jscript",
    "text/livescript",
    " Application/X-JavaScript ",
    "text/javascript1.2",
  ])("%s: a browser runs it", async (type) => {
    const { found } = await scanned("typed", typed(type));
    expect(found?.context).toMatch(/^Script String/);
    expect(found?.severity).toBe("critical");
  });

  test.each(["text/javascript1.6", "text/babel", "text/javascript; charset=utf-8"])(
    "%s: a browser does not",
    async (type) => {
      const { found } = await scanned("typed", typed(type));
      expect(found?.context).toMatch(/^Script Data Block/);
    },
  );
});

describe("the probes sent for a script string", () => {
  async function sent(use: string): Promise<number> {
    const { probes } = await scanned("counted", (value) => {
      const escaped = JSON.stringify(value).replace(/</g, "\\u003c");
      return `<script>var c={q:${escaped}};${use}</script>`;
    });
    return probes;
  }

  test("one that reaches no sink costs no sink probe", async () => {
    const inert = await sent("console.log(c.q)");
    expect(await sent("x.innerHTML=c.q")).toBe(inert + 1);
    expect(await sent("x.innerHTML=encodeURIComponent(c.q)")).toBe(inert);
  });
});
