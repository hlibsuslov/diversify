/**
 * Runs one scenario on one copy of the code and writes down everything it did.
 *   node runner.mjs <root of the copy> <scenario> <latency> <seed> <output file>
 * `restart:5` dies at the 5th write; `restart:5-24` runs one after another and keeps a digest of each, up to the first that had fewer writes.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { renumber } from "./ids.mjs";
import { install, record, reset } from "./world.mjs";

const [root, job, latencyMode, seed, out] = process.argv.slice(2);
const world = { seed: Number(seed), latencyMode };
install(world);
for (const method of ["log", "info", "warn", "error"]) console[method] = () => {};

const src = (path) => import(pathToFileURL(join(root, "apps/server/src", path)).href);
const code = {
  createApp: (await src("app.ts")).createApp,
  buildServer: (await src("api/http.ts")).buildServer,
  loadConfig: (await src("config.ts")).loadConfig,
  simulator: await src("chains/mock/driver.ts"),
  // The id Relay gives an order: a hash of it, by Relay's own rules.
  relayOrderId: (await src("chains/relay/order.ts")).relayOrderId,
};
const { scenarios } = await import("./scenarios.mjs");
const { Killed, Rig } = await import("./rig.mjs");
// What a dead process still tries fails, and what fails has nobody left to hear of it.
for (const event of ["unhandledRejection", "uncaughtException"])
  process.on(event, (err) => {
    if (err instanceof Killed) return;
    writeFileSync(2, String(err?.stack ?? err));
    process.exit(4);
  });

async function run(scenario, ...args) {
  const dir = mkdtempSync(join(tmpdir(), "behavior-"));
  const rig = new Rig(code, dir, root);
  let failure = null;
  try {
    await scenarios[scenario](rig, ...args);
    await rig.finish();
  } catch (err) {
    failure = String(err?.stack ?? err);
  }
  rig.close();
  rmSync(dir, { recursive: true, force: true });
  const { calls, requests, api, trace } = record;
  // The steps come first: ids are numbered as they appear (ids.mjs).
  const text = JSON.stringify({ failure, trace, api, facts: rig.facts, calls, requests, tables: rig.tables });
  return { failure, facts: rig.facts, text: text.replaceAll(dir, "<data>").replaceAll(root, "<root>") };
}
// Nothing left to do, and the scenario is not over: it waits for something that needs the clock to move.
process.on("beforeExit", () => {
  writeFileSync(2, `${job} stalled: it awaits something that only \`when\` can move on\n`);
  process.exit(3);
});
const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

const [scenario, points] = job.split(":");
if (!points?.includes("-")) {
  writeFileSync(out, (await run(scenario, ...(points ? [Number(points)] : []))).text);
} else {
  const [from, to] = points.split("-").map(Number);
  const deaths = {};
  for (let n = from; n <= to; n++) {
    reset(world);
    const { failure, facts, text } = await run(scenario, n);
    deaths[n] = { failure, died: facts.died ?? null, exact: digest(text), renumbered: digest(renumber(text)) };
    if (facts.died === false) break;
  }
  writeFileSync(out, JSON.stringify({ deaths }));
}
process.exit(0);
