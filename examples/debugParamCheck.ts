import type { AnalyzedReflectedParameter, Check, Exchange } from "@pdstat/reflector-core";

const DEBUG_PARAM = "debug";
const SCANNED_METHOD = "GET";
// Python's heading, or a JavaScript frame such as "at render (/srv/page.js:12:7)".
const STACK_TRACE =
  /Traceback \(most recent call last\)|\bat [^\s()]{1,100} \([^\s()]{1,300}:\d+:\d+\)/;
const EVIDENCE_LENGTH = 120;

/** The check's options: the values it sends for `debug`. */
export interface DebugParamOptions {
  values: string[];
}

function bodyOf({ response }: Exchange): string {
  return response.getBody()?.toText() ?? "";
}

function stackTraceIn(exchange: Exchange): string | undefined {
  const body = bodyOf(exchange);
  const start = body.search(STACK_TRACE);
  return start === -1 ? undefined : body.slice(start, start + EVIDENCE_LENGTH).trim();
}

function finding(value: string, evidence: string): AnalyzedReflectedParameter {
  return {
    name: DEBUG_PARAM,
    source: "URL",
    value,
    matches: [[0, 0]],
    context: "acme/stack-trace",
    severity: "medium",
    confirmed: true,
    evidence,
    assessment: `\`${DEBUG_PARAM}=${value}\` makes the page show a stack trace`,
    extra: { "acme/debug-param": { value } },
  };
}

/** Resends a GET with `debug` set, and reports a stack trace the page did not show before. */
export const DEBUG_PARAM_CHECK: Check<DebugParamOptions, Set<string>> = {
  kind: "check",
  id: "acme/debug-param",
  label: "stack traces behind a debug parameter",
  options: {
    defaults: { values: ["1", "true"] },
    problems: ({ values }) => (values.length > 0 ? [] : ["values is empty"]),
  },
  // The pages already probed, so repeat traffic sends nothing.
  createState: () => new Set(),
  applies: ({ request, response }, ctx) => {
    const page = request.getHost() + request.getPath();
    const isNew = request.getMethod() === SCANNED_METHOD && !ctx.state.has(page);
    return isNew && stackTraceIn({ request, response }) === undefined;
  },
  run: async (ctx) => {
    const { request } = ctx.exchange;
    ctx.state.add(request.getHost() + request.getPath());
    for (const value of ctx.options.values) {
      const probe = request.toSpec();
      probe.setQuery([probe.getQuery(), `${DEBUG_PARAM}=${value}`].filter(Boolean).join("&"));
      const evidence = stackTraceIn(await ctx.send(probe));
      if (evidence !== undefined) {
        return { reflections: [finding(value, evidence)] };
      }
    }
    return { reflections: [] };
  },
};
