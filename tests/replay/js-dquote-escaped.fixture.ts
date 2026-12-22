import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /js-dquote-escaped page: the server escapes " but not the backslash.
const TEMPLATE = `<!DOCTYPE html>
<html><head><title>JS DQuote Escaped</title></head>
<body>
<script>var msg = "__REFLECT__";</script>
</body></html>`;

const fixture: ReplayFixture = {
  name: "js-dquote-escaped",
  request: { query: "q=REFLECTED", method: "GET", host: "app.example", path: "/js-dquote-escaped" },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: {
    source: "URL",
    param: "q",
    bodyTemplate: TEMPLATE,
    escape: { map: { '"': "backslash" }, sequences: { "<": "\\x3c", "/": "\\x2f" } },
  },
};

export default fixture;
