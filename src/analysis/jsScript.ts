import type { EngineHooks } from "#core/hooks";
import {
  CLOSERS,
  endsOperand,
  isPunct,
  STEPS_PER_PAUSE,
  tokenizeJs,
  type Tok,
} from "#analysis/jsTokens";
import { Pacer } from "#utils/pacer";

// The bracket, scope and function structure of a script, read from its tokens. It tells two
// variables of one name apart, which minified code is full of.

/** The scope of a name that every script shares. Other scopes are numbered within a script. */
export const GLOBAL = -1;
const ROOT = 0;

// What a scope belongs to. A `var` is bound in the nearest one that is no block; an arrow
// function and a block have the `this` around them.
type ScopeKind = "script" | "function" | "arrow" | "class" | "block";

interface Scope {
  parent: number;
  close: number;
  kind: ScopeKind;
  names: Set<string>;
}

/** A function whose calls can be followed into its body. */
export interface JsFunction {
  scope: number;
  params: Array<string | undefined>;
  /** The token its body starts at. */
  body: number;
}

// Where the parts of a function are: the range of its parameters, its first and last tokens,
// and the token its body starts at.
interface FunctionHead {
  params: [number, number];
  start: number;
  body: number;
  end: number;
  kind: ScopeKind;
}

/** A name or a property of one, such as `app.render`: its path, and the token of its base. */
export interface DottedName {
  path: string[];
  base: number;
}

const FUNCTION_KINDS: ReadonlySet<ScopeKind> = new Set(["function", "arrow"]);
const THIS_KINDS: ReadonlySet<ScopeKind> = new Set(["function", "class"]);
const NONE = -1;
const OPENERS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };
const OPENER_SET: ReadonlySet<string> = new Set(Object.values(OPENERS));
const GLOBAL_OBJECTS = new Set(["window", "self", "globalThis"]);
const CONTROL_WORDS = new Set(["if", "for", "while", "switch", "with"]);
const DECLARATIONS = new Set(["var", "let", "const"]);
const LINE_CONTINUERS = new Set(["in", "instanceof"]);
const CATCH = "catch";
const FUNCTION = "function";
const CLASS = "class";
const CONSTRUCTOR = "constructor";
const VAR = "var";
const THIS = "this";
const ARROW = "=>";
const OPEN_PAREN = "(";
const OPEN_BRACE = "{";
const COMMA = ",";
const COLON = ":";
const ASSIGN = "=";
const DOT = ".";
const REST = "...";

export function isWord(tok: Tok | undefined, text: string): boolean {
  return tok?.kind === "word" && tok.text === text;
}

export function isMemberAccess(tok: Tok | undefined): boolean {
  return isPunct(tok, DOT) || isPunct(tok, "?.");
}

/** A script's tokens with the bracket that closes, opens or encloses each. */
export class JsScript {
  /** The functions reached by each name, such as `show` or `app.render`. */
  readonly functions = new Map<string, Array<JsFunction & { name: DottedName }>>();
  /** Every function, by its last token. */
  readonly functionsByEnd = new Map<number, JsFunction>();
  /** Where each word stands. */
  readonly words = new Map<string, number[]>();
  private readonly scopes: Scope[];
  private readonly scopeOf: number[] = [];
  private scopesRead: Promise<void> | undefined;

  private constructor(
    readonly toks: Tok[],
    private readonly partner: number[],
    private readonly enclosing: number[],
    private readonly isModule: boolean,
  ) {
    this.scopes = [{ parent: GLOBAL, close: toks.length, kind: "script", names: new Set() }];
  }

  static async read(text: string, isModule: boolean, hooks: EngineHooks): Promise<JsScript> {
    const toks = await tokenizeJs(text, hooks);
    const partner: number[] = [];
    const enclosing: number[] = [];
    const open: number[] = [];
    const pacer = new Pacer(hooks);
    for (const [k, tok] of toks.entries()) {
      if (k % STEPS_PER_PAUSE === 0) {
        await pacer.pause();
      }
      const bracket = tok.kind === "punct" ? tok.text : "";
      partner.push(NONE);
      if (CLOSERS.has(bracket)) {
        pairUp(toks, open, partner, k);
      }
      enclosing.push(open[open.length - 1] ?? NONE);
      if (OPENER_SET.has(bracket)) {
        open.push(k);
      }
    }
    return new JsScript(toks, partner, enclosing, isModule);
  }

  /** Reads the scopes, functions and words once; the lookups below need them. */
  readScopes(hooks: EngineHooks): Promise<void> {
    this.scopesRead ??= this.buildScopes(hooks);
    return this.scopesRead;
  }

  /** The bracket that the one at token `k` pairs with, or -1. */
  partnerOf(k: number): number {
    return this.partner[k] ?? NONE;
  }

  /** The bracket around token `k`, or -1. */
  bracketAround(k: number): number {
    return this.enclosing[k] ?? NONE;
  }

  /** The end of the group that opens at token `k`; `k` when none does. */
  groupEnd(k: number): number {
    return Math.max(this.partnerOf(k), k);
  }

  isAt(k: number, text: string): boolean {
    return isPunct(this.toks[k], text);
  }

  textAt(k: number): string {
    return this.toks[k]?.text ?? "";
  }

  /** The operator or bracket at token `k`, or "". */
  punctAt(k: number): string {
    return this.toks[k]?.kind === "punct" ? this.textAt(k) : "";
  }

  isWordAt(k: number): boolean {
    return this.toks[k]?.kind === "word";
  }

  /** The word at token `k`, or "". */
  wordAt(k: number): string {
    return this.isWordAt(k) ? this.textAt(k) : "";
  }

  /** The scope that binds the name used at token `k`. */
  resolve(name: string, k: number): number {
    if (name === THIS) {
      return this.thisScope(k);
    }
    let scope = this.scopeAt(k);
    while (scope > ROOT) {
      if (this.scopes[scope]?.names.has(name) === true) {
        return scope;
      }
      scope = this.parentOf(scope);
    }
    return this.isModule && this.scopes[ROOT]?.names.has(name) === true ? ROOT : GLOBAL;
  }

  // The methods of a class share a `this`; any other function is taken to have its own.
  private thisScope(k: number): number {
    const own = this.nearest(this.scopeAt(k), THIS_KINDS);
    const parent = this.parentOf(own);
    return this.scopes[parent]?.kind === "class" ? parent : own;
  }

  private parentOf(scope: number): number {
    return this.scopes[scope]?.parent ?? GLOBAL;
  }

  // The nearest scope of one of the kinds, `from` included; the script's when there is none.
  private nearest(from: number, kinds: ReadonlySet<ScopeKind>): number {
    let scope = from;
    while (scope > ROOT && !kinds.has(this.scopes[scope]?.kind ?? "script")) {
      scope = this.parentOf(scope);
    }
    return scope;
  }

  /** The scope of the function that holds token `k`, or the script's. */
  functionScopeAt(k: number): number {
    return this.nearest(this.scopeAt(k), FUNCTION_KINDS);
  }

  scopeAt(k: number): number {
    return this.scopeOf[k] ?? ROOT;
  }

  /** Whether the scope `inner` is `outer` or inside it. */
  isWithin(inner: number, outer: number): boolean {
    let scope = inner;
    while (scope > outer) {
      scope = this.parentOf(scope);
    }
    return scope === outer;
  }

  /** Whether a statement starts at token `k` only because a line does. */
  breaksLine(k: number): boolean {
    const tok = this.toks[k];
    return (
      tok?.startsLine === true &&
      tok.kind === "word" &&
      !LINE_CONTINUERS.has(tok.text) &&
      endsOperand(this.toks[k - 1])
    );
  }

  /** The last token of the expression that holds token `k`, commas left out. */
  expressionEnd(k: number): number {
    let j = k;
    while (j < this.toks.length && !this.endsBefore(j, k)) {
      j = this.groupEnd(j) + 1;
    }
    return j - 1;
  }

  private endsBefore(j: number, start: number): boolean {
    const punct = this.punctAt(j);
    return /^[,;)\]}]$/.test(punct) || (j > start && this.breaksLine(j));
  }

  /** The plain name ending at token `end` (`a.b.c`), a leading `window.` left out. */
  dottedName(end: number): DottedName | undefined {
    const path: string[] = [];
    let k = end;
    while (this.isWordAt(k)) {
      path.unshift(this.textAt(k));
      if (!isMemberAccess(this.toks[k - 1])) {
        return withoutWindow({ path, base: k });
      }
      k -= 2;
    }
    return undefined;
  }

  /** Whether the word at `k` is a property of the global object, as in `window.name`. */
  isOnGlobalObject(k: number): boolean {
    const owner = k - 2;
    return (
      isMemberAccess(this.toks[k - 1]) &&
      GLOBAL_OBJECTS.has(this.textAt(owner)) &&
      !isMemberAccess(this.toks[owner - 1])
    );
  }

  private async buildScopes(hooks: EngineHooks): Promise<void> {
    const pacer = new Pacer(hooks);
    const bodies = new Set<number>();
    let current = ROOT;
    for (const k of this.toks.keys()) {
      if (k % STEPS_PER_PAUSE === 0) {
        await pacer.pause();
      }
      while (current > ROOT && k > (this.scopes[current]?.close ?? ROOT)) {
        current = this.parentOf(current);
      }
      current = this.scopeFrom(k, current, bodies);
      this.scopeOf.push(current);
      if (this.isWordAt(k)) {
        this.readWord(this.textAt(k), k, current);
      }
    }
  }

  // The scope token `k` is in: a new one when a function or a block starts there.
  private scopeFrom(k: number, current: number, bodies: Set<number>): number {
    const head = this.functionAt(k);
    if (head) {
      const scope = this.open(current, head.end, head.kind);
      bodies.add(head.body);
      this.addFunction(head, scope, current);
      return scope;
    }
    const isBlock = isPunct(this.toks[k], OPEN_BRACE) && !bodies.has(k) && !this.isObjectLiteral(k);
    return isBlock ? this.open(current, this.partnerOf(k), this.blockKind(k)) : current;
  }

  private blockKind(brace: number): ScopeKind {
    return this.classBefore(brace) === undefined ? "block" : "class";
  }

  // The `class` whose body the brace opens: its name, or the class it extends, is in between.
  private classBefore(brace: number): number | undefined {
    let k = brace - 1;
    while (this.toks[k]?.kind === "word" || isMemberAccess(this.toks[k])) {
      if (isWord(this.toks[k], CLASS)) {
        return k;
      }
      k -= 1;
    }
    return undefined;
  }

  /** Whether the brace at `k` opens an object literal or a destructuring pattern. */
  isObjectLiteral(k: number): boolean {
    const before = this.toks[k - 1];
    return (
      before !== undefined && !endsOperand(before) && !/^(?:;|\{|=>|else|do)$/.test(before.text)
    );
  }

  private open(parent: number, close: number, kind: ScopeKind): number {
    const end = close < 0 ? this.toks.length : close;
    this.scopes.push({ parent, close: end, kind, names: new Set() });
    return this.scopes.length - 1;
  }

  // The function, or `catch` clause, whose parameters start at token `k`.
  private functionAt(k: number): FunctionHead | undefined {
    if (this.isWordAt(k) && this.isAt(k + 1, ARROW)) {
      return this.headOf(k, [k, k], k + 2, "arrow");
    }
    const close = this.isAt(k, OPEN_PAREN) ? this.partnerOf(k) : NONE;
    if (close < 0) {
      return undefined;
    }
    const params: [number, number] = [k + 1, close - 1];
    if (this.isAt(close + 1, ARROW)) {
      return this.headOf(k, params, close + 2, "arrow");
    }
    const isFunction = this.isAt(close + 1, OPEN_BRACE) && this.isFunctionWord(k - 1);
    return isFunction ? this.wordyHead(k, params, close + 1) : undefined;
  }

  // function name(a) {, function (a) {, name(a) { or catch (a) {
  private wordyHead(paren: number, params: [number, number], body: number): FunctionHead {
    const start = this.wordAt(paren - 2) === FUNCTION ? paren - 2 : paren - 1;
    const kind = this.wordAt(paren - 1) === CATCH ? "block" : "function";
    return this.headOf(start, params, body, kind);
  }

  private headOf(
    start: number,
    params: [number, number],
    body: number,
    kind: ScopeKind,
  ): FunctionHead {
    const close = this.isAt(body, OPEN_BRACE) ? this.partnerOf(body) : NONE;
    return { params, start, body, end: close < 0 ? this.expressionEnd(body) : close, kind };
  }

  // Whether the token in front of "(" names a function: `if (a) {` has the same shape.
  private isFunctionWord(k: number): boolean {
    const isGenerator = this.isAt(k, "*") && this.wordAt(k - 1) === FUNCTION;
    return isGenerator || (this.isWordAt(k) && !CONTROL_WORDS.has(this.textAt(k)));
  }

  private addFunction(head: FunctionHead, scope: number, outer: number): void {
    const { start, body, end } = head;
    const made: JsFunction = { scope, params: this.readParams(head.params, scope), body };
    this.functionsByEnd.set(end, made);
    const isNamed = this.wordAt(start) === FUNCTION && this.isWordAt(start + 1);
    if (isNamed && !this.isOperand(start)) {
      this.scopes[outer]?.names.add(this.wordAt(start + 1));
    }
    const name = isNamed ? this.dottedName(start + 1) : this.assignedName(start);
    if (name) {
      addTo(this.functions, name.path.join(DOT), { ...made, name });
    }
  }

  // Whether token `k` stands where a value is expected, as after "=" or "(".
  private isOperand(k: number): boolean {
    const before = this.toks[k - 1];
    return before?.kind === "punct" && !/^[;{})]$/.test(before.text);
  }

  // The name a value starting at token `k` is given: `name = value`, a class's name for its
  // constructor, or `name.key` for a property or a method of an object literal given to a name.
  private assignedName(k: number): DottedName | undefined {
    if (this.isAt(k - 1, ASSIGN)) {
      return this.dottedName(k - 2);
    }
    const around = this.bracketAround(k);
    if (this.wordAt(k) === CONSTRUCTOR) {
      const ofClass = this.classBefore(around);
      return ofClass === undefined ? undefined : this.dottedName(ofClass + 1);
    }
    return this.propertyName(this.isAt(k - 1, COLON) ? k - 2 : k, around);
  }

  // The name of the property with its key at token `key`, in an object literal given to a name.
  private propertyName(key: number, literal: number): DottedName | undefined {
    const isGiven = this.isAt(literal, OPEN_BRACE) && this.isAt(literal - 1, ASSIGN);
    const holder = isGiven && this.isWordAt(key) ? this.dottedName(literal - 2) : undefined;
    return holder && { path: [...holder.path, this.textAt(key)], base: holder.base };
  }

  // Binds the parameters in their scope, and gives the plain ones by position.
  private readParams(range: [number, number], scope: number): Array<string | undefined> {
    const [first, last] = range;
    const params: Array<string | undefined> = [];
    let k = first;
    while (k <= last) {
      params.push(this.bindPattern(k, scope));
      k = this.expressionEnd(k) + 2;
    }
    return params;
  }

  // Binds the name at token `k`, or every name of a destructuring pattern. Gives a plain name.
  private bindPattern(k: number, scope: number): string | undefined {
    if (this.isAt(k, REST)) {
      this.bindPattern(k + 1, scope);
      return undefined;
    }
    const isPlain = this.isWordAt(k);
    const last = isPlain ? k : this.partnerOf(k);
    for (let j = k; j <= last; j++) {
      this.scopes[scope]?.names.add(this.wordAt(j));
    }
    return isPlain ? this.textAt(k) : undefined;
  }

  private readWord(word: string, k: number, scope: number): void {
    addTo(this.words, word, k);
    if (isMemberAccess(this.toks[k - 1])) {
      return;
    }
    if (DECLARATIONS.has(word)) {
      this.bindDeclared(k + 1, word === VAR ? this.varScope(scope) : scope);
    } else if (word === CLASS) {
      this.bindPattern(k + 1, scope);
    }
  }

  private varScope(scope: number): number {
    return this.nearest(scope, FUNCTION_KINDS);
  }

  private bindDeclared(first: number, scope: number): void {
    let k = first;
    do {
      this.bindPattern(k, scope);
      k = this.expressionEnd(k) + 2;
    } while (isPunct(this.toks[k - 1], COMMA));
  }
}

// `window.a` is the global `a`.
function withoutWindow({ path, base }: DottedName): DottedName {
  const [first = "", ...rest] = path;
  const isOnGlobal = rest.length > 0 && GLOBAL_OBJECTS.has(first);
  return isOnGlobal ? { path: rest, base: base + 2 } : { path, base };
}

// Closes the innermost open bracket of the kind; one left open inside it pairs with nothing.
function pairUp(toks: Tok[], open: number[], partner: number[], k: number): void {
  const wanted = OPENERS[toks[k]?.text ?? ""] ?? "";
  let depth = open.length - 1;
  while (depth >= 0 && !isPunct(toks[open[depth] ?? -1], wanted)) {
    depth -= 1;
  }
  const match = open[depth];
  if (match !== undefined) {
    partner[k] = match;
    partner[match] = k;
    open.length = depth;
  }
}

function addTo<T>(lists: Map<string, T[]>, key: string, item: T): void {
  const list = lists.get(key);
  if (list) {
    list.push(item);
  } else {
    lists.set(key, [item]);
  }
}
