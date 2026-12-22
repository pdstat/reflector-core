import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /handler-comment page: a URL param in a // comment of a handler. The
// server encodes markup and writes a line break as a reference, which the browser decodes.
const TEMPLATE =
  "<!DOCTYPE html><html><head><title>Handler comment</title></head>" +
  '<body><img src="x" onerror="//__REFLECT__"></body></html>';

const fixture: ReplayFixture = {
  name: "handler-comment",
  request: { query: "q=REFLECTED", method: "GET", host: "app.example", path: "/handler-comment" },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: {
    source: "URL",
    param: "q",
    bodyTemplate: TEMPLATE,
    escape: {
      map: {
        '"': "htmlentity",
        "'": "htmlentity",
        "<": "htmlentity",
        ">": "htmlentity",
        "&": "htmlentity",
      },
      sequences: { "\n": "&#10;" },
    },
  },
};

export default fixture;
