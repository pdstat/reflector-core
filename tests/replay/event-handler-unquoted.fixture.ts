import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /event-handler-unquoted page: a URL param is the whole handler.
const TEMPLATE = `<!DOCTYPE html>
<html><head><title>Event Handler Unquoted</title></head>
<body><button onclick=__REFLECT__>Click</button></body></html>`;

const fixture: ReplayFixture = {
  name: "event-handler-unquoted",
  request: {
    query: "q=REFLECTED",
    method: "GET",
    host: "app.example",
    path: "/event-handler-unquoted",
  },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: { source: "URL", param: "q", bodyTemplate: TEMPLATE },
};

export default fixture;
