import { BRIDGE_STATES, BRIDGE_TRANSITIONS, DEFAULT_CROSS_CHAIN, type BridgeState } from "@diversify/shared";
import { decodeFunctionData } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messageTransmitterAbi, tokenMessengerAbi } from "../../src/chains/cctp/abis.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { type BridgeOpRow, getBridgeOp, transitionBridgeOp } from "../../src/db/bridge-store.ts";
import { BridgeError } from "../../src/engine/bridge.ts";
import { walletTurn } from "../../src/lib/wallet-turn.ts";
import { type World, attestedMessage, world } from "./harness.ts";
import { AMOUNT, DST, DST_KEY, NONCE, SRC, SRC_KEY, burnMessage } from "./helpers.ts";

const TOKEN = "0x4444444444444444444444444444444444444444";
const { enabled: _off, ...LIMITS } = DEFAULT_CROSS_CHAIN;
const BOUNDS = { ...LIMITS, maxBridgeFeePct: 0.5, minGainPct: 1 };

const make = async (w: World, over: { buy?: boolean; speed?: "standard" | "fast" } = {}) => {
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
    {
      sourceWalletId: w.source.id,
      destWalletId: w.dest.id,
      amount: AMOUNT.toString(),
      ...(over.speed ? { speed: over.speed } : {}),
      ...(over.buy === false ? {} : { buy: { token: TOKEN } }),
    },
    "owner",
  );
};
const approved = async (w: World, over: Parameters<typeof make>[1] = {}) => {
  const planned = await make(w, over);
  return w.engine.approve(planned.id, planned.planHash, "owner");
};
const op = (w: World, id: string): BridgeOpRow => getBridgeOp(w.store, id)!;
const stepOnce = async (w: World, id: string): Promise<BridgeOpRow> => {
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
  vi.restoreAllMocks();
});

/** Drives an approved operation until its burn is confirmed and the message is stored (approval first: the allowance starts at 0). */
async function throughBurn(w: World, id: string): Promise<BridgeOpRow> {
  await stepOnce(w, id); // signs the approval
  expect(w.src.labels()).toEqual(["approve"]);
  w.src.confirm(w.src.last().hash);
  await stepOnce(w, id); // sees it confirmed
  w.src.allowance = AMOUNT; // the node now shows the allowance
  await stepOnce(w, id); // signs the burn
  expect(w.src.labels()).toEqual(["approve", "burn"]);
  const burn = w.src.last();
  w.src.confirm(burn.hash);
  w.src.receipts.set(burn.hash, { state: "confirmed", messages: [burnMessage()], blockNumber: 100n });
  return stepOnce(w, id); // reads the burn's receipt
}

/** From SOURCE_CONFIRMED to the mint signed on the destination (Circle attests on the way). */
async function throughAttestation(w: World, id: string): Promise<void> {
  await stepOnce(w, id); // SOURCE_CONFIRMED -> BRIDGE_PENDING
  attest(w);
  await stepOnce(w, id); // takes the attestation
  await stepOnce(w, id); // signs the mint
}

describe("creating and approving: the owner's flag and plan", () => {
  it("refuses to plan anything while cross-chain execution is off (the default)", async () => {
    const w = fresh({ enabled: false });
    await expect(make(w)).rejects.toMatchObject({ code: "cross_chain_disabled" });
    expect(w.store.db.prepare("SELECT COUNT(*) n FROM bridge_ops").get()).toEqual({ n: 0 });
  });

  it("plans a PLANNED operation with the exact plan, and nothing is signed", async () => {
    const w = fresh();
    const planned = await make(w);
    expect(planned.state).toBe("PLANNED");
    expect(planned.plan).toMatchObject({ adapter: "cctp-v2", speed: "standard", minFinalityThreshold: 2000, maxFee: "0", minReceive: AMOUNT.toString() });
    expect(planned.plan.buy).toMatchObject({ token: TOKEN, maxPriceImpactBps: 300 });
    expect(planned.recipient).toBe(w.dest.address);
    expect(planned.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(w.src.signed).toHaveLength(0);
    expect(w.vault.withSecret).not.toHaveBeenCalled();
  });

  it("refuses what can be refused before anyone is asked to approve", async () => {
    const w = fresh();
    w.free.amount = AMOUNT - 1n;
    await expect(make(w)).rejects.toMatchObject({ code: "not_free" });
    w.free.amount = 10n * AMOUNT;
    const watchOnly = w.store.insertWallet({
      id: "w-watch",
      chain: SRC_KEY,
      address: "0x5555555555555555555555555555555555555555",
      label: "Watch",
      role: "deposit",
      secret: null,
    });
    await expect(w.engine.create({ sourceWalletId: watchOnly.id, destWalletId: w.dest.id, amount: "1000000" }, "owner")).rejects.toMatchObject({
      code: "cannot_sign",
    });
    const unknownToken = {
      sourceWalletId: w.source.id,
      destWalletId: w.dest.id,
      amount: AMOUNT.toString(),
      buy: { token: "0x6666666666666666666666666666666666666666" },
    };
    await expect(w.engine.create(unknownToken, "owner")).rejects.toMatchObject({ code: "not_in_catalog" });
    await expect(w.engine.create({ sourceWalletId: w.source.id, destWalletId: w.dest.id, amount: "0" }, "owner")).rejects.toMatchObject({ code: "bad_amount" });
    await expect(w.engine.create({ sourceWalletId: "nope", destWalletId: w.dest.id, amount: "1" }, "owner")).rejects.toMatchObject({ code: "wallet_missing" });
  });

  it("refuses a bridge whose fee ceiling is above the owner's limit, and takes a fast one within it", async () => {
    const w = fresh();
    w.store.updateSettings({ crossChain: { enabled: true, ...BOUNDS, maxBridgeFeePct: 0.01 } });
    await expect(make(w, { speed: "fast" })).rejects.toMatchObject({ code: "fee_too_high" }); // 1 bp plus a 1 bp margin = 0.02%
    w.store.updateSettings({ crossChain: { enabled: true, ...BOUNDS } });
    const fast = await make(w, { speed: "fast" });
    expect(fast.plan).toMatchObject({ speed: "fast", minFinalityThreshold: 1000, maxFee: "5000" });
  });

  it("refuses a route this engine can't sign (Solana legs are plan-only) with the reason", async () => {
    const w = fresh({ table: false });
    const secret = new Uint8Array([9]);
    const sol = w.store.insertWallet({ id: "w-sol", chain: "solana", address: "A".repeat(44), label: "Sol", role: "deposit", secret });
    const eth = w.store.insertWallet({
      id: "w-eth",
      chain: "ethereum",
      address: "0x7777777777777777777777777777777777777777",
      label: "Eth",
      role: "deposit",
      secret,
    });
    await expect(w.engine.create({ sourceWalletId: eth.id, destWalletId: sol.id, amount: "1000000" }, "owner")).rejects.toMatchObject({
      code: "not_executable_yet",
      message: expect.stringMatching(/Solana/),
    });
    const bsc = w.store.insertWallet({
      id: "w-bsc",
      chain: "bsc",
      address: "0x8888888888888888888888888888888888888888",
      label: "Bsc",
      role: "deposit",
      secret,
    });
    await expect(w.engine.create({ sourceWalletId: eth.id, destWalletId: bsc.id, amount: "1000000" }, "owner")).rejects.toMatchObject({
      code: "no_route",
      message: expect.stringMatching(/BNB Smart Chain/),
    });
  });

  it("approves only the exact plan, only while it is on, and never in paper mode", async () => {
    const w = fresh();
    const planned = await make(w);
    await expect(w.engine.approve(planned.id, "0".repeat(64), "owner")).rejects.toMatchObject({ code: "plan_changed" });
    w.store.updateSettings({ crossChain: { enabled: false, ...BOUNDS } });
    await expect(w.engine.approve(planned.id, planned.planHash, "owner")).rejects.toMatchObject({ code: "cross_chain_disabled" });
    w.store.updateSettings({ crossChain: { enabled: true, ...BOUNDS }, tradingMode: "paper" });
    await expect(w.engine.approve(planned.id, planned.planHash, "owner")).rejects.toMatchObject({ code: "not_live" });
    w.store.updateSettings({ tradingMode: "live" });
    await expect(w.engine.approve(planned.id, planned.planHash, "owner")).resolves.toMatchObject({ state: "APPROVED", approvedBy: "owner" });
    await expect(w.engine.approve(planned.id, planned.planHash, "owner")).rejects.toMatchObject({ code: "bad_state" });
  });

  it("checks again at approval that the money is still free, and counts what other bridges have set aside", async () => {
    const w = fresh();
    w.free.amount = AMOUNT + AMOUNT / 2n; // enough for one bridge of the amount, not two
    const first = await make(w);
    const second = await make(w);
    await w.engine.approve(first.id, first.planHash, "owner");
    // The second would burn the same money: refused, with the first's share not counted as free.
    await expect(w.engine.approve(second.id, second.planHash, "owner")).rejects.toMatchObject({ code: "not_free" });
    await expect(make(w)).rejects.toMatchObject({ code: "not_free" });
    // A pot claimed it meanwhile.
    const third = fresh();
    const planned = await make(third);
    third.free.amount = 1n;
    await expect(third.engine.approve(planned.id, planned.planHash, "owner")).rejects.toMatchObject({
      code: "not_free",
      message: expect.stringMatching(/claimed by strategy pots/),
    });
  });

  it("checks the free money in the source wallet's turn: a withdrawal being queued there is counted before anything is signed", async () => {
    const w = fresh();
    const a = await approved(w);
    let release!: () => void;
    const held = walletTurn(w.source.id, () => new Promise<void>((r) => (release = r)));
    const stepping = w.engine.step(op(w, a.id));
    await new Promise((r) => setTimeout(r, 20));
    expect(w.src.signed).toHaveLength(0);
    // Meanwhile the wallet's money went to the withdrawal that held the turn.
    w.free.amount = 0n;
    release();
    await held;
    await stepping;
    expect(w.src.signed).toHaveLength(0);
    expect(op(w, a.id).note).toMatch(/only 0 USDC of/);
  });

  it("a balance read that hangs gives the wallet's turn back and signs nothing: the operation waits and checks again", async () => {
    const w = fresh();
    const a = await approved(w);
    const engine = w.engine as unknown as { deps: { turnTimeoutMs?: number; freeBalance: () => Promise<bigint> } };
    engine.deps.turnTimeoutMs = 30;
    engine.deps.freeBalance = () => new Promise(() => {});
    const waiting = await stepOnce(w, a.id);
    expect(w.src.signed).toHaveLength(0);
    expect(waiting.state).toBe("APPROVED");
    expect(waiting.note).toMatch(/in time/);
    // The wallet's turn is free again for a withdrawal or a funding.
    await expect(walletTurn(w.source.id, async () => "free")).resolves.toBe("free");
  });

  it("waits, signing nothing, while the money it was approved for is no longer free", async () => {
    const w = fresh();
    const a = await approved(w);
    w.free.amount = AMOUNT - 1n;
    const waiting = await stepOnce(w, a.id);
    expect(waiting.note).toMatch(/only [\d.,]+ \w+ of [\d.,]+ \w+ are free/);
    expect(w.src.signed).toHaveLength(0);
    w.free.amount = 0n;
    expect((await stepOnce(w, a.id)).note).toMatch(/only 0 USDC of/);
    w.free.amount = AMOUNT;
    w.clock.now += 60_000;
    await stepOnce(w, a.id);
    expect(w.src.labels()).toEqual(["approve"]);
  });

  it("can be cancelled until something is signed, and not after", async () => {
    const w = fresh();
    const a = await approved(w);
    expect(w.engine.cancel(a.id, "owner").state).toBe("FAILED");
    const b = await approved(w);
    await stepOnce(w, b.id);
    expect(op(w, b.id).state).toBe("SOURCE_SUBMITTED");
    expect(() => w.engine.cancel(b.id, "owner")).toThrow(expect.objectContaining({ code: "bad_state" }));
  });
});

describe("the state machine", () => {
  it("only moves along the declared transitions, and only from the state it is in", async () => {
    const w = fresh();
    const planned = await make(w);
    expect(() => transitionBridgeOp(w.store, planned.id, ["PLANNED"], { state: "DELIVERED" })).toThrow(/can't move from PLANNED to DELIVERED/);
    expect(() => transitionBridgeOp(w.store, planned.id, ["PLANNED"], { state: "SOURCE_CONFIRMED" })).toThrow();
    // Another writer got there first: the move is refused, nothing changes.
    expect(transitionBridgeOp(w.store, planned.id, ["APPROVED"], { state: "SOURCE_SUBMITTED" })).toBeNull();
    expect(op(w, planned.id).state).toBe("PLANNED");
  });

  it("has no way out of a finished operation, and failure is impossible once the money is in transit", () => {
    expect(BRIDGE_TRANSITIONS.DELIVERED).toEqual([]);
    expect(BRIDGE_TRANSITIONS.FAILED).toEqual([]);
    const inTransit: BridgeState[] = ["SOURCE_CONFIRMED", "BRIDGE_PENDING", "DESTINATION_RECEIVED", "REQUOTE_REQUIRED", "DESTINATION_EXECUTION", "SETTLED"];
    for (const s of inTransit) expect(BRIDGE_TRANSITIONS[s]).not.toContain("FAILED");
    for (const s of BRIDGE_STATES) for (const t of BRIDGE_TRANSITIONS[s]) expect(BRIDGE_STATES).toContain(t);
  });

  it("is checked by the database too: a state outside the twelve is refused", async () => {
    const w = fresh();
    await make(w);
    expect(() => w.store.db.prepare("UPDATE bridge_ops SET state = 'WHATEVER'").run()).toThrow();
  });
});

describe("a bridge from approval to delivery", () => {
  it("runs every state in order, with the burn, the attestation, the mint and the purchase", async () => {
    const w = fresh();
    const a = await approved(w);
    const seen: BridgeState[] = [a.state];
    const note = (s: BridgeOpRow) => {
      if (seen[seen.length - 1] !== s.state) seen.push(s.state);
    };

    let cur = await throughBurn(w, a.id);
    note(cur);
    expect(cur.state).toBe("SOURCE_CONFIRMED");
    expect(cur.sourceTxHash).toBe(w.src.last().hash);
    expect(cur.message).toBe(burnMessage());
    expect(cur.messageHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(cur.deadlineAt).toBeTruthy();

    // The signed approval and burn are exactly the planned calls.
    const [approve, burn] = w.src.signed;
    const burnArgs = decodeFunctionData({ abi: tokenMessengerAbi, data: parseTxPayload(burn!.tx.payload).data }).args!;
    expect(burnArgs[0]).toBe(AMOUNT);
    expect(burnArgs[1]).toBe(DST.domain);
    expect(burnArgs[2]).toBe(`0x${"00".repeat(12)}${w.dest.address.slice(2)}`);
    expect(String(burnArgs[3]).toLowerCase()).toBe(SRC.usdc);
    expect(burnArgs.slice(4)).toEqual([`0x${"00".repeat(32)}`, 0n, 2000]);
    expect(parseTxPayload(approve!.tx.payload).to).toBe(SRC.usdc);

    cur = await stepOnce(w, a.id);
    note(cur);
    expect(cur.state).toBe("BRIDGE_PENDING");

    // Circle hasn't attested yet: nothing is signed on the destination.
    cur = await stepOnce(w, a.id);
    expect(cur.state).toBe("BRIDGE_PENDING");
    expect(cur.attestation).toBeNull();
    expect(w.dst.signed).toHaveLength(0);

    // Attested: the mint is signed on the destination chain with the attested message.
    attest(w);
    cur = await stepOnce(w, a.id);
    expect(cur).toMatchObject({ state: "BRIDGE_PENDING", attestation: "0xfeed", nonce: NONCE });
    await stepOnce(w, a.id);
    expect(w.dst.labels()).toEqual(["receive"]);
    const mint = parseTxPayload(w.dst.signed[0]!.tx.payload);
    expect(mint.to).toBe(DST.messageTransmitter);
    expect(decodeFunctionData({ abi: messageTransmitterAbi, data: mint.data }).args).toEqual([attestedMessage(), "0xfeed"]);

    // The mint confirms: the amount is what the destination measured.
    w.dst.confirm(w.dst.last().hash, AMOUNT);
    cur = await stepOnce(w, a.id);
    note(cur);
    expect(cur).toMatchObject({ state: "DESTINATION_RECEIVED", receivedAmount: AMOUNT.toString(), destTxHash: w.dst.last().hash });

    // The purchase is a normal manual buy on the destination wallet, linked once.
    cur = await stepOnce(w, a.id);
    note(cur);
    expect(cur.state).toBe("DESTINATION_EXECUTION");
    const buy = w.store.getExecution(cur.buyExecutionId!)!;
    expect(buy).toMatchObject({
      kind: "manual_buy",
      status: "pending",
      chain: DST_KEY,
      walletId: w.dest.id,
      assetIn: DST.usdc,
      assetOut: TOKEN,
      amountIn: AMOUNT.toString(),
    });
    expect(buy.params).toMatchObject({ bridgeOpId: a.id, maxPriceImpactBps: 300 });
    expect(w.executor.tick).toHaveBeenCalled();
    expect((await stepOnce(w, a.id)).state).toBe("DESTINATION_EXECUTION"); // still buying, and no second purchase
    expect(w.store.db.prepare("SELECT COUNT(*) n FROM executions").get()).toEqual({ n: 1 });

    w.store.updateExecution(buy.id, { status: "confirmed", actualOut: "5000000" });
    cur = await stepOnce(w, a.id);
    note(cur);
    expect(cur.state).toBe("SETTLED");
    cur = await stepOnce(w, a.id);
    note(cur);
    expect(cur.state).toBe("DELIVERED");
    expect(seen).toEqual(["APPROVED", "SOURCE_CONFIRMED", "BRIDGE_PENDING", "DESTINATION_RECEIVED", "DESTINATION_EXECUTION", "SETTLED", "DELIVERED"]);
  });

  it("with no purchase asked for, ends with the USDC delivered to the destination wallet", async () => {
    const w = fresh();
    const a = await approved(w, { buy: false });
    await throughBurn(w, a.id);
    await throughAttestation(w, a.id);
    w.dst.confirm(w.dst.last().hash, AMOUNT);
    expect((await stepOnce(w, a.id)).state).toBe("DESTINATION_RECEIVED");
    expect((await stepOnce(w, a.id)).state).toBe("SETTLED");
    expect((await stepOnce(w, a.id)).state).toBe("DELIVERED");
    expect(w.store.db.prepare("SELECT COUNT(*) n FROM executions").get()).toEqual({ n: 0 });
  });

  it("burns at once, without an approval, when the allowance already covers the amount", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    await stepOnce(w, a.id);
    expect(w.src.labels()).toEqual(["burn"]);
  });
});

describe("waiting for Circle", () => {
  it("asks every 15 seconds for five minutes, then once a minute", async () => {
    const w = fresh();
    const { id } = await approved(w);
    vi.useFakeTimers({ toFake: ["Date"], now: w.clock.now }); // the rows are dated by the wall clock, the engine by the harness's
    try {
      await throughBurn(w, id);
      await stepOnce(w, id); // SOURCE_CONFIRMED -> BRIDGE_PENDING
      const asked: number[] = [];
      const from = w.clock.now;
      while (w.clock.now - from < 60 * 60_000) {
        vi.setSystemTime(w.clock.now);
        const o = await stepOnce(w, id);
        asked.push(w.clock.now - from);
        w.clock.now = Math.max(o.nextCheckAt, w.clock.now + 1_000);
      }
      expect(op(w, id).state).toBe("BRIDGE_PENDING");
      expect(asked.filter((at) => at < 5 * 60_000).length).toBeGreaterThanOrEqual(20);
      expect(asked.length).toBeLessThan(80);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the owner's switches", () => {
  it("signs nothing while cross-chain execution is off, the emergency stop is on, live is off or the vault is locked", async () => {
    const w = fresh();
    const a = await approved(w);
    w.store.updateSettings({ crossChain: { enabled: false, ...BOUNDS } });
    expect((await stepOnce(w, a.id)).note).toMatch(/cross-chain execution is off/);
    w.store.updateSettings({ crossChain: { enabled: true, ...BOUNDS }, killSwitch: true });
    expect((await stepOnce(w, a.id)).note).toMatch(/emergency stop/);
    w.store.updateSettings({ killSwitch: false, tradingMode: "paper" });
    expect((await stepOnce(w, a.id)).note).toMatch(/live trading is off/);
    w.store.updateSettings({ tradingMode: "live" });
    w.vault.unlocked = false;
    expect((await stepOnce(w, a.id)).note).toMatch(/vault is locked/);
    expect(w.src.signed).toHaveLength(0);
    expect(w.vault.withSecret).not.toHaveBeenCalled();
    expect(op(w, a.id).state).toBe("APPROVED");
    w.vault.unlocked = true;
    await stepOnce(w, a.id);
    expect(w.src.labels()).toEqual(["approve"]);
  });

  it("does not hold back the mint of money already burned when the flag is turned off, but does when the emergency stop is on", async () => {
    const w = fresh();
    const a = await approved(w, { buy: false });
    await throughBurn(w, a.id);
    await stepOnce(w, a.id); // BRIDGE_PENDING
    attest(w);
    w.store.updateSettings({ killSwitch: true });
    await stepOnce(w, a.id); // takes the attestation, can't sign
    await stepOnce(w, a.id);
    expect(w.dst.signed).toHaveLength(0);
    expect(op(w, a.id).note).toMatch(/emergency stop/);
    w.store.updateSettings({ killSwitch: false, crossChain: { enabled: false, ...BOUNDS } });
    await stepOnce(w, a.id);
    expect(w.dst.labels()).toEqual(["receive"]);
  });

  it("gives way to the executor: it waits for the wallet's turn and while another transaction of the wallet is in flight", async () => {
    const w = fresh();
    const a = await approved(w);
    w.executor.busy = true;
    await stepOnce(w, a.id);
    expect(w.src.signed).toHaveLength(0);
    w.executor.busy = false;
    w.executor.flying = true;
    expect((await stepOnce(w, a.id)).note).toMatch(/another transaction of the source wallet/);
    expect(w.src.signed).toHaveLength(0);
    w.executor.flying = false;
    await stepOnce(w, a.id);
    expect(w.src.labels()).toEqual(["approve"]);
  });

  it("waits for gas instead of signing without it", async () => {
    const w = fresh();
    w.src.native = 0n;
    const a = await approved(w);
    expect((await stepOnce(w, a.id)).note).toMatch(/Waiting for ETH/);
    expect(w.src.signed).toHaveLength(0);
  });
});

describe("restarts and unknown outcomes: a signed transaction is sent again, never signed again", () => {
  it("keeps a signed burn when the emergency stop went on while the key was in use, and sends that same one after", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    w.src.afterSign = () => w.store.updateSettings({ killSwitch: true });
    await stepOnce(w, a.id);
    const stored = op(w, a.id);
    expect(stored.state).toBe("SOURCE_SUBMITTED");
    expect(stored.sourceTxs).toHaveLength(1);
    expect(stored.sourceTxs[0]).toMatchObject({ label: "burn", state: "signed" });
    expect(w.src.sent).toHaveLength(0);
    expect(stored.note).toMatch(/Signed, not sent: the emergency stop/);

    // After a restart, with the stop released, the stored raw transaction goes out; nothing is signed again.
    w.src.afterSign = null;
    w.store.updateSettings({ killSwitch: false });
    await w.restart().step(op(w, a.id));
    expect(w.src.signed).toHaveLength(1);
    expect(w.src.sent).toEqual([stored.sourceTxs[0]!.signed.hash]);
    expect(op(w, a.id).sourceTxs[0]!.state).toBe("submitted");
  });

  it("never sends a signed burn whose wallet was disabled meanwhile: the bridge ends and nothing was burned", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    w.src.afterSign = () => w.store.updateWallet(op(w, a.id).sourceWalletId, { enabled: false });
    await stepOnce(w, a.id);
    expect(op(w, a.id)).toMatchObject({ state: "FAILED", error: "The source wallet was disabled before the burn was sent. Nothing was burned." });
    expect(w.src.sent).toEqual([]);
  });

  it("never signs again when the status of a sent burn can't be read", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    await stepOnce(w, a.id);
    expect(w.src.signed).toHaveLength(1);
    w.src.statusError = new Error("RPC unreachable");
    for (let i = 0; i < 3; i++) await stepOnce(w, a.id);
    expect(w.src.signed).toHaveLength(1);
    expect(op(w, a.id)).toMatchObject({ state: "SOURCE_SUBMITTED", attempts: 3, error: "RPC unreachable" });
    w.src.statusError = null;
    w.src.confirm(w.src.last().hash);
    w.src.receipts.set(w.src.last().hash, { state: "confirmed", messages: [burnMessage()], blockNumber: 1n });
    expect((await stepOnce(w, a.id)).state).toBe("SOURCE_CONFIRMED");
  });

  it("keeps a burn the node may hold when the send ended in an error, and only follows it", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    w.src.broadcastError = new Error("socket hang up");
    const a = await approved(w);
    await stepOnce(w, a.id);
    expect(op(w, a.id).sourceTxs[0]).toMatchObject({ label: "burn", state: "signed" });
    expect(typeof op(w, a.id).sourceTxs[0]!.sentAt).toBe("number");
    expect(op(w, a.id).error).toBe("socket hang up");
    w.src.broadcastError = null;
    for (let i = 0; i < 3; i++) await w.restart().step(op(w, a.id));
    expect(w.src.signed).toHaveLength(1);
    expect(w.engine.walletsHeld().has(w.source.id)).toBe(true);
  });

  it("holds the wallets of a transaction in flight for the executor, and releases them once settled", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    expect(w.engine.walletsHeld().size).toBe(0);
    await stepOnce(w, a.id);
    expect([...w.engine.walletsHeld()]).toEqual([w.source.id]);
    w.src.confirm(w.src.last().hash);
    w.src.receipts.set(w.src.last().hash, { state: "confirmed", messages: [burnMessage()], blockNumber: 1n });
    await stepOnce(w, a.id);
    expect(w.engine.walletsHeld().size).toBe(0);
  });

  it("resumes an operation at every state after a restart, using only what was stored", async () => {
    const w = fresh();
    const a = await approved(w, { buy: false });
    await throughBurn(w, a.id);
    await w.restart().step(op(w, a.id)); // SOURCE_CONFIRMED -> BRIDGE_PENDING
    attest(w);
    await w.restart().step(op(w, a.id));
    expect(op(w, a.id).attestation).toBe("0xfeed");
    await w.restart().step(op(w, a.id)); // signs the mint
    expect(w.dst.labels()).toEqual(["receive"]);
    w.dst.confirm(w.dst.last().hash, AMOUNT);
    await w.restart().step(op(w, a.id));
    expect(op(w, a.id).state).toBe("DESTINATION_RECEIVED");
    expect(w.dst.signed).toHaveLength(1); // only one mint was ever signed
  });

  it("remembers the wallets by id only: removing one leaves the record of money in flight", async () => {
    const w = fresh();
    const a = await approved(w);
    w.store.deleteWallet(w.source.id);
    expect(op(w, a.id).sourceWalletId).toBe("w-src");
    await stepOnce(w, a.id);
    expect(op(w, a.id).error).toMatch(/Wallet not found/);
  });
});

describe("what ends an operation, and what only stops it", () => {
  it("fails, with nothing burned, when the approval reverts", async () => {
    const w = fresh();
    const a = await approved(w);
    await stepOnce(w, a.id);
    w.src.statuses.set(w.src.last().hash, { state: "failed", fee: 5n, error: "execution reverted" });
    const done = await stepOnce(w, a.id);
    expect(done.state).toBe("FAILED");
    expect(done.error).toMatch(/Nothing was burned/);
  });

  it("fails, with nothing burned, only when the burn is proven dead; three expired answers wait for the owner", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    await stepOnce(w, a.id);
    w.src.statuses.set(w.src.last().hash, { state: "expired" });
    for (let i = 0; i < 2; i++) {
      expect((await stepOnce(w, a.id)).state).toBe("SOURCE_SUBMITTED");
      w.clock.now += 20_000;
    }
    // Three answers of a node are no proof: nothing is claimed about the burn, and the owner is asked.
    const unknown = await stepOnce(w, a.id);
    expect(unknown).toMatchObject({ state: "RECOVERY_REQUIRED", resumeState: "SOURCE_SUBMITTED" });
    expect(unknown.error).toMatch(/no node can prove yet that it never landed/);
    expect(unknown.error).not.toMatch(/Nothing was burned/);

    // The proof: another transaction of the wallet, mined on the same nonce.
    const burn = w.src.last();
    const other = w.store.insertExecution({
      kind: "withdraw",
      mode: "live",
      status: "pending",
      chain: SRC_KEY,
      walletId: "w-src",
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: "native",
      assetOut: null,
      amountIn: "1",
      toAddress: null,
    })!;
    w.store.updateExecution(other.id, {
      status: "confirmed",
      txs: [{ label: "transfer", signed: { hash: "0xother", raw: "0x", validity: burn.validity }, state: "confirmed" }],
    });
    w.src.statuses.set("0xother", { state: "confirmed", fee: 1n, height: 90n, amountOut: null });
    w.engine.resume(a.id, "the engine");
    for (let i = 0; i < 3; i++) {
      await stepOnce(w, a.id);
      w.clock.now += 20_000;
    }
    const done = op(w, a.id);
    expect(done.state).toBe("FAILED");
    expect(done.error).toMatch(/can never be mined/);
  });

  it("a burn nobody can prove dead is ended by the owner, who looked it up, and by nothing else", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    await stepOnce(w, a.id);
    expect(() => w.engine.resolveLane(a.id, { confirm: true, outcome: "not_sent" }, "owner")).toThrow();
    w.src.statuses.set(w.src.last().hash, { state: "expired" });
    for (let i = 0; i < 3; i++) {
      await stepOnce(w, a.id);
      w.clock.now += 20_000;
    }
    expect(() => w.engine.resolveLane(a.id, { confirm: true, outcome: "lost" }, "owner")).toThrow(/lane transfer/);
    expect(w.engine.resolveLane(a.id, { confirm: true, outcome: "not_sent" }, "owner")).toMatchObject({ state: "FAILED" });
    expect(w.src.signed).toHaveLength(1);
  });

  it("does not count two 'expired' answers that came too close together, nor ones a different answer interrupts", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    await stepOnce(w, a.id);
    const hash = w.src.last().hash;
    w.src.statuses.set(hash, { state: "expired" });
    await stepOnce(w, a.id);
    await stepOnce(w, a.id); // the same instant: not a second sighting
    expect(op(w, a.id).sourceTxs[0]!.expiredChecks).toBe(1);
    w.src.statuses.set(hash, { state: "pending" });
    await stepOnce(w, a.id);
    expect(op(w, a.id).sourceTxs[0]!.expiredChecks).toBeUndefined();
  });

  it("fails an operation that never started in time, and one whose burn can't even be simulated", async () => {
    const late = fresh();
    const a = await approved(late);
    late.clock.now += 7 * 3_600_000;
    expect((await stepOnce(late, a.id)).state).toBe("FAILED");
    late.store.db.close();

    const w = fresh();
    w.src.allowance = AMOUNT;
    w.src.simulation = { ok: false, error: "execution reverted: ERC20: transfer amount exceeds balance" };
    const b = await approved(w);
    const done = await stepOnce(w, b.id);
    expect(done.state).toBe("FAILED");
    expect(done.error).toMatch(/Nothing was burned/);
    expect(w.src.signed).toHaveLength(0);
  });

  it("retries an unexpected error with growing waits, and gives up only while nothing was sent", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    w.src.simulateError = new Error("503 Service Unavailable");
    const a = await approved(w);
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      const cur = await stepOnce(w, a.id);
      waits.push(cur.nextCheckAt - w.clock.now);
    }
    expect(op(w, a.id)).toMatchObject({ state: "APPROVED", attempts: 4 });
    expect(waits[3]!).toBeGreaterThan(waits[0]!);
    for (let i = 0; i < 8; i++) await stepOnce(w, a.id);
    expect(op(w, a.id)).toMatchObject({ state: "FAILED" });
    expect(op(w, a.id).error).toMatch(/Nothing was burned/);
  });

  it("asks for recovery, never fails, when the burn is mined but its message is not the planned burn", async () => {
    const w = fresh();
    w.src.allowance = AMOUNT;
    const a = await approved(w);
    await stepOnce(w, a.id);
    w.src.confirm(w.src.last().hash);
    w.src.receipts.set(w.src.last().hash, { state: "confirmed", messages: [burnMessage({ amount: AMOUNT + 1n })], blockNumber: 1n });
    const stopped = await stepOnce(w, a.id);
    expect(stopped).toMatchObject({ state: "RECOVERY_REQUIRED", resumeState: "SOURCE_SUBMITTED" });
    expect(stopped.error).toMatch(/not what was planned/);
  });

  it("asks for recovery when Circle's message differs from the burn, and resumes where it stopped", async () => {
    const w = fresh();
    const a = await approved(w, { buy: false });
    await throughBurn(w, a.id);
    await stepOnce(w, a.id);
    attest(w, attestedMessage({ mintRecipient: `0x${"00".repeat(12)}${"aa".repeat(20)}` }));
    const stopped = await stepOnce(w, a.id);
    expect(stopped).toMatchObject({ state: "RECOVERY_REQUIRED", resumeState: "BRIDGE_PENDING" });
    expect(stopped.error).toMatch(/mintRecipient/);
    expect(w.dst.signed).toHaveLength(0);
    await stepOnce(w, a.id); // nothing happens while it waits for the owner
    expect(op(w, a.id).state).toBe("RECOVERY_REQUIRED");

    attest(w);
    expect(w.engine.resume(a.id, "owner")).toMatchObject({ state: "BRIDGE_PENDING", error: null, resumeState: null });
    await stepOnce(w, a.id);
    await stepOnce(w, a.id);
    expect(w.dst.labels()).toEqual(["receive"]);
  });

  it("asks for recovery when no attestation comes by the deadline", async () => {
    const w = fresh();
    const a = await approved(w, { buy: false });
    await throughBurn(w, a.id);
    await stepOnce(w, a.id);
    w.clock.now += 7 * 3_600_000;
    expect((await stepOnce(w, a.id)).state).toBe("RECOVERY_REQUIRED");
  });

  it("takes the mint as received when someone else relayed it, with the amount from Circle's message", async () => {
    const w = fresh();
    const a = await approved(w, { buy: false });
    await throughBurn(w, a.id);
    await stepOnce(w, a.id);
    attest(w);
    w.dst.usedNonce = true;
    const got = await stepOnce(w, a.id);
    expect(got).toMatchObject({ state: "DESTINATION_RECEIVED", receivedAmount: AMOUNT.toString() });
    expect(got.note).toMatch(/another relayer/);
    expect(w.dst.signed).toHaveLength(0);
  });

  it("stops after repeated failed mints and leaves the attestation valid", async () => {
    const w = fresh();
    const a = await approved(w, { buy: false });
    await throughBurn(w, a.id);
    await throughAttestation(w, a.id);
    for (let i = 0; i < 3; i++) {
      w.dst.statuses.set(w.dst.last().hash, { state: "failed", fee: 1n, error: "execution reverted" });
      await stepOnce(w, a.id); // reads the failure
      await stepOnce(w, a.id); // signs another mint, or stops
    }
    const stopped = op(w, a.id);
    expect(stopped.state).toBe("RECOVERY_REQUIRED");
    expect(stopped.attestation).toBe("0xfeed");
    expect(w.dst.signed).toHaveLength(3);
  });

  it("tries the mint again after the owner resumes, up to the same number of failures", async () => {
    const w = fresh();
    const a = await approved(w, { buy: false });
    await throughBurn(w, a.id);
    await throughAttestation(w, a.id);
    const failMints = async () => {
      for (let i = 0; i < 3; i++) {
        w.dst.statuses.set(w.dst.last().hash, { state: "failed", fee: 1n, error: "execution reverted" });
        await stepOnce(w, a.id);
        await stepOnce(w, a.id);
      }
    };
    await failMints();
    w.engine.resume(a.id, "owner");
    await stepOnce(w, a.id);
    expect(op(w, a.id).state).toBe("BRIDGE_PENDING");
    expect(w.dst.signed).toHaveLength(4);
    await failMints();
    expect(op(w, a.id).state).toBe("RECOVERY_REQUIRED");
    expect(w.dst.signed).toHaveLength(6);
  });

  it("asks the owner again when the USDC arrives long after approval, and keeps it on request", async () => {
    const w = fresh();
    const a = await approved(w);
    await throughBurn(w, a.id);
    await throughAttestation(w, a.id);
    w.dst.confirm(w.dst.last().hash, AMOUNT);
    w.clock.now += 7 * 3_600_000;
    await stepOnce(w, a.id); // DESTINATION_RECEIVED
    const stale = await stepOnce(w, a.id);
    expect(stale.state).toBe("REQUOTE_REQUIRED");
    expect(stale.note).toMatch(/stale/);
    expect(w.store.db.prepare("SELECT COUNT(*) n FROM executions").get()).toEqual({ n: 0 });
    expect(w.engine.requote(a.id, { keep: true }, "owner").state).toBe("SETTLED");
  });

  it("asks the owner again when the purchase fails, and buys once more only on the owner's go", async () => {
    const w = fresh();
    const a = await approved(w);
    await throughBurn(w, a.id);
    await throughAttestation(w, a.id);
    w.dst.confirm(w.dst.last().hash, AMOUNT);
    await stepOnce(w, a.id);
    const bought = await stepOnce(w, a.id);
    w.store.updateExecution(bought.buyExecutionId!, { status: "failed", error: "price impact 4% is over the limit" });
    const asked = await stepOnce(w, a.id);
    expect(asked.state).toBe("REQUOTE_REQUIRED");
    expect(asked.note).toMatch(/price impact 4%/);
    await stepOnce(w, a.id); // waits for the owner
    expect(op(w, a.id).state).toBe("REQUOTE_REQUIRED");
    const again = w.engine.requote(a.id, { maxPriceImpactBps: 600 }, "owner");
    expect(again.state).toBe("DESTINATION_EXECUTION");
    expect(again.buyExecutionId).not.toBe(bought.buyExecutionId);
    expect(w.store.getExecution(again.buyExecutionId!)!.params).toMatchObject({ maxPriceImpactBps: 600, bridgeOpId: a.id });
    expect(() => w.engine.requote(a.id, {}, "owner")).toThrow(BridgeError);
  });
});

describe("the loop", () => {
  it("steps due operations on tick and leaves the ones that wait for a person alone", async () => {
    const w = fresh();
    const planned = await make(w);
    const a = await approved(w);
    await w.engine.tick();
    expect(op(w, a.id).state).toBe("SOURCE_SUBMITTED");
    expect(op(w, planned.id).state).toBe("PLANNED");
    const before = w.src.sent.length;
    await w.engine.tick(); // not due again until its next check
    expect(w.src.sent.length).toBe(before);
  });
});
