import type { AnalyzedReflectedParameter } from "#core/types";
import { runFixture, type EscapeSpec } from "./replay/replayHarness.js";

// A value in several attributes of one element: the most dangerous one names the finding.

const ENTITIES: EscapeSpec = {
  map: {
    "<": "htmlentity",
    ">": "htmlentity",
    '"': "htmlentity",
    "'": "htmlentity",
    "&": "htmlentity",
  },
};

async function found(
  name: string,
  element: string,
): Promise<AnalyzedReflectedParameter | undefined> {
  const page = `<html><body>${element}</body></html>`;
  const response = await runFixture({
    name,
    request: { host: `${name}.shared.example.com`, path: "/p", query: "q=refval123" },
    baseline: {
      code: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
      body: page.replace(/__REFLECT__/g, "refval123"),
    },
    reflection: { source: "URL", param: "q", bodyTemplate: page, escape: ENTITIES },
  });
  return response.body[0];
}

describe("an entity-escaped value in an earlier, sealed attribute", () => {
  test.each([
    ["href", `<a title="__REFLECT__" href="__REFLECT__">x</a>`, "JavaScript URI"],
    [
      "onfocus",
      `<input value="__REFLECT__" onfocus="track('__REFLECT__')">`,
      "Event Handler Attribute (quoted)",
    ],
    [
      "onclick",
      `<a href="/s?q=__REFLECT__" onclick="track('__REFLECT__')">x</a>`,
      "Event Handler Attribute (quoted)",
    ],
    [
      "unquoted",
      `<input value="__REFLECT__" data-q=__REFLECT__>`,
      "Tag Attribute (unquoted) Value",
    ],
    [
      "unquoted-elsewhere",
      `<i title="__REFLECT__"></i><input data-q=__REFLECT__>`,
      "Tag Attribute (unquoted) Value",
    ],
  ])("%s: the open one is found as it is alone", async (name, element, context) => {
    const alone = await found(`${name}-alone`, element.replace("__REFLECT__", "x"));
    const shared = await found(name, element);
    expect(alone).toMatchObject({ context, confirmed: true });
    expect(shared).toMatchObject({ context, confirmed: true, severity: alone?.severity });
  });

  test("sealed attributes alone are no finding", async () => {
    const element = `<i title="__REFLECT__" class="__REFLECT__">x</i>`;
    expect(await found("sealed", element)).toBeUndefined();
  });

  test.each([
    ["in-text", `<i title="__REFLECT__">__REFLECT__</i>`],
    ["beside-an-unquoted-one", `<i title="__REFLECT__" data-n=1>x __REFLECT__ = y</i>`],
  ])("%s: a space is no attribute breakout", async (name, element) => {
    expect(await found(name, element)).toMatchObject({ aggressive: ["{{", "}}"], severity: "low" });
  });
});
