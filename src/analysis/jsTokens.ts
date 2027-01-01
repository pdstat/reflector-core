import type { EngineHooks } from "#core/hooks";
import { decodeCodePointEscape } from "#utils/decode";
import { Pacer } from "#utils/pacer";

// A token-level reading of JavaScript: no parser dependency. Strings, words, punctuation and
// regex literals. A template literal reads as the concatenation it is: `a${b}c` gives the
// tokens of "a" + (b) + "c".

export interface Tok {
  kind: "str" | "word" | "punct" | "regex";
  text: string;
  start: number;
  end: number;
  /** Where the source of a string's content starts and ends. */
  from: number;
  to: number;
  /** A line break comes before it, so it may start a statement. */
  startsLine: boolean;
  /** The last part of a template literal that has substitutions. */
  closesTemplate?: true;
}

// Punctuation that is always a token by itself, read without trying the pattern below.
const SINGLE_PUNCT = new Set(["(", ")", "{", "}", "[", "]", ",", ";", ":", "*", "-", "<", ">"]);
const PUNCT = /\.\.\.|[=!]==?|=>|\+=|&&|\|\||\?\?|\?\.|[^]/y;

// Read from their lastIndex on, so no token copies the rest of the script.
const WORD = /[\w$]+/y;
const SPACES = /\s+/y;
const LINE_END = /[\n\r\u2028\u2029]/g;
const HAS_LINE_END = /[\n\r\u2028\u2029]/;
const REGEX_LITERAL = /\/(?:[^/\\[\n\r]|\\[^\n\r]|\[(?:[^\]\\\n\r]|\\[^\n\r])*\])+\/[a-z]*/y;
// Tokens between looks at the clock.
export const STEPS_PER_PAUSE = 500;

const BACKSLASH = "\\";
const SLASH = "/";
const STAR = "*";
const BACKTICK = "`";
const SUBSTITUTION = "${";
const CLOSE_BRACE = "}";
const BRACES = new Set(["{", CLOSE_BRACE]);
const PLUS = "+";
const STRING_QUOTES = new Set(['"', "'"]);
export const CLOSERS: ReadonlySet<string> = new Set([")", "]", CLOSE_BRACE]);

// Words an expression follows; after any other word a "/" divides and a "(" calls.
const OPERATOR_WORDS = new Set([
  "return",
  "typeof",
  "case",
  "in",
  "of",
  "delete",
  "void",
  "throw",
  "new",
  "else",
  "do",
  "instanceof",
  "yield",
  "await",
]);

export function isPunct(tok: Tok | undefined, text: string): boolean {
  return tok?.kind === "punct" && tok.text === text;
}

/** Whether an operand can end at the token: what follows it is then an operator. */
export function endsOperand(tok: Tok | undefined): boolean {
  if (tok === undefined) {
    return false;
  }
  if (tok.kind === "punct") {
    return CLOSERS.has(tok.text);
  }
  return tok.kind !== "word" || !OPERATOR_WORDS.has(tok.text);
}

// What a string or a template may end at, and the backslash that escapes one of them.
const STRING_STOPS = new Map([
  ['"', /["\\]/g],
  ["'", /['\\]/g],
  [BACKTICK, /[`\\]|\$\{/g],
]);

// Where the content that starts at `from` stops: its closing quote or, in a template, "${".
function contentEnd(src: string, from: number, quote: string): number {
  const stops = STRING_STOPS.get(quote);
  let match: RegExpExecArray | null | undefined;
  let next = from;
  do {
    match = execFrom(stops, src, next);
    next = (match?.index ?? src.length) + 2;
  } while (match?.[0] === BACKSLASH);
  return match?.index ?? src.length;
}

function execFrom(pattern: RegExp | undefined, src: string, i: number): RegExpExecArray | null {
  if (!pattern) {
    return null;
  }
  pattern.lastIndex = i;
  return pattern.exec(src);
}

function skipComment(src: string, i: number): number {
  if (src[i + 1] === SLASH) {
    return execFrom(LINE_END, src, i)?.index ?? src.length;
  }
  const close = src.indexOf("*/", i + 2);
  return close < 0 ? src.length : close + 2;
}

// Where whitespace or a comment starting at `i` ends, if one starts there.
function skipEnd(src: string, i: number): number | undefined {
  const isComment = src[i] === SLASH && (src[i + 1] === SLASH || src[i + 1] === STAR);
  return isComment ? skipComment(src, i) : matchEnd(SPACES, src, i);
}

function matchEnd(pattern: RegExp, src: string, i: number): number | undefined {
  pattern.lastIndex = i;
  return pattern.test(src) ? pattern.lastIndex : undefined;
}

class Lexer {
  readonly toks: Tok[] = [];
  private i = 0;
  private startsLine = false;
  // For each template substitution being read, the braces open inside it.
  private readonly substitutions: number[] = [];

  constructor(private readonly src: string) {}

  /** Reads one token, or what separates two. False at the end of the source. */
  step(): boolean {
    const char = this.src[this.i];
    if (char === undefined) {
      return false;
    }
    const wordEnd = SINGLE_PUNCT.has(char) ? undefined : matchEnd(WORD, this.src, this.i);
    if (wordEnd !== undefined) {
      this.push("word", wordEnd);
    } else if (SINGLE_PUNCT.has(char) || !this.skips()) {
      this.token(char);
    }
    return true;
  }

  // Skips white space or a comment. False when neither comes next.
  private skips(): boolean {
    const end = skipEnd(this.src, this.i);
    if (end === undefined) {
      return false;
    }
    this.startsLine ||= HAS_LINE_END.test(this.src.slice(this.i, end));
    this.i = end;
    return true;
  }

  private token(char: string): void {
    if (STRING_QUOTES.has(char)) {
      const close = contentEnd(this.src, this.i + 1, char);
      this.push("str", Math.min(close + 1, this.src.length), close);
    } else if (char === BACKTICK) {
      this.templateText();
    } else {
      this.operator(char);
    }
  }

  private operator(char: string): void {
    const regexEnd =
      char === SLASH && !endsOperand(this.toks[this.toks.length - 1])
        ? matchEnd(REGEX_LITERAL, this.src, this.i)
        : undefined;
    if (regexEnd !== undefined) {
      this.push("regex", regexEnd);
      return;
    }
    if (this.closesSubstitution(char)) {
      this.mark(")");
      this.mark(PLUS);
      this.templateText();
      return;
    }
    const end = SINGLE_PUNCT.has(char) ? undefined : matchEnd(PUNCT, this.src, this.i);
    this.push("punct", end ?? this.i + 1);
  }

  private closesSubstitution(char: string): boolean {
    const last = this.substitutions.length - 1;
    const depth = this.substitutions[last];
    if (depth === undefined || !BRACES.has(char)) {
      return false;
    }
    if (char === CLOSE_BRACE && depth === 0) {
      this.substitutions.pop();
      return true;
    }
    this.substitutions[last] = depth + (char === CLOSE_BRACE ? -1 : 1);
    return false;
  }

  // The template text from a backtick, or from the "}" of a substitution, on.
  private templateText(): void {
    const isFirst = this.src[this.i] === BACKTICK;
    const stop = contentEnd(this.src, this.i + 1, BACKTICK);
    if (this.src[stop] === BACKTICK || stop >= this.src.length) {
      this.push("str", Math.min(stop + 1, this.src.length), stop);
      const tok = this.toks[this.toks.length - 1];
      if (tok && !isFirst) {
        tok.closesTemplate = true;
      }
      return;
    }
    this.push("str", stop + SUBSTITUTION.length, stop);
    this.mark(PLUS);
    this.mark("(");
    this.substitutions.push(0);
  }

  private push(kind: Tok["kind"], end: number, contentStop: number = end): void {
    const { i: start } = this;
    this.toks.push({
      kind,
      text: this.src.slice(start, end),
      start,
      end,
      from: kind === "str" ? start + 1 : start,
      to: contentStop,
      startsLine: this.startsLine,
    });
    this.startsLine = false;
    this.i = end;
  }

  // An operator of the concatenation a template literal stands for; it has no source text.
  private mark(text: string): void {
    const { i: start } = this;
    this.toks.push({
      kind: "punct",
      text,
      start,
      end: start,
      from: start,
      to: start,
      startsLine: false,
    });
  }
}

/** The tokens of a script; whitespace and comments are left out. */
export async function tokenizeJs(src: string, hooks: EngineHooks): Promise<Tok[]> {
  const lexer = new Lexer(src);
  const pacer = new Pacer(hooks);
  let steps = 0;
  while (lexer.step()) {
    steps += 1;
    if (steps % STEPS_PER_PAUSE === 0) {
      await pacer.pause();
    }
  }
  return lexer.toks;
}

/** The index of the string token whose content holds `index`, or -1. */
export function literalAt(toks: Tok[], index: number): number {
  let low = 0;
  let high = toks.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((toks[middle]?.from ?? 0) <= index) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const tok = toks[low - 1];
  return tok?.kind === "str" && index < tok.to ? low - 1 : -1;
}

/** The source text of a string literal, before a value in it and in whole. */
export interface LiteralSource {
  before: string;
  whole: string;
}

/**
 * The source of the string literal that holds `index`: what a browser decodes into the
 * runtime string around the value. With `isJson` that string is JSON, and the literal is the
 * one inside it.
 */
export async function literalAround(
  script: string,
  index: number,
  hooks: EngineHooks,
  isJson = false,
): Promise<LiteralSource | undefined> {
  const toks = await tokenizeJs(script, hooks);
  const literal = toks[literalAt(toks, index)];
  if (!literal) {
    return undefined;
  }
  const before = script.slice(literal.from, index);
  const whole = script.slice(literal.from, literal.to);
  return isJson
    ? literalAround(decodeJsString(whole), decodeJsString(before).length, hooks)
    : { before, whole };
}

// The runtime value of JS string literal source text: escapes decoded.
export function decodeJsString(raw: string): string {
  return raw.replace(
    /\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|([0-7]{1,3})|([\s\S]))/g,
    (
      match: string,
      ...groups: [
        string | undefined,
        string | undefined,
        string | undefined,
        string | undefined,
        string,
      ]
    ) => {
      const [hex, brace, uni, oct, char] = groups;
      if (brace) {
        return decodeCodePointEscape(match, brace);
      }
      const code = hex ?? uni;
      if (code) {
        return String.fromCharCode(parseInt(code, 16));
      }
      if (oct) {
        return String.fromCharCode(parseInt(oct, 8));
      }
      const named: Record<string, string> = {
        n: "\n",
        r: "\r",
        t: "\t",
        b: "\b",
        f: "\f",
        v: "\v",
        "\n": "",
        "\r": "",
      };
      return named[char] ?? char;
    },
  );
}
