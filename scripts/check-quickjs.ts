import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";
import { getQuickJS, type QuickJSContext, type QuickJSWASMModule } from "quickjs-emscripten";

// docs/adr/0027: scans each replay fixture in QuickJS, Caido's runtime, where one long turn
// freezes the UI. The longest turn is held to the work in quickjs-budgets.json and to a time.
// `--update` rewrites the budgets.

const BUDGETS_FILE = "quickjs-budgets.json";
const REPLAY_DIR = "tests/replay";
const FIXTURE_SUFFIX = ".fixture.ts";
const UPDATE_FLAG = "--update";
const ALLOWED_GROWTH = 1.25;
// QuickJS counts work in coarse units, so a small fixture's turn moves by one or two.
const WORK_SLACK = 2;
// Native work, such as a regex over a large body, barely counts as work: time catches it. The
// limit leaves a slow CI runner room.
const BASE_LIMIT_MS = 2_000;
const LIMIT_MS_PER_UNIT = 5;
const MAX_TURNS = 20_000;
const JSON_INDENT = 2;

interface Outcome {
  found: number;
  problem?: string;
}

interface Measured {
  name: string;
  outcome: Outcome;
  longestWork: number;
  longestMs: number;
  turns: number;
}

type Budgets = Record<string, number>;

async function bundle(): Promise<string> {
  const files = readdirSync(REPLAY_DIR)
    .filter((file) => file.endsWith(FIXTURE_SUFFIX))
    .sort((left, right) => left.localeCompare(right));
  const imports = files.map((file, i) => `import f${String(i)} from "./${file}";`);
  const names = files.map((_file, i) => `f${String(i)}`).join(", ");
  const result = await build({
    stdin: {
      contents: `import { installReplay } from "./quickjsEntry.ts";
${imports.join("\n")}
installReplay([${names}]);`,
      resolveDir: resolve(REPLAY_DIR),
      loader: "ts",
    },
    bundle: true,
    conditions: ["reflector-core-source"],
    platform: "neutral",
    mainFields: ["module", "main"],
    format: "iife",
    write: false,
    logLevel: "silent",
  });
  return result.outputFiles.map((file) => file.text).join("\n");
}

function parsedUrl(url: string, base: string | undefined): string {
  if (!URL.canParse(url, base)) {
    return "";
  }
  const { hash, host, hostname, href, origin, pathname, port, protocol, search } = new URL(
    url,
    base,
  );
  return JSON.stringify({
    hash,
    host,
    hostname,
    href,
    origin,
    pathname,
    port,
    protocol,
    search,
  });
}

// What the VM's clock reads. By work, a millisecond for each unit, every run takes the same turns
// and so counts the same. By time, code that pauses on the clock pauses where it would in Caido.
type VmClock = "work" | "time";

/** One QuickJS runtime with the bundle loaded, counting the work it does. */
class Machine {
  work = 0;
  private readonly context: QuickJSContext;

  constructor(context: QuickJSContext, code: string, clock: VmClock) {
    this.context = context;
    context.runtime.setInterruptHandler(() => {
      this.work++;
      return false;
    });
    const readClock = { work: () => this.work, time: () => performance.now() }[clock];
    this.supply("hostNow", () => context.newNumber(readClock()));
    this.supply("hostParseUrl", (url, base) => context.newString(parsedUrl(url ?? "", base)));
    this.supply("atob", (text) => context.newString(atob(text ?? "")));
    this.turn(code);
  }

  private supply(
    name: string,
    call: (...args: Array<string | undefined>) => ReturnType<QuickJSContext["newString"]>,
  ): void {
    const { context } = this;
    const handle = context.newFunction(name, (...args) =>
      call(...args.map((arg) => context.dump(arg) as string | undefined)),
    );
    context.setProp(context.global, name, handle);
    handle.dispose();
  }

  /** Evaluates `code`, then runs the promise jobs it queued. */
  turn(code: string): unknown {
    const handle = this.context.unwrapResult(this.context.evalCode(code));
    const value: unknown = this.context.dump(handle);
    handle.dispose();
    this.context.unwrapResult(this.context.runtime.executePendingJobs());
    return value;
  }
}

function measure(machine: Machine, name: string, index: number): Measured {
  const longest = { work: 0, ms: 0 };
  function timed(code: string): unknown {
    const workBefore = machine.work;
    const startedAt = performance.now();
    const value = machine.turn(code);
    longest.work = Math.max(longest.work, machine.work - workBefore);
    longest.ms = Math.max(longest.ms, performance.now() - startedAt);
    return value;
  }
  timed(`replay.start(${String(index)})`);
  let turns = 1;
  let outcome: Outcome | null = null;
  while (outcome === null) {
    outcome = JSON.parse(String(machine.turn("replay.outcome()"))) as Outcome | null;
    if (outcome === null && (timed("replay.turn()") !== true || turns++ > MAX_TURNS)) {
      outcome = { found: 0, problem: `the scan did not finish in ${String(turns)} turns` };
    }
  }
  return { name, outcome, turns, longestWork: longest.work, longestMs: longest.ms };
}

function allowedWork(budget: number): number {
  return Math.max(Math.floor(budget * ALLOWED_GROWTH), budget + WORK_SLACK);
}

function budgetProblem(measured: Measured, budget: number | undefined): string | undefined {
  const { longestWork, longestMs } = measured;
  if (budget === undefined) {
    return `has no budget in ${BUDGETS_FILE}`;
  }
  const allowed = allowedWork(budget);
  if (longestWork > allowed) {
    return `did ${String(longestWork)} units of work in one turn; its budget of ${String(budget)} allows ${String(allowed)}`;
  }
  const limitMs = BASE_LIMIT_MS + allowed * LIMIT_MS_PER_UNIT;
  if (longestMs > limitMs) {
    return `held QuickJS for ${longestMs.toFixed(0)} ms in one turn; its limit is ${String(limitMs)} ms`;
  }
  return undefined;
}

// A scan that finds nothing did not exercise the engine, so its count means nothing.
function scanProblem({ outcome }: Measured): string | undefined {
  return outcome.problem ?? (outcome.found === 0 ? "found no reflection" : undefined);
}

function newMachine(quickJs: QuickJSWASMModule, code: string, clock: VmClock): Machine {
  return new Machine(quickJs.newContext(), code, clock);
}

function measureAll(quickJs: QuickJSWASMModule, code: string): Measured[] {
  const names = JSON.parse(
    String(newMachine(quickJs, code, "work").turn("replay.names()")),
  ) as string[];
  return names.map((name, index) => {
    const byWork = measure(newMachine(quickJs, code, "work"), name, index);
    const byTime = measure(newMachine(quickJs, code, "time"), name, index);
    const outcome = scanProblem(byWork) === undefined ? byTime.outcome : byWork.outcome;
    const measured = { ...byWork, outcome, longestMs: byTime.longestMs };
    const { longestMs, longestWork, turns } = measured;
    console.log(
      `${name}: longest of ${String(turns)} turns ${String(longestWork)} units, ${longestMs.toFixed(0)} ms`,
    );
    return measured;
  });
}

function problemsOf(measured: Measured[], budgets: Budgets): string[] {
  const measuredNames = new Set(measured.map(({ name }) => name));
  const problems = Object.keys(budgets)
    .filter((name) => !measuredNames.has(name))
    .map((name) => `${name}: has a budget but no fixture`);
  for (const each of measured) {
    const problem = scanProblem(each) ?? budgetProblem(each, budgets[each.name]);
    if (problem !== undefined) {
      problems.push(`${each.name}: ${problem}`);
    }
  }
  return problems;
}

function fail(problems: string[]): never {
  console.error(
    `QuickJS budget (docs/adr/0027-quickjs-budget.md). Split long work with hooks.yieldToHost(), or, ` +
      `if the growth is accepted, run node scripts/check-quickjs.ts ${UPDATE_FLAG}:\n` +
      problems.map((problem) => `  ${problem}`).join("\n"),
  );
  process.exit(1);
}

const measured = measureAll(await getQuickJS(), await bundle());
if (process.argv.includes(UPDATE_FLAG)) {
  const failed = measured.filter((each) => scanProblem(each) !== undefined);
  if (failed.length > 0) {
    fail(failed.map((each) => `${each.name}: ${scanProblem(each) ?? ""}`));
  }
  const budgets: Budgets = Object.fromEntries(
    measured.map(({ name, longestWork }) => [name, longestWork]),
  );
  writeFileSync(BUDGETS_FILE, `${JSON.stringify(budgets, null, JSON_INDENT)}\n`);
  console.log(`ok: wrote ${String(measured.length)} budgets to ${BUDGETS_FILE}`);
} else {
  const problems = problemsOf(measured, JSON.parse(readFileSync(BUDGETS_FILE, "utf8")) as Budgets);
  if (problems.length > 0) {
    fail(problems);
  }
  console.log(`ok: ${String(measured.length)} fixtures scan in QuickJS within their budgets`);
}
