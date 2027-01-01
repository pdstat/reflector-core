import type { HttpRequest, ProbeSpec } from "#core/http";
import type { ExtensionError } from "#core/check";
import { recordExtensionError } from "#core/checkRunner";
import type { FoundParam, InputSource, InputSourceSdk, SourceContext } from "#core/inputSource";
import { optionsOf, stateOf, type ExtensionSettingsSdk } from "#core/extensionSettings";
import type { OptionsSdk } from "#core/options";
import { CODEC_IDS, type Codec, type CodecSdk } from "#core/codec";
import { SOURCE, type ParamSource, type RequestParameter } from "#core/types";
import { safeDecodeURIComponent } from "#utils/decode";
import { buildEndpoint } from "#utils/http";
import type { StateSdk } from "#core/state";
import { unwrap } from "#utils/wrapped";

const CHECKED_REQUEST_HEADERS = [
  "User-Agent",
  "Referer",
  "X-Forwarded-For",
  "X-Forwarded-Host",
  "Origin",
  "Accept-Language",
];

// Up to this length a value occurs in most pages by chance.
const AMBIGUOUS_VALUE_LENGTH = 2;
const MAX_VIEW_LENGTH = 32;
// Sources that pick no view of a page, or are part of its endpoint.
const VISIT_IGNORES: ReadonlySet<string> = new Set([
  SOURCE.Cookie,
  SOURCE.Header,
  SOURCE.Path,
  SOURCE.ParamName,
  SOURCE.RawUrl,
]);

const FETCH_METADATA_PREFIX = "sec-";
const SKIP_REQUEST_HEADERS = new Set([
  "host",
  "cookie",
  "authorization",
  "proxy-authorization",
  "content-type",
  "content-length",
  "accept",
  "accept-encoding",
  "connection",
  "upgrade",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "sec-fetch-user",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "if-modified-since",
  "if-none-match",
  "cache-control",
  "pragma",
  "te",
  "transfer-encoding",
]);

// Minimum length for a reflected request-header value to be tracked. Headers
// alone are gated (query/cookie params are not) because short header values
// match common substrings; 4 keeps realistic short values (e.g. 'en-US',
// short IPs) while filtering 1-3 char noise. Coincidental short matches still
// fail probe confirmation, so this only trades coverage against probe volume.
const MIN_HEADER_VALUE_LEN = 4;

const MIN_JSON_STRING_LEN = 4;
const MAX_JSON_PARAMS = 20;
const MAX_JSON_DEPTH = 5;

const MIN_PATH_SEGMENT_LEN = 4;

// Structural path segments only: infrastructure, build/asset dirs, framework
// names, and JS literals -- segments that are route plumbing, never a
// meaningful reflection target. Application words (search, admin, login, user,
// config, page, ...) are deliberately NOT skipped: a reflected app segment is
// a real finding, and the Path count-probe already suppresses natural-word
// false positives (a segment that only appears as page text reflects 0 times).
const COMMON_PATH_SEGMENTS = new Set([
  "api",
  "app",
  "www",
  "web",
  "src",
  "lib",
  "bin",
  "css",
  "img",
  "font",
  "fonts",
  "dist",
  "build",
  "static",
  "assets",
  "public",
  "images",
  "scripts",
  "styles",
  "index",
  "null",
  "true",
  "false",
  "undefined",
  "next",
  "react",
  "vue",
  "angular",
  "svelte",
  "node",
  "modules",
  "components",
  "views",
  "layout",
  "layouts",
]);

interface JsonSubParam {
  key: string;
  value: string;
  parentKey: string;
  jsonPath: string[];
}

function buildJsonPathDisplay(path: string[]): string {
  return path.reduce((acc, segment) => {
    if (/^\d+$/.test(segment)) {
      return `${acc}[${segment}]`;
    }
    return acc ? `${acc}.${segment}` : segment;
  }, "");
}

const JSON_OPENERS = new Set(["{", "["]);

function startsLikeJson(text: string): boolean {
  return JSON_OPENERS.has(text.trimStart()[0] ?? "");
}

function extractJsonStringValues(parentKey: string, rawValue: string): JsonSubParam[] {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawValue.replace(/\+/g, " "));
  } catch {
    return [];
  }
  if (!startsLikeJson(decoded)) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }
  return collectJsonStringLeaves(parsed).map((leaf) => ({
    key: `${parentKey}.${leaf.display}`,
    value: leaf.value,
    parentKey,
    jsonPath: leaf.jsonPath,
  }));
}

interface WrappedSubParam extends JsonSubParam {
  wrapping: Codec;
  jsonPath: string[];
}

const BASE64_TAG = "b64";
const BASE64_IDS: ReadonlySet<string> = new Set([CODEC_IDS.base64, CODEC_IDS.base64url]);

// How a wrapped param's key names its wrapping: "b64" for either base64, else the codec's id.
function wrappingTag(wrapping: Codec): string {
  return BASE64_IDS.has(wrapping.id) ? BASE64_TAG : wrapping.id;
}

// A base64 or JWT value (docs/reflection-gap-plan.md, Q15): its JSON string leaves, or its
// whole text when that is not JSON. A JWT is always JSON; only its claims are probed.
function extractWrappedValues(
  parentKey: string,
  rawValue: string,
  codecs: readonly Codec[],
): WrappedSubParam[] {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawValue);
  } catch {
    return [];
  }
  const found = unwrap(decoded, codecs);
  if (!found) {
    return [];
  }
  const tag = `${parentKey}[${wrappingTag(found.wrapping)}]`;
  const parsed = jsonObjectOf(found.text);
  if (parsed) {
    return collectJsonStringLeaves(parsed).map((leaf) => ({
      key: `${tag}.${leaf.display}`,
      value: leaf.value,
      parentKey,
      jsonPath: leaf.jsonPath,
      wrapping: found.wrapping,
    }));
  }
  if (found.wrapping.id === CODEC_IDS.jwt || found.text.length < MIN_JSON_STRING_LEN) {
    return [];
  }
  return [{ key: tag, value: found.text, parentKey, jsonPath: [], wrapping: found.wrapping }];
}

// The object or array `text` parses to when it looks like JSON, else undefined.
function jsonObjectOf(text: string): object | undefined {
  if (!startsLikeJson(text)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  return parsed && typeof parsed === "object" ? parsed : undefined;
}

interface JsonLeaf {
  display: string;
  value: string;
  jsonPath: string[];
}

// Walk a parsed JSON value and collect its string leaves (path + value), bounded by the
// same depth/count/length limits as extractJsonStringValues. Shared by the query/form-JSON
// path (which URL-decodes first) and the raw application/json request-body path.
function collectJsonStringLeaves(parsed: unknown): JsonLeaf[] {
  const results: JsonLeaf[] = [];
  function walk(obj: unknown, path: string[], depth: number) {
    if (depth > MAX_JSON_DEPTH || results.length >= MAX_JSON_PARAMS) {
      return;
    }
    if (typeof obj === "string") {
      if (obj.length >= MIN_JSON_STRING_LEN) {
        results.push({ display: buildJsonPathDisplay(path), value: obj, jsonPath: [...path] });
      }
      return;
    }
    for (const [k, child] of childEntries(obj)) {
      walk(child, [...path, k], depth + 1);
    }
  }
  walk(parsed, [], 0);
  return results;
}

// The key and value of each element of an array or entry of an object, in order.
function childEntries(obj: unknown): Array<[string, unknown]> {
  if (Array.isArray(obj)) {
    const entries: Array<[string, unknown]> = [];
    for (let i = 0; i < obj.length; i++) {
      entries.push([String(i), obj[i]]);
    }
    return entries;
  }
  if (typeof obj === "object" && obj !== null) {
    return Object.entries(obj);
  }
  return [];
}

interface PairSources {
  plain: ParamSource;
  wrapped: "UrlB64" | "BodyB64";
  json: ParamSource;
  shouldTrimKey: boolean;
}

function wrappedParams(
  key: string,
  value: string,
  sources: PairSources,
  codecs: readonly Codec[],
): FoundParam[] {
  return extractWrappedValues(key, value, codecs).map((sub) => ({
    key: sub.key,
    value: sub.value,
    source: sources.wrapped,
    parentKey: sub.parentKey,
    wrapping: sub.wrapping,
    ...(sub.jsonPath.length ? { jsonPath: sub.jsonPath } : {}),
  }));
}

function jsonParams(key: string, value: string, sources: PairSources): FoundParam[] {
  return extractJsonStringValues(key, value).map((sub) => ({
    key: sub.key,
    value: sub.value,
    source: sources.json,
    parentKey: sub.parentKey,
    jsonPath: sub.jsonPath,
  }));
}

// Query strings and urlencoded bodies: each key=value pair, then its wrapped and JSON leaves.
function encodedPairParams(
  text: string,
  sources: PairSources,
  codecs: readonly Codec[],
): FoundParam[] {
  const found: FoundParam[] = [];
  for (const pair of text.split("&")) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex === -1) {
      continue;
    }
    const rawKey = pair.slice(0, eqIndex);
    const key = sources.shouldTrimKey ? rawKey.trim() : rawKey;
    const value = pair.slice(eqIndex + 1);
    found.push({ key, value, source: sources.plain });
    found.push(...wrappedParams(key, value, sources, codecs));
    found.push(...jsonParams(key, value, sources));
  }
  return found;
}

/** The query's pairs, and the wrapped and JSON values inside them. */
export function queryParams(spec: ProbeSpec, ctx: SourceContext): FoundParam[] {
  const rawQuery = spec.getQuery();
  if (!rawQuery) {
    return [];
  }
  const sources: PairSources = {
    plain: "URL",
    wrapped: "UrlB64",
    json: "UrlJson",
    shouldTrimKey: false,
  };
  return encodedPairParams(rawQuery, sources, ctx.codecs);
}

/** The request's cookies. */
export function cookieParams(spec: ProbeSpec): FoundParam[] {
  const cookiesHeader = spec.getHeader("Cookie")?.join("; ") ?? "";
  const found: FoundParam[] = [];
  for (const cookie of cookiesHeader ? cookiesHeader.split(";") : []) {
    const eqIndex = cookie.indexOf("=");
    if (eqIndex !== -1) {
      const key = cookie.slice(0, eqIndex).trim();
      found.push({ key, value: cookie.slice(eqIndex + 1).trim(), source: "Cookie" });
    }
  }
  return found;
}

// A raw application/json body: its string leaves, for JSON APIs that reflect body values.
function rawJsonBodyParams(text: string): FoundParam[] {
  const parsed = jsonObjectOf(text);
  if (!parsed) {
    return [];
  }
  return collectJsonStringLeaves(parsed).map((leaf) => ({
    key: `body.${leaf.display}`,
    value: leaf.value,
    source: "BodyJsonRaw",
    jsonPath: leaf.jsonPath,
  }));
}

function firstHeaderValue(spec: ProbeSpec, name: string): string {
  return spec.getHeader(name)?.[0] ?? "";
}

const POST_METHOD = "POST";
const JSON_CONTENT_TYPE = "application/json";
const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded";

/** A POST body's JSON leaves or form pairs, with the wrapped and JSON values in a pair. */
export function bodyParams(spec: ProbeSpec, ctx: SourceContext): FoundParam[] {
  const bodyObj = ctx.method === POST_METHOD ? spec.getBody() : undefined;
  if (!bodyObj) {
    return [];
  }
  const contentType = firstHeaderValue(spec, "Content-Type");
  const found: FoundParam[] = [];
  if (contentType.includes(JSON_CONTENT_TYPE)) {
    found.push(...rawJsonBodyParams(bodyObj.toText()));
  }
  if (contentType.includes(FORM_CONTENT_TYPE)) {
    const sources: PairSources = {
      plain: "Body",
      wrapped: "BodyB64",
      json: "BodyJson",
      shouldTrimKey: true,
    };
    found.push(...encodedPairParams(bodyObj.toText(), sources, ctx.codecs));
  }
  return found;
}

function isHeaderSkipped(lower: string): boolean {
  return SKIP_REQUEST_HEADERS.has(lower) || lower.startsWith(FETCH_METADATA_PREFIX);
}

/** Request headers reflected in the response body: the usual suspects, then any custom ones. */
export function headerParams(spec: ProbeSpec): FoundParam[] {
  const names = [
    ...CHECKED_REQUEST_HEADERS,
    ...Object.keys(spec.getHeaders()).filter((name) => !isHeaderSkipped(name.toLowerCase())),
  ];
  const seenHeaders = new Set<string>();
  const found: FoundParam[] = [];
  for (const name of names) {
    const lower = name.toLowerCase();
    const value = spec.getHeader(name)?.[0];
    if (seenHeaders.has(lower) || !value || value.length < MIN_HEADER_VALUE_LEN) {
      continue;
    }
    seenHeaders.add(lower);
    found.push({ key: `header:${name}`, value, source: "Header" });
  }
  return found;
}

function isSegmentSkipped(seg: string): boolean {
  return (
    seg.length < MIN_PATH_SEGMENT_LEN ||
    COMMON_PATH_SEGMENTS.has(seg.toLowerCase()) ||
    /^\d+$/.test(seg)
  );
}

function allPathParams(spec: ProbeSpec): FoundParam[] {
  const segments = spec.getPath().split("/").filter(Boolean);
  return segments.map((segment, index) => {
    const seg = safeDecodeURIComponent(segment);
    return { key: `path:${String(index)}:${seg}`, value: seg, source: "Path" };
  });
}

/** The path's segments, but for short, numeric and structural ones. */
export function pathParams(spec: ProbeSpec): FoundParam[] {
  return allPathParams(spec).filter(({ value = "" }) => !isSegmentSkipped(value));
}

/** The short, numeric and structural segments that pathParams leaves out. */
export function skippedPathParams(spec: ProbeSpec): FoundParam[] {
  return allPathParams(spec).filter(({ value = "" }) => isSegmentSkipped(value));
}

// The scan's errors are optional: an enumeration outside a scan only logs a failing source.
type EnumerationSdk = OptionsSdk &
  StateSdk &
  CodecSdk &
  InputSourceSdk &
  Partial<ExtensionSettingsSdk> & { errors?: ExtensionError[] };

interface Enumeration {
  spec: ProbeSpec;
  sdk: EnumerationSdk;
  endpoint: string;
  method: string;
  code: number;
}

// One source's params, with the method, status and the form its source declares. A param of
// a source it did not declare is dropped, and a source that throws gives none.
function paramsOf(run: Enumeration, inputSource: InputSource): RequestParameter[] {
  const { sdk, method, code } = run;
  let found: FoundParam[];
  try {
    found = inputSource.enumerate(run.spec, {
      codecs: sdk.codecs,
      method,
      options: optionsOf(inputSource, sdk),
      state: stateOf(inputSource, sdk.state),
    });
  } catch (error) {
    recordExtensionError(sdk, inputSource.id, "enumerate", error);
    return [];
  }
  const params: RequestParameter[] = [];
  for (const param of found) {
    const form = inputSource.sources[param.source];
    if (form === undefined) {
      sdk.hooks.log(
        `[Reflector++] Input source "${inputSource.id}" gave an undeclared source "${param.source}"`,
      );
      continue;
    }
    params.push({ ...param, method, code, form });
  }
  return params;
}

/** Whether a value is too short to be found by a search of the response. */
export function isAmbiguousValue(value: string | undefined): boolean {
  return (value ?? "").length <= AMBIGUOUS_VALUE_LENGTH;
}

// The query and body values a request sends. A long one (a token, a text) picks no view of the
// page and can differ on every request, so only its param's name counts.
function valuesSent(params: RequestParameter[]): string {
  return params
    .filter(({ source }) => !VISIT_IGNORES.has(source))
    .map(({ key, value = "" }) => [key, value.length > MAX_VIEW_LENGTH ? "" : value].join("="))
    .join("\u0000");
}

// The params to test in a request with a value, or a set of values, new to the endpoint, which
// are recorded. Either may move the others' reflections, so seen ones are listed too, except
// where finding them would take a request of its own.
function trackedParams(run: Enumeration, params: RequestParameter[]): RequestParameter[] {
  const store = run.sdk.state.bodyParams;
  const listed = new Map<string, RequestParameter>();
  const { visit, isNew } = store.visit(run.endpoint, valuesSent(params));
  let hasNewValue = isNew;
  for (const param of params) {
    const identity = [param.source, param.key, param.value].join("\u0000");
    if (!param.key || listed.has(identity) || store.isConfirmed(run.endpoint, param)) {
      continue;
    }
    const isRepeat = store.paramTested(run.endpoint, param);
    if (!isRepeat) {
      store.addParam(run.endpoint, param);
      hasNewValue = true;
    } else if (isAmbiguousValue(param.value)) {
      continue;
    }
    listed.set(identity, { ...param, visit, isRepeat });
  }
  return hasNewValue ? [...listed.values()] : [];
}

/**
 * The request's params, from each input source in order. With `shouldTrack` (not for a
 * header-only scan), a request with no value or set of values new to the endpoint gives none,
 * and a param confirmed there by name is left out.
 */
export function enumerateRequestParameters(
  requestOrSpec: HttpRequest | ProbeSpec,
  sdk: EnumerationSdk,
  responseCode?: number,
  shouldTrack: boolean = true,
): RequestParameter[] {
  const spec = "toSpec" in requestOrSpec ? requestOrSpec.toSpec() : requestOrSpec;
  const run: Enumeration = {
    spec,
    sdk,
    endpoint: buildEndpoint(spec),
    method: spec.getMethod() || "GET",
    code: typeof responseCode === "number" ? responseCode : 0,
  };
  const found = sdk.inputSources.flatMap((inputSource) => paramsOf(run, inputSource));
  const params = shouldTrack ? trackedParams(run, found) : found;
  if (params.length === 0) {
    sdk.hooks.log("[Reflector++] No (new) parameters found");
  }
  return params;
}
