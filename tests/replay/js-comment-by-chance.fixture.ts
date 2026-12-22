import type { ReplayFixture } from "./replayHarness.js";

// Real case, reduced: a bundle server names a module it cannot load in a comment, and the
// module's name also stands by chance in a template literal of the bundle.
const TEMPLATE =
  "/* modules: core */\n" +
  "var t = `see consentManagement for more`;\n" +
  "/* error, could not load bundle/1.0/__REFLECT__.js */\n" +
  "var done = 1;\n";

const fixture: ReplayFixture = {
  name: "js-comment-by-chance",
  request: {
    query: "module=consentManagement",
    method: "GET",
    host: "bundle.example",
    path: "/bundle.js",
  },
  baseline: {
    code: 200,
    headers: { "Content-Type": "application/javascript" },
    body: TEMPLATE.replace("__REFLECT__", "consentManagement"),
  },
  reflection: { source: "URL", param: "module", bodyTemplate: TEMPLATE },
};

export default fixture;
