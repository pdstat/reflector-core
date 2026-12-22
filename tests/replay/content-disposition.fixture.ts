import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /header-content-disposition page: a download named after a URL param,
// which its body echoes raw.
const TEMPLATE = "File content for __REFLECT__";

const fixture: ReplayFixture = {
  name: "content-disposition",
  request: {
    query: "q=REFLECTED",
    method: "GET",
    host: "app.example",
    path: "/header-content-disposition",
  },
  baseline: {
    code: 200,
    headers: {
      "Content-Disposition": 'attachment; filename="REFLECTED"',
      "Content-Type": "text/html; charset=utf-8",
    },
    body: "File content for REFLECTED",
  },
  reflection: {
    source: "URL",
    param: "q",
    bodyTemplate: TEMPLATE,
    headerTemplates: { "Content-Disposition": 'attachment; filename="__REFLECT__"' },
    escape: { map: { "\n": "drop" } },
  },
};

export default fixture;
