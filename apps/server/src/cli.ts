import { loadConfig, type Config } from "./config.ts";
import { replanStrategy } from "./engine/replan.ts";
import { DataDirError, dataDirState, dbPath, migrateDataFiles } from "./db/data-files.ts";
import { needsUpdate, openDb } from "./db/db.ts";
import { acquireInstanceLock, InstanceLockedError } from "./db/lock.ts";
import { Store } from "./db/store.ts";
import { FormerEnvError, REPAIR_CONFIRMATION } from "@diversify/shared";
import { reconcile, repairOrphans } from "./engine/reconcile.ts";

/** Maintenance commands that need direct access to the data directory. */
const [command, ...args] = process.argv.slice(2);
let config: Config;
try {
  config = loadConfig();
} catch (err) {
  if (!(err instanceof FormerEnvError)) throw err;
  console.error(err.message);
  process.exit(1);
}

// The commands work next to a running engine, so they take no lock, except for the one-time rename of a database from
// before 0.3 and for an update of the database: those need the instance lock, exactly as at the engine's start.
if (["legacy", "both"].includes(dataDirState(config.dataDir)) || needsUpdate(dbPath(config.dataDir))) {
  try {
    const release = acquireInstanceLock(config.dataDir);
    try {
      const migrated = migrateDataFiles(config.dataDir);
      if (migrated) console.log(migrated);
      openDb(dbPath(config.dataDir)).close();
    } finally {
      release();
    }
  } catch (err) {
    if (!(err instanceof DataDirError || err instanceof InstanceLockedError)) throw err;
    console.error(err.message);
    process.exit(1);
  }
}
let store: Store;
try {
  store = new Store(openDb(dbPath(config.dataDir)));
} catch (err) {
  if (!(err instanceof DataDirError)) throw err;
  console.error(err.message);
  process.exit(1);
}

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
  case "backup": {
    // A consistent copy of the live database (VACUUM INTO reads one snapshot), safe while the engine runs. Take one before an upgrade.
    const target = args[0];
    if (!target) {
      console.error("Usage: pnpm cli backup <file>");
      process.exitCode = 1;
      break;
    }
    store.db.prepare("VACUUM INTO ?").run(target);
    console.log(`Database copied to ${target}`);
    break;
  }
  case "reconcile": {
    // Read-only: every pot's books and the repair a dry run proposes. Nothing changes.
    const report = await reconcile(store);
    console.log(JSON.stringify({ report, plan: repairOrphans(store, null, { dryRun: true }) }, null, 2));
    break;
  }
  case "reconcile-repair": {
    // Returns orphaned money to the pots: only the buys named (from the dry run), only with the confirmation phrase.
    const confirm = args.at(-1);
    const ids = args.slice(0, -1);
    if (confirm !== REPAIR_CONFIRMATION || ids.length === 0) {
      console.error(`Usage: pnpm cli reconcile-repair <executionId>... "${REPAIR_CONFIRMATION}"   (run "pnpm cli reconcile" first)`);
      process.exitCode = 1;
      break;
    }
    console.log(JSON.stringify(repairOrphans(store, null, { dryRun: false, only: ids }), null, 2));
    break;
  }
  case "replan": {
    // Plans of an earlier configuration (unsigned buys, money kept for a token): listed by default; retired only with --apply.
    // Signed or sent buys are never touched. Each applied change is journaled in settings (replan:<strategyId>:<time>).
    const apply = args.includes("--apply");
    const ids = args.filter((a) => a !== "--apply");
    const strategies = ids.length ? ids.map((id) => store.getStrategy(id)).filter((s) => s !== null) : store.listStrategies();
    if (ids.length && strategies.length !== ids.length) {
      console.error("Unknown strategy id. Usage: pnpm cli replan [strategyId...] [--apply]");
      process.exitCode = 1;
      break;
    }
    console.log(
      JSON.stringify(
        strategies.map((s) => replanStrategy(store, s, { dryRun: !apply })),
        null,
        2,
      ),
    );
    break;
  }
  default:
    console.log(
      "Usage: pnpm cli <reset-owner | kill | paper | status | backup <file> | reconcile | reconcile-repair <ids...> <phrase> | replan [ids...] [--apply]>",
    );
    process.exitCode = command ? 1 : 0;
}
store.db.close();
