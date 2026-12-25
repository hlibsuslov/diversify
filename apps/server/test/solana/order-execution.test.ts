import { ed25519 } from "@noble/curves/ed25519.js";
import { getBase58Decoder, getBase64EncodedWireTransaction, getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JupiterError } from "../../src/chains/solana/jupiter.ts";
import { generateSolanaKey } from "../../src/chains/solana/keys.ts";
import { ORDER_PROGRAMS } from "../../src/chains/solana/order-guard.ts";
import type { PreparedTx, SignedTx } from "../../src/chains/types.ts";
import { addr, driver, json, mockNetwork, parsedTx, rpcContext, sig, sigInfo, simulation, tokenEntry, twoEndpoints, USDC } from "./helpers.ts";
import { orderLikeTx, reencode, type OrderTxOptions } from "./order-helpers.ts";

/** What the driver does with a Jupiter order after it was built: simulate, sign the wallet's part, hand it to /execute, follow it on the chain. */

const KEY = generateSolanaKey();
const A = KEY.address;
const MAKER = addr(201);
const OUT_MINT = addr(150);
const EXPIRES = 1_900_000_060;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const clock = (secondsLeft = 30) => vi.setSystemTime((EXPIRES - secondsLeft) * 1000);

async function prepared(o: Partial<OrderTxOptions> = {}, edit?: Parameters<typeof reencode>[1]) {
  const built = await orderLikeTx({ wallet: A, maker: MAKER, outputMint: OUT_MINT, expireAt: EXPIRES, ...o });
  const txBase64 = edit ? getBase64EncodedWireTransaction({ ...built.tx, messageBytes: reencode(built.tx, edit).messageBytes }) : built.base64;
  const order = { requestId: "req-1", intent: built.intent, loaded: [], opensAccounts: o.ataFunder === A ? 1 : 0 };
  const tx: PreparedTx = { label: "swap", recipient: A, payload: { txBase64, lastValidBlockHeight: 0, outAsset: built.intent.outputMint, order } };
  return { tx, built, order };
}

describe("simulating an order", () => {
  // Accounts: 0 maker (fee payer), 1 the wallet; the token entries are the wallet's USDC and output accounts.
  const balances = (over: Record<string, unknown> = {}) =>
    simulation({
      preBalances: [5_000_000_000, 5_000_000_000],
      postBalances: [4_999_990_000, 5_000_000_000],
      preTokenBalances: [tokenEntry(4, USDC, A, 20_000_000n)],
      postTokenBalances: [tokenEntry(4, USDC, A, 10_000_000n), tokenEntry(5, OUT_MINT, A, 2_811_025n)],
      fee: 10_000,
      ...over,
    });

  it("proves the swap from the balances of the exact bytes: the wallet pays no network fee and receives the output", async () => {
    clock();
    const { tx } = await prepared();
    const net = mockNetwork({ rpc: { simulateTransaction: () => balances() } });
    expect(await driver().simulate(tx, A)).toEqual({ ok: true, error: null, fee: 0n, exactFee: 0n, amountOut: 2_811_025n, logs: ["Program log: ok"] });
    expect(net.calls("simulateTransaction")[0]!.params[1]).toMatchObject({ sigVerify: false, replaceRecentBlockhash: true, encoding: "base64" });
  });

  it("refuses what the simulation shows to be wrong", async () => {
    clock();
    const { tx } = await prepared();
    mockNetwork({ rpc: { simulateTransaction: () => balances({ postBalances: [0, 1_000_000_000] }) } });
    expect(await driver().simulate(tx, A)).toMatchObject({ ok: false, error: expect.stringMatching(/SOL would change/) });
    mockNetwork({ rpc: { simulateTransaction: () => balances({ postTokenBalances: [tokenEntry(4, USDC, A, 10_000_000n), tokenEntry(5, OUT_MINT, A, 1n)] }) } });
    expect(await driver().simulate(tx, A)).toMatchObject({ ok: false, amountOut: 1n });
  });

  it("passes on a failed simulation and throws when the node returns too little to prove anything", async () => {
    clock();
    const { tx } = await prepared();
    mockNetwork({ rpc: { simulateTransaction: () => simulation({ err: { InstructionError: [3, { Custom: 6001 }] } }) } });
    expect(await driver().simulate(tx, A)).toMatchObject({ ok: false, error: expect.stringContaining("6001"), fee: null });
    mockNetwork({ rpc: { simulateTransaction: () => balances({ preTokenBalances: null }) } });
    await expect(driver().simulate(tx, A)).rejects.toThrow(/cannot be proven/);
  });

  it("checks the transaction again: another wallet, a changed amount, a quote that ran out while it waited", async () => {
    clock();
    const { tx } = await prepared();
    mockNetwork({ rpc: { simulateTransaction: () => balances() } });
    expect(await driver().simulate(tx, addr(5))).toMatchObject({ ok: false, error: expect.stringMatching(/another wallet/) });
    const { tx: changed } = await prepared({}, (m) => {
      const fill = m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.orderEngine)!;
      new DataView(fill.data.buffer).setBigUint64(8, 1n, true);
    });
    expect(await driver().simulate(changed, A)).toMatchObject({ ok: false, error: expect.stringMatching(/Safety check failed.*instead of/) });
    vi.setSystemTime((EXPIRES - 1) * 1000);
    await expect(driver().simulate(tx, A)).rejects.toThrow(/expired before it was signed/);
  });
});

describe("signing an order", () => {
  it("signs only the wallet's slot: the signature verifies, the market maker's is left empty, and the hash is the wallet's own", async () => {
    clock();
    const { tx } = await prepared();
    mockNetwork({ rpc: { getSlot: () => 480 } });
    const signed = await driver().sign(tx, KEY.secret);
    const wire = getTransactionDecoder().decode(getBase64Encoder().encode(signed.raw));
    expect(Object.keys(wire.signatures)).toEqual([MAKER, A]);
    expect(wire.signatures[MAKER as keyof typeof wire.signatures]).toBeNull();
    const mine = wire.signatures[A as keyof typeof wire.signatures]!;
    expect(ed25519.verify(mine, Uint8Array.from(wire.messageBytes), ed25519.getPublicKey(KEY.secret.slice(0, 32)))).toBe(true);
    expect(signed.hash).toBe(getBase58Decoder().decode(mine));
    expect(signed.order).toEqual({ requestId: "req-1", signedAt: Math.floor(Date.now() / 1000), taker: A, takerSignature: signed.hash, afterSlot: "480" });
    expect(signed.validity).toEqual({ lastValidHeight: "0" });
  });

  it("refuses another key, a transaction that changed since it was approved, and an order that ran out", async () => {
    clock();
    const { tx } = await prepared();
    await expect(driver().sign(tx, generateSolanaKey().secret)).rejects.toThrow(/different wallet/);
    const { tx: changed } = await prepared({}, (m) => {
      const fill = m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.orderEngine)!;
      new DataView(fill.data.buffer).setBigUint64(16, 1n, true);
    });
    await expect(driver().sign(changed, KEY.secret)).rejects.toThrow(/Refusing to sign.*below the approved minimum/);
    vi.setSystemTime((EXPIRES - 1) * 1000);
    await expect(driver().sign(tx, KEY.secret)).rejects.toThrow(/Refusing to sign.*about to expire/);
  });
});

describe("handing an order to /execute", () => {
  const signedOrder = async (): Promise<SignedTx> => {
    clock();
    const { tx } = await prepared();
    mockNetwork({ rpc: { getSlot: () => 480 } });
    return driver().sign(tx, KEY.secret);
  };
  const executeReply =
    (body: unknown, status = 200) =>
    (url: string) =>
      url.endsWith("/swap/v2/execute") ? json(body, status) : undefined;

  it("sends the wallet-signed transaction with its request id and returns the id Jupiter landed it under", async () => {
    const signed = await signedOrder();
    const net = mockNetwork({ http: executeReply({ status: "Success", signature: sig(5), code: 0, totalOutputAmount: "2811025" }) });
    expect(await driver({ jupiterApiKey: "k-123" }).broadcast(signed)).toEqual({ hash: sig(5) });
    const call = net.httpCalls[0]!;
    expect(call.url).toBe("https://api.jup.ag/swap/v2/execute");
    expect(call.init.method).toBe("POST");
    expect(JSON.parse(String(call.init.body))).toEqual({ signedTransaction: signed.raw, requestId: "req-1" });
    expect(new Headers(call.init.headers).get("x-api-key")).toBe("k-123");
  });

  it("works without a key: /execute has its own keyless bucket", async () => {
    const signed = await signedOrder();
    const net = mockNetwork({ http: executeReply({ status: "Success", signature: sig(5), code: 0 }) });
    await driver().broadcast(signed);
    expect(new Headers(net.httpCalls[0]!.init.headers).has("x-api-key")).toBe(false);
  });

  it("returns the id of a transaction that failed too: the chain, not this answer, says what happened to it", async () => {
    const signed = await signedOrder();
    mockNetwork({ http: executeReply({ status: "Failed", signature: sig(6), code: -1000, error: "Failed to land" }) });
    expect(await driver().broadcast(signed)).toEqual({ hash: sig(6) });
  });

  it("throws when Jupiter did not land it: the engine asks again until its blockhash is gone", async () => {
    const signed = await signedOrder();
    mockNetwork({ http: executeReply({ status: "Failed", code: -2003, error: "Quote expired" }) });
    await expect(driver().broadcast(signed)).rejects.toThrow(/did not land the order \(code -2003\): Quote expired/);
    mockNetwork({ http: executeReply({ status: "Failed", code: -1 }) });
    await expect(driver().broadcast(signed)).rejects.toThrow(/code -1\): Failed/);
    mockNetwork({ http: executeReply({ error: "Bad request", code: -2 }, 400) });
    await expect(driver().broadcast(signed)).rejects.toThrow(/code -2\): Bad request/);
    mockNetwork({ http: executeReply("not json", 400) });
    await expect(driver().broadcast(signed)).rejects.toThrow(/code -3\): Jupiter refused the transaction/);
    mockNetwork({ http: executeReply({ status: "Success", code: 0 }) });
    await expect(driver().broadcast(signed)).rejects.toBeInstanceOf(JupiterError);
  });

  it("throws on an outage, a server error or an answer it cannot read", async () => {
    const signed = await signedOrder();
    mockNetwork({ http: executeReply({ error: "down" }, 503) });
    await expect(driver().broadcast(signed)).rejects.toThrow(/HTTP 503/);
    mockNetwork({ http: executeReply({ nothing: true }) });
    await expect(driver().broadcast(signed)).rejects.toThrow(/unexpected shape/);
    vi.stubGlobal("fetch", () => Promise.reject(new Error("socket closed")));
    await expect(driver().broadcast(signed)).rejects.toThrow(/execute request failed: socket closed/);
  });
});

describe("following an order on the chain", () => {
  const taker = sig(40);
  const landed = sig(41);
  const order = { requestId: "req-1", signedAt: 1_900_000_000, taker: A, takerSignature: taker };
  const raw = async () => (await prepared()).built.base64;
  const status = (err: unknown = null) => ({ slot: 500, confirmations: null, err, status: err ? { Err: err } : { Ok: null }, confirmationStatus: "finalized" });
  const confirmedTx = () =>
    parsedTx({
      slot: 500,
      signers: [MAKER, A],
      others: [addr(120), addr(121)],
      pre: [9_000_000_000, 5_000_000_000],
      post: [8_999_990_000, 5_000_000_000],
      preTokens: [{ accountIndex: 2, mint: USDC, owner: A, amount: 20_000_000n }],
      postTokens: [
        { accountIndex: 2, mint: USDC, owner: A, amount: 10_000_000n },
        { accountIndex: 3, mint: OUT_MINT, owner: A, amount: 2_811_025n },
      ],
      fee: 10_000,
    });
  const watch = { owner: A, asset: OUT_MINT };

  const oursOnChain = (tx = confirmedTx()) => ({ ...tx, transaction: { ...tx.transaction, signatures: [landed, taker] } });

  it("does not believe an id that /execute named: a foreign transaction, landed or failed, says nothing of ours", async () => {
    const foreign = sig(90);
    const signed: SignedTx = { hash: foreign, raw: await raw(), validity: {}, order: { ...order, afterSlot: "505" } };
    const chain = (err: unknown, alive: boolean, there: boolean) =>
      mockNetwork({
        rpc: {
          getSignatureStatuses: ([h]) => rpcContext([(h as string[])[0] === foreign ? status(err) : there ? status() : null]),
          getTransaction: ([h]) => (h === landed ? oursOnChain() : h === foreign ? confirmedTx() : null),
          getSignaturesForAddress: () => [...(there ? [sigInfo(landed, 510)] : []), sigInfo(sig(62), 400)],
          isBlockhashValid: () => rpcContext(alive),
          getEpochInfo: () => ({ absoluteSlot: 5000, blockHeight: 4000, epoch: 1, slotIndex: 1, slotsInEpoch: 432000, transactionCount: 1 }),
        },
      });
    for (const err of [null, { InstructionError: [3, "Custom"] }]) {
      chain(err, true, false);
      expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "pending" });
      chain(err, false, true);
      expect(await driver().getTxStatus(signed, watch)).toMatchObject({ state: "confirmed", amountOut: 2_811_025n });
      expect(await driver().provesNeverLanded(signed, { wallet: A })).toBe(false);
      chain(err, false, false);
      expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "expired" });
      expect(await driver().provesNeverLanded(signed, { wallet: A })).toBe(true);
    }
  });

  it("finds ours when the id that /execute named is of nothing on the chain", async () => {
    const signed: SignedTx = { hash: sig(90), raw: await raw(), validity: {}, order: { ...order, afterSlot: "505" } };
    mockNetwork({
      rpc: {
        getSignatureStatuses: ([h]) => rpcContext([(h as string[])[0] === landed ? status() : null]),
        getTransaction: ([h]) => (h === landed ? oursOnChain() : null),
        getSignaturesForAddress: () => [sigInfo(landed, 510), sigInfo(sig(62), 400)],
        isBlockhashValid: () => rpcContext(false),
      },
    });
    expect(await driver().getTxStatus(signed, watch)).toMatchObject({ state: "confirmed" });
  });

  it("keeps the wallet's own signature when /execute names something that is no signature", async () => {
    clock();
    const { tx } = await prepared();
    mockNetwork({ rpc: { getSlot: () => 505 } });
    const signed = await driver().sign(tx, KEY.secret);
    mockNetwork({ http: () => json({ status: "Success", code: 0, signature: "not-a-signature" }) });
    expect(await driver().broadcast(signed)).toBeUndefined();
  });

  it("measures what the wallet received, and counts no network fee against it", async () => {
    const signed: SignedTx = { hash: landed, raw: await raw(), validity: { lastValidHeight: "0" }, order };
    const net = mockNetwork({ rpc: { getSignatureStatuses: () => rpcContext([status()]), getTransaction: () => oursOnChain() } });
    expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "confirmed", fee: 0n, height: 500n, amountOut: 2_811_025n });
    // The id Jupiter reported is the one asked about, and no block height is consulted.
    expect(net.calls("getSignatureStatuses")[0]!.params[0]).toEqual([landed]);
    expect(net.calls("getBlockHeight")).toHaveLength(0);
  });

  it("reports an order that landed and failed as failed, with no fee for the wallet", async () => {
    const signed: SignedTx = { hash: landed, raw: await raw(), validity: {}, order };
    mockNetwork({ rpc: { getSignatureStatuses: () => rpcContext([status({ InstructionError: [3, "Custom"] })]), getTransaction: () => oursOnChain() } });
    expect(await driver().getTxStatus(signed, watch)).toMatchObject({ state: "failed", fee: 0n });
    // An error under the id /execute named, while the transaction can't be read: whose it is is not known, so nothing failed yet.
    mockNetwork({
      rpc: {
        getSignatureStatuses: () => rpcContext([status({ InstructionError: [3, "Custom"] })]),
        getTransaction: () => null,
        isBlockhashValid: () => rpcContext(true),
      },
    });
    expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "pending" });
  });

  it("is pending while its blockhash can still land it, expired once it cannot", async () => {
    const signed: SignedTx = { hash: landed, raw: await raw(), validity: {}, order };
    let alive = true;
    const net = mockNetwork({
      rpc: { getTransaction: () => null, getSignaturesForAddress: () => [], isBlockhashValid: () => rpcContext(alive) },
    });
    expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "pending" });
    alive = false;
    expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "expired" });
    expect(net.calls("isBlockhashValid")[0]!.params[0]).toBe(addr(77));
  });

  describe("without /execute's answer (the hash is still the wallet's own signature)", () => {
    const unresolved = async (): Promise<SignedTx> => ({ hash: taker, raw: await raw(), validity: {}, order });
    const withSignatures = (signatures: string[]) => ({ ...confirmedTx(), transaction: { ...confirmedTx().transaction, signatures } });

    it("finds the landed transaction by the wallet's signature among its newest ones", async () => {
      const net = mockNetwork({
        rpc: {
          getSignaturesForAddress: () => [
            { ...sigInfo(sig(60), 520), blockTime: 1_900_000_012 },
            { ...sigInfo(landed, 510), blockTime: 1_900_000_010 },
          ],
          getTransaction: (params) => (params[0] === landed ? withSignatures([landed, taker]) : withSignatures([sig(60), sig(61)])),
          getSignatureStatuses: () => rpcContext([status()]),
        },
      });
      expect(await driver().getTxStatus(await unresolved(), watch)).toMatchObject({ state: "confirmed", amountOut: 2_811_025n });
      expect(net.calls("getSignatureStatuses")[0]!.params[0]).toEqual([landed]);
    });

    it("is pending, or expired once the blockhash is gone, when it is not among them", async () => {
      let alive = true;
      mockNetwork({
        rpc: {
          getSignaturesForAddress: () => [
            { ...sigInfo(sig(60), 520), blockTime: 1_900_000_010 },
            { ...sigInfo(sig(62), 400), blockTime: 1_899_999_000 }, // older than the signing: the search stops here
          ],
          getTransaction: () => withSignatures([sig(60), sig(61)]),
          isBlockhashValid: () => rpcContext(alive),
        },
      });
      const signed: SignedTx = { ...(await unresolved()), order: { ...order, afterSlot: "505" } };
      expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "pending" });
      alive = false;
      expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "expired" });
    });

    // "Expired" is an answer, not a proof: the refund waits for provesNeverLanded. A "pending" that never ends had no way out at all.
    it("is expired once its blockhash is dead, however long ago it was signed and however much came after it; that proves nothing", async () => {
      const signed: SignedTx = { ...(await unresolved()), order: { ...order, afterSlot: "505" } };
      const at = (slot: number) => mockNetwork({ rpc: { getSignaturesForAddress: () => [], isBlockhashValid: () => ({ context: { slot }, value: false }) } });
      at(1_505);
      expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "expired" });
      at(1_000_000);
      expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "expired" });

      const many = Array.from({ length: 250 }, (_, i) => sigInfo(sig(250 - i), 2_000 - i));
      mockNetwork({
        rpc: {
          getSignaturesForAddress: ([, c]) => {
            const { before, limit } = c as { before?: string; limit: number };
            const start = before ? many.findIndex((e) => e.signature === before) + 1 : 0;
            return [...many, sigInfo(sig(251), 400)].slice(start, start + limit);
          },
          getTransaction: () => withSignatures([sig(60), sig(61)]),
          isBlockhashValid: () => rpcContext(false),
          getSignatureStatuses: () => rpcContext([null]),
          getEpochInfo: () => ({ absoluteSlot: 5000, blockHeight: 4000, epoch: 1, slotIndex: 1, slotsInEpoch: 432000, transactionCount: 1 }),
        },
      });
      expect(await driver().getTxStatus(signed, watch)).toEqual({ state: "expired" });
      expect(await driver().provesNeverLanded(signed, { wallet: A })).toBe(false);
    });

    describe("and this machine's clock is wrong", () => {
      // Signed when slot 505 was finalized; it landed in slot 510, and the chain dates that block 10 or 70 s before the local time.
      const skewed = async (aheadSec: number): Promise<SignedTx> => ({
        ...(await unresolved()),
        order: { ...order, signedAt: 1_900_000_000 + aheadSec, afterSlot: "505" },
      });
      const chain = (alive: boolean, landedThere = true) =>
        mockNetwork({
          rpc: {
            getSignaturesForAddress: () => [
              ...(landedThere ? [{ ...sigInfo(landed, 510), blockTime: 1_900_000_000 }] : []),
              { ...sigInfo(sig(62), 400), blockTime: 1_899_999_000 },
            ],
            getTransaction: (params) => (params[0] === landed ? withSignatures([landed, taker]) : withSignatures([sig(62), sig(61)])),
            getSignatureStatuses: ([h]) => rpcContext([(h as string[])[0] === landed && landedThere ? status() : null]),
            isBlockhashValid: () => rpcContext(alive),
            getEpochInfo: () => ({ absoluteSlot: 5000, blockHeight: 4000, epoch: 1, slotIndex: 1, slotsInEpoch: 432000, transactionCount: 1 }),
          },
        });
      const from = { wallet: A };

      it.each([-3600, -10, 0, 10, 70, 3600])("finds the landed order when the clock is %i s ahead: never expired, never refunded", async (ahead) => {
        chain(false);
        const signed = await skewed(ahead);
        expect(await driver().getTxStatus(signed, watch)).toMatchObject({ state: "confirmed" });
        expect(await driver().provesNeverLanded(signed, from)).toBe(false);
      });

      it("landed on an endpoint that pruned what came before it: that wins over another one's complete list without it", async () => {
        const short = () =>
          mockNetwork({
            rpc: {
              getSignaturesForAddress: () => [sigInfo(sig(60), 520), sigInfo(landed, 510)],
              getTransaction: (params) => (params[0] === landed ? withSignatures([landed, taker]) : null),
              getSignatureStatuses: () => rpcContext([null]),
              isBlockhashValid: () => rpcContext(false),
              getEpochInfo: () => ({ absoluteSlot: 5000, blockHeight: 4000, epoch: 1, slotIndex: 1, slotsInEpoch: 432000, transactionCount: 1 }),
            },
          });
        const signed = await skewed(0);
        expect(await twoEndpoints(() => chain(false, false), short).provesNeverLanded(signed, from)).toBe(false);
        expect(
          await twoEndpoints(
            () => chain(false, false),
            () => mockNetwork({ rpc: {} }),
          ).provesNeverLanded(signed, from),
        ).toBe(true);
      });

      it("is expired, and proven never landed, by slots alone", async () => {
        chain(false, false);
        expect(await driver().getTxStatus(await skewed(70), watch)).toEqual({ state: "expired" });
        expect(await driver().provesNeverLanded(await skewed(70), from)).toBe(true);
      });

      it("an order signed before slots were stored is still found, and is never proven", async () => {
        chain(false);
        const old: SignedTx = { ...(await unresolved()), order: { ...order, signedAt: 1_900_000_070 } };
        expect(await driver().getTxStatus(old, watch)).toMatchObject({ state: "confirmed" });
        // A clock two days ahead looks in the wrong place and finds nothing: expired, and never proven.
        const lost: SignedTx = { ...old, order: { ...order, signedAt: 1_900_172_800 } };
        expect(await driver().getTxStatus(lost, watch)).toEqual({ state: "expired" });
        expect(await driver().provesNeverLanded(lost, from)).toBe(false);
        chain(true, false);
        expect(await driver().getTxStatus(old, watch)).toEqual({ state: "pending" });
        chain(false, false);
        expect(await driver().getTxStatus(old, watch)).toEqual({ state: "expired" });
        expect(await driver().provesNeverLanded(old, from)).toBe(false);
      });
    });
  });
});
