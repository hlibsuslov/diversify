import { getBase58Encoder, getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withRpcPriority } from "../../src/lib/rpc-priority.ts";
import type { PreparedTx, SignedTx } from "../../src/chains/types.ts";
import { generateSolanaKey } from "../../src/chains/solana/keys.ts";
import { messageFeeLamports } from "../../src/chains/solana/swap-guard.ts";
import {
  addr,
  driver,
  JUP,
  json,
  jupiterLikeTx,
  mockNetwork,
  parsedTx,
  RpcError,
  rpcContext,
  sig,
  sigInfo,
  TOKEN_PROGRAM,
  twoEndpoints,
  USDC,
  WSOL,
} from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const OWNER = addr(1);
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const sol = (n: number) => n * 1_000_000_000;
const status = (confirmationStatus: string | null, err: unknown = null, slot = 500) => ({
  slot,
  confirmations: confirmationStatus === "finalized" ? null : 3,
  err,
  status: err ? { Err: err } : { Ok: null },
  confirmationStatus,
});

describe("heights", () => {
  it("reads the slot at the configured commitment, and the processed slot for the head", async () => {
    // kit leaves out `commitment` when it is the RPC default, finalized.
    const slots: Record<string, number> = { confirmed: 1000, processed: 1005, finalized: 990 };
    const net = mockNetwork({ rpc: { getSlot: ([config]) => slots[(config as { commitment?: string } | undefined)?.commitment ?? "finalized"] } });
    const confirmed = driver({ commitment: "confirmed" });
    expect(await confirmed.getSafeHeight()).toBe(1000n);
    expect(await confirmed.getHead()).toBe(1005n);
    expect(await driver({ commitment: "finalized" }).getSafeHeight()).toBe(990n);
    expect(net.calls("getSlot")).toHaveLength(3);
  });
});

const RAW = await jupiterLikeTx(addr(9));

describe("getTxStatus", () => {
  const hash = sig(77);
  const signed = (lastValidHeight?: string): SignedTx => ({ hash, raw: RAW, validity: lastValidHeight ? { lastValidHeight } : {} });

  it("is pending while unknown and within the blockhash lifetime", async () => {
    mockNetwork({ rpc: { getBlockHeight: () => 1000, getSignatureStatuses: () => rpcContext([null]) } });
    expect(await driver().getTxStatus(signed("1000"))).toEqual({ state: "pending" });
  });

  it("is expired only once the block height is past the last valid height by the safety margin", async () => {
    let height = 1005;
    let alive = false;
    mockNetwork({ rpc: { getBlockHeight: () => height, getSignatureStatuses: () => rpcContext([null]), isBlockhashValid: () => rpcContext(alive) } });
    const d = driver();
    expect(await d.getTxStatus(signed("1000"))).toEqual({ state: "pending" });
    height = 1006;
    expect(await d.getTxStatus(signed("1000"))).toEqual({ state: "expired" });
    // A height that a provider named too low: the node still takes the blockhash, so it can land.
    alive = true;
    expect(await d.getTxStatus(signed("1000"))).toEqual({ state: "pending" });
    // Without a known lifetime a tx can never be declared expired.
    expect(await d.getTxStatus(signed())).toEqual({ state: "pending" });
  });

  it("asks for all the wallets' transactions in one request, and for the block height only when one could be over", async () => {
    let height = 1000;
    const other = sig(78);
    const net = mockNetwork({
      rpc: {
        getBlockHeight: () => height,
        getSignatureStatuses: ([list]) =>
          rpcContext((list as string[]).map((s) => (s === other ? { ...status("finalized"), err: { InsufficientFundsForFee: null } } : null))),
        getTransaction: () => null,
        isBlockhashValid: () => rpcContext(false),
      },
    });
    const d = driver();
    const look = () => Promise.all([d.getTxStatus(signed("1150")), d.getTxStatus({ ...signed("1150"), hash: other })]);
    expect((await look()).map((s) => s.state)).toEqual(["pending", "failed"]);
    expect(net.calls("getSignatureStatuses").map((c) => c.params[0])).toEqual([[hash, other]]);
    const asked = net.calls("getBlockHeight").length;
    await look();
    expect(net.calls("getSignatureStatuses")).toHaveLength(2);
    expect(net.calls("getBlockHeight")).toHaveLength(asked);
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    height = 1156;
    expect((await look())[0]).toEqual({ state: "expired" });
    now.mockRestore();
  });

  it("takes its quick pace back while its node is rate limiting", async () => {
    let limited = false;
    vi.stubGlobal("fetch", async () =>
      limited ? new Response("slow down", { status: 429, headers: { "retry-after": "60" } }) : json({ jsonrpc: "2.0", id: "1", result: 5 }),
    );
    const d = driver();
    await d.getSafeHeight();
    expect(d.pollMs).toBe(500);
    limited = true;
    await expect(withRpcPriority(2, () => d.getSafeHeight())).rejects.toThrow();
    expect(d.pollMs).toBeUndefined();
  });

  it("reads the block height before the status, so a tx landing in between is not reported expired", async () => {
    const order: string[] = [];
    mockNetwork({
      rpc: {
        getBlockHeight: () => (order.push("height"), 2000),
        getSignatureStatuses: () => (order.push("status"), rpcContext([status("finalized")])),
        getTransaction: () => parsedTx({ slot: 500, signers: [OWNER], others: [], pre: [sol(1)], post: [sol(1) - 5000] }),
      },
    });
    const result = await driver().getTxStatus(signed("1000"));
    expect(order.slice(0, 2)).toEqual(["height", "status"]);
    expect(result.state).toBe("confirmed");
  });

  it("is confirmed with fee, slot and, when watching, the owner's token gain", async () => {
    const ata = addr(4);
    const tx = parsedTx({
      slot: 500,
      fee: 9000,
      signers: [OWNER],
      others: [ata],
      pre: [sol(2), 2039280],
      post: [sol(2) - 9000, 2039280],
      preTokens: [{ accountIndex: 1, mint: JUP, owner: OWNER, amount: 100 }],
      postTokens: [{ accountIndex: 1, mint: JUP, owner: OWNER, amount: 3_057_680 }],
    });
    const net = mockNetwork({ rpc: { getBlockHeight: () => 10, getSignatureStatuses: () => rpcContext([status("confirmed")]), getTransaction: () => tx } });
    const d = driver();

    expect(await d.getTxStatus(signed("1000"), { owner: OWNER, asset: JUP })).toEqual({ state: "confirmed", fee: 9000n, height: 500n, amountOut: 3_057_580n });
    expect(await d.getTxStatus(signed("1000"))).toEqual({ state: "confirmed", fee: 9000n, height: 500n, amountOut: null });
    expect(net.calls("getSignatureStatuses")[0]!.params[1]).toEqual({ searchTransactionHistory: true });
  });

  it("a token sent to someone else whose account it opened costs the payer that account's rent too: it is part of the fee", async () => {
    const payer = addr(9);
    const ata = addr(4);
    const tx = parsedTx({
      slot: 500,
      fee: 5000,
      signers: [payer],
      others: [ata],
      pre: [sol(2), 0],
      post: [sol(2) - 5000 - 2_039_280, 2_039_280],
      preTokens: [],
      postTokens: [{ accountIndex: 1, mint: JUP, owner: OWNER, amount: 1_000 }],
    });
    // The transfer as the driver builds it: open the recipient's account, then transferChecked.
    mockNetwork({
      rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }), getAccountInfo: () => mintAccount({ decimals: 6 }) },
    });
    const [built] = await driver().buildTransfer(payer, JUP, OWNER, 1_000n);
    const transfer: SignedTx = { hash, raw: (built!.payload as { txBase64: string }).txBase64, validity: { lastValidHeight: "1000" } };
    mockNetwork({ rpc: { getBlockHeight: () => 10, getSignatureStatuses: () => rpcContext([status("finalized")]), getTransaction: () => tx } });
    expect(await driver().getTxStatus(transfer, { owner: OWNER, asset: JUP })).toMatchObject({
      state: "confirmed",
      fee: 5000n + 2_039_280n,
      amountOut: 1_000n,
    });
    // Anything that is not such a transfer (a swap's lamports may pay for more than rent) keeps the network's fee.
    expect(await driver().getTxStatus(signed("1000"), { owner: OWNER, asset: JUP })).toMatchObject({ fee: 5000n });
  });

  it("measures a native output with the fee added back", async () => {
    const tx = parsedTx({ slot: 500, fee: 5000, signers: [OWNER], others: [], pre: [sol(1)], post: [sol(1) + 80_000 - 5000] });
    mockNetwork({ rpc: { getBlockHeight: () => 10, getSignatureStatuses: () => rpcContext([status("finalized")]), getTransaction: () => tx } });
    const result = await driver().getTxStatus(signed("1000"), { owner: OWNER, asset: "native" });
    expect(result).toMatchObject({ state: "confirmed", amountOut: 80_000n });
  });

  it("waits for the configured commitment", async () => {
    mockNetwork({ rpc: { getBlockHeight: () => 10, getSignatureStatuses: () => rpcContext([status("confirmed")]) } });
    expect(await driver({ commitment: "finalized" }).getTxStatus(signed("1000"))).toEqual({ state: "pending" });
    vi.unstubAllGlobals();
    mockNetwork({ rpc: { getBlockHeight: () => 10, getSignatureStatuses: () => rpcContext([status("processed")]) } });
    expect(await driver({ commitment: "confirmed" }).getTxStatus(signed("1000"))).toEqual({ state: "pending" });
  });

  it("reports a landed but failed transaction with its fee and error", async () => {
    const err = { InstructionError: [2, { Custom: 6001 }] };
    const tx = parsedTx({ slot: 500, fee: 7000, signers: [OWNER], others: [], pre: [sol(1)], post: [sol(1) - 7000], err });
    mockNetwork({ rpc: { getBlockHeight: () => 10, getSignatureStatuses: () => rpcContext([status("finalized", err)]), getTransaction: () => tx } });
    expect(await driver().getTxStatus(signed("1000"))).toEqual({ state: "failed", fee: 7000n, error: '{"InstructionError":[2,{"Custom":6001}]}' });
  });

  it("stays pending when the status is known but the transaction body is not yet available", async () => {
    mockNetwork({ rpc: { getBlockHeight: () => 10, getSignatureStatuses: () => rpcContext([status("finalized")]), getTransaction: () => null } });
    expect(await driver().getTxStatus(signed("1000"))).toEqual({ state: "pending" });
  });
});

describe("simulate", () => {
  const payload = async (outAsset?: string): Promise<PreparedTx> => {
    mockNetwork({ rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 10 }) } });
    const wallet = generateSolanaKey().address;
    const [tx] = await driver().buildTransfer(wallet, "native", addr(5), 1_000n);
    vi.unstubAllGlobals();
    return { ...tx!, payload: { ...(tx!.payload as object), ...(outAsset ? { outAsset } : {}) } };
  };
  const simulation = (over: Record<string, unknown> = {}) =>
    rpcContext({
      err: null,
      logs: ["Program log: ok"],
      accounts: null,
      unitsConsumed: 1234,
      fee: 6000,
      preBalances: [sol(1), 1],
      postBalances: [sol(1) - 6000 + 90_000, 1],
      preTokenBalances: [],
      postTokenBalances: [],
      ...over,
    });

  it("simulates without signature verification and with a replaced blockhash", async () => {
    const tx = await payload();
    const net = mockNetwork({ rpc: { simulateTransaction: () => simulation(), getFeeForMessage: () => rpcContext(5000) } });
    const result = await driver().simulate(tx, addr(1));
    expect(result).toEqual({ ok: true, error: null, fee: 5000n, amountOut: null, logs: ["Program log: ok"] });
    expect(net.calls("simulateTransaction")[0]!.params[1]).toMatchObject({ sigVerify: false, replaceRecentBlockhash: true, encoding: "base64" });
  });

  it("falls back to the simulation's fee when the fee quote is unavailable", async () => {
    const tx = await payload();
    mockNetwork({ rpc: { simulateTransaction: () => simulation(), getFeeForMessage: () => rpcContext(null) } });
    expect((await driver().simulate(tx, addr(1))).fee).toBe(6000n);
  });

  it("reports the received amount of a swap output from the simulated balances", async () => {
    const wallet = addr(1);
    const tx = await payload(JUP);
    mockNetwork({
      rpc: {
        simulateTransaction: () =>
          simulation({
            preTokenBalances: [{ accountIndex: 1, mint: JUP, owner: wallet, uiTokenAmount: { amount: "10", decimals: 6, uiAmount: 0, uiAmountString: "0" } }],
            postTokenBalances: [
              { accountIndex: 1, mint: JUP, owner: wallet, uiTokenAmount: { amount: "3057590", decimals: 6, uiAmount: 3, uiAmountString: "3" } },
            ],
          }),
        getFeeForMessage: () => rpcContext(5000),
      },
    });
    expect((await driver().simulate(tx, wallet)).amountOut).toBe(3_057_580n);
  });

  it("reports a failing simulation with its error and logs", async () => {
    const tx = await payload();
    mockNetwork({
      rpc: {
        simulateTransaction: () => simulation({ err: { InstructionError: [1, { Custom: 6001 }] }, logs: ["Program log: slippage exceeded"] }),
        getFeeForMessage: () => rpcContext(5000),
      },
    });
    const result = await driver().simulate(tx, addr(1));
    expect(result).toMatchObject({ ok: false, error: '{"InstructionError":[1,{"Custom":6001}]}', logs: ["Program log: slippage exceeded"], amountOut: null });
    // Not a swap: nothing the market did.
    expect(result.failure).toBeUndefined();
  });

  it("says when the market refused a swap, and names the venue as Jupiter's routes do", async () => {
    const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
    const DLMM = "dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n";
    const tx = { ...(await payload(JUP)), label: "swap" };
    const failing = (code: number, logs: string[]) =>
      mockNetwork({
        rpc: { simulateTransaction: () => simulation({ err: { InstructionError: [3, { Custom: code }] }, logs }), getFeeForMessage: () => rpcContext(5000) },
        http: (url) => (url.endsWith("/program-id-to-label") ? json({ [DLMM]: "Meteora DLMM Pro" }) : undefined),
      });
    failing(6001, [`Program ${JUPITER} failed: custom program error: 0x1771`]);
    expect((await driver().simulate(tx, addr(1))).failure).toMatchObject({ kind: "slippage", programId: JUPITER, code: 6001 });
    failing(6020, [`Program ${DLMM} failed: custom program error: 0x1784`, `Program ${JUPITER} failed: custom program error: 0x1784`]);
    expect((await driver().simulate(tx, addr(1))).failure).toMatchObject({ kind: "route", programId: DLMM, code: 6020, venue: "Meteora DLMM Pro" });
  });
});

describe("balances", () => {
  const tokenAccount = (pubkey: string, amount: string) => ({
    pubkey,
    account: {
      data: {
        parsed: { info: { mint: USDC, owner: OWNER, tokenAmount: { amount, decimals: 6, uiAmount: 1, uiAmountString: "1" } }, type: "account" },
        program: "spl-token",
        space: 165,
      },
      executable: false,
      lamports: 2039280,
      owner: TOKEN_PROGRAM,
      rentEpoch: 0,
    },
  });

  it("returns lamports for native and the sum over all token accounts for a mint", async () => {
    const net = mockNetwork({
      rpc: {
        getBalance: () => rpcContext(1_500_000_000),
        getTokenAccountsByOwner: () => rpcContext([tokenAccount(addr(4), "1500000"), tokenAccount(addr(5), "250000")]),
      },
    });
    const d = driver();
    expect(await d.getBalance(OWNER, "native")).toBe(1_500_000_000n);
    expect(await d.getBalance(OWNER, USDC)).toBe(1_750_000n);
    expect(net.calls("getTokenAccountsByOwner")[0]!.params[1]).toEqual({ mint: USDC });
  });

  it("is zero for a mint the wallet has no account for", async () => {
    mockNetwork({ rpc: { getTokenAccountsByOwner: () => rpcContext([]) } });
    expect(await driver().getBalance(OWNER, USDC)).toBe(0n);
  });
});

const mintAccount = (info: Record<string, unknown>, owner = TOKEN_PROGRAM) =>
  rpcContext({
    data: {
      parsed: { type: "mint", info: { decimals: 6, supply: "1000000000", isInitialized: true, mintAuthority: null, freezeAuthority: null, ...info } },
      program: "spl-token",
      space: 82,
    },
    executable: false,
    lamports: 1461600,
    owner,
    rentEpoch: 0,
    space: 82,
  });

const jupiterListing = (extra: Record<string, unknown> = {}) =>
  json([{ id: JUP, name: "Jupiter", symbol: "JUP", decimals: 6, audit: { topHoldersPercentage: 14.9 }, ...extra }]);

describe("getTokenMeta", () => {
  it("reads decimals on-chain and symbol/name from Jupiter, caching the result", async () => {
    const net = mockNetwork({ rpc: { getAccountInfo: () => mintAccount({ decimals: 6 }) }, http: () => jupiterListing() });
    const d = driver();
    expect(await d.getTokenMeta(JUP)).toEqual({ address: JUP, symbol: "JUP", name: "Jupiter", decimals: 6 });
    expect(await d.getTokenMeta(JUP)).toEqual({ address: JUP, symbol: "JUP", name: "Jupiter", decimals: 6 });
    expect(net.httpCalls).toHaveLength(1);
    expect(net.httpCalls[0]!.url).toBe(`https://api.jup.ag/tokens/v2/search?query=${JUP}`);
    expect(net.calls("getAccountInfo")).toHaveLength(1);
  });

  it("describes the native coin without any network call", async () => {
    const net = mockNetwork({});
    expect(await driver().getTokenMeta("native")).toEqual({ address: "native", symbol: "SOL", name: "Solana", decimals: 9 });
    expect(net.rpcCalls).toHaveLength(0);
  });

  it("falls back to the short mint when Jupiter does not know the token or is down, and retries after an outage", async () => {
    let jupiter: () => Response = () => json([]);
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({ decimals: 9 }) }, http: () => jupiter() });
    const d = driver();
    expect(await d.getTokenMeta(JUP)).toMatchObject({ symbol: "JUPy…DvCN", name: "JUPy…DvCN", decimals: 9 });

    const d2 = driver();
    jupiter = () => new Response("down", { status: 503 });
    expect(await d2.getTokenMeta(JUP)).toMatchObject({ symbol: "JUPy…DvCN" });
    jupiter = () => jupiterListing();
    expect(await d2.getTokenMeta(JUP)).toMatchObject({ symbol: "JUP", name: "Jupiter" });
  });

  it("uses the on-chain Token-2022 metadata when Jupiter has nothing, and skips Jupiter on devnet", async () => {
    const meta = { extension: "tokenMetadata", state: { name: "PayPal USD", symbol: "PYUSD", mint: USDC } };
    const net = mockNetwork({ rpc: { getAccountInfo: () => mintAccount({ extensions: [meta] }, TOKEN_2022) }, http: () => json([]) });
    expect(await driver({ chain: "solana-devnet" }).getTokenMeta(USDC)).toMatchObject({ symbol: "PYUSD", name: "PayPal USD" });
    expect(net.httpCalls).toHaveLength(0);
  });

  it("rejects an address that is not a mint", async () => {
    mockNetwork({ rpc: { getAccountInfo: () => rpcContext(null) } });
    await expect(driver().getTokenMeta(JUP)).rejects.toThrow(/not a token mint/);
    await expect(driver().getTokenMeta("0x1")).rejects.toThrow(/Invalid Solana address/);
  });
});

describe("getUiMultiplier", () => {
  const read = (state: Record<string, unknown>) => {
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({ extensions: [{ extension: "scaledUiAmountConfig", state }] }, TOKEN_2022) } });
    return driver().getUiMultiplier(JUP);
  };
  const soon = Math.floor(Date.now() / 1000) + 3600;

  it("reads the multiplier that applies now, and the one that is set to follow", async () => {
    // SPYon's mint on 2026-12-22: both figures the same once a change applied.
    expect(await read({ multiplier: "1.011785", newMultiplier: "1.011785", newMultiplierEffectiveTimestamp: 1_797_000_000 })).toEqual({
      current: 1.011785,
      next: 1.011785,
      at: 1_797_000_000_000,
    });
    expect(await read({ multiplier: "1", newMultiplier: "10", newMultiplierEffectiveTimestamp: soon })).toEqual({ current: 1, next: 10, at: soon * 1000 });
    // The program leaves the old figure in place after the change: the time decides.
    expect(await read({ multiplier: "1", newMultiplier: "10", newMultiplierEffectiveTimestamp: 1_797_000_000 })).toMatchObject({ current: 10 });
  });

  it("is null for a mint without one and for figures that are no multiplier", async () => {
    for (const bad of ["0", "-1", "NaN", "", "Infinity"])
      expect(await read({ multiplier: bad, newMultiplier: bad, newMultiplierEffectiveTimestamp: 0 }), bad).toBeNull();
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({ decimals: 6 }) } });
    expect(await driver().getUiMultiplier(JUP)).toBeNull();
  });
});

describe("analyzeToken", () => {
  const routeFound = () =>
    json({
      inputMint: JUP,
      outputMint: WSOL,
      inAmount: "1000000",
      outAmount: "1",
      otherAmountThreshold: "1",
      swapMode: "ExactIn",
      slippageBps: 500,
      priceImpactPct: "0",
      routePlan: [{ swapInfo: { label: "Raydium" } }],
    });
  const noRoute = () => json({ error: "No routes found", errorCode: "NO_ROUTES_FOUND" }, 400);
  const http =
    (quote: () => Response, listing: () => Response = () => jupiterListing()) =>
    (url: string) =>
      url.includes("/tokens/") ? listing() : quote();
  const codes = (flags: { code: string }[]) => flags.map((f) => f.code);

  it("returns nothing for a clean token with a sell route, and nothing for the native coin", async () => {
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({}) }, http: http(routeFound) });
    expect(await driver().analyzeToken(JUP)).toEqual([]);
    expect(await driver().analyzeToken("native")).toEqual([]);
  });

  it("flags mint and freeze authorities", async () => {
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({ mintAuthority: addr(8), freezeAuthority: addr(9) }) }, http: http(routeFound) });
    const flags = await driver().analyzeToken(JUP);
    expect(flags.map((f) => [f.code, f.severity])).toEqual([
      ["mint_authority", "warn"],
      ["freeze_authority", "danger"],
    ]);
  });

  it("flags Token-2022 extensions: transfer fee, permanent delegate, non-transferable, hook, default-frozen", async () => {
    const extensions = [
      {
        extension: "transferFeeConfig",
        state: {
          newerTransferFee: { epoch: 9, maximumFee: 1000, transferFeeBasisPoints: 250 },
          olderTransferFee: { epoch: 1, maximumFee: 0, transferFeeBasisPoints: 100 },
          withheldAmount: 0,
        },
      },
      { extension: "permanentDelegate", state: { delegate: addr(8) } },
      { extension: "nonTransferable" },
      { extension: "transferHook", state: { authority: addr(8), programId: addr(9) } },
      { extension: "defaultAccountState", state: { accountState: "frozen" } },
      { extension: "metadataPointer", state: { authority: null, metadataAddress: null } },
    ];
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({ extensions }, TOKEN_2022) }, http: http(routeFound) });
    const flags = await driver().analyzeToken(JUP);
    expect(flags.map((f) => [f.code, f.severity])).toEqual([
      ["transfer_fee", "warn"],
      ["permanent_delegate", "danger"],
      ["non_transferable", "danger"],
      ["transfer_hook", "warn"],
      ["default_frozen", "danger"],
    ]);
    expect(flags[0]!.message).toContain("2.5%");
  });

  it("ignores inert extensions: a zero transfer fee, no delegate, a hook without a program", async () => {
    const extensions = [
      {
        extension: "transferFeeConfig",
        state: {
          newerTransferFee: { epoch: 1, maximumFee: 0, transferFeeBasisPoints: 0 },
          olderTransferFee: { epoch: 1, maximumFee: 0, transferFeeBasisPoints: 0 },
        },
      },
      { extension: "permanentDelegate", state: { delegate: null } },
      { extension: "transferHook", state: { authority: addr(8), programId: null } },
    ];
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({ extensions }, TOKEN_2022) }, http: http(routeFound) });
    expect(await driver().analyzeToken(JUP)).toEqual([]);
  });

  it("flags a token with no route back to SOL or USDC, trying both", async () => {
    const net = mockNetwork({ rpc: { getAccountInfo: () => mintAccount({}) }, http: http(noRoute) });
    const flags = await driver().analyzeToken(JUP);
    expect(codes(flags)).toEqual(["no_sell_route"]);
    expect(flags[0]!.severity).toBe("danger");
    const outputs = net.httpCalls.filter((c) => c.url.includes("/quote")).map((c) => new URL(c.url).searchParams.get("outputMint"));
    expect(outputs).toEqual([WSOL, USDC]);
  });

  it("accepts a USDC route when there is none to SOL", async () => {
    let n = 0;
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({}) }, http: http(() => (n++ === 0 ? noRoute() : routeFound())) });
    expect(await driver().analyzeToken(JUP)).toEqual([]);
  });

  it("does not call a rate limit or an outage 'no route'", async () => {
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({}) }, http: http(() => new Response("", { status: 429 })) });
    const flags = await driver().analyzeToken(JUP);
    expect(flags.map((f) => [f.code, f.severity])).toEqual([["route_check_skipped", "info"]]);
  });

  it("flags concentrated holders and Jupiter's suspicious marker when the token list is reachable", async () => {
    mockNetwork({
      rpc: { getAccountInfo: () => mintAccount({}) },
      http: http(routeFound, () => jupiterListing({ audit: { topHoldersPercentage: 83.5, isSus: true } })),
    });
    expect(codes(await driver().analyzeToken(JUP))).toEqual(["holder_concentration", "flagged_suspicious"]);
  });

  it("asks Jupiter again after some hours: a token flagged since is shown as flagged, and what it said stands while it can't be asked", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let audit: object = { topHoldersPercentage: 5, isSus: false };
    let up = true;
    const listing = vi.fn(() => (up ? jupiterListing({ audit }) : json({}, 500)));
    mockNetwork({ rpc: { getAccountInfo: () => mintAccount({}) }, http: http(routeFound, listing) });
    const d = driver();
    expect(await d.analyzeToken(JUP)).toEqual([]);
    audit = { topHoldersPercentage: 90, isSus: true };
    expect(await d.analyzeToken(JUP)).toEqual([]);
    expect(listing).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 24 * 3_600_000);
    expect(codes(await d.analyzeToken(JUP))).toEqual(["holder_concentration", "flagged_suspicious"]);
    up = false;
    vi.setSystemTime(Date.now() + 24 * 3_600_000);
    expect(codes(await d.analyzeToken(JUP))).toEqual(["holder_concentration", "flagged_suspicious"]);
    vi.useRealTimers();
  });

  it("flags an address that is not a mint, and skips the Jupiter checks on devnet", async () => {
    mockNetwork({ rpc: { getAccountInfo: () => rpcContext(null) } });
    expect(codes(await driver().analyzeToken(JUP))).toEqual(["not_a_mint"]);
    vi.unstubAllGlobals();

    const net = mockNetwork({ rpc: { getAccountInfo: () => mintAccount({ freezeAuthority: addr(9) }) } });
    expect(codes(await driver({ chain: "solana-devnet" }).analyzeToken(JUP))).toEqual(["freeze_authority"]);
    expect(net.httpCalls).toHaveLength(0);
  });
});

describe("buildTransfer", () => {
  const WALLET = generateSolanaKey();
  const blockhash = () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 });

  it("builds an unsigned native transfer with the latest blockhash", async () => {
    mockNetwork({ rpc: { getLatestBlockhash: blockhash } });
    const [tx] = await driver().buildTransfer(WALLET.address, "native", addr(5), 123_456n);
    expect(tx).toMatchObject({ label: "transfer", payload: { lastValidBlockHeight: 4242 } });
    const unsigned = getTransactionDecoder().decode(getBase64Encoder().encode((tx!.payload as { txBase64: string }).txBase64));
    expect(unsigned.signatures).toEqual({ [WALLET.address]: null });
    const signed = await driver().sign(tx!, WALLET.secret);
    expect(signed.hash).toMatch(/^[1-9A-HJ-NP-Za-km-z]{86,88}$/);
  });

  it("builds an SPL transfer: idempotent ATA creation plus transferChecked, with the program taken from the mint owner", async () => {
    mockNetwork({ rpc: { getLatestBlockhash: blockhash, getAccountInfo: () => mintAccount({ decimals: 6 }, TOKEN_2022) } });
    const [tx] = await driver().buildTransfer(WALLET.address, USDC, addr(5), 5_000_000n);
    const wire = Buffer.from((tx!.payload as { txBase64: string }).txBase64, "base64");
    // The mint owner (Token-2022) is a static account of the message, and the legacy Token program is not.
    expect(wire.includes(Buffer.from(getBase58Encoder().encode(TOKEN_2022)))).toBe(true);
    expect(wire.includes(Buffer.from(getBase58Encoder().encode(TOKEN_PROGRAM)))).toBe(false);
  });

  it("a token transfer to a recipient without its token account also costs that account's rent", async () => {
    const RENT = 2_039_280;
    const estimate = async (ataExists: boolean) => {
      mockNetwork({
        rpc: {
          getLatestBlockhash: blockhash,
          getAccountInfo: ([a]) => (a === USDC || ataExists ? mintAccount({ decimals: 6 }) : rpcContext(null)),
          getMinimumBalanceForRentExemption: () => RENT,
        },
      });
      return driver().estimateTransferFee(WALLET.address, USDC, addr(5), "standard");
    };
    const opened = await estimate(true);
    const bare = await estimate(false);
    expect(bare.fee - opened.fee).toBe(BigInt(RENT));
    expect(bare.maxFee - opened.maxFee).toBe(BigInt(RENT));
  });

  it("estimates a transfer's fee exactly: the fee of the transaction sign() picks for the level", async () => {
    mockNetwork({ rpc: { getLatestBlockhash: blockhash } });
    const d = driver();
    // 5000 per signature, plus 10k (standard) or 100k (fast) micro-lamports per CU over a 2,000-CU limit.
    const fees = { economy: 5000n, standard: 5020n, fast: 5200n };
    for (const level of ["economy", "standard", "fast"] as const) {
      expect(await d.estimateTransferFee(WALLET.address, "native", addr(5), level), level).toEqual({ fee: fees[level], maxFee: fees[level] });
      const [tx] = await d.buildTransfer(WALLET.address, "native", addr(5), 123_456n);
      const signed = getTransactionDecoder().decode(getBase64Encoder().encode((await d.sign(tx!, WALLET.secret, { feeLevel: level })).raw));
      expect(messageFeeLamports(signed), level).toBe(fees[level]);
      // The planner's figure for a send is the same, without building one.
      expect(await d.estimateDeliveryFee("native", level), level).toBe(fees[level]);
    }
    // A token send: 80,000 CU, so 800 (standard) or 8,000 (fast) lamports of priority on top of the signature.
    expect(await d.estimateDeliveryFee(null, "economy")).toBe(5000n);
    expect(await d.estimateDeliveryFee(null, "standard")).toBe(5800n);
    expect(await d.estimateDeliveryFee(null, "fast")).toBe(13_000n);
  });

  it("refuses tokens with a transfer hook, bad addresses and non-positive amounts", async () => {
    mockNetwork({
      rpc: {
        getLatestBlockhash: blockhash,
        getAccountInfo: () => mintAccount({ extensions: [{ extension: "transferHook", state: { programId: addr(9), authority: null } }] }, TOKEN_2022),
      },
    });
    const d = driver();
    await expect(d.buildTransfer(WALLET.address, USDC, addr(5), 1n)).rejects.toThrow(/transfer hook/);
    await expect(d.buildTransfer(WALLET.address, "native", "nope", 1n)).rejects.toThrow(/Invalid Solana address/);
    await expect(d.buildTransfer(WALLET.address, "native", addr(5), 0n)).rejects.toThrow(/positive/);
  });
});

describe("constructor", () => {
  it("only serves Solana chains and validates the priority-fee cap", () => {
    expect(() => driver({ chain: "ethereum" })).toThrow(/cannot serve/);
    expect(() => driver({ priorityFeeMaxLamports: -1 })).toThrow(/priorityFeeMaxLamports/);
    const d = driver({ chain: "solana-devnet" });
    expect([d.chain, d.kind]).toEqual(["solana-devnet", "solana"]);
  });
});

describe("provesNeverLanded", () => {
  const ours = sig(77);
  // Valid up to block 100,000: its blockhash is of block 99,850. Finalized tip: block 200,000 in slot 220,000.
  const signed: SignedTx = { hash: ours, raw: RAW, validity: { lastValidHeight: "100000" } };
  const from = { wallet: OWNER };
  const tip = (blockHeight = 200_000) => ({ absoluteSlot: 220_000, blockHeight, epoch: 1, slotIndex: 1, slotsInEpoch: 432000, transactionCount: 1 });
  type Entry = ReturnType<typeof sigInfo>;
  const NEW = sigInfo(sig(3), 150_000);
  const OLD = sigInfo(sig(2), 50_000);
  /** One endpoint; `lists` are the histories of the backends that answer it in turn. */
  const node = (lists: Entry[][], o: { height?: number; oldHeight?: number | null; alive?: boolean; list?: () => RpcError | undefined } = {}) => {
    let turn = 0;
    return mockNetwork({
      rpc: {
        getEpochInfo: () => tip(o.height),
        isBlockhashValid: () => rpcContext(o.alive ?? false),
        getSignatureStatuses: ([hashes]) =>
          rpcContext(
            (hashes as string[]).map((h) => (lists.some((l) => l.some((e) => e.signature === h && e.slot > 0)) && !o.list ? status("finalized") : null)),
          ),
        getFirstAvailableBlock: () => (turn++ % 2 ? 0 : 140_000),
        getBlockTime: () => 1_000,
        getBlock: ([slot]) =>
          o.oldHeight === null
            ? new RpcError(-32001, `Block ${String(slot)} cleaned up`)
            : { blockHeight: o.oldHeight ?? Math.floor((Number(slot) * 10) / 11), blockTime: 1, blockhash: addr(1), previousBlockhash: addr(2), parentSlot: 1 },
        getSignaturesForAddress: ([, config]) => {
          const refused = o.list?.();
          if (refused) return refused;
          const { before, limit } = config as { before?: string; limit: number };
          const list = lists[turn++ % lists.length]!;
          const start = before ? list.findIndex((e) => e.signature === before) + 1 : 0;
          return list.slice(start, start + limit);
        },
      },
    });
  };

  it("is true when one list goes from the finalized tip back past the transaction's blockhash, without it", async () => {
    const net = node([[NEW, OLD]]);
    expect(await driver().provesNeverLanded(signed, from)).toBe(true);
    // A node that has not processed the finalized tip refuses instead of answering. ("finalized" is the server's default.)
    expect(net.calls("getSignaturesForAddress")[0]!.params[1]).toEqual({ limit: 100, minContextSlot: 220_000 });
  });

  it("is false while a node still takes its blockhash, whatever height it was said to end at", async () => {
    node([[NEW, OLD]], { alive: true });
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
  });

  it("is false when it landed, whether it succeeded or failed", async () => {
    node([[{ ...sigInfo(ours, 90_000, { InstructionError: [3, { Custom: 6020 }] }) }, OLD]]);
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
  });

  it("is false when the list ends before the send, whatever the node says of its first block", async () => {
    node([[NEW]]);
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
    node([[]]);
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
  });

  it("is false behind a URL whose backends differ: the list of the short one is no proof with the first block of the long one", async () => {
    node([[NEW], [NEW]]);
    for (let i = 0; i < 4; i++) expect(await driver().provesNeverLanded(signed, from)).toBe(false);
  });

  it("is false when the older transaction is not proven older: its block came after the blockhash, or is gone", async () => {
    node([[NEW, OLD]], { oldHeight: 99_900 });
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
    node([[NEW, OLD]], { oldHeight: null });
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
  });

  const silent = () => vi.stubGlobal("fetch", async () => Promise.reject(new Error("connect ECONNREFUSED")));

  it("is true on one endpoint's complete list while another pruned the time or is dead: they abstain, whichever is first", async () => {
    const complete = () => node([[NEW, OLD]]);
    for (const abstains of [
      () => node([[]]),
      () => node([[NEW]]),
      silent,
      () => node([[NEW, OLD]], { list: () => new RpcError(-32601, "Method not found") }),
    ]) {
      expect(await twoEndpoints(complete, abstains).provesNeverLanded(signed, from)).toBe(true);
      expect(await twoEndpoints(abstains, complete).provesNeverLanded(signed, from)).toBe(true);
    }
  });

  it("is true although another endpoint accepts requests and never answers them", async () => {
    // AbortSignal.timeout runs on a real clock. The other endpoint is asked before this one's time is over, not after.
    let over = false;
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const c = new AbortController();
      setTimeout(() => {
        over = true;
        c.abort(new Error("timeout"));
      }, 300);
      return c.signal;
    });
    const hangs = () =>
      vi.stubGlobal(
        "fetch",
        (_: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason))),
      );
    let askedInTime = false;
    const complete = () =>
      node([[NEW, OLD]], {
        list: () => {
          askedInTime = !over;
          return undefined;
        },
      });
    const proof = twoEndpoints(hangs, complete).provesNeverLanded(signed, from);
    expect(await proof).toBe(true);
    expect(askedInTime).toBe(true);
    vi.restoreAllMocks();
  });

  it("is false when any endpoint says it landed, whatever the others prove", async () => {
    const complete = () => node([[NEW, OLD]]);
    const landed = () => node([[NEW, sigInfo(ours, 90_000)]]);
    expect(await twoEndpoints(complete, landed).provesNeverLanded(signed, from)).toBe(false);
    expect(await twoEndpoints(landed, complete).provesNeverLanded(signed, from)).toBe(false);
  });

  it("is false when no endpoint has a complete list, or none answers", async () => {
    expect(await twoEndpoints(() => node([[NEW]]), silent).provesNeverLanded(signed, from)).toBe(false);
    node([[NEW, OLD]], { list: () => new RpcError(429, "Too many requests") });
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
    mockNetwork({ rpc: {} });
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
  });

  it("is false while the blockhash may still be alive at the finalized tip", async () => {
    node([[OLD]], { height: 100_005 });
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
  });

  it("does not depend on this machine's clock", async () => {
    node([[NEW, sigInfo(sig(9), 99_000)]], { oldHeight: 99_900 }); // the wallet's transaction just before, and maybe ours lost behind it
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const skewMs of [-3_600_000, 0, 70_000, 3_600_000]) {
      vi.setSystemTime(1_800_000_000_000 + skewMs);
      expect(await driver().provesNeverLanded(signed, from)).toBe(false);
    }
  });

  it("reads page after page until the send", async () => {
    const newer = Array.from({ length: 150 }, (_, i) => sigInfo(sig(250 - i), 200_000 - i));
    node([[...newer, sigInfo(ours, 90_000), OLD]]);
    expect(await driver().provesNeverLanded(signed, from)).toBe(false);
    node([[...newer, OLD]]);
    expect(await driver().provesNeverLanded(signed, from)).toBe(true);
  });

  it("asks an endpoint that is rate limiting nothing more until its wait is over", async () => {
    let asked = 0;
    vi.stubGlobal("fetch", async () => {
      asked++;
      return new Response("slow down", { status: 429, headers: { "retry-after": "60" } });
    });
    const d = driver();
    expect(await d.provesNeverLanded(signed, from)).toBe(false);
    expect(await d.provesNeverLanded(signed, from)).toBe(false);
    expect(asked).toBe(1);
  });
});
