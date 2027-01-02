import { decodeJsString } from "#analysis/jsTokens";
import type { SeverityTier } from "#core/types";
import { SCHEME_VARIANTS } from "#utils/scheme";

// Script strings that feed a DOM, code or navigation sink (docs/reflection-gap-plan.md, Q17):
// how a finding names one and scores it. analysis/jsFlow.ts finds the sink.

export type JsSinkKind = "html" | "code" | "url";

export type Quote = "'" | '"';

export interface JsSink {
  kind: JsSinkKind;
  // The sink as written, e.g. "innerHTML", "document.write", "location.href".
  name: string;
  // The value starts the string the sink receives (needed to set a URL scheme or host).
  atStart: boolean;
  // For a code sink: the quote of the string literal, inside that code, holding the value.
  // For an HTML sink: the quote of the attribute value, inside that markup, holding it.
  quote?: Quote;
  // The script string is JSON text that JSON.parse reads: escapes are decoded twice.
  isJsonInString?: true;
}

// AngularJS calls that evaluate a string as an Angular expression. $interpolate evaluates
// only what sits inside {{ }}.
export const ANGULAR_EXPRESSION_CALLS: ReadonlySet<string> = new Set([
  "$parse",
  "$eval",
  "$evalAsync",
  "$apply",
  "$watch",
  "$interpolate",
]);

// The sink, as named in a label, evaluates an AngularJS expression.
export function isAngularSink(name: string): boolean {
  return ANGULAR_EXPRESSION_CALLS.has(name.split(".").pop() ?? "");
}

// URL sinks that load a script: a javascript: URL does not run there, another host's file does.
export const SCRIPT_LOADS: ReadonlySet<string> = new Set(["import", "script.src"]);

const KIND_WORD: Record<JsSinkKind, string> = {
  html: "HTML",
  code: "Code",
  url: "URL",
};

export function jsSinkLabel(sink: JsSink, opts: { host?: boolean } = {}): string {
  const host = opts.host === true ? ", host" : "";
  const quoted = sink.quote ? ", quoted" : "";
  return `Script String into ${KIND_WORD[sink.kind]} Sink${host} (${sink.name}${quoted})`;
}

const LABEL_RE = /^script string into (html|code|url) sink(, host)? \((.+)\)$/i;

// A char as it arrives at runtime: a literal "<" or a JS escape of it ("\\x3c").
export function arrivesAs(chars: string[], char: string): boolean {
  return chars.some((sent) => decodeJsString(sent) === char);
}

// A sink that navigates the page: location, location.href, location.assign/replace.
const NAVIGATION_SINK = /(^|\.)location(\.(href|assign|replace))?$/i;

// Code sinks need a call: "(" or a template-tag backtick.
export const CALL_CHARS = ["(", "`"];

// The chars an AngularJS expression needs: a call and a property access. Quotes are not
// needed, since String.fromCharCode builds any string.
export const ANGULAR_EXPRESSION_CHARS = ["(", ")", ".", "[", "]"];

const INTERPOLATE = "$interpolate";

function arrivesBoth(chars: string[], open: string, close: string): boolean {
  return arrivesAs(chars, open) && arrivesAs(chars, close);
}

// An AngularJS expression sink: high when a call and a property access arrive, medium when
// one of them does. $interpolate also needs the braces of {{ }}.
function angularSeverity(name: string, chars: string[]): SeverityTier {
  const canCall = arrivesBoth(chars, "(", ")");
  const canAccess = arrivesAs(chars, ".") || arrivesBoth(chars, "[", "]");
  const hasBraces = arrivesBoth(chars, "{", "}");
  if (name.endsWith(INTERPOLATE) && !hasBraces) {
    return "low";
  }
  if (canCall && canAccess) {
    return "high";
  }
  return canCall || canAccess ? "medium" : "low";
}

// HTML sink: critical when "<" reaches it at runtime, high when the value sits in a quoted
// attribute of that markup and the quote arrives. Code sink: critical when a call char
// survives and, if the value sits in a quoted string of the code, a quote arrives too. URL
// sink: critical with a working javascript: variant; with host control, high for a page
// navigation (an open redirect, as a Location header is) and medium for any other URL
// (window.open, a link's href, a src). An AngularJS code sink is scored by angularSeverity.
// Anything else is a low sink-fed-string gadget.
export function jsSinkSeverity(label: string, chars: string[]): SeverityTier {
  const sink = parseSinkLabel(label);
  const hasQuote = arrivesAs(chars, "'") || arrivesAs(chars, '"');
  if (sink.kind === "html") {
    return htmlSinkSeverity(chars, sink.isQuoted && hasQuote);
  }
  if (sink.kind === "code") {
    return codeSinkSeverity(sink.name, chars, !sink.isQuoted || hasQuote);
  }
  if (sink.kind === "url") {
    return urlSinkSeverity(sink.name, chars, sink.isHost);
  }
  return "low";
}

const SINK_KINDS = new Map<string, JsSinkKind>([
  ["html", "html"],
  ["code", "code"],
  ["url", "url"],
]);

function parseSinkLabel(label: string): {
  kind: JsSinkKind | undefined;
  name: string;
  isHost: boolean;
  isQuoted: boolean;
} {
  const match = LABEL_RE.exec(label.trim());
  return {
    kind: SINK_KINDS.get(match?.[1]?.toLowerCase() ?? ""),
    name: (match?.[3] ?? "").replace(/, quoted$/i, ""),
    isHost: Boolean(match?.[2]),
    isQuoted: /, quoted\)$/i.test(label.trim()),
  };
}

function htmlSinkSeverity(chars: string[], canBreakQuote: boolean): SeverityTier {
  if (arrivesAs(chars, "<")) {
    return "critical";
  }
  return canBreakQuote ? "high" : "low";
}

function codeSinkSeverity(name: string, chars: string[], isQuoteOk: boolean): SeverityTier {
  if (!isQuoteOk) {
    return "low";
  }
  if (isAngularSink(name)) {
    return angularSeverity(name, chars);
  }
  return chars.some((char) => CALL_CHARS.includes(char)) ? "critical" : "low";
}

function urlSinkSeverity(name: string, chars: string[], isHost: boolean): SeverityTier {
  if (isHost && SCRIPT_LOADS.has(name)) {
    return "critical";
  }
  if (isHost) {
    return NAVIGATION_SINK.test(name) ? "high" : "medium";
  }
  return chars.some((char) => SCHEME_VARIANTS.includes(char)) ? "critical" : "low";
}
