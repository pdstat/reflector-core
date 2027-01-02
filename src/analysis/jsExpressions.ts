import { isMemberAccess, isWord, type JsScript } from "#analysis/jsScript";
import { decodeJsString, endsOperand, isPunct, type Tok } from "#analysis/jsTokens";

// Reads the expressions around a token: what an operand, a member or an argument is, and
// whether a statement uses it as a value.

/** The member chain ending at a token: its words, and where it starts. */
export interface Chain {
  words: string[];
  start: number;
}

/** A member read: its name when it is a plain one, and its last token. */
export interface Member {
  key: string | undefined;
  end: number;
}

const NEW = "new";
const CONTROL_WORDS = new Set(["if", "while", "switch", "for", "with", "catch", "function"]);
const DECLARATIONS = new Set(["var", "let", "const"]);
const OPEN_PAREN = "(";
const CLOSE_PAREN = ")";
const OPEN_BRACKET = "[";
const OPEN_BRACE = "{";
const CLOSE_BRACE = "}";
const COMMA = ",";
const COLON = ":";
const QUESTION = "?";
const PLUS = "+";
const JOINS = new Set([PLUS, "||", "??"]);
const ENDS_EXPRESSION = /^[;,)\]}:]$/;
const STARTS_EXPRESSION = /^(?:=|\+=|\(|\[|\{|,|;|=>|:|\?)$/;
const PREFIX = /^(?:new|typeof|void|await|!|-|\+)$/;
const DIGITS = /^\d+$/;

export class JsReader {
  readonly toks: Tok[];

  constructor(readonly script: JsScript) {
    this.toks = script.toks;
  }

  isAt(k: number, text: string): boolean {
    return this.script.isAt(k, text);
  }

  /** The runtime value of a string token; undefined for any other token. */
  stringAt(k: number): string | undefined {
    const tok = this.toks[k];
    return tok?.kind === "str"
      ? decodeJsString(tok.text.slice(tok.from - tok.start, tok.to - tok.start))
      : undefined;
  }

  /** "document.body.innerHTML", "$('#x').html": words, "." and call groups, read leftwards. */
  chain(end: number): Chain {
    const words: string[] = [];
    let k = end;
    for (;;) {
      if (this.isAt(k, CLOSE_PAREN)) {
        const open = this.script.partnerOf(k);
        if (!this.script.isWordAt(open - 1)) {
          return { words, start: open < 0 ? k + 1 : open };
        }
        k = open - 1;
      }
      if (!this.script.isWordAt(k)) {
        return { words, start: k + 1 };
      }
      words.unshift(this.script.textAt(k));
      if (!isMemberAccess(this.toks[k - 1])) {
        return { words, start: this.withNew(k) };
      }
      k -= 2;
    }
  }

  private withNew(k: number): number {
    return isWord(this.toks[k - 1], NEW) ? k - 1 : k;
  }

  /** The first token of the operand ending at `end`, if one does. */
  operandStart(end: number): number | undefined {
    let k = end;
    while (endsOperand(this.toks[k]) && !this.isAt(k, CLOSE_BRACE)) {
      const open = this.script.partnerOf(k);
      if (open >= 0 && !endsOperand(this.toks[open - 1])) {
        return open;
      }
      if (open >= 0) {
        k = open - 1;
      } else if (isMemberAccess(this.toks[k - 1])) {
        k -= 2;
      } else {
        return this.withNew(k);
      }
    }
    return undefined;
  }

  // The last token of the operand starting at `first`; undefined when a method is called on a
  // template literal, which the tokens show as its last part.
  private operandEnd(first: number): number | undefined {
    let k = first;
    while (PREFIX.test(this.script.textAt(k))) {
      k += 1;
    }
    const isTemplateEnd = this.toks[k]?.closesTemplate === true;
    k = this.script.groupEnd(k);
    let next = this.afterPostfix(k);
    while (next !== undefined) {
      if (isTemplateEnd) {
        return undefined;
      }
      k = next;
      next = this.afterPostfix(k);
    }
    return k;
  }

  // The last token of the member read, index or call that follows token `k`, if one does.
  private afterPostfix(k: number): number | undefined {
    const next = k + 1;
    if (isMemberAccess(this.toks[next])) {
      return next + 1;
    }
    const isGroup = this.isAt(next, OPEN_PAREN) || this.isAt(next, OPEN_BRACKET);
    return isGroup ? this.script.groupEnd(next) : undefined;
  }

  /**
   * Whether the expression ending at token `last` is used as a value: not compared, tested,
   * called or computed on. `canJoin` tells whether a string may be added to it.
   */
  isValue(last: number, canJoin: boolean): boolean {
    let k = last + 1;
    while (JOINS.has(this.script.punctAt(k))) {
      const end = this.isAt(k, PLUS) && !canJoin ? undefined : this.operandEnd(k + 1);
      if (end === undefined) {
        return false;
      }
      k = end + 1;
    }
    const isEnd = k >= this.toks.length || ENDS_EXPRESSION.test(this.script.punctAt(k));
    return isEnd || this.startsStatement(k);
  }

  private startsStatement(k: number): boolean {
    const isBlock = this.toks[k]?.startsLine === true && /^[!{]$/.test(this.script.punctAt(k));
    return isBlock || this.script.breaksLine(k);
  }

  /** The first token of the expression holding token `k`, commas left out. */
  expressionStart(k: number): number {
    let j = k;
    while (j >= 0 && !this.isBeforeExpression(j)) {
      j = this.groupStart(j);
      if (this.script.breaksLine(j)) {
        return j;
      }
      j -= 1;
    }
    return j + 1;
  }

  private isBeforeExpression(k: number): boolean {
    const isOperatorWord = this.script.isWordAt(k) && !endsOperand(this.toks[k]);
    return isOperatorWord || STARTS_EXPRESSION.test(this.script.punctAt(k));
  }

  // The start of the group that closes at token `k`; `k` when none does.
  private groupStart(k: number): number {
    const open = this.script.partnerOf(k);
    return open >= 0 ? Math.min(open, k) : k;
  }

  /** The "?" whose ":" is at token `colon`, if that is a conditional expression's. */
  conditionOf(colon: number): number | undefined {
    let nested = 0;
    let j = colon - 1;
    while (j >= 0 && !/^[,;({[]$/.test(this.script.punctAt(j))) {
      if (this.isAt(j, QUESTION) && nested === 0) {
        return j;
      }
      nested += Number(this.isAt(j, COLON)) - Number(this.isAt(j, QUESTION));
      j = this.groupStart(j) - 1;
    }
    return undefined;
  }

  /** How many commas separate token `k` from the bracket at `open`. */
  positionIn(open: number, k: number): number {
    let commas = 0;
    let j = open + 1;
    while (j < k) {
      commas += Number(this.isAt(j, COMMA));
      j = this.script.groupEnd(j) + 1;
    }
    return commas;
  }

  /** The member read after token `end`, if one is. */
  member(end: number): Member | undefined {
    const isDotted = isMemberAccess(this.toks[end + 1]);
    const first = isDotted ? end + 2 : end + 1;
    if (isDotted && this.script.isWordAt(first)) {
      return { key: this.script.textAt(first), end: first };
    }
    const close = this.isAt(first, OPEN_BRACKET) ? this.script.partnerOf(first) : 0;
    if (close <= 0) {
      return undefined;
    }
    return { key: close === first + 2 ? this.keyAt(first + 1) : undefined, end: close };
  }

  /** The end of the call of the operand ending at token `k`; `k` when it is not called. */
  callEnd(k: number): number {
    return this.isAt(k + 1, OPEN_PAREN) ? this.script.groupEnd(k + 1) : k;
  }

  // The property name a string or a number token gives.
  private keyAt(k: number): string | undefined {
    const text = this.script.textAt(k);
    return DIGITS.test(text) ? text : this.stringAt(k);
  }

  /** The name of the property whose value follows the ":" at `colon`. */
  propertyAt(colon: number): string | undefined {
    const isFirst = this.isAt(colon - 2, OPEN_BRACE) || this.isAt(colon - 2, COMMA);
    const key = colon - 1;
    if (!isFirst) {
      return undefined;
    }
    return this.script.isWordAt(key) ? this.script.textAt(key) : this.stringAt(key);
  }

  /** Whether an assignment to the name at token `k` always runs when its block does. */
  isUnconditional(k: number): boolean {
    const before = k - 1;
    const isFirst = before < 0 || /^[;{}]$/.test(this.script.punctAt(before));
    if (isFirst || DECLARATIONS.has(this.script.wordAt(before))) {
      return true;
    }
    const open = this.isAt(before, CLOSE_PAREN) ? this.script.partnerOf(before) : 0;
    return this.script.breaksLine(k) && !CONTROL_WORDS.has(this.script.wordAt(open - 1));
  }

  /** Whether the "(" at token `open` calls what is in front of it. */
  isCall(open: number): boolean {
    const isControl = CONTROL_WORDS.has(this.script.wordAt(open - 1));
    return endsOperand(this.toks[open - 1]) && !isControl;
  }

  /** Whether the "(" at token `open` groups one expression, the one ending at `last`. */
  isGroup(open: number, last: number): boolean {
    const isWhole = this.script.expressionEnd(last) === this.script.partnerOf(open) - 1;
    return isWhole && !endsOperand(this.toks[open - 1]);
  }

  /** The second argument of the call whose "(" is at `open`, when it is a string. */
  secondArgument(open: number): string | undefined {
    const comma = this.script.expressionEnd(open + 1) + 1;
    return this.isAt(comma, COMMA) ? this.stringAt(comma + 1) : undefined;
  }

  /** Whether the word at token `k` is a key of an object literal, as in `{ key: 1 }`. */
  isKey(k: number): boolean {
    return isPunct(this.toks[k + 1], COLON) && /^[{,]$/.test(this.script.punctAt(k - 1));
  }
}
