import type { ReplayFixture } from "./replayHarness.js";

// Generated pages of 1-2 MB, the size at which a slow scan stalls Caido's QuickJS. Each
// server echoes the value unescaped at every `__REFLECT__`.

const VALUE = "refval123";
const SENTINEL = "__REFLECT__";

function repeated(count: number, part: (index: number) => string): string {
  return Array.from({ length: count }, (_item, index) => part(index)).join("");
}

function largePage(name: string, contentType: string, bodyTemplate: string): ReplayFixture {
  return {
    name,
    request: { query: `q=${VALUE}`, method: "GET", host: "example.com", path: "/search" },
    baseline: {
      code: 200,
      headers: { "Content-Type": contentType },
      body: bodyTemplate.split(SENTINEL).join(VALUE),
    },
    reflection: { source: "URL", param: "q", bodyTemplate, escape: { default: "raw" } },
  };
}

function resultCard(index: number): string {
  const card = `<div class="card" data-sku="${String(index)}"><a href="/item/${String(index)}">Item</a>`;
  const filler = `<p>${"Plain product copy with no markup. ".repeat(6)}</p>`;
  const echo =
    index % 20 === 0
      ? `<a href="/search?q=${SENTINEL}&p=${String(index)}" title="${SENTINEL}">${SENTINEL}</a>`
      : "";
  return `${card}${filler}${echo}</div>`;
}

function minifiedFunction(index: number): string {
  const name = `f${String(index)}`;
  return `function ${name}(a,b){var c=a/b,d=/[a-z"']+/g;return d.test("k${String(index)}")?c:'v'+b}`;
}

const HTML_REFLECTIONS = largePage(
  "large-html-many-reflections",
  "text/html",
  `<!DOCTYPE html><html><body>${repeated(4_000, resultCard)}</body></html>`,
);

const JS_BUNDLE = largePage(
  "large-js-bundle",
  "application/javascript",
  `${repeated(8_000, minifiedFunction)}var q="${SENTINEL}";${repeated(8_000, minifiedFunction)}`,
);

const JSON_RECORDS = largePage(
  "large-json",
  "application/json",
  JSON.stringify({
    query: SENTINEL,
    items: Array.from({ length: 12_000 }, (_item, index) => ({
      id: index,
      title: `Item ${String(index)} "quoted"`,
      tags: ["one", "two"],
      search: index % 200 === 0 ? SENTINEL : "none",
      note: "Plain text value in a record",
    })),
  }),
);

const META_TAGS = largePage(
  "large-html-meta-tags",
  "text/html",
  `<!DOCTYPE html><html><head>${repeated(
    16_000,
    (index) =>
      `<meta property="og:tag${String(index)}" content="Plain value ${String(index)} here">`,
  )}<meta name="keywords" content="${SENTINEL}"></head><body><p>${SENTINEL}</p></body></html>`,
);

export const LARGE_PAGES: readonly ReplayFixture[] = [
  HTML_REFLECTIONS,
  JS_BUNDLE,
  JSON_RECORDS,
  META_TAGS,
];
