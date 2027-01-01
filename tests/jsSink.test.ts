import { jsSinkLabel, jsSinkSeverity } from "#analysis/jsSink";
import { findJsSink } from "#analysis/jsFlow";
import { decodeJsString, literalAround, tokenizeJs } from "#analysis/jsTokens";
import { standardHooks } from "#core/hooks";
import { toCanonical, prettyPrintContext } from "#analysis/contextMap";

const HOOKS = standardHooks(() => undefined);
const MARKER = "MRK";
async function sinkAt(script: string) {
  return (await findJsSink([{ text: script }], MARKER, HOOKS))?.sink;
}

describe("jsSinkAt: direct sinks", () => {
  test.each([
    [`el.innerHTML = "${MARKER}";`, "html", "innerHTML", true],
    [`el.innerHTML += "<b>" + "${MARKER}";`, "html", "innerHTML", false],
    [`document.getElementById('r').outerHTML = 'x ${MARKER}';`, "html", "outerHTML", false],
    [`document.write("<p>${MARKER}</p>");`, "html", "document.write", false],
    [`$('#out').html("${MARKER}");`, "html", "$.html", true],
    [`$("${MARKER}");`, "html", "$", true],
    [`el.insertAdjacentHTML("beforeend", "${MARKER}");`, "html", "insertAdjacentHTML", true],
    [`eval("${MARKER}");`, "code", "eval", true],
    [`setTimeout("go()" + "${MARKER}", 10);`, "code", "setTimeout", false],
    [`new Function("${MARKER}")();`, "code", "Function", true],
    [`location = "${MARKER}";`, "url", "location", true],
    [`window.location.href = "${MARKER}";`, "url", "window.location.href", true],
    [`location.assign("/next?u=${MARKER}");`, "url", "location.assign", false],
    [`window.open("${MARKER}");`, "url", "window.open", true],
    [`img.src = "${MARKER}";`, "url", "img.src", true],
    [`$parse("${MARKER}")($scope);`, "code", "$parse", true],
    [`$scope.$eval("${MARKER}");`, "code", "$scope.$eval", true],
    [`$scope.$evalAsync("${MARKER}");`, "code", "$scope.$evalAsync", true],
    [`$rootScope.$apply("${MARKER}");`, "code", "$rootScope.$apply", true],
    [`$scope.$watch("${MARKER}", function () {});`, "code", "$scope.$watch", true],
    [`$interpolate("Hi ${MARKER}")($scope);`, "code", "$interpolate", false],
    [`$compile("<p>${MARKER}</p>")($scope);`, "html", "$compile", false],
  ])("%s", async (script, kind, name, isAtStart) => {
    expect(await sinkAt(script)).toEqual({ kind, name, atStart: isAtStart });
  });

  test("a value inside a quoted string of eval'd code carries that quote", async () => {
    expect(await sinkAt(`setTimeout("search('${MARKER}')", 1);`)).toMatchObject({
      kind: "code",
      quote: "'",
    });
    expect(await sinkAt(`eval("f(\\"${MARKER}\\")");`)).toMatchObject({ kind: "code", quote: '"' });
    expect(await sinkAt(`eval("f('a') + ${MARKER}");`)).toEqual({
      kind: "code",
      name: "eval",
      atStart: false,
    });
  });

  test("a value inside a quoted attribute of innerHTML markup carries that quote", async () => {
    expect(await sinkAt(`d.innerHTML = "<a href='/u/${MARKER}'>x</a>";`)).toMatchObject({
      kind: "html",
      quote: "'",
    });
    expect(await sinkAt(`d.innerHTML = '<img alt="a" src=\\x22/i/${MARKER}\\x22>';`)).toMatchObject(
      {
        kind: "html",
        quote: '"',
      },
    );
  });

  test.each([
    [`d.innerHTML = "<p>it's ${MARKER}</p>";`],
    [`d.innerHTML = "<a title='x'>${MARKER}</a>";`],
    [`d.innerHTML = "<a href=/u/${MARKER}>";`],
    [`d.innerHTML = "<a data-x='1' b=${MARKER}>";`],
    [`d.innerHTML = "a = '${MARKER}";`],
  ])("no attribute quote is open before the value: %s", async (script) => {
    expect((await sinkAt(script))?.quote).toBeUndefined();
  });
});

describe("jsSinkAt: one hop", () => {
  test("a variable later written to innerHTML", async () => {
    expect(
      await sinkAt(`var q = "${MARKER}";\nfunction f(){ document.body.innerHTML = "<h1>" + q; }`),
    ).toEqual({
      kind: "html",
      name: "innerHTML",
      atStart: false,
    });
  });

  test("a property later used as a navigation target keeps atStart", async () => {
    expect(await sinkAt(`cfg.next = "${MARKER}"; location.href = cfg.next;`)).toEqual({
      kind: "url",
      name: "location.href",
      atStart: true,
    });
  });

  test("a param name fed to $parse through a variable (AngularJS sandbox lab shape)", async () => {
    const script = [
      "angular.module('labApp', []).controller('vulnCtrl',function($scope, $parse) {",
      "  $scope.query = {};",
      `  var key = '${MARKER}';`,
      "  $scope.query[key] = 'val';",
      "  $scope.value = $parse(key)($scope.query);",
      "  var key = 'search';",
      "  $scope.query[key] = 'hello';",
      "  $scope.value = $parse(key)($scope.query);",
      "});",
    ].join("\n");
    expect(await sinkAt(script)).toEqual({ kind: "code", name: "$parse", atStart: true });
  });

  test("a const passed to jQuery append", async () => {
    expect(await sinkAt(`const msg = 'Hi ${MARKER}'; $(".box").append(msg);`)).toMatchObject({
      kind: "html",
      name: "$.append",
    });
  });
});

describe("jsSinkAt: no sink", () => {
  test.each([
    [`var q = "${MARKER}"; console.log(q);`],
    [`var q = "${MARKER}"; q = "other"; el.innerHTML = q.length ? "" : "";`],
    [`track({ term: "${MARKER}" });`],
    [`if (x === "${MARKER}") go();`],
    [`// el.innerHTML = "${MARKER}"`],
    [`params.append("${MARKER}", 1);`],
    [`var key = 'k'; $scope.query[key] = '${MARKER}'; $scope.value = $parse(key)($scope.query);`],
    [`$scope.$watch(expr, "${MARKER}");`],
  ])("%s", async (script) => {
    expect(await sinkAt(script)).toBeUndefined();
  });
});

describe("tokenizeJs", () => {
  test("strings keep escaped quotes, comments are skipped", async () => {
    const toks = (await tokenizeJs(`a = "x\\"y"; /* c */ b // d\n+= 'z'`, HOOKS)).map(
      (tok) => tok.text,
    );
    expect(toks).toEqual(["a", "=", '"x\\"y"', ";", "b", "+=", "'z'"]);
  });
});

describe("literalAround", () => {
  test("gives the source text before the value and the whole literal", async () => {
    const script = `go("ab\\x3c${MARKER}cd");`;
    expect(await literalAround(script, script.indexOf(MARKER), HOOKS)).toEqual({
      before: "ab\\x3c",
      whole: `ab\\x3c${MARKER}cd`,
    });
  });

  test("an unterminated literal runs to the end of the script", async () => {
    const script = `go("ab${MARKER}`;
    expect((await literalAround(script, script.indexOf(MARKER), HOOKS))?.whole).toBe(`ab${MARKER}`);
  });

  test("outside a string there is no literal", async () => {
    expect(await literalAround(`go(${MARKER})`, 3, HOOKS)).toBeUndefined();
  });
});

describe("decodeJsString", () => {
  test.each([
    ["\\x3cb\\x3e", "<b>"],
    ["\\u003c", "<"],
    ["\\u{3c}", "<"],
    ["\\74", "<"],
    ["\\'\\\"", `'"`],
    ["a\\nb", "a\nb"],
    ["line\\\ncont", "linecont"],
    ["a\\u{110000}b", "a\\u{110000}b"],
  ])("%s", (raw, value) => {
    expect(decodeJsString(raw)).toBe(value);
  });
});

describe("labels and severity", () => {
  const html = jsSinkLabel({ kind: "html", name: "innerHTML", atStart: false });
  const code = jsSinkLabel({ kind: "code", name: "setTimeout", atStart: false, quote: "'" });
  const url = jsSinkLabel({ kind: "url", name: "location", atStart: true });
  const host = jsSinkLabel({ kind: "url", name: "location", atStart: true }, { host: true });

  test("labels are a jsSink context and print as written", () => {
    expect(html).toBe("Script String into HTML Sink (innerHTML)");
    expect(code).toBe("Script String into Code Sink (setTimeout, quoted)");
    expect(host).toBe("Script String into URL Sink, host (location)");
    for (const label of [html, code, url, host]) {
      expect(toCanonical(label)).toBe("jsSink");
      expect(prettyPrintContext(label)).toBe(label);
    }
  });

  test.each([
    [html, ["\\x3c"], "critical"],
    [html, ["<"], "critical"],
    [html, ["\\u{3c}"], "critical"],
    [html, ["\\X3C"], "low"],
    [html, ["&lt;"], "low"],
    [html, [], "low"],
    ["Script String into HTML Sink (innerHTML, quoted)", ["'"], "high"],
    ["Script String into HTML Sink (innerHTML, quoted)", ["\\x27"], "high"],
    ["Script String into HTML Sink (innerHTML, quoted)", ["\\x3c"], "critical"],
    ["Script String into HTML Sink (innerHTML, quoted)", [], "low"],
    [html, ["'"], "low"],
    [code, ["\\x27", "("], "critical"],
    [code, ["\\x27"], "low"],
    [code, ["("], "low"],
    ["Script String into Code Sink (eval)", ["("], "critical"],
    ["Script String into Code Sink (eval)", ["`"], "critical"],
    ["Script String into Code Sink (eval)", [], "low"],
    [url, ["java\tscript:"], "critical"],
    [url, [], "low"],
    [host, ["//"], "high"],
    ["Script String into URL Sink, host (window.location.href)", ["//"], "high"],
    ["Script String into URL Sink, host (location.replace)", ["//"], "high"],
    ["Script String into URL Sink, host (window.open)", ["//"], "medium"],
    ["Script String into URL Sink, host (link.href)", ["//"], "medium"],
    ["Script String into Code Sink ($parse)", ["(", ")", "."], "high"],
    ["Script String into Code Sink ($parse)", ["(", ")", "[", "]"], "high"],
    ["Script String into Code Sink ($parse)", ["\\x28", "\\x29", "\\x2e"], "high"],
    ["Script String into Code Sink ($scope.$eval)", ["(", ")"], "medium"],
    ["Script String into Code Sink ($parse)", ["."], "medium"],
    ["Script String into Code Sink ($parse)", ["(", "["], "low"],
    ["Script String into Code Sink ($parse)", [], "low"],
    ["Script String into Code Sink ($parse, quoted)", ["(", ")", "."], "low"],
    ["Script String into Code Sink ($parse, quoted)", ["'", "(", ")", "."], "high"],
    ["Script String into Code Sink ($interpolate)", ["(", ")", "."], "low"],
    ["Script String into Code Sink ($interpolate)", ["{", "}", "(", ")", "."], "high"],
    ["Script String into HTML Sink ($compile)", ["<"], "critical"],
  ])("%s with %j is %s", (label, chars, severity) => {
    expect(jsSinkSeverity(label, chars)).toBe(severity);
  });
});
