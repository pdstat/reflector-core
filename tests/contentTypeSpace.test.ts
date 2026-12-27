import { DEFAULT_EXTENSIONS } from "#core/extensions";
import type { ProbeSpec } from "#core/http";
import { fakeRequest, fakeResponse } from "#fakes/caido";
import { fakeTransport, scanWith } from "#fakes/scan";

// RFC 9110 allows white space before the ";" of a Content-Type.
test("a page whose type has a space before its parameters is scanned and probed", async () => {
  const query = "q=hello1234";
  function page(sent: string) {
    return fakeResponse({
      code: 200,
      body: `<p>${new URLSearchParams(sent).get("q") ?? ""}</p>`,
      headers: { "Content-Type": "text/html ; charset=utf-8" },
    });
  }
  const { reflections } = await scanWith(DEFAULT_EXTENSIONS, {
    request: fakeRequest({ url: `https://space.example.com/page?${query}` }),
    response: page(query),
    transport: fakeTransport((spec: ProbeSpec) => page(spec.getQuery())),
  });
  expect(reflections).toEqual([
    expect.objectContaining({ name: "q", context: "html", severity: "high", confirmed: true }),
  ]);
});
