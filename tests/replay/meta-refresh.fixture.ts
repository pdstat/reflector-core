import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /meta-refresh page: a URL param is the URL of a <meta> refresh.
const TEMPLATE = `<!DOCTYPE html>
<html><head>
<title>Meta Refresh</title>
<meta http-equiv="refresh" content="0;url=__REFLECT__">
</head><body><p>Redirecting...</p></body></html>`;

const fixture: ReplayFixture = {
  name: "meta-refresh",
  request: { query: "q=REFLECTED", method: "GET", host: "app.example", path: "/meta-refresh" },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: { source: "URL", param: "q", bodyTemplate: TEMPLATE },
};

export default fixture;
