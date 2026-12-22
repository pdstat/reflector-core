// The package's public API (docs/adr/0026). tests/publicApi.test.ts lists what it exports.

// Running the engine
export {
  createEngine,
  type CspAllowedJsonp,
  type Engine,
  type EngineConfig,
  type ScanOptions,
  type ScanResult,
} from "#core/engine";
export { standardHooks, type EngineHooks } from "#core/hooks";
export type { Exchange, HttpBody, HttpRequest, HttpResponse, ProbeSpec } from "#core/http";
export { DEFAULT_ENGINE_OPTIONS, type EngineOptions } from "#core/options";
export { createEngineState, type EngineState } from "#core/state";
export {
  CAIDO_CAPABILITIES,
  type SendTimeouts,
  type Transport,
  type TransportCapabilities,
  type TransportSendOptions,
} from "#core/transport";
export type { LimitSettings, ThrottledHost } from "#net/probeLimiter";

// Writing extensions, and leaving built-in ones out by id
export { BODY_CHECK_ID, HEADER_CHECK_ID } from "#analysis/checks";
export type { Check, CheckContext, CheckResult, ExtensionError, ExtensionStage } from "#core/check";
export type { Codec, CodecInput } from "#core/codec";
export type { ContributedName } from "#core/contributed";
export type { Enricher, EnricherContext, GadgetRule, SeverityRule } from "#core/enricher";
export { DEFAULT_EXTENSIONS, type Extension } from "#core/extensions";
export type { ExtensionOptions } from "#core/extensionSettings";
export type { FoundParam, InputSource, SourceContext, ValueForm } from "#core/inputSource";
export { HEADER_SOURCE_ID, PATH_SOURCE_ID } from "#utils/requestSources";

// Reading results
export { CONTEXT, prettyPrintContext, type CanonicalContext } from "#analysis/contextMap";
export type { EncodedSignal } from "#analysis/encodedSignalsStore";
export { selectReportable } from "#analysis/gadgets";
export { mergeEncodedSignals } from "#analysis/mergeEncodedSignals";
export {
  buildEncodedSignalsSection,
  buildFindingTitle,
  buildRequestContextLine,
  buildStructuredDataBlock,
  generateReport,
} from "#analysis/reporting";
export {
  SEVERITY_ORDER,
  type AnalyzedReflectedParameter,
  type GadgetType,
  type RequestParameter,
  type SeverityTier,
  type SourceName,
} from "#core/types";
export { hostKey } from "#net/hostKey";
export { buildEndpoint } from "#utils/http";
