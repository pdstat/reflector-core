import { runVariant, strip } from "./variantOf.js";
import { runFixture } from "./replayHarness.js";
import styleFixture from "./style-attr-unquoted-nospace.fixture.js";

function page(inner: string): string {
  return `<html><head><title>t</title></head><body>${inner}</body></html>`;
}

const HANDLER = "tabindex=1 autofocus onfocus=alert(1) x=";
const NEW_TAG = "x><svg/onload=alert(1)>";
const NO_SPACE = strip(/ /g);

describe("a value that can end its attribute", () => {
  test.each([
    ["style-double", `<div style="color:__REFLECT__">x</div>`, strip(/['<>]/g), `" ${HANDLER}"`],
    ["style-single", `<div style='color:__REFLECT__'>x</div>`, strip(/["<>&]/g), `' ${HANDLER}'`],
    [
      "srcdoc-double",
      `<iframe srcdoc="<p>__REFLECT__</p>"></iframe>`,
      strip(/['<>&]/g),
      `" ${HANDLER}"`,
    ],
    [
      "srcdoc-single",
      `<iframe srcdoc='<p>__REFLECT__</p>'></iframe>`,
      strip(/["<>&]/g),
      `' ${HANDLER}'`,
    ],
    ["srcdoc-bare", `<iframe srcdoc=__REFLECT__></iframe>`, strip(/["'<>&]/g), `x ${HANDLER}`],
    ["style-bare", `<div style=color:__REFLECT__>x</div>`, strip(/["'<>]/g), `x ${HANDLER}`],
    ["style-nospace", `<div style=color:__REFLECT__>x</div>`, strip(/["' ]/g), NEW_TAG],
    ["href-nospace", `<a href=/s?q=__REFLECT__>x</a>`, NO_SPACE, NEW_TAG],
    ["srcset-nospace", `<img srcset=/i/__REFLECT__.png>`, NO_SPACE, NEW_TAG],
  ])("%s: high, with a payload that ends it", async (name, inner, escape, payload) => {
    const { found, report } = await runVariant(styleFixture, {
      name,
      template: page(inner),
      escape,
    });
    expect(found.severity).toBe("high");
    expect(report).toContain(`Test: \`${payload}\``);
    expect(report).toMatch(/> (?:Attribute breakout|Unquoted attribute)/);
    expect(report).not.toContain("no tag injection chars");
  });

  test.each([
    [
      "link-quoted",
      `<link rel="canonical" href="https://a.example/__REFLECT__">`,
      `"><img src=x onerror=alert(1)>`,
    ],
    [
      "og-quoted",
      `<meta property="og:url" content="/p/__REFLECT__">`,
      `"><img src=x onerror=alert(1)>`,
    ],
    ["hidden-bare", `<input type=hidden value=__REFLECT__ name=user>`, NEW_TAG],
  ])("%s: the element takes no focus, so the payload opens a tag", async (name, inner, payload) => {
    const { found, report } = await runVariant(styleFixture, {
      name,
      template: page(inner),
      escape: {},
    });
    expect(found.aggressive).toEqual(expect.arrayContaining(["<", ">"]));
    expect(report).toContain(`Test: \`${payload}\``);
  });

  test("a Referer is not asked for a tag: a browser encodes < and > there", async () => {
    const template = page(`<a href="__REFLECT__">x</a>`);
    const { body } = await runFixture({
      name: "referer-href",
      request: {
        host: "referer-href.example",
        path: "/p",
        headers: { Referer: "https://a.example/refval123" },
      },
      baseline: {
        ...styleFixture.baseline,
        body: template.replace("__REFLECT__", "https://a.example/refval123"),
      },
      reflection: { source: "Header", param: "Referer", bodyTemplate: template },
    });
    expect(body).not.toEqual([]);
    expect(body.flatMap(({ aggressive = [] }) => aggressive)).not.toContain("<");
  });

  test("with < encoded, no tag is claimed", async () => {
    const { found, report } = await runVariant(styleFixture, {
      name: "href-lt-encoded",
      template: page(`<a href="/s?q=__REFLECT__">x</a>`),
      escape: { map: { "<": "htmlentity" } },
    });
    expect(found.aggressive).not.toContain("<");
    expect(report).toContain(`Test: \`" ${HANDLER}"\``);
  });

  test("a > with neither a space nor a < has no payload to offer", async () => {
    const { report } = await runVariant(styleFixture, {
      name: "href-gt-only",
      template: page(`<a href=/s?q=__REFLECT__>x</a>`),
      escape: strip(/[ <]/g),
    });
    expect(report).toContain("Unquoted attribute breakout via `>`");
    expect(report).not.toContain("Test:");
  });

  test("raw markup in a quoted srcdoc still runs in the frame", async () => {
    const { report } = await runVariant(styleFixture, {
      name: "srcdoc-markup",
      template: page(`<iframe srcdoc="<p>__REFLECT__</p>"></iframe>`),
      escape: {},
    });
    expect(report).toContain("Test: `<img src=x onerror=alert(1)>`");
  });
});
