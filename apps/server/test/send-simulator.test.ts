import "./cheap-kdf.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NATIVE, type SendGroup, type SendGroupEstimate, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp } from "../src/app.ts";
import { registerMockToken } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";

/** What someone working on the panel sees of a send: the simulator with DIVERSIFY_SIMULATOR_CONFIRM_MS, in real time. */
it("a send of twenty assets and the coin on the slow simulator goes in shared transactions, and can be watched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "diversify-send-simulator-"));
  const app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", DIVERSIFY_SIMULATOR_CONFIRM_MS: "400" }));
  const server = await buildServer(app);
  try {
    const call = async <T>(method: "GET" | "POST", url: string, payload?: object) => {
      const res = await server.inject({ method, url, ...(payload ? { payload } : {}) });
      expect(res.statusCode, res.body).toBeLessThan(300);
      return res.json() as T;
    };
    const password = "correct horse battery staple";
    const to = "0x1111111111111111111111111111111111111111";
    await call("POST", "/api/vault/init", { password });
    const wallet = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" });
    await call("POST", "/api/address-book", { chain: "mock", address: to, label: "Cold", password });
    app.store.updateSettings({ tradingMode: "live" });
    const tokens = Array.from({ length: 20 }, (_, i) => `0x${(0xf000 + i).toString(16).padStart(40, "0")}`);
    for (const [i, address] of tokens.entries()) {
      registerMockToken({ address, symbol: `T${i}`, name: `Token ${i}`, decimals: 6, priceUsd: 1 });
      app.chains.mock.injectDeposit(wallet.address, address, 5_000_000n);
    }
    app.chains.mock.injectDeposit(wallet.address, NATIVE, 10n ** 18n);
    app.executor.start();

    const send = { walletId: wallet.id, to, items: [...tokens, NATIVE].map((asset) => ({ asset, amount: "max" })) };
    const before = await call<SendGroupEstimate>("POST", "/api/withdraw/group/estimate", send);
    expect(before).toMatchObject({ transactions: 5 });
    await call("POST", "/api/withdraw/group", { ...send, confirm: true, groupId: "simulated-1" });
    const seen = new Set<string>();
    let g: SendGroup;
    do {
      g = await call<SendGroup>("GET", "/api/withdraw/group/simulated-1");
      for (const i of g.items) seen.add(i.state);
      await new Promise((r) => setTimeout(r, 25));
    } while (g.state === "sending");
    expect(g).toMatchObject({ state: "done", counts: { confirmed: 21 } });
    expect(g.transactions).toHaveLength(5);
    expect([...seen]).toEqual(expect.arrayContaining(["waiting", "sent", "confirmed"]));
    expect(await app.chains.mock.getBalance(wallet.address, NATIVE)).toBe(0n);
  } finally {
    await server.close();
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
