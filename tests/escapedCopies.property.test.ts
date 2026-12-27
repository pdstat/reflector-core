import type { ValueForm } from "#core/inputSource";
import { findEscapedCopies, withPlainCopies } from "#utils/escapedCopies";
import { fc, test } from "@fast-check/vitest";

// docs/adr/0010, property 4, for values a page holds escaped.

const VERBATIM: ValueForm = "verbatim";

const NAMED: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#039;",
};

function html(text: string): string {
  return text.replace(/[&<>"']/g, (char) => NAMED[char] ?? char);
}

function numericHtml(text: string): string {
  return text.replace(/[^a-z0-9]/giu, (char) => `&#x${(char.codePointAt(0) ?? 0).toString(16)};`);
}

function decimalHtml(text: string): string {
  return text.replace(/[^a-z0-9]/giu, (char) => `&#${String(char.codePointAt(0) ?? 0)};`);
}

function unicode(text: string): string {
  return text.replace(
    /[^a-z0-9]/gi,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function phpJson(text: string): string {
  return JSON.stringify(text).slice(1, -1).replace(/\//g, "\\/");
}

function addSlashes(text: string): string {
  return text.replace(/[\\'"]/g, "\\$&");
}

const ENCODERS = [
  html,
  numericHtml,
  decimalHtml,
  unicode,
  phpJson,
  addSlashes,
  (text: string) => html(phpJson(text)),
  (text: string) => phpJson(html(text)),
  (text: string) => html(text).replace(/&/g, "\\u0026"),
];

const CHARS = [
  "a",
  "b",
  "7",
  "&",
  "<",
  ">",
  '"',
  "'",
  "/",
  "\\",
  "=",
  ":",
  "-",
  "é",
  "😀",
  " ",
  "\n",
];
const value = fc
  .string({ unit: fc.constantFrom(...CHARS), minLength: 4 })
  .filter((text) => /[a-z0-9]/i.test(text));
// Filler with none of the value's letters, so that every copy is one the test put there.
const filler = fc.string({ unit: fc.constantFrom("z", "&", "\\", ";", "<", '"') });

test.prop([value, fc.constantFrom(...ENCODERS), filler, filler, filler])(
  "every copy an encoder wrote is found where it stands",
  (text, encode, before, between, after) => {
    const copy = encode(text);
    fc.pre(copy !== text);
    const page = `${before}z${copy}z${between}z${text}z${after}`;
    const ranges = findEscapedCopies(page, text, VERBATIM);
    expect(ranges.map(([start, end]) => page.slice(start, end))).toEqual([copy, text]);
  },
);

test.prop([value, filler, filler])(
  "a page with raw copies only has none",
  (text, before, after) => {
    expect(findEscapedCopies(`${before}z${text}z${after}`, text, VERBATIM)).toEqual([]);
  },
);

test.prop([value, fc.string(), fc.constantFrom<ValueForm>("plus", "percent", "verbatim")])(
  "ranges stand in order in any text",
  (text, page, form) => {
    const ranges = findEscapedCopies(page + text + page, text, form);
    let previousEnd = 0;
    for (const [start, end] of ranges) {
      expect(start).toBeGreaterThanOrEqual(previousEnd);
      expect(end).toBeGreaterThan(start);
      previousEnd = end;
    }
  },
);

test.prop([value, fc.constantFrom(...ENCODERS), filler, filler])(
  "plain copies stand where the ranges say, and the rest of the text is kept",
  (text, encode, before, after) => {
    const copy = encode(text);
    fc.pre(copy !== text);
    const page = `${before}z${copy}z${after}`;
    const plain = withPlainCopies(page, findEscapedCopies(page, text, VERBATIM), "word");
    expect(plain.text).toBe(`${before}zwordz${after}`);
    expect(plain.ranges).toEqual([[before.length + 1, before.length + 1 + "word".length]]);
  },
);
