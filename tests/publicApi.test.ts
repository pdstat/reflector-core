import * as api from "@pdstat/reflector-core";
import * as testing from "@pdstat/reflector-core/testing";

// A name added or removed here changes the public API (docs/adr/0026).
describe("the public API", () => {
  test("the package root exports these values", () => {
    expect(Object.keys(api).sort((left, right) => left.localeCompare(right)))
      .toMatchInlineSnapshot(`
      [
        "BODY_CHECK_ID",
        "buildEncodedSignalsSection",
        "buildEndpoint",
        "buildFindingTitle",
        "buildRequestContextLine",
        "buildStructuredDataBlock",
        "CAIDO_CAPABILITIES",
        "CONTEXT",
        "createEngine",
        "createEngineState",
        "DEFAULT_ENGINE_OPTIONS",
        "DEFAULT_EXTENSIONS",
        "generateReport",
        "HEADER_CHECK_ID",
        "HEADER_SOURCE_ID",
        "hostKey",
        "mergeEncodedSignals",
        "PATH_SOURCE_ID",
        "prettyPrintContext",
        "selectReportable",
        "SEVERITY_ORDER",
        "standardHooks",
      ]
    `);
  });

  test("./testing exports these values", () => {
    expect(Object.keys(testing).sort((left, right) => left.localeCompare(right)))
      .toMatchInlineSnapshot(`
      [
        "fakeBody",
        "fakeExchange",
        "fakePage",
        "fakeRequest",
        "fakeResponse",
        "fakeSpec",
        "fakeTransport",
        "freshState",
        "runFixture",
        "scanWith",
      ]
    `);
  });
});
