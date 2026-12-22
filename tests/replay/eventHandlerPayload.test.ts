import { runVariant, strip } from "./variantOf.js";
import handlerFixture from "./event-handler-unquoted.fixture.js";

function button(attribute: string): string {
  return `<html><body><button ${attribute}>Click</button></body></html>`;
}

describe("a value in an event handler", () => {
  test.each([
    ["the whole handler", "handler-whole", "onclick=__REFLECT__"],
    ["an argument", "handler-arg", `onclick="doSomething(__REFLECT__)"`],
    ["an operand", "handler-operand", `onclick="go(1 + __REFLECT__)"`],
  ])("as %s, an expression runs", async (where, name, attribute) => {
    const { found, report } = await runVariant(handlerFixture, {
      name,
      template: button(attribute),
    });
    expect(found.severity).toBe("critical");
    expect(report).toContain("Test: `alert(1)`");
  });

  test("in a string whose quote arrives, that quote ends it", async () => {
    const { report } = await runVariant(handlerFixture, {
      name: "handler-string",
      template: button(`onclick="go('__REFLECT__')"`),
    });
    expect(report).toContain("Test: `'-alert(1)-'`");
  });

  test("in a string it cannot end, the attribute's quote does", async () => {
    const { report } = await runVariant(handlerFixture, {
      name: "handler-sealed-string",
      template: button(`onclick="go('__REFLECT__')"`),
      escape: strip(/['&<>]/g),
    });
    expect(report).toContain('Test: `" tabindex=1 autofocus onfocus=alert(1) x="`');
  });

  test("in an unquoted handler's string, a new tag needs a raw > and <", async () => {
    const { report } = await runVariant(handlerFixture, {
      name: "handler-unquoted-gt",
      template: button("onclick=go('__REFLECT__')"),
      escape: strip(/['" &]/g),
    });
    expect(report).toContain("Test: `x><svg/onload=alert(1)>`");
  });

  test("in code without parentheses there is no payload to offer", async () => {
    const { report } = await runVariant(handlerFixture, {
      name: "handler-no-parens",
      template: button(`onclick="go(__REFLECT__)"`),
      escape: strip(/[()&]/g),
    });
    expect(report).not.toContain("Test:");
  });
});
