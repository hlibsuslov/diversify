import { afterEach, describe, expect, it, vi } from "vitest";
import { type BridgePlan, NATIVE, type SendGroup, type SendGroupEstimate, type StreamEvent, type Wallet, type WalletResiduals } from "@diversify/shared";
import { getBridgeOp, insertBridgeOp, transitionBridgeOp } from "../src/db/bridge-store.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";
import type { BridgeAdapter } from "../src/engine/bridge-cctp.ts";
import { convertResult, queueConvert } from "../src/engine/convert.ts";
import { keySendLimit } from "../src/engine/key-sends.ts";
import { groupRows, sendGroupView } from "../src/engine/send-group.ts";
import { isOwnersSend } from "../src/engine/wallet-work.ts";
import { queueWithdrawal, withdrawFeeRefundKey } from "../src/engine/withdrawals.ts";
import { approveData, BOUGHT, USDT } from "./evm/fake-venue.ts";
import { GROUP, HELD, sendWorld, type SendWorld, type WorldOptions } from "./send-world.ts";

/** A send of several assets when something goes wrong (ADR 0035): the whole engine with the real drivers against a chain that keeps balances. */

let w: SendWorld;
const world = async (o: WorldOptions) => (w = await sendWorld(o));
afterEach(async () => {
  await w.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(w.node.unpaid, "transactions a node was given that the wallet can't pay for").toBe(0);
});

const row = (g: SendGroup, i: number) => g.items.find((x) => x.asset === w.node.tokens[i])!;
const coin = (g: SendGroup) => g.items.find((x) => x.asset === NATIVE)!;
/** Transactions that ever moved this asset, whatever became of them. */
const moved = (asset: string) => w.node.sent.filter((t) => t.moves.some((m) => m.asset === asset));
/** Asks the API while the clock runs. */
const ask = async <T>(method: "GET" | "POST", url: string, body?: object) => {
  let over = false;
  const asked = w.inject<T>(method, url, body).finally(() => (over = true));
  await w.runUntil(() => over);
  return asked;
};
const estimate = async (items = [...w.node.tokens, NATIVE].map((asset) => ({ asset, amount: "max" }))) =>
  (await ask<SendGroupEstimate>("POST", "/api/withdraw/group/estimate", { walletId: w.wallet.id, to: w.node.recipient, items })).body;
/** A strategy on the wallet that does nothing by itself. */
const strategyOnIt = async () => {
  const { chain, id } = w.wallet;
  const { body: basket } = await ask<{ id: string }>("POST", "/api/baskets", { name: "B", chain, items: [{ token: w.node.tokens[0], weightBps: 10_000 }] });
  const { body: strategy } = await ask<{ id: string }>("POST", "/api/strategies", {
    name: "S",
    enabled: false,
    walletId: id,
    percentBps: 10_000,
    triggerAssets: [NATIVE],
    allocation: { mode: "basket", basketId: basket.id },
  });
  return strategy.id;
};
/** So much of the wallet's coin is credited to a strategy. */
const strategyCoin = async (amount: bigint) => {
  const strategyId = await strategyOnIt();
  w.app.store.addCredit({ strategyId, walletId: w.wallet.id, depositId: null, asset: NATIVE, amount: amount.toString() });
};
/** What the strategies of the wallet are owed in its coin. */
const creditedCoin = () => {
  const open = w.app.store.db.prepare("SELECT amount FROM credits WHERE batch_id IS NULL AND asset = ?").all(NATIVE) as { amount: string }[];
  return open.reduce((sum, c) => sum + BigInt(c.amount), 0n);
};
/** Everything that could go arrived, each asset in one transaction, nowhere but at the recipient. */
const allArrived = (g: SendGroup) => {
  expect(g.items.map((i) => i.error).filter(Boolean)).toEqual([]);
  expect(g.state).toBe("done");
  for (const token of w.node.tokens) {
    expect(moved(token)).toHaveLength(1);
    expect(w.node.received.get(token)).toBe(HELD);
  }
  expect(moved(NATIVE)).toHaveLength(1);
  expect(new Set(w.node.sent.flatMap((t) => t.moves.map((m) => m.to)))).toEqual(new Set([w.node.recipient]));
};

describe.each([
  ["as much as it did", 1n],
  ["three times as much once the send is queued", 3n],
] as const)("on an EVM chain, gas costs %s", (_gas, gasRises) => {
  const world = async (o: WorldOptions) => (w = await sendWorld({ ...o, gasRises }));

  it("consecutive nonces, the coin on the last one, and its max is what the fees of all of them leave", async () => {
    await world({ chain: "bsc", tokens: 5 });
    const before = await estimate();
    await w.send();
    const g = await w.finish();
    allArrived(g);
    expect(w.node.sent.map((t) => t.nonce)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(w.node.sent.at(-1)!.moves[0]!.asset).toBe(NATIVE);
    const shown = BigInt(before.items.at(-1)!.amount);
    if (gasRises === 1n) expect(BigInt(coin(g).amount)).toBe(shown);
    else expect(BigInt(coin(g).amount)).toBeLessThan(shown);
    expect(w.node.held.get(NATIVE)! >= 0n).toBe(true);
    expect(g.feePaid).toBe((10n ** 18n - BigInt(coin(g).amount) - w.node.held.get(NATIVE)!).toString());
  });

  it("a lost answer: the same bytes, once", async () => {
    await world({ chain: "bsc", tokens: 5, fate: (n) => (n === 0 || n === 2 ? "lost" : "ok") });
    await w.send();
    allArrived(await w.finish());
  });

  it("the node forgets one in the middle: its bytes are sent again, and what waits behind the gap lands after it", async () => {
    await world({ chain: "bsc", tokens: 5, fate: (n) => (n === 1 ? "dropped" : "ok") });
    await w.send();
    await w.runUntil(() => w.node.sent.length === 6);
    const g = await w.finish();
    allArrived(g);
    expect(w.node.sent.map((t) => t.nonce).sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("one fails on chain: only that one is failed, its tokens are still there, and it is not offered for another try", async () => {
    await world({ chain: "bsc", tokens: 4, fate: (_n, tx) => (tx.moves[0]!.asset === w.node.tokens[1] ? "reverted" : "ok") });
    await w.send();
    const g = await w.finish();
    expect(g).toMatchObject({ state: "partial", counts: { confirmed: 4, failed: 1 } });
    expect(row(g, 1)).toMatchObject({ state: "failed", canRetry: false, received: null, error: expect.stringContaining("On-chain failure") });
    expect(row(g, 1).hash).not.toBeNull();
    expect(w.node.held.get(w.node.tokens[1]!)).toBe(HELD);
    expect(moved(w.node.tokens[1]!)).toHaveLength(1);
  });

  it("a withdrawal queued before it and one after it never share a nonce with it", async () => {
    await world({ chain: "bsc", tokens: 6 });
    const [first, last, ...group] = w.node.tokens;
    const alone = (asset: string) =>
      queueWithdrawal(w.app.store, w.app.bus, w.app.store.getWallet(w.wallet.id)!, { asset, amount: HELD.toString(), to: w.node.recipient, mode: "live" });
    alone(first!);
    // A withdrawal by itself is signed only while the coin pays for its gas: at three times the price it needs some left.
    const coinAmount = gasRises === 1n ? "max" : (10n ** 18n / 2n).toString();
    await w.send({ items: [...group.map((asset) => ({ asset, amount: "max" })), { asset: NATIVE, amount: coinAmount }] });
    alone(last!);
    const rows = () => w.app.store.listExecutions({ limit: 100, offset: 0 }).items;
    await w.runUntil(() => rows().every((e) => ["confirmed", "failed"].includes(e.status)));
    expect(rows().map((e) => e.status)).toEqual(Array(7).fill("confirmed"));
    expect(w.node.sent.map((t) => t.nonce)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    for (const t of w.node.tokens) expect(moved(t)).toHaveLength(1);
  });

  it("live trading goes off after a signature: nothing is sent or signed until it is on again, and what was about to be signed can be retried", async () => {
    await world({ chain: "bsc", tokens: 4 });
    const driver = w.app.chains.get("bsc");
    const sign = driver.sign.bind(driver);
    let signed = 0;
    vi.spyOn(driver, "sign").mockImplementation(async (...a) => {
      const out = await sign(...a);
      if (++signed === 2) w.app.store.updateSettings({ tradingMode: "paper" });
      return out;
    });
    await w.send();
    await w.runUntil(() => false, 30_000);
    expect(signed).toBe(2);
    expect(w.node.sent).toHaveLength(1);
    w.app.store.updateSettings({ tradingMode: "live" });
    const g = await w.finish();
    // The one that was signed lands with the same bytes, and the coin, still queued, goes on. Two that met the switch at their signature failed.
    expect([0, 1, 2, 3].map((i) => row(g, i)).map((i) => [i.state, i.error, i.canRetry])).toEqual([
      ["confirmed", null, false],
      ["confirmed", null, false],
      ["failed", "Live trading is not enabled", true],
      ["failed", "Live trading is not enabled", true],
    ]);
    expect(coin(g).state).toBe("confirmed");
    expect(w.node.sent.map((t) => t.nonce)).toEqual([0, 1, 2]);
    for (const i of g.items) expect(moved(i.asset).length, i.asset).toBe(i.state === "confirmed" ? 1 : 0);
  });

  it("live trading goes off with five out and the lowest nonce forgotten: all of them land, and nothing new is signed", async () => {
    await world({ chain: "ethereum", tokens: 5, fate: (n) => (n === 0 ? "dropped" : "ok") });
    const driver = w.app.chains.get("ethereum");
    // The first asset of the send is slow to prepare: the lowest nonce is another one's.
    const simulate = driver.simulate.bind(driver);
    const slow = vi.spyOn(driver, "simulate").mockImplementation(async (...a) => {
      if (slow.mock.calls.length === 1) await new Promise((resolve) => setTimeout(resolve, 1_000));
      return simulate(...a);
    });
    const sign = vi.spyOn(driver, "sign");
    await w.send({ items: w.node.tokens.map((asset) => ({ asset, amount: "max" })) });
    await w.runUntil(() => w.node.sent.length === 5);
    w.app.store.updateSettings({ tradingMode: "paper" });
    const nonceOf = (asset: string) => w.node.sent.find((t) => t.moves[0]!.asset === asset)!.nonce;
    expect(nonceOf(w.node.tokens[0]!)).toBeGreaterThan(0);
    const g = await w.finish();
    expect(g).toMatchObject({ state: "done", counts: { confirmed: 5 } });
    expect(sign).toHaveBeenCalledTimes(5);
    expect(w.node.sent.map((t) => t.nonce)).toEqual([0, 1, 2, 3, 4]);
  });

  it("the recipient leaves the address book: nothing more is signed for it", async () => {
    await world({ chain: "ethereum", tokens: 4 });
    const driver = w.app.chains.get("ethereum");
    const sign = driver.sign.bind(driver);
    let signed = 0;
    vi.spyOn(driver, "sign").mockImplementation(async (...a) => {
      const out = await sign(...a);
      if (++signed === 2) w.app.store.setKv(BOOK_KEY, []);
      return out;
    });
    await w.send();
    const g = await w.finish();
    expect(signed).toBe(2);
    expect(w.node.sent).toHaveLength(1);
    expect(g).toMatchObject({ state: "partial", counts: { confirmed: 1, failed: 4 } });
  });
});

describe("on an EVM chain, gas costs three times as much by the time the vault is unlocked", () => {
  const PASSWORD = { password: "correct horse battery staple" };
  /** The send is accepted while nothing can sign it; `ask` queues it. */
  const lockedSend = async (queue: () => Promise<unknown>) => {
    await ask("POST", "/api/vault/lock");
    await queue();
    await w.runUntil(() => false, 5_000);
    expect(w.node.sent).toEqual([]);
    w.node.gasTimes = 3n;
    await ask("POST", "/api/vault/unlock", PASSWORD);
    return w.finish();
  };
  const allSettled = () => {
    expect(w.app.store.executionsByStatus(["signed", "submitted"])).toEqual([]);
    expect(w.node.held.get(NATIVE)! >= 0n).toBe(true);
  };

  it.each(["bsc", "ethereum"] as const)("all of the coin with the tokens: it waits for their fees and all of it goes, %s", async (chain) => {
    await world({ chain, tokens: 5 });
    const asked = (await estimate()).items.at(-1)!.amount;
    const g = await lockedSend(() => w.send());
    allArrived(g);
    allSettled();
    expect(BigInt(coin(g).amount)).toBeLessThan(BigInt(asked));
    expect(w.node.received.get(NATIVE)).toBe(BigInt(coin(g).amount));
  });

  it("the same coin asked for as a number, and by a single withdrawal of the group", async () => {
    await world({ chain: "bsc", tokens: 5 });
    const asked = (await estimate()).items.at(-1)!.amount;
    const items = [...w.node.tokens.map((asset) => ({ asset, amount: HELD.toString() })), { asset: NATIVE, amount: asked }];
    const g = await lockedSend(async () => {
      for (const i of items) {
        const { status } = await ask("POST", "/api/withdraw", { walletId: w.wallet.id, to: w.node.recipient, ...i, confirm: true, groupId: GROUP });
        expect(status).toBe(200);
      }
    });
    allArrived(g);
    allSettled();
    expect(BigInt(coin(g).amount)).toBeLessThan(BigInt(asked));
  });

  it("strategies' coin on the wallet pays none of it", async () => {
    await world({ chain: "bsc", tokens: 5 });
    const kept = 10n ** 18n / 2n;
    await strategyCoin(kept);
    const g = await lockedSend(() => w.send());
    allArrived(g);
    allSettled();
    expect(w.node.held.get(NATIVE)! >= kept).toBe(true);
  });

  it("the coin no longer reaches for every token: those it reaches for go, the others fail by name and can be retried", async () => {
    await world({ chain: "bsc", tokens: 5 });
    // What five transfers were asked to keep: 46,000 gas and a fifth, at 0.05 gwei, and 30% more.
    w.node.held.set(NATIVE, 5n * 3_588_000_000_000n);
    const items = w.node.tokens.map((asset) => ({ asset, amount: "max" }));
    const g = await lockedSend(() => w.send({ items }));
    allSettled();
    expect(g).toMatchObject({ state: "partial", counts: { confirmed: 2, failed: 3 } });
    for (const i of g.items.filter((x) => x.state === "failed")) {
      expect(i).toMatchObject({ hash: null, canRetry: true, error: expect.stringContaining("not enough for this transfer's network fee") });
      expect(moved(i.asset)).toEqual([]);
    }
  });
});

describe("on an EVM chain, gas costs three times as much by the time a transfer by itself is signed", () => {
  const PASSWORD = "correct horse battery staple";
  const token = () => w.node.tokens[0]!;
  /** What a transfer was asked to keep for its fee: 46,000 gas and a fifth, at 0.05 gwei, and 30% more. */
  const FEE = 3_588_000_000_000n;
  const single = async (asset = token(), amount = HELD.toString()) => {
    const body = { walletId: w.wallet.id, asset, amount, to: w.node.recipient, confirm: true };
    expect((await ask("POST", "/api/withdraw", body)).status).toBe(200);
  };
  const bySelf: [string, () => Promise<() => Promise<unknown>>][] = [
    ["a single withdrawal", async () => () => single()],
    [
      "what a key sends",
      async () => async () => {
        const db = w.app.store.db;
        db.prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES ('k', 'agent', 'full', 'x', ?)").run(new Date().toISOString());
        const asked = { asset: token(), amount: HELD.toString(), to: w.node.recipient, mode: "live" } as const;
        queueWithdrawal(w.app.store, w.app.bus, w.app.store.getWallet(w.wallet.id)!, { ...asked, keySend: { keyId: "k", request: "r", usd: 5 } });
      },
    ],
    [
      "an approved transfer between the owner's wallets",
      async () => {
        const { body: to } = await ask<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "bsc", label: "Savings" });
        const assets = [{ asset: token(), amount: HELD.toString() }];
        const { body } = await ask<{ id: string }>("POST", "/api/transfer-requests", { fromWalletId: w.wallet.id, toWalletId: to.id, assets });
        return async () => expect((await ask("POST", `/api/transfer-requests/${body.id}/approve`, { confirm: true })).status).toBe(200);
      },
    ],
    [
      "the money of a closed strategy",
      async () => {
        const strategyId = await strategyOnIt();
        w.app.store.addCredit({ strategyId, walletId: w.wallet.id, depositId: null, asset: token(), amount: HELD.toString() });
        const pot = { action: "send", to: w.node.recipient };
        return async () => expect((await ask("POST", `/api/strategies/${strategyId}/close`, { pot, confirm: "CLOSE STRATEGY" })).status).toBe(200);
      },
    ],
  ];
  const sent = () => w.app.store.listExecutions({ kind: "withdraw", limit: 10, offset: 0 }).items.map((e) => w.app.store.getExecution(e.id)!);
  const over = () => w.runUntil(() => sent().length > 0 && sent().every((e) => ["confirmed", "failed"].includes(e.status)));

  it.each(bySelf)("%s: not signed when the coin no longer covers its fee, and it can be retried", async (_name, prepare) => {
    await world({ chain: "bsc", tokens: 2 });
    const queue = await prepare();
    await ask("POST", "/api/vault/lock");
    w.node.held.set(NATIVE, FEE);
    await queue();
    w.node.gasTimes = 3n;
    await ask("POST", "/api/vault/unlock", { password: PASSWORD });
    await over();
    const [e] = sent();
    expect(e).toMatchObject({ status: "failed", txs: [], error: expect.stringContaining("not enough for this transfer's network fee") });
    expect(w.node.sent).toEqual([]);

    w.node.held.set(NATIVE, 3n * FEE);
    expect((await ask("POST", `/api/executions/${e!.id}/retry`)).status).toBe(200);
    await over();
    expect(sent().map((x) => [x.status, x.error])).toEqual([["confirmed", null]]);
    expect(moved(token())).toHaveLength(1);
  });

  it("nearly all of the coin: what the fee costs more by then comes off", async () => {
    await world({ chain: "bsc", tokens: 1 });
    const driver = w.app.chains.get("bsc");
    const real = driver.simulate.bind(driver);
    vi.spyOn(driver, "simulate").mockImplementation(async (...args) => {
      w.node.gasTimes = 3n; // after it was measured, before it is signed
      return real(...args);
    });
    const amount = 10n ** 18n - 21_000n * 50_000_000n * 2n;
    await single(NATIVE, amount.toString());
    await over();
    const [e] = sent();
    expect(e).toMatchObject({ status: "confirmed", error: null });
    expect(BigInt(e!.amountIn)).toBeLessThan(amount);
    expect(w.node.received.get(NATIVE)).toBe(BigInt(e!.amountIn));
    expect(moved(NATIVE)).toHaveLength(1);
  });
});

describe("what stops a send in the middle", () => {
  const TOKENS = 20;
  /** Sixteen are out on Ethereum, which has just made a block: four tokens and the coin wait for places. */
  const sixteenOut = async () => {
    await world({ chain: "ethereum", tokens: TOKENS });
    const { body } = await w.send();
    await w.runUntil(() => w.node.sent.length === 16);
    await w.runUntil(() => rowsNow().every((e) => e.status !== "simulated" && e.status !== "quoted"));
    expect(w.node.sent).toHaveLength(16);
    return { group: body, sign: vi.spyOn(w.app.chains.get("ethereum"), "sign") };
  };
  const rowsNow = () => groupRows(w.app.store, GROUP);
  const cancel = async (id: string) => (await ask("POST", `/api/executions/${id}/cancel`)).status;

  it("a cancel ends every asset not signed yet; what is signed lands", async () => {
    const { sign } = await sixteenOut();
    const waiting = rowsNow().filter((e) => e.txs.length === 0);
    expect(waiting).toHaveLength(5);
    for (const e of rowsNow()) expect(await cancel(e.id), e.status).toBe(e.txs.length === 0 ? 200 : 409);
    const g = await w.finish();
    expect(g).toMatchObject({ state: "partial", counts: { confirmed: 16, failed: 5 } });
    expect(sign).not.toHaveBeenCalled();
    expect(w.node.sent).toHaveLength(16);
    expect(rowsNow().flatMap((e) => (e.status === "cancelled" ? [e.id] : []))).toEqual(waiting.map((e) => e.id));
  });

  it("a cancel while some are being signed says which it could not stop: those go, and no other", async () => {
    await world({ chain: "bsc", tokens: TOKENS });
    await w.send();
    await w.runUntil(() => rowsNow().filter((e) => e.txs.length > 0).length === 6 && rowsNow().some((e) => e.status === "simulated"));
    // All at once: one after another, the clock would run between them.
    const answers = Promise.all(rowsNow().map(async (e) => ({ id: e.id, status: (await w.inject("POST", `/api/executions/${e.id}/cancel`)).status })));
    let over = false;
    void answers.then(() => (over = true));
    await w.runUntil(() => over);
    const stopped = (await answers).flatMap((a) => (a.status === 200 ? [a.id] : []));
    expect(stopped.length).toBeGreaterThanOrEqual(TOKENS + 1 - 6 - 4);
    await w.finish();
    for (const e of rowsNow()) {
      expect(e.status).toBe(stopped.includes(e.id) ? "cancelled" : "confirmed");
      expect(e.txs).toHaveLength(stopped.includes(e.id) ? 0 : 1);
    }
  });

  it("a locked vault holds what is not signed, and it goes on when it is unlocked", async () => {
    const { sign } = await sixteenOut();
    await ask("POST", "/api/vault/lock");
    await w.runUntil(() => false, 60_000);
    expect(sign).not.toHaveBeenCalled();
    expect(rowsNow().filter((e) => e.status === "confirmed")).toHaveLength(16);
    await ask("POST", "/api/vault/unlock", { password: "correct horse battery staple" });
    allArrived(await w.finish());
  });

  it("a disabled wallet ends what is not signed", async () => {
    const { sign } = await sixteenOut();
    w.app.store.updateWallet(w.wallet.id, { enabled: false });
    expect(await w.finish()).toMatchObject({ state: "partial", counts: { confirmed: 16, failed: 5 } });
    expect(sign).not.toHaveBeenCalled();
  });

  it("the emergency stop does not: the owner can move money out while it is on", async () => {
    await sixteenOut();
    w.app.store.updateSettings({ killSwitch: true });
    allArrived(await w.finish());
  });
});

describe("live trading is switched off with a part of a send out", () => {
  const PASSWORD = "correct horse battery staple";
  const OFF = "Live trading is off, so this was not signed; nothing was sent";
  const liveOff = () => w.app.store.updateSettings({ tradingMode: "paper" });
  const rows = () => groupRows(w.app.store, GROUP);
  const free = async (asset: string) => {
    const { body } = await ask<WalletResiduals>("GET", `/api/wallets/${w.wallet.id}/residuals`);
    return BigInt(body.assets.find((a) => a.asset === asset)?.free ?? "0");
  };
  /** The send ends in part: what is out lands, the rest is failed by name, was never signed and can be asked for again. */
  const restFailed = (g: SendGroup, out: string[]) => {
    const total = g.items.length;
    expect(g).toMatchObject({ mode: "live", state: "partial", counts: { total, confirmed: out.length, failed: total - out.length } });
    for (const i of g.items) {
      if (out.includes(i.asset)) expect(i).toMatchObject({ state: "confirmed", error: null });
      else expect(i).toMatchObject({ state: "failed", hash: null, received: null, canRetry: true, error: expect.stringMatching(/^Live trading /) });
      expect(moved(i.asset), i.asset).toHaveLength(out.includes(i.asset) ? 1 : 0);
    }
    expect(g.items.some((i) => i.error === OFF)).toBe(true);
    expect(rows().every((e) => e.status !== "confirmed" || e.txs.length === 1)).toBe(true);
  };

  describe.each([
    ["the process lives on", null],
    ["the process restarts at the next write", 1],
    ["the process restarts at the fourth write after it", 4],
    ["the process restarts at the ninth write after it", 9],
  ] as const)("%s", (_name, write) => {
    const switchedOff = () => {
      liveOff();
      if (write !== null) w.killAt(write);
    };

    it.each(["bsc", "ethereum"] as const)("four of nine out on %s: those four are confirmed, five failed, and what they held is free again", async (chain) => {
      await world({ chain, tokens: 8 });
      await w.send();
      await w.runUntil(() => w.node.sent.length === 4);
      switchedOff();
      const out = w.node.sent.map((t) => t.moves[0]!.asset);
      const g = await w.finish();
      restFailed(g, out);
      expect(w.node.sent).toHaveLength(4);
      for (const i of g.items) expect(await free(i.asset), i.asset).toBe(w.node.held.get(i.asset));
      expect(w.node.held.get(NATIVE)).toBe(10n ** 18n - BigInt(g.feePaid!));
    });

    it("on Solana: the shared transactions signed before it land for all of their assets, the others failed", async () => {
      await world({ chain: "solana", tokens: 28 });
      await w.send();
      await w.runUntil(() => w.node.sent.length === 1);
      switchedOff();
      const sign = vi.spyOn(w.app.chains.get("solana"), "sign");
      const signed = rows().filter((e) => e.txs.length > 0);
      const g = await w.finish();
      expect(signed.length % 6).toBe(0);
      restFailed(
        g,
        signed.map((e) => e.assetIn),
      );
      expect(sign).not.toHaveBeenCalled();
      for (const i of g.items) expect(await free(i.asset), i.asset).toBe(w.node.held.get(i.asset));
    });
  });

  it("strategies' coin that was to pay the fees of the five goes back to them, and the four took what they cost", async () => {
    await world({ chain: "bsc", tokens: 9 });
    // Free coin for the fees of two transfers and a bit.
    const coins = 10n ** 18n - 8_000_000_000_000n;
    await strategyCoin(coins);
    const items = w.node.tokens.map((asset) => ({ asset, amount: "max" }));
    expect((await w.send({ items, spendCommitted: { password: PASSWORD } })).status).toBe(200);
    expect(rows().filter((e) => e.params.committedFee).length).toBeGreaterThan(5);
    await w.runUntil(() => w.node.sent.length === 4);
    liveOff();
    const g = await w.finish();
    expect(g).toMatchObject({ mode: "live", state: "partial", counts: { confirmed: 4, failed: 5 } });
    const paid = 10n ** 18n - w.node.held.get(NATIVE)!;
    expect(g.feePaid).toBe(paid.toString());
    // Only what is really left is owed to them, and no more was taken than the four paid.
    expect(creditedCoin() <= w.node.held.get(NATIVE)!).toBe(true);
    expect(coins - creditedCoin() <= paid).toBe(true);
    expect(await free(NATIVE)).toBe(w.node.held.get(NATIVE)! - creditedCoin());
    for (const i of g.items.filter((x) => x.state === "failed")) expect(await free(i.asset)).toBe(HELD);
  });

  it("what failed can be asked for again once live trading is on, and goes once", async () => {
    await world({ chain: "bsc", tokens: 8 });
    await w.send();
    await w.runUntil(() => w.node.sent.length === 4);
    liveOff();
    const g = await w.finish();
    w.app.store.updateSettings({ tradingMode: "live" });
    for (const i of g.items.filter((x) => x.canRetry)) expect((await ask("POST", `/api/executions/${i.executionId}/retry`)).status).toBe(200);
    allArrived(await w.finish());
  });

  /** One withdrawal waits for the vault while live trading is switched off. */
  const oneOff = async (queue: () => Promise<unknown>) => {
    await ask("POST", "/api/vault/lock");
    await queue();
    const [e, ...more] = w.app.store.listExecutions({ limit: 10, offset: 0 }).items;
    expect(more).toEqual([]);
    expect(w.app.store.getExecution(e!.id)).toMatchObject({ kind: "withdraw", status: "pending", params: { runMode: "live" } });
    liveOff();
    await ask("POST", "/api/vault/unlock", { password: PASSWORD });
    await w.runUntil(() => w.app.store.getExecution(e!.id)!.status !== "pending");
    expect(w.app.store.getExecution(e!.id)).toMatchObject({ status: "failed", error: OFF, txs: [], actualOut: null });
    expect(w.node.sent).toEqual([]);
    expect(await free(e!.assetIn)).toBe(w.node.held.get(e!.assetIn));
  };

  it.each(["bsc", "solana"] as const)("a single withdrawal on %s fails too", async (chain) => {
    await world({ chain, tokens: 1 });
    const body = { walletId: w.wallet.id, asset: w.node.tokens[0], amount: HELD.toString(), to: w.node.recipient, confirm: true };
    await oneOff(async () => expect((await ask("POST", "/api/withdraw", body)).status).toBe(200));
  });

  it("so does what a key sends", async () => {
    await world({ chain: "bsc", tokens: 1 });
    const from = w.app.store.getWallet(w.wallet.id)!;
    const asked = { asset: w.node.tokens[0]!, amount: HELD.toString(), to: w.node.recipient, mode: "live" } as const;
    w.app.store.db.prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES ('k', 'agent', 'full', 'x', ?)").run(new Date().toISOString());
    await oneOff(async () => {
      queueWithdrawal(w.app.store, w.app.bus, from, { ...asked, keySend: { keyId: "k", request: "r", usd: 5 } });
      expect(keySendLimit(w.app.store, "live").usedUsd).toBe(5);
    });
    expect([keySendLimit(w.app.store, "live").usedUsd, keySendLimit(w.app.store, "paper").usedUsd]).toEqual([0, 0]);
  });

  it("so does a transfer between the owner's wallets that was approved", async () => {
    await world({ chain: "bsc", tokens: 1 });
    const { body: to } = await ask<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "bsc", label: "Savings" });
    const assets = [{ asset: w.node.tokens[0], amount: HELD.toString() }];
    const { body } = await ask<{ id: string }>("POST", "/api/transfer-requests", { fromWalletId: w.wallet.id, toWalletId: to.id, assets });
    await oneOff(async () => expect((await ask("POST", `/api/transfer-requests/${body.id}/approve`, { confirm: true })).status).toBe(200));
  });

  it("so does the money of a closed strategy", async () => {
    await world({ chain: "bsc", tokens: 2 });
    const strategyId = await strategyOnIt();
    w.app.store.addCredit({ strategyId, walletId: w.wallet.id, depositId: null, asset: w.node.tokens[0]!, amount: HELD.toString() });
    const pot = { action: "send", to: w.node.recipient };
    await oneOff(async () => expect((await ask("POST", `/api/strategies/${strategyId}/close`, { pot, confirm: "CLOSE STRATEGY" })).status).toBe(200));
  });

  it("and so does a conversion: what was to be bought and sent on is not told as received", async () => {
    await world({ chain: "bsc", tokens: 1, venue: true });
    await ask("POST", "/api/vault/lock");
    const legs = [
      { asset: USDT, amount: 20n * 10n ** 18n, action: "convert" as const, minOut: null },
      { asset: w.node.tokens[0]!, amount: HELD, action: "send" as const, minOut: null },
    ];
    const plan = { groupId: GROUP, target: BOUGHT, to: w.node.recipient, legs, slippageBps: 100, maxImpactBps: 500, maxFeePct: 2 };
    queueConvert(w.app.store, w.app.bus, w.app.store.getWallet(w.wallet.id)!, plan, "live");
    liveOff();
    w.app.executor.wake();
    await w.runUntil(() => convertResult(w.app.store, GROUP)!.failed === 2);
    const told = convertResult(w.app.store, GROUP)!;
    expect(told).toMatchObject({ total: 2, done: 0, failed: 2 });
    expect(told.legs.map((l) => [l.received, l.error])).toEqual(Array(2).fill([null, OFF]));
    expect(w.node.sent).toEqual([]);
  });
});

describe("a nonce that is used, and no receipt", () => {
  const signs = () => vi.spyOn(w.app.chains.get("bsc"), "sign");

  it.each([20, 60, 400])(
    "the node asked for receipts is %i s behind the one that counts nonces: it is waited for, and nothing is signed again",
    async (seconds) => {
      await world({ chain: "bsc", tokens: 5 });
      const sign = signs();
      w.node.receiptsLag = (tx) => (tx.nonce === 0 || tx.nonce === 3 ? seconds * 1_000 : 0);
      await w.send();
      const now = () => sendGroupView(w.app.store, GROUP)!;
      await w.runUntil(() => [1, 2, 4].every((i) => row(now(), i).state === "confirmed"));
      // The others are over; these two are neither failed nor offered for another try.
      for (const i of [0, 3]) expect(row(now(), i)).toMatchObject({ state: "sent", canRetry: false });
      expect(now().state).toBe("sending");
      allArrived(await w.finish(3_600_000));
      expect(sign).toHaveBeenCalledTimes(6);
    },
  );

  it("another transaction of the same key took it: that asset ends as unknown, is never signed again, and the others land", async () => {
    await world({ chain: "bsc", tokens: 5, fate: (n) => (n === 1 ? "outrun" : "ok") });
    const sign = signs();
    await w.send();
    await w.runUntil(() => sendGroupView(w.app.store, GROUP)!.counts.confirmed === 5);
    const g = await w.finish(24 * 3_600_000);
    expect(g).toMatchObject({ state: "partial", counts: { confirmed: 5, unknown: 1, failed: 0 } });
    const [lost] = w.node.sent.filter((t) => t.nonce === 1).map((t) => t.moves[0]!.asset);
    expect(g.items.find((i) => i.asset === lost)).toMatchObject({ state: "unknown", canRetry: false, error: expect.stringContaining("no node can prove") });
    expect(w.node.held.get(lost!)).toBe(HELD);
    expect(sign).toHaveBeenCalledTimes(6);
  });
});

describe("other work of the wallet that falls due between two transfers of a send", () => {
  const E18 = 10n ** 18n;
  const DEPOSIT_TO = `0x${"de".repeat(20)}`;
  const trade = (kind: "manual_buy" | "gas_topup", assetOut: string, strategyId: string | null) => {
    const { chain, id: walletId } = w.wallet;
    const e = w.app.store.insertExecution({
      kind,
      mode: "live",
      status: "pending",
      chain,
      walletId,
      depositId: null,
      strategyId,
      parentId: null,
      assetIn: USDT,
      assetOut,
      amountIn: (20n * E18).toString(),
      toAddress: null,
      params: { runMode: "live", slippageBps: 100 },
    })!;
    w.app.executor.wake();
    return () => w.app.store.getExecution(e.id)!.status === "confirmed";
  };
  /** Its approval has landed. The rest of a bridge (quotes, the other chain) is not what this is about: its deposit goes the engine's whole way. */
  const bridgeStep = async () => {
    w.app.store.updateSettings({ crossChain: { ...w.app.store.getSettings().crossChain, enabled: true } });
    const driver = w.app.chains.get("bsc");
    const amount = 20n * E18;
    let due = false;
    const adapter: Pick<BridgeAdapter, "id" | "moneyTxLabel" | "nextSourceTx" | "readBurn"> = {
      id: "test-bridge",
      moneyTxLabel: "deposit",
      nextSourceTx: async (op, { source }) => {
        const [tx] = await driver.buildTransfer(source, USDT, DEPOSIT_TO, amount);
        if (op.sourceTxs.length === 0) return { ...tx!, label: "approve", payload: { to: USDT, data: approveData(DEPOSIT_TO, amount), value: "0" } };
        return due ? { ...tx!, label: "deposit" } : null;
      },
      readBurn: async () => ({ state: "pending" }),
    };
    const deps = Reflect.get(w.app.bridge, "deps") as { adapters: unknown[] };
    deps.adapters.push(adapter);
    const { id } = insertBridgeOp(w.app.store, {
      adapter: adapter.id,
      sourceChain: "bsc",
      destChain: "ethereum",
      sourceWalletId: w.wallet.id,
      destWalletId: w.wallet.id,
      recipient: w.wallet.address,
      sourceAsset: USDT,
      destAsset: USDT,
      amount: amount.toString(),
      plan: {} as BridgePlan,
      createdBy: "test",
    });
    transitionBridgeOp(w.app.store, id, ["PLANNED"], { state: "APPROVED", nextCheckAt: 0 });
    w.app.bridge.start();
    const landed = (label: string) => getBridgeOp(w.app.store, id)!.sourceTxs.some((t) => t.label === label && t.state === "confirmed");
    await w.runUntil(() => landed("approve"));
    return () => {
      due = true;
      transitionBridgeOp(w.app.store, id, ["SOURCE_SUBMITTED"], { nextCheckAt: 0 });
      void w.app.bridge.tick();
      return () => landed("deposit");
    };
  };
  const DUE = {
    "a buy": async () => () => trade("manual_buy", BOUGHT, null),
    "a gas top-up": async () => {
      const strategyId = await strategyOnIt();
      return () => trade("gas_topup", NATIVE, strategyId);
    },
    "a bridge step": bridgeStep,
  };

  it.each(["a buy", "a gas top-up", "a bridge step"] as const)("%s waits until the send is over: no nonce, balance or allowance is shared", async (kind) => {
    for (const out of [1, 6, 17]) {
      const context = `due with ${out} sent`;
      await world({ chain: "bsc", tokens: 20, venue: true });
      const start = await DUE[kind]();
      const before = w.node.sent.length;
      await w.send({ items: [...w.node.tokens.map((asset) => ({ asset, amount: "max" })), { asset: NATIVE, amount: (E18 / 2n).toString() }] });
      await w.runUntil(() => w.node.sent.length >= before + out);
      const landed = start();
      const g = await w.finish();
      allArrivedHere(g, context);
      // Nothing of the other work was signed before the last of the send was over.
      expect(w.node.sent, context).toHaveLength(before + 21);
      await w.runUntil(landed, 120_000);
      expect(landed(), context).toBe(true);
      expect(
        w.node.sent.map((t) => t.nonce),
        context,
      ).toEqual(w.node.sent.map((_, i) => i));
      expect(
        w.node.sent.some((t) => t.failed),
        context,
      ).toBe(false);
      expect(w.node.held.get(USDT), context).toBe(980n * E18);
      await w.close();
      vi.restoreAllMocks();
      expect(w.node.unpaid, context).toBe(0);
    }
    await world({ chain: "bsc", tokens: 1 });
  });

  it.each(["a buy", "a gas top-up", "a bridge step"] as const)("a send that is asked for while %s is out waits for it", async (kind) => {
    await world({ chain: "bsc", tokens: 5, venue: true });
    const start = await DUE[kind]();
    const before = w.node.sent.length;
    const landed = start();
    await w.runUntil(() => w.node.sent.length > before);
    await w.send({ items: [...w.node.tokens.map((asset) => ({ asset, amount: "max" })), { asset: NATIVE, amount: (E18 / 2n).toString() }] });
    allArrivedHere(await w.finish(), kind);
    expect(landed()).toBe(true);
    expect(w.node.sent.map((t) => t.nonce)).toEqual(w.node.sent.map((_, i) => i));
    expect(w.node.sent.some((t) => t.failed)).toBe(false);
  });

  /** Every asset of the send at the recipient, once. */
  const allArrivedHere = (g: SendGroup, context: string) => {
    expect(
      g.items.map((i) => [i.state, i.error]),
      context,
    ).toEqual(g.items.map(() => ["confirmed", null]));
    for (const token of w.node.tokens) {
      expect(moved(token), context).toHaveLength(1);
      expect(w.node.received.get(token), context).toBe(HELD);
    }
    expect(moved(NATIVE), context).toHaveLength(1);
    expect(w.node.received.get(NATIVE), context).toBe(E18 / 2n);
  };
});

describe.each(["bsc", "solana"] as const)("who may use the wallet for several transfers at once, on %s", (chain) => {
  const G = "one-group-1234";
  const rows = () => groupRows(w.app.store, G);
  const over = () => rows().every((e) => ["confirmed", "failed", "skipped", "cancelled"].includes(e.status));
  /** Until all of them are over; how many of them were out at the same time. */
  const mostOut = async () => {
    let most = 0;
    await w.runUntil(() => {
      most = Math.max(most, rows().filter((e) => ["signed", "submitted"].includes(e.status)).length);
      return over();
    });
    return most;
  };

  it("withdrawals an agent's key, a closed strategy or an approved request queued under one group go one by one, the coin last", async () => {
    await world({ chain, tokens: 4 });
    const from = w.app.store.getWallet(w.wallet.id)!;
    const queue = (asset: string, amount: bigint) =>
      queueWithdrawal(w.app.store, w.app.bus, from, {
        asset,
        amount: amount.toString(),
        to: w.node.recipient,
        mode: "live",
        groupId: G,
        idempotencyKey: `${G}:${asset}`,
      });
    const coins = w.node.held.get(NATIVE)! / 2n;
    queue(NATIVE, coins);
    for (const token of w.node.tokens) queue(token, HELD);
    w.app.executor.wake();
    expect(await mostOut()).toBe(1);
    expect(rows().map((e) => e.status)).toEqual(Array(5).fill("confirmed"));
    expect(w.node.sent.map((t) => t.moves.map((m) => m.asset))).toEqual([...w.node.tokens.map((t) => [t]), [NATIVE]]);
  });

  it("the owner's own, asked for one by one under one group as the panel does, go together", async () => {
    await world({ chain, tokens: 4 });
    const asks = Promise.all(
      w.node.tokens.map((asset) =>
        w.inject("POST", "/api/withdraw", {
          walletId: w.wallet.id,
          asset,
          amount: HELD.toString(),
          to: w.node.recipient,
          confirm: true,
          groupId: G,
          idempotencyKey: `${G}:${asset}`,
        }),
      ),
    );
    await w.runUntil(() => rows().length === 4);
    expect(await mostOut()).toBeGreaterThan(1);
    expect((await asks).map((a) => a.status)).toEqual([200, 200, 200, 200]);
    for (const token of w.node.tokens) expect(w.node.received.get(token)).toBe(HELD);
  });
});

it("the owner's sends from a contract wallet go one by one: its operator signs them, on nonces that other work shares", async () => {
  await world({ chain: "bsc", tokens: 1 });
  const from = w.app.store.getWallet(w.wallet.id)!;
  const asked = { asset: w.node.tokens[0]!, amount: "1", to: w.node.recipient, mode: "live", groupId: "one-group-1234", ownersSend: true } as const;
  const marked = (id: string) => isOwnersSend(w.app.store.getExecution(id)!);
  expect(marked(queueWithdrawal(w.app.store, w.app.bus, from, asked).id)).toBe(true);
  expect(marked(queueWithdrawal(w.app.store, w.app.bus, { ...from, keySource: "contract" }, asked).id)).toBe(false);
});

describe("an address the owner typed and confirmed with the master password", () => {
  const PASSWORD = "correct horse battery staple";
  const forgotten = () => w.app.store.setKv(BOOK_KEY, []);

  it("is where that send goes, saved or not: a group", async () => {
    await world({ chain: "bsc", tokens: 3 });
    forgotten();
    expect((await w.send()).status).toBe(400);
    expect((await w.send({ confirmNewAddress: { password: "wrong" } })).status).toBe(403);
    expect((await w.send({ confirmNewAddress: { password: PASSWORD } })).status).toBe(200);
    allArrived(await w.finish());
    expect(w.app.store.getKv(BOOK_KEY)).toEqual([]);
  });

  it("is where that send goes, saved or not: a single withdrawal; the next one is asked again", async () => {
    await world({ chain: "bsc", tokens: 2 });
    forgotten();
    const [asset, other] = w.node.tokens;
    const body = { walletId: w.wallet.id, asset, amount: HELD.toString(), to: w.node.recipient, confirm: true };
    const { status, body: queued } = await ask<{ id: string }>("POST", "/api/withdraw", { ...body, confirmNewAddress: { password: PASSWORD } });
    expect(status).toBe(200);
    const now = () => w.app.store.getExecution(queued.id)!;
    await w.runUntil(() => ["confirmed", "failed"].includes(now().status));
    expect(now()).toMatchObject({ status: "confirmed", error: null });
    expect((await ask("POST", "/api/withdraw", { ...body, asset: other })).body).toMatchObject({ error: "not_in_address_book" });
  });

  it("one that was saved and then taken out of the address book gets nothing more", async () => {
    await world({ chain: "bsc", tokens: 3 });
    forgotten();
    await ask("POST", "/api/vault/lock");
    expect((await w.send({ confirmNewAddress: { password: PASSWORD, saveAs: "Cold" } })).status).toBe(200);
    forgotten();
    await ask("POST", "/api/vault/unlock", { password: PASSWORD });
    expect(await w.finish()).toMatchObject({ state: "failed", counts: { failed: 4 } });
    expect(w.node.sent).toEqual([]);
  });
});

describe("on Solana", () => {
  it("six tokens to a transaction, the coin after them, and nothing stays on the wallet", async () => {
    await world({ chain: "solana", tokens: 8 });
    await w.send();
    const g = await w.finish();
    allArrived(g);
    expect(w.node.sent.map((t) => t.moves.length).sort()).toEqual([1, 2, 6]);
    expect(w.node.sent.at(-1)!.moves[0]!.asset).toBe(NATIVE);
    expect(w.node.held.get(NATIVE)).toBe(0n);
    // The assets of one transaction name the same one.
    expect(g.transactions.map((t) => t.assets.length).sort()).toEqual([1, 2, 6]);
    expect(new Set(g.items.map((i) => i.hash)).size).toBe(3);
    expect(g.feePaid).toBe((10n ** 9n - BigInt(coin(g).amount)).toString());
  });

  it("a lost answer: the same bytes, once", async () => {
    await world({ chain: "solana", tokens: 8, fate: () => "lost" });
    await w.send();
    allArrived(await w.finish());
  });

  it("a transaction the network forgets is sent again, not signed again", async () => {
    await world({ chain: "solana", tokens: 8, fate: (n) => (n === 0 ? "dropped" : "ok") });
    await w.send();
    allArrived(await w.finish());
  });

  it("a token that spoils the shared transaction's dry run goes alone and fails alone", async () => {
    await world({ chain: "solana", tokens: 5, refuses: (m) => m.asset === w.node.tokens[2] });
    await w.send();
    const g = await w.finish();
    expect(g).toMatchObject({ state: "partial", counts: { confirmed: 5, failed: 1 } });
    expect(row(g, 2)).toMatchObject({ state: "failed", hash: null, canRetry: true });
    expect(moved(w.node.tokens[2]!)).toEqual([]);
    expect(w.node.held.get(w.node.tokens[2]!)).toBe(HELD);
    // The coin took what was set apart for the fee of the one that didn't go.
    expect(w.node.held.get(NATIVE)).toBe(0n);
  });

  it("coin that arrives during the send stays: it may be a deposit that is not credited yet", async () => {
    await world({ chain: "solana", tokens: 5 });
    await w.send();
    await w.runUntil(() => w.node.sent.length === 1);
    w.node.held.set(NATIVE, w.node.held.get(NATIVE)! + 1_000_000_000n);
    allArrived(await w.finish());
    expect(w.node.held.get(NATIVE)).toBe(1_000_000_000n);
  });

  it("a shared transaction that fails on chain moved nothing: its assets go one by one, and the coin less the fee it cost", async () => {
    await world({ chain: "solana", tokens: 4, fate: (n) => (n === 0 ? "reverted" : "ok") });
    await w.send();
    const g = await w.finish();
    expect(g.state).toBe("done");
    for (const token of w.node.tokens) {
      expect(moved(token).map((t) => t.failed)).toEqual([true, false]);
      expect(w.node.received.get(token)).toBe(HELD);
    }
    expect(w.node.held.get(NATIVE)).toBe(0n);
    // The failed one stays in the list of transactions, with its assets.
    expect(g.transactions.map((t) => [t.state, t.assets.length])).toEqual([["failed", 4], ...Array(5).fill(["confirmed", 1])]);
  });

  it("frozen, hooked, non-transferable and fee-keeping tokens are told by name before anything is sent, and the rest goes", async () => {
    const fee = { transferFeeBasisPoints: 100, maximumFee: 1_000_000 };
    await world({
      chain: "solana",
      tokens: 6,
      frozen: [0],
      extensions: {
        1: [{ extension: "transferHook", state: { programId: "11111111111111111111111111111112" } }],
        2: [{ extension: "nonTransferable" }],
        3: [{ extension: "transferFeeConfig", state: { newerTransferFee: fee, olderTransferFee: fee } }],
        4: [{ extension: "transferFeeConfig", state: { newerTransferFee: { ...fee, transferFeeBasisPoints: 300 }, olderTransferFee: fee } }],
      },
    });
    const before = await estimate();
    expect(before.items.map((i) => [i.refusal?.code ?? null, i.receives, i.warnings.map((x) => x.code)])).toEqual([
      ["frozen", expect.anything(), []],
      ["transfer_hook", expect.anything(), []],
      ["not_transferable", expect.anything(), []],
      [null, ((HELD * 99n) / 100n).toString(), ["transfer_fee"]],
      [null, null, ["transfer_fee"]],
      [null, HELD.toString(), []],
      [null, before.items[6]!.amount, []],
    ]);
    const { body } = await w.send();
    expect(body.items.map((i) => i.refusal)).toEqual(["frozen", "transfer_hook", "not_transferable", null, null, null, null]);
    const g = await w.finish();
    expect(g).toMatchObject({ state: "partial", counts: { confirmed: 4, refused: 3 } });
    for (const i of [0, 1, 2]) expect(moved(w.node.tokens[i]!)).toEqual([]);
  });

  it("too little coin for every fee: the assets it reaches for go, the others are refused, and none is left hanging", async () => {
    await world({ chain: "solana", tokens: 5 });
    // Rent and fee of a token are 2,045,080 lamports: enough for two and a bit.
    w.node.held.set(NATIVE, 5_000_000n);
    const { body } = await w.send();
    expect(body.items.map((i) => i.refusal)).toEqual([null, null, "fee_not_free", "fee_not_free", "fee_not_free", null]);
    const g = await w.finish();
    expect(g.counts).toMatchObject({ confirmed: 3, refused: 3 });
  });
});

describe("the fee of a shared transaction, paid with strategies' coin", () => {
  const RENT = 2_039_280n;
  const mixes = Array.from({ length: 8 }, (_, bits) => [0, 1, 2].filter((i) => bits & (1 << i)));

  it("each asset pays the rent of the account it opened, no more goes back than was left, and strategies are never owed more than there is", async () => {
    await world({ chain: "solana", tokens: 3 });
    await strategyCoin(10n ** 9n);
    vi.spyOn(w.app.vault, "verifyPassword").mockResolvedValue(undefined); // slow by design, and 64 times
    const { opened, tokens, held } = w.node;
    const holds = (some: number[]) => {
      opened.clear();
      for (const i of some) opened.add(tokens[i]!);
    };
    for (const [n, [then, now]] of mixes.flatMap((x) => mixes.map((y) => [x, y] as const)).entries()) {
      const context = `held when queued: ${JSON.stringify(then)}, when sent: ${JSON.stringify(now)}`;
      const groupId = `mix-${n}-1234`;
      const before = held.get(NATIVE)!;
      holds(then);
      const { status } = await w.send({
        groupId,
        items: tokens.map((asset) => ({ asset, amount: String(1_000 + n) })), // else the same bytes again: the fake has one blockhash
        spendCommitted: { password: "correct horse battery staple" },
      });
      expect(status, context).toBe(200);
      const sentBefore = w.node.sent.length;
      holds(now);
      await w.runUntil(() => sendGroupView(w.app.store, groupId)!.state !== "sending");
      expect(creditedCoin() <= held.get(NATIVE)!, context).toBe(true);
      if (now.length < then.length) {
        // More rents than were set apart, and no coin is free: whoever's account was closed stays, the others go one by one.
        const closed = then.filter((i) => !now.includes(i));
        const told = sendGroupView(w.app.store, groupId)!;
        for (const [i, token] of tokens.entries()) {
          if (closed.includes(i))
            expect(row(told, i), context).toMatchObject({ state: "failed", hash: null, error: expect.stringContaining("has no account for this token") });
          else expect(row(told, i), context).toMatchObject({ state: "confirmed", error: null });
          expect(w.node.sent.slice(sentBefore).filter((t) => t.moves.some((m) => m.asset === token)).length, context).toBe(closed.includes(i) ? 0 : 1);
        }
        continue;
      }
      expect(w.node.sent, context).toHaveLength(sentBefore + 1);

      const paid = before - held.get(NATIVE)!;
      const rows = groupRows(w.app.store, groupId);
      expect(
        rows.map((e) => e.status),
        context,
      ).toEqual(Array(3).fill("confirmed"));
      const network = paid - RENT * BigInt(3 - now.length);
      const own = rows.map((e, i) => BigInt(e.feeNative!) - (now.includes(i) ? 0n : RENT));
      expect(own, context).toEqual([network / 3n + (network % 3n), network / 3n, network / 3n]);
      const reserved = rows.reduce((sum, e) => sum + BigInt(e.params.feeReserve as string), 0n);
      const back = rows.map((e) => w.app.store.db.prepare("SELECT amount FROM credits WHERE source_execution_id = ?").get(withdrawFeeRefundKey(e.id)));
      const returned = (back as ({ amount: string } | undefined)[]).reduce((sum, c) => sum + BigInt(c?.amount ?? "0"), 0n);
      expect(returned, context).toBe(reserved > paid ? reserved - paid : 0n);
    }
  }, 60_000);
});

describe("a recipient's token account that is closed after the send was queued", () => {
  const RENT = 2_039_280n;
  /** All accounts are there when it is queued, `closed` are gone when it is signed. `spare`: coin that is nobody's beside the fees. */
  const closedMeanwhile = async (spare: bigint, queue: () => Promise<unknown>, { tokens = 6, closed = [1] } = {}) => {
    await world({ chain: "solana", tokens });
    for (const t of w.node.tokens) w.node.opened.add(t);
    const { fee } = await estimate(w.node.tokens.map((asset) => ({ asset, amount: "max" })));
    await strategyCoin(10n ** 9n - BigInt(fee.reserved) - spare);
    await queue();
    for (const i of closed) w.node.opened.delete(w.node.tokens[i]!);
  };
  const tokensOnly = async () => {
    expect((await w.send({ items: w.node.tokens.map((asset) => ({ asset, amount: "max" })) })).status).toBe(200);
  };

  it("strategies' coin doesn't pay for a new one: that asset fails by name, the others go", async () => {
    await closedMeanwhile(0n, tokensOnly);
    const g = await w.finish();
    expect(g).toMatchObject({ state: "partial", counts: { confirmed: 5, failed: 1 } });
    expect(row(g, 1)).toMatchObject({
      hash: null,
      canRetry: true,
      error:
        "The recipient has no account for this token, and the free coin (0 SOL) is not enough for this transfer to open one (0.00203928 SOL); nothing was sent",
    });
    expect(moved(w.node.tokens[1]!)).toEqual([]);
    expect(creditedCoin() <= w.node.held.get(NATIVE)!).toBe(true);
  });

  it("coin that is nobody's does", async () => {
    await closedMeanwhile(RENT, tokensOnly);
    expect(await w.finish()).toMatchObject({ state: "done", counts: { confirmed: 6 } });
    expect(w.node.sent).toHaveLength(1);
    expect(creditedCoin() <= w.node.held.get(NATIVE)!).toBe(true);
  });

  it.each([
    [1, 11],
    [2, 12],
  ])("two transactions at once with one closed account each, and free coin for %i: %i go", async (rents, confirmed) => {
    await closedMeanwhile(RENT * BigInt(rents), tokensOnly, { tokens: 12, closed: [1, 7] });
    const g = await w.finish();
    expect(g.counts).toMatchObject({ confirmed, failed: 12 - confirmed });
    for (const i of g.items) expect(moved(i.asset)).toHaveLength(i.state === "confirmed" ? 1 : 0);
    expect(creditedCoin() <= w.node.held.get(NATIVE)!).toBe(true);
  });

  it("all of the free coin goes with the tokens: it pays, and that much less of it goes", async () => {
    await closedMeanwhile(10n ** 8n, () => w.send());
    const asked = BigInt(coin(sendGroupView(w.app.store, GROUP)!).amount);
    const g = await w.finish();
    allArrived(g);
    expect(asked - BigInt(coin(g).amount)).toBeLessThan(RENT);
    expect(asked - BigInt(coin(g).amount)).toBeGreaterThan(RENT - 100_000n);
    expect(creditedCoin()).toBe(w.node.held.get(NATIVE)!);
  });

  it("a single withdrawal fails by name too", async () => {
    const body = () => ({ walletId: w.wallet.id, asset: w.node.tokens[1], amount: HELD.toString(), to: w.node.recipient, confirm: true });
    let id = "";
    await closedMeanwhile(0n, async () => (id = (await ask<{ id: string }>("POST", "/api/withdraw", body())).body.id));
    await w.runUntil(() => !["pending", "quoted", "simulated"].includes(w.app.store.getExecution(id)!.status));
    expect(w.app.store.getExecution(id)).toMatchObject({ status: "failed", txs: [], error: expect.stringContaining("has no account for this token") });
    expect(w.node.sent).toEqual([]);
  });
});

describe("the live stream", () => {
  it("tells of the send as a whole, a few times and with its end", async () => {
    await world({ chain: "bsc", tokens: 5 });
    const events: StreamEvent[] = [];
    const port = await w.listen();
    const abort = new AbortController();
    const res = await w.realFetch(`http://127.0.0.1:${port}/api/stream`, { signal: abort.signal });
    const reader = res.body!.getReader();
    void (async () => {
      for (let text = ""; ; ) {
        text += new TextDecoder().decode((await reader.read()).value);
        const lines = text.split("\n");
        text = lines.pop()!;
        for (const l of lines) if (l.startsWith("data: ")) events.push(JSON.parse(l.slice(6)) as StreamEvent);
      }
    })().catch(() => undefined);
    await w.send();
    await w.finish();
    await w.runUntil(() => events.some((e) => e.type === "send_group" && e.group.state === "done"), 5_000);
    abort.abort();
    const groups = events.flatMap((e) => (e.type === "send_group" ? [e.group] : []));
    expect(groups.at(-1)).toMatchObject({ groupId: GROUP, state: "done", counts: { confirmed: 6 } });
    // About three seconds at most four times a second, however many rows changed.
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.length).toBeLessThan(20);
  });
});
