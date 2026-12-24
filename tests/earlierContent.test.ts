import type { AnalyzedReflectedParameter } from "#core/types";
import { runFixture } from "./replay/replayHarness.js";

// Markup earlier in the page that only looks like an open raw-text element or comment hides no
// later reflection: the browser reads the value after it as page text.
async function found(name: string, page: string): Promise<AnalyzedReflectedParameter | undefined> {
  const response = await runFixture({
    name,
    request: { host: `${name}.earlier.example.com`, path: "/p", query: "q=refval123" },
    baseline: {
      code: 200,
      headers: { "Content-Type": "text/html; charset=utf-8" },
      body: page.replace(/__REFLECT__/g, "refval123"),
    },
    reflection: { source: "URL", param: "q", bodyTemplate: page },
  });
  return response.body[0];
}

const VALUE = "<p>Results for __REFLECT__</p>";

describe("an unescaped value after markup that opens no raw text or comment", () => {
  test.each([
    ["control", "<nav>x</nav>"],
    ["title-bar", "<title-bar>x</title-bar>"],
    ["style-guide", "<style-guide>x</style-guide>"],
    ["iframe-resizer", "<iframe-resizer></iframe-resizer>"],
    ["noscript-note", "<noscript-note>x</noscript-note>"],
    ["plaintext-view", "<plaintext-view>x</plaintext-view>"],
    ["tag-in-value", `<input placeholder="Paste your <script> tag">`],
    ["noscript-in-value", `<input placeholder="Paste your <noscript> tag">`],
    ["comment-in-value", `<input placeholder="Paste your <!-- tag">`],
    ["style-in-script", `<script>var css = "<style>" + rules;</script>`],
    ["iframe-in-script", `<script>var h = '<iframe src="/s"><\\/iframe>';</script>`],
    ["noscript-in-script", `<script>var h = "<noscript>";</script>`],
    ["plaintext-in-script", `<script>var h = "<plaintext>";</script>`],
    ["comment-in-script", `<script>if (html.indexOf("<!--") > -1) { strip(); }</script>`],
    ["script-close-space", "<script>var a = 1</script >"],
    ["style-close-space", "<style>a{}</style\n>"],
    ["noscript-close-space", "<noscript>x</noscript >"],
    ["title-in-comment", "<!-- the <title> and <noscript> go here -->"],
    ["svg-self-closed", `<svg viewBox="0 0 1 1"><title/><style/><path d="M0 0"/></svg>`],
    ["length-changing-case", "<h1>\u0130stanbul</h1><title>\u0130</title><script>1</script >"],
  ])("%s: confirmed as HTML", async (name, before) => {
    const finding = await found(name, `<html><body>${before}${VALUE}</body></html>`);
    expect(finding?.context).toBe("html");
    expect(finding?.confirmed).toBe(true);
    expect(finding?.severity).toBe("high");
  });
});

test("an attribute after a self-closed <style/> in an <svg> is found", async () => {
  const page = `<html><body><svg><style/></svg><input value="__REFLECT__"></body></html>`;
  const finding = await found("attr-after-svg-style", page);
  expect(finding?.context).toBe('Tag Attribute (") Value');
});

test("a <style/> outside an <svg> stays open, as in a browser", async () => {
  const page = `<html><body><style/>a{color:__REFLECT__}</style></body></html>`;
  const finding = await found("html-self-closed-style", page);
  expect(finding?.context).toBe("Style");
});

describe("a value inside raw text or a comment", () => {
  test.each([
    ["open-title", "<title>Results for __REFLECT__</title>", "html"],
    ["open-noscript", "<noscript>Results for __REFLECT__</noscript>", "html"],
    ["after-plaintext", "<plaintext>Results for __REFLECT__", "html"],
    ["in-comment", "<!-- Results for __REFLECT__ -->", "html"],
  ])("%s: is not page text", async (name, page, context) => {
    const finding = await found(name, `<html><body>${page}</body></html>`);
    expect(finding?.context).not.toBe(context);
  });
});

describe("an attribute value the parser reads without a space or by a decoy", () => {
  test.each([
    ["no-space", `<input type="text"value="__REFLECT__">`],
    ["slash", `<input type="text"/value="__REFLECT__">`],
    ["decoy", `<input title="set value=1" value="__REFLECT__">`],
    ["decoy-quoted", `<input title="set value='1'" value="__REFLECT__">`],
    ["upper-case", `<INPUT TYPE="text" VALUE="__REFLECT__">`],
  ])("%s: labelled by its own quotes", async (name, page) => {
    const finding = await found(name, `<html><body>${page}</body></html>`);
    expect(finding?.context).toBe('Tag Attribute (") Value');
    expect(finding?.confirmed).toBe(true);
  });
});
