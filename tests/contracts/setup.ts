import type * as PublicApi from "@pdstat/reflector-core";
import type * as Reporting from "#analysis/reporting";

import { reflectorDataBlockProblems } from "./reflectorData.js";

type BuildBlock = typeof Reporting.buildStructuredDataBlock;

// Every REFLECTOR_DATA block any test builds is checked against the contract
// (docs/adr/0011-contract-tests.md); the test that built a bad one fails.
const violations: string[] = [];

function checked(build: BuildBlock): BuildBlock {
  return (...args) => {
    const block = build(...args);
    for (const problem of reflectorDataBlockProblems(block)) {
      violations.push(`${problem}\n  in ${block}`);
    }
    return block;
  };
}

vi.mock("#analysis/reporting", async (importOriginal) => {
  const reporting = await importOriginal<typeof Reporting>();
  return { ...reporting, buildStructuredDataBlock: checked(reporting.buildStructuredDataBlock) };
});

// A host's runner may load the package root outside Vitest, past the mock above.
vi.mock("@pdstat/reflector-core", async (importOriginal) => {
  const api = await importOriginal<typeof PublicApi>();
  return { ...api, buildStructuredDataBlock: checked(api.buildStructuredDataBlock) };
});

afterEach(() => {
  const found = violations.splice(0);
  if (found.length > 0) {
    throw new Error(
      `REFLECTOR_DATA breaks contracts/reflector-data.schema.json:\n${found.join("\n")}`,
    );
  }
});
