#!/usr/bin/env node
/**
 * Compares the behaviour of two versions of the server (docs/design/refactoring.md):
 *
 *   node scripts/behavior/compare.mjs origin/main HEAD        two commits, each in a worktree of its own
 *   node scripts/behavior/compare.mjs origin/main .           against the files as they are now (any checkout with its dependencies)
 *   ... --only=caps,restart   --latency=none   --seeds=1,2    a part of it, or more of it
 *   ... --thorough                                            the restarts, too, with every way the chains may answer
 *
 * Every scenario runs in processes of its own on each version, with a simulated clock, seeded random numbers and no network, once for
 * each way the chains may answer. What is compared: all tables, every database write and chain call in order, the event log, the API's
 * answers, how often each driver method and each address was called. Exits 1 on any difference and 2 when a scenario no longer gets to
 * what it is there to test.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkout, removeCheckouts } from "./checkout.mjs";
import { firstDifferences } from "./difference.mjs";
import { renumber } from "./ids.mjs";
import { scenarios } from "./scenarios.mjs";

const exec = promisify(execFile);
const HERE = import.meta.dirname;
/** A batch of `restart` writes about a hundred times; so many processes die at so many writes each, until one outlives them all. */
const DEATHS_PER_PROCESS = 12;
const DEATHS_AT_ONCE = 10;

const flags = Object.fromEntries(process.argv.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")));
const [base, head] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!base || !head) {
  console.error("node scripts/behavior/compare.mjs <base> <head or .> [--only=a,b] [--latency=none,even,uneven] [--seeds=1]");
  process.exit(2);
}
const names = flags.only?.split(",") ?? Object.keys(scenarios);
const latencies = flags.latency?.split(",") ?? ["none", "even", "uneven"];
/** A hundred runs each: one way of answering unless more is asked for. */
const deathLatencies = "thorough" in flags || flags.latency ? latencies : ["none"];
const seeds = flags.seeds?.split(",") ?? ["1"];
for (const name of names) if (!scenarios[name]) throw new Error(`No scenario ${name}: ${Object.keys(scenarios).join(", ")}`);

const work = mkdtempSync(join(tmpdir(), "behavior-compare-"));

let running = 0;
const waiting = [];
/** One process per core. */
async function turn(fn) {
  if (running >= availableParallelism()) await new Promise((go) => waiting.push(go));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

let outputs = 0;
async function run(root, job, latency, seed) {
  const out = join(work, `${++outputs}.json`);
  await turn(() =>
    exec(process.execPath, ["--no-warnings", join(HERE, "runner.mjs"), root, job, latency, seed, out], {
      cwd: root,
      env: { ...process.env, TMPDIR: work },
      maxBuffer: 1 << 28,
    }),
  );
  const text = readFileSync(out, "utf8");
  rmSync(out);
  return text;
}

let differences = 0;
let broken = 0;
let renamed = 0;
const say = (mark, what, more = "") => console.log(`${mark} ${what}${more && `\n${more}`}`);

/** One run of one scenario on both versions. */
async function compareOne(roots, job, latency, seed) {
  const what = `${job} (${latency}, seed ${seed})`;
  const [a, b] = await Promise.all(roots.map((root) => run(root, job, latency, seed)));
  if (a === b) {
    const { failure } = JSON.parse(a);
    if (failure) broken++;
    return say(failure ? "BROKEN" : "same  ", what, failure ? `  on both: ${failure}` : "");
  }
  const [x, y] = [a, b].map(renumber);
  if (x === y) {
    renamed++;
    return say("same* ", what);
  }
  differences++;
  say("DIFFER", what, firstDifferences(JSON.parse(x), JSON.parse(y)));
}

/** `restart`, once for every write of its batch. */
async function compareDeaths(roots, latency, seed) {
  const all = roots.map(() => ({}));
  const outlived = () => all.some((deaths) => Object.values(deaths).some((d) => d.died === false || d.failure));
  for (let from = 1; !outlived(); from += DEATHS_AT_ONCE * DEATHS_PER_PROCESS) {
    await Promise.all(
      roots.flatMap((root, side) =>
        Array.from({ length: DEATHS_AT_ONCE }, async (_, i) => {
          const first = from + i * DEATHS_PER_PROCESS;
          Object.assign(all[side], JSON.parse(await run(root, `restart:${first}-${first + DEATHS_PER_PROCESS - 1}`, latency, seed)).deaths);
        }),
      ),
    );
  }
  const [a, b] = all;
  const points = [...new Set([...Object.keys(a), ...Object.keys(b)])].map(Number).sort((x, y) => x - y);
  const differ = points.filter((n) => a[n]?.renumbered !== b[n]?.renumbered);
  const failed = points.filter((n) => a[n]?.failure);
  const what = `restart after each of ${points.filter((n) => a[n]?.died).length} writes (${latency}, seed ${seed})`;
  if (failed.length > 0) {
    broken++;
    say("BROKEN", what, `  dies at ${failed.join(", ")}: ${a[failed[0]].failure}`);
  }
  if (differ.length > 0) {
    say("DIFFER", what, `  at writes ${differ.join(", ")}; the first of them:`);
    return compareOne(roots, `restart:${differ[0]}`, latency, seed);
  }
  if (points.some((n) => a[n]?.exact !== b[n]?.exact)) renamed++;
  if (failed.length === 0) say("same  ", what);
}

try {
  const started = Date.now();
  const roots = [await checkout(base, join(work, "base")), await checkout(head, join(work, "head"))];
  console.log(`${base} against ${head}, dependencies ready in ${Math.round((Date.now() - started) / 1000)} s\n`);
  const tasks = names.flatMap((name) =>
    (name === "restart" ? deathLatencies : latencies).flatMap((latency) =>
      seeds.map((seed) => (name === "restart" ? compareDeaths(roots, latency, seed) : compareOne(roots, name, latency, seed))),
    ),
  );
  // All of them, whatever becomes of one: the worktrees are only taken away once nothing runs in them.
  for (const { reason } of (await Promise.allSettled(tasks)).filter((t) => t.status === "rejected")) {
    broken++;
    say("BROKEN", String(reason?.stderr || reason));
  }
  console.log(`\n${tasks.length} runs in ${Math.round((Date.now() - started) / 1000)} s: ${differences} differ, ${broken} broken`);
  if (renamed > 0)
    console.log(`${renamed} the same but for random ids and hashes (same*): the ids are asked for in another order, or what is hashed changed. Say why.`);
  process.exitCode = differences > 0 ? 1 : broken > 0 ? 2 : 0;
} finally {
  await removeCheckouts();
  rmSync(work, { recursive: true, force: true });
}
