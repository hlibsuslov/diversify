import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeOp, Strategy } from "@diversify/shared";
import { getBridgeOp, type BridgeOpRow } from "../../src/db/bridge-store.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { FakeRelay, ethUsdc, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";
import { depositOf } from "./rig.ts";

// ADR 0005 over HTTP: the owner approves a strategy's first lane transfer once; an API key never approves one or toggles a switch.

type Err = { error: string; message: string };

let w: LaneWorld;
let relay: FakeRelay;
let funder: LaneFunder;
let clock: { now: number };

const store = () => w.rig.app.store;
const op = (id: string): BridgeOpRow => getBridgeOp(store(), id)!;
const approvals = () => store().db.prepare("SELECT * FROM lane_approvals").all() as Record<string, unknown>[];
const owed = () =>
  store()
    .openCredits(w.strategy.id)
    .filter((c) => c.reservedForLane !== null);

async function call<T>(method: "GET" | "POST" | "PATCH", url: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await w.rig.server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}
async function apiKey(scope: "read" | "control" | "admin"): Promise<Record<string, string>> {
  const res = await call<{ secret: string }>("POST", "/api/api-keys", { name: `${scope} agent`, scope });
  return { authorization: `Bearer ${res.body.secret}` };
}

/** A deposit, then the funder's round: the strategy's first live transfer, proposed. */
async function proposal(): Promise<BridgeOpRow> {
  planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(40)));
  const [r] = await funder.tick();
  if (r?.outcome !== "proposed") throw new Error(`not proposed: ${JSON.stringify(r)}`);
  return op(r.opId);
}
const approve = (o: BridgeOpRow, headers: Record<string, string> = {}) =>
  call<BridgeOp & Err>("POST", `/api/crosschain/bridges/${o.id}/approve`, { planHash: o.planHash, confirm: true }, headers);

beforeEach(async () => {
  w = await laneWorld();
  store().db.prepare("DELETE FROM lane_approvals").run();
  // The server's own switch for live trading (DIVERSIFY_ALLOW_LIVE), as on a live install.
  Object.assign(w.rig.app.config, { allowLive: true });
  clock = { now: Date.now() };
  relay = new FakeRelay();
  relay.now = () => clock.now;
  funder = new LaneFunder({
    store: store(),
    prices: w.rig.app.prices,
    chains: w.rig.app.chains,
    scheduler: w.rig.app.scheduler,
    vault: { unlocked: true },
    bus: w.rig.app.bus,
    config: { allowLive: true },
    relay,
    now: () => clock.now,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  return w.rig.close();
});

describe("approving a proposal", () => {
  it("is refused to an API key of any scope: nothing is recorded", async () => {
    const p = await proposal();
    for (const scope of ["read", "control", "admin"] as const) expect((await approve(p, await apiKey(scope))).status, scope).toBe(403);
    expect(op(p.id).state).toBe("PLANNED");
    expect(approvals()).toHaveLength(0);
  });

  it("by the owner records the approval and approves the transfer, audited; the next transfers start by policy", async () => {
    const p = await proposal();
    const res = await approve(p);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ state: "APPROVED", approvedBy: "local" });
    expect(approvals()).toEqual([
      expect.objectContaining({
        strategy_id: w.strategy.id,
        op_id: p.id,
        approved_by: "local",
        lanes_hash: p.plan.lane!.lanesHash,
        policy_hash: p.plan.lane!.policyHash,
      }),
    ]);
    const [audit] = store().listEvents({ type: "lanes.approved", limit: 5 });
    expect(audit?.data).toMatchObject({ by: "local", strategyId: w.strategy.id, operationId: p.id, lanesHash: p.plan.lane!.lanesHash });

    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(40)));
    clock.now += 61_000;
    expect(await funder.tick()).toMatchObject([{ outcome: "started", paper: false }]);
  });

  it("after the policy changed ends the proposal with its money owed again: 409, nothing recorded", async () => {
    const p = await proposal();
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, maxInTransitUsd: 400 } });
    const res = await approve(p);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("policy_changed");
    expect(op(p.id).state).toBe("FAILED");
    expect(owed()).toHaveLength(1);
    expect(approvals()).toHaveLength(0);
  });

  it("on a stale quote records NO approval: the proposal ends with nothing sent, and a fresh quote is proposed again", async () => {
    const p = await proposal();
    clock.now += 11 * 60_000;
    store()
      .db.prepare("UPDATE bridge_ops SET plan = json_set(plan, '$.lane.quote.quotedAt', ?) WHERE id = ?")
      .run(Date.now() - 11 * 60_000, p.id);
    const res = await approve(p);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe("quote_expired");
    expect(op(p.id)).toMatchObject({ state: "FAILED", sourceTxs: [], approvedBy: null });
    expect(approvals()).toHaveLength(0);
    expect(owed()).toHaveLength(1);
    expect(store().listEvents({ type: "lanes.proposal_expired", limit: 5 })).toHaveLength(1);
    // Not the owner's "Not now": the funder proposes again at once, with a fresh quote.
    expect(await funder.tick()).toMatchObject([{ outcome: "proposed" }]);
  });

  it("on a quote that no longer passes for another reason ends the proposal unsent: its money owed again, a fresh proposal next round", async () => {
    const p = await proposal();
    // A quote whose transaction no longer matches the transfer (bent by the provider, or stale in another way).
    store().db.prepare("UPDATE bridge_ops SET plan = json_set(plan, '$.lane.quote.raw', json('{}')) WHERE id = ?").run(p.id);
    const res = await approve(p);
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe("quote_refused");
    expect(op(p.id)).toMatchObject({ state: "FAILED", sourceTxs: [], approvedBy: null });
    expect(approvals()).toHaveLength(0);
    expect(owed()).toHaveLength(1);
    expect(await funder.tick()).toMatchObject([{ outcome: "proposed" }]);
  });

  it("is refused while live trading is off", async () => {
    const p = await proposal();
    store().updateSettings({ tradingMode: "paper" });
    const res = await approve(p);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("not_live");
    expect(approvals()).toHaveLength(0);
  });

  it("is refused with a plan hash that is not the proposal's", async () => {
    const p = await proposal();
    const res = await call<Err>("POST", `/api/crosschain/bridges/${p.id}/approve`, { planHash: "x".repeat(64), confirm: true });
    expect(res.status).toBe(409);
    expect(approvals()).toHaveLength(0);
  });
});

describe("the owner's answer to a proposal", () => {
  // Without it the strategy's other transfers, or the fresh proposal, waited for the funder's next 30 s tick.
  const woken = () => vi.spyOn(w.rig.app.laneFunder, "wake");

  it("wakes the funder when it approves", async () => {
    const p = await proposal();
    const wake = woken();
    expect((await approve(p)).status).toBe(200);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it("wakes the funder when the proposal ended instead (a stale quote): a fresh one follows now", async () => {
    const p = await proposal();
    store()
      .db.prepare("UPDATE bridge_ops SET plan = json_set(plan, '$.lane.quote.quotedAt', ?) WHERE id = ?")
      .run(Date.now() - 11 * 60_000, p.id);
    const wake = woken();
    expect((await approve(p)).body.error).toBe("quote_expired");
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('wakes the funder on "Not now": the money is owed again and the books are settled', async () => {
    const p = await proposal();
    const wake = woken();
    expect((await call<BridgeOp>("POST", `/api/crosschain/bridges/${p.id}/cancel`)).body.state).toBe("FAILED");
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it("wakes nobody for a key that may not answer", async () => {
    const p = await proposal();
    const key = await apiKey("admin");
    const wake = woken();
    expect((await approve(p, key)).status).toBe(403);
    expect((await call("POST", `/api/crosschain/bridges/${p.id}/cancel`, undefined, key)).status).toBe(403);
    expect(wake).not.toHaveBeenCalled();
  });
});

describe("the strategy's switch", () => {
  const url = () => `/api/strategies/${w.strategy.id}/lane-transfers`;

  it("is the owner's: an API key of any scope gets 403 and changes nothing", async () => {
    for (const scope of ["read", "control", "admin"] as const) expect((await call("PATCH", url(), { on: false }, await apiKey(scope))).status, scope).toBe(403);
    expect(store().getStrategy(w.strategy.id)?.laneTransfers).toBe(true);
  });

  it("is turned off and on by the owner, audited with before and after, and shown on the strategy", async () => {
    const off = await call<Strategy>("PATCH", url(), { on: false });
    expect(off.status).toBe(200);
    expect(off.body.laneTransfers).toBe(false);
    expect(store().getStrategy(w.strategy.id)?.laneTransfers).toBe(false);
    const [audit] = store().listEvents({ type: "strategy.lane_transfers", limit: 5 });
    expect(audit?.data).toMatchObject({ by: "local", strategyId: w.strategy.id, before: true, after: false });
    expect((await call<Strategy>("PATCH", url(), { on: true })).body.laneTransfers).toBe(true);
    expect((await call<Strategy>("GET", `/api/strategies/${w.strategy.id}`)).body.laneTransfers).toBe(true);
  });

  it("refuses an unknown strategy and a wrong body", async () => {
    expect((await call("PATCH", "/api/strategies/nope/lane-transfers", { on: false })).status).toBe(404);
    expect((await call("PATCH", url(), { on: "no" })).status).toBe(400);
  });
});

describe("the strategy's lanes while a proposal waits", () => {
  it("show its money as owed, waiting for the owner's approval", async () => {
    await proposal();
    const s = (await call<Strategy>("GET", `/api/strategies/${w.strategy.id}`)).body;
    const bsc = s.state.lanes.find((l) => l.chain === "bsc");
    expect(bsc?.owed).toEqual([expect.objectContaining({ usd: 16, reason: expect.stringMatching(/your approval/) })]);
  });
});
