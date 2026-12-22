import { runVariant, strip } from "./variantOf.js";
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
