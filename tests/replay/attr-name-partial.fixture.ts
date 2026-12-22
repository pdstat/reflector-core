import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /attr-name-partial page: a URL param ends an attribute name.
const TEMPLATE = `<!DOCTYPE html>
<html><head><title>Attr name partial</title></head>
<body><div data-__REFLECT__="x">hi</div></body></html>`;

const fixture: ReplayFixture = {
  name: "attr-name-partial",
  request: { query: "q=REFLECTED", method: "GET", host: "app.example", path: "/attr-name-partial" },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: { source: "URL", param: "q", bodyTemplate: TEMPLATE },
};

export default fixture;
