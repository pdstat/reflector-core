// A param value a response holds escaped: as HTML entities, JS or JSON escapes, or one inside
// the other ("a&b" as "a&amp;b", "a\u0026b" or "a\u0026amp;b").

import type { ValueForm } from "#core/inputSource";
import { serverTextOf } from "#utils/text";

type Range = [number, number];

const HEX = 16;
const JS_BYTE_DIGITS = 2;
const JS_UNIT_DIGITS = 4;
const MAX_BYTE = 0xff;
const MAX_ASCII = 0x7f;
// As short a value as a decoded one may be: shorter ones match by chance.
const MIN_LENGTH = 4;
const UNESCAPED_RUN = /[a-z0-9]+/gi;
const NAMED: Record<string, string[]> = {
  "&": ["&amp;"],
  "<": ["&lt;"],
  ">": ["&gt;"],
  '"': ["&quot;"],
  "'": ["&apos;"],
};
const JS_LINE_BREAKS: Record<string, string> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

function entitiesOf(char: string): string[] {
  const code = char.codePointAt(0) ?? 0;
  const hex = code.toString(HEX);
  return [
    ...(NAMED[char] ?? []),
    `&#${String(code)};`,
    `&#0${String(code)};`,
    `&#x${hex};`,
    `&#x${hex.toUpperCase()};`,
  ];
}

function unitEscape(char: string, spell: (hex: string) => string): string {
  return char
    .split("")
    .map((unit) => `\\u${spell(unit.charCodeAt(0).toString(HEX).padStart(JS_UNIT_DIGITS, "0"))}`)
    .join("");
}

function jsEscapesOf(char: string): string[] {
  const code = char.codePointAt(0) ?? 0;
  const byte = code.toString(HEX).padStart(JS_BYTE_DIGITS, "0");
  return [
    unitEscape(char, (hex) => hex),
    unitEscape(char, (hex) => hex.toUpperCase()),
    ...(code <= MAX_BYTE ? [`\\x${byte}`, `\\x${byte.toUpperCase()}`] : []),
    ...(code <= MAX_ASCII ? [JS_LINE_BREAKS[char] ?? `\\${char}`] : []),
  ];
}

// Every spelling of a char.
function spellingsOf(char: string): string[] {
  const entities = entitiesOf(char);
  const nested = entities.flatMap((entity) => [`\\${entity}`, `\\u0026${entity.slice(1)}`]);
  return [...nested, ...entities, ...jsEscapesOf(char), char];
}

function charsOf(value: string): string[][] {
  const known = new Map<string, string[]>();
  return Array.from(value, (char) => {
    const spellings = known.get(char) ?? (/^[a-z0-9]$/i.test(char) ? [char] : spellingsOf(char));
    known.set(char, spellings);
    return spellings;
  });
}

// Reads `chars` in `text` from `from`, each in any spelling: the furthest offset past them, or
// undefined. All readings are followed: "\\&" is "\" and "&", or "&" escaped.
function readForward(text: string, from: number, chars: string[][]): number | undefined {
  let offsets = new Set([from]);
  for (const spellings of chars) {
    const past = new Set<number>();
    for (const offset of offsets) {
      const read = spellings.filter((form) => text.startsWith(form, offset));
      read.forEach((form) => past.add(offset + form.length));
    }
    if (past.size === 0) {
      return undefined;
    }
    offsets = past;
  }
  return Math.max(...offsets);
}

// As readForward, back from `until`, for chars last to first: the first offset of them.
function readBackward(text: string, until: number, chars: string[][]): number | undefined {
  let offsets = new Set([until]);
  for (const spellings of chars) {
    const past = new Set<number>();
    for (const offset of offsets) {
      const read = spellings.filter((form) => text.endsWith(form, offset));
      read.forEach((form) => past.add(offset - form.length));
    }
    if (past.size === 0) {
      return undefined;
    }
    offsets = past;
  }
  return Math.min(...offsets);
}

// A value as a search reads it: its longest run that no encoder touches, which an indexOf
// finds, and the chars on each side of it, those before it last to first.
interface Needle {
  run: string;
  before: string[][];
  after: string[][];
}

function needleOf(value: string): Needle | undefined {
  let run = "";
  let start = 0;
  for (const match of value.matchAll(UNESCAPED_RUN)) {
    if (match[0].length > run.length) {
      run = match[0];
      start = match.index;
    }
  }
  if (value.length < MIN_LENGTH || run.length === 0 || run === value) {
    return undefined;
  }
  return {
    run,
    before: charsOf(value.slice(0, start)).reverse(),
    after: charsOf(value.slice(start + run.length)),
  };
}

// The copy whose run stands at `runAt`, if the rest of the value is around it.
function copyAt(text: string, runAt: number, { run, before, after }: Needle): Range | undefined {
  const end = readForward(text, runAt + run.length, after);
  const start = end === undefined ? undefined : readBackward(text, runAt, before);
  return start === undefined || end === undefined ? undefined : [start, end];
}

function copiesOf(text: string, value: string): Range[] {
  const needle = needleOf(value);
  const copies: Range[] = [];
  let runAt = needle ? text.indexOf(needle.run) : -1;
  while (needle && runAt !== -1) {
    const copy = copyAt(text, runAt, needle);
    if (copy) {
      copies.push(copy);
    }
    runAt = text.indexOf(needle.run, runAt + 1);
  }
  return withoutOverlap(copies);
}

/**
 * Where a response holds a param value, escaped, raw and as sent, in order; none when no copy
 * is escaped. `form` is how the server reads the value.
 */
export function findEscapedCopies(text: string, value: string, form: ValueForm): Range[] {
  const read = serverTextOf(value, form);
  const copies = copiesOf(text, read);
  if (copies.every(([start, end]) => end - start === read.length)) {
    return [];
  }
  return value === read ? copies : withoutOverlap([...copies, ...copiesOf(text, value)]);
}

// The longest of the ranges at one start: "&a" also reads as the start of "&amp;a".
function withoutOverlap(ranges: Range[]): Range[] {
  const out: Range[] = [];
  for (const range of [...ranges].sort((left, right) => left[0] - right[0] || right[1] - left[1])) {
    if (range[0] >= (out.at(-1)?.[1] ?? 0)) {
      out.push(range);
    }
  }
  return out;
}

/** `text` with each range replaced by `plain`, and where the replacements then stand. */
export function withPlainCopies(
  text: string,
  ranges: readonly Range[],
  plain: string,
): { text: string; ranges: Range[] } {
  let out = "";
  let from = 0;
  const moved: Range[] = [];
  for (const [start, end] of ranges) {
    out += text.slice(from, start);
    moved.push([out.length, out.length + plain.length]);
    out += plain;
    from = end;
  }
  return { text: out + text.slice(from), ranges: moved };
}
