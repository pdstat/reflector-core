import { checkBodyReflections } from "#analysis/bodyReflection/bodyReflection";
import { checkCacheHeaders } from "#analysis/cache";
import { checkHeaderReflections } from "#analysis/headerReflection";
import { checkInputSources } from "#analysis/inputSources";
import { checkSsti } from "#analysis/ssti";
import { scanSdkOf, type Check } from "#core/check";
import { COMMON_ANALYTICS_ENDPOINTS_SET, COMMON_ANALYTICS_HOSTS_SET } from "#core/constants";
import type { Exchange } from "#core/http";
import type { EngineOptions } from "#core/options";
import type { RequestParameter } from "#core/types";
import { bodyScannable } from "#utils/http";

/** The ids of the checks whose results the engine's Content-Type body context reads. */
export const HEADER_CHECK_ID = "responseHeaders";
export const BODY_CHECK_ID = "responseBody";

const SCANNED_METHODS = new Set(["GET", "POST"]);

/**
 * Whether the engine scans the exchange's response body: a scannable content type, a GET or
 * POST, not an analytics host or endpoint, and a body that is not empty.
 */
export function isBodyScanWanted({ request, response }: Exchange, options: EngineOptions): boolean {
  const contentType = response.getHeader("Content-Type");
  if (!bodyScannable(contentType, response.getHeader("X-Content-Type-Options"), options)) {
    return false;
  }
  if (!SCANNED_METHODS.has(request.getMethod())) {
    return false;
  }
  if (COMMON_ANALYTICS_HOSTS_SET.has(request.getHost())) {
    return false;
  }
  if (COMMON_ANALYTICS_ENDPOINTS_SET.has(request.getPath())) {
    return false;
  }
  return response.getBody()?.toText().length !== 0;
}

/** Reflections in the response headers, with CRLF injection; whatever the content type. */
const HEADER_CHECK: Check = {
  kind: "check",
  id: HEADER_CHECK_ID,
  label: "response header reflections",
  run: async (ctx) => {
    const echoed: RequestParameter[] = [];
    const { request, response } = ctx.exchange;
    const reflections = await checkHeaderReflections(request, response, scanSdkOf(ctx), echoed);
    return { reflections, echoed };
  },
};

/** Reflections in the response body, with their contexts and JSONP callbacks. */
const BODY_CHECK: Check = {
  kind: "check",
  id: BODY_CHECK_ID,
  label: "response body reflections",
  applies: (exchange, ctx) => {
    const isWanted = isBodyScanWanted(exchange, scanSdkOf(ctx).options);
    if (!isWanted) {
      ctx.hooks.log(
        "[Reflector++] Body reflection scan skipped due to gating checks; header results retained.",
      );
    }
    return isWanted;
  },
  run: async (ctx) => {
    const echoed: RequestParameter[] = [];
    const reflections = await checkBodyReflections(
      ctx.exchange,
      scanSdkOf(ctx),
      ctx.shouldIncludeUnconfirmed,
      echoed,
    );
    return { reflections, echoed };
  },
};

/** Server-side template evaluation, probed on the params the header and body checks saw. */
const SSTI_CHECK: Check<unknown, Set<string>> = {
  kind: "check",
  id: "ssti",
  label: "server-side template injection",
  optionalNeeds: [HEADER_CHECK_ID, BODY_CHECK_ID],
  createState: () => new Set(),
  run: async (ctx) => {
    const echoed = [
      ...(ctx.needs[HEADER_CHECK_ID]?.echoed ?? []),
      ...(ctx.needs[BODY_CHECK_ID]?.echoed ?? []),
    ];
    const { request, response } = ctx.exchange;
    return { reflections: await checkSsti(request, response, scanSdkOf(ctx), echoed, ctx.state) };
  },
};

/** Parameter names and the raw query, from one discovery request per endpoint. */
const INPUT_SOURCES_CHECK: Check<unknown, Set<string>> = {
  kind: "check",
  id: "inputSources",
  label: "parameter names and the raw query",
  createState: () => new Set(),
  applies: (exchange, ctx) => isBodyScanWanted(exchange, scanSdkOf(ctx).options),
  run: async (ctx) => {
    const sdk = scanSdkOf(ctx);
    const reflections = await checkInputSources(
      ctx.exchange.request,
      sdk,
      ctx.shouldIncludeUnconfirmed,
      ctx.state,
    );
    return { reflections };
  },
};

/** Forwarding headers the request did not carry, once per endpoint (cache poisoning). */
const CACHE_HEADERS_CHECK: Check<unknown, Set<string>> = {
  kind: "check",
  id: "cacheHeaders",
  label: "unkeyed forwarding headers",
  createState: () => new Set(),
  run: async (ctx) => {
    const sdk = scanSdkOf(ctx);
    const reflections = await checkCacheHeaders(
      ctx.exchange.request,
      sdk,
      ctx.shouldIncludeUnconfirmed,
      {
        body: isBodyScanWanted(ctx.exchange, sdk.options),
        headers: sdk.extensionIds.has(HEADER_CHECK_ID),
      },
      ctx.state,
    );
    return { reflections };
  },
};

/** The engine's own checks, in the order their reflections are reported. */
export const BUILT_IN_CHECKS: readonly Check[] = Object.freeze([
  Object.freeze(HEADER_CHECK),
  Object.freeze(BODY_CHECK),
  Object.freeze(SSTI_CHECK),
  Object.freeze(INPUT_SOURCES_CHECK),
  Object.freeze(CACHE_HEADERS_CHECK),
]);
