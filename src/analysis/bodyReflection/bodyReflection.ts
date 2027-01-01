import type { HttpRequest, HttpResponse, Exchange, ProbeSpec } from "#core/http";
import { CODEC_IDS } from "#core/codec";
import type { ValueForm } from "#core/inputSource";
import type { EngineHooks, HookSdk } from "#core/hooks";
import {
  SOURCE,
  type AnalyzedReflectedParameter,
  type RequestParameter,
  type UrlSink,
} from "#core/types";
import { type ScanSdk, unlessAborted, whenAborted, isAborted } from "#core/scan";
import { findEscapedCopies, withPlainCopies } from "#utils/escapedCopies";
import { findBaselineMatches, randomValue, type BaselineMatch } from "#utils/text";
import { isRefererParam } from "#analysis/delivery";
import {
  baseContentType,
  buildEndpoint,
  isEventStream,
  pageSchemeOf,
  isJsContentType,
  isJsonText,
  isRscFlight,
  isXmlContentType,
  nonBlankHeaderValue,
} from "#utils/http";
import { enumerateRequestParameters } from "#utils/params";
import { classifySeverity, hasScriptTagEscape } from "#analysis/scoring";
import { toCanonical, CONTEXT, isTemplateElement } from "#analysis/contextMap";
import { dispositionPosition, type DispositionPosition } from "#analysis/responseHeaders";
import JsonResponseBodyPayloadGenerator from "#payload/jsonResponseBodyPayloadGenerator";
import JsResponseBodyPayloadGenerator from "#payload/jsResponseBodyPayloadGenerator";
import ResponseBodyPayloadGenerator from "#payload/responseBodyPayloadGenerator";
import {
  SseResponseBodyPayloadGenerator,
  XmlResponseBodyPayloadGenerator,
} from "#payload/xmlResponseBodyPayloadGenerator";
import { EVENT_STREAM, stylesheetControl, xmlLabel } from "#analysis/xmlSse";
import { inCallbackPosition, jsonpFinding, probeCallback } from "#analysis/jsonp";
import { attributeControlAt, attributeControlLabel } from "#analysis/attributeControl";
import { getTags } from "#analysis/bodyReflection/context";
import { modifyAmbiguousParameters, type OwnBaseline } from "#analysis/bodyReflection/probes";
import { UNCONFIRMED_VALUE_CAP } from "#core/constants";
import { runProbes, runCountProbe, type ProbeResult } from "#analysis/bodyReflection/probeRunner";
import { safeDecodeURIComponent } from "#utils/decode";
import { resolveBestContext } from "#analysis/bodyReflection/contextResolution";
import { detectEncodedOnly } from "#analysis/bodyReflection/encodedSignalDetection";
import { withLowerCasedProbes } from "#analysis/bodyReflection/caseFold";
import {
  CHARSET_ESCAPES,
  charsetLabel,
  lacksCharset,
  loadableAsPage,
  metaLabel,
  metaTagAt,
  metaWithBody,
} from "#analysis/charsetMeta";
import { SEVERITY_ORDER } from "#core/types";

// The "contexts" of a value that is looked for only in its encoded forms.
const ENCODED_ONLY = ["encoded-only"];
// The length of the word a copy of an escaped value is read as.
const PLAIN_COPY_LENGTH = 12;
const JSON_MIME = "application/json";
const SEMICOLON = ";";

type ReflectedParameter = AnalyzedReflectedParameter;

// Contexts where a reflection is only exploitable if a breakout char survives. In these,
// a 'low' severity means no breakout was achieved, so the finding is not confirmed. Code
// contexts (js/eventHandler/jsUri/importMap) are exploitable by the reflection itself and
// are excluded; JSON string contexts are handled inside runProbes.
// Chars of page text kept each side of the echoed value in an evidence line.
const EVIDENCE_RADIUS = 40;
const LESS_THAN = "<";
const REDIRECT_CODES_START = 300;
const REDIRECT_CODES_END = 400;

// Chars a function name can hold: they get through a filter that leaves nothing else.
const CALLBACK_NAME_CHARS = new Set(["", "$", "_", "."]);
const TYPE_POSITION = "type" satisfies DispositionPosition;
const NEEDS_BREAKOUT = new Set<string>([
  CONTEXT.HTML,
  CONTEXT.HTML_COMMENT,
  CONTEXT.HTML_BASE_INJECTION,
  CONTEXT.SVG_CONTEXT,
  CONTEXT.MATH_CONTEXT,
  CONTEXT.RAWTEXT_ELEMENT,
  CONTEXT.ATTRIBUTE,
  CONTEXT.ATTRIBUTE_IN_QUOTE,
  CONTEXT.ATTRIBUTE_ESCAPED,
  CONTEXT.CSS,
  CONTEXT.CSS_IN_QUOTE,
  CONTEXT.XML,
]);

// What a payload generator finds where a value reflects: the chars to probe and the contexts.
interface GeneratedPayload {
  payload: string[];
  context: string[];
}

// A generated payload, with the URL attributes that hold the value (Q4).
type ContextInfo = GeneratedPayload & { hostSinks?: Array<{ url: string; sink: UrlSink }> };

interface BodyScan {
  sdk: ScanSdk;
  input: Exchange;
  request: HttpRequest;
  bodyText: string;
  bodyKind: BodyKind;
  tags: ReturnType<typeof getTags>;
  payloadGenerator: {
    generate: (sdk: HookSdk, value: string) => GeneratedPayload;
    // URL attributes holding a value, on an HTML page (Q4).
    urlSinksWith?: (value: string) => Array<{ url: string; sink: UrlSink }>;
    // Builds a script's lexer table over several turns, before generate (large bundles).
    prepare?: (hooks: EngineHooks) => Promise<void>;
  };
  baselineCode: number;
  endpoint: string;
  isJsResponse: boolean;
  isNonRenderedBody: boolean;
  // An XML document or an event stream, read by its own generator (Q16).
  structured?: StructuredKind | undefined;
  // A script or JSON response, where a value can name a JSONP callback (Q20).
  scriptLike: boolean;
  logUnconfirmed: boolean;
  reflectedOut: RequestParameter[];
  // Whether the response declares a content type.
  hasType: boolean;
  // An HTML page with no declared charset: ISO-2022-JP escapes join each batch (Q13).
  noCharset: boolean;
  // Whether a victim's browser can load the response as a page, the only place it guesses a
  // charset: without that the escapes are not probed, and the page is a no-charset gadget.
  loadableAsPage: boolean;
  // Findings beside a param's own: its no-charset finding.
  extra: ReflectedParameter[];
  // Where matches in bodyText stand in the response, when escaped copies were read as words.
  asInResponse?: (matches: Array<[number, number]>) => Array<[number, number]>;
}

// `reflectedOut` collects every param whose value the body echoes literally, confirmed or
// not, for the server-side template probe (analysis/ssti.ts).
export async function checkBodyReflections(
  input: Exchange,
  sdk: ScanSdk,
  shouldLogUnconfirmed = false,
  reflectedOut: RequestParameter[] = [],
): Promise<ReflectedParameter[]> {
  const { request, response } = input;
  sdk.hooks.log("[Reflector++] Checking parameters for reflection (payload-based)...");
  const endpoint = buildEndpoint(input.request);

  let requestParameters = enumerateRequestParameters(request.toSpec(), sdk, response.getCode());
  // If the scan is aborted (throttled host, deadline), these params were never fully
  // tested: release them so the next request carrying them is probed again. Snapshot
  // first -- modifyAmbiguousParameters rewrites short values in place.
  const enumerated = requestParameters.map((param) => ({ ...param }));
  whenAborted(sdk.scan, () => {
    sdk.state.bodyParams.release(endpoint, enumerated);
  });
  let own: OwnBaseline[];
  [input, requestParameters, own] = await modifyAmbiguousParameters(sdk, input, requestParameters);
  const ownKeys = new Set(own.map(({ param }) => paramId(param)));
  // A short value was swapped for a random one: the response to that swap is the body that
  // carries it. Probes still go out from the original request, which they rewrite anyway.
  const [shared, ...apart] = await Promise.all([
    checkBodyParams(
      input,
      sdk,
      requestParameters.filter((param) => !ownKeys.has(paramId(param))),
      shouldLogUnconfirmed,
      { reflectedOut, baseline: { request, response: input.response } },
    ),
    ...own.map((ownParam) =>
      checkOwnBaseline(input, sdk, { ...ownParam, request }, shouldLogUnconfirmed, reflectedOut),
    ),
  ]);
  return [...shared.map((found) => placedIn(found, response, input.response)), ...apart.flat()];
}

// A short value swapped for a random one moves the text after it, so the matches of any param
// may stand elsewhere in the page reported: such a finding quotes the response it was read in.
function placedIn(
  found: ReflectedParameter,
  reported: HttpResponse,
  read: HttpResponse,
): ReflectedParameter {
  const reportedBody = reported.getBody()?.toText() || "";
  const readBody = read.getBody()?.toText() || "";
  const isPlaced = found.matches.every(
    ([start, end]) => reportedBody.slice(start, end) === readBody.slice(start, end),
  );
  if (isPlaced) {
    return found;
  }
  const texts = found.matches.map(([start, end]) => readBody.slice(start, end));
  const moved = inOrder(reportedBody, texts);
  return moved ? { ...found, matches: moved } : withProbeEvidence(found, read);
}

// Where `texts` stand in `body`, one after the other; undefined unless each is there and the
// last is the last copy: a value of its own, not one the swap put there.
function inOrder(body: string, texts: string[]): Array<[number, number]> | undefined {
  const matches: Array<[number, number]> = [];
  let from = 0;
  for (const text of texts) {
    const start = body.indexOf(text, from);
    if (start === -1) {
      return undefined;
    }
    from = start + text.length;
    matches.push([start, from]);
  }
  const last = texts.at(-1);
  return last !== undefined && !body.includes(last, from) ? matches : undefined;
}

function paramId(param: RequestParameter): string {
  return `${param.source}:${param.key}`;
}

// A finding whose matches index the response its random value got, not the one reported: it
// quotes that response.
function withProbeEvidence(found: ReflectedParameter, response: HttpResponse): ReflectedParameter {
  const value = found.value ?? "";
  const body: string = response.getBody()?.toText() || "";
  const foundAt = body.indexOf(value);
  const around = body
    .slice(Math.max(0, foundAt - EVIDENCE_RADIUS), foundAt + value.length + EVIDENCE_RADIUS)
    .replace(/\s+/g, " ");
  const evidence = `${found.name}=${value} got a ${String(response.getCode())}: ...${around}...`;
  return { ...found, evidence };
}

// A param probed against the response its random value got, with probes sent from `request`.
async function checkOwnBaseline(
  input: Exchange,
  sdk: ScanSdk,
  own: OwnBaseline & { request: HttpRequest },
  shouldLogUnconfirmed: boolean,
  reflectedOut: RequestParameter[],
): Promise<ReflectedParameter[]> {
  const { param, response, request } = own;
  const found = await checkBodyParams(input, sdk, [param], shouldLogUnconfirmed, {
    reflectedOut,
    baseline: { request, response },
  });
  return found.map((reflected) => withProbeEvidence(reflected, response));
}

/** Where checkBodyParams collects echoed params, and the exchange it probes against. */
export interface BodyParamsOptions {
  reflectedOut?: RequestParameter[];
  baseline?: Exchange;
}

// Probes `params` against the body of `baseline.response`, which carries their values, sending
// probes from `baseline.request`. `input` is where encoded-only signals are recorded.
export async function checkBodyParams(
  input: Exchange,
  sdk: ScanSdk,
  params: RequestParameter[],
  shouldLogUnconfirmed: boolean,
  options: BodyParamsOptions = {},
): Promise<ReflectedParameter[]> {
  const reflectedOut = options.reflectedOut ?? [];
  const { request, response } = options.baseline ?? input;
  const bodyText = response.getBody()?.toText() || "";
  const rawContentType = response.getHeader("Content-Type");
  const isJsonResponse = baseContentType(rawContentType) === JSON_MIME;
  // Standalone JS response: the whole body is script. Classify by JS string state and
  // score as JS execution (minus the HTML-tag-escape criticals an external script can't reach).
  const isJsResponse = isJsContentType(rawContentType);
  const structured = structuredKind(rawContentType);
  const bodyKind = { isJson: isJsonText(rawContentType), isJs: isJsResponse, structured };
  const endpoint = buildEndpoint(request);

  const scan: BodyScan = {
    sdk,
    input,
    request,
    bodyText,
    bodyKind,
    tags: getTags(bodyText),
    payloadGenerator: payloadGeneratorFor(bodyText, bodyKind),
    endpoint,
    baselineCode: response.getCode(),
    hasType: nonBlankHeaderValue(rawContentType) !== undefined,
    isJsResponse,
    structured,
    scriptLike: isJsResponse || isJsonResponse,
    // Analyzed for reflections but NOT rendered as HTML by the browser (e.g. Next.js RSC
    // flight payloads), so any tag-injection there is not executable -- scored conservatively.
    isNonRenderedBody: isRscFlight(rawContentType) || isDownload(response, params),
    logUnconfirmed: shouldLogUnconfirmed,
    reflectedOut,
    noCharset: lacksCharset(response, bodyText),
    loadableAsPage: loadableAsPage(request),
    extra: [],
  };
  // Params probe concurrently; the probe limiter caps how many requests are in flight.
  const results = await Promise.all(
    params.map((param) =>
      unlessAborted(() => checkParameter(scanOf(scan, param), param), undefined),
    ),
  );
  const found = results.filter((result): result is ReflectedParameter => result !== undefined);
  return [...found.map((reflected) => withMetaBody(reflected, reflectedOut)), ...scan.extra];
}

// Whether the browser saves the body rather than show it. A script still runs from a <script
// src> as an attachment, and a param that sets the disposition type can make it inline.
function isDownload(response: HttpResponse, params: RequestParameter[]): boolean {
  const disposition = nonBlankHeaderValue(response.getHeader("Content-Disposition")) ?? "";
  return (
    !isJsContentType(response.getHeader("Content-Type")) &&
    /^\s*attachment\s*(?:;|$)/i.test(disposition) &&
    !params.some(({ value }) => dispositionPosition(disposition, value ?? "") === TYPE_POSITION)
  );
}

// A meta charset value is high once other text in the body (another reflection of it, or of
// another param) can be re-read in the charset it sets.
function withMetaBody(
  reflected: ReflectedParameter,
  reflectedOut: RequestParameter[],
): ReflectedParameter {
  const hasOtherReflections =
    (reflected.reflectionCount ?? reflected.matches.length) > 1 ||
    reflectedOut.some((param) => param.key !== reflected.name);
  const context = metaWithBody(reflected.context, hasOtherReflections);
  if (context === reflected.context) {
    return reflected;
  }
  return {
    ...reflected,
    context,
    severity: classifySeverity({ confirmed: true, context, allowedChars: [], header: false }),
  };
}

function isUpperCased(baseline: BaselineMatch): boolean {
  return baseline.decodedBy?.id === CODEC_IDS.upper;
}

// The scan `param` is probed with: a value seen before must not delay the probes of new ones.
function scanOf(scan: BodyScan, param: RequestParameter): BodyScan {
  const { sdk } = scan;
  if (!param.isRepeat) {
    return scan;
  }
  function send(spec: ProbeSpec): Promise<Exchange> {
    return sdk.requests.send(spec, "repeat");
  }
  return { ...scan, sdk: { ...sdk, requests: { send } } };
}

async function checkParameter(
  scan: BodyScan,
  param: RequestParameter,
): Promise<ReflectedParameter | undefined> {
  const { sdk, bodyText, endpoint } = scan;
  if (!param.value) {
    return undefined;
  }
  if (sdk.state.erroredParams.paramErrored(endpoint, param)) {
    sdk.hooks.log(`[Reflector++] Skipping parameter "${param.key}" due to previous error tracking`);
    return undefined;
  }
  sdk.hooks.log(
    `[Reflector++] Checking parameter "${param.key}" (source: ${param.source}, value: "${param.value}")`,
  );

  // Params start together: without a turn each, every param's baseline search (several
  // scans of the body when there is no literal echo) runs in one block.
  await sdk.hooks.yieldToHost();
  const escaped = findEscapedCopies(bodyText, param.value, param.form);
  if (escaped.length > 0) {
    return probeEscapedCopies(scan, param, escaped);
  }
  const baseline = findBaselineMatches(bodyText, param.value, param.form, sdk.codecs, sdk);
  if (baseline.matches.length === 0) {
    checkEncodedOnly(scan, { ...param, value: param.value });
    return undefined; // strict: no literal echo
  }
  // Probe markers are lowercase: where the server upper-cases the value, read probes folded.
  const probing = isUpperCased(baseline) ? { ...scan, sdk: withLowerCasedProbes(scan.sdk) } : scan;
  const found = await probeReflection(probing, param, baseline);
  return found && baseline.decodedBy ? { ...found, serverDecodes: baseline.decodedBy } : found;
}

// Probes a value the page holds escaped ("a&amp;b"). Its copies are read as one plain word each,
// since only where they stand tells their contexts; the findings quote the page as it is.
async function probeEscapedCopies(
  scan: BodyScan,
  param: RequestParameter,
  copies: Array<[number, number]>,
): Promise<ReflectedParameter | undefined> {
  const needle = randomValue(scan.sdk.hooks, PLAIN_COPY_LENGTH);
  const page = withPlainCopies(scan.bodyText, copies, needle);
  const copyAt = new Map(page.ranges.map(([start], index) => [start, copies[index]]));
  function asInResponse(matches: Array<[number, number]>): Array<[number, number]> {
    return matches.map((match) => copyAt.get(match[0]) ?? match);
  }
  const plain: BodyScan = {
    ...scan,
    bodyText: page.text,
    tags: getTags(page.text),
    payloadGenerator: payloadGeneratorFor(page.text, scan.bodyKind),
    asInResponse,
  };
  const found = await probeReflection(plain, param, { matches: page.ranges, needle });
  return found && { ...found, matches: asInResponse(found.matches) };
}

// An encoded echo matters where the browser decodes it (HTML); in a script or JSON response it
// is only the value passed along, usually in another URL.
function checkEncodedOnly(scan: BodyScan, param: RequestParameter & { value: string }): void {
  // Once a value, whatever it is sent with: nothing is probed, so no other visit adds to it.
  const value = { ...param, visit: undefined };
  const isTested = scan.sdk.state.bodyParams.testedIn(scan.endpoint, value, ENCODED_ONLY);
  if (scan.scriptLike || isTested) {
    return;
  }
  noteTested(scan, value, ENCODED_ONLY);
  detectEncodedOnly(scan.sdk, scan.input, param, scan.bodyText);
}

// An aborted scan has released its params already: the next request tests them again.
function noteTested({ sdk, endpoint }: BodyScan, param: RequestParameter, contexts: string[]) {
  if (!isAborted(sdk.scan)) {
    sdk.state.bodyParams.addParam(endpoint, param, contexts);
  }
}

type StructuredKind = "xml" | "sse";

interface BodyKind {
  isJson: boolean;
  isJs: boolean;
  structured: StructuredKind | undefined;
}

// An XML document or an event stream: read by its own generator, not as a page.
function structuredKind(rawContentType: string | string[] | undefined): StructuredKind | undefined {
  if (isXmlContentType(rawContentType)) {
    return "xml";
  }
  if (isEventStream(rawContentType)) {
    return "sse";
  }
  return undefined;
}

function payloadGeneratorFor(bodyText: string, kind: BodyKind): BodyScan["payloadGenerator"] {
  if (kind.isJson) {
    return new JsonResponseBodyPayloadGenerator(bodyText);
  }
  if (kind.isJs) {
    return new JsResponseBodyPayloadGenerator(bodyText);
  }
  if (kind.structured === "xml") {
    return new XmlResponseBodyPayloadGenerator(bodyText);
  }
  if (kind.structured === "sse") {
    return new SseResponseBodyPayloadGenerator(bodyText);
  }
  return new ResponseBodyPayloadGenerator(bodyText);
}

function bestContextOf(
  scan: BodyScan,
  contextInfo: { context: string[] },
  baselineMatches: Array<[number, number]>,
): string {
  if (scan.structured === "xml") {
    return xmlLabel(contextInfo.context);
  }
  if (scan.structured === "sse") {
    return EVENT_STREAM;
  }
  return resolveBestContext(baselineMatches, scan.bodyText, scan.tags, contextInfo);
}

type ProbeRun = Awaited<ReturnType<typeof probeOrRetry>>;
type CountProbe = Awaited<ReturnType<typeof runCountProbe>>;

// What the baseline body says about a reflecting value, before any probe is sent.
interface BaselineAnalysis {
  metaAt: ReturnType<typeof metaTagAt>;
  contextInfo: ContextInfo;
  bestContext: string;
  reflectedIn: string[];
}

// A probed param and what its probes found, passed through the stages of probeReflection.
interface ProbeOutcome {
  scan: BodyScan;
  param: ProbeRun["param"];
  baseline: BaselineMatch;
  analysis: BaselineAnalysis;
  run: ProbeRun;
  // Some probe came back, confirmed or not.
  isEchoed: boolean;
  pathCount: CountProbe;
}

// The chars that broke out, the context they broke out of, and the grade they earn.
interface Graded {
  allowedChars: string[];
  resolvedCtx: string;
  grade: ReturnType<typeof gradeConfirmed>;
}

// Probes a param whose value reflects in the baseline body. `baseline.needle` is the text that
// reflects: the value itself, or the value as the server decoded it.
async function probeReflection(
  scan: BodyScan,
  param: RequestParameter,
  baseline: BaselineMatch,
): Promise<ReflectedParameter | undefined> {
  scan.sdk.hooks.log(
    `[Reflector++] Found ${String(baseline.matches.length)} baseline reflection(s) for "${param.key}"`,
  );
  const analysis = await analyseBaseline(scan, baseline, param.source === SOURCE.Header);
  // Reflected without confirming for several values in these same contexts already:
  // a rotating value (token, nonce) that is safely encoded. Not worth re-probing.
  if (scan.sdk.state.bodyParams.capped(scan.endpoint, param, analysis.reflectedIn)) {
    return undefined;
  }
  noteTested(scan, param, analysis.reflectedIn);
  const run = await probeOrRetry(
    scan,
    param,
    analysis.contextInfo,
    analysis.bestContext,
    baseline.matches.length,
  );
  const isEchoed = run.probes.confirmed || run.probes.reflected;
  const pathCount = await pathCountProbe(scan, run.param, baseline, isEchoed);
  if (pathCount.isFalse) {
    noteUnconfirmed(scan, run.param, analysis.reflectedIn, run.probes.batchFailed);
    return undefined;
  }
  // Echoed for the probes too, confirmed or not: worth the server-side template probe.
  if (isEchoed) {
    scan.reflectedOut.push(run.param);
  }
  const outcome: ProbeOutcome = {
    scan,
    param: run.param,
    baseline,
    analysis,
    run,
    isEchoed,
    pathCount: pathCount.result,
  };
  const graded = gradeOutcome(outcome);
  return (await overridingFindingOf(outcome, graded)) ?? (await reportedFinding(outcome, graded));
}

// The value's contexts in the baseline body, and the <meta> tag that holds it, if one does.
async function analyseBaseline(
  scan: BodyScan,
  baseline: BaselineMatch,
  isHeaderValue: boolean,
): Promise<BaselineAnalysis> {
  const { matches, needle } = baseline;
  // A turn of its own for the baseline analysis that follows (payload generation).
  await scan.sdk.hooks.yieldToHost();
  await scan.payloadGenerator.prepare?.(scan.sdk.hooks);
  const generated = scan.payloadGenerator.generate(scan.sdk, needle);
  const metaAt = metaTagAt(scan.bodyText, needle, matches);
  const withExtra = withExtraPayload(generated, extraProbeChars(scan, metaAt, isHeaderValue));
  const contextInfo = withHostSinks(scan, withExtra, needle);
  const bestContext = bestContextOf(scan, contextInfo, matches);
  return { metaAt, contextInfo, bestContext, reflectedIn: reflectedInOf(contextInfo, bestContext) };
}

function extraProbeChars(
  scan: BodyScan,
  metaAt: ReturnType<typeof metaTagAt>,
  isHeaderValue: boolean,
): string[] {
  return [
    // A header value cannot carry ESC (a control char), so only other sources take the escapes.
    ...(scan.noCharset && scan.loadableAsPage && !isHeaderValue ? CHARSET_ESCAPES : []),
    // In a meta CSP, ";" decides whether the value can add its own report-uri.
    ...(metaAt?.kind === "csp" ? [";"] : []),
  ];
}

// URL attributes that hold the value, for passive host control in the probe runner.
function withHostSinks(scan: BodyScan, contextInfo: GeneratedPayload, needle: string): ContextInfo {
  const hostSinks = scan.payloadGenerator.urlSinksWith?.(needle) ?? [];
  return hostSinks.length ? { ...contextInfo, hostSinks } : contextInfo;
}

function reflectedInOf(contextInfo: ContextInfo, bestContext: string): string[] {
  return contextInfo.context.length > 0 ? contextInfo.context : [bestContext];
}

// A Path segment's copies are counted with a unique marker: none, or a different status (an
// error page), means the baseline matches were the page's own words.
async function pathCountProbe(
  scan: BodyScan,
  param: ProbeRun["param"],
  baseline: BaselineMatch,
  isEchoed: boolean,
): Promise<{ result: CountProbe; isFalse: boolean }> {
  if (param.source !== SOURCE.Path || !isEchoed) {
    return { result: undefined, isFalse: false };
  }
  const { sdk, baselineCode } = scan;
  const result = await runCountProbe(sdk, scan.request, param);
  if (result && result.matches.length === 0) {
    sdk.hooks.log(
      `[Reflector++] Path segment "${param.key}" — count probe found 0 reflections, suppressing false positive (baseline had ${String(baseline.matches.length)} natural word matches)`,
    );
    return { result, isFalse: true };
  }
  if (result && result.code !== baselineCode) {
    sdk.hooks.log(
      `[Reflector++] Path segment "${param.key}" — count probe returned ${String(result.code)} (baseline ${String(baselineCode)}), suppressing error-page reflection`,
    );
    return { result, isFalse: true };
  }
  // Aborted before it was counted: nothing says the copies are not the page's own words.
  return { result, isFalse: !result && isAborted(sdk.scan) };
}

function gradeOutcome(outcome: ProbeOutcome): Graded {
  const { scan } = outcome;
  const { confirmed: wasConfirmed, successfulChars } = outcome.run.probes;
  const allowedChars = wasConfirmed ? Array.from(successfulChars) : [];
  const resolvedCtx = resolvedContextOf(outcome, allowedChars);
  const grade = wasConfirmed
    ? gradeConfirmed(scan, resolvedCtx, allowedChars)
    : { isConfirmed: false, severity: "info" as const };
  const { charsetEscapes: wasCharsetEscapeLive } = outcome.run.probes;
  const isCharsetNoted =
    wasCharsetEscapeLive !== undefined || (scan.noCharset && !scan.loadableAsPage);
  if (isCharsetNoted && outcome.isEchoed) {
    noteCharset(
      scan,
      outcome.param,
      outcome.baseline.matches,
      wasCharsetEscapeLive ?? false,
      resolvedCtx,
    );
  }
  return { allowedChars, resolvedCtx, grade };
}

// A value that sets an <?xml-stylesheet?> host outranks its processing-instruction position.
function resolvedContextOf(outcome: ProbeOutcome, allowedChars: string[]): string {
  const { scan, baseline } = outcome;
  const { confirmed: wasConfirmed, bestContext } = outcome.run.probes;
  if (scan.structured !== "xml" || !wasConfirmed) {
    return bestContext;
  }
  const stylesheet = stylesheetControl(scan.bodyText, baseline.needle, baseline.matches, {
    chars: allowedChars,
    scheme: pageSchemeOf(scan.request),
  });
  return stylesheet || bestContext;
}

// A value in a <meta> tag (Q22) or a gadget attribute such as target or nonce (Q21).
async function overridingFindingOf(
  outcome: ProbeOutcome,
  graded: Graded,
): Promise<ReflectedParameter | undefined> {
  const { scan } = outcome;
  if (!outcome.isEchoed || isAborted(scan.sdk.scan)) {
    return undefined;
  }
  const { metaAt } = outcome.analysis;
  const override = metaAt
    ? metaOverride(outcome, graded, metaAt)
    : await attributeOverride(outcome, graded);
  if (override) {
    noteConfirmed(outcome, override);
  }
  return override;
}

function metaOverride(
  outcome: ProbeOutcome,
  graded: Graded,
  metaAt: NonNullable<ReturnType<typeof metaTagAt>>,
): ReflectedParameter | undefined {
  const found = metaChars(metaAt, graded.allowedChars, outcome.run.probes.literalChars);
  const label = metaLabel(metaAt, found);
  return overridingFinding(outcome.param, label, outcome.baseline.matches, found, graded.grade);
}

async function attributeOverride(
  outcome: ProbeOutcome,
  graded: Graded,
): Promise<ReflectedParameter | undefined> {
  const { scan, baseline } = outcome;
  if (scan.structured || scan.scriptLike) {
    return undefined;
  }
  const attr = await probedAttributeControl(scan, outcome.param, baseline.matches);
  if (!attr) {
    return undefined;
  }
  const label = attributeControlLabel(attr);
  return overridingFinding(outcome.param, label, baseline.matches, [], graded.grade);
}

async function reportedFinding(
  outcome: ProbeOutcome,
  graded: Graded,
): Promise<ReflectedParameter | undefined> {
  if (graded.grade.isConfirmed) {
    const isNameOnly = graded.allowedChars.every((char) => CALLBACK_NAME_CHARS.has(char));
    const callback = isNameOnly
      ? await unlessAborted(() => callbackFinding(outcome), undefined)
      : undefined;
    return callback ?? confirmedFinding(outcome, graded);
  }
  return (
    unverifiedJwtFinding(outcome, graded) ??
    (await callbackFinding(outcome)) ??
    unconfirmedFinding(outcome, graded)
  );
}

async function confirmedFinding(
  outcome: ProbeOutcome,
  graded: Graded,
): Promise<ReflectedParameter | undefined> {
  const { scan, baseline } = outcome;
  const { allowedChars, resolvedCtx } = graded;
  const contexts = outcome.run.probes.contexts ?? outcome.analysis.contextInfo.context;
  const otherContexts = otherContextsOf(contexts, resolvedCtx);
  const markerCount = await markerCountOf(outcome);
  const reflectionCount =
    markerCount !== undefined && markerCount !== baseline.matches.length ? markerCount : undefined;
  const found: ReflectedParameter = {
    name: outcome.param.key,
    matches: baseline.matches,
    ...(reflectionCount !== undefined ? { reflectionCount } : {}),
    context: resolvedCtx,
    aggressive: allowedChars.length ? allowedChars : undefined,
    source: outcome.param.source,
    value: outcome.param.value,
    confirmed: true,
    severity: graded.grade.severity,
    otherContexts,
    isJsResponse: scan.isJsResponse,
    ...unverifiedJwt(outcome.param),
    ...probeDetails(outcome.run),
  };
  // An aborted scan has not finished with the param.
  if (!isAborted(scan.sdk.scan)) {
    noteConfirmed(outcome, found);
  }
  return found;
}

// Keeps later values of a confirmed param from being probed again: at once from high severity
// up. Below it the value counts towards the cap, as another page of the endpoint can put the
// same context there unescaped (text escaped on one view, raw on the next).
function noteConfirmed(
  { scan, param, analysis }: ProbeOutcome,
  { severity }: ReflectedParameter,
): void {
  if (SEVERITY_ORDER[severity] <= SEVERITY_ORDER.high) {
    scan.sdk.state.bodyParams.markConfirmed(scan.endpoint, param);
    return;
  }
  countTowardsCap(scan, param, analysis.reflectedIn);
}

// What the probes learnt beyond the chars: forms that got through, forms refused, a JS trap,
// and the value kept in front of the probes.
function probeDetails(run: ProbeRun): Partial<ReflectedParameter> {
  const { variants, refusedForms, jsTrap } = run.probes;
  return {
    ...(variants ? { variants } : {}),
    ...(refusedForms ? { refusedForms } : {}),
    ...(jsTrap ? { jsTrap } : {}),
    ...(run.after !== undefined ? { probedAfterValue: run.after } : {}),
  };
}

// Matches stay those of the baseline body, which the snippets index; a unique marker's count
// replaces their number, since the baseline value can also occur where the param never reaches.
async function markerCountOf(outcome: ProbeOutcome): Promise<number | undefined> {
  const { scan, pathCount } = outcome;
  const isPath = outcome.param.source === SOURCE.Path;
  if (isPath && pathCount) {
    return pathCount.matches.length;
  }
  const countResult =
    (isPath ? undefined : firstBatchCountOf(outcome)) ??
    (await runCountProbe(scan.sdk, scan.request, outcome.param));
  return countResult && countResult.matches.length > 0 ? countResult.matches.length : undefined;
}

// The first probe batch carries a unique leading marker, so its count stands in for a count
// probe, unless the batch changed the response status (a quote raised an error page, say).
function firstBatchCountOf(outcome: ProbeOutcome): ProbeResult["firstBatchCount"] {
  const { firstBatchCount } = outcome.run.probes;
  return firstBatchCount?.code === outcome.scan.baselineCode ? firstBatchCount : undefined;
}

// A claim changed without re-signing came back: the token's signature is not verified.
function unverifiedJwtFinding(
  outcome: ProbeOutcome,
  graded: Graded,
): ReflectedParameter | undefined {
  const { scan, baseline } = outcome;
  const isJwt = outcome.param.wrapping?.id === CODEC_IDS.jwt;
  if (!outcome.run.probes.reflected || !isJwt || isAborted(scan.sdk.scan)) {
    return undefined;
  }
  const found: ReflectedParameter = {
    name: outcome.param.key,
    matches: baseline.matches,
    context: graded.resolvedCtx,
    source: outcome.param.source,
    value: outcome.param.value,
    confirmed: true,
    severity: "low",
    ...unverifiedJwt(outcome.param),
  };
  noteConfirmed(outcome, found);
  return found;
}

// A callback name with no char that ends it: one dotted probe tells whether it is ours (Q20).
async function callbackFinding(outcome: ProbeOutcome): Promise<ReflectedParameter | undefined> {
  const { scan, baseline } = outcome;
  const { sdk } = scan;
  if (!scan.scriptLike || !inCallbackPosition(scan.bodyText, baseline.matches)) {
    return undefined;
  }
  if (isAborted(sdk.scan)) {
    return undefined;
  }
  const callback = await probeCallback(sdk, scan.request, outcome.param);
  if (!callback || isAborted(sdk.scan)) {
    return undefined;
  }
  const found = jsonpFinding(outcome.param, baseline.matches, callback.dot);
  noteConfirmed(outcome, found);
  return found;
}

// A redirect whose body has no type and no tag, and takes none: text a browser neither shows
// nor reads as HTML.
function isUntypedRedirectText({ scan, run }: ProbeOutcome): boolean {
  const isUntypedRedirect = isRedirectCode(scan.baselineCode) && !scan.hasType;
  return isUntypedRedirect && scan.tags.length === 0 && !run.probes.literalChars?.has(LESS_THAN);
}

function isRedirectCode(code: number): boolean {
  return code >= REDIRECT_CODES_START && code < REDIRECT_CODES_END;
}

async function unconfirmedFinding(
  outcome: ProbeOutcome,
  graded: Graded,
): Promise<ReflectedParameter | undefined> {
  const { scan, baseline, run } = outcome;
  noteUnconfirmed(scan, outcome.param, outcome.analysis.reflectedIn, run.probes.batchFailed);
  if (!scan.logUnconfirmed || !run.probes.reflected || isUntypedRedirectText(outcome)) {
    return undefined;
  }
  scan.sdk.hooks.log(
    `[Reflector++] Logging unconfirmed reflection for "${outcome.param.key}" (probe markers reflected, no dangerous chars confirmed)`,
  );
  const markerCount = await markerCountOf(outcome);
  if (isAborted(scan.sdk.scan)) {
    return undefined;
  }
  return {
    name: outcome.param.key,
    matches: baseline.matches,
    ...(markerCount !== undefined && markerCount !== baseline.matches.length
      ? { reflectionCount: markerCount }
      : {}),
    context: graded.resolvedCtx,
    aggressive: undefined,
    source: outcome.param.source,
    value: outcome.param.value,
    confirmed: false,
    severity: "info",
  };
}

// Sources where no value can be kept in front of the probe: the added name or raw query has no
// value of its own, and a victim's browser sends no header an attacker chose but a Referer.
const UNPREFIXABLE: ReadonlySet<string> = new Set(["Header", "ParamName", "RawUrl"]);
// The page an attacker sends a victim from, as the report names it.
const ATTACKER_PAGE = "https://evil.com/";
const PLUS_FORM: ValueForm = "plus";
const PERCENT_FORM: ValueForm = "percent";

// The value as text: a query, form, cookie or path value is held as sent, percent-encoded, and
// a probe's prefix is encoded again as its source needs.
function valueText(param: RequestParameter): string {
  const value = param.value ?? "";
  if (param.form === PLUS_FORM) {
    return safeDecodeURIComponent(value.replace(/\+/g, " "));
  }
  const isEncoded = param.form === PERCENT_FORM || param.source === SOURCE.Path;
  return isEncoded ? safeDecodeURIComponent(value) : value;
}

// What a second round of probes keeps in front of each, and how the report names it. A Referer
// is the URL of the attacker's page, never the one this request carried: a server that takes
// only its own site's pages has to refuse it.
function retryPrefix(
  param: RequestParameter,
  sdk: ScanSdk,
): { prefix: string; shown: string } | undefined {
  if (param.valuePrefix) {
    return undefined;
  }
  if (isRefererParam(param)) {
    return { prefix: `https://${randomValue(sdk.hooks)}.invalid/`, shown: ATTACKER_PAGE };
  }
  const own = valueText(param);
  return UNPREFIXABLE.has(param.source) ? undefined : { prefix: own, shown: own };
}

// A server that takes only values of its own shape (an email, a GUID, a search that must still
// find something) answers probes that replace the value with a fallback page: no marker comes
// back, or fewer copies than the value had. A param whose probes found nothing high is probed
// once more with its value in front of every probe, and the stronger round is kept.
async function probeOrRetry(
  scan: BodyScan,
  param: RequestParameter,
  contextInfo: ContextInfo,
  bestContext: string,
  baselineCount: number,
): Promise<{ probes: ProbeResult; param: RequestParameter; after?: string }> {
  const { sdk, request } = scan;
  const probed = { ...contextInfo, baselineCount };
  const probes = await runProbes(sdk, request, param, probed, bestContext);
  const retry =
    roundWantsRetry(scan, probes, baselineCount) && !isAborted(sdk.scan)
      ? retryPrefix(param, sdk)
      : undefined;
  if (!retry) {
    return { probes, param };
  }
  sdk.hooks.log(
    `[Reflector++] Probing "${param.key}" again after ${retry.prefix} ` +
      `(${probes.reflected ? "fewer copies came back" : "no marker came back"})`,
  );
  const prefixed = { ...param, valuePrefix: retry.prefix };
  const again = await runProbes(sdk, request, prefixed, probed, bestContext);
  return rankOf(scan, again) < rankOf(scan, probes)
    ? { probes: again, param: prefixed, after: retry.shown }
    : { probes, param };
}

// A round found nothing high, and either no marker or fewer copies than the value came back.
function roundWantsRetry(scan: BodyScan, probes: ProbeResult, baselineCount: number): boolean {
  return (
    rankOf(scan, probes) > SEVERITY_ORDER.high &&
    !probes.batchFailed &&
    (!probes.reflected || lostCopies(probes, baselineCount))
  );
}

function lostCopies(probes: ProbeResult, baselineCount: number): boolean {
  return (probes.firstBatchCount?.matches.length ?? 0) < baselineCount;
}

// How strong a probe round is, as the finding it would make is graded (lower is stronger).
function rankOf(scan: BodyScan, probes: ProbeResult): number {
  if (!probes.confirmed) {
    return Infinity;
  }
  const grade = gradeConfirmed(scan, probes.bestContext, [...probes.successfulChars]);
  return grade.isConfirmed ? SEVERITY_ORDER[grade.severity] : Infinity;
}

// The chars a meta finding reports: a raw ";" counts in a CSP even where the attribute
// detector does not take it as a breakout.
function metaChars(
  metaTag: NonNullable<ReturnType<typeof metaTagAt>>,
  allowed: string[],
  literal?: Set<string>,
): string[] {
  return metaTag.kind === "csp" && literal?.has(SEMICOLON) && !allowed.includes(SEMICOLON)
    ? [...allowed, SEMICOLON]
    : allowed;
}

function withExtraPayload(generated: GeneratedPayload, extra: string[]): GeneratedPayload {
  if (extra.length === 0) {
    return generated;
  }
  const add = extra.filter((char) => !generated.payload.includes(char));
  return add.length ? { ...generated, payload: [...generated.payload, ...add] } : generated;
}

// A page with no declared charset (Q13): per param when its escapes came back raw, else once
// per page as a gadget.
function noteCharset(
  scan: BodyScan,
  param: RequestParameter,
  matches: Array<[number, number]>,
  hasEscapes: boolean,
  resolvedCtx: string,
): void {
  if (!hasEscapes && scan.extra.some((result) => result.context === charsetLabel(false, ""))) {
    return;
  }
  const context = charsetLabel(hasEscapes, resolvedCtx);
  scan.extra.push({
    name: param.key,
    matches: scan.asInResponse?.(matches) ?? matches,
    context,
    source: param.source,
    value: param.value,
    confirmed: true,
    severity: classifySeverity({ confirmed: true, context, allowedChars: [], header: false }),
  });
}

// A value inside a <meta> charset, referrer or CSP tag (Q22), unless the param's own finding
// is worse.
// A finding labelled by where the value sits, unless the param's own finding is more severe
// (a quote that breaks out of the tag).
// The gadget attribute the param's value sits in. A match in the baseline can be chance, a
// short value inside a static attribute ("all" in sandbox="allow-forms"), so the attribute
// counts only when a marker sent in the param lands in that same attribute.
async function probedAttributeControl(
  scan: BodyScan,
  param: RequestParameter,
  baselineMatches: Array<[number, number]>,
): Promise<string | undefined> {
  const attr = attributeControlAt(scan.bodyText, baselineMatches);
  if (!attr) {
    return undefined;
  }
  const count = await runCountProbe(scan.sdk, scan.request, param);
  if (!count || attributeControlAt(count.body, count.matches) !== attr) {
    scan.sdk.hooks.log(
      `[Reflector++] "${param.key}" matched in a ${attr} attribute the probe ` +
        `marker did not reach; not an attribute gadget`,
    );
    return undefined;
  }
  return attr;
}

function overridingFinding(
  param: RequestParameter,
  context: string,
  matches: Array<[number, number]>,
  allowedChars: string[],
  grade: { isConfirmed: boolean; severity: ReturnType<typeof classifySeverity> },
): ReflectedParameter | undefined {
  const severity = classifySeverity({ confirmed: true, context, allowedChars, header: false });
  if (grade.isConfirmed && SEVERITY_ORDER[grade.severity] < SEVERITY_ORDER[severity]) {
    return undefined;
  }
  return {
    name: param.key,
    matches,
    context,
    source: param.source,
    value: param.value,
    confirmed: true,
    severity,
    aggressive: allowedChars.length ? allowedChars : undefined,
  };
}

function unverifiedJwt(param: RequestParameter): { gadget?: "unverified-jwt" } {
  return param.wrapping?.id === CODEC_IDS.jwt ? { gadget: "unverified-jwt" } : {};
}

// Counts a value whose probes completed without a confirmed reflection towards the
// param's cap. Incomplete results (a failed batch, an aborted scan) do not count.
function noteUnconfirmed(
  scan: BodyScan,
  param: RequestParameter,
  reflectedIn: string[],
  hasBatchFailed: boolean,
): void {
  if (!hasBatchFailed && !isAborted(scan.sdk.scan)) {
    countTowardsCap(scan, param, reflectedIn);
  }
}

function countTowardsCap(scan: BodyScan, param: RequestParameter, reflectedIn: string[]): void {
  if (scan.sdk.state.bodyParams.recordUnconfirmed(scan.endpoint, param, reflectedIn)) {
    scan.sdk.hooks.log(
      `[Reflector++] "${param.key}" on ${scan.endpoint} capped after ` +
        `${String(UNCONFIRMED_VALUE_CAP)} probed visits without a high finding in {${reflectedIn.join(", ")}}; ` +
        `not probing new values there until reload`,
    );
  }
}

// Severity for a probe-confirmed reflection, and whether it stays confirmed.
function gradeConfirmed(
  scan: BodyScan,
  resolvedCtx: string,
  allowedChars: string[],
): { isConfirmed: boolean; severity: ReturnType<typeof classifySeverity> } {
  const severity = correctedSeverity(
    scan,
    resolvedCtx,
    allowedChars,
    classifySeverity({
      confirmed: true,
      allowedChars,
      context: resolvedCtx,
      header: false,
      isJsResponse: scan.isJsResponse,
    }),
  );
  return { isConfirmed: !lacksBreakout(scan, resolvedCtx, severity, allowedChars), severity };
}

// Genuine reflections not executable as-is: a 3xx body (the browser follows the redirect), an
// RSC flight body and a download are not rendered, so cap at low; <template> content is inert until a
// script clones it, so cap tag injection there at medium unless "</template>" can be written.
function correctedSeverity(
  scan: BodyScan,
  resolvedCtx: string,
  allowedChars: string[],
  severity: ReturnType<typeof classifySeverity>,
): ReturnType<typeof classifySeverity> {
  const { isNonRenderedBody, baselineCode } = scan;
  if ((isNonRenderedBody || isRedirectCode(baselineCode)) && severity !== "info") {
    return "low";
  }
  const isInertTemplate = isTemplateElement(resolvedCtx) && !hasScriptTagEscape(allowedChars);
  if (isInertTemplate && SEVERITY_ORDER[severity] < SEVERITY_ORDER.medium) {
    return "medium";
  }
  return severity;
}

// An inert result (scored low, or no non-empty char survived) is unconfirmed in a context that
// needs a breakout char, and in a standalone JS response, which reflects constantly on ad
// traffic (ids, macros), unlike an inline <script>.
function lacksBreakout(
  scan: BodyScan,
  resolvedCtx: string,
  severity: ReturnType<typeof classifySeverity>,
  allowedChars: string[],
): boolean {
  const gateCanonical = toCanonical(resolvedCtx);
  const hasNoBreakoutChar = !allowedChars.some((char) => char.length > 0);
  const isInert = severity === "low" || hasNoBreakoutChar;
  if (isInert && gateCanonical && NEEDS_BREAKOUT.has(gateCanonical)) {
    return true;
  }
  return scan.isJsResponse && isInert;
}

function otherContextsOf(
  contexts: string[],
  resolvedCtx: string,
): Record<string, number> | undefined {
  const otherContexts: Record<string, number> = {};
  const primaryCanonical = toCanonical(resolvedCtx);
  for (const ctx of contexts) {
    const canonical = toCanonical(ctx);
    if (canonical && canonical !== primaryCanonical) {
      otherContexts[canonical] = (otherContexts[canonical] ?? 0) + 1;
    }
  }
  return Object.keys(otherContexts).length > 0 ? otherContexts : undefined;
}
