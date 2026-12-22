import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /header-location-scheme redirect: a URL param is the Location's scheme.
const fixture: ReplayFixture = {
  name: "redirect-scheme",
  request: {
    query: "q=REFLECTED",
    method: "GET",
    host: "app.example",
    path: "/header-location-scheme",
  },
  baseline: {
    code: 302,
    headers: {
      Location: "REFLECTED://app.example/page",
      "Content-Type": "text/html; charset=utf-8",
    },
  },
  reflection: {
    source: "URL",
    param: "q",
    headerTemplates: { Location: "__REFLECT__://app.example/page" },
    escape: { map: { "\n": "drop" } },
  },
};

export default fixture;
