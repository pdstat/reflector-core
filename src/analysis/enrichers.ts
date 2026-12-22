import { applyCacheability } from "#analysis/cache";
import { applyRequestHeaderDelivery } from "#analysis/delivery";
import { gadgetFor } from "#analysis/gadgets";
import { isJsonpCallback, registerJsonp } from "#analysis/jsonp";
import { scanSdkOf } from "#core/check";
import type { Enricher } from "#core/enricher";
import { contributedGadgets } from "#core/enricherRunner";

/** Request-header findings scored by what a victim's browser can be made to send. */
const DELIVERY_ENRICHER: Enricher = {
  kind: "enricher",
  id: "delivery",
  label: "request header delivery",
  enrich: (reflections) => applyRequestHeaderDelivery([...reflections]),
};

/** Request-header findings on a cacheable response, as cache poisoning candidates. */
const CACHEABILITY_ENRICHER: Enricher = {
  kind: "enricher",
  id: "cacheability",
  label: "cacheable responses",
  enrich: (reflections, ctx) => {
    const { request, response } = ctx.exchange;
    return applyCacheability([...reflections], request, response, ctx.hooks.now());
  },
};

/** JSONP callbacks, kept for the CSPs of later scans and marked when one already allows them. */
const JSONP_ENRICHER: Enricher = {
  kind: "enricher",
  id: "jsonp",
  label: "JSONP callbacks and CSPs",
  enrich: (reflections, ctx) => {
    const { state } = scanSdkOf(ctx);
    const { request, response } = ctx.exchange;
    return reflections.map((param) =>
      isJsonpCallback(param.context) ? registerJsonp(state, request, response, param) : param,
    );
  },
};

/** Confirmed reflections useful in a chain, flagged with their gadget. */
const GADGETS_ENRICHER: Enricher = {
  kind: "enricher",
  id: "gadgets",
  label: "gadgets",
  enrich: (reflections, ctx) => {
    const contributedGadget = contributedGadgets({ exchange: ctx.exchange, sdk: scanSdkOf(ctx) });
    return reflections.map((param) => {
      const gadget = gadgetFor(param) ?? (param.confirmed ? contributedGadget(param) : undefined);
      return gadget === undefined ? param : { ...param, gadget };
    });
  },
};

/** The engine's own enrichers, in the order they run. */
export const BUILT_IN_ENRICHERS: readonly Enricher[] = Object.freeze([
  Object.freeze(DELIVERY_ENRICHER),
  Object.freeze(CACHEABILITY_ENRICHER),
  Object.freeze(JSONP_ENRICHER),
  Object.freeze(GADGETS_ENRICHER),
]);
