import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";

/**
 * A contract snapshot: what an agent sees of this server, kept in a file. `pnpm contracts:update` writes it; nothing else does, vitest's own
 * `-u` included. A refactoring never changes one (docs/design/refactoring.md).
 */
const UPDATE = process.env.UPDATE_CONTRACTS === "1";

export function expectContract(name: string, actual: unknown): void {
  const dir = join(import.meta.dirname, "snapshots");
  const file = join(dir, `${name}.json`);
  const text = `${JSON.stringify(actual, null, 1)}\n`;
  if (UPDATE) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, text);
  }
  expect(JSON.parse(text), `${name}.json differs: this change is visible outside. If it is meant, run pnpm contracts:update`).toEqual(
    JSON.parse(readFileSync(file, "utf8")),
  );
}
