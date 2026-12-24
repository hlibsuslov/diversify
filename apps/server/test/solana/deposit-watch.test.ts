import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Wallet } from "@diversify/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { DepositWatch } from "../../src/engine/deposit-watch.ts";
import { pda } from "./direct-world.ts";
import { addr, driver, mockNetwork, parsedTx, RPC_URL, RpcError, sig, sigInfo, TOKEN_PROGRAM, USDC } from "./helpers.ts";

/** An idle wallet on a fake node that makes a block every 400 ms, scanned by the real driver and monitor on a simulated clock. */

const SENDER = addr(2);
const MINUTE = 60_000;
const slotNow = () => 1_000 + Math.floor((Date.now() % 1e9) / 400);

interface World {
  app: App;
  watch: DepositWatch;
  requests: { method: string; at: number }[];
  /** The deposit lands: on the wallet's USDC account, which it creates. */
  pay(): void;
  /** Blocks the node answers behind the newest one it named, alternating (a URL with several nodes behind it). */
  lag: { slots: number };
  refuse: { on: boolean };
  deposits(): number;
  end(): Promise<void>;
}
let world: World | undefined;

async function start(withWatch: boolean, tokenAccounts = 3): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), "diversify-look-"));
  const app = await createApp(
    loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "solana", DIVERSIFY_AUTH: "none", DIVERSIFY_RPC_SOLANA: RPC_URL, DIVERSIFY_LOG_LEVEL: "error" }),
  );
  const server = await buildServer(app);
  await server.inject({ method: "POST", url: "/api/vault/init", payload: { password: "correct horse battery staple" } });
  const wallet = (await server.inject({ method: "POST", url: "/api/wallets", payload: { mode: "generate", chain: "solana", label: "W" } })).json() as Wallet;
  const usdcAccount = await pda(wallet.address, USDC);
  vi.spyOn(app.prices, "valueUsd").mockResolvedValue(5);

  const requests: World["requests"] = [];
  const lag = { slots: 0 };
  const refuse = { on: false };
  let paidIn = Infinity;
  let turn = 0;
  const others = Array.from({ length: tokenAccounts }, (_, i) => addr(150 + i));
  const node = () => slotNow() - (lag.slots > 0 && turn++ % 2 === 1 ? lag.slots : 0);
  const answer = (method: string, config: unknown, f: (slot: number) => unknown) => {
    requests.push({ method, at: Date.now() });
    if (refuse.on) return new RpcError(-32005, "Too many requests");
    const slot = node();
    const min = (config as { minContextSlot?: number } | undefined)?.minContextSlot ?? 0;
    return min > slot ? new RpcError(-32016, "Minimum context slot has not been reached", { contextSlot: slot }) : f(slot);
  };
  const account = (pubkey: string) => ({
    pubkey,
    account: { data: ["", "base64"], executable: false, lamports: 1, owner: TOKEN_PROGRAM, rentEpoch: 0, space: 165 },
  });
  mockNetwork({
    rpc: {
      getSlot: ([c]) => answer("getSlot", c, (slot) => slot),
      getTokenAccountsByOwner: ([, filter, c]) =>
        answer("getTokenAccountsByOwner", c, (slot) => ({
          context: { slot },
          value: (filter as { programId: string }).programId === TOKEN_PROGRAM ? [...others, ...(slot >= paidIn ? [usdcAccount] : [])].map(account) : [],
        })),
      getSignaturesForAddress: ([a, c]) =>
        answer("getSignaturesForAddress", c, (slot) => (a === usdcAccount && slot >= paidIn ? [sigInfo(sig(33), paidIn)] : [])),
      getMultipleAccounts: ([list, c]) =>
        answer("getMultipleAccounts", c, (slot) => ({
          context: { slot },
          value: (list as string[]).map((a) =>
            a === usdcAccount && slot < paidIn
              ? null
              : { data: ["QEtMAAAAAAA=", "base64"], executable: false, lamports: 5, owner: TOKEN_PROGRAM, rentEpoch: 0, space: 165 },
          ),
        })),
      getTransaction: () =>
        answer("getTransaction", undefined, () =>
          parsedTx({
            slot: paidIn,
            blockTime: Math.floor(Date.now() / 1000),
            signers: [SENDER],
            others: [addr(3), usdcAccount, TOKEN_PROGRAM],
            pre: [1e9, 2039280, 0, 1],
            post: [1e9 - 5000, 2039280, 2039280, 1],
            preTokens: [{ accountIndex: 1, mint: USDC, owner: SENDER, amount: 5_000_000 }],
            postTokens: [
              { accountIndex: 1, mint: USDC, owner: SENDER, amount: 0 },
              { accountIndex: 2, mint: USDC, owner: wallet.address, amount: 5_000_000 },
            ],
          }),
        ),
    },
  });
  // The same run every time: where in a block it starts and how long a retry waits decide which of the nodes answers.
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.useFakeTimers({ now: Math.ceil(Date.now() / MINUTE) * MINUTE, toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const watch = new DepositWatch({ store: app.store, chains: app.chains, monitor: app.monitor });
  app.monitor.start();
  if (withWatch) watch.start();
  await vi.advanceTimersByTimeAsync(5 * MINUTE); // past the fast rate a start begins with
  requests.length = 0;
  return {
    app,
    watch,
    requests,
    lag,
    refuse,
    pay: () => {
      paidIn = slotNow();
    },
    deposits: () => app.store.listDeposits({ limit: 10, offset: 0 }).items.filter((d) => d.status === "confirmed").length,
    end: async () => {
      watch.stop();
      app.monitor.stop();
      vi.useRealTimers();
      await server.close();
      app.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
const note = (line: string) => process.env.SPEED_OUT && appendFileSync(process.env.SPEED_OUT, `${line}\n`);
async function untilFound(w: World): Promise<number> {
  const from = Date.now();
  while (w.deposits() === 0 && Date.now() - from < MINUTE) {
    await vi.advanceTimersByTimeAsync(100);
    // Answers come by real turns of the event loop, the clock doesn't wait for them.
    for (let turn = 0; turn < 3; turn++) await new Promise((done) => setImmediate(done));
  }
  return Date.now() - from;
}

afterEach(async () => {
  await world?.end();
  world = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("nodes that have not reached the block a scan asks for", () => {
  it("are the trouble of the one wallet they can't answer for, not of the chain", async () => {
    const dir = mkdtempSync(join(tmpdir(), "diversify-behind-"));
    const app = await createApp(
      loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "solana", DIVERSIFY_AUTH: "none", DIVERSIFY_RPC_SOLANA: RPC_URL, DIVERSIFY_LOG_LEVEL: "error" }),
    );
    try {
      const [late, fine] = [addr(40), addr(41)];
      for (const [id, address] of [
        ["late", late],
        ["fine", fine],
      ] as const)
        app.store.insertWallet({ id, chain: "solana", address, label: id, role: "deposit", secret: new Uint8Array(1) });
      let slot = 1_000;
      let behind = false;
      mockNetwork({
        rpc: {
          getSlot: () => slot,
          getTokenAccountsByOwner: ([owner]) =>
            behind && owner === late
              ? new RpcError(-32016, "Minimum context slot has not been reached", { contextSlot: slot - 1 })
              : { context: { slot }, value: [] },
          getSignaturesForAddress: () => [],
        },
      });
      await app.monitor.tick("solana");
      behind = true;
      slot += 100;
      await app.monitor.tick("solana");
      expect(app.monitor.scanHealth()).toMatchObject([{ walletId: "late", error: expect.any(String) }]);
      expect(app.monitor.syncStatus().find((c) => c.chain === "solana")!.error).toBeNull();
      expect(app.store.listEvents({ type: "monitor.rpc", limit: 10 })).toEqual([]);
      behind = false;
      await app.monitor.tick("solana");
      expect(app.monitor.scanHealth()).toMatchObject([{ error: null }]);
    } finally {
      app.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("don't break the chain when no node has the block a look saw: the height is taken without it", async () => {
    let slot = 1_000;
    let amount = 1;
    mockNetwork({
      rpc: {
        getMultipleAccounts: ([list]) => ({
          context: { slot: 1_010 },
          value: (list as string[]).map(() => ({
            data: ["AAAAAAAAAAA=", "base64"],
            executable: false,
            lamports: amount,
            owner: TOKEN_PROGRAM,
            rentEpoch: 0,
            space: 165,
          })),
        }),
        getSlot: ([c]) =>
          Number((c as { minContextSlot?: number }).minContextSlot ?? 0) > slot
            ? new RpcError(-32016, "Minimum context slot has not been reached", { contextSlot: slot })
            : slot,
      },
    });
    const d = driver();
    expect(await d.depositsTouched([addr(40)])).toBe(false);
    amount = 2;
    expect(await d.depositsTouched([addr(40)])).toBe(true);
    expect(await d.getSafeHeight()).toBe(1_000n);
    slot = 1_020;
    expect(await d.getSafeHeight()).toBe(1_020n);
  });
});

describe("the look that starts a deposit scan sooner", () => {
  for (const withWatch of [false, true])
    it(`costs an idle wallet one request every 2 s and finds a first USDC deposit in seconds (${withWatch ? "with it" : "without"})`, async () => {
      world = await start(withWatch);
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      const perMinute = world.requests.length / 10;
      const looks = world.requests.filter((r) => r.method === "getMultipleAccounts").length / 10;
      // The worst moment for the timer: right after a scan.
      world.requests.length = 0;
      while (!world.requests.some((r) => r.method === "getSignaturesForAddress")) await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(1_500);
      world.pay();
      const took = await untilFound(world);
      note(`${withWatch ? "with" : "without"} the look: ${perMinute} requests a minute idle (${looks} looks), a deposit found after ${took / 1000} s`);
      expect(looks).toBeLessThanOrEqual(withWatch ? 30 : 0);
      if (withWatch) expect(took).toBeLessThanOrEqual(5_000);
      expect(world.deposits()).toBe(1);
    });

  it("finds it as soon behind a URL whose nodes are not at the same block, and takes an old answer for no change", async () => {
    world = await start(true);
    world.lag.slots = 3;
    const boost = vi.spyOn(world.app.monitor, "boost");
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(boost).not.toHaveBeenCalled();
    world.pay();
    expect(await untilFound(world)).toBeLessThanOrEqual(8_000);
  });

  it("leaves a node that is rate limiting alone, and the scan's timer still finds the deposit", async () => {
    world = await start(true);
    world.refuse.on = true;
    await vi.advanceTimersByTimeAsync(MINUTE);
    world.refuse.on = false;
    world.requests.length = 0;
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(world.requests.filter((r) => r.method === "getMultipleAccounts")).toHaveLength(0);
    world.pay();
    expect(await untilFound(world)).toBeLessThanOrEqual(25_000);
  });

  it("starts at most one scan per 5 s for a wallet that is sent dust all the time", async () => {
    world = await start(true);
    vi.spyOn(world.app.chains.get("solana"), "depositsTouched").mockResolvedValue(true);
    const scans = vi.spyOn(world.app.monitor, "boost");
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(scans.mock.calls.length).toBeLessThanOrEqual(13);
  });
});
