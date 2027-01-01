import type { JsReader } from "#analysis/jsExpressions";

// The steps that widen the expression holding a value, or read into it, within one statement.

// The steps from an object to the value in it, besides property names: the text of a JSON
// block's element, what JSON.parse makes of it, and a tree of nodes parsed from the value.
export const TEXT = "\0text";
export const PARSED = "\0parsed";
export const NODES = "\0nodes";

export interface Flow {
  path: string[];
  /** The known text in front of the value in the string it is part of. */
  before: string;
  /** Something unknown is in front of it too. */
  isDynamic: boolean;
  isFollowed: boolean;
  isJsonInString: boolean;
}

/** The tokens of an expression that holds the value. */
export interface Expr {
  first: number;
  last: number;
  flow: Flow;
}

const NODE_STEPS = new Set<string | undefined>([TEXT, NODES]);
const TEXT_READS = new Set(["textContent", "innerHTML", "innerText", "text", "html"]);
const MARKUP_READS = new Set(["innerHTML", "outerHTML"]);
// What gives nodes of a tree from it.
const NODE_READS =
  /^(?:body|head|documentElement|(?:first|last)(?:Element)?Child|children|childNodes|cloneNode|querySelector(?:All)?|getElementById|item|\d+)$/;

/** The expression `first` to `last`, an object or an array that holds `expr` under `key`. */
export function wrapped(expr: Expr, key: string, first: number, last: number): Expr {
  return { first, last, flow: { ...expr.flow, path: [key, ...expr.flow.path] } };
}

/** "a" + value: the text in front of the value grows by what is known of the left operand. */
export function joined(reader: JsReader, expr: Expr): Expr | undefined {
  const end = expr.first - 2;
  const first = reader.operandStart(end);
  if (first === undefined || expr.flow.path.length > 0) {
    return undefined;
  }
  const text = first === end ? reader.stringAt(end) : undefined;
  const flow = {
    ...expr.flow,
    before: `${text ?? ""}${expr.flow.before}`,
    isDynamic: expr.flow.isDynamic || text === undefined,
  };
  return { first, last: expr.last, flow };
}

/** other || value */
export function chosen(reader: JsReader, expr: Expr): Expr | undefined {
  const first = reader.operandStart(expr.first - 2);
  return first === undefined ? undefined : { ...expr, first };
}

/** condition ? value : other */
export function branch(reader: JsReader, expr: Expr): Expr {
  const first = reader.expressionStart(expr.first - 2);
  return { ...expr, first, last: reader.script.expressionEnd(first) };
}

/** condition ? other : value, or { key: value } */
export function afterColon(reader: JsReader, expr: Expr): Expr | undefined {
  const colon = expr.first - 1;
  const question = reader.conditionOf(colon);
  if (question !== undefined) {
    return branch(reader, { ...expr, first: question + 1 });
  }
  const open = reader.script.bracketAround(colon);
  const key = reader.propertyAt(colon);
  return key !== undefined && isClosedObject(reader, open)
    ? wrapped(expr, key, open, reader.script.partnerOf(open))
    : undefined;
}

function isClosedObject(reader: JsReader, open: number): boolean {
  const isObject = reader.isAt(open, "{") && reader.script.isObjectLiteral(open);
  return isObject && reader.script.partnerOf(open) >= 0;
}

/** { value } */
export function shorthand(reader: JsReader, expr: Expr): Expr | undefined {
  const open = reader.script.bracketAround(expr.first);
  const isOneWord = expr.first === expr.last && reader.script.isWordAt(expr.first);
  const isName = isOneWord && !reader.isKey(expr.first);
  return isName && isClosedObject(reader, open)
    ? wrapped(expr, reader.script.textAt(expr.first), open, reader.script.partnerOf(open))
    : undefined;
}

/** append(...nodes) */
export function spread(_reader: JsReader, expr: Expr): Expr | undefined {
  return expr.flow.path[0] === NODES ? { ...expr, first: expr.first - 1 } : undefined;
}

/**
 * The expression with the members read after it, when they lead to the value. With
 * `isPartial`, a call may follow: the caller looks at what does.
 */
export function withMembers(reader: JsReader, expr: Expr, isPartial = false): Expr | undefined {
  let { last } = expr;
  let { path } = expr.flow;
  let member = reader.member(last);
  while (member) {
    const isNode = NODE_STEPS.has(path[0]);
    const rest = stepInto(path, member.key);
    if (!rest) {
      return undefined;
    }
    path = rest;
    last = isNode ? reader.callEnd(member.end) : member.end;
    member = reader.member(last);
  }
  const isCalled = reader.isAt(last + 1, "(") && !isPartial;
  return isCalled ? undefined : { first: expr.first, last, flow: { ...expr.flow, path } };
}

// What is left of the path once the member `key` is read; undefined off the path, or when the
// script computes the key. Any key of a list of nodes gives a node.
function stepInto(path: string[], key: string | undefined): string[] | undefined {
  const [head, ...rest] = path;
  if (key === undefined) {
    return head === NODES ? path : undefined;
  }
  if (head === NODES) {
    if (MARKUP_READS.has(key)) {
      return rest;
    }
    return NODE_READS.test(key) ? path : undefined;
  }
  const isOnPath = head === TEXT ? TEXT_READS.has(key) : head === key;
  return isOnPath ? rest : undefined;
}
