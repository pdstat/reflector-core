import { toCanonical } from "#analysis/contextMap";
import { isContributedName } from "#core/contributed";
import {
  GADGET_TYPES,
  SEVERITY_ORDER,
  SOURCE,
  type GadgetType,
  type SeverityTier,
} from "#core/types";

type Fields = Readonly<Record<string, unknown>>;

const BUILT_IN_GADGETS: ReadonlySet<unknown> = new Set(GADGET_TYPES);
const BUILT_IN_SOURCES: ReadonlySet<unknown> = new Set(Object.values(SOURCE));
const UNCONFIRMED_TIER: SeverityTier = "info";
const MAX_JSON_DEPTH = 20;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is one of the severity tiers. */
export function isSeverityTier(value: unknown): value is SeverityTier {
  return typeof value === "string" && Object.hasOwn(SEVERITY_ORDER, value);
}

/** Whether `value` names a gadget: one of the engine's, or a contributed "owner/name". */
export function isGadgetType(value: unknown): value is GadgetType {
  return BUILT_IN_GADGETS.has(value) || isContributedName(value);
}

function isJsonScalar(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isPlainObject(value: unknown): value is Fields {
  if (!isFields(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// A value JSON keeps as it is; the depth limit also ends a cycle.
function isJson(value: unknown, depth = 0): boolean {
  if (isJsonScalar(value)) {
    return true;
  }
  if (depth === MAX_JSON_DEPTH || !(Array.isArray(value) || isPlainObject(value))) {
    return false;
  }
  return Object.values(value).every((item) => isJson(item, depth + 1));
}

function isEngineContext(context: unknown): boolean {
  return typeof context === "string" && toCanonical(context) !== undefined;
}

// Whether `value` is one of the engine's, by `isEngines`, or a contributed name.
function namingProblem(field: string, value: unknown, isEngines: boolean): string | undefined {
  return isEngines || isContributedName(value)
    ? undefined
    : `${field} ${JSON.stringify(value)} is neither the engine's nor "owner/name"`;
}

function identityProblem({ name, severity, confirmed }: Fields): string | undefined {
  if (typeof name !== "string" || name.length === 0) {
    return "it has no name";
  }
  return isSeverityTier(severity) && typeof confirmed === "boolean"
    ? undefined
    : "it has no severity tier or no confirmed flag";
}

function namesProblem({ context, source, gadget }: Fields): string | undefined {
  return (
    namingProblem("context", context, isEngineContext(context)) ??
    namingProblem("source", source, source === undefined || BUILT_IN_SOURCES.has(source)) ??
    namingProblem("gadget", gadget, gadget === undefined || BUILT_IN_GADGETS.has(gadget))
  );
}

function countProblem({ matches, reflectionCount }: Fields): string | undefined {
  if (!Array.isArray(matches)) {
    return "matches is not an array";
  }
  const count = reflectionCount ?? matches.length;
  return Number.isInteger(count) && Number(count) > 0 ? undefined : "it has no reflections";
}

function charsProblem({ aggressive }: Fields): string | undefined {
  if (aggressive === undefined) {
    return undefined;
  }
  const isList = Array.isArray(aggressive) && aggressive.every((char) => typeof char === "string");
  return isList && new Set(aggressive).size === aggressive.length
    ? undefined
    : "aggressive is not a list of distinct strings";
}

function hasNoChars(chars: unknown): boolean {
  return chars === undefined || (Array.isArray(chars) && chars.length === 0);
}

function confirmationProblem({ confirmed, severity, aggressive, gadget }: Fields) {
  if (confirmed === true) {
    return severity === UNCONFIRMED_TIER ? "it is confirmed but info" : undefined;
  }
  if (severity !== UNCONFIRMED_TIER) {
    return `it is unconfirmed but ${String(severity)}, not info`;
  }
  return hasNoChars(aggressive) && gadget === undefined
    ? undefined
    : "it is unconfirmed but has chars or a gadget";
}

function extraProblem(extra: unknown): string | undefined {
  if (extra === undefined) {
    return undefined;
  }
  if (!isFields(extra)) {
    return "extra is not an object";
  }
  const badKey = Object.keys(extra).find((key) => !isContributedName(key));
  if (badKey !== undefined) {
    return `extra key "${badKey}" is not an extension's "owner/name"`;
  }
  return isJson(extra) ? undefined : "extra holds a value that is not JSON";
}

/** What makes a contributed reflection break REFLECTOR_DATA's contract, if anything does. */
export function reflectionProblem(reflection: unknown): string | undefined {
  if (!isFields(reflection)) {
    return "it is not an object";
  }
  return (
    identityProblem(reflection) ??
    namesProblem(reflection) ??
    countProblem(reflection) ??
    charsProblem(reflection) ??
    confirmationProblem(reflection) ??
    extraProblem(reflection["extra"])
  );
}
