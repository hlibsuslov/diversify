import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";

/**
 * A contract snapshot: what others see of this server, kept in one file per boundary. `pnpm contracts:update` writes the files; nothing
 * else does, vitest's own `-u` included. A refactoring never changes one (docs/design/refactoring.md).
 */
const UPDATE = process.env.UPDATE_CONTRACTS === "1";

/** Objects with their keys in alphabetical order, at every depth: the order fields were declared in is not part of a contract. */
export function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, sorted(v)]));
}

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
