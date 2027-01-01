import type { ScanResult } from "#core/engine";
import { DEFAULT_EXTENSIONS } from "#core/extensions";
import type { HttpResponse, ProbeSpec } from "#core/http";
import type { EngineState } from "#core/state";
import { fakeRequest, fakeResponse } from "#fakes/caido";
import { fakeTransport, freshState, scanWith } from "#fakes/scan";

// What one finding, or one value, on an endpoint keeps from being probed on it again.

type Render = (query: URLSearchParams) => HttpResponse;

function escaped(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);
}

const HTML_TYPE = { "Content-Type": "text/html; charset=utf-8" };

function page(body: string): HttpResponse {
  return fakeResponse({ code: 200, body, headers: HTML_TYPE });
}

function withHeader(name: string, value: string): HttpResponse {
  const headers = { ...HTML_TYPE, [name]: value.replace(/\s/g, " ") };
  return fakeResponse({ code: 200, body: "<p>x</p>", headers });
}

const VIEWS: Record<string, (value: string) => HttpResponse> = {
  raw: (value) => page(`<p>${value}</p>`),
  gadget: (value) => page(`<a target="${escaped(value)}">x</a>`),
  safe: (value) => page(`<p>${escaped(value)}</p>`),
  none: () => page("<p>nothing</p>"),
  header: (value) => withHeader("X-Echo", value),
  type: (value) => withHeader("Content-Type", value),
};

function byView(query: URLSearchParams): HttpResponse {
  const render = VIEWS[query.get("view") ?? "none"];
  return render ? render(query.get("q") ?? "") : page("");
}

interface Visit {
  sent: number;
  labels: string[];
}

function labelsOf({ reflections }: ScanResult): string[] {
  return reflections
    .filter((found) => found.name === "q" && found.confirmed)
    .map(({ context, severity }) => `${context}: ${severity}`);
}

async function visit(state: EngineState, query: string, render: Render = byView): Promise<Visit> {
  let sent = 0;
  function respond(spec: ProbeSpec): HttpResponse {
    sent += 1;
    return render(new URLSearchParams(spec.getQuery()));
  }
  const result = await scanWith(DEFAULT_EXTENSIONS, {
    request: fakeRequest({ url: `https://dedupe.example.com/page?${query}` }),
    response: render(new URLSearchParams(query)),
    transport: fakeTransport(respond),
    state,
  });
  expect(result.status).toBe("complete");
  return { sent, labels: labelsOf(result) };
}

async function visits(...queries: string[]): Promise<Visit[]> {
  const state = freshState();
  const out: Visit[] = [];
  for (const query of queries) {
    out.push(await visit(state, query));
  }
  return out;
}

const HTML = "html: high";

describe("an unescaped view after another view of the same param", () => {
  test.each([
    ["a low finding, new value", "view=gadget&q=hello1234", "view=raw&q=world1234"],
    ["a low finding, same value", "view=gadget&q=hello1234", "view=raw&q=hello1234"],
    ["escaped text, new value", "view=safe&q=hello1234", "view=raw&q=world1234"],
    ["escaped text, same value", "view=safe&q=hello1234", "view=raw&q=hello1234"],
    ["no reflection, same value", "view=none&q=hello1234", "view=raw&q=hello1234"],
    ["a header finding, same value", "view=header&q=hello1234", "view=raw&q=hello1234"],
  ])("%s: is found", async (_name, first, second) => {
    const [, found] = await visits(first, second);
    expect(found?.labels).toEqual([HTML]);
  });
});

test("an unescaped view is found when each of its values was seen, but not together", async () => {
  const all = await visits("view=raw", "view=safe&q=hello1234", "view=raw&q=hello1234");
  expect(all.map(({ labels }) => labels.at(0))).toEqual([undefined, expect.any(String), HTML]);
});

describe("what is not probed again", () => {
  test("a request whose values were all seen sends nothing", async () => {
    const [first, again] = await visits("view=gadget&q=hello1234", "view=gadget&q=hello1234");
    expect(first?.sent).toBeGreaterThan(0);
    expect(again).toEqual({ sent: 0, labels: [] });
  });

  test("a new value in the contexts of a low finding, once the cap is reached", async () => {
    const values = ["one11234", "two21234", "three1234", "four1234"];
    const all = await visits(...values.map((value) => `view=gadget&q=${value}`));
    expect(all.map(({ labels }) => labels.length)).toEqual([1, 1, 1, 0]);
    expect(all.at(-1)?.sent).toBe(0);
  });

  test("a seen value in contexts it was tested in, beside a new token", async () => {
    const token = "0123456789abcdef".repeat(3);
    const [, second] = await visits(
      `view=safe&q=hello1234&token=1${token}`,
      `view=safe&q=hello1234&token=2${token}`,
    );
    expect(second).toEqual({ sent: 0, labels: [] });
  });

  test("a seen value beside other params that change, once the cap is reached", async () => {
    const steps = ["one", "two", "three", "four", "five"];
    const all = await visits(...steps.map((step) => `view=safe&q=hello1234&step=${step}`));
    expect(all.map(({ sent }) => sent > 0)).toEqual([true, true, true, false, false]);
  });

  test("a param with a high finding, in any context", async () => {
    const [first, second] = await visits("view=raw&q=hello1234", "view=gadget&q=world1234");
    expect(first?.labels).toEqual([HTML]);
    expect(second).toEqual({ sent: 0, labels: [] });
  });

  test("a seen value too short to be searched for, beside a new param", async () => {
    const [, second] = await visits("view=none&q=7", "view=none&q=7&step=second");
    expect(second).toEqual({ sent: 0, labels: [] });
  });
});

describe("a value that moves to another response header", () => {
  test.each(["hello1234", "world1234"])("%s: is probed there", async (value) => {
    const [first, second] = await visits("view=header&q=hello1234", `view=type&q=${value}`);
    expect(first?.labels).toHaveLength(1);
    expect(second?.labels).toHaveLength(1);
    expect(second?.labels).not.toEqual(first?.labels);
  });

  test("the same header is not probed again below high severity", async () => {
    const [first, second] = await visits("view=header&q=hello1234", "view=header&q=world1234");
    expect(first?.labels).toHaveLength(1);
    expect(second).toEqual({ sent: 0, labels: [] });
  });
});

describe("what repeat visits cost", () => {
  test("two more visits are probed, each with no more probes than the first", async () => {
    const pages = ["one", "two", "three", "four", "five", "six"].map(
      (step) => `view=gadget&q=hello1234&p=${step}`,
    );
    const [first = 0, second = 0, third = 0, ...later] = (await visits(...pages)).map(
      ({ sent }) => sent,
    );
    expect(second).toBeGreaterThan(0);
    expect(second).toBeLessThan(first);
    expect(third).toBe(second);
    expect(later).toEqual([0, 0, 0]);
  });

  test("only the probes of a seen value let those of other scans go first", async () => {
    const state = freshState();
    const send = vi.spyOn(state.limiter, "send");
    // Whether each probe that changed `key` was sent as a repeat.
    async function repeatsOf(key: string, query: string): Promise<Set<boolean>> {
      send.mockClear();
      await visit(state, query, (sent) =>
        page(`<a target="${escaped(sent.get("q") ?? "")}">${escaped(sent.get("next") ?? "")}</a>`),
      );
      const value = new URLSearchParams(query).get(key);
      const changed = send.mock.calls.filter(
        ([, spec]) => new URLSearchParams(spec.getQuery()).get(key) !== value,
      );
      return new Set(changed.map(([, , , kind]) => kind === "repeat"));
    }
    expect(await repeatsOf("q", "q=hello1234")).toEqual(new Set([false]));
    expect(await repeatsOf("q", "q=hello1234&next=world1234")).toEqual(new Set([true]));
    expect(await repeatsOf("next", "q=hello1234&next=other1234")).toEqual(new Set([false]));
  });
});
