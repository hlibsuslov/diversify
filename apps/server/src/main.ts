import { EnvConflictError } from "@diversify/shared";
import { setupNotice } from "./api/auth.ts";
import { createApp } from "./app.ts";
import { buildServer } from "./api/http.ts";
import { loadConfig, type Config } from "./config.ts";
import { DataDirError, dataDirState, emptyDataDirWarning, migrateDataFiles } from "./db/data-files.ts";
import { acquireInstanceLock, InstanceLockedError } from "./db/lock.ts";
import { onUnhandledRejection } from "./engine/loop.ts";
import { IDLE_SETTLE_MS } from "./engine/readiness.ts";

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  if (!(err instanceof EnvConflictError)) throw err;
  console.error(err.message);
  process.exit(1);
}
if (config.deprecatedEnv.length > 0) console.warn(config.deprecatedEnv.join("\n"));

let releaseLock: () => void;
try {
  releaseLock = acquireInstanceLock(config.dataDir);
} catch (err) {
  if (!(err instanceof InstanceLockedError)) throw err;
  console.error(err.message);
  process.exit(1);
}
process.on("exit", releaseLock);
// With both locks held no engine has the database open: a data directory from before the rename can be migrated now.
try {
  if (dataDirState(config.dataDir) === "empty") console.warn(emptyDataDirWarning(config.dataDir));
  const migrated = migrateDataFiles(config.dataDir);
  if (migrated) console.log(migrated);
} catch (err) {
  if (!(err instanceof DataDirError)) throw err;
  console.error(err.message);
  process.exit(1);
}
const app = await createApp(config).catch((err: unknown) => {
  if (!(err instanceof DataDirError)) throw err;
  console.error(err.message);
  process.exit(1);
});
const server = await buildServer(app);

await app.start();
process.on("unhandledRejection", onUnhandledRejection(app.bus));
await server.listen({ host: config.host, port: config.port });

const line = "─".repeat(64);
console.log(`\n${line}\n diversify is running at http://${config.host === "0.0.0.0" ? "localhost" : config.host}:${config.port}`);
console.log(` Trading mode: ${app.store.getSettings().tradingMode.toUpperCase()}   Live trading allowed by env: ${config.allowLive ? "YES" : "no"}`);
console.log(` Vault: ${app.vault.initialized ? (app.vault.unlocked ? "unlocked" : "locked") : "not created yet"}   Chains: ${config.chains.join(", ")}`);
if (config.mode === "on_demand") {
  console.log(
    ` Mode: on demand — readiness at /api/ready${config.exitWhenIdleSec > 0 ? `, exits once idle for ${Math.max(config.exitWhenIdleSec, IDLE_SETTLE_MS / 1000)} s` : ""}`,
  );
}
const code = app.auth.issueSetupCode();
if (code) for (const text of setupNotice(code)) console.log(text);
if (config.authMode === "none") console.log(" WARNING: DIVERSIFY_AUTH=none — anyone with access to this port is an admin");
console.log(`${line}\n`);

let closing = false;
/**
 * Stops loops first and lets scans and trade steps in progress finish (a signed transaction is stored before it is sent,
 * so even a hard stop loses nothing), then closes the HTTP server and the database.
 */
async function shutdown(reason: string): Promise<void> {
  if (closing) return;
  closing = true;
  console.log(`${reason}, shutting down…`);
  const hardStop = setTimeout(
    () => {
      console.error("Shutdown took too long, exiting");
      process.exit(1);
    },
    (config.shutdownGraceSec + 10) * 1000,
  );
  hardStop.unref();
  await app.drain();
  const closed = server.close();
  // Open event streams (SSE) never end by themselves and would keep close() waiting.
  server.server.closeAllConnections();
  await closed;
  app.stop();
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void shutdown(`${signal} received`));

if (config.exitWhenIdleSec > 0) {
  setInterval(() => {
    const r = app.readiness.report();
    if (r.idle && r.idleForSec >= config.exitWhenIdleSec) void shutdown(`Nothing left to do for ${r.idleForSec} s`);
  }, 2000).unref();
}
