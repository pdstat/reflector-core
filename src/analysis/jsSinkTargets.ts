import { ANGULAR_EXPRESSION_CALLS, type JsSinkKind, type Quote } from "#analysis/jsSink";

// Which assignments and calls are sinks for a string, and what the string is inside them.

const BACKSLASH = "\\";
const SINGLE_QUOTE = "'";
const DOUBLE_QUOTE = '"';

/** A sink, named as a finding's label names it. */
export interface SinkTarget {
  kind: JsSinkKind;
  name: string;
}

/**
 * What a script shows an object to be: an element's tag name, ELEMENT for an element of
 * unknown tag, PLAIN_OBJECT for a literal, or nothing.
 */
export type ObjectKind = string | undefined;
export const ELEMENT: ObjectKind = "element";
export const PLAIN_OBJECT: ObjectKind = "{}";
/** A document that is not the page's: nothing in it runs. */
export const INERT_DOCUMENT: ObjectKind = "createHTMLDocument";

/** How a string reaches the place that may be a sink. */
export interface Arrival {
  /** Through a variable, property or parameter, and not straight from its literal. */
  isFollowed: boolean;
  /** The string starts with it, or with known markup. */
  isMarkupStart: boolean;
}

const HTML_PROPS = new Set(["innerHTML", "outerHTML", "srcdoc"]);
// jQuery methods that parse a string as HTML. The DOM methods of the same name (append,
// before, ...) insert text, so the receiver must look like a jQuery object.
const JQUERY_HTML_CALLS = new Set(["html", "append", "prepend", "after", "before", "replaceWith"]);
const CODE_CALLS = new Set(["eval", "Function", "setTimeout", "setInterval", "execScript"]);
const URL_PROPS = new Set(["location", "href", "src", "action", "formAction"]);
const DOCUMENT = "document";
const JQUERY = "jQuery";
const DOLLAR = "$";
export const JQUERY_FUNCTIONS: ReadonlySet<string> = new Set([DOLLAR, JQUERY]);
const DOCUMENT_WRITES = new Set(["write", "writeln"]);
const MARKUP_CALLS = new Set(["createContextualFragment", "$compile", "setHTMLUnsafe"]);
const NAVIGATION_CALLS = new Set(["assign", "replace"]);
const ATTRIBUTE_CALL = "setAttribute";
const JQUERY_ATTRIBUTE_CALL = "attr";
const IMPORT = "import";
const LOCATION = "location";
const WINDOW_OPEN = "open";
const WINDOW = "window";
const INSERT_ADJACENT_HTML = "insertAdjacentHTML";
const SCRIPT_SRC = "script.src";

const WINDOWS = new Set([WINDOW, DOCUMENT, "self", "globalThis", "top", "parent", "opener"]);
const FRAME_LIKE = /frame|embed/i;
const SCRIPT_LIKE = /script/i;
// Names an author gives a link or a form. A style sheet's <link> runs no javascript: URL.
const LINK_LIKE = /^(?:a|area|base|element)$|anchor|link|^el(?:em)?$|btn|button/i;
const STYLE_LIKE = /css|style/i;
const FORM_LIKE = /^(?:element|input)$|form|btn|button/i;
const LINK_TAG = "link";
const SCRIPT_TAG = "script";
// Elements whose markup is read as text, as in the textarea that decodes entities.
const TEXT_TAGS = new Set<ObjectKind>(["textarea", "title", "style"]);

const URL_PROP = { src: "src", href: "href", formAction: "formAction" };
const EVENT_HANDLER = /^on[a-z]+$/;

// A `src` loads a script or a frame; an image runs nothing.
function srcTarget(name: string, seen: string): SinkTarget | undefined {
  if (SCRIPT_LIKE.test(seen)) {
    return { kind: "url", name: SCRIPT_SRC };
  }
  return FRAME_LIKE.test(seen) ? { kind: "url", name } : undefined;
}

// A URL property of an element that runs or navigates to it, by what the element looks like.
// Plain objects carry a `href`, `src` or `action` as often as elements do.
function elementUrlTarget(
  prop: string,
  name: string,
  receiver: string,
  object: ObjectKind,
): SinkTarget | undefined {
  const seen = object ?? receiver;
  if (prop === URL_PROP.src) {
    return srcTarget(name, seen);
  }
  const isStyle = STYLE_LIKE.test(receiver) || object === LINK_TAG;
  const isSink = prop === URL_PROP.href ? LINK_LIKE.test(seen) && !isStyle : FORM_LIKE.test(seen);
  return isSink ? { kind: "url", name } : undefined;
}

/** Whether a member chain reads or sets the page's own `location`. */
export function isPageLocation(words: string[]): boolean {
  const owner = words[words.lastIndexOf(LOCATION) - 1];
  return words.includes(LOCATION) && (owner === undefined || WINDOWS.has(owner));
}

function urlPropTarget(
  words: string[],
  object: ObjectKind,
  arrival: Arrival,
): SinkTarget | undefined {
  const prop = words[words.length - 1] ?? "";
  const receiver = words[words.length - 2] ?? "";
  const name = words.join(".");
  const target = prop === LOCATION ? undefined : elementUrlTarget(prop, name, receiver, object);
  const isSink = !arrival.isFollowed || isPageLocation(words);
  return target ?? (isSink ? { kind: "url", name } : undefined);
}

function markupPropTarget(name: string, object: ObjectKind): SinkTarget | undefined {
  if (TEXT_TAGS.has(object) || object === INERT_DOCUMENT) {
    return undefined;
  }
  return { kind: object === SCRIPT_TAG ? "code" : "html", name };
}

/** The sink an assignment to the member chain `words` is, if any. */
export function assignedSink(
  words: string[],
  object: ObjectKind,
  arrival: Arrival,
): SinkTarget | undefined {
  const last = words[words.length - 1] ?? "";
  if (HTML_PROPS.has(last)) {
    return markupPropTarget(last, object);
  }
  return URL_PROPS.has(last) ? urlPropTarget(words, object, arrival) : undefined;
}

function isJqueryReceiver([first = "", ...rest]: string[]): boolean {
  return rest.length > 0 && (first === JQUERY || first.startsWith(DOLLAR));
}

function markupCallTarget(
  callee: string[],
  last: string,
  arrival: Arrival,
): SinkTarget | undefined {
  const name = callee.join(".");
  if (MARKUP_CALLS.has(last)) {
    return { kind: "html", name: last };
  }
  const isWrite = DOCUMENT_WRITES.has(last) && callee.includes(DOCUMENT);
  const isInsert = JQUERY_HTML_CALLS.has(last) && isJqueryReceiver(callee);
  return isWrite || isInsert || isJqueryMarkup(callee, arrival)
    ? { kind: "html", name }
    : undefined;
}

// $(value): jQuery reads a string that does not start with markup as a selector.
function isJqueryMarkup([first = "", ...rest]: string[], arrival: Arrival): boolean {
  const isMarkup = arrival.isMarkupStart || !arrival.isFollowed;
  return rest.length === 0 && JQUERY_FUNCTIONS.has(first) && isMarkup;
}

function urlCallTarget(callee: string[], last: string): SinkTarget | undefined {
  const isNavigation = NAVIGATION_CALLS.has(last) && callee.includes(LOCATION);
  const isOpen = last === WINDOW_OPEN && (callee.length === 1 || callee[0] === WINDOW);
  const isImport = last === IMPORT && callee.length === 1;
  return isNavigation || isOpen || isImport ? { kind: "url", name: callee.join(".") } : undefined;
}

/** The sink the first argument of a call is, if any. */
export function calledSink(callee: string[], arrival: Arrival): SinkTarget | undefined {
  const last = callee[callee.length - 1] ?? "";
  const markup = markupCallTarget(callee, last, arrival);
  if (markup) {
    return markup;
  }
  return CODE_CALLS.has(last) || ANGULAR_EXPRESSION_CALLS.has(last)
    ? { kind: "code", name: callee.join(".") }
    : urlCallTarget(callee, last);
}

// The property an attribute sets. Attribute names ignore case.
function attributeProp(attribute: string): string {
  const lower = attribute.toLowerCase();
  return lower === URL_PROP.formAction.toLowerCase() ? URL_PROP.formAction : lower;
}

// The sink the value of an attribute is. Only an element has the method that sets one, so any
// receiver may be the link or the form.
function attributeTarget(
  name: string,
  prop: string,
  receiver: string,
  object: ObjectKind,
): SinkTarget | undefined {
  if (EVENT_HANDLER.test(prop)) {
    return { kind: "code", name };
  }
  if (prop === URL_PROP.src) {
    return elementUrlTarget(prop, name, receiver, object);
  }
  const arrival = { isFollowed: true, isMarkupStart: true };
  const target = assignedSink([receiver, prop], object ?? ELEMENT, arrival);
  return target && { kind: target.kind, name };
}

/** The sink the second argument of a call is, given its first when that is a literal. */
export function calledSinkAfter(
  callee: string[],
  first: string | undefined,
  object: ObjectKind,
): SinkTarget | undefined {
  const last = callee[callee.length - 1] ?? "";
  if (last === INSERT_ADJACENT_HTML) {
    return { kind: "html", name: last };
  }
  const isJqueryCall = last === JQUERY_ATTRIBUTE_CALL && isJqueryReceiver(callee);
  if (first === undefined || !(last === ATTRIBUTE_CALL || isJqueryCall)) {
    return undefined;
  }
  const receiver = callee[callee.length - 2] ?? "";
  return attributeTarget(`${last} ${first.toLowerCase()}`, attributeProp(first), receiver, object);
}

// The quote left open before the value in a string that is run as code, if any.
function nestedQuote(code: string): Quote | undefined {
  let open: Quote | undefined;
  for (let i = 0; i < code.length; i += 1) {
    const char = code[i];
    if (char === BACKSLASH) {
      i += 1;
    } else if (!open && (char === SINGLE_QUOTE || char === DOUBLE_QUOTE)) {
      open = char;
    } else if (char === open) {
      open = undefined;
    }
  }
  return open;
}

type MarkupState = "text" | "tag" | "equals" | Quote;

const LESS_THAN = "<";
const GREATER_THAN = ">";
const EQUALS = "=";

// One step of a minimal HTML tokenizer: text, a tag from `<letter`, `=` then a quote opening
// an attribute value that the same quote closes.
function markupStep(state: MarkupState, char: string, next: string): MarkupState {
  if (state === "'" || state === '"') {
    return char === state ? "tag" : state;
  }
  if (state === "text") {
    return char === LESS_THAN && /[a-z]/i.test(next) ? "tag" : "text";
  }
  return tagStep(state, char);
}

function tagStep(state: "tag" | "equals", char: string): MarkupState {
  if (char === GREATER_THAN) {
    return "text";
  }
  if (char === EQUALS) {
    return "equals";
  }
  if (state === "equals" && (char === SINGLE_QUOTE || char === DOUBLE_QUOTE)) {
    return char;
  }
  return state === "equals" && /\s/.test(char) ? "equals" : "tag";
}

// The quote of the attribute value left open before the value in markup an HTML sink
// parses, if any.
function attributeQuote(html: string): Quote | undefined {
  let state: MarkupState = "text";
  for (let i = 0; i < html.length; i += 1) {
    state = markupStep(state, html[i] ?? "", html[i + 1] ?? "");
  }
  return state === "'" || state === '"' ? state : undefined;
}

/** The quote the value must break in the code or markup its sink receives, if any. */
export function sinkQuote(kind: JsSinkKind, prefix: string): Quote | undefined {
  if (kind === "code") {
    return nestedQuote(prefix);
  }
  return kind === "html" ? attributeQuote(prefix) : undefined;
}
