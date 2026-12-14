import type { ChainKey } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { decodeFunctionData } from "viem";
import { messageTransmitterAbi, tokenMessengerAbi, erc20Abi } from "../../src/chains/cctp/abis.ts";
import { IrisClient, type FetchLike } from "../../src/chains/cctp/iris.ts";
import type { BurnReceipt, ChainDriver } from "../../src/chains/types.ts";
import type { BridgeTxRecord } from "../../src/db/bridge-store.ts";
import { BridgeRefusal, CctpAdapter } from "../../src/engine/bridge-cctp.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { AMOUNT, BURN_HASH, DST, DST_KEY, DST_WALLET, NONCE, SRC, SRC_KEY, SRC_WALLET, TABLE, burnMessage, opFixture } from "./helpers.ts";

const wallets = { source: SRC_WALLET, dest: DST_WALLET };

function fakeChains(state: { allowance: bigint; receipt: BurnReceipt; used: boolean }) {
  const reader = {
    allowance: async () => state.allowance,
    usedNonce: async () => state.used,
    burnReceipt: async () => state.receipt,
  };
  return { get: (_chain: ChainKey) => ({ cctp: reader }) as unknown as ChainDriver };
}

function irisReturning(answers: Record<string, unknown>) {
  const fetch: FetchLike = async (url) => {
    const key = Object.keys(answers).find((k) => url.includes(k));
    const body = key ? answers[key] : null;
    const status = key ? 200 : 404;
    const text = JSON.stringify(body);
    return { ok: status === 200, status, json: async () => body, text: async () => text };
  };
  return () => new IrisClient("mainnet", { fetch });
}

const record = (label: string, state: BridgeTxRecord["state"]): BridgeTxRecord => ({ label, state, signed: { hash: `0x${label}`, raw: "0x00", validity: {} } });

describe("CCTP adapter: support and quote", () => {
  const adapter = (
    iris = irisReturning({
      "/fees/0/6": [
        { finalityThreshold: 1000, minimumFee: 1 },
        { finalityThreshold: 2000, minimumFee: 0 },
      ],
    }),
  ) => new CctpAdapter({ chains: fakeChains({ allowance: 0n, receipt: { state: "pending" }, used: false }), table: TABLE, iris });

  it("executes EVM to EVM, and knows its USDC", () => {
    expect(adapter().support(SRC_KEY, DST_KEY)).toEqual({ supported: true, executable: true, reason: null });
    expect(adapter().assetOn(SRC_KEY)).toBe(SRC.usdc);
    expect(adapter().assetOn("bsc")).toBeNull();
  });

  it("asks Circle for the fee of the chosen speed and puts a ceiling on the burn", async () => {
    const standard = await adapter().quote({ from: SRC_KEY, to: DST_KEY, amount: AMOUNT, speed: "standard" });
    expect(standard).toMatchObject({ feeBps: 0, maxFee: 0n, minFinalityThreshold: 2000 });
    const fast = await adapter().quote({ from: SRC_KEY, to: DST_KEY, amount: AMOUNT, speed: "fast" });
    expect(fast).toMatchObject({ feeBps: 1, minFinalityThreshold: 1000 });
    expect(fast.maxFee).toBe(5_000n); // 25 USDC: the quoted 1 bp plus a 1 bp margin
    expect(fast.timeSec.max).toBeLessThan(standard.timeSec.min);
  });

  it("refuses a route Circle lists no fee for, and an amount above Circle's cap", async () => {
    const none = adapter(irisReturning({}));
    await expect(none.quote({ from: SRC_KEY, to: DST_KEY, amount: AMOUNT, speed: "standard" })).rejects.toBeInstanceOf(BridgeRefusal);
    await expect(adapter().quote({ from: SRC_KEY, to: DST_KEY, amount: 10_000_001n * 1_000_000n, speed: "standard" })).rejects.toThrow(/10,000,000/);
  });
});

describe("CCTP adapter: the source leg", () => {
  const build = (allowance: bigint) => new CctpAdapter({ chains: fakeChains({ allowance, receipt: { state: "pending" }, used: false }), table: TABLE });

  it("approves exactly the amount first when the allowance is short", async () => {
    const tx = await build(0n).nextSourceTx(opFixture(), wallets);
    expect(tx?.label).toBe("approve");
    const { to, data } = parseTxPayload(tx!.payload);
    expect(to).toBe(SRC.usdc);
    expect(decodeFunctionData({ abi: erc20Abi, data }).args?.[1]).toBe(AMOUNT);
  });

  it("burns at once when the allowance already covers it, and never signs a second burn", async () => {
    const tx = await build(AMOUNT).nextSourceTx(opFixture(), wallets);
    expect(tx?.label).toBe("burn");
    const call = decodeFunctionData({ abi: tokenMessengerAbi, data: parseTxPayload(tx!.payload).data });
    expect(call.args?.[0]).toBe(AMOUNT);
    expect(call.args?.[1]).toBe(DST.domain);
    expect(await build(AMOUNT).nextSourceTx(opFixture({ sourceTxs: [record("burn", "submitted")] }), wallets)).toBeNull();
    expect(await build(AMOUNT).nextSourceTx(opFixture({ sourceTxs: [record("burn", "confirmed")] }), wallets)).toBeNull();
  });

  it("waits for an approval in flight, then burns once it is confirmed and visible", async () => {
    expect(await build(0n).nextSourceTx(opFixture({ sourceTxs: [record("approve", "submitted")] }), wallets)).toBeNull();
    const burn = await build(AMOUNT).nextSourceTx(opFixture({ sourceTxs: [record("approve", "confirmed")] }), wallets);
    expect(burn?.label).toBe("burn");
    expect(burn?.dependsOnPrevious).toBe(true);
    // Mined, but this node doesn't show the allowance yet: no burn is signed.
    await expect(build(0n).nextSourceTx(opFixture({ sourceTxs: [record("approve", "confirmed")] }), wallets)).rejects.toBeInstanceOf(BridgeRefusal);
  });

  it("signs an approval again only when the earlier one expired", async () => {
    const tx = await build(0n).nextSourceTx(opFixture({ sourceTxs: [record("approve", "expired")] }), wallets);
    expect(tx?.label).toBe("approve");
  });
});

describe("CCTP adapter: what the burn emitted and what Circle attested", () => {
  const withReceipt = (receipt: BurnReceipt, iris?: () => IrisClient) =>
    new CctpAdapter({ chains: fakeChains({ allowance: 0n, receipt, used: false }), table: TABLE, ...(iris ? { iris } : {}) });
  const burned = opFixture({ state: "SOURCE_SUBMITTED", sourceTxHash: BURN_HASH, sourceTxs: [record("burn", "confirmed")] });

  it("takes the burn's message when it is exactly the planned burn", async () => {
    const message = burnMessage();
    const out = await withReceipt({ state: "confirmed", messages: [message], blockNumber: 1n }).readBurn(burned, wallets);
    expect(out).toMatchObject({ state: "confirmed", message });
    expect(out.state === "confirmed" && out.messageHash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("refuses a burn whose message names another recipient, another amount or another depositor", async () => {
    for (const bad of [{ amount: AMOUNT + 1n }, { messageSender: DST_WALLET }, { destinationDomain: 9 }]) {
      const out = await withReceipt({ state: "confirmed", messages: [burnMessage(bad)], blockNumber: 1n }).readBurn(burned, wallets);
      expect(out.state).toBe("mismatch");
    }
    const two = await withReceipt({ state: "confirmed", messages: [burnMessage(), burnMessage()], blockNumber: 1n }).readBurn(burned, wallets);
    expect(two).toMatchObject({ state: "mismatch", error: expect.stringMatching(/exactly one/) });
  });

  it("passes a pending or reverted burn through", async () => {
    expect((await withReceipt({ state: "pending" }).readBurn(burned, wallets)).state).toBe("pending");
    expect((await withReceipt({ state: "failed" }).readBurn(burned, wallets)).state).toBe("failed");
  });

  const attestable = opFixture({ state: "BRIDGE_PENDING", sourceTxHash: BURN_HASH, message: burnMessage() });
  const circle = (message: string, status = "complete") =>
    irisReturning({ "/v2/messages/0": { messages: [{ message, attestation: "0xfeed", eventNonce: "1", status }] } });

  it("accepts Circle's attestation when it is the burn with only Circle's own fields filled in", async () => {
    const att = await withReceipt({ state: "pending" }, circle(burnMessage({}, true))).attestation(attestable, wallets);
    expect(att).toMatchObject({ state: "complete", attestation: "0xfeed", nonce: NONCE });
  });

  it("waits while Circle has not attested", async () => {
    expect((await withReceipt({ state: "pending" }, circle("0x00", "pending_confirmations")).attestation(attestable, wallets)).state).toBe("pending");
  });

  it("refuses a message that says something else than the burn, even a well-formed one", async () => {
    for (const bad of [{ amount: 1n }, { mintRecipient: `0x${"00".repeat(12)}${"aa".repeat(20)}` as `0x${string}` }, { feeExecuted: 99n, maxFee: 0n }]) {
      const att = await withReceipt({ state: "pending" }, circle(burnMessage(bad, true))).attestation(attestable, wallets);
      expect(
        att.state,
        JSON.stringify(bad, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
      ).toBe("mismatch");
    }
  });

  it("builds the mint from the attested message and reads whether it was already received", async () => {
    const op = opFixture({ attestedMessage: burnMessage({}, true), attestation: "0xfeed", nonce: NONCE });
    const adapter = new CctpAdapter({ chains: fakeChains({ allowance: 0n, receipt: { state: "pending" }, used: true }), table: TABLE });
    const tx = adapter.receiveTx(op);
    const { to, data } = parseTxPayload(tx.payload);
    expect(to).toBe(DST.messageTransmitter);
    expect(decodeFunctionData({ abi: messageTransmitterAbi, data }).args).toEqual([op.attestedMessage, "0xfeed"]);
    expect(await adapter.isReceived(op)).toBe(true);
    expect(adapter.mintedFrom(op.attestedMessage!)).toBe(AMOUNT);
    expect(() => adapter.receiveTx(opFixture())).toThrow(/no attestation/);
  });
});

describe("CCTP adapter with the real table", () => {
  it("won't build for Solana: the leg is plan-only", async () => {
    const adapter = new CctpAdapter({ chains: fakeChains({ allowance: 0n, receipt: { state: "pending" }, used: false }) });
    expect(adapter.support("ethereum", "solana")).toMatchObject({ supported: true, executable: false });
    await expect(adapter.nextSourceTx(opFixture({ sourceChain: "solana" as ChainKey }), wallets)).rejects.toThrow(/EVM CCTP chain/);
  });
});

describe("CCTP adapter: edges", () => {
  const solana = { kind: "solana", domain: 5, network: "mainnet", messageTransmitter: "m", tokenMessengerMinter: "t", usdc: "SolUsdc" } as const;
  const testnet = { ...SRC, network: "testnet" } as const;
  const noReader = { get: (_c: ChainKey) => ({}) as unknown as ChainDriver };
  const adapterOver = (
    table: ConstructorParameters<typeof CctpAdapter>[0]["table"],
    chains = fakeChains({ allowance: 0n, receipt: { state: "pending" }, used: false }),
  ) => new CctpAdapter({ chains, table, iris: irisReturning({ "/fees/": [{ finalityThreshold: 2000, minimumFee: 0 }] }) });

  it("says why two chains aren't connected, for a table of its own", () => {
    const a = adapterOver({ ...TABLE, solana, "bsc-testnet": testnet });
    expect(a.support(SRC_KEY, SRC_KEY)).toMatchObject({ supported: false, reason: expect.stringMatching(/same chain/) });
    expect(a.support(SRC_KEY, "bsc")).toMatchObject({ supported: false, reason: "bsc has no CCTP domain here" });
    expect(a.support("bsc", SRC_KEY).reason).toBe("bsc has no CCTP domain here");
    expect(a.support(SRC_KEY, "bsc-testnet")).toMatchObject({ supported: false, reason: expect.stringMatching(/testnet and a mainnet/) });
    expect(a.support(SRC_KEY, "solana")).toMatchObject({ supported: true, executable: false, reason: expect.stringMatching(/Solana/) });
  });

  it("refuses to quote a route that isn't connected, and uses Solana's attestation times from a Solana source", async () => {
    const a = adapterOver({ ...TABLE, solana });
    await expect(a.quote({ from: SRC_KEY, to: "bsc", amount: AMOUNT, speed: "standard" })).rejects.toThrow(/no CCTP domain/);
    const fromSolana = await a.quote({ from: "solana", to: SRC_KEY, amount: AMOUNT, speed: "standard" });
    expect(fromSolana.timeSec.max).toBeLessThan(300); // seconds, not the quarter hour of Ethereum
  });

  it("refuses to build or read where the chain can't read CCTP state, or the operation lacks what the step needs", async () => {
    const a = adapterOver(TABLE, noReader);
    await expect(a.nextSourceTx(opFixture(), wallets)).rejects.toThrow(/can't read CCTP state/);
    await expect(a.readBurn(opFixture({ sourceTxHash: BURN_HASH }), wallets)).rejects.toThrow(/can't read CCTP state/);
    await expect(a.isReceived(opFixture({ nonce: NONCE }))).rejects.toThrow(/can't read CCTP state/);
    const b = adapterOver(TABLE);
    await expect(b.readBurn(opFixture(), wallets)).rejects.toThrow(/no burn transaction/);
    await expect(b.attestation(opFixture({ sourceTxHash: BURN_HASH }), wallets)).rejects.toThrow(/not been read yet/);
    await expect(b.isReceived(opFixture())).rejects.toThrow(/no message nonce/);
  });

  it("refuses a stored message that is not the one Circle attested, even when both look like the plan", async () => {
    const a = new CctpAdapter({
      chains: fakeChains({ allowance: 0n, receipt: { state: "pending" }, used: false }),
      table: TABLE,
      iris: irisReturning({ "/v2/messages/0": { messages: [{ message: burnMessage({}, true), attestation: "0xfeed", eventNonce: "1", status: "complete" }] } }),
    });
    const stored = `${burnMessage()}00` as `0x${string}`; // as stored it is a byte longer
    const att = await a.attestation(opFixture({ sourceTxHash: BURN_HASH, message: stored }), wallets);
    expect(att).toMatchObject({ state: "mismatch", error: expect.stringMatching(/differs from the one the burn emitted/) });
  });

  it("builds its own Circle client when none is given", () => {
    expect(new CctpAdapter({ chains: noReader, table: TABLE }).assetOn(SRC_KEY)).toBe(SRC.usdc);
  });
});
