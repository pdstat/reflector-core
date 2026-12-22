import type { ReplayFixture } from "./replayHarness.js";

// The vuln-reflector /template page: a URL param reflected raw inside a <template> element.
const TEMPLATE = `<!DOCTYPE html>
<html><head><title>Template</title></head>
<body>
<template><div>__REFLECT__</div></template>
<p>Main content</p>
</body></html>`;

const fixture: ReplayFixture = {
  name: "template-element",
  request: { query: "q=REFLECTED", method: "GET", host: "app.example", path: "/template" },
  baseline: {
    code: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: TEMPLATE.replace("__REFLECT__", "REFLECTED"),
  },
  reflection: { source: "URL", param: "q", bodyTemplate: TEMPLATE },
};

export default fixture;
