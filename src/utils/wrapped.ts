import { CODEC_IDS, isWrapping, type Codec, type CodecInput } from "#core/codec";
import { decodeBase64, decodeUtf8, encodeBase64, encodeUtf8 } from "#utils/base64";

// Values wrapped in base64 or a JWT (docs/reflection-gap-plan.md, Q15). A wrapped value is
// unwrapped to its text, probed there, and wrapped again the same way for each probe.

const MIN_WRAPPED_LEN = 8;
// Padded base64 comes in groups of this many chars.
const BASE64_GROUP = 4;
const STD_B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const URL_B64 = /^[A-Za-z0-9_-]+$/;
const JWT = /^eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*$/;

function isPrintable(text: string): boolean {
  // eslint-disable-next-line no-control-regex -- the control chars are what it rejects
  return text.length > 0 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]/.test(text);
}

function base64Text(value: string): string | undefined {
  const bytes = decodeBase64(value);
  const text = bytes ? decodeUtf8(bytes) : undefined;
  return text !== undefined && isPrintable(text) ? text : undefined;
}

// An alphanumeric value fits either alphabet: padded-length ones are read as standard.
function isBase64Url(value: string): boolean {
  return URL_B64.test(value) && (/[-_]/.test(value) || value.length % BASE64_GROUP !== 0);
}

function isStandardBase64(value: string): boolean {
  return STD_B64.test(value) && value.length % BASE64_GROUP === 0 && !isBase64Url(value);
}

function jwtPayload(value: string): string | undefined {
  const [header = "", payload = ""] = value.split(".");
  const head = base64Text(header);
  if (!head || !/"alg"\s*:/.test(head)) {
    return undefined;
  }
  return base64Text(payload);
}

function jwtText({ value }: CodecInput): string | undefined {
  return value.length >= MIN_WRAPPED_LEN && JWT.test(value) ? jwtPayload(value) : undefined;
}

function base64UrlText({ value }: CodecInput): string | undefined {
  return value.length >= MIN_WRAPPED_LEN && isBase64Url(value) ? base64Text(value) : undefined;
}

function standardBase64Text({ value }: CodecInput): string | undefined {
  return value.length >= MIN_WRAPPED_LEN && isStandardBase64(value) ? base64Text(value) : undefined;
}

// A JWT keeps the header and signature of the token it came from: a server that reflects a
// claim of the changed token did not verify its signature.
function jwtWith(text: string, original: string): string {
  const [header, , signature] = original.split(".");
  return `${String(header)}.${encodeBase64(encodeUtf8(text), true)}.${String(signature)}`;
}

export const WRAPPINGS: readonly Codec[] = Object.freeze([
  Object.freeze({
    kind: "codec",
    id: CODEC_IDS.jwt,
    label: "a JWT's claims",
    decode: jwtText,
    encode: jwtWith,
  } as const),
  Object.freeze({
    kind: "codec",
    id: CODEC_IDS.base64url,
    label: "base64url",
    decode: base64UrlText,
    encode: (text: string) => encodeBase64(encodeUtf8(text), true),
  } as const),
  Object.freeze({
    kind: "codec",
    id: CODEC_IDS.base64,
    label: "base64",
    decode: standardBase64Text,
    encode: (text: string) => encodeBase64(encodeUtf8(text), false),
  } as const),
]);

/** The first wrapping in `codecs` the value is in, and its text. */
export function unwrap(
  value: string,
  codecs: readonly Codec[],
): { wrapping: Codec; text: string } | undefined {
  for (const codec of codecs) {
    const text = isWrapping(codec) ? codec.decode({ value }) : undefined;
    if (text !== undefined) {
      return { wrapping: codec, text };
    }
  }
  return undefined;
}
