import { CODEC_IDS, type Codec, type CodecInput } from "#core/codec";
import {
  decodeCssEscapes,
  decodeHtmlEntitiesOnce,
  decodeJsEscapes,
  decodePercentU,
  safeDecodeURIComponent,
} from "#utils/decode";

// The decodings a server may apply before it reflects a value (gap plan E6), in the order the
// engine tries them. Each one gives up on a value without its escape syntax, so a plain value
// costs little; the case folds come last.

const PLUS = "+";
const AMPERSAND = "&";
const BACKSLASH = "\\";

function decodingCodec(
  codecId: string,
  label: string,
  decode: (input: CodecInput) => string | undefined,
  isWireLayer = false,
): Codec {
  const wireLayer = isWireLayer ? { isWireLayer } : {};
  return Object.freeze({ kind: "codec", id: codecId, label, decode, ...wireLayer });
}

function plusAsSpace({ wire }: CodecInput): string | undefined {
  return wire?.includes(PLUS) ? safeDecodeURIComponent(wire.replace(/\+/g, " ")) : undefined;
}

function thirdUrlLayer({ value, wire }: CodecInput): string | undefined {
  return wire !== undefined && /%25/i.test(wire)
    ? safeDecodeURIComponent(safeDecodeURIComponent(value))
    : undefined;
}

function htmlEntities({ value }: CodecInput): string | undefined {
  return value.includes(AMPERSAND) ? decodeHtmlEntitiesOnce(value) : undefined;
}

function jsEscapes({ value }: CodecInput): string | undefined {
  return value.includes(BACKSLASH) ? decodeJsEscapes(value) : undefined;
}

function cssEscapes({ value }: CodecInput): string | undefined {
  return value.includes(BACKSLASH) ? decodeCssEscapes(value) : undefined;
}

function nfkc({ value }: CodecInput): string | undefined {
  return /[\u0080-\uffff]/.test(value) ? value.normalize("NFKC") : undefined;
}

function percentU({ value }: CodecInput): string | undefined {
  return /%u[0-9a-f]{4}/i.test(value) ? decodePercentU(value) : undefined;
}

export const SERVER_DECODINGS: readonly Codec[] = Object.freeze([
  decodingCodec(CODEC_IDS.plus, '"+" as a space', plusAsSpace, true),
  decodingCodec(CODEC_IDS.url3, "a third layer of URL encoding", thirdUrlLayer, true),
  decodingCodec(CODEC_IDS.entity, "HTML entities", htmlEntities),
  decodingCodec(CODEC_IDS.js, "JS escapes", jsEscapes),
  decodingCodec(CODEC_IDS.css, "CSS escapes", cssEscapes),
  decodingCodec(CODEC_IDS.nfkc, "Unicode compatibility forms (NFKC)", nfkc),
  decodingCodec(CODEC_IDS.percentU, "%u escapes", percentU),
  decodingCodec(CODEC_IDS.upper, "upper-casing", ({ value }) => value.toUpperCase()),
  decodingCodec(CODEC_IDS.lower, "lower-casing", ({ value }) => value.toLowerCase()),
]);
