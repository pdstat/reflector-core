import type { JsReader } from "#analysis/jsExpressions";
import { endsOperand } from "#analysis/jsTokens";

// The names that a destructuring pattern, or a plain parameter, gives parts of a value.

/** The name at token `at` gets what `path` leads to the value from. */
export interface PatternName {
  at: number;
  path: string[];
}

const OPEN_BRACE = "{";
const OPEN_BRACKET = "[";
const COLON = ":";
const REST = "...";
const MEMBER_START = /^(?:\.|\?\.|\[|\()$/;
const DECLARATION = /^(?:var|let|const)$/;

/** Where the pattern that ends at token `end` starts, in `{ a } = value` or `[a] = value`. */
export function patternStart({ script, toks }: JsReader, end: number): number | undefined {
  const open = script.partnerOf(end);
  if (open < 0 || open > end) {
    return undefined;
  }
  // After an operand, the bracket is a member: list[0] = value.
  const isMember = endsOperand(toks[open - 1]) && !DECLARATION.test(script.wordAt(open - 1));
  const isPattern = script.isAt(open, OPEN_BRACE) || (script.isAt(open, OPEN_BRACKET) && !isMember);
  return isPattern ? open : undefined;
}

/** The names that the pattern starting at token `start` gives an object holding the value. */
export function namesIn(reader: JsReader, start: number, path: string[]): PatternName[] {
  const { script } = reader;
  if (script.isWordAt(start)) {
    return MEMBER_START.test(script.punctAt(start + 1)) ? [] : [{ at: start, path }];
  }
  const close = script.partnerOf(start);
  const found: PatternName[] = [];
  let position = 0;
  for (let k = start + 1; k < close; k = script.expressionEnd(k) + 2) {
    found.push(
      ...namesInPart(reader, k, script.isAt(start, OPEN_BRACE) ? undefined : position, path),
    );
    position += 1;
  }
  return found;
}

// One part of a pattern: an item at `position` of an array's, or a property of an object's.
function namesInPart(
  reader: JsReader,
  k: number,
  position: number | undefined,
  path: string[],
): PatternName[] {
  const [wanted, ...rest] = path;
  if (position === undefined) {
    return namesInProperty(reader, k, path);
  }
  return wanted === String(position) ? namesIn(reader, k, rest) : [];
}

// `key`, `key: target` or `...rest`
function namesInProperty(reader: JsReader, k: number, path: string[]): PatternName[] {
  const { script } = reader;
  if (reader.isAt(k, REST)) {
    return namesIn(reader, k + 1, path);
  }
  const [wanted, ...rest] = path;
  const key = script.isWordAt(k) ? script.textAt(k) : reader.stringAt(k);
  const target = reader.isAt(k + 1, COLON) ? k + 2 : k;
  return key !== undefined && key === wanted ? namesIn(reader, target, rest) : [];
}
