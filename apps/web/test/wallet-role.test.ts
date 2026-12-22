import type { Strategy, Wallet } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { walletRole } from "../src/features/wallets/wallet-role.ts";

const wallet = (over: Partial<Wallet> = {}): Wallet => ({
  id: "w1",
  chain: "ethereum",
  address: "0x0000000000000000000000000000000000000001",
  label: "Main",
  role: "deposit",
  hasKey: true,
  keySource: "seed",
  vault: null,
  derivationPath: "m/44'/60'/0'/0/1",
  enabled: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  ...over,
});
const strategy = (id: string) => ({ id, walletId: "w1" }) as Strategy;

describe("walletRole", () => {
  it("the owner's primary wallet is Primary, whatever else it is", () => {
    expect(walletRole({ wallet: wallet(), strategies: [strategy("a")], archived: [], isPrimary: true })).toBe("primary");
  });

  it("a wallet with a strategy in use is a strategy wallet", () => {
    expect(walletRole({ wallet: wallet(), strategies: [strategy("a")], archived: [strategy("b")], isPrimary: false })).toBe("strategy");
  });

  it("a wallet whose strategies are all archived is Archived, not unassigned", () => {
    expect(walletRole({ wallet: wallet(), strategies: [], archived: [strategy("b")], isPrimary: false })).toBe("archived");
  });

  it("a wallet of the pool is Free though closed strategies used it, and Shared when several strategies have it", () => {
    const use = (state: "free" | "shared") => ({ use: { state, strategies: [], before: [] } });
    expect(walletRole({ wallet: wallet(use("free")), strategies: [], archived: [strategy("b")], isPrimary: false })).toBe("free");
    expect(walletRole({ wallet: wallet(use("shared")), strategies: [strategy("a"), strategy("b")], archived: [], isPrimary: false })).toBe("shared");
  });

  it("a wallet nothing ever used is unassigned", () => {
    expect(walletRole({ wallet: wallet(), strategies: [], archived: [], isPrimary: false })).toBe("unassigned");
  });

  it("vault and contract wallets are Vault; a wallet without a key is watch-only first", () => {
    expect(walletRole({ wallet: wallet({ role: "vault" }), strategies: [], archived: [], isPrimary: false })).toBe("vault");
    expect(walletRole({ wallet: wallet({ keySource: "contract" }), strategies: [], archived: [], isPrimary: false })).toBe("vault");
    expect(walletRole({ wallet: wallet({ role: "vault", keySource: "watch", hasKey: false }), strategies: [], archived: [], isPrimary: false })).toBe("watch");
  });
});
