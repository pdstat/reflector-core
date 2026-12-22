import {
  allNeedsOf,
  bindScanSdk,
  type Check,
  type CheckContext,
  type CheckResult,
  type ExtensionError,
  type ExtensionStage,
} from "#core/check";
import { optionsOf, stateOf } from "#core/extensionSettings";
import { isContributedName } from "#core/contributed";
import type { HookSdk } from "#core/hooks";
import { reflectionProblem } from "#core/reflectionProblems";
import type { Exchange } from "#core/http";
import { isScanAborted, type ScanSdk } from "#core/scan";

interface ChecksRun {
  exchange: Exchange;
  sdk: ScanSdk;
  shouldIncludeUnconfirmed: boolean;
  byId: ReadonlyMap<string, Check>;
  started: Map<string, Promise<CheckResult | undefined>>;
}

// A need that was skipped, failed or is optional and missing reads as one that found nothing.
const NOTHING: CheckResult = Object.freeze({ reflections: [] });

/** Records that `extension` threw at `stage`, in the scan's errors when given and its log. */
export function recordExtensionError(
  sdk: HookSdk & { errors?: ExtensionError[] },
  extension: string,
  stage: ExtensionStage,
  error: unknown,
): void {
  const message = error instanceof Error ? error.message : String(error);
  sdk.errors?.push({ extension, stage, message });
  sdk.hooks.log(`[Reflector++] ${extension} failed (${stage}): ${message}`);
}

function contextFor(
  run: ChecksRun,
  check: Check,
  needs: Record<string, CheckResult>,
): CheckContext {
  const { exchange, sdk, shouldIncludeUnconfirmed } = run;
  const ctx: CheckContext = {
    exchange,
    send: (spec) => sdk.requests.send(spec),
    capabilities: sdk.capabilities,
    hooks: sdk.hooks,
    shouldIncludeUnconfirmed,
    needs: Object.freeze(needs),
    options: optionsOf(check, sdk),
    state: stateOf(check, sdk.state),
  };
  bindScanSdk(ctx, sdk);
  return ctx;
}

async function neededResults(run: ChecksRun, check: Check): Promise<Record<string, CheckResult>> {
  const needs: Record<string, CheckResult> = {};
  for (const need of allNeedsOf(check)) {
    const needed = run.byId.get(need);
    needs[need] = (needed && (await startedRun(run, needed))) ?? NOTHING;
  }
  return needs;
}

function isApplicable(run: ChecksRun, check: Check, ctx: CheckContext): boolean {
  try {
    return check.applies?.(run.exchange, ctx) ?? true;
  } catch (error) {
    recordExtensionError(run.sdk, check.id, "applies", error);
    return false;
  }
}

// A contributed check's result without the reflections that break the finding contract.
function soundResult(run: ChecksRun, check: Check, result: CheckResult): CheckResult {
  const given: unknown = result.reflections;
  if (!Array.isArray(given)) {
    throw new TypeError("returned no array of reflections");
  }
  const reflections = result.reflections.filter((reflection, index) => {
    const problem = reflectionProblem(reflection);
    if (problem !== undefined) {
      const message = `reflection ${String(index + 1)} dropped: ${problem}`;
      recordExtensionError(run.sdk, check.id, "run", message);
    }
    return problem === undefined;
  });
  return { ...result, reflections };
}

// undefined when the check does not apply or failed; an abort still aborts the scan.
async function runCheck(run: ChecksRun, check: Check): Promise<CheckResult | undefined> {
  const needs = await neededResults(run, check);
  try {
    const ctx = contextFor(run, check, needs);
    if (!isApplicable(run, check, ctx)) {
      return undefined;
    }
    const result = await check.run(ctx);
    return isContributedName(check.id) ? soundResult(run, check, result) : result;
  } catch (error) {
    if (isScanAborted(error)) {
      throw error;
    }
    recordExtensionError(run.sdk, check.id, "run", error);
    return undefined;
  }
}

function startedRun(run: ChecksRun, check: Check): Promise<CheckResult | undefined> {
  let started = run.started.get(check.id);
  if (started === undefined) {
    started = runCheck(run, check);
    run.started.set(check.id, started);
  }
  return started;
}

/**
 * Runs `checks` on `exchange`, each once the checks it needs have finished, and resolves to
 * their results by id, in list order; a check that did not apply or failed gives nothing.
 */
export async function runChecks(
  checks: readonly Check[],
  exchange: Exchange,
  sdk: ScanSdk,
  shouldIncludeUnconfirmed: boolean,
): Promise<Map<string, CheckResult>> {
  const run: ChecksRun = {
    exchange,
    sdk,
    shouldIncludeUnconfirmed,
    byId: new Map(checks.map((check) => [check.id, check])),
    started: new Map(),
  };
  const results = await Promise.all(checks.map((check) => startedRun(run, check)));
  return new Map(checks.map((check, index) => [check.id, results[index] ?? NOTHING]));
}
