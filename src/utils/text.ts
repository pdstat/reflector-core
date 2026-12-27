// Text & encoding related helpers
import type { EngineHooks, HookSdk } from "#core/hooks";
import { isWrapping, type Codec } from "#core/codec";
import type { ValueForm } from "#core/inputSource";
import { safeDecodeURIComponent } from "#utils/decode";

const DEFAULT_RANDOM_LENGTH = 8;
// Setting this bit lower-cases an ASCII letter.
const ASCII_LOWER_BIT = 0x20;

// Starts with a letter: a marker that lands in a tag-name position ("<VAL") must still
// open a tag, and "<" followed by a digit is parsed as text.
export function randomValue(
  hooks: Pick<EngineHooks, "random">,
  length = DEFAULT_RANDOM_LENGTH,
): string {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const chars = letters + "0123456789";
  let out = length > 0 ? letters.charAt(Math.floor(hooks.random() * letters.length)) : "";
  for (let i = 1; i < length; i++) {
    out += chars.charAt(Math.floor(hooks.random() * chars.length));
  }
  return out;
}

function containsUrlEncodedValues(str: unknown): boolean {
  if (typeof str !== "string" || str.length === 0) {
    return false;
  }
  // case-insensitive: handles %2a, %2A, etc.
  return /%[0-9A-F]{2}/i.test(str);
}

function findAll(text: string, needle: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (needle.length === 0) {
    return out;
  }

  let startIndex = 0;
  for (;;) {
    const start = text.indexOf(needle, startIndex);
    if (start === -1) {
      break;
    }
    const end = start + needle.length;
    out.push([start, end]);
    startIndex = end; // non-overlapping, same behavior as your original
  }
  return out;
}

// Whether `name` (lowercase ASCII) follows the "<" at body[ltAt], ASCII case-insensitively.
function opensTag(body: string, ltAt: number, name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    if ((body.charCodeAt(ltAt + 1 + i) | ASCII_LOWER_BIT) !== name.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/**
 * Every match of a /gi regex whose matches all start with "<" + name, the same matches
 * body.matchAll would give. `sticky` is that regex with the flags "iy" instead of "gi"; it
 * is tried only where such a tag opens, found with indexOf: QuickJS has no literal
 * prefilter, so a whole-body regex costs ~30 ns a char, half a second on a 12 MB script.
 *
 * Args:
 *   body: the text to search.
 *   name: the tag name, lowercase ASCII letters.
 *   sticky: the regex, with the "y" flag; its lastIndex is overwritten.
 */
export function matchTags(body: string, name: string, sticky: RegExp): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  let ltAt = body.indexOf("<");
  while (ltAt !== -1) {
    let next = ltAt + 1;
    if (opensTag(body, ltAt, name)) {
      sticky.lastIndex = ltAt;
      const match = sticky.exec(body);
      if (match) {
        out.push(match);
        next = ltAt + Math.max(match[0].length, 1);
      }
    }
    ltAt = body.indexOf("<", next);
  }
  return out;
}

export function findMatches(
  text: string | undefined,
  substring: string,
  isFromProbe = false,
  sdk?: HookSdk,
): Array<[number, number]> {
  if (!text) {
    return [];
  }

  // 1) literal match
  const literalMatches = findAll(text, substring);
  if (literalMatches.length > 0) {
    return literalMatches;
  }

  // If trying to find matches from a probe, no need to try decoding
  if (isFromProbe) {
    return [];
  }

  // If it doesn't look URL-encoded at all, we're done.
  if (!containsUrlEncodedValues(substring)) {
    return [];
  }

  if (sdk) {
    sdk.hooks.log(
      `[Reflector++] No literal matches for "${substring}", trying URL-decoded variants`,
    );
  }

  return decodedMatches(text, substring);
}

// Matches of `substring` URL-decoded once, else twice (a double-encoded input).
function decodedMatches(text: string, substring: string): Array<[number, number]> {
  let onceDecoded: string;
  try {
    onceDecoded = decodeURIComponent(substring);
  } catch {
    // malformed percent-encoding; nothing more to do
    return [];
  }

  const onceDecodedMatches = findAll(text, onceDecoded);
  if (onceDecodedMatches.length > 0) {
    return onceDecodedMatches;
  }

  try {
    const twiceDecoded = decodeURIComponent(onceDecoded);
    const twiceDecodedMatches = findAll(text, twiceDecoded);
    if (twiceDecodedMatches.length > 0) {
      return twiceDecodedMatches;
    }
  } catch {
    // second decode failed; fall through to empty result
  }

  return [];
}

export interface BaselineMatch {
  matches: Array<[number, number]>;
  // The text that was found: the value itself, or the value as the server decoded it.
  needle: string;
  decodedBy?: Codec;
}

// A wire value is the text the server URL-decodes, "+" being a space in a query or form pair
// only. A decoded value, a JSON leaf or path segment, is held as the server reads it.
const WIRE_FORMS: ReadonlySet<ValueForm> = new Set(["plus", "percent"]);
const PLUS_FORM: ValueForm = "plus";
const VERBATIM_FORM: ValueForm = "verbatim";
// As short a decoded text as a JSON leaf may be: shorter ones match by chance.
const MIN_DECODED_LEN = 4;

// The value as a server that decodes one more layer would reflect it, codec by codec: a wire
// value is read URL-decoded ("+" as a space in a query or form pair), and only wire values go
// through the wire-layer codecs. Forms no different from the value itself are dropped.
type DecodedForm = { needle: string; decodedBy: Codec };

function wireDecoded(value: string, form: ValueForm): string {
  return form === PLUS_FORM
    ? safeDecodeURIComponent(value.replace(/\+/g, " "))
    : safeDecodeURIComponent(value);
}

/** The value as the server reads it off the request: a wire value URL-decoded. */
export function serverTextOf(value: string, form: ValueForm): string {
  return WIRE_FORMS.has(form) ? wireDecoded(value, form) : value;
}

function isTriedOn(codec: Codec, isWire: boolean): boolean {
  return !isWrapping(codec) && (isWire || codec.isWireLayer !== true);
}

function serverDecodedForms(
  value: string,
  form: ValueForm,
  codecs: readonly Codec[],
): DecodedForm[] {
  const isWire = WIRE_FORMS.has(form);
  const input = isWire ? { value: wireDecoded(value, form), wire: value } : { value };
  const seen = new Set([value, isWire ? safeDecodeURIComponent(value) : value]);
  const forms: DecodedForm[] = [];
  for (const codec of codecs) {
    const needle = isTriedOn(codec, isWire) ? codec.decode(input) : undefined;
    if (needle === undefined || needle.length < MIN_DECODED_LEN || seen.has(needle)) {
      continue;
    }
    seen.add(needle);
    forms.push({ needle, decodedBy: codec });
  }
  return forms;
}

// findMatches may have matched the value URL-decoded once or twice: the needle is the text that
// matched, so payload generation finds it in the body.
function matchedText(text: string | undefined, [start, end]: [number, number]): string {
  return text?.slice(start, end) ?? "";
}

/**
 * Where a param value reflects in a response body: literally or URL-decoded (findMatches),
 * else as the server would reflect it after one of `codecs` decoded it (gap plan E6), tried
 * in order: the engine's own are "+" as a space, a third URL decode, HTML entities, JS escapes,
 * CSS escapes, NFKC or %u escapes, then upper- or lower-casing.
 *
 * Args:
 *   text: the response body.
 *   value: the param value as the request carries it.
 *   form: how the server reads the value; a verbatim one is matched literally and URL-decoded
 *     only.
 *   codecs: the engine's codecs; wrappings among them are skipped.
 *   sdk: for logging.
 */
export function findBaselineMatches(
  text: string | undefined,
  value: string,
  form: ValueForm,
  codecs: readonly Codec[],
  sdk?: HookSdk,
): BaselineMatch {
  const matches = findMatches(text, value, false, sdk);
  const first = matches[0];
  if (first) {
    return { matches, needle: matchedText(text, first) };
  }
  if (!text || form === VERBATIM_FORM) {
    return { matches, needle: value };
  }
  for (const decoded of serverDecodedForms(value, form, codecs)) {
    const found = findAll(text, decoded.needle);
    if (found.length === 0) {
      continue;
    }
    sdk?.hooks.log(
      `[Reflector++] "${value}" reflects after server ${decoded.decodedBy.id} decoding`,
    );
    return { matches: found, ...decoded };
  }
  return { matches: [], needle: value };
}

export function encVariants(raw: string): { url: string; html: string } {
  const url = encodeURIComponent(raw);
  const html = raw
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return { url, html };
}

// Count occurrences of each keyword string in given text using findMatches logic.
export function computeKeywordCounts(text: string, keywords: string[]): number[] {
  return keywords.map((k) => findMatches(text, k).length);
}
