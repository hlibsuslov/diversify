#!/usr/bin/env node
/**
 * How fast two versions of the server are (docs/design/refactoring.md):
 *
 *   node scripts/behavior/speed.mjs origin/main HEAD [--runs=3]
 *
 * A batch of 20 buys on the simulator, GET /api/portfolio and /api/overview over 10,000 operations, the start of the process and its
 * memory. The versions take turns, each measurement is a process of its own, and the median of the runs is what counts. "spread" is how
 * far the runs of the base are apart: a difference inside it says nothing. Exits 1 when a median is more than 5% and more than the
 * spread worse.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkout, removeCheckouts } from "./checkout.mjs";

const exec = promisify(execFile);
const LIMIT = 0.05;
const revs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const runs = Number(process.argv.find((a) => a.startsWith("--runs="))?.slice(7) ?? 3);
if (revs.length !== 2) {
  console.error("node scripts/behavior/speed.mjs <base> <head or .> [--runs=3]");
  process.exit(2);
}
const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];

const work = mkdtempSync(join(tmpdir(), "behavior-speed-"));
try {
  const roots = [];
  for (const [i, rev] of revs.entries()) roots.push(await checkout(rev, join(work, String(i))));
  // One after another on purpose: two at once would measure each other.
  const one = async (root, what) => {
    const { stdout } = await exec(process.execPath, ["--no-warnings", join(import.meta.dirname, "speed-one.mjs"), root, what], {
      env: { ...process.env, TMPDIR: work },
    });
    return JSON.parse(stdout.trim().split("\n").at(-1));
  };
  const seen = roots.map(() => ({}));
  // The first run of each only warms the disk's cache.
  for (const root of roots) await one(root, "start");
  for (let i = 0; i < runs; i++)
    for (const what of ["start", "batch", "reads"])
      for (const side of i % 2 ? [1, 0] : [0, 1])
        for (const [name, value] of Object.entries(await one(roots[side], what))) seen[side][name] = [...(seen[side][name] ?? []), value];

  let worse = 0;
  const rows = Object.keys(seen[0]).map((name) => {
    const [a, b] = [median(seen[0][name]), median(seen[1][name])];
    const spread = (Math.max(...seen[0][name]) - Math.min(...seen[0][name])) / a;
    const change = b / a - 1;
    const bad = change > LIMIT && change > spread;
    if (bad) worse++;
    const percent = (x) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
    return {
      "": name,
      [revs[0]]: a,
      [revs[1] === revs[0] ? "again" : revs[1]]: b,
      change: percent(change),
      spread: percent(spread),
      verdict: bad ? "slower" : "ok",
    };
  });
  console.table(rows);
  process.exitCode = worse > 0 ? 1 : 0;
} finally {
  await removeCheckouts();
  rmSync(work, { recursive: true, force: true });
}
