import {
  baseContentType,
  bodyScannable,
  buildEndpoint,
  isJsContentType,
  passesContentTypeGating,
} from "#utils/http";
import { fakeRequest, fakeResponse } from "#fakes/caido";

const HTML_TYPES = ["text/html", "application/xhtml+xml"];

describe("buildEndpoint", () => {
  // Add a test for building the http endpoint
  it("should build correct HTTP endpoint", () => {
    const req = fakeRequest({ url: "http://example.com/test" });
    const endpoint = buildEndpoint(req);
    expect(endpoint).toBe("http://example.com/test");
  });

  // Add a test for building the https endpoint
  it("should build correct HTTPS endpoint", () => {
    const req = fakeRequest({ url: "https://secure.example.com/secure" });
    const endpoint = buildEndpoint(req);
    expect(endpoint).toBe("https://secure.example.com/secure");
  });
});

describe("isJsContentType", () => {
  test("recognizes JS content types regardless of params/case", () => {
    expect(isJsContentType("application/javascript")).toBe(true);
    expect(isJsContentType("text/javascript; charset=UTF-8")).toBe(true);
    expect(isJsContentType("Application/X-JavaScript")).toBe(true);
    expect(isJsContentType(["text/javascript"])).toBe(true);
    expect(isJsContentType("text/x-javascript")).toBe(true);
    expect(isJsContentType("text/jscript")).toBe(true);
  });
  test("rejects non-JS content types", () => {
    expect(isJsContentType("text/html")).toBe(false);
    expect(isJsContentType("application/json")).toBe(false);
    expect(isJsContentType(undefined)).toBe(false);
    expect(isJsContentType("")).toBe(false);
  });
  test("does not pass standard content-type gating (JS is handled separately)", () => {
    expect(passesContentTypeGating("application/javascript", undefined, HTML_TYPES)).toBe(false);
    expect(passesContentTypeGating("text/javascript", undefined, HTML_TYPES)).toBe(false);
  });
});

// The type Chromium gives a page served with the header.
describe("baseContentType", () => {
  test.each<[string | string[] | undefined, string]>([
    ["Text/HTML; charset=utf-8", "text/html"],
    ["text/html(x)", "text/html"],
    ["text/html charset=utf-8", "text/html"],
    ["text/plain, text/html", "text/html"],
    ["text/html, text/plain", "text/plain"],
    ["text/html, */*", "text/html"],
    ["text/html, html", "text/html"],
    [["text/plain", "text/html"], "text/html"],
    [["text/html", "text/plain"], "text/plain"],
    ['text/plain;a=",", text/html', "text/html"],
    ['text/plain; a="x, text/html"', "text/plain"],
    ['text/plain; a="\\", text/html"', "text/plain"],
    ["*/*", ""],
    ["html", ""],
    [";text/html", ""],
    ["text / html", ""],
    ["unknown/unknown", ""],
    ["Application/Unknown; charset=utf-8", ""],
    ["", ""],
    [[], ""],
    [undefined, ""],
  ])("%j is %j", (header, type) => {
    expect(baseContentType(header)).toBe(type);
  });
});

describe("a body whose Content-Type names no type", () => {
  function isScanned(type: string, body: string, headers: Record<string, string> = {}) {
    const response = fakeResponse({
      code: 200,
      headers: { "Content-Type": type, ...headers },
      body,
    });
    const options = { checkJsResponseReflections: true, noSniffContentTypes: HTML_TYPES };
    return bodyScannable(response, options);
  }

  test.each(["*/*", "html", "unknown/unknown", ";text/html"])("%s: HTML is scanned", (type) => {
    for (const body of [
      "<html><p>a",
      "\n <!DOCTYPE HTML>",
      "<!-- a",
      "<P >a",
      "<h1>a",
      "<a href=b>",
    ]) {
      expect(isScanned(type, body)).toBe(true);
    }
  });

  test.each(["*/*", "html", "unknown/unknown", ";text/html"])("%s: text is not", (type) => {
    for (const body of ["Results for <b>a", `{"a":"<html>"}`, "<pre>a", "<html", "<custom>", ""]) {
      expect(isScanned(type, body)).toBe(false);
    }
  });

  test("nosniff leaves it text, and a named type is not sniffed", () => {
    expect(isScanned("*/*", "<html>", { "X-Content-Type-Options": "nosniff" })).toBe(false);
    expect(isScanned("text/plain", "<html>")).toBe(false);
    expect(isScanned("foo/bar", "<html>")).toBe(false);
    expect(isScanned("text/html", "a")).toBe(true);
  });
});

describe("passesContentTypeGating", () => {
  test("returns true for explicit html content-type", () => {
    expect(passesContentTypeGating("text/html; charset=UTF-8", undefined, HTML_TYPES)).toBe(true);
  });

  test("ignores white space around the type, as a browser does", () => {
    expect(passesContentTypeGating("text/html ; charset=utf-8", undefined, HTML_TYPES)).toBe(true);
    expect(passesContentTypeGating(" Text/HTML", "nosniff", HTML_TYPES)).toBe(true);
    expect(passesContentTypeGating("text / html", undefined, HTML_TYPES)).toBe(false);
  });

  test("returns true for xhtml+xml (html-like)", () => {
    expect(passesContentTypeGating("application/xhtml+xml", undefined, HTML_TYPES)).toBe(true);
  });

  test("returns true when content-type missing and no nosniff header (sniffable)", () => {
    expect(passesContentTypeGating(undefined, undefined, HTML_TYPES)).toBe(true);
    expect(passesContentTypeGating([], [], HTML_TYPES)).toBe(true);
  });

  test("returns false for non html-like type with nosniff present", () => {
    expect(passesContentTypeGating("application/json", "nosniff", HTML_TYPES)).toBe(false);
    // nosniff in list + mixed casing
    expect(passesContentTypeGating(["application/json"], ["X", "NoSnIfF"], HTML_TYPES)).toBe(false);
  });

  test("returns false for non html-like when nosniff absent (present non-html CT blocks)", () => {
    expect(passesContentTypeGating("application/json", undefined, HTML_TYPES)).toBe(false);
  });

  test("array inputs pick first non-empty CT value", () => {
    expect(passesContentTypeGating(["", "text/html"], undefined, HTML_TYPES)).toBe(true);
    // second element non html-like with CT present -> blocked
    expect(passesContentTypeGating(["   ", "application/json"], undefined, HTML_TYPES)).toBe(false);
  });

  test("nosniff detection is case-insensitive and comma tolerant", () => {
    expect(passesContentTypeGating("application/json", "X-NoSnIfF, something", HTML_TYPES)).toBe(
      false,
    );
  });
});
