import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /js-template-literal page: a URL param in a string inside a ${...}.
const TEMPLATE = `<!DOCTYPE html>
<html><head><title>Template Literal</title></head>
<body><script>const msg = \`Hello \${"__REFLECT__"}\`; document.write(msg);</script></body></html>`;

const fixture: ReplayFixture = {
  name: "js-template-literal",
  request: {
    query: "q=REFLECTED",
    method: "GET",
    host: "app.example",
    path: "/js-template-literal",
  },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: { source: "URL", param: "q", bodyTemplate: TEMPLATE },
};

export default fixture;
