import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { allCommands, OWN_HELP } from "../../src/cli/run.ts";
import { cliDoc } from "./cli-doc.ts";

const FILE = new URL("../../../../docs/CLI.md", import.meta.url);

it("docs/CLI.md is what the commands are now", () => {
  const text = cliDoc(allCommands(), OWN_HELP);
  if (process.env.UPDATE_CONTRACTS === "1") writeFileSync(FILE, text);
  // Not a diff of the whole file: the first line that differs says enough.
  const now = readFileSync(FILE, "utf8").split("\n");
  const at = text.split("\n").findIndex((line, i) => line !== now[i]);
  expect(
    at === -1 && text.split("\n").length === now.length ? null : { line: at + 1, now: now[at], commands: text.split("\n")[at] },
    "run pnpm contracts:update",
  ).toBeNull();
});
