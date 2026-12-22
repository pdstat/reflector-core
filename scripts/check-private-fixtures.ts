import { execFileSync } from "node:child_process";

// docs/adr/0028: captures of real traffic stay on the machine they were made on. .gitignore
// keeps them out by default; this fails when one is staged or tracked anyway.

// Without the trailing slash, the directory itself: git adds a nested repository as one entry.
const PRIVATE_FIXTURES = /^tests\/replay\/fixtures\/real(\/|$)/i;

// eslint-disable-next-line sonarjs/no-os-command-from-path -- git lives in a different place on each developer machine and CI runner
const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter((path) => PRIVATE_FIXTURES.test(path));

if (tracked.length > 0) {
  console.error(
    "Real-traffic fixtures must not be committed (docs/adr/0028-real-traffic-fixtures.md). " +
      "Unstage each with git reset -- <path>:\n" +
      tracked.map((path) => `  ${path}`).join("\n"),
  );
  process.exit(1);
}
console.log("ok: no real-traffic fixture is staged or tracked");
