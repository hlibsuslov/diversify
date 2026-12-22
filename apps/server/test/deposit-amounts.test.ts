import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Deposit, StreamEvent } from "@diversify/shared";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";

const [mUSD] = MOCK_TOKENS.map((t) => t.address) as [string];
const WALLET = "0x2222222222222222222222222222222222222222";
const UNKNOWN = "0x00000000000000000000000000000000000000ab";

let dir: string;
let app: App;
let seen: StreamEvent[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-deposit-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  app.store.insertWallet({
    id: "w-deposits",
    chain: "mock",
    address: WALLET,
    label: "Deposits",
    keySource: "watch",
    secret: null,
    derivationPath: null,
    role: "deposit",
  });
  seen = [];
  app.bus.subscribe((e) => seen.push(e));
  await app.monitor.tick("mock"); // the first scan only sets where deposits count from
});
afterEach(() => {
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function arrive(asset: string, amount: bigint): Promise<{ deposit: Deposit; message: string }> {
  app.chains.mock.injectDeposit(WALLET, asset, amount);
  await app.monitor.tick("mock");
  const deposit = seen.flatMap((e) => (e.type === "deposit" ? [e.deposit] : [])).at(-1)!;
  const message = seen.flatMap((e) => (e.type === "event" && e.event.type === "deposit" ? [e.event.message] : [])).at(-1)!;
  return { deposit, message };
}

describe("what the stream says about a deposit's amount", () => {
  it("carries the coin's symbol and decimals, so nobody has to print base units", async () => {
    const { deposit, message } = await arrive(mUSD, 5_000_000n);
    expect(deposit.symbol).toBe(MOCK_TOKENS[0]!.symbol);
    expect(deposit.decimals).toBe(MOCK_TOKENS[0]!.decimals);
    expect(message).not.toContain("5000000");
  });

  it("never writes raw base units for a token it cannot read", async () => {
    const { deposit, message } = await arrive(UNKNOWN, 5_000_000_000_000_000_000n);
    expect(deposit.decimals).toBeNull();
    expect(message).not.toContain("5000000000000000000");
    expect(message).toContain("unknown token");
  });
});
