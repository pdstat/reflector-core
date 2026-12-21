import type { InputSource, ValueForm } from "#core/inputSource";
import { bodyParams, cookieParams, headerParams, pathParams, queryParams } from "#utils/params";
import {
  mutateBody,
  mutateBodyJson,
  mutateBodyJsonRaw,
  mutateCookie,
  mutateHeader,
  mutatePath,
  mutateQuery,
  mutateUrlJson,
  mutateWrapped,
  type Mutator,
} from "#utils/query";

/** The ids of the request header and path sources, which a host may leave out. */
export const HEADER_SOURCE_ID = "header";
export const PATH_SOURCE_ID = "path";

// One of the engine's own input sources: each source name it declares, with its form and the
// mutator that puts a probe back in place of such a param.
function builtInSource(
  sourceId: string,
  label: string,
  sources: Record<string, { form: ValueForm; mutate: Mutator }>,
  enumerate: InputSource["enumerate"],
): InputSource {
  const forms = Object.fromEntries(Object.entries(sources).map(([name, { form }]) => [name, form]));
  const inputSource: InputSource = {
    kind: "inputSource",
    id: sourceId,
    label,
    sources: Object.freeze(forms),
    enumerate,
    inject: (spec, param, value, hooks) => {
      sources[param.source]?.mutate(spec, param, value, hooks);
    },
  };
  return Object.freeze(inputSource);
}

/** The engine's own input sources, in the order it enumerates them. */
export const REQUEST_SOURCES: readonly InputSource[] = Object.freeze([
  builtInSource(
    "query",
    "query parameters",
    {
      URL: { form: "plus", mutate: mutateQuery },
      UrlJson: { form: "decoded", mutate: mutateUrlJson },
      UrlB64: { form: "verbatim", mutate: mutateWrapped },
    },
    queryParams,
  ),
  builtInSource(
    "cookie",
    "cookies",
    { Cookie: { form: "percent", mutate: mutateCookie } },
    cookieParams,
  ),
  builtInSource(
    "body",
    "body parameters",
    {
      Body: { form: "plus", mutate: mutateBody },
      BodyJson: { form: "decoded", mutate: mutateBodyJson },
      BodyJsonRaw: { form: "decoded", mutate: mutateBodyJsonRaw },
      BodyB64: { form: "verbatim", mutate: mutateWrapped },
    },
    bodyParams,
  ),
  builtInSource(
    HEADER_SOURCE_ID,
    "request headers",
    { Header: { form: "verbatim", mutate: mutateHeader } },
    headerParams,
  ),
  builtInSource(
    PATH_SOURCE_ID,
    "path segments",
    { Path: { form: "decoded", mutate: mutatePath } },
    pathParams,
  ),
]);
