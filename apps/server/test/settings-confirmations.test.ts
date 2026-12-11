import { describe, expect, it } from "vitest";
import { CHAINS } from "@diversify/shared";
import { openDb } from "../src/db/db.ts";
import { Store } from "../src/db/store.ts";

const store = () => new Store(openDb(":memory:"));

describe("default confirmations", () => {
  it("Ethereum and BNB Chain wait deeper than a short reorg", () => {
    expect(CHAINS.ethereum.defaultConfirmations).toBe(12);
    expect(CHAINS.bsc.defaultConfirmations).toBe(15);
    expect(store().getSettings().confirmations).toMatchObject({ ethereum: 12, bsc: 15 });
  });

  it("settings saved while they held the old defaults follow the new defaults", () => {
    const s = store();
    s.setKv("settings", { confirmations: { ethereum: 3, bsc: 5, sepolia: 2, solana: 1 } });
    expect(s.getSettings().confirmations).toMatchObject({ ethereum: 12, bsc: 15, sepolia: 2, solana: 1 });
  });

  it("a value the owner chose is kept, deeper or shallower than the old default", () => {
    const s = store();
    s.setKv("settings", { confirmations: { ethereum: 20, bsc: 1 } });
    expect(s.getSettings().confirmations).toMatchObject({ ethereum: 20, bsc: 1 });
  });

  it("saving other settings over old defaults writes the new defaults, not the old ones", () => {
    const s = store();
    s.setKv("settings", { confirmations: { ethereum: 3, bsc: 5 } });
    s.updateSettings({ maxDepositAgeSec: 60 });
    expect(s.getKv<{ confirmations: Record<string, number> }>("settings")!.confirmations).toMatchObject({ ethereum: 12, bsc: 15 });
    expect(s.getSettings().maxDepositAgeSec).toBe(60);
  });
});
