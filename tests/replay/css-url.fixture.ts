import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /css-url page: a URL param reflected raw in a url() of a style attribute.
const TEMPLATE = `<!DOCTYPE html>
<html><head><title>CSS URL</title></head>
<body><div style="background: url(__REFLECT__)">Content</div></body></html>`;

const fixture: ReplayFixture = {
  name: "css-url",
  request: { query: "q=REFLECTED", method: "GET", host: "app.example", path: "/css-url" },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: { source: "URL", param: "q", bodyTemplate: TEMPLATE },
};

export default fixture;
