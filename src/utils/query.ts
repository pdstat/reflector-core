import type { ProbeSpec } from "#core/http";
import type { EngineHooks, HookSdk } from "#core/hooks";
import { sourceDeclaring, type InputSourceSdk, type ValueForm } from "#core/inputSource";
import { SOURCE, type RequestParameter } from "#core/types";
import { randomValue } from "#utils/text";

// What a browser leaves raw in a query string. A reflection of the raw query carries only
// these, or a char the server decoded (docs/reflection-gap-plan.md, Q18). "'" is not one: it is
// in the WHATWG special-query percent-encode set, and Caido's proxy encodes it too.
const RAW_QUERY_CHARS = new Set([
  "!",
  "$",
  "(",
  ")",
  "*",
  ",",
  ";",
  ":",
  "@",
  "{",
  "}",
  "|",
  "\\",
  "^",
  "/",
  "?",
  "`",
]);

const HEX_RADIX = 16;

// encodeURIComponent leaves ' ! ( ) * raw: percent-encode whichever of them a browser does.
function percentEncode(char: string): string {
  return encodeURIComponent(char).replace(
    /[!'()*]/g,
    (match) => `%${match.charCodeAt(0).toString(HEX_RADIX).toUpperCase()}`,
  );
}

function encodeAsBrowserQuery(raw: string): string {
  return Array.from(raw)
    .map((char) => (RAW_QUERY_CHARS.has(char) ? char : percentEncode(char)))
    .join("");
}

const POST = "POST";
const FORM_CONTENT_TYPE = "application/x-www-form-urlencoded";

function isFormPost(spec: ProbeSpec): boolean {
  const contentType = spec.getHeader("Content-Type")?.[0] ?? "";
  return spec.getMethod() === POST && contentType.includes(FORM_CONTENT_TYPE);
}

// Appends `name=value` to the form body of a form POST, else to the query.
export function addPair(spec: ProbeSpec, name: string, value: string): void {
  const pair = `${name}=${value}`;
  if (isFormPost(spec)) {
    const body = spec.getBody()?.toText() ?? "";
    spec.setBody(withPair(body, pair));
    return;
  }
  const query = spec.getQuery();
  spec.setQuery(withPair(query, pair));
}

function withPair(pairs: string, pair: string): string {
  return pairs ? `${pairs}&${pair}` : pair;
}

// `rewrite` gets undefined for a pair with no "=" (`?https://site.example/`). With
// `isEveryPair` it rewrites each pair of that name, not just the first.
function rewriteIn(
  raw: string,
  name: string,
  rewrite: (value: string | undefined) => string,
  isEveryPair = false,
): string | undefined {
  let rewrites = 0;
  const pairs = raw.split("&").map((pair) => {
    const eqIndex = pair.indexOf("=");
    if (
      (rewrites > 0 && !isEveryPair) ||
      (eqIndex === -1 ? pair : pair.slice(0, eqIndex)) !== name
    ) {
      return pair;
    }
    rewrites += 1;
    return rewrite(eqIndex === -1 ? undefined : pair.slice(eqIndex + 1));
  });
  return rewrites > 0 ? pairs.join("&") : undefined;
}

// Rewrites the first pair named `name` (raw, not decoded) in the query, else the body,
// leaving every other pair byte for byte. `isBodyOnly` skips the query.
export function rewritePair(
  spec: ProbeSpec,
  name: string,
  rewrite: (value: string | undefined) => string,
  isBodyOnly = false,
): void {
  const query = isBodyOnly ? undefined : rewriteIn(spec.getQuery(), name, rewrite);
  if (query !== undefined) {
    spec.setQuery(query);
    return;
  }
  rewriteBodyPair(spec, name, rewrite);
}

function rewriteBodyPair(
  spec: ProbeSpec,
  name: string,
  rewrite: (value: string | undefined) => string,
): void {
  const body = spec.getBody()?.toText();
  const rewritten = body ? rewriteIn(body, name, rewrite) : undefined;
  if (rewritten !== undefined) {
    spec.setBody(rewritten);
  }
}

// A wire value is URL-decoded in transit, so its probe is URL-encoded; a decoded value is
// encoded by its source and a verbatim one sent as it is, else the char never reflects raw.
// A raw query is encoded as a browser would, and so is a "'" in a query name or value: left raw, it
// shows up raw on a page that echoes the query undecoded, where a victim's never would.
const URL_ENCODED_FORMS: ReadonlySet<ValueForm> = new Set(["plus", "percent"]);

/** `raw` encoded as `param`'s form needs, for a probe value given to its input source. */
export function encodeForSource(param: RequestParameter, raw: string): string {
  if (param.source === SOURCE.RawUrl) {
    return encodeAsBrowserQuery(raw);
  }
  const value = URL_ENCODED_FORMS.has(param.form) ? encodeURIComponent(raw) : raw;
  const isInQuery = param.source === SOURCE.URL || param.source === SOURCE.ParamName;
  return isInQuery ? value.replaceAll("'", "%27") : value;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function jsonKey(seg: string): string | number {
  return /^\d+$/.test(seg) ? parseInt(seg, 10) : seg;
}

function setJsonLeaf(json: unknown, path: string[], value: string): void {
  let target = json;
  for (const seg of path.slice(0, -1)) {
    target = isObject(target) ? Reflect.get(target, jsonKey(seg)) : undefined;
    if (target === null || target === undefined) {
      throw new Error(`JSON path ${path.join(".")} not found`);
    }
  }
  const last = path.at(-1);
  if (last === undefined || !isObject(target)) {
    throw new TypeError(`JSON path ${path.join(".")} does not end in an object`);
  }
  Reflect.set(target, jsonKey(last), value);
}

// The raw pair value of a wrapped param with `newValue` placed in its text and wrapped again.
// undefined when the value no longer unwraps the same way.
function rewrappedValue(
  raw: string,
  param: RequestParameter,
  newValue: string,
): string | undefined {
  const original = decodeURIComponent(raw);
  const wrapping = param.wrapping;
  const found = wrapping?.encode ? wrapping.decode({ value: original }) : undefined;
  if (!wrapping?.encode || found === undefined) {
    return undefined;
  }
  let text = newValue;
  if (param.jsonPath?.length) {
    const json: unknown = JSON.parse(found);
    setJsonLeaf(json, param.jsonPath, newValue);
    text = JSON.stringify(json);
  }
  return encodeURIComponent(wrapping.encode(text, original));
}

// Puts `text` as it is in place of a Path param's segment (key `path:<index>:...`, counting
// non-empty segments). Raw, so a "/" in it adds a segment: "/" + marker makes "//marker".
export function setPathSegment(
  requestSpec: ProbeSpec,
  param: RequestParameter,
  text: string,
): void {
  const segIdx = parseInt(param.key.split(":")[1] ?? "", 10);
  const segments = requestSpec.getPath().split("/");
  let realIdx = 0;
  for (let j = 0; j < segments.length; j++) {
    if (segments[j]?.length === 0) {
      continue;
    }
    if (realIdx === segIdx) {
      segments[j] = text;
      break;
    }
    realIdx++;
  }
  requestSpec.setPath(segments.join("/"));
}

export type Mutator = (
  spec: ProbeSpec,
  param: RequestParameter,
  value: string,
  hooks: EngineHooks,
) => void;

function mutateParamName(spec: ProbeSpec, param: RequestParameter, value: string): void {
  if (param.parentKey) {
    rewritePair(spec, param.parentKey, (pairValue) =>
      pairValue === undefined ? value : `${value}=${pairValue}`,
    );
  }
}

function mutateRawUrl(spec: ProbeSpec, param: RequestParameter, value: string): void {
  const key = param.parentKey;
  if (key) {
    rewritePair(spec, key, () => `${key}=${value}`);
  }
}

export function mutateWrapped(spec: ProbeSpec, param: RequestParameter, value: string): void {
  const key = param.parentKey;
  if (!key) {
    return;
  }
  rewritePair(
    spec,
    key,
    (raw = "") => `${key}=${rewrappedValue(raw, param, value) ?? raw}`,
    param.source === SOURCE.BodyB64,
  );
}

function isCookieNamed(part: string, name: string): boolean {
  const eqIndex = part.indexOf("=");
  return eqIndex !== -1 && part.slice(0, eqIndex).trim() === name;
}

function rewriteCookie(raw: string, name: string, value: string): string | undefined {
  const parts = raw
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.some((part) => isCookieNamed(part, name))) {
    return undefined;
  }
  return parts.map((part) => (isCookieNamed(part, name) ? `${name}=${value}` : part)).join("; ");
}

export function mutateCookie(spec: ProbeSpec, param: RequestParameter, value: string): void {
  const raw = spec.getHeader("Cookie")?.join("; ") ?? "";
  if (!raw) {
    return;
  }
  const cookie = rewriteCookie(raw, param.key, value);
  if (cookie !== undefined) {
    spec.setHeader("Cookie", cookie);
  }
}

// Only the probed pair changes: every other byte of the query or form is sent as it was
// (a decoded %26 or %20 elsewhere splits a pair or breaks the request). Each pair of a
// repeated name gets the probe, as a server may read the first or the last.
export function mutateQuery(spec: ProbeSpec, param: RequestParameter, value: string): void {
  const query = rewriteIn(spec.getQuery(), param.key, () => `${param.key}=${value}`, true);
  if (query !== undefined) {
    spec.setQuery(query);
  }
}

function decodedOrUndefined(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

function withJsonLeaf(
  pair: string,
  eqIndex: number,
  path: string[],
  value: string,
): string | undefined {
  const decoded = decodedOrUndefined(pair.slice(eqIndex + 1).replace(/\+/g, " "));
  if (decoded === undefined) {
    return undefined;
  }
  try {
    const json: unknown = JSON.parse(decoded);
    setJsonLeaf(json, path, value);
    return `${pair.slice(0, eqIndex)}=${encodeURIComponent(JSON.stringify(json))}`;
  } catch {
    return undefined;
  }
}

function jsonPairWithLeaf(
  pair: string,
  parentKey: string,
  path: string[],
  value: string,
): string | undefined {
  const eqIndex = pair.indexOf("=");
  if (eqIndex === -1 || decodedOrUndefined(pair.slice(0, eqIndex)) !== parentKey) {
    return undefined;
  }
  return withJsonLeaf(pair, eqIndex, path, value);
}

// Sets the leaf at `path` in the JSON value of the first pair named `parentKey` that parses.
function rewriteJsonPair(
  raw: string,
  parentKey: string,
  path: string[],
  value: string,
): string | undefined {
  const pairs = raw.split("&");
  for (const [index, pair] of pairs.entries()) {
    const replaced = jsonPairWithLeaf(pair, parentKey, path, value);
    if (replaced !== undefined) {
      pairs[index] = replaced;
      return pairs.join("&");
    }
  }
  return undefined;
}

export function mutateUrlJson(spec: ProbeSpec, param: RequestParameter, value: string): void {
  if (!param.parentKey || !param.jsonPath?.length) {
    return;
  }
  const query = rewriteJsonPair(spec.getQuery(), param.parentKey, param.jsonPath, value);
  if (query !== undefined) {
    spec.setQuery(query);
  }
}

export function mutateBodyJson(spec: ProbeSpec, param: RequestParameter, value: string): void {
  if (!param.parentKey || !param.jsonPath?.length) {
    return;
  }
  const bodyText = spec.getBody()?.toText();
  if (!bodyText) {
    return;
  }
  const body = rewriteJsonPair(bodyText, param.parentKey, param.jsonPath, value);
  if (body !== undefined) {
    spec.setBody(body);
  }
}

export function mutateBodyJsonRaw(spec: ProbeSpec, param: RequestParameter, value: string): void {
  if (!param.jsonPath?.length) {
    return;
  }
  const bodyText = spec.getBody()?.toText();
  if (!bodyText) {
    return;
  }
  try {
    const json: unknown = JSON.parse(bodyText);
    setJsonLeaf(json, param.jsonPath, value);
    spec.setBody(JSON.stringify(json));
  } catch {
    /* leave body unchanged on malformed JSON / missing path */
  }
}

export function mutateBody(spec: ProbeSpec, param: RequestParameter, value: string): void {
  if (!spec.getBody()) {
    return;
  }
  const bodyText = spec.getBody()?.toText();
  if (!bodyText) {
    return;
  }
  const form = rewriteIn(bodyText, param.key, () => `${param.key}=${value}`, true);
  if (form !== undefined) {
    spec.setBody(form);
  }
}

export function mutateHeader(
  spec: ProbeSpec,
  param: RequestParameter,
  value: string,
  hooks: EngineHooks,
): void {
  spec.setHeader(param.key.replace(/^header:/, ""), value);
  const buster = param.cacheBuster;
  if (buster) {
    rewritePair(spec, buster, () => `${buster}=${randomValue(hooks)}`);
  }
}

export function mutatePath(spec: ProbeSpec, param: RequestParameter, value: string): void {
  setPathSegment(spec, param, encodeURIComponent(value));
}

// The params the engine's checks add, which no input source enumerates.
const CHECK_MUTATORS = new Map<string, Mutator>([
  ["ParamName", mutateParamName],
  ["RawUrl", mutateRawUrl],
]);

function mutatorFor(sdk: InputSourceSdk, source: string): Mutator | undefined {
  const inputSource = sourceDeclaring(sdk.inputSources, source);
  return inputSource ? inputSource.inject.bind(inputSource) : CHECK_MUTATORS.get(source);
}

/**
 * Puts `newValue`, encoded for the param's form (encodeForSource), in place of the param's
 * value in `requestSpec`, through the input source that declares the param's source.
 */
export function mutateParamValue(
  requestSpec: ProbeSpec,
  param: RequestParameter,
  newValue: string,
  sdk: HookSdk & InputSourceSdk,
): void {
  // A server that takes only values of its own shape gets the probe after that value.
  if (param.valuePrefix) {
    newValue = encodeForSource(param, param.valuePrefix) + newValue;
  }
  try {
    mutatorFor(sdk, param.source)?.(requestSpec, param, newValue, sdk.hooks);
  } catch (error) {
    sdk.hooks.log(`[Reflector++] mutateParamValue error: ${String(error)}`);
  }
}
