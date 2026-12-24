import type { AnalyzedReflectedParameter } from "#core/types";
import { findEscapedCopies, withPlainCopies } from "#utils/escapedCopies";
import { runFixture, type ReflectionSpec } from "./replay/replayHarness.js";

// A value the page holds escaped, such as a URL whose "&" came back as "&amp;", is a
// reflection as one that needs no escaping is.

type Encode = (value: string) => string;

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#039;",
};

function html(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);
}

function phpJson(value: string): string {
  const quoted = JSON.stringify(value).slice(1, -1);
  return quoted.replace(/\//g, "\\/");
}

function goJson(value: string): string {
  return JSON.stringify(value)
    .slice(1, -1)
    .replace(/[&<>]/g, (char) => `\\u00${char.charCodeAt(0).toString(16)}`);
}

interface Page {
  name: string;
  template: string;
  value: string;
  encode: Encode;
  type?: string;
  extraSentinels?: ReflectionSpec["extraSentinels"];
}

async function found(page: Page): Promise<AnalyzedReflectedParameter[]> {
  const { name, template, value, encode, extraSentinels = {} } = page;
  let body = template.split("__REFLECT__").join(encode(value));
  for (const [sentinel, spec] of Object.entries(extraSentinels)) {
    body = body.split(sentinel).join(spec.custom?.(value) ?? value);
  }
  const response = await runFixture({
    name,
    request: {
      host: `${name}.escaped.example.com`,
      path: "/p",
      query: `q=${encodeURIComponent(value)}`,
    },
    baseline: {
      code: 200,
      headers: { "Content-Type": page.type ?? "text/html; charset=utf-8" },
      body,
    },
    reflection: {
      source: "URL",
      param: "q",
      bodyTemplate: template,
      escape: { custom: encode },
      extraSentinels,
    },
  });
  return response.body;
}

const HREF = `<a href="__REFLECT__">x</a>`;
const HANDLER = `<button onclick="go('__REFLECT__')">x</button>`;
const NAVIGATION = `<script>location.href="__REFLECT__"</script>`;

describe("a value that comes back escaped", () => {
  test.each([
    ["href", HREF, html, "https://app.test/a?x=1&y=2", "https://app.test/a"],
    ["handler", HANDLER, html, "O'Brien", "OBrien"],
    ["php-json", NAVIGATION, phpJson, "https://app.test/x", "appx"],
    ["go-json", NAVIGATION, goJson, "/a?x=1&y=2", "/a?x=1"],
  ])("%s: is found as an unescaped one is", async (name, body, encode, value, plain) => {
    const template = `<html><body>${body}</body></html>`;
    const [expected] = await found({ name: `${name}-plain`, template, encode, value: plain });
    const [finding] = await found({ name, template, encode, value });
    expect(expected).toMatchObject({ confirmed: true });
    expect(finding).toMatchObject({
      context: expected?.context,
      severity: expected?.severity,
      confirmed: true,
      value: encodeURIComponent(value),
    });
  });

  test("the matches stand where the page holds it, escaped and raw", async () => {
    const template = `<p>__RAW__</p><a href="__REFLECT__">x</a>`;
    const value = "https://app.test/a?x=1&y=2";
    const [finding] = await found({
      name: "places",
      template,
      value,
      encode: html,
      extraSentinels: { __RAW__: {} },
    });
    const page = `<p>${value}</p><a href="${html(value)}">x</a>`;
    expect(finding?.matches.map(([start, end]) => page.slice(start, end))).toEqual([
      value,
      html(value),
    ]);
  });

  test("a page without a charset quotes the page as it is", async () => {
    const value = "https://app.test/a?x=1&y=2";
    const findings = await found({
      name: "no-charset",
      template: `<p>one two</p><a href="__REFLECT__">x</a>`,
      value,
      encode: html,
      type: "text/html",
    });
    const page = `<p>one two</p><a href="${html(value)}">x</a>`;
    const charset = findings.find(({ context }) => context.startsWith("Charset Sniffing"));
    expect(charset?.matches.map(([start, end]) => page.slice(start, end))).toEqual([html(value)]);
  });

  test("a sealed one is no finding above low", async () => {
    const template = `<html><body><i title="__REFLECT__">x</i></body></html>`;
    const findings = await found({ name: "sealed", template, encode: html, value: "one & two" });
    expect(findings.filter(({ severity }) => severity !== "low")).toEqual([]);
  });
});

describe("findEscapedCopies", () => {
  test.each([
    ["a named entity", "a&amp;b=c", "a&b=c"],
    ["escaped angle brackets", "a&lt;b&gt;c", "a<b>c"],
    ["escaped quotes", "a&quot;b&apos;c", `a"b'c`],
    ["a decimal entity", "a&#38;b=c", "a&b=c"],
    ["a padded decimal entity", "it&#039;s", "it's"],
    ["a hex entity", "it&#x27;s", "it's"],
    ["an upper-case hex entity", "a&#x2F;bcd", "a/bcd"],
    ["an escaped slash", "a\\/bcd", "a/bcd"],
    ["a unicode escape", "a\\u0026bcd", "a&bcd"],
    ["an upper-case unicode escape", "a\\u002Fbcd", "a/bcd"],
    ["a byte escape", "a\\x2fbcd", "a/bcd"],
    ["an upper-case byte escape", "a\\x2Fbcd", "a/bcd"],
    ["escaped line breaks and tabs", "ab\\r\\n\\tcd", "ab\r\n\tcd"],
    ["the longest of two readings", "-- &amp;a", "-- &a"],
    ["an accented letter", "caf\\u00e9", "café"],
    ["a surrogate pair", "hi \\ud83d\\ude00", "hi 😀"],
    ["an entity of a surrogate pair", "hi &#128512;", "hi 😀"],
    ["a JS escape in HTML", "it\\&#39;s", "it's"],
    ["an entity in JSON", "it\\u0026#39;s", "it's"],
    ["an escaped first char", "&#x2F;path", "/path"],
  ])("reads %s", (_name, copy, value) => {
    const text = `<p>${copy}</p>`;
    expect(findEscapedCopies(text, value, "verbatim")).toEqual([[3, 3 + copy.length]]);
  });

  test("reads a wire value as the server does", () => {
    const text = "x a b&amp;c a+b%26c a b&c";
    expect(
      findEscapedCopies(text, "a+b%26c", "plus").map(([start, end]) => text.slice(start, end)),
    ).toEqual(["a b&amp;c", "a+b%26c", "a b&c"]);
    expect(findEscapedCopies("a b&amp;c", "a+b%26c", "percent")).toEqual([]);
  });

  test("tells copies that touch from ones that overlap", () => {
    const touching = "a&amp;bca&amp;bca&bc";
    expect(findEscapedCopies(touching, "a&bc", "verbatim")).toEqual([
      [0, 8],
      [8, 16],
      [16, 20],
    ]);
    const overlapping = "one&#47;one/one one/one";
    expect(findEscapedCopies(overlapping, "one/one", "verbatim")).toEqual([
      [0, 11],
      [16, 23],
    ]);
  });

  test.each([
    ["only raw copies", "a&b=c a&b=c", "a&b=c"],
    ["part of it", "a&amp;b", "a&b=c"],
    ["a byte escape of a char above a byte", "caf\\x20ac", "caf\u20ac"],
    ["a backslash before an accented letter", "caf\\\u00e9", "caf\u00e9"],
    ["another start", "/b&amp;cd", "ab&cd"],
    ["a value of letters", "hello &amp; hello", "hello"],
    ["a value too short to tell from chance", "a&amp;b", "a&b"],
    ["a value with nothing to search for", "&lt;&lt;&gt;&gt;", "<<>>"],
  ])("finds none in %s", (_name, text, value) => {
    expect(findEscapedCopies(text, value, "verbatim")).toEqual([]);
  });

  test("a search with thousands of false starts ends in time", () => {
    const text = "a&b ".repeat(50_000);
    const started = Date.now();
    expect(findEscapedCopies(text, `a&${"/".repeat(2000)}`, "verbatim")).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

test("withPlainCopies moves the ranges with the text", () => {
  expect(
    withPlainCopies(
      "x a&amp;b y a&b",
      [
        [2, 9],
        [12, 15],
      ],
      "word",
    ),
  ).toEqual({
    text: "x word y word",
    ranges: [
      [2, 6],
      [9, 13],
    ],
  });
});
