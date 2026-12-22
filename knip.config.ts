import type { KnipConfig } from "knip";

// docs/adr/0015-additional-lint-rules.md: unused files, exports and dependencies fail CI.
const CONFIG: KnipConfig = {
  // The package's public surface is every module under src/ and tests/ (package.json exports).
  entry: ["src/**/*.ts", "tests/**/*.ts", "examples/**/*.ts", "scripts/*.ts", "eslint-rules/*.ts"],
  ignore: ["eslint-rules/fixtures/**"],
  // A type stays exported while an exported signature in its file uses it.
  ignoreExportsUsedInFile: { interface: true, type: true },
};

export default CONFIG;
