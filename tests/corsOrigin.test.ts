import { DEFAULT_EXTENSIONS } from "#core/extensions";
import type { HttpResponse, ProbeSpec } from "#core/http";
import { fakeRequest, fakeResponse } from "#fakes/caido";
import { fakeTransport, scanWith } from "#fakes/scan";

// Servers that allow the origin of a URL the request names, once it parses as one.

const HOME = "https://shop.example/home";
const OWN = "https://shop.example";

function originOf(value: string): string {
  return URL.canParse(value) ? new URL(value).origin : OWN;
}

function account(allowed: string): HttpResponse {
  return fakeResponse({
    body: "<p>Signed in</p>",
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Access-Control-Allow-Origin": allowed,
      "Access-Control-Allow-Credentials": "true",
    },
  });
}

async function scanned(header: string, value: string, allow: (value: string) => string) {
  const transport = fakeTransport((spec: ProbeSpec) =>
    account(allow(spec.getHeader(header)?.[0] ?? "")),
  );
  const result = await scanWith(DEFAULT_EXTENSIONS, {
    request: fakeRequest({ url: "https://shop.example/account", headers: { [header]: [value] } }),
    response: account(allow(value)),
    transport,
  });
  const reflections = result.status === "complete" ? result.reflections : [];
  const found = reflections.find(({ name }) => name === `header:${header}`);
  return { found, sent: transport.sent.map((spec) => spec.getHeader(header)?.[0] ?? "") };
}

describe("Access-Control-Allow-Origin from a URL the server parses", () => {
  test("takes the origin of any Referer", async () => {
    const { found } = await scanned("Referer", HOME, originOf);
    expect(found).toMatchObject({
      confirmed: true,
      severity: "medium",
      corsExposure: "credentials-unseen",
      headers: ["Access-Control-Allow-Origin"],
    });
  });

  test("takes any Origin that parses, sent with no path", async () => {
    const { found, sent } = await scanned("Origin", OWN, originOf);
    expect(found).toMatchObject({ confirmed: true, corsExposure: "credentials-unseen" });
    expect(sent.some((origin) => /^https:\/\/\w+\.invalid$/.test(origin))).toBe(true);
  });

  test("is not reported when the header is fixed, or takes the site's own pages alone", async () => {
    const fixed = await scanned("Referer", HOME, () => OWN);
    expect(fixed.found).toBeUndefined();
    const own = await scanned("Referer", HOME, (value) =>
      value.startsWith(`${OWN}/`) ? originOf(value) : "null",
    );
    expect(own.found).toBeUndefined();
  });
});
