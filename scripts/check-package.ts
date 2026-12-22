import { execFileSync } from "node:child_process";

// Run after `pnpm build`: the files npm would publish, and that Node loads each built module
// by the package's own name, without the source condition the repo's tools use.

const PACKAGE = "@pdstat/reflector-core";
const ROOT_FILES = new Set([
  "package.json",
  "README.md",
  "LICENSE",
  "contracts/reflector-data.schema.json",
]);
// Vitest setup files call vi.mock, so only a Vitest run can load them.
const VITEST_ONLY = new Set(["dist/tests/contracts/setup.js"]);
// The supported entry points, each a target of package.json's exports (docs/adr/0026).
const ENTRY_POINTS = [PACKAGE, `${PACKAGE}/testing`, `${PACKAGE}/testing/contract`];
// Captures of real traffic (docs/adr/0028), wherever a build would put them.
const PRIVATE_FIXTURES = "fixtures/real";
const DIST_PREFIX = "dist/";
const SOURCE_PREFIX = `${DIST_PREFIX}src/`;
const TESTING_PREFIX = `${DIST_PREFIX}tests/`;
const MODULE_SUFFIX = ".js";
const TYPES_SUFFIX = ".d.ts";

interface PackedFile {
  path: string;
}

function packedFiles(): string[] {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- npm lives in a different place on each developer machine and CI runner
  const output = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    encoding: "utf8",
  });
  const [packed] = JSON.parse(output) as Array<{ files: PackedFile[] }>;
  if (!packed) {
    throw new Error("npm pack --dry-run printed no package: run it by hand to see why");
  }
  return packed.files.map((file) => file.path);
}

function specifierOf(path: string): string | undefined {
  const name = path.slice(0, -MODULE_SUFFIX.length);
  if (path.startsWith(SOURCE_PREFIX)) {
    return `${PACKAGE}/${name.slice(SOURCE_PREFIX.length)}`;
  }
  if (path.startsWith(TESTING_PREFIX)) {
    return `${PACKAGE}/testing/${name.slice(TESTING_PREFIX.length)}`;
  }
  return undefined;
}

function layoutProblems(files: string[]): string[] {
  const problems: string[] = [];
  const published = new Set(files);
  for (const path of files) {
    if (path.includes(PRIVATE_FIXTURES)) {
      problems.push(`${path} is a real-traffic fixture and must not be published`);
    }
    if (!ROOT_FILES.has(path) && !path.startsWith(DIST_PREFIX)) {
      problems.push(`${path} is published but is not under ${DIST_PREFIX}`);
    }
    const typesPath = path.slice(0, -MODULE_SUFFIX.length) + TYPES_SUFFIX;
    if (path.endsWith(MODULE_SUFFIX) && !published.has(typesPath)) {
      problems.push(`${path} is published without ${typesPath}`);
    }
  }
  return problems;
}

async function importProblems(files: string[]): Promise<string[]> {
  const problems: string[] = [];
  const modules = files.filter((path) => path.endsWith(MODULE_SUFFIX) && !VITEST_ONLY.has(path));
  if (modules.length === 0) {
    return ["no built module is published: run pnpm build first"];
  }
  const specifiers = [...ENTRY_POINTS];
  for (const path of modules) {
    const specifier = specifierOf(path);
    if (specifier === undefined) {
      problems.push(`${path} is not reachable through the package's exports`);
    } else {
      specifiers.push(specifier);
    }
  }
  for (const specifier of specifiers) {
    try {
      await import(specifier);
    } catch (error) {
      problems.push(`${specifier}: ${String(error)}`);
    }
  }
  return problems;
}

const files = packedFiles();
const problems = [...layoutProblems(files), ...(await importProblems(files))];
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`ok: ${String(files.length)} files packed; every built module loads by package name`);
