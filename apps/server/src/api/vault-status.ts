import type { VaultStatus } from "@diversify/shared";
import type { App } from "../app.ts";

export function vaultStatus(app: App): VaultStatus {
  const wallets = app.store.listWallets();
  return {
    initialized: app.vault.initialized,
    unlocked: app.vault.unlocked,
    autoUnlock: app.autoUnlocked,
    hasSeed: app.vault.hasSeed,
    seedBackedUp: app.vault.seedBackedUp,
    derivedWallets: wallets.filter((w) => w.keySource === "seed").length,
    importedWallets: wallets.filter((w) => w.keySource === "standalone").length,
  };
}
