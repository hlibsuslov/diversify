#!/usr/bin/env node
/**
 * Times what Home and the portfolio ask of a running server (serve.mjs), one request at a time:
 *
 *   node scripts/data-speed/measure.mjs [http://127.0.0.1:8941] [--runs=7]
 *
 * Median and slowest of the runs after one that warms up, ms; the answer's size as JSON and as sent (gzip), KB.
 */
import { get } from "node:http";

const base = process.argv[2]?.startsWith("http") ? process.argv[2] : "http://127.0.0.1:8941";
const runs = Number(process.argv.find((a) => a.startsWith("--runs="))?.slice(7) ?? 7);
const PATHS = [
  "/api/auth/session",
  "/api/vault",
  "/api/settings",
  "/api/overview",
  "/api/wallets",
  "/api/strategies",
  "/api/baskets",
  "/api/deposits?limit=500&offset=0",
  "/api/executions?limit=30&offset=0",
  "/api/analytics?range=all&includePaper=true",
  "/api/analytics?range=90d&includePaper=true",
  "/api/analytics?range=30d&includePaper=true",
  "/api/portfolio",
  "/api/diagnostics/books",
  "/api/activity/feed?type=all&limit=30&offset=0",
];
const ask = (path, headers) =>
  new Promise((resolve, reject) => {
    const from = performance.now();
    get(base + path, { headers }, (res) => {
      let bytes = 0;
      res.on("data", (c) => (bytes += c.length));
      res.on("end", () => resolve({ ms: performance.now() - from, bytes, status: res.statusCode }));
    }).on("error", reject);
  });
const rows = [];
for (const path of PATHS) {
  const plain = await ask(path, {});
  const times = [];
  let sent = 0;
  for (let i = 0; i < runs; i++) {
    const r = await ask(path, { "accept-encoding": "gzip" });
    times.push(r.ms);
    sent = r.bytes;
  }
  times.sort((a, b) => a - b);
  rows.push({
    path,
    status: plain.status,
    median: +times[Math.floor(runs / 2)].toFixed(1),
    max: +times.at(-1).toFixed(1),
    json: +(plain.bytes / 1024).toFixed(1),
    sent: +(sent / 1024).toFixed(1),
  });
}
console.table(rows);
