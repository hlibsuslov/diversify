import type { Strategy } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyRelayQuote } from "../../src/chains/relay/checks.ts";
import type { RelayQuote } from "../../src/chains/relay/schema.ts";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import { SourceRefusal } from "../../src/engine/bridge-cctp.ts";
import { RelayBridgeAdapter } from "../../src/engine/bridge-relay.ts";
import { approveLaneProposal } from "../../src/engine/lane-approval.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { originGas } from "../../src/engine/lane-gas.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { expectedFor, fixture } from "../relay/fixtures.ts";
import { ethUsdc, FakeRelay, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";
import { depositOf } from "./rig.ts";

// The bridge fee limit covers everything a move costs: what the quote keeps and the network fee the source wallet pays (ADR 0011).

describe("the quote check", () => {
  const f = fixture("ethereum-usdt-to-bsc-usdc-10");
  const gas = Number((f.response as { fees: { gas: { amountUsd: string } } }).fees.gas.amountUsd);
  const quoteCost = async () => {
    const v = await verifyRelayQuote(f.response, expectedFor(f, { maxFeePct: 0.0001 }));
    if (v.ok) throw new Error("expected a refusal");
    return v;
  };

  it("counts the network fee the quote itself names", async () => {
    const { costPct } = await quoteCost();
    // $10 moves, so a dollar is 10%: without the fee the same quote costs that much less.
    const bare = (costPct ?? 0) - gas * 10;
    expect(bare).toBeGreaterThan(0);
    expect(await verifyRelayQuote(f.response, expectedFor(f, { maxFeePct: bare + (gas * 10) / 2 }))).toMatchObject({ ok: false, code: "fee_over_limit" });
    expect((await verifyRelayQuote(f.response, expectedFor(f, { maxFeePct: (costPct ?? 0) + 0.001 }))).ok).toBe(true);
  });

  it("takes our own estimate where it is the larger, and refuses a fee that is not a number", async () => {
    const { costPct } = await quoteCost();
    const roomy = { maxFeePct: (costPct ?? 0) + 0.001 };
    expect(await verifyRelayQuote(f.response, expectedFor(f, { ...roomy, ownGasUsd: gas + 0.01 }))).toMatchObject({ ok: false, code: "fee_over_limit" });
    const ok = await verifyRelayQuote(f.response, expectedFor(f, { ...roomy, ownGasUsd: gas / 2 }));
    expect(ok).toMatchObject({ ok: true, networkFeeUsd: gas });
    expect((await verifyRelayQuote(f.response, expectedFor(f, { ...roomy, ownGasUsd: Number.NaN }))).ok).toBe(false);
  });
});

describe("a Solana quote's own fee", () => {
  it("counts in the cost as it will be signed: the signature and the priority fee", async () => {
    const f = fixture("solana-usdc-to-bsc-usdt-10");
    const budget = (data: number[]) => (q: RelayQuote) => {
      const item = (q.steps[0] as unknown as { items: { data: { instructions: unknown[] } }[] }).items[0]!;
      item.data.instructions.unshift({ programId: "ComputeBudget111111111111111111111111111111", keys: [], data: Buffer.from(data).toString("hex") });
    };
    const le = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => Math.floor(n / 256 ** i) % 256);
    const q = structuredClone(f.response) as RelayQuote;
    budget([2, ...le(100_000, 4)])(q);
    budget([3, ...le(900_000, 8)])(q); // 90,000 lamports, under the cap of 100,000
    const v = await verifyRelayQuote(q, expectedFor(f, { maxFeePct: 5, coinUsd: 200 }));
    expect(v).toMatchObject({ ok: true, networkFeeUsd: expect.closeTo(0.019, 9) }); // 95,000 lamports at $200
    if (!v.ok) return;
    expect(await verifyRelayQuote(q, expectedFor(f, { maxFeePct: v.costPct - 0.01, coinUsd: 200 }))).toMatchObject({ ok: false, code: "fee_over_limit" });
  });
});

describe("a lane transfer", () => {
  let w: LaneWorld;
  let relay: FakeRelay;
  let clock = 0;
  /** What the source chain's coin fee is worth, USD, or null: can't be read. */
  let gasUsd: number | null = 0;
  /** What the stubbed chain asks for the approval and the deposit together (stubLaneChains). */
  const FEE_UNITS = 1_500;
  const store = () => w.rig.app.store;
  const funder = () =>
    new LaneFunder({
      store: store(),
      prices: w.rig.app.prices,
      chains: w.rig.app.chains,
      scheduler: w.rig.app.scheduler,
      vault: { unlocked: true },
      bus: w.rig.app.bus,
      config: { allowLive: true },
      relay,
      now: () => clock,
    });

  beforeEach(async () => {
    w = await laneWorld();
    relay = new FakeRelay();
    clock = Date.now();
    gasUsd = 0;
    const real = vi.mocked(w.rig.app.prices.valueUsd).getMockImplementation()!;
    vi.mocked(w.rig.app.prices.valueUsd).mockImplementation(async (chain, asset, amount) =>
      asset !== "native" ? real(chain, asset, amount) : gasUsd === null ? null : (Number(amount) / FEE_UNITS) * (gasUsd || 1e-9),
    );
    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(40))); // $16 owed: the limit is 8 cents
  });
  afterEach(() => w.rig.close());

  it("waits when the network fee takes it over the limit, and says the full cost", async () => {
    gasUsd = 0.07; // and the quote keeps 0.1%, 1.6 cents
    await funder().tick();
    expect(listBridgeOps(store())).toHaveLength(0);
    const s = (await w.rig.call<Strategy>("GET", `/api/strategies/${w.strategy.id}`)).body;
    expect(store().getKv(`lane-waits:${s.id}`)).toMatchObject({
      [Object.keys(store().getKv<object>(`lane-waits:${s.id}`)!)[0]!]: { wait: { code: "fee", costUsd: expect.closeTo(0.086, 5) } },
    });
    gasUsd = 0.05; // fits, but not with the room a signature needs over a floating base fee: it would never be signed
    clock += 11 * 60_000;
    expect(await funder().tick()).toMatchObject([{ outcome: "waiting", reason: expect.stringMatching(/too close/) }]);
    gasUsd = 0.03;
    clock += 11 * 60_000;
    expect(await funder().tick()).toMatchObject([{ outcome: "started" }]);
    expect(listBridgeOps(store())[0]?.plan.lane?.quote.networkFeeUsd).toBeCloseTo(0.03, 9);
    expect(listBridgeOps(store())[0]?.plan.lane?.quote).toMatchObject({ costUsd: expect.closeTo(0.046, 5), costPct: expect.closeTo(0.2875, 3) });
  });

  it("counts no approval when the quote has none: the allowance is there already", async () => {
    gasUsd = 0.047; // with an approval too close to the limit (above); the deposit alone leaves room for twice its fee
    const quote = relay.quote.bind(relay);
    relay.quote = async (move) => {
      const r = await quote(move);
      return { ...r, quote: { ...r.quote, steps: r.quote.steps.filter((s) => s.id !== "approve") } };
    };
    store().db.prepare("DELETE FROM lane_approvals").run();
    expect(await funder().tick()).toMatchObject([{ outcome: "proposed" }]);
    const op = listBridgeOps(store())[0]!;
    expect(op.plan.lane?.quote.networkFeeUsd).toBeLessThan(0.047);
    // The owner's approval and the signature count the same: at a price where only the approval's gas would take it over, both pass.
    gasUsd = 0.07;
    const { chains, prices, bus } = w.rig.app;
    await approveLaneProposal({ store: store(), config: { allowLive: true }, bus, chains, prices, now: () => clock }, op.id, op.planHash, "o", null);
    const adapter = new RelayBridgeAdapter({ store: store(), chains, client: relay, prices, now: () => clock });
    expect(await adapter.nextSourceTx(op, { source: w.eth.address, dest: w.bsc.address } as never)).toMatchObject({ label: "deposit" });
  });

  it("asks for no quote while the network fee can't be read: unknown is not free", async () => {
    gasUsd = null;
    expect(await funder().tick()).toMatchObject([{ outcome: "waiting", reason: expect.stringMatching(/network fee.*can't be read/) }]);
    expect(relay.asked).toHaveLength(0);
    vi.mocked(w.rig.app.prices.valueUsd).mockResolvedValue(1);
    const broken = { get: () => ({ estimateSwapFee: () => Promise.reject(new Error("rpc")) }) } as never;
    expect(await originGas({ chains: broken, prices: w.rig.app.prices }, "ethereum", ethUsdc())).toBeNull();
  });

  it("isn't started when the smallest deposit that counts was raised while the quote was read", async () => {
    relay.during = () => void store().db.prepare("UPDATE strategies SET config = json_set(config, '$.minDepositUsd', 100) WHERE id = ?").run(w.strategy.id);
    expect(await funder().tick()).toMatchObject([{ outcome: "waiting", reason: expect.stringMatching(/smallest deposit/) }]);
    expect(listBridgeOps(store())).toHaveLength(0);
    relay.during = null;
    clock += 11 * 60_000;
    await funder().tick();
    expect(listBridgeOps(store())).toHaveLength(0); // set aside as too small
  });

  it("is never costed at a price that is old or zero", async () => {
    vi.mocked(w.rig.app.prices.limitValueUsd).mockResolvedValue(null); // older than 15 minutes, or not above zero (prices.ts)
    expect(await funder().tick()).toMatchObject([{ outcome: "waiting", reason: expect.stringMatching(/can't be read/) }]);
    expect(relay.asked).toHaveLength(0);
    expect(listBridgeOps(store())).toHaveLength(0);
  });

  it("can't be approved on a quote that went stale while the fee was being read", async () => {
    store().db.prepare("DELETE FROM lane_approvals").run();
    await funder().tick();
    const op = listBridgeOps(store())[0]!;
    const { chains, prices, bus } = w.rig.app;
    const real = vi.mocked(prices.limitValueUsd).getMockImplementation()!;
    vi.mocked(prices.limitValueUsd).mockImplementation(async (...a) => {
      clock += 30 * 60_000;
      return real(...a);
    });
    await expect(
      approveLaneProposal({ store: store(), config: { allowLive: true }, bus, chains, prices, now: () => clock }, op.id, op.planHash, "o", null),
    ).rejects.toMatchObject({ code: "quote_expired" });
    expect(listBridgeOps(store())[0]?.approvedAt ?? null).toBeNull();
  });

  it("each EVM transaction may pay what the limit leaves after the quote and the other one, at a fee read right then", async () => {
    gasUsd = 0.03;
    expect(await funder().tick()).toMatchObject([{ outcome: "started" }]);
    const op = listBridgeOps(store())[0]!;
    const driver = w.rig.app.chains.get("ethereum");
    const fresh: unknown[] = [];
    driver.estimateDeliveryFee = async (_asset, _level, opts) => (fresh.push(opts), 1_000n);
    vi.mocked(w.rig.app.chains.get).mockReturnValue(driver);
    const adapter = new RelayBridgeAdapter({ store: store(), chains: w.rig.app.chains, client: relay, prices: w.rig.app.prices, now: () => clock });
    const tx = await adapter.nextSourceTx(op, { source: w.eth.address, dest: w.bsc.address } as never);
    expect(fresh).toEqual([{ fresh: true }]);
    // 8 cents less the quote's 1.6 are 3,200 of the stub's units at 3 cents per 1,500; the deposit will need room for twice its 1,000.
    expect(tx).toMatchObject({ label: "approve" });
    expect(Number(tx?.maxFee)).toBeCloseTo(1_200, -2);
    // A quote without an approval (the allowance is there already) leaves the deposit all of it.
    const bare = { ...op, plan: { ...op.plan, lane: { ...op.plan.lane!, quote: { ...op.plan.lane!.quote } } } };
    const q = structuredClone(bare.plan.lane.quote.raw) as RelayQuote;
    q.steps = q.steps.filter((s) => s.id !== "approve");
    bare.plan.lane.quote.raw = q;
    const deposit = await adapter.nextSourceTx(bare, { source: w.eth.address, dest: w.bsc.address } as never);
    expect(deposit).toMatchObject({ label: "deposit" });
    expect(Number(deposit?.maxFee)).toBeCloseTo(3_200, -2);
  });

  it("can't be approved by the owner over the limit either; a fee that can't be read keeps the proposal", async () => {
    store().db.prepare("DELETE FROM lane_approvals").run();
    expect(await funder().tick()).toMatchObject([{ outcome: "proposed" }]);
    const op = listBridgeOps(store())[0]!;
    const { chains, prices, bus } = w.rig.app;
    const approve = () =>
      approveLaneProposal({ store: store(), config: { allowLive: true }, bus, chains, prices, now: () => clock }, op.id, op.planHash, "o", null);
    gasUsd = null;
    await expect(approve()).rejects.toMatchObject({ code: "fee_unknown" });
    expect(listBridgeOps(store())[0]?.state).toBe("PLANNED");
    gasUsd = 0.07;
    await expect(approve()).rejects.toMatchObject({ code: "quote_refused" });
    expect(listBridgeOps(store())[0]?.state).toBe("FAILED");
  });

  it("is held to it again before the signature: over it nothing is signed, unread it is only tried again", async () => {
    expect(await funder().tick()).toMatchObject([{ outcome: "started" }]);
    const op = listBridgeOps(store())[0]!;
    const adapter = new RelayBridgeAdapter({ store: store(), chains: w.rig.app.chains, client: relay, prices: w.rig.app.prices, now: () => clock });
    const next = () => adapter.nextSourceTx(op, { source: w.eth.address, dest: w.bsc.address } as never);
    expect((await next())?.label).toBe("approve");
    gasUsd = 0.07;
    await expect(next()).rejects.toThrow(SourceRefusal);
    gasUsd = null;
    const unread = await next().catch((e: unknown) => e);
    expect(unread).toBeInstanceOf(Error);
    expect(unread).not.toBeInstanceOf(SourceRefusal);
  });
});
