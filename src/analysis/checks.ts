import { checkCacheHeaders } from "#analysis/cache";
import { checkInputSources } from "#analysis/inputSources";
import { scanSdkOf, type Check } from "#core/check";
import { COMMON_ANALYTICS_ENDPOINTS_SET, COMMON_ANALYTICS_HOSTS_SET } from "#core/constants";
import type { Exchange } from "#core/http";
import type { EngineOptions } from "#core/options";
import { bodyScannable } from "#utils/http";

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

/** Parameter names and the raw query, from one discovery request per endpoint. */
const INPUT_SOURCES_CHECK: Check = {
  kind: "check",
  id: "inputSources",
  label: "parameter names and the raw query",
  applies: (exchange, ctx) => isBodyScanWanted(exchange, scanSdkOf(ctx).options),
  run: async (ctx) => {
    const sdk = scanSdkOf(ctx);
    const reflections = await checkInputSources(
      ctx.exchange.request,
      sdk,
      ctx.shouldIncludeUnconfirmed,
    );
    return { reflections };
  },
};

/** Forwarding headers the request did not carry, once per endpoint (cache poisoning). */
const CACHE_HEADERS_CHECK: Check = {
  kind: "check",
  id: "cacheHeaders",
  label: "unkeyed forwarding headers",
  run: async (ctx) => {
    const sdk = scanSdkOf(ctx);
    const reflections = await checkCacheHeaders(
      ctx.exchange.request,
      sdk,
      ctx.shouldIncludeUnconfirmed,
      {
        body: isBodyScanWanted(ctx.exchange, sdk.options),
        headers: sdk.options.checkResponseHeaderReflections,
      },
    );
    return { reflections };
  },
};

/** The engine's own checks, in the order their reflections are reported. */
export const BUILT_IN_CHECKS: readonly Check[] = Object.freeze([
  Object.freeze(INPUT_SOURCES_CHECK),
  Object.freeze(CACHE_HEADERS_CHECK),
]);
