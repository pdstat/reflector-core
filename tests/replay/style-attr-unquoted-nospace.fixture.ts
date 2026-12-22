import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /style-attr-unquoted-nospace page: quotes and spaces are stripped.
const TEMPLATE = `<!DOCTYPE html>
<html><head><title>Style Attr Unquoted No Space</title></head>
<body><div style=color:__REFLECT__>x</div></body></html>`;

const fixture: ReplayFixture = {
  name: "style-attr-unquoted-nospace",
  request: {
    query: "q=REFLECTED",
    method: "GET",
    host: "app.example",
    path: "/style-attr-unquoted-nospace",
  },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: {
    source: "URL",
    param: "q",
    bodyTemplate: TEMPLATE,
    escape: { map: { '"': "drop", "'": "drop", " ": "drop" } },
  },
};

export default fixture;
