/** The ids of the engine's own codecs. */
export const CODEC_IDS = {
  plus: "plus",
  url3: "url3",
  entity: "entity",
  js: "js",
  css: "css",
  nfkc: "nfkc",
  percentU: "percentU",
  upper: "upper",
  lower: "lower",
  jwt: "jwt",
  base64url: "base64url",
  base64: "base64",
} as const;

/**
 * A param value as a codec reads it.
 */
export interface CodecInput {
  /** The value as the server reads it: URL-decoded once for a query, form or cookie value. */
  value: string;
  /** The value as the request carries it, for a source the server URL-decodes. */
  wire?: string;
}

/**
 * A named, reversible encoding (docs/adr/0025). One without `encode` is a decoding a server may
 * apply before it reflects a value: the engine looks for the value decoded so. One with
 * `encode` is a wrapping: a param value in it is unwrapped, probed as text and wrapped again.
 */
export interface Codec {
  readonly kind: "codec";
  /** Plain for the engine's own, `owner/name` for a contributed one. */
  readonly id: string;
  /** How a report names the encoding, such as "HTML entities". */
  readonly label: string;
  /** Tried only on a value the server URL-decodes, with `wire` set. */
  readonly isWireLayer?: boolean;
  /** The text the value stands for once this encoding is undone; undefined when it is not in it. */
  decode(input: CodecInput): string | undefined;
  /** `text` put back in this encoding; `original` is the value it was decoded from. */
  encode?(text: string, original: string): string;
}

/** The part of a scan context that carries the engine's codecs. */
export interface CodecSdk {
  codecs: readonly Codec[];
}

/** Whether the codec is a wrapping, which params are unwrapped from. */
export function isWrapping(codec: Codec): codec is Codec & Required<Pick<Codec, "encode">> {
  return codec.encode !== undefined;
}
