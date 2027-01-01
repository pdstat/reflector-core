import type { EngineHooks } from "#core/hooks";
import type { PageScript } from "#core/types";
import { JsReader } from "#analysis/jsExpressions";
import { jsonPlaceAfter } from "#analysis/jsonPath";
import { namesIn, patternStart } from "#analysis/jsPatterns";
import { GLOBAL, isMemberAccess, isWord, JsScript, type JsFunction } from "#analysis/jsScript";
import type { JsSink, JsSinkKind } from "#analysis/jsSink";
import {
  type Arrival,
  assignedSink,
  calledSink,
  calledSinkAfter,
  ELEMENT,
  INERT_DOCUMENT,
  isPageLocation,
  JQUERY_FUNCTIONS,
  type ObjectKind,
  PLAIN_OBJECT,
  sinkQuote,
  type SinkTarget,
} from "#analysis/jsSinkTargets";
import { decodeJsString, endsOperand, literalAt } from "#analysis/jsTokens";
import {
  afterColon,
  branch,
  chosen,
  type Expr,
  type Flow,
  joined,
  NODES,
  PARSED,
  shorthand,
  spread,
  TEXT,
  withMembers,
  wrapped,
} from "#analysis/jsValueSteps";
import { Pacer } from "#utils/pacer";

// Follows a string from its literal to the sinks it reaches, through variables, object
// properties, arguments and JSON.parse, across a page's scripts (docs/adr/0029). What it cannot
// follow, such as a function's result, ends the trail: the value may have been escaped there.

/** The sink a value reaches, and which of its places in the scripts feeds it. */
export interface FoundSink {
  sink: JsSink;
  place: number;
}

/** A place where a text stands in a page's scripts. */
export interface ScriptPlace {
  script: PageScript;
  index: number;
}

/** A name that holds the value from token `after` of its script on. */
interface Binding {
  script: number;
  scope: number;
  name: string;
  after: number;
  flow: Flow;
}

/** The argument of a call that holds the value: which one, and the call's brackets. */
interface Argument {
  position: number;
  open: number;
  close: number;
}

type Step = Promise<Expr | undefined> | Expr | undefined;

const MAX_PLACES = 20;
const MAX_BINDINGS = 40;
const MAX_SAME_NAME = 5;

const NODE_INSERTS = new Set([
  "appendChild",
  "append",
  "prepend",
  "insertBefore",
  "replaceChild",
  "replaceChildren",
  "replaceWith",
  "before",
  "after",
]);
const NODE_COPIES = new Set(["importNode", "adoptNode"]);
const PARSE_MARKUP = "parseFromString";
const HTML_MIME = "text/html";
const JSON_PARSE = /^(?:JSON\.parse|(?:\$|jQuery)\.parseJSON)$/;
const ELEMENT_READS = new Set(["getElementById", "querySelector", ...JQUERY_FUNCTIONS]);
const ELEMENT_GETTERS = /^(?:getElement|querySelector|closest$)/;
const CREATE_ELEMENT = "createElement";
const CREATE_DOCUMENT = "createHTMLDocument";
const IMAGE = "Image";
const NEW = "new";
// Globals whose names pages give to functions of their own.
const OVERRIDABLE = new Set(["open", "$"]);
const OPEN_PAREN = "(";
const OPEN_BRACKET = "[";
const OPEN_BRACE = "{";
const COMMA = ",";
const ASSIGN = "=";

const KIND_RANK: Record<JsSinkKind, number> = { html: 4, code: 3, url: 1 };

// The sink worth probing first: markup, then code, then a URL that the value starts.
function rankOf(sink: JsSink): number {
  return KIND_RANK[sink.kind] + (sink.kind === "url" && sink.atStart ? 1 : 0);
}

/** Every place where `text` stands in the scripts, in page order. */
export function placesOf(scripts: readonly PageScript[], text: string): ScriptPlace[] {
  const places: ScriptPlace[] = [];
  for (const script of scripts) {
    let index = script.text.indexOf(text);
    while (index >= 0 && places.length < MAX_PLACES) {
      places.push({ script, index });
      index = script.text.indexOf(text, index + text.length);
    }
  }
  return places;
}

/** The sink that a string holding `marker` reaches in a page's scripts, if any. */
export async function findJsSink(
  scripts: readonly PageScript[],
  marker: string,
  hooks: EngineHooks,
): Promise<FoundSink | undefined> {
  const page = new Page(scripts, hooks);
  let best: FoundSink | undefined;
  for (const [place, { script, index }] of placesOf(scripts, marker).entries()) {
    const trail = new Trail(page, hooks);
    await trail.follow(scripts.indexOf(script), index);
    for (const sink of trail.sinks) {
      if (!best || rankOf(sink) > rankOf(best.sink)) {
        best = { sink, place };
      }
    }
  }
  return best;
}

// A page's scripts, each read once, when a value first gets there.
class Page {
  private readonly readers: Array<Promise<JsReader> | undefined> = [];

  constructor(
    readonly scripts: readonly PageScript[],
    private readonly hooks: EngineHooks,
  ) {}

  reader(i: number): Promise<JsReader> {
    const { text = "", isModule = false } = this.scripts[i] ?? {};
    const reading =
      this.readers[i] ??
      JsScript.read(text, isModule, this.hooks).then((script) => new JsReader(script));
    this.readers[i] = reading;
    return reading;
  }

  /** The reader of a script whose names can be looked up. */
  async scoped(i: number): Promise<JsReader> {
    const reader = await this.reader(i);
    await reader.script.readScopes(this.hooks);
    return reader;
  }

  /** Whether the scripts a browser runs hold `word` more than once. */
  repeats(word: string): boolean {
    let count = 0;
    for (const i of this.mentioning(word)) {
      const { text = "" } = this.scripts[i] ?? {};
      let index = text.indexOf(word);
      while (index >= 0 && count < 2) {
        const end = index + word.length;
        count += Number(!isWordChar(text, index - 1) && !isWordChar(text, end));
        index = text.indexOf(word, end);
      }
    }
    return count > 1;
  }

  /** The scripts a browser runs that mention `word`. */
  mentioning(word: string): number[] {
    return this.scripts.flatMap(({ text, jsonId }, i) =>
      jsonId === undefined && text.includes(word) ? [i] : [],
    );
  }
}

function isWordChar(text: string, index: number): boolean {
  return /[\w$]/.test(text.charAt(index));
}

// One value's way from its literal to its sinks.
class Trail {
  readonly sinks: JsSink[] = [];
  private readonly bindings: Binding[] = [];
  private readonly seen = new Set<string>();
  // The script being read.
  private current = 0;

  // What takes the value further, by the token in front of the expression that holds it.
  private readonly outward = new Map<string, (reader: JsReader, expr: Expr) => Step>([
    [ASSIGN, (reader, expr) => this.assigned(reader, expr)],
    ["+=", (reader, expr) => this.assigned(reader, expr)],
    ["+", joined],
    ["||", chosen],
    ["??", chosen],
    ["&&", chosen],
    ["?", branch],
    [":", afterColon],
    [OPEN_PAREN, (reader, expr) => this.contained(reader, expr)],
    [COMMA, (reader, expr) => this.contained(reader, expr)],
    [OPEN_BRACKET, (reader, expr) => this.contained(reader, expr)],
    [OPEN_BRACE, shorthand],
    ["...", spread],
  ]);

  constructor(
    private readonly page: Page,
    private readonly hooks: EngineHooks,
  ) {}

  /** Follows the value at `index` of a script, or of a JSON block that scripts read. */
  async follow(script: number, index: number): Promise<void> {
    const { text = "", jsonId } = this.page.scripts[script] ?? {};
    if (jsonId === undefined) {
      await this.fromLiteral(script, text, index);
    } else {
      await this.fromBlock(jsonId, text.slice(0, index));
    }
    for (let i = 0; i < Math.min(this.bindings.length, MAX_BINDINGS); i++) {
      const binding = this.bindings[i];
      if (binding) {
        await this.followName(binding);
      }
    }
  }

  private async fromLiteral(script: number, text: string, index: number): Promise<void> {
    const reader = await this.page.reader(script);
    const literal = literalAt(reader.toks, index);
    const tok = reader.toks[literal];
    if (!tok) {
      return;
    }
    const flow: Flow = {
      path: [],
      before: decodeJsString(text.slice(tok.from, index)),
      isDynamic: false,
      isFollowed: false,
      isJsonInString: false,
    };
    this.current = script;
    await this.trace(reader, { first: literal, last: literal, flow });
  }

  // A JSON block is read through its element: by id, or by the global that the id names.
  private async fromBlock(blockId: string, textBefore: string): Promise<void> {
    const readers = blockId ? this.page.mentioning(blockId) : [];
    const place = readers.length
      ? await jsonPlaceAfter(textBefore, decodeJsString, this.hooks)
      : undefined;
    if (!place) {
      return;
    }
    const path = [TEXT, PARSED, ...place.path];
    const flow = { ...place, path, isDynamic: false, isFollowed: true, isJsonInString: false };
    for (const script of readers) {
      this.current = script;
      await this.followElement(await this.page.scoped(script), blockId, flow);
    }
    this.bind({ script: 0, scope: GLOBAL, name: blockId, after: -1, flow });
  }

  // Traces each getElementById("id"), querySelector("#id") and $("#id").
  private async followElement(reader: JsReader, blockId: string, flow: Flow): Promise<void> {
    const { script } = reader;
    const pacer = new Pacer(this.hooks);
    for (const name of ELEMENT_READS) {
      for (const k of script.words.get(name) ?? []) {
        await pacer.pause();
        const selector = k + 2;
        const isRead = reader.isAt(k + 1, OPEN_PAREN) && reader.isAt(selector + 1, ")");
        const wanted = reader.stringAt(selector)?.replace(/^(?:script)?#/, "");
        if (isRead && wanted === blockId) {
          const { start } = reader.chain(k);
          await this.trace(reader, { first: start, last: selector + 1, flow });
        }
      }
    }
  }

  // Widens the expression that holds the value until a sink, a name or nothing takes it.
  private async trace(reader: JsReader, from: Expr): Promise<void> {
    let expr = withMembers(reader, from);
    while (expr && reader.isValue(expr.last, expr.flow.path.length === 0)) {
      const step = this.outward.get(reader.script.punctAt(expr.first - 1));
      const wider: Expr | undefined = await step?.(reader, expr);
      expr = wider && withMembers(reader, wider);
    }
  }

  private async followName(binding: Binding): Promise<void> {
    const { script, scope, name } = binding;
    for (const i of scope === GLOBAL ? this.page.mentioning(name) : [script]) {
      this.current = i;
      if (await this.followUses(await this.page.scoped(i), binding)) {
        return;
      }
    }
  }

  // Whether the word at token `k` of the current script is the name, in code that can run once
  // the name has the value: it comes later, or it is in a function, which may be called later.
  private reaches(reader: JsReader, k: number, binding: Binding): boolean {
    return isUseOf(reader, k, binding) && this.runsAfter(reader, k, binding);
  }

  private runsAfter({ script }: JsReader, k: number, { script: home, after }: Binding): boolean {
    if (this.current > home || (this.current === home && k > after)) {
      return true;
    }
    const inner = script.functionScopeAt(k);
    const isAround = this.current === home && script.isWithin(script.scopeAt(after), inner);
    return inner > 0 && !isAround;
  }

  // Traces each use of the name. True when the script leaves another value in it.
  private async followUses(reader: JsReader, binding: Binding): Promise<boolean> {
    const { script } = reader;
    const pacer = new Pacer(this.hooks);
    const overwrites: Array<{ scope: number; from: number }> = [];
    function isOverwritten(k: number): boolean {
      const inner = script.scopeAt(k);
      return overwrites.some(({ scope, from }) => k > from && script.isWithin(inner, scope));
    }
    for (const k of script.words.get(binding.name) ?? []) {
      await pacer.pause();
      if (!this.reaches(reader, k, binding) || isOverwritten(k)) {
        continue;
      }
      const use = { first: script.isOnGlobalObject(k) ? k - 2 : k, last: k, flow: binding.flow };
      const overwrite = overwriteAt(reader, use);
      if (overwrite === undefined) {
        await this.trace(reader, use);
      } else if (reader.isUnconditional(use.first)) {
        overwrites.push({ scope: script.scopeAt(k), from: overwrite });
      }
    }
    return overwrites.some(({ scope }) => scope === 0);
  }

  private bind(binding: Binding): void {
    const { script, scope, name, after, flow } = binding;
    const key = [script, scope, name, after, ...flow.path].join(" ");
    if (!this.seen.has(key)) {
      this.seen.add(key);
      this.bindings.push({ ...binding, flow: { ...flow, isFollowed: true } });
    }
  }

  private addSink({ kind, name }: SinkTarget, flow: Flow): void {
    const quote = sinkQuote(kind, flow.before);
    this.sinks.push({
      kind,
      name,
      atStart: flow.before.length === 0 && !flow.isDynamic,
      ...(quote ? { quote } : {}),
      ...(flow.isJsonInString ? { isJsonInString: true } : {}),
    });
  }

  // name = value, name += value, { name } = value
  private async assigned(reader: JsReader, expr: Expr): Promise<Expr | undefined> {
    const end = expr.first - 2;
    const pattern = patternStart(reader, end);
    if (pattern !== undefined) {
      for (const { at, path } of namesIn(reader, pattern, expr.flow.path)) {
        await this.bindName(at, expr.last, { ...expr.flow, path });
      }
      return undefined;
    }
    const { words, start } = reader.chain(end);
    const isAppended = !reader.isAt(expr.first - 1, ASSIGN);
    const flow = { ...expr.flow, isDynamic: expr.flow.isDynamic || isAppended };
    const target =
      flow.path.length === 0
        ? assignedSink(words, await this.objectBefore(reader, end), arrivalOf(flow))
        : undefined;
    if (target) {
      this.addSink(target, flow);
    } else if (!isPageLocation(words)) {
      await this.bindName(end, expr.last, flow);
    }
    return reader.isAt(start - 1, ASSIGN) ? { ...expr, first: start } : undefined;
  }

  // Gives the value to the plain name ending at token `end` of the current script.
  private async bindName(end: number, after: number, flow: Flow): Promise<void> {
    const { current: script } = this;
    const reader = await this.page.reader(script);
    const target = reader.script.dottedName(end);
    const [name, ...rest] = target?.path ?? [];
    // Scopes take long to read in a large script, and a name used once leads nowhere.
    if (target && name !== undefined && this.page.repeats(name)) {
      await this.page.scoped(script);
      const scope = reader.script.resolve(name, target.base);
      const path = [...rest, ...flow.path];
      this.bind({ script, scope, name, after, flow: { ...flow, path } });
    }
  }

  // What the script shows the owner of the member ending at token `end` to be.
  private async objectBefore(reader: JsReader, end: number): Promise<ObjectKind> {
    const owner = end - 2;
    if (!isMemberAccess(reader.toks[end - 1])) {
      return undefined;
    }
    if (reader.isAt(owner, ")")) {
      return elementFrom(reader, owner);
    }
    const { script } = reader;
    if (!isMemberAccess(reader.toks[owner - 1])) {
      return script.isWordAt(owner) ? this.objectNamed(script.textAt(owner), owner) : undefined;
    }
    // other.body.innerHTML
    const { words, start } = reader.chain(owner);
    const [base = ""] = words;
    const isInert =
      words.includes(CREATE_DOCUMENT) || (await this.objectNamed(base, start)) === INERT_DOCUMENT;
    return isInert ? INERT_DOCUMENT : undefined;
  }

  // What the current script gives to the name used at token `use`.
  private async objectNamed(name: string, use: number): Promise<ObjectKind> {
    const reader = await this.page.scoped(this.current);
    const { script } = reader;
    const scope = script.resolve(name, use);
    for (const k of script.words.get(name) ?? []) {
      const isGiven = reader.isAt(k + 1, ASSIGN) && script.resolve(name, k) === scope;
      const made = isGiven ? madeAt(reader, k + 2) : undefined;
      if (made !== undefined) {
        return made;
      }
    }
    return undefined;
  }

  // The value is in brackets, first or after a comma.
  private contained(reader: JsReader, expr: Expr): Step {
    const open = reader.script.bracketAround(expr.first);
    const close = reader.script.partnerOf(open);
    if (close < 0) {
      return undefined;
    }
    if (reader.isAt(open, OPEN_BRACE)) {
      return shorthand(reader, expr);
    }
    const position = reader.positionIn(open, expr.first);
    if (reader.isAt(open, OPEN_BRACKET)) {
      const isArray = !endsOperand(reader.toks[open - 1]);
      return isArray ? wrapped(expr, String(position), open, close) : undefined;
    }
    if (reader.isCall(open)) {
      return this.passed(reader, expr, { position, open, close });
    }
    const isGroup = open === expr.first - 1 && reader.isGroup(open, expr.last);
    return isGroup ? { ...expr, first: open, last: close } : undefined;
  }

  // The value is an argument of a call.
  private async passed(
    reader: JsReader,
    { flow }: Expr,
    argument: Argument,
  ): Promise<Expr | undefined> {
    const { open, close, position } = argument;
    const { words, start } = reader.chain(open - 1);
    const made = position === 0 ? await this.madeBy(reader, flow, words, open) : undefined;
    if (made) {
      return { first: start, last: close, flow: made };
    }
    const target =
      flow.path.length === 0
        ? await this.sinkOfCall(reader, flow, words, argument)
        : insertedNodes(flow, words);
    if (target) {
      this.addSink(target, flow);
    } else {
      await this.enterFunction(flow, argument);
    }
    return undefined;
  }

  // What a call that parses or copies the value makes of it.
  private async madeBy(
    reader: JsReader,
    flow: Flow,
    words: string[],
    open: number,
  ): Promise<Flow | undefined> {
    const [head, ...rest] = flow.path;
    if (JSON_PARSE.test(words.join("."))) {
      return head === PARSED ? { ...flow, path: rest } : this.parsedString(flow);
    }
    return parsedNodes(flow, words[words.length - 1] ?? "", reader.secondArgument(open));
  }

  private async parsedString(flow: Flow): Promise<Flow | undefined> {
    if (flow.path.length > 0 || flow.isDynamic) {
      return undefined;
    }
    const place = await jsonPlaceAfter(flow.before, decodeJsString, this.hooks);
    return place && { ...flow, ...place, isJsonInString: true };
  }

  private async sinkOfCall(
    reader: JsReader,
    flow: Flow,
    words: string[],
    { open, position }: Argument,
  ): Promise<SinkTarget | undefined> {
    if (position === 1) {
      const first = reader.isAt(open + 2, COMMA) ? reader.stringAt(open + 1) : undefined;
      return calledSinkAfter(words, first, await this.objectBefore(reader, open - 1));
    }
    const target = position === 0 ? calledSink(words, arrivalOf(flow)) : undefined;
    const isOwn = OVERRIDABLE.has(target?.name ?? "") && (await this.functionsAt(open)).length > 0;
    return isOwn ? undefined : target;
  }

  private async enterFunction(flow: Flow, argument: Argument): Promise<void> {
    for (const { script, called } of await this.functionsAt(argument.open)) {
      const param = called.params[argument.position];
      const home = await this.page.reader(script);
      for (const { at, path } of param === undefined ? [] : namesIn(home, param, flow.path)) {
        const name = home.script.textAt(at);
        const after = called.body - 1;
        this.bind({ script, scope: called.scope, name, after, flow: { ...flow, path } });
      }
    }
  }

  // The functions of the page that the call whose "(" is at token `open` may run.
  private async functionsAt(open: number): Promise<Array<{ script: number; called: JsFunction }>> {
    const { current } = this;
    const { script } = await this.page.scoped(current);
    const inline = script.functionsByEnd.get(script.isAt(open - 1, ")") ? open - 2 : open - 1);
    if (inline) {
      return [{ script: current, called: inline }];
    }
    const callee = script.dottedName(open - 1);
    return callee
      ? this.functionsNamed(callee.path, script.resolve(callee.path[0] ?? "", callee.base))
      : [];
  }

  private async functionsNamed(
    path: string[],
    scope: number,
  ): Promise<Array<{ script: number; called: JsFunction }>> {
    const [base = ""] = path;
    const found: Array<{ script: number; called: JsFunction }> = [];
    for (const i of scope === GLOBAL ? this.page.mentioning(base) : [this.current]) {
      const { script } = await this.page.scoped(i);
      const named = script.functions.get(path.join(".")) ?? [];
      const same = named.filter(({ name }) => script.resolve(base, name.base) === scope);
      found.push(...same.map((called) => ({ script: i, called })));
    }
    return found.slice(0, MAX_SAME_NAME);
  }
}

function arrivalOf({ before, isDynamic, isFollowed }: Flow): Arrival {
  return { isFollowed, isMarkupStart: !isDynamic && /^(?:\s*<|$)/.test(before) };
}

// The nodes that a call of `method` parses from the value, or copies.
function parsedNodes(flow: Flow, method: string, second: string | undefined): Flow | undefined {
  if (flow.path[0] === NODES) {
    return NODE_COPIES.has(method) ? flow : undefined;
  }
  const isMarkup = method === PARSE_MARKUP && second === HTML_MIME;
  return isMarkup && flow.path.length === 0 ? { ...flow, path: [NODES] } : undefined;
}

// Nodes parsed from the value go into the page.
function insertedNodes(flow: Flow, words: string[]): SinkTarget | undefined {
  const isInsert = flow.path[0] === NODES && NODE_INSERTS.has(words[words.length - 1] ?? "");
  return isInsert ? { kind: "html", name: PARSE_MARKUP } : undefined;
}

// Whether the word at token `k` reads or writes the name that the value is bound to.
function isUseOf({ script, toks }: JsReader, k: number, { name, scope }: Binding): boolean {
  return isMemberAccess(toks[k - 1])
    ? scope === GLOBAL && script.isOnGlobalObject(k)
    : script.resolve(name, k) === scope;
}

// Where the assignment ends that gives another value to the name `use` reads, or to an
// object on the way to its value.
function overwriteAt(reader: JsReader, use: Expr): number | undefined {
  const given = withMembers(reader, use, true);
  return given && reader.isAt(given.last + 1, ASSIGN)
    ? reader.script.expressionEnd(given.last + 2)
    : undefined;
}

// What the value that a name is given at token `k` is.
function madeAt(reader: JsReader, k: number): ObjectKind {
  const { script } = reader;
  if (reader.isAt(k, OPEN_BRACE) || reader.isAt(k, OPEN_BRACKET)) {
    return PLAIN_OBJECT;
  }
  if (isWord(reader.toks[k], NEW)) {
    return isWord(reader.toks[k + 1], IMAGE) ? "img" : undefined;
  }
  let open = k;
  while (script.isWordAt(open)) {
    open += isMemberAccess(reader.toks[open + 1]) ? 2 : 1;
  }
  return reader.isAt(open, OPEN_PAREN) ? elementFrom(reader, script.partnerOf(open)) : undefined;
}

// The element that the call closing at token `close` gives, by the method's name.
function elementFrom(reader: JsReader, close: number): ObjectKind {
  const open = reader.script.partnerOf(close);
  const method = reader.script.wordAt(open - 1);
  if (method === CREATE_ELEMENT) {
    return reader.stringAt(open + 1)?.toLowerCase() ?? ELEMENT;
  }
  if (method === CREATE_DOCUMENT) {
    return INERT_DOCUMENT;
  }
  return ELEMENT_GETTERS.test(method) ? ELEMENT : undefined;
}
