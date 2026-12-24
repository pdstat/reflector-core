import { DEFAULT_EXTENSIONS } from "#core/extensions";
import type { HttpResponse, ProbeSpec } from "#core/http";
import { fakeRequest, fakeResponse } from "#fakes/caido";
import { fakePage, fakeTransport, scanWith } from "#fakes/scan";
import { generateReport } from "#analysis/reporting";

// Pages that hold the param's value where the param never reaches, or still percent-encoded.

type Render = (query: string) => HttpResponse;

function valueOf(query: string, name: string): string {
  return new URLSearchParams(query).get(name) ?? "";
}

function escaped(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);
}

async function scanned(query: string, render: Render, name = "q") {
  const response = render(query);
  const result = await scanWith(DEFAULT_EXTENSIONS, {
    request: fakeRequest({ url: `https://shop.example/page?${query}` }),
    response,
    transport: fakeTransport((spec: ProbeSpec) => render(spec.getQuery())),
    shouldIncludeUnconfirmed: true,
  });
  const reflections = result.status === "complete" ? result.reflections : [];
  const found = reflections.find((reflected) => reflected.name === name);
  if (!found) {
    throw new Error("Expected a finding");
  }
  return { found, report: generateReport(found, response.getBody()?.toText() ?? "") };
}

describe("a value the page also holds by chance", () => {
  test("in a template literal: labelled and rated by its own attribute", async () => {
    const { found, report } = await scanned("q=100", (query) =>
      fakePage(`<script>a=\`x100y\`;</script><i data-page="${escaped(valueOf(query, "q"))}"></i>`),
    );
    expect(found.context).toBe('Tag Attribute (") Value');
    expect(found.severity).toBe("info");
    expect(report).not.toContain("Template Literal");
  });

  test("in a link: an unconfirmed finding is labelled by its own attribute", async () => {
    const { found } = await scanned("q=intern", (query) =>
      fakePage(`<input value="${escaped(valueOf(query, "q"))}"><a href="/growth-intern/">x</a>`),
    );
    expect(found.context).toBe('Tag Attribute (") Value');
  });

  test("in the template literal itself: the label stays", async () => {
    const { found } = await scanned("q=100", (query) =>
      fakePage(`<script>a=\`${valueOf(query, "q")}\`;</script><i class="w100"></i>`),
    );
    expect(found).toMatchObject({ context: "JS Template Literal", severity: "critical" });
  });

  test("two params with one value: each has its own context, and no other", async () => {
    function render(query: string): HttpResponse {
      const [name, theme] = [valueOf(query, "name"), valueOf(query, "theme")];
      return fakePage(`<div data-name="${name}"></div><i style="color: ${theme}">x</i>`);
    }
    const { found } = await scanned("name=sameval9&theme=sameval9", render, "name");
    expect(found).toMatchObject({ context: 'Tag Attribute (") Value', severity: "high" });
    expect(found.otherContexts).toBeUndefined();
    const other = await scanned("name=sameval9&theme=sameval9", render, "theme");
    expect(other.found.context).toBe('Style Attribute (")');
  });

  test("counted by its marker when the probe chars change the status", async () => {
    const { report } = await scanned("q=imagery", (query) => {
      const value = valueOf(query, "q");
      const body = `<i class="imagery">imagery</i><a title="${escaped(value)}">x</a>`;
      const headers = { "Content-Type": "text/html" };
      return fakeResponse({ code: /["'<]/.test(value) ? 400 : 200, headers, body });
    });
    expect(report).toContain("**Unconfirmed** · 1 reflection\n");
  });

  test("in an XML document: the label is one of XML's own", async () => {
    const { found } = await scanned("q=imagery", (query) =>
      fakeResponse({
        body: `<?xml version="1.0"?><r><a>imagery</a><b k="${escaped(valueOf(query, "q"))}"/></r>`,
        headers: { "Content-Type": "application/xml" },
      }),
    );
    expect(found.context).toBe('XML Attribute (")');
  });

  test("behind a filter that refuses every special char: labelled around a plain marker", async () => {
    const { found, report } = await scanned("q=intern", (query) => {
      const value = valueOf(query, "q");
      if (/[^a-z0-9]/i.test(value)) {
        return fakeResponse({ code: 403, body: "<title>Denied</title>" });
      }
      const link = '<a href="/growth-intern/">x</a>';
      return fakePage(`${link}<script type="application/json">{"q":"${value}"}</script>`);
    });
    expect(found).toMatchObject({ context: "JSON Script Block (string)", confirmed: false });
    expect(report).toContain("1 reflection\n");
  });
});

describe("JSON in a script inside a <template>", () => {
  function render(text: string): HttpResponse {
    const json = `<script type="application/json">{"q":"${text}"}</script>`;
    return fakePage(`<x-app><template shadowrootmode="open">${json}</template></x-app>`);
  }

  test("is labelled by the script, not the template", async () => {
    const { found } = await scanned("q=rfxval142", (query) =>
      render(JSON.stringify(valueOf(query, "q")).slice(1, -1).replace(/</g, "\\u003c")),
    );
    expect(found).toMatchObject({ context: "JSON Script Block (string)", severity: "info" });
  });

  test("is critical when </script> gets through: a shadow root's markup runs", async () => {
    const { found } = await scanned("q=rfxval142", (query) =>
      render(JSON.stringify(valueOf(query, "q")).slice(1, -1)),
    );
    expect(found).toMatchObject({ context: "JSON Script Block (string)", severity: "critical" });
  });
});

describe("a redirect body with no content type", () => {
  async function untyped(write: (value: string) => string) {
    function render(query: string): HttpResponse {
      const value = write(valueOf(query, "q"));
      return fakeResponse({ code: 308, headers: { Location: "/new" }, body: `/new?q=${value}` });
    }
    const result = await scanWith(DEFAULT_EXTENSIONS, {
      request: fakeRequest({ url: "https://shop.example/old?q=google1" }),
      response: render("q=google1"),
      transport: fakeTransport((spec: ProbeSpec) => render(spec.getQuery())),
      shouldIncludeUnconfirmed: true,
    });
    return result.status === "complete" ? result.reflections : [];
  }

  test("is no HTML reflection when nothing gets through", async () => {
    expect(await untyped(encodeURIComponent)).toEqual([]);
  });

  test("is still noted when markup gets through", async () => {
    expect(await untyped((value) => value)).toMatchObject([{ confirmed: false, severity: "info" }]);
  });
});

describe("a value echoed still percent-encoded", () => {
  test("in a script string that feeds location: labelled as when sent plain", async () => {
    function render(query: string): HttpResponse {
      return fakePage(`<script>location='/login?${query.replace(/['"<>\\]/g, "")}';</script>`);
    }
    const encoded = await scanned("q=%2Fstudent%3Fa", render);
    const plain = await scanned("q=studentpage", render);
    expect(plain.found.context).toBe("Script String into URL Sink (location)");
    expect(encoded.found.context).toBe(plain.found.context);
  });

  test("in a JSON string: a JSON string, not structure", async () => {
    const { found } = await scanned("q=%2Fstudent", (query) =>
      fakeResponse({
        body: JSON.stringify({ next: `/x?${query}` }),
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(found.context).toBe("JSON String");
  });

  test("in a link, and decoded in a script string: the string is still the label", async () => {
    const { found } = await scanned("q=%2Fstudent", (query) => {
      const text = valueOf(query, "q").replace(/[<'\\]/g, "");
      return fakePage(`<a href="/x?${query}">x</a><script>var a='${text}';</script>`);
    });
    expect(found.context).toBe("Script String (')");
  });
});

test("a server components payload is labelled as JSON, not HTML", async () => {
  const { found } = await scanned("q=rfxval142", (query) =>
    fakeResponse({
      body: `0:["$","div",null,{"children":"${encodeURIComponent(valueOf(query, "q"))}"}]\n`,
      headers: { "Content-Type": "text/x-component" },
    }),
  );
  expect(found).toMatchObject({ context: "JSON String", severity: "info" });
});
