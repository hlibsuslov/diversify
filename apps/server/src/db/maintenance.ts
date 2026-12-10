import type { Config } from "../config.ts";
import type { Store } from "./store.ts";

/**
 * Upkeep of the local database, at start-up and hourly: trims the event log to the retention settings.
 * Returns how many events were removed.
 */
export function runMaintenance(store: Store, config: Pick<Config, "eventMaxRows" | "eventRetentionDays">): number {
  return store.pruneEvents(config.eventMaxRows, config.eventRetentionDays);
}
