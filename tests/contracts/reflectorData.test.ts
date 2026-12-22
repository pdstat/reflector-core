import { CONTRIBUTED_ID } from "#core/contributed";
import { GADGET_TYPES, type ParamSource, type SeverityTier } from "#core/types";
import { SERVER_DECODINGS } from "#utils/serverDecodings";

import { reflectorDataProblems, reflectorDataSchema } from "./reflectorData";

// One key per member of each union the schema repeats: the compiler checks each table against
// its type, and the tests below check the schema against the table.
const SOURCES = {
  URL: true,
  UrlJson: true,
  Cookie: true,
  Body: true,
  BodyJson: true,
  BodyJsonRaw: false, // reported as Body
  Header: true,
  Path: true,
  ParamName: true,
  RawUrl: true,
  UrlB64: true,
  BodyB64: true,
} as const satisfies Record<ParamSource, boolean>;

const SEVERITIES = {
  critical: true,
  high: true,
  medium: true,
  low: true,
  info: true,
} as const satisfies Record<SeverityTier, true>;

interface SchemaProperty {
  enum?: string[];
  pattern?: string;
  anyOf?: SchemaProperty[];
}

function schemaProperty(property: string): SchemaProperty {
  const defs = reflectorDataSchema["$defs"] as {
    entry: { properties: Record<string, SchemaProperty> };
  };
  return defs.entry.properties[property] ?? {};
}

function sorted(names: readonly string[]): string[] {
  return [...names].sort((left, right) => left.localeCompare(right));
}

function schemaEnum(property: string): string[] {
  return sorted(schemaProperty(property).enum ?? []);
}

function reported(table: Record<string, boolean>): string[] {
  return Object.entries(table)
    .filter(([, isReported]) => isReported)
    .map(([name]) => name)
    .sort((left, right) => left.localeCompare(right));
}

const VALID_ENTRY = {
  param: "q",
  source: "URL",
  context: "Script String (')",
  severity: "high",
  confirmed: true,
  chars: ["'", "<"],
  reflections: 2,
  gadget: false,
};

describe("the REFLECTOR_DATA schema", () => {
  test("lists every severity the engine reports", () => {
    expect(schemaEnum("severity")).toEqual(reported(SEVERITIES));
  });

  test("gadgetType is one of the engine's gadgets or a contributed one", () => {
    const [builtIn, contributed] = schemaProperty("gadgetType").anyOf ?? [];
    expect(sorted(builtIn?.enum ?? [])).toEqual(sorted(GADGET_TYPES));
    expect(contributed?.pattern).toBe(CONTRIBUTED_ID.source);
  });

  test("accepts a contributed context, gadget and extra data", () => {
    const contributed = {
      ...VALID_ENTRY,
      context: "acme/graphql-error",
      gadget: true,
      gadgetType: "acme/introspection",
      extra: { "acme/graphql": { operation: "query" } },
    };
    expect(reflectorDataProblems([contributed])).toEqual([]);
  });

  test("source is a built-in source the backend reports or a contributed one", () => {
    const [builtIn, contributed] = schemaProperty("source").anyOf ?? [];
    expect(sorted(builtIn?.enum ?? [])).toEqual(reported(SOURCES));
    expect(contributed?.pattern).toBe(CONTRIBUTED_ID.source);
  });

  test("accepts a contributed input source's name as source", () => {
    expect(reflectorDataProblems([{ ...VALID_ENTRY, source: "acme/graphql" }])).toEqual([]);
  });

  test("serverDecodes is a built-in decoding's id or a contributed codec's id", () => {
    const [builtIn, contributed] = schemaProperty("serverDecodes").anyOf ?? [];
    expect(sorted(builtIn?.enum ?? [])).toEqual(
      sorted(SERVER_DECODINGS.map((decoding) => decoding.id)),
    );
    expect(contributed?.pattern).toBe(CONTRIBUTED_ID.source);
  });

  test("accepts a contributed codec's id as serverDecodes", () => {
    expect(reflectorDataProblems([{ ...VALID_ENTRY, serverDecodes: "acme/rot13" }])).toEqual([]);
  });

  test("accepts a confirmed entry, an unconfirmed info entry and a gadget", () => {
    const data = [
      VALID_ENTRY,
      { ...VALID_ENTRY, severity: "info", confirmed: false, chars: [] },
      { ...VALID_ENTRY, severity: "low", gadget: true, gadgetType: "name-control" },
      {
        ...VALID_ENTRY,
        variants: { "<": [{ form: "%3C", via: "url", layer: "server" }] },
        cspBypassFor: ["https://app.test"],
        serverDecodes: "plus",
      },
    ];
    expect(reflectorDataProblems(data)).toEqual([]);
  });

  test.each([
    ["an unconfirmed entry above info", { confirmed: false, chars: [] }],
    ["an unconfirmed entry with chars", { confirmed: false, severity: "info" }],
    ["a confirmed info entry", { severity: "info" }],
    [
      "an unconfirmed gadget",
      { confirmed: false, severity: "info", chars: [], gadget: true, gadgetType: "rfd" },
    ],
    ["a gadget with no type", { gadget: true }],
    ["a gadget type on a non-gadget", { gadgetType: "rfd" }],
    ["an unknown gadget type", { gadget: true, gadgetType: "not-a-gadget" }],
    ["an unknown source", { source: "BodyJsonRaw" }],
    ["an unknown built-in decoding", { serverDecodes: "rot13" }],
    ["a wrapping as serverDecodes", { serverDecodes: "base64" }],
    ["no reflections", { reflections: 0 }],
    ["a repeated char", { chars: ["<", "<"] }],
    ["an empty char", { chars: [""] }],
    ["an unknown field", { other: 1 }],
    ["extra data that is not by extension id", { extra: { graphql: 1 } }],
    ["empty extra data", { extra: {} }],
    [
      "a variant in an unknown layer",
      { variants: { "<": [{ form: "%3C", via: "url", layer: "proxy" }] } },
    ],
  ])("rejects %s", (_name, change) => {
    expect(reflectorDataProblems([{ ...VALID_ENTRY, ...change }])).not.toEqual([]);
  });

  test("rejects a missing field and an empty list", () => {
    const withoutReflections = Object.fromEntries(
      Object.entries(VALID_ENTRY).filter(([key]) => key !== "reflections"),
    );
    expect(reflectorDataProblems([withoutReflections])).not.toEqual([]);
    expect(reflectorDataProblems([])).not.toEqual([]);
  });

  test("rejects a context label that maps to no canonical context", () => {
    expect(reflectorDataProblems([{ ...VALID_ENTRY, context: "Nowhere" }])).toEqual([
      'context "Nowhere" maps to no canonical context',
    ]);
  });
});
