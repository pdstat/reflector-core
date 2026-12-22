import { buildStructuredDataBlock, type ScanResult } from "@pdstat/reflector-core";
import {
  fakePage,
  fakeRequest,
  fakeTransport,
  freshState,
  scanWith,
} from "@pdstat/reflector-core/testing";
import { reflectorDataBlockProblems } from "@pdstat/reflector-core/testing/contract";

import { DEBUG_PARAM_CHECK } from "./debugParamCheck.js";

const TRACE = "<pre>Error: boom\n    at render (/srv/app/page.js:12:7)</pre>";

// A site that shows a stack trace when `debug` is "true".
function debugSite() {
  return fakeTransport((spec) => fakePage(spec.getQuery().includes("debug=true") ? TRACE : ""));
}

function reflections(result: ScanResult) {
  return result.status === "complete" ? result.reflections : [];
}

describe("the debug param check", () => {
  test("reports the value that brings out a stack trace, keeping the page's own query", async () => {
    const transport = debugSite();
    const request = fakeRequest({ url: "https://shop.example/item?id=7" });
    const result = await scanWith([DEBUG_PARAM_CHECK], { request, transport });
    expect(transport.sent.map((spec) => spec.getQuery())).toEqual([
      "id=7&debug=1",
      "id=7&debug=true",
    ]);
    expect(reflections(result)).toMatchObject([
      { name: "debug", value: "true", context: "acme/stack-trace", confirmed: true },
    ]);
    expect(result.errors).toEqual([]);
    expect(reflectorDataBlockProblems(buildStructuredDataBlock(reflections(result)))).toEqual([]);
  });

  test("finds nothing on a page that ignores the param", async () => {
    const result = await scanWith([DEBUG_PARAM_CHECK]);
    expect(reflections(result)).toEqual([]);
  });

  test("a page that already shows a stack trace is not probed", async () => {
    const transport = debugSite();
    await scanWith([DEBUG_PARAM_CHECK], { response: fakePage(TRACE), transport });
    expect(transport.sent).toHaveLength(0);
  });

  test("a page is probed once per engine state", async () => {
    const transport = debugSite();
    const state = freshState();
    await scanWith([DEBUG_PARAM_CHECK], { transport, state });
    const first = transport.sent.length;
    await scanWith([DEBUG_PARAM_CHECK], { transport, state });
    expect(transport.sent).toHaveLength(first);
  });

  test("the values it sends are an option, which cannot be empty", async () => {
    const transport = debugSite();
    await scanWith([DEBUG_PARAM_CHECK], {
      transport,
      extensionOptions: { "acme/debug-param": { values: ["on"] } },
    });
    expect(transport.sent.map((spec) => spec.getQuery())).toEqual(["debug=on"]);
    expect(() =>
      scanWith([DEBUG_PARAM_CHECK], { extensionOptions: { "acme/debug-param": { values: [] } } }),
    ).toThrow('"acme/debug-param": values is empty');
  });
});
