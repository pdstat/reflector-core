import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /short-value-chance page: the param lands encoded in one attribute, and
// its value, "test", also stands by chance in a script and a link.
const TEMPLATE =
  "<!DOCTYPE html><html><head><title>Create profile</title>" +
  "<script>var test = 1; window.test && window.test();</script></head><body>" +
  '<a href="/docs/app-testing/about">docs</a>' +
  '<form><input id="name" name="name" value="__REFLECT__"></form></body></html>';

const fixture: ReplayFixture = {
  name: "short-value-chance",
  request: { query: "name=test", method: "GET", host: "app.example", path: "/short-value-chance" },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "test"),
  },
  reflection: {
    source: "URL",
    param: "name",
    bodyTemplate: TEMPLATE,
    escape: {
      map: {
        '"': "htmlentity",
        "'": "htmlentity",
        "<": "htmlentity",
        ">": "htmlentity",
        "&": "htmlentity",
      },
    },
  },
};

export default fixture;
