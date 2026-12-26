import "./cheap-kdf.ts";
import type { Analytics, Basket, HistoryNames, Portfolio, Settings, Strategy, VaultBackup, Wallet } from "@diversify/shared";
import { CASH, CLOSE_CONFIRMATION } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EvmDriver } from "../src/chains/evm/driver.ts";
import { insertBridgeOp } from "../src/db/bridge-store.ts";
import { leasesOf } from "../src/db/lease-store.ts";
import type { WalletRow } from "../src/db/store.ts";
import { walletIsOf } from "../src/engine/key-bounds.ts";
import { missedDeposits } from "../src/engine/planner.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";
import { addScanGap, scanGaps } from "../src/engine/scan-gaps.ts";
import { BSC_TOKEN, ETH_TOKEN, laneWorld, type LaneWorld, usd } from "./lanes/funder-rig.ts";
import { depositOf, deriveWallet, makeBasket, makeStrategy, stable } from "./lanes/rig.ts";
import { PASSWORD } from "./vault/helpers.ts";

// ADR 0029: baskets, strategies and wallets that are no longer in use can be removed, and what was bought with them stays in the
// statistics unless the owner chose to erase it. The world: a strategy on Ethereum and BNB Smart Chain that bought on both, now archived.

type Refusal = { error: string; message: string; nextAction?: string; about?: { strategies?: { id: string; name: string }[] } };

let w: LaneWorld;
let basketId: string;
const store = () => w.rig.app.store;
const call = <T = Refusal>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown, key?: string) =>
  w.rig.call<T>(method, url, body, key);
const count = (table: string, where = "1") => Number((store().db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const setHistory = (onRemove: "keep" | "erase") => ok(call("PATCH", "/api/settings/history", { onRemove }));

/** What one lane of the strategy did with a deposit: a batch that kept some of it in stablecoins and bought a token with the rest. */
function bought(strategyId: string, wallet: Pick<WalletRow, "id" | "chain">, token: string, total: number, kept: number, at = daysAgo(3)) {
  const db = store().db;
  const asset = stable(wallet.chain, "USDC");
  const d = depositOf(w.rig.app, wallet, asset, usd(total));
  const [batch, buy] = [`batch-${d.id}`, `buy-${d.id}`];
  db.prepare("UPDATE deposits SET detected_at = ? WHERE id = ?").run(at, d.id);
  store().addCredit({ strategyId, walletId: wallet.id, depositId: d.id, asset, amount: usd(total).toString(), note: null });
  const keptBps = (kept / total) * 10_000;
  const legs = [
    { token, shareBps: 10_000 - keptBps },
    { token: CASH, shareBps: keptBps },
  ];
  const plan = { lane: wallet.chain, cashKeptUsd: kept, pot: { [asset]: usd(total).toString() }, legs };
  db.prepare("INSERT INTO batches (id, strategy_id, basket_id, total_usd, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    batch,
    strategyId,
    basketId,
    total,
    JSON.stringify(plan),
    at,
  );
  db.prepare("UPDATE credits SET batch_id = ?, created_at = ? WHERE deposit_id = ?").run(batch, at, d.id);
  db.prepare(
    `INSERT INTO executions (id, kind, mode, status, chain, wallet_id, strategy_id, batch_id, asset_in, asset_out, amount_in, actual_out, usd_value, fee_usd, params, tx_hash, created_at, updated_at)
     VALUES (?, 'auto_buy', 'live', 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.02, '{}', ?, ?, ?)`,
  ).run(
    buy,
    wallet.chain,
    wallet.id,
    strategyId,
    batch,
    asset,
    token,
    usd(total - kept).toString(),
    (10n ** 18n).toString(),
    total - kept,
    `0xhash${buy}`,
    at,
    at,
  );
  return { deposit: d, buy };
}
async function close(id: string): Promise<void> {
  const res = await call("POST", `/api/strategies/${id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(store().getStrategy(id)?.lifecycle).toBe("archived");
}
/** A trade or transfer as it stands on a wallet; `gone`: its transaction was given up on, without proof that it never landed. */
function work(kind: "withdraw" | "forward" | "manual_buy", from: Pick<WalletRow, "id" | "chain">, over: { status?: string; to?: string; gone?: boolean } = {}) {
  const id = `work-${count("executions")}`;
  const txs = over.gone ? [{ label: kind === "manual_buy" ? "swap" : "transfer", state: "expired", sentAt: 1, signed: { hash: `0x${id}`, raw: "0x" } }] : [];
  store()
    .db.prepare(
      `INSERT INTO executions (id, kind, mode, status, chain, wallet_id, asset_in, amount_in, to_address, params, txs, created_at, updated_at)
       VALUES (?, ?, 'live', ?, ?, ?, ?, '1', ?, '{}', ?, ?, ?)`,
    )
    .run(id, kind, over.status ?? "failed", from.chain, from.id, stable(from.chain, "USDC"), over.to ?? null, JSON.stringify(txs), daysAgo(3), daysAgo(3));
  return id;
}
/** The chain's answer: the transaction given up on never landed (engine/stuck.ts). */
const proveNeverLanded = (id: string) => store().db.prepare("UPDATE executions SET txs = json_set(txs, '$[0].neverLanded', json('true')) WHERE id = ?").run(id);
/** A lane transfer that arrived: money of the BNB wallet's pot went to the Ethereum wallet's, which spent it since. */
function moved(credited = true) {
  const [from, to] = [stable("bsc", "USDC"), stable("ethereum", "USDC")];
  const op = insertBridgeOp(store(), {
    kind: "lane",
    strategyId: w.strategy.id,
    adapter: "relay",
    sourceChain: "bsc",
    destChain: "ethereum",
    sourceWalletId: w.bsc.id,
    destWalletId: w.eth.id,
    recipient: w.eth.address,
    sourceAsset: from,
    destAsset: to,
    amount: "30",
    plan: {},
    createdBy: "policy",
  } as never);
  const at = daysAgo(3);
  store().db.prepare("UPDATE bridge_ops SET state = 'SETTLED', received_amount = '29', dest_tx_hash = '0xfill', updated_at = ? WHERE id = ?").run(at, op.id);
  const taken = depositOf(w.rig.app, w.bsc, from, 30n);
  const pot = { strategyId: w.strategy.id, note: null };
  store().addCredit({ ...pot, walletId: w.bsc.id, depositId: taken.id, asset: from, amount: "30", id: "sent" });
  store().consumeCredits(["sent"], `lane:${op.id}`);
  if (credited) {
    store().addCredit({ ...pot, walletId: w.eth.id, depositId: null, asset: to, amount: "29", transferredFrom: op.id, id: "arrived" });
    store().consumeCredits(["arrived"], `released:${w.strategy.id}`);
  }
  return op;
}
const balanced = (id = w.strategy.id) => reconcileStrategy(store(), id)?.balanced;
const ok = async (res: Promise<{ status: number; body: unknown }>) => {
  const r = await res;
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const remove = (what: "wallets" | "strategies" | "baskets", id: string) => call("DELETE", `/api/${what}/${id}`);

/** Everything the statistics say, without what is marked on a removed strategy and the moment they were read. */
async function statistics() {
  const portfolio = (await call<Portfolio>("GET", "/api/portfolio?groupBy=strategy")).body;
  const analytics = (await call<Analytics>("GET", "/api/analytics?range=all&includePaper=true")).body;
  const activity = (await call("GET", "/api/activity?limit=50")).body;
  const plain = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (key, value) => (key === "removed" || key === "generatedAt" ? undefined : value)));
  return { portfolio: plain(portfolio), analytics: plain(analytics), activity: plain(activity) };
}

beforeEach(async () => {
  w = await laneWorld();
  basketId = (await call<Basket[]>("GET", "/api/baskets")).body[0]!.id;
  bought(w.strategy.id, w.eth, ETH_TOKEN, 50, 10);
  bought(w.strategy.id, w.bsc, BSC_TOKEN, 40, 5);
});
afterEach(() => w.rig.close());

describe("what the owner reported", () => {
  it("a basket only archived strategies used can be deleted, and nothing about them breaks", async () => {
    expect(await remove("baskets", basketId)).toMatchObject({ status: 409, body: { error: "in_use", about: { strategies: [{ id: w.strategy.id }] } } });
    await close(w.strategy.id);
    await ok(remove("baskets", basketId));
    expect((await call<Basket[]>("GET", "/api/baskets")).body).toEqual([]);
    const strategies = await call<Strategy[]>("GET", "/api/strategies");
    expect(strategies.body.map((s) => s.lifecycle)).toEqual(["archived"]);
  });

  it("the wallets of an archived strategy with a basket on several chains can be removed, and then the strategy itself", async () => {
    await close(w.strategy.id);
    await ok(remove("wallets", w.bsc.id));
    await ok(remove("wallets", w.eth.id));
    expect((await call<Wallet[]>("GET", "/api/wallets")).body).toEqual([]);
    expect((await call<Strategy[]>("GET", "/api/strategies")).body).toHaveLength(1);
    await ok(remove("strategies", w.strategy.id));
    expect((await call<Strategy[]>("GET", "/api/strategies")).body).toEqual([]);
    // The history still says who and where.
    expect((await call<HistoryNames>("GET", "/api/activity/names")).body).toEqual({
      wallets: [w.eth, w.bsc].map((x) => ({ id: x.id, label: store().walletRecord(x.id)?.label, chain: x.chain, address: x.address })),
      strategies: [{ id: w.strategy.id, name: "Lanes" }],
    });
  });

  it("the statistics are the same before and after, the stablecoins kept included", async () => {
    await close(w.strategy.id);
    const before = await statistics();
    expect(before.portfolio).toMatchObject({ buys: { live: 4 } });
    for (const [what, id] of [
      ["wallets", w.bsc.id],
      ["wallets", w.eth.id],
      ["strategies", w.strategy.id],
    ] as const) {
      await ok(remove(what, id));
      expect(await statistics(), what).toEqual(before);
    }
    // Without its basket there are no weights to compare with; what was bought, paid and kept is the same to the cent.
    await ok(remove("baskets", basketId));
    const after = await statistics();
    expect(after.portfolio).toEqual(before.portfolio);
    expect(after.activity).toEqual(before.activity);
    expect(after.analytics).toMatchObject({ totals: (before.analytics as Analytics).totals, daily: (before.analytics as Analytics).daily });
    const { strategies, positions } = (await call<Portfolio>("GET", `/api/portfolio?strategyId=${w.strategy.id}`)).body;
    expect(strategies).toEqual([{ id: w.strategy.id, name: "Lanes", archived: true, removed: true }]);
    expect(positions.filter((p) => p.address === CASH).reduce((sum, p) => sum + p.valueUsd, 0)).toBe(15);
  });
});

describe("a wallet can't be removed", () => {
  const refusal = async (id: string) => {
    const res = await remove("wallets", id);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(store().getWallet(id)?.secret).toBeInstanceOf(Uint8Array);
    return res.body;
  };

  it("while a strategy that is not archived runs on it, as its own wallet or a lane's", async () => {
    for (const id of [w.eth.id, w.bsc.id])
      expect(await refusal(id)).toMatchObject({
        error: "wallet_used",
        message: "This wallet is used by: Lanes",
        nextAction: expect.any(String),
        about: { strategies: [{ id: w.strategy.id, name: "Lanes" }] },
      });
    // Switched off is not closed: it can be turned on again.
    await ok(call("PATCH", `/api/strategies/${w.strategy.id}`, { enabled: false }));
    expect(await refusal(w.eth.id)).toMatchObject({ error: "wallet_used" });
  });

  it("while anything on it has not ended", async () => {
    await close(w.strategy.id);
    const db = store().db;
    const execution = (status: string) => db.prepare("UPDATE executions SET status = ? WHERE wallet_id = ?").run(status, w.eth.id);
    for (const status of ["pending", "quoted", "simulated", "signed", "submitted", "held"]) {
      execution(status);
      expect((await refusal(w.eth.id)).error, status).toBe("wallet_unsettled");
    }
    execution("confirmed");
    const { id: held } = depositOf(w.rig.app, w.eth, stable("ethereum", "USDC"), usd(3), { status: "pending", note: "lane:held" });
    expect((await refusal(w.eth.id)).error).toBe("wallet_unsettled");
    db.prepare("UPDATE deposits SET status = 'confirmed' WHERE id = ?").run(held);
    const op = insertBridgeOp(store(), {
      kind: "lane",
      strategyId: w.strategy.id,
      adapter: "relay",
      sourceChain: "bsc",
      destChain: "ethereum",
      sourceWalletId: w.bsc.id,
      destWalletId: w.eth.id,
      recipient: w.eth.address,
      sourceAsset: stable("bsc", "USDC"),
      destAsset: stable("ethereum", "USDC"),
      amount: "1",
      plan: {},
      createdBy: "policy",
    } as never);
    db.prepare("UPDATE bridge_ops SET state = 'RECOVERY_REQUIRED' WHERE id = ?").run(op.id);
    for (const id of [w.eth.id, w.bsc.id]) expect((await refusal(id)).error).toBe("wallet_unsettled");
    expect((await remove("strategies", w.strategy.id)).body.error).toBe("strategy_unsettled");
    db.prepare("UPDATE bridge_ops SET state = 'DELIVERED' WHERE id = ?").run(op.id);
    await ok(remove("wallets", w.eth.id));
  });

  it("while a strategy that is not archived sends what it buys there", async () => {
    await close(w.strategy.id);
    const home = await deriveWallet(w.rig, "ethereum", "Home");
    const from = await deriveWallet(w.rig, "ethereum", "Sender's");
    await ok(call("POST", "/api/address-book", { chain: "ethereum", address: home.address, label: "Home", password: PASSWORD }));
    const basket = await makeBasket(w.rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const sender = await makeStrategy(w.rig, from.id, basket.id, { name: "Sender", destination: { mode: "forward", address: home.address } });
    expect(await refusal(home.id)).toEqual({
      error: "wallet_receives",
      message: "These strategies send what they buy to this wallet: Sender",
      nextAction: "Give them another destination first.",
      about: { strategies: [{ id: sender.id, name: "Sender" }] },
    });
    await ok(remove("strategies", sender.id));
    await ok(remove("wallets", home.id));
  });

  it("while it is the primary wallet of its chain, where closed strategies' money goes back to", async () => {
    await close(w.strategy.id);
    await ok(call("PUT", "/api/primary-wallets/ethereum", { walletId: w.eth.id }));
    expect(await refusal(w.eth.id)).toMatchObject({
      error: "wallet_is_primary",
      message: "This is your primary wallet on Ethereum: closed strategies' money goes back to it",
      nextAction: "Choose another primary wallet first.",
    });
    await ok(remove("wallets", w.bsc.id));
    const other = await deriveWallet(w.rig, "ethereum", "Other");
    await ok(call("PUT", "/api/primary-wallets/ethereum", { walletId: other.id }));
    await ok(remove("wallets", w.eth.id));
  });

  it("while a transfer from another wallet is on its way to it, or was given up without proof", async () => {
    await close(w.strategy.id);
    const from = await deriveWallet(w.rig, "ethereum", "From");
    const id = work("withdraw", from, { status: "submitted", to: w.eth.address });
    const expected = {
      error: "wallet_expects_money",
      message: "A transfer to this wallet has not landed yet",
      nextAction: expect.stringContaining("Activity"),
    };
    expect(await refusal(w.eth.id)).toMatchObject(expected);
    store().db.prepare("UPDATE executions SET status = 'confirmed' WHERE id = ?").run(id);
    const lost = work("withdraw", from, { to: w.eth.address, gone: true });
    expect(await refusal(w.eth.id)).toMatchObject(expected);
    proveNeverLanded(lost);
    await ok(remove("wallets", w.eth.id));
  });

  it("while a transfer or a buy by hand from it was given up without proof that it never landed", async () => {
    await close(w.strategy.id);
    for (const kind of ["withdraw", "forward", "manual_buy"] as const) {
      const id = work(kind, w.eth, { gone: true });
      expect(await refusal(w.eth.id), kind).toMatchObject({ error: "wallet_unsettled", nextAction: expect.stringContaining("Retry it in Activity") });
      proveNeverLanded(id);
    }
    await ok(remove("wallets", w.eth.id));
  });

  it("for being sent to only if its key is here: money sent to a watched address is as reachable without it", async () => {
    await close(w.strategy.id);
    const cold = `0x${"c".repeat(40)}`;
    await ok(call("POST", "/api/address-book", { chain: "ethereum", address: cold, label: "Cold", password: PASSWORD }));
    const watched = await call<Wallet>("POST", "/api/wallets", { mode: "watch", chain: "ethereum", label: "Cold", address: cold });
    const from = await deriveWallet(w.rig, "ethereum", "Sender's");
    const basket = await makeBasket(w.rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    await makeStrategy(w.rig, from.id, basket.id, { name: "Sender", destination: { mode: "forward", address: cold } });
    await ok(call("PUT", "/api/primary-wallets/ethereum", { walletId: watched.body.id }));
    work("withdraw", from, { status: "submitted", to: cold });
    await ok(remove("wallets", watched.body.id));
    expect((await call<{ primary: { address: string }[] }>("GET", "/api/primary-wallets")).body.primary.map((p) => p.address)).toEqual([cold]);
  });

  it("while money on it is still in a strategy's pot", async () => {
    await close(w.strategy.id);
    store().addCredit({ strategyId: w.strategy.id, walletId: w.eth.id, depositId: null, asset: stable("ethereum", "USDC"), amount: "5", note: null });
    expect((await refusal(w.eth.id)).error).toBe("wallet_has_pot");
  });
});

describe("a strategy", () => {
  it("that is a draft is deleted for good, and one money went through must be closed first", async () => {
    const eth = await deriveWallet(w.rig, "ethereum", "Second");
    const draft = await makeStrategy(w.rig, eth.id, (await makeBasket(w.rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }])).id, { name: "Draft" });
    await ok(remove("strategies", draft.id));
    expect(count("strategies")).toBe(1);
    expect(await remove("strategies", w.strategy.id)).toMatchObject({
      status: 409,
      body: { error: "not_closed", nextAction: expect.stringContaining("Close it") },
    });
    await close(w.strategy.id);
    await ok(remove("strategies", w.strategy.id));
    expect(count("strategies")).toBe(1);
    expect((await remove("strategies", w.strategy.id)).status).toBe(404);
  });

  it("stays while a swap of it was given up without proof: the money may still come back to its pot", async () => {
    await close(w.strategy.id);
    const txs = JSON.stringify([{ label: "swap", hash: "0x1", signed: "0x", state: "expired", sentAt: 1 }]);
    store().db.prepare("UPDATE executions SET status = 'failed', txs = ? WHERE wallet_id = ?").run(txs, w.eth.id);
    expect((await remove("strategies", w.strategy.id)).body.error).toBe("strategy_unsettled");
    expect((await remove("wallets", w.eth.id)).body.error).toBe("wallet_unsettled");
    await ok(remove("wallets", w.bsc.id));
  });

  it("that is archived still answers everywhere once its wallets and basket are gone", async () => {
    await close(w.strategy.id);
    for (const id of [w.eth.id, w.bsc.id]) await ok(remove("wallets", id));
    await ok(remove("baskets", basketId));
    const s = `/api/strategies/${w.strategy.id}`;
    for (const url of [
      s,
      `${s}/close-preview`,
      `${s}/basket-changes`,
      `${s}/funding`,
      `${s}/plan-state`,
      `${s}/preflight`,
      `${s}/readiness`,
      "/api/strategies",
      "/api/analytics",
      "/api/reconcile",
      "/api/overview",
    ])
      expect((await call("GET", url)).status, url).toBeLessThan(500);
    for (const [url, body] of [
      [`${s}/preview`, undefined],
      [`${s}/next-split`, { amountUsd: 10 }],
      [`${s}/run-now`, {}],
      [`${s}/replan`, { dryRun: true }],
      [`${s}/archive`, undefined],
    ] as const)
      expect((await call("POST", url, body)).status, url).toBeLessThan(500);
    expect((await call<Strategy>("GET", s)).body.lanes.map((l) => l.address)).toEqual([w.eth.address, w.bsc.address]);
    for (const d of store().listDeposits({ limit: 9, offset: 0 }).items) await ok(call("GET", `/api/deposits/${d.id}/split`));
    await w.rig.app.scheduler.tick();
  });
});

describe("a removed wallet", () => {
  it("has no key and no scan any more, and its address is never given out again", async () => {
    await close(w.strategy.id);
    store().setCursor(w.eth.id, "500");
    addScanGap(store(), { walletId: w.eth.id, from: "1", to: "2", at: 1, above: [], unclear: [null] });
    await ok(remove("wallets", w.eth.id));
    expect(store().db.prepare("SELECT secret, vault FROM wallets WHERE id = ?").get(w.eth.id)).toEqual({ secret: null, vault: null });
    expect([store().getWallet(w.eth.id), store().getCursor(w.eth.id), scanGaps(store())]).toEqual([null, null, []]);
    expect((await call("GET", `/api/wallets/${w.eth.id}/balances`)).status).toBe(404);
    expect((await deriveWallet(w.rig, "ethereum")).address).not.toBe(w.eth.address);
  });

  it("added again by its key is itself: its history, its former strategy and a key that opens", async () => {
    const { privateKey } = (await call<{ privateKey: string }>("POST", `/api/wallets/${w.eth.id}/reveal`, { password: PASSWORD })).body;
    await close(w.strategy.id);
    const before = await statistics();
    await ok(remove("wallets", w.eth.id));
    // The rig's chains read no keys.
    const { parseSecret } = EvmDriver.prototype;
    const get = vi.mocked(w.rig.app.chains.get);
    const plain = get.getMockImplementation()!;
    get.mockImplementation((chain) => ({ ...plain(chain), parseSecret }) as ReturnType<typeof plain>);
    const back = await call<Wallet>("POST", "/api/wallets", { mode: "import", chain: "ethereum", label: "Back", privateKey });
    expect(back).toMatchObject({ status: 200, body: { id: w.eth.id, address: w.eth.address, label: "Back", hasKey: true, enabled: true } });
    expect(await statistics()).toEqual(before);
    expect((await call<{ privateKey: string }>("POST", `/api/wallets/${w.eth.id}/reveal`, { password: PASSWORD })).body.privateKey).toBe(privateKey);
    const row = (await call<Wallet[]>("GET", "/api/wallets")).body.find((x) => x.id === w.eth.id);
    expect(row?.use?.before.map((b) => b.name)).toEqual(["Lanes"]);
    // A deposit of the time before is known, so a scan that reads it again credits nobody.
    const { items } = store().listDeposits({ walletId: w.eth.id, limit: 1, offset: 0 });
    const { id: _id, detectedAt: _at, ...seen } = items[0]!;
    expect(store().insertDeposit(seen)).toBeNull();
    expect((await call("POST", "/api/wallets", { mode: "import", chain: "ethereum", label: "Twice", privateKey })).body.error).toBe("duplicate");
  });

  it("comes back from a backup under its own id", async () => {
    const backup = (await call<VaultBackup>("POST", "/api/vault/backup", { password: PASSWORD })).body;
    await close(w.strategy.id);
    await ok(remove("wallets", w.eth.id));
    await ok(call("POST", "/api/vault/restore", { backup, password: PASSWORD }));
    expect(store().getWallet(w.eth.id)).toMatchObject({ address: w.eth.address, keySource: "seed", hdIndex: w.eth.hdIndex });
    await ok(call("POST", `/api/wallets/${w.eth.id}/reveal`, { password: PASSWORD }));
  });
});

describe("history.onRemove", () => {
  it("is keep on an install that never saw it, and only the owner changes it", async () => {
    store().setKv("settings", { tradingMode: "paper" });
    expect((await call<Settings>("GET", "/api/settings")).body.history).toEqual({ onRemove: "keep" });
    const { secret } = (await call<{ secret: string }>("POST", "/api/api-keys", { name: "agent", scope: "full", password: PASSWORD })).body;
    expect((await call("PATCH", "/api/settings/history", { onRemove: "erase" }, secret)).status).toBe(403);
    await call("PATCH", "/api/settings", { history: { onRemove: "erase" } }, secret);
    expect(store().getSettings().history).toEqual({ onRemove: "keep" });
    await setHistory("erase");
    expect(store().getSettings().history).toEqual({ onRemove: "erase" });
  });

  it("an API key deletes a closed strategy and a basket while history is kept, never when that erases it", async () => {
    const { secret } = (await call<{ secret: string }>("POST", "/api/api-keys", { name: "agent", scope: "admin", password: PASSWORD })).body;
    await close(w.strategy.id);
    await setHistory("erase");
    for (const url of [`/api/strategies/${w.strategy.id}`, `/api/baskets/${basketId}`])
      expect(await call("DELETE", url, undefined, secret)).toMatchObject({ status: 403, body: { error: "owner_required" } });
    await setHistory("keep");
    for (const url of [`/api/strategies/${w.strategy.id}`, `/api/baskets/${basketId}`]) await ok(call("DELETE", url, undefined, secret));
    expect(count("executions")).toBe(2);
  });

  it("erase: refuses what the limits of the last 24 hours count", async () => {
    await close(w.strategy.id);
    await setHistory("erase");
    const { buy } = bought(w.strategy.id, w.eth, ETH_TOKEN, 100, 20, daysAgo(0.2));
    for (const [what, id] of [
      ["wallets", w.eth.id],
      ["strategies", w.strategy.id],
    ] as const)
      expect(await remove(what, id)).toMatchObject({ status: 409, body: { error: "counted_in_limits" } });
    expect(store().getWallet(w.eth.id)?.secret).toBeInstanceOf(Uint8Array);
    store().db.prepare("UPDATE executions SET updated_at = ? WHERE id = ?").run(daysAgo(1.1), buy);
    await ok(remove("wallets", w.eth.id));
  });

  it("erase: a wallet's purchases, kept stablecoins and deposits go; what the strategy did on its other wallet stays, its books in order", async () => {
    await close(w.strategy.id);
    await setHistory("erase");
    const [deposit] = store().listDeposits({ walletId: w.eth.id, limit: 1, offset: 0 }).items;
    await ok(remove("wallets", w.eth.id));
    for (const table of ["executions", "deposits", "credits"]) expect([count(table, `wallet_id = '${w.eth.id}'`), count(table)], table).toEqual([0, 1]);
    expect(count("batches")).toBe(1);
    const { buys, positions } = (await call<Portfolio>("GET", "/api/portfolio")).body;
    expect(buys).toEqual({ live: 2, paper: 0 });
    expect(positions.map((p) => [p.address, p.boughtUsd]).sort()).toEqual([
      [BSC_TOKEN, 35],
      [CASH, 5],
    ]);
    expect(reconcileStrategy(store(), w.strategy.id)).toMatchObject({ balanced: true });
    // Read again by a scan of the same address, the old deposit is nobody's new money.
    const { id: _id, detectedAt: _at, ...seen } = deposit!;
    expect(store().insertDeposit(seen)).toBeNull();
    expect(store().insertDeposit({ ...seen, txHash: "0xnew" })).not.toBeNull();
  });

  it("erase: a strategy's history goes, not what other strategies did nor whose wallet it was", async () => {
    // Two strategies had the wallet, and a deposit was shared by both.
    const db = store().db;
    const other = "other";
    const own = db.prepare("SELECT * FROM strategies WHERE id = ?").get(w.strategy.id) as { config: string };
    await close(w.strategy.id);
    db.prepare(
      "INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at) VALUES (?, ?, 'ethereum', 'Other', 0, ?, ?, ?)",
    ).run(other, w.eth.id, own.config, daysAgo(9), daysAgo(9));
    db.prepare("INSERT INTO wallet_leases (wallet_id, strategy_id, shared, leased_at, leased_height) VALUES (?, ?, 0, ?, 0)").run(w.eth.id, other, daysAgo(9));
    const theirs = bought(other, w.eth, ETH_TOKEN, 100, 20);
    const shared = bought(w.strategy.id, w.eth, ETH_TOKEN, 50, 10);
    store().addCredit({ strategyId: "other", walletId: w.eth.id, depositId: shared.deposit.id, asset: shared.deposit.asset, amount: "1", note: null });
    await setHistory("erase");
    await ok(remove("strategies", w.strategy.id));
    expect(db.prepare("SELECT id FROM executions").all()).toEqual([{ id: theirs.buy }]);
    expect(
      store()
        .listDeposits({ limit: 9, offset: 0 })
        .items.map((d) => d.id)
        .sort(),
    ).toEqual([theirs.deposit.id, shared.deposit.id].sort());
    expect([count("batches"), count("credits")]).toEqual([1, 2]);
    // A key bound to the other strategy still can't reach the free money of a wallet a foreign strategy bought on.
    expect(leasesOf(store().db, w.eth.id).map((l) => l.strategyId)).toEqual([w.strategy.id, other]);
    expect(walletIsOf(store(), [other], w.eth.id)).toBe(false);
    expect((await call<Wallet[]>("GET", "/api/wallets")).body.find((x) => x.id === w.eth.id)?.use?.before).toEqual([]);
    // The shared deposit is not picked up as if nobody had taken anything of it.
    db.prepare("DELETE FROM credits WHERE deposit_id = ?").run(shared.deposit.id);
    expect(missedDeposits(store(), store().getStrategy(other)!, daysAgo(9), 9 * 86_400)).toEqual([]);
    expect((await call<Portfolio>("GET", "/api/portfolio")).body.strategies.map((s) => s.name)).toEqual(["Other"]);
  });

  it("erase: a transfer between two wallets stays in balance whichever of them goes first", async () => {
    moved();
    await close(w.strategy.id);
    await setHistory("erase");
    expect(balanced()).toBe(true);
    const undo = store().db;
    for (const [first, second] of [
      [w.eth, w.bsc],
      [w.bsc, w.eth],
    ] as const) {
      undo.exec("SAVEPOINT both");
      await ok(remove("wallets", first.id));
      expect([count("bridge_ops"), balanced()], first.chain).toEqual([1, true]);
      await ok(remove("wallets", second.id));
      expect([count("bridge_ops"), count("credits"), balanced()], second.chain).toEqual([0, 0, true]);
      undo.exec("ROLLBACK TO both; RELEASE both");
    }
  });

  it("erase: of two strategies that shared money, the one that stays keeps its books in order", async () => {
    const db = store().db;
    const [a, b] = [w.strategy.id, "other"];
    const asset = stable("ethereum", "USDC");
    const own = db.prepare("SELECT config FROM strategies WHERE id = ?").get(a) as { config: string };
    await close(a);
    db.prepare(
      "INSERT INTO strategies (id, wallet_id, chain, name, enabled, lifecycle, config, created_at, updated_at) VALUES (?, ?, 'ethereum', 'Other', 0, 'archived', ?, ?, ?)",
    ).run(b, w.eth.id, own.config, daysAgo(9), daysAgo(9));
    const credit = (strategyId: string, amount: string, spentBy: string, from: Partial<Parameters<ReturnType<typeof store>["addCredit"]>[0]> = {}) => {
      const id = `c${count("credits")}`;
      store().addCredit({ id, strategyId, walletId: w.eth.id, depositId: null, asset, amount, note: null, ...from });
      store().consumeCredits([id], spentBy);
    };
    // A deposit both took a part of, and a withdrawal that took both parts.
    const shared = depositOf(w.rig.app, w.eth, asset, 10n);
    const sent = work("withdraw", w.eth, { status: "confirmed", to: "0xhome" });
    for (const [id, amount] of [
      [a, "6"],
      [b, "4"],
    ] as const)
      credit(id, amount, `withdraw:${sent}`, { depositId: shared.id });
    // A pot that went from one to the other as it closed, both ways.
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      credit(from, "7", `transfer:${to}`, { depositId: depositOf(w.rig.app, w.eth, asset, 7n).id });
      credit(to, "7", `released:${to}`, { sourceStrategyId: from });
    }
    // A conversion in each pot: what it bought came in as the other coin.
    for (const id of [a, b]) {
      const { buy } = bought(id, w.eth, stable("ethereum", "USDT"), 20, 0);
      credit(id, "20", `released:${id}`, { asset: stable("ethereum", "USDT"), convertedFrom: buy });
    }
    expect([balanced(a), balanced(b)]).toEqual([true, true]);
    await setHistory("erase");
    for (const [gone, stays] of [
      [a, b],
      [b, a],
    ] as const) {
      db.exec("SAVEPOINT pair");
      await ok(remove("strategies", gone));
      expect(balanced(stays), gone).toBe(true);
      expect(count("credits", `strategy_id = '${stays}'`)).toBeGreaterThan(4);
      await ok(remove("wallets", w.eth.id));
      expect(balanced(stays), `${gone}, then the wallet`).toBe(true);
      db.exec("ROLLBACK TO pair; RELEASE pair");
    }
  });

  it("erase: a transfer whose arrival was never credited is still told after the wallet it went to is erased", async () => {
    moved(false);
    await close(w.strategy.id);
    await setHistory("erase");
    expect(balanced()).toBe(false);
    await ok(remove("wallets", w.eth.id));
    expect(balanced()).toBe(false);
  });

  it("erase: what our own transfers and buys delivered is no deposit to a scan that only gets there now", async () => {
    // Another strategy has the wallet the transfer was paid to (it shared it from before the first one had chains), and one gets a buy.
    const db = store().db;
    const own = db.prepare("SELECT config FROM strategies WHERE id = ?").get(w.strategy.id) as { config: string };
    const second = await deriveWallet(w.rig, "ethereum", "Second");
    for (const [id, wallet] of [
      ["shares", w.eth.id],
      ["receives", second.id],
    ] as const) {
      db.prepare("INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at) VALUES (?, ?, 'ethereum', ?, 1, ?, ?, ?)").run(
        id,
        wallet,
        id,
        own.config,
        daysAgo(9),
        daysAgo(9),
      );
      db.prepare("INSERT INTO wallet_leases (wallet_id, strategy_id, shared, leased_at, leased_height) VALUES (?, ?, 1, ?, 0)").run(wallet, id, daysAgo(9));
    }
    moved();
    const { buy } = bought(w.strategy.id, w.bsc, BSC_TOKEN, 20, 0);
    db.prepare("UPDATE executions SET chain = 'ethereum', wallet_id = ?, to_address = ?, tx_hash = '0xdelivered', txs = ? WHERE id = ?").run(
      w.eth.id,
      second.address,
      JSON.stringify([{ label: "swap", state: "confirmed", signed: { hash: "0xdelivered", raw: "0x" } }]),
      buy,
    );
    await close(w.strategy.id);
    await setHistory("erase");
    store().updateSettings({ maxDepositAgeSec: 30 * 86_400 });
    await ok(remove("strategies", w.strategy.id));

    const found = (txHash: string) => ({
      txHash,
      logIndex: 0,
      asset: stable("ethereum", "USDC"),
      amount: 29n,
      from: "0xfeed",
      height: 5n,
      timestamp: Date.now() - 3 * 86_400_000,
    });
    const arrived = { [w.eth.address]: [found("0xfill")], [second.address]: [found("0xdelivered"), found("0xreal")] };
    const get = vi.mocked(w.rig.app.chains.get);
    const plain = get.getMockImplementation()!;
    const scanDeposits = async (address: string) => ({ deposits: arrived[address] ?? [], cursor: "10" });
    get.mockImplementation((chain) => ({ ...plain(chain), getSafeHeight: async () => 10n, scanDeposits }) as unknown as ReturnType<typeof plain>);
    for (const id of [w.eth.id, second.id]) store().setCursor(id, "1");
    await w.rig.app.monitor.tick("ethereum");
    expect(db.prepare("SELECT strategy_id, deposit_id IS NOT NULL AS deposit FROM credits").all()).toEqual([{ strategy_id: "receives", deposit: 1 }]);
    expect(db.prepare("SELECT tx_hash FROM deposits").all()).toEqual([{ tx_hash: "0xreal" }]);
  });

  it("erase: a wallet leaves what it delivered to another wallet of ours too, not what the owner sent there", async () => {
    const second = await deriveWallet(w.rig, "ethereum", "Second");
    const [delivered, sent] = [
      work("forward", w.eth, { status: "confirmed", to: second.address }),
      work("withdraw", w.eth, { status: "confirmed", to: second.address }),
    ];
    for (const id of [delivered, sent]) store().db.prepare("UPDATE executions SET tx_hash = ? WHERE id = ?").run(`0x${id}`, id);
    await close(w.strategy.id);
    await setHistory("erase");
    await ok(remove("wallets", w.eth.id));
    expect(store().db.prepare("SELECT tx_hash FROM erased_deposits WHERE wallet_id = ?").all(second.id)).toEqual([{ tx_hash: `0x${delivered}` }]);
  });

  it("erase: a basket's row goes too", async () => {
    await close(w.strategy.id);
    await setHistory("erase");
    await ok(remove("baskets", basketId));
    expect(count("baskets")).toBe(0);
  });
});
