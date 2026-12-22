import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /html-comment page: a URL param reflected raw in an HTML comment.
const TEMPLATE = `<!DOCTYPE html>
<html><head><title>HTML Comment</title></head>
<body><!-- debug: user=__REFLECT__ --><p>Page content</p></body></html>`;

const fixture: ReplayFixture = {
  name: "html-comment",
  request: { query: "q=REFLECTED", method: "GET", host: "app.example", path: "/html-comment" },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: { source: "URL", param: "q", bodyTemplate: TEMPLATE },
};

export default fixture;
