import type { PageScheme } from "#analysis/redirectAnalysis";
import type { HttpRequest, HttpResponse, ProbeSpec } from "#core/http";
import type { EngineOptions } from "#core/options";

type EndpointSource = HttpRequest | ProbeSpec | undefined;
type HeaderValue = string | string[] | undefined;

/** The request's scheme, host and path. Throws for a missing request, as it always has. */
export function buildEndpoint(target: EndpointSource): string {
  if (target === undefined) {
    throw new TypeError("Cannot build an endpoint without a request");
  }
  return (target.getTls() ? "https://" : "http://") + target.getHost() + target.getPath();
}

const HTTPS_PREFIX = "https://";

export function pageSchemeOf(target: EndpointSource): PageScheme {
  return buildEndpoint(target).startsWith(HTTPS_PREFIX) ? "https" : "http";
}

// The JavaScript MIME types of the MIME Sniffing standard.
const JS_MIME_TYPES = new Set<string>([
  "application/ecmascript",
  "application/javascript",
  "application/x-ecmascript",
  "application/x-javascript",
  "text/ecmascript",
  "text/javascript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/jscript",
  "text/livescript",
  "text/x-ecmascript",
  "text/x-javascript",
]);

/** Whether a lower-case type without parameters is one a browser runs as a classic script. */
export function isJsMimeType(type: string): boolean {
  return JS_MIME_TYPES.has(type);
}

/** The first header value that is not blank. */
export function nonBlankHeaderValue(raw: HeaderValue): string | undefined {
  if (Array.isArray(raw)) {
    return raw.find((value) => value && value.trim().length > 0);
  }
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

// The values of a header that lists several, split at each comma outside quotes.
const LISTED_VALUE = /(?:"(?:\\.|[^"\\])*"?|[^",])+/g;
const ANY_TYPE = "*/*";
const SLASH = "/";
// Types that stand for none (MIME Sniffing standard, "interpreting the resource metadata").
const UNKNOWN_TYPES = new Set(["unknown/unknown", "application/unknown"]);

function listedTypes(raw: HeaderValue): string[] {
  return [raw ?? []]
    .flat()
    .flatMap((value) => value.match(LISTED_VALUE) ?? [])
    .map((value) => (/^[^\s;(]*/.exec(value.trim())?.[0] ?? "").toLowerCase());
}

/**
 * The type a browser takes from a Content-Type: the last one listed that has a "/" and is not
 * a wildcard, lower-case and without its parameters. "" when it takes none.
 */
export function baseContentType(raw: HeaderValue): string {
  const named = listedTypes(raw).filter((type) => type.includes(SLASH) && type !== ANY_TYPE);
  const last = named[named.length - 1] ?? "";
  return UNKNOWN_TYPES.has(last) ? "" : last;
}

/**
 * Whether the type is a script's. Not HTML-sniffable, so passesContentTypeGating rejects it,
 * but the body is script (JSONP callbacks, inline config): checkJsResponseReflections gates it.
 */
export function isJsContentType(rawContentType: HeaderValue): boolean {
  return isJsMimeType(baseContentType(rawContentType));
}

const XML_CONTENT_TYPES = new Set<string>([
  "application/xml",
  "text/xml",
  "application/rss+xml",
  "application/atom+xml",
  "application/rdf+xml",
]);

// An XML document, read by its own generator (analysis/xmlSse.ts). Whether it is scanned at
// all still follows the content-type list.
export function isXmlContentType(raw: HeaderValue): boolean {
  return XML_CONTENT_TYPES.has(baseContentType(raw));
}

const JSON_TYPE = "application/json";
const RSC_FLIGHT_TYPE = "text/x-component";

/** A React Server Components payload: rows of JSON, never rendered as a page. */
export function isRscFlight(raw: HeaderValue): boolean {
  return baseContentType(raw) === RSC_FLIGHT_TYPE;
}

/** Whether the payload generators read a body as JSON. */
export function isJsonText(raw: HeaderValue): boolean {
  return baseContentType(raw) === JSON_TYPE || isRscFlight(raw);
}

const EVENT_STREAM_TYPE = "text/event-stream";
const NOSNIFF = "nosniff";
const CONTENT_TYPE = "Content-Type";
const CONTENT_TYPE_OPTIONS = "X-Content-Type-Options";

// Server-sent events: never rendered, but a line break in a field adds events (Q16).
export function isEventStream(raw: HeaderValue): boolean {
  return baseContentType(raw) === EVENT_STREAM_TYPE;
}

/** The options that decide which content types are scanned. */
export type ContentTypeOptions = Pick<
  EngineOptions,
  "checkJsResponseReflections" | "noSniffContentTypes"
>;

// What a body starts with for a browser to read it as HTML when no type is given (MIME
// Sniffing standard, "identifying a resource with an unknown MIME type").
const HTML_START =
  /^[\t\n\f\r ]*<(?:!--|(?:!doctype html|html|head|script|iframe|h1|div|font|table|a|style|title|body|br|b|p)[ >])/i;

// A Content-Type that names no type leaves the body to sniffing, as a missing one does.
function isSniffedAsHtml(response: HttpResponse): boolean {
  const type = response.getHeader(CONTENT_TYPE);
  return (
    nonBlankHeaderValue(type) !== undefined &&
    baseContentType(type).length === 0 &&
    !hasNoSniff(response.getHeader(CONTENT_TYPE_OPTIONS)) &&
    HTML_START.test(response.getBody()?.toText() ?? "")
  );
}

/**
 * Whether a response's body is scanned: an HTML-like or sniffable type, a standalone script
 * (behind its toggle) or an event stream.
 */
export function bodyScannable(response: HttpResponse, options: ContentTypeOptions): boolean {
  const type = response.getHeader(CONTENT_TYPE);
  const noSniff = response.getHeader(CONTENT_TYPE_OPTIONS);
  return (
    passesContentTypeGating(type, noSniff, options.noSniffContentTypes) ||
    (options.checkJsResponseReflections && isJsContentType(type)) ||
    isEventStream(type) ||
    isSniffedAsHtml(response)
  );
}

// Content-type gating (HTML-like or sniffable with missing headers)
export function passesContentTypeGating(
  rawContentType: HeaderValue,
  rawNoSniff: HeaderValue,
  noSniffContentTypes: readonly string[],
): boolean {
  const normalizedCT = nonBlankHeaderValue(rawContentType);
  const base = baseContentType(rawContentType);
  const isHtmlLike = base.length > 0 && noSniffContentTypes.includes(base);

  const isMissingCtAndNoNoSniff = !normalizedCT && !hasNoSniff(rawNoSniff);
  return isHtmlLike || isMissingCtAndNoNoSniff;
}

function hasNoSniff(raw: HeaderValue): boolean {
  return [raw ?? []].flat().join(",").toLowerCase().includes(NOSNIFF);
}
