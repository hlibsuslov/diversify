import { DEFAULT_CROSS_CHAIN } from "@diversify/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BridgeOpRow, getBridgeOp, transitionBridgeOp } from "../../src/db/bridge-store.ts";
import { BridgeError } from "../../src/engine/bridge.ts";
import { VaultLockedError } from "../../src/vault/vault.ts";
import { type World, attestedMessage, world } from "./harness.ts";
import { AMOUNT, DST, DST_KEY, SRC_KEY, burnMessage } from "./helpers.ts";

// The edges of the stepper: waiting, odd answers, refusals and races. The path from approval to delivery is in bridge.test.ts.

const TOKEN = "0x4444444444444444444444444444444444444444";
const make = async (w: World, buy = true) => {
  w.store.upsertTokenSeed({
    chain: DST_KEY,
    address: TOKEN,
    symbol: "NVDAX",
    name: "NVIDIA xStock",
    decimals: 8,
    logoUrl: null,
    source: "test",
    verified: true,
    tags: [],
  });
  return w.engine.create(
    { sourceWalletId: w.source.id, destWalletId: w.dest.id, amount: AMOUNT.toString(), ...(buy ? { buy: { token: TOKEN } } : {}) },
    "owner",
  );
};
const approved = async (w: World, buy = true) => {
  const planned = await make(w, buy);
  return w.engine.approve(planned.id, planned.planHash, "owner");
};
const op = (w: World, id: string): BridgeOpRow => getBridgeOp(w.store, id)!;
const stepOnce = async (w: World, id: string) => {
  await w.engine.step(op(w, id));
  return op(w, id);
};
const attest = (w: World, message = attestedMessage()) => {
  w.circle.messages = [{ message, attestation: "0xfeed", eventNonce: "1", status: "complete" }];
};
let current: World | null = null;
const fresh = (opts?: Parameters<typeof world>[0]) => {
  current = world(opts);
  return current;
};
afterEach(() => {
  current?.store.db.close();
  current = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Burn signed and confirmed, receipts readable: the operation is at SOURCE_CONFIRMED. */
async function burned(w: World, buy = false): Promise<BridgeOpRow> {
  w.src.allowance = AMOUNT;
  const a = await approved(w, buy);
  await stepOnce(w, a.id);
  w.src.confirm(w.src.last().hash);
  w.src.receipts.set(w.src.last().hash, { state: "confirmed", messages: [burnMessage()], blockNumber: 1n });
  return stepOnce(w, a.id);
}
/** Attested, mint signed. */
async function minting(w: World, buy = false): Promise<BridgeOpRow> {
  const a = await burned(w, buy);
  await stepOnce(w, a.id);
  attest(w);
  await stepOnce(w, a.id);
  return stepOnce(w, a.id);
}

describe("planning: what is refused", () => {
  it("refuses a disabled wallet, a destination that can't pay for the purchase, a missing quote, a purchase of the USDC itself, an unknown chain", async () => {
    const w = fresh();
    w.store.updateWallet(w.dest.id, { enabled: false });
    await expect(make(w)).rejects.toMatchObject({ code: "wallet_disabled" });
    w.store.updateWallet(w.dest.id, { enabled: true });
    w.store.setWalletSecret(w.dest.id, null);
    await expect(make(w)).rejects.toMatchObject({ code: "cannot_sign" });
    await expect(make(w, false)).resolves.toMatchObject({ state: "PLANNED" }); // bridge only needs no key on the destination
    w.store.setWalletSecret(w.dest.id, new Uint8Array([4, 5, 6]));
    await expect(
      w.engine.create({ sourceWalletId: w.source.id, destWalletId: w.dest.id, amount: AMOUNT.toString(), buy: { token: DST.usdc } }, "owner"),
    ).rejects.toMatchObject({ code: "bad_buy" });
    const bsc = w.store.insertWallet({
      id: "w-bsc",
      chain: "bsc",
      address: "0x8888888888888888888888888888888888888888",
      label: "Bsc",
      role: "deposit",
      secret: new Uint8Array([1]),
    });
    await expect(w.engine.create({ sourceWalletId: w.source.id, destWalletId: bsc.id, amount: "1" }, "owner")).rejects.toMatchObject({ code: "no_route" });
    // Circle lists no fee for the route.
    const original = w.circle.fetch;
    w.circle.fetch = async (url) => (url.includes("/fees/") ? { ok: false, status: 400, json: async () => ({}), text: async () => "{}" } : original(url));
    await expect(make(w)).rejects.toMatchObject({ code: "no_quote" });
  });

  it("refuses resume, cancel and re-quote where they don't apply, and an unknown operation", async () => {
    const w = fresh();
    const planned = await make(w);
    expect(() => w.engine.resume(planned.id, "owner")).toThrow(expect.objectContaining({ code: "bad_state" }));
    expect(() => w.engine.requote(planned.id, { keep: true }, "owner")).toThrow(expect.objectContaining({ code: "bad_state" }));
    expect(() => w.engine.cancel("nope", "owner")).toThrow(expect.objectContaining({ code: "not_found" }));
    await expect(w.engine.approve("nope", "x", "owner")).rejects.toBeInstanceOf(BridgeError);
  });

  it("describes what can be bridged where, and with the flag as it is", () => {
    const w = fresh({ enabled: false, table: false });
    const caps = w.engine.capabilities();
    expect(caps.enabled).toBe(false);
    const pairs = caps.adapters[0]!.pairs;
    expect(pairs.find((p) => p.from === "ethereum" && p.to === "bsc")).toMatchObject({ supported: false });
    expect(pairs.some((p) => p.from === "ethereum" && p.to === "sepolia")).toBe(false);
  });
});

describe("the source leg at its edges", () => {
  it("signs the approval again when it expired, and gives up after three expired ones, with nothing burned", async () => {
    const w = fresh();
    const a = await approved(w);
    for (let round = 1; round <= 3; round++) {
      await stepOnce(w, a.id); // signs an approval
      expect(w.src.signed).toHaveLength(round);
      w.src.statuses.set(w.src.last().hash, { state: "expired" });
      for (let i = 0; i < 3; i++) {
        await stepOnce(w, a.id);
        w.clock.now += 20_000;
      }
      expect(op(w, a.id).sourceTxs[round - 1]!.state).toBe("expired");
      if (round < 3) expect(op(w, a.id).note).toMatch(/approval expired/);
    }
    const done = await stepOnce(w, a.id);
    expect(done).toMatchObject({ state: "FAILED" });
    expect(done.error).toMatch(/kept expiring/);
  });

  it("waits when the approval is mined but the node doesn't show the allowance yet, then burns", async () => {
    const w = fresh();
    const a = await approved(w);
    await stepOnce(w, a.id);
    w.src.confirm(w.src.last().hash);
    await stepOnce(w, a.id); // the approval confirmed
    const waiting = await stepOnce(w, a.id); // allowance still 0
    expect(waiting).toMatchObject({ state: "SOURCE_SUBMITTED", attempts: 1 });
    expect(waiting.error).toMatch(/does not show the allowance/);
    w.src.allowance = AMOUNT;
    w.clock.now += 60_000;
    await stepOnce(w, a.id);
    expect(w.src.labels()).toEqual(["approve", "burn"]);
  });

  it("picks up a burn that was already confirmed when the process stopped, and waits for its receipt", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    await stepOnce(w, a.id);
    const record = op(w, a.id).sourceTxs[0]!;
    transitionBridgeOp(w.store, a.id, ["SOURCE_SUBMITTED"], { sourceTxs: [{ ...record, state: "confirmed" }] });
    expect((await stepOnce(w, a.id)).note).toMatch(/Reading the burn's receipt/); // no receipt yet
    w.src.receipts.set(record.signed.hash, { state: "failed" });
    expect((await stepOnce(w, a.id)).state).toBe("SOURCE_SUBMITTED"); // inconsistent answers: read again, never fail
    w.src.receipts.set(record.signed.hash, { state: "confirmed", messages: [burnMessage()], blockNumber: 1n });
    expect((await stepOnce(w, a.id)).state).toBe("SOURCE_CONFIRMED");
  });

  it("doesn't sign while the flag goes off between the approval and the burn", async () => {
    const w = fresh();
    const a = await approved(w);
    await stepOnce(w, a.id);
    w.src.confirm(w.src.last().hash);
    w.src.allowance = AMOUNT;
    await stepOnce(w, a.id);
    w.store.updateSettings({ crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: false } });
    expect((await stepOnce(w, a.id)).note).toMatch(/cross-chain execution is off/);
    expect(w.src.labels()).toEqual(["approve"]);
  });

  it("fails, with nothing burned, when the burn can't be simulated after a confirmed approval", async () => {
    const w = fresh();
    const a = await approved(w);
    await stepOnce(w, a.id);
    w.src.confirm(w.src.last().hash);
    await stepOnce(w, a.id);
    w.src.allowance = AMOUNT;
    w.src.simulation = { ok: false, error: "execution reverted" };
    const done = await stepOnce(w, a.id);
    expect(done.state).toBe("FAILED");
    expect(done.error).toMatch(/Simulation failed \(burn\)/);
  });

  it("re-sends a pending transaction no more often than every 15 seconds, and records a revert without a fee", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    await stepOnce(w, a.id);
    expect(w.src.sent).toHaveLength(1);
    await stepOnce(w, a.id);
    expect(w.src.sent).toHaveLength(1);
    w.clock.now += 16_000;
    await stepOnce(w, a.id);
    expect(w.src.sent).toHaveLength(2);
    w.src.statuses.set(w.src.last().hash, { state: "failed", fee: null, error: "reverted" });
    expect(await stepOnce(w, a.id)).toMatchObject({ state: "FAILED" });
    expect(op(w, a.id).sourceTxs[0]!.fee).toBeUndefined();
  });

  it("says the vault is locked, rather than failing, when the key can't be used", async () => {
    const w = fresh();
    w.vault.withSecret.mockRejectedValueOnce(new VaultLockedError());
    const a = await approved(w);
    expect((await stepOnce(w, a.id)).note).toMatch(/vault is locked/);
    expect(op(w, a.id).state).toBe("APPROVED");
  });

  it("won't sign for a wallet that holds no key any more", async () => {
    const w = fresh();
    const a = await approved(w);
    w.store.setWalletSecret(w.source.id, null);
    const stuck = await stepOnce(w, a.id);
    expect(stuck.error).toMatch(/holds no key/);
    expect(w.src.signed).toHaveLength(0);
  });

  it("drops a signature when another writer moved the operation first", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    w.src.afterSign = () => {
      transitionBridgeOp(w.store, a.id, ["APPROVED"], { state: "FAILED", error: "cancelled meanwhile" });
    };
    await w.engine.step(a);
    expect(op(w, a.id)).toMatchObject({ state: "FAILED", sourceTxs: [] });
    expect(w.src.sent).toHaveLength(0);
  });
});

describe("the mint at its edges", () => {
  it("takes the amount from Circle's message when the destination can't measure it", async () => {
    const w = fresh();
    const a = await minting(w);
    w.dst.confirm(w.dst.last().hash, null);
    const got = await stepOnce(w, a.id);
    expect(got).toMatchObject({ state: "DESTINATION_RECEIVED", receivedAmount: AMOUNT.toString() });
    expect(got.note).toMatch(/comes from the attested message/);
  });

  it("does not believe a measured mint of nothing, and takes the attested amount instead", async () => {
    const w = fresh();
    const a = await minting(w);
    w.dst.confirm(w.dst.last().hash, 0n);
    expect(await stepOnce(w, a.id)).toMatchObject({ state: "DESTINATION_RECEIVED", receivedAmount: AMOUNT.toString() });
  });

  it("polls Circle less often once the wait is long", async () => {
    const w = fresh();
    const a = await burned(w);
    await stepOnce(w, a.id); // BRIDGE_PENDING
    const quick = await stepOnce(w, a.id);
    expect(quick.nextCheckAt - w.clock.now).toBe(15_000);
    w.clock.now += 10 * 60_000;
    transitionBridgeOp(w.store, a.id, ["BRIDGE_PENDING"], { note: "touch" });
    // updatedAt is a wall-clock stamp: make it old so the long-wait branch is taken.
    w.store.db.prepare("UPDATE bridge_ops SET updated_at = ? WHERE id = ?").run(new Date(w.clock.now - 6 * 60_000).toISOString(), a.id);
    const slow = await stepOnce(w, a.id);
    expect(slow.nextCheckAt - w.clock.now).toBe(60_000);
  });

  it("waits for the destination wallet's turn, its other transactions and its gas, and then mints", async () => {
    const w = fresh();
    const a = await burned(w);
    await stepOnce(w, a.id); // BRIDGE_PENDING
    attest(w);
    w.executor.busy = true;
    await stepOnce(w, a.id); // takes the attestation, can't get the wallet's turn
    expect(op(w, a.id).attestation).toBe("0xfeed");
    expect(op(w, a.id).note).toMatch(/wallet's turn/);
    w.executor.busy = false;
    w.executor.flying = true;
    expect((await stepOnce(w, a.id)).note).toMatch(/another transaction of the destination wallet/);
    w.executor.flying = false;
    w.dst.native = 0n;
    expect((await stepOnce(w, a.id)).note).toMatch(/Waiting for ETH on the destination wallet/);
    expect(w.dst.signed).toHaveLength(0);
    w.dst.native = 10n ** 18n;
    await stepOnce(w, a.id);
    expect(w.dst.labels()).toEqual(["receive"]);
  });

  it("retries a mint that can't be simulated, and counts nothing as signed", async () => {
    const w = fresh();
    const a = await burned(w);
    await stepOnce(w, a.id);
    attest(w);
    w.dst.simulation = { ok: false, error: "Invalid attestation signature" };
    const tried = await stepOnce(w, a.id);
    expect(tried.state).toBe("BRIDGE_PENDING");
    expect(tried.attestation).toBe("0xfeed");
    expect(w.dst.signed).toHaveLength(0);
    w.clock.now += 60_000;
    const again = await stepOnce(w, a.id);
    expect(again.error).toMatch(/Simulation failed \(receive\): Invalid attestation signature/);
    expect(again.attempts).toBeGreaterThanOrEqual(1);
  });

  it("asks for recovery after twelve failed attempts once money is in transit, and fails only while nothing was sent", async () => {
    const w = fresh();
    const a = await burned(w);
    await stepOnce(w, a.id); // BRIDGE_PENDING
    w.circle.fetch = async () => {
      throw new Error("ECONNRESET");
    };
    for (let i = 0; i < 12; i++) {
      await stepOnce(w, a.id);
      w.clock.now += 6 * 60_000;
    }
    const stopped = op(w, a.id);
    expect(stopped).toMatchObject({ state: "RECOVERY_REQUIRED", resumeState: "BRIDGE_PENDING" });
    expect(stopped.error).toMatch(/Stopped after 12 failed attempts/);
  });
});

describe("the purchase at its edges", () => {
  it("asks the owner again when the purchase is gone, and reads a confirmed one without an amount", async () => {
    const w = fresh();
    const a = await minting(w, true);
    w.dst.confirm(w.dst.last().hash, AMOUNT);
    await stepOnce(w, a.id);
    const bought = await stepOnce(w, a.id);
    w.store.db.prepare("DELETE FROM executions WHERE id = ?").run(bought.buyExecutionId!);
    expect((await stepOnce(w, a.id)).note).toMatch(/purchase is gone/);

    const v = fresh();
    const b = await minting(v, true);
    v.dst.confirm(v.dst.last().hash, AMOUNT);
    await stepOnce(v, b.id);
    const queued = await stepOnce(v, b.id);
    v.store.updateExecution(queued.buyExecutionId!, { status: "confirmed" });
    expect((await stepOnce(v, b.id)).note).toMatch(/Bought: \? base units/);
  });

  it("reuses a purchase that already exists for the operation instead of queuing a second one", async () => {
    const w = fresh();
    const a = await minting(w, true);
    w.dst.confirm(w.dst.last().hash, AMOUNT);
    await stepOnce(w, a.id); // DESTINATION_RECEIVED
    const first = await stepOnce(w, a.id);
    // The link was lost (a restart between two writes would not do this, the transaction forbids it; this is the belt and braces).
    transitionBridgeOp(w.store, a.id, ["DESTINATION_EXECUTION"], { state: "REQUOTE_REQUIRED", note: "back" });
    w.store.db.prepare("UPDATE executions SET status = 'pending' WHERE id = ?").run(first.buyExecutionId!);
    const again = w.engine.requote(a.id, { slippageBps: 50 }, "owner");
    expect(again.buyExecutionId).toBe(first.buyExecutionId);
    expect(w.store.db.prepare("SELECT COUNT(*) n FROM executions").get()).toEqual({ n: 1 });
  });
});

describe("the loop", () => {
  it("never steps an operation twice at once, and leaves finished and waiting ones alone", async () => {
    const w = fresh();
    const planned = await make(w);
    const cancelled = w.engine.cancel((await make(w)).id, "owner");
    const a = await approved(w);
    await Promise.all([w.engine.tick(), w.engine.tick()]);
    expect(w.src.signed).toHaveLength(1);
    await w.engine.step(op(w, planned.id)); // PLANNED: nothing to do
    expect(op(w, planned.id).state).toBe("PLANNED");
    await w.engine.step(op(w, cancelled.id)); // FAILED: nothing to do
    expect(op(w, cancelled.id).state).toBe("FAILED");
    expect(op(w, a.id).state).toBe("SOURCE_SUBMITTED");
  });

  it("runs on a timer until it is stopped, and drains", async () => {
    const w = fresh();
    const a = await approved(w);
    w.src.allowance = AMOUNT;
    w.engine.start(10);
    await vi.waitFor(() => expect(op(w, a.id).state).toBe("SOURCE_SUBMITTED"), { timeout: 3_000 });
    w.engine.stop();
    await w.engine.drain(1_000);
    const sent = w.src.sent.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(w.src.sent.length).toBe(sent);
  });

  it("doesn't touch the database after it closed under a running step", async () => {
    const w = fresh();
    const a = await approved(w);
    w.src.simulateError = new Error("rpc");
    const stepping = w.engine.step(op(w, a.id));
    w.store.db.close();
    await expect(stepping).resolves.toBeUndefined();
    current = null;
  });

  it("knows its source and destination chains", () => {
    expect(SRC_KEY).not.toBe(DST_KEY);
  });
});
