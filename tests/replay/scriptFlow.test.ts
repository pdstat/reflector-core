import { runFixture, type EscapeSpec, type ReplayFixture } from "./replayHarness.js";

// Values that reach a sink in steps, and the types a browser runs or renders, end-to-end.

// A serializer's escaping: no quote or tag breaks out, and "<" still arrives at runtime.
const JSON_ESCAPED: EscapeSpec = {
  custom: (value) => JSON.stringify(value).slice(1, -1).replace(/</g, "\\u003c"),
};

function fixture(name: string, template: string, escape: EscapeSpec = JSON_ESCAPED): ReplayFixture {
  return {
    name,
    request: { query: "q=refval123", host: `${name}.flow.example.com`, path: "/p" },
    baseline: {
      code: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
      body: template.replace(/__REFLECT__/g, "refval123"),
    },
    reflection: { source: "URL", param: "q", bodyTemplate: template, escape },
    config: { checkJsResponseReflections: true },
  };
}

async function finding(replay: ReplayFixture) {
  const { body } = await runFixture(replay);
  return body.find((param) => param.name === "q");
}

describe("a value that reaches a sink in steps", () => {
  test("page state read by the next script is critical", async () => {
    const page = `<script>window.S={"s":{"q":"__REFLECT__"}}</script><script>x.innerHTML=S.s.q</script>`;
    expect(await finding(fixture("state", page))).toMatchObject({
      confirmed: true,
      context: "Script String into HTML Sink (innerHTML)",
      severity: "critical",
      aggressive: ["\\u003c"],
    });
  });

  test("a JSON block is critical when a script puts its value in a sink", async () => {
    const block = `<script type="application/json" id="d">{"q":"__REFLECT__"}</script>`;
    const read = `JSON.parse(d.textContent).q`;
    const found = await finding(fixture("json", `${block}<script>x.innerHTML=${read}</script>`));
    expect(found).toMatchObject({
      context: "Script String into HTML Sink (innerHTML)",
      severity: "critical",
    });
    const safe = await finding(
      fixture("json-text", `${block}<script>x.textContent=${read}</script>`),
    );
    expect(safe).toBeUndefined();
  });

  test("a raw quote in the response does not hide the sink", async () => {
    const page = `<script>var c={q:"__REFLECT__"};x.innerHTML=c.q</script>`;
    expect(await finding(fixture("raw", page, { custom: (value) => value }))).toMatchObject({
      confirmed: true,
      severity: "critical",
    });
  });

  test("a javascript: URL in an object is found, and a script load is probed for its host", async () => {
    const url = fixture("url", `<script>var c={u:"__REFLECT__"};location.href=c.u</script>`);
    expect(await finding(url)).toMatchObject({
      context: "Script String into URL Sink (location.href)",
      severity: "critical",
      aggressive: ["javascript:"],
    });
    const load = fixture("load", `<script>import("__REFLECT__")</script>`);
    expect(await finding(load)).toMatchObject({
      context: "Script String into URL Sink, host (import)",
      severity: "critical",
      aggressive: ["//"],
    });
  });

  test("an escaped value stays a low script string", async () => {
    const page = `<script>var c={q:"__REFLECT__"};x.innerHTML=encodeURIComponent(c.q)</script>`;
    expect(await finding(fixture("escaped", page))).toMatchObject({
      context: 'Script String (")',
      severity: "low",
    });
  });
});
