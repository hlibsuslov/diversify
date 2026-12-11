import { loadConfig } from "./config.ts";
import { DataDirError, dataDirState, dbPath, migrateDataFiles } from "./db/data-files.ts";
import { openDb } from "./db/db.ts";
import { acquireInstanceLock, InstanceLockedError } from "./db/lock.ts";
import { Store } from "./db/store.ts";

/** Maintenance commands that need direct access to the data directory. */
const [command] = process.argv.slice(2);
const config = loadConfig();
if (config.deprecatedEnv.length > 0) console.warn(config.deprecatedEnv.join("\n"));

// The commands work next to a running engine, so they take no lock, except for the one-time rename of a database from
// before 0.3: that needs both instance locks, exactly as at the engine's start.
if (["legacy", "both"].includes(dataDirState(config.dataDir))) {
  try {
    const release = acquireInstanceLock(config.dataDir);
    try {
      const migrated = migrateDataFiles(config.dataDir);
      if (migrated) console.log(migrated);
    } finally {
      release();
    }
  } catch (err) {
    if (!(err instanceof DataDirError || err instanceof InstanceLockedError)) throw err;
    console.error(err.message);
    process.exit(1);
  }
}
const store = new Store(openDb(dbPath(config.dataDir)));

switch (command) {
  case "reset-owner":
    store.setKv("admins", []);
    store.db.exec("DELETE FROM sessions");
    console.log("Owner wallets cleared. Restart the server: it prints a new setup code for the next sign-in.");
    break;
  case "kill":
    store.updateSettings({ killSwitch: true });
    console.log("Emergency stop is ON (takes effect within seconds if the server is running).");
    break;
  case "paper":
    store.updateSettings({ tradingMode: "paper" });
    console.log("Trading mode set to PAPER.");
    break;
  case "status": {
    const s = store.getSettings();
    console.log(
      JSON.stringify(
        { tradingMode: s.tradingMode, killSwitch: s.killSwitch, wallets: store.listWallets().length, strategies: store.listStrategies().length },
        null,
        2,
      ),
    );
    break;
  }
  default:
    console.log("Usage: pnpm cli <reset-owner | kill | paper | status>");
    process.exitCode = command ? 1 : 0;
}
store.db.close();
