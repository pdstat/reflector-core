import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /js-foreign-quote page: the param lands percent-encoded in a "..." string,
// and its value, "play", also stands by chance in a '...' string before it.
const TEMPLATE = `<!DOCTYPE html>
<html><head><title>Foreign Quote</title></head>
<body>
<script>var a='display:none';var h="<a href=\\"/search?oq=__REFLECT__\\">x</a>";</script>
</body></html>`;

const fixture: ReplayFixture = {
  name: "js-chance-quote",
  request: { query: "q=play", method: "GET", host: "app.example", path: "/js-foreign-quote" },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "play"),
  },
  reflection: {
    source: "URL",
    param: "q",
    bodyTemplate: TEMPLATE,
    escape: { custom: encodeURIComponent },
  },
};

export default fixture;
