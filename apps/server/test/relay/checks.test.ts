import { CHAIN_STABLES } from "@diversify/shared";
import { decodeFunctionData, encodeFunctionData, maxUint256, parseAbi, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { type ExpectedRelayMove, type RelayRefusal, type RelayVerdict, verifyRelayQuote } from "../../src/chains/relay/checks.ts";
import type { RelayQuote } from "../../src/chains/relay/schema.ts";
import { cloneQuote, evmTx, expectedFor, fixture, loadFixtures, moveOf, orderOf, relayInstruction, reseal, solanaTx, type RelayFixture } from "./fixtures.ts";

const APPROVE = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
const DEPOSIT = parseAbi(["function depositErc20(address depositor, address token, uint256 amount, bytes32 id)"]);
const DEPOSIT_NO_AMOUNT = parseAbi(["function depositErc20(address depositor, address token, bytes32 id)"]);
const DEPOSITORY = "0x4cd00e387622c35bddb9b4c962c136462338bc31";
const STRANGER_EVM = "0x00000000000000000000000000000000DeaDBeef";
const STRANGER_SOL = "Dodg2HifwU8rmaVVyMyUZDGTRbqAJTyVYxXPwcbNpBKc";
const RELAY_PROGRAM = "99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2";

const ETH_TO_SOL = "ethereum-usdc-to-solana-usdc-10";
const BSC_TO_ETH = "bsc-usdt-to-ethereum-usdt-10";
const SOL_TO_BSC = "solana-usdc-to-bsc-usdt-10";
const EVM_ORIGIN = [ETH_TO_SOL, BSC_TO_ETH] as const;

/** Verifies a bent copy of a fixture; `over` bends what was expected instead. */
async function run(f: RelayFixture, bend?: (q: RelayQuote) => void, over?: Partial<ExpectedRelayMove>): Promise<RelayVerdict> {
  const q = cloneQuote(f);
  bend?.(q);
  return verifyRelayQuote(q, expectedFor(f, over));
}

function refused(v: RelayVerdict, code: RelayRefusal, reason?: RegExp): void {
  expect(v.ok).toBe(false);
  if (v.ok) return;
  expect(v.code).toBe(code);
  if (reason) expect(v.reason).toMatch(reason);
}

/** A forger's change: the order is bent and its id recomputed everywhere, so nothing but the change itself is wrong with the quote. */
const forge = (change: (q: RelayQuote) => void) => (q: RelayQuote) => {
  change(q);
  reseal(q);
};

function redoDeposit(q: RelayQuote, patch: Partial<{ depositor: string; token: string; amount: bigint; id: string }>): void {
  const tx = evmTx(q, "deposit");
  const { args } = decodeFunctionData({ abi: DEPOSIT, data: tx.data });
  const [depositor, token, amount, id] = args;
  tx.data = encodeFunctionData({
    abi: DEPOSIT,
    functionName: "depositErc20",
    args: [(patch.depositor ?? depositor) as Hex, (patch.token ?? token) as Hex, patch.amount ?? amount, (patch.id ?? id) as Hex],
  });
}

function redoApprove(q: RelayQuote, patch: Partial<{ spender: string; amount: bigint }>): void {
  const tx = evmTx(q, "approve");
  const { args } = decodeFunctionData({ abi: APPROVE, data: tx.data });
  tx.data = encodeFunctionData({ abi: APPROVE, functionName: "approve", args: [(patch.spender ?? args[0]) as Hex, patch.amount ?? args[1]] });
}

const hexBytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"));
function patchRelayData(q: RelayQuote, patch: (data: Uint8Array) => void): void {
  const ix = relayInstruction(q);
  const data = hexBytes(ix.data);
  patch(data);
  ix.data = Buffer.from(data).toString("hex");
}

describe("every recorded quote passes against what was asked", () => {
  it.each(loadFixtures().map((f) => [f.name, f] as const))("%s", async (_name, f) => {
    const v = await verifyRelayQuote(f.response, expectedFor(f));
    expect(v.ok, v.ok ? "" : `${v.code}: ${v.reason}`).toBe(true);
    if (!v.ok) return;
    const move = moveOf(f);
    const proto = (f.response as RelayQuote).protocol!.v2;
    expect(v.orderId).toBe(proto.orderId);
    expect(v.requestId).toBe((f.response as RelayQuote).requestId);
    expect(v.minimumOut).toBeLessThan(v.quotedOut);
    expect(v.quotedOut).toBe(BigInt(proto.orderData.output.payments[0]!.expectedAmount));
    expect(v.orderDeadline).toBe(proto.orderData.output.deadline);
    expect(v.originGasUsd).toBeGreaterThanOrEqual(0);

    if (move.originChain === "solana") {
      expect(v.steps).toHaveLength(1);
      const step = v.steps[0]!;
      expect(step.family).toBe("svm");
      if (step.family !== "svm") return;
      const relay = step.instructions.find((i) => i.programId === RELAY_PROGRAM)!;
      expect(relay.data).toHaveLength(48);
      expect(relay.keys.filter((k) => k.isSigner).map((k) => k.pubkey)).toEqual([move.user]);
    } else {
      expect(v.steps.map((s) => s.id)).toEqual(["approve", "deposit"]);
      for (const step of v.steps) {
        expect(step.family).toBe("evm");
        if (step.family !== "evm") continue;
        expect(step.from).toBe(move.user.toLowerCase());
        expect(step.value).toBe(0n);
      }
      // What we sign is what we decoded, and the targets come from the pinned constants.
      const [approve, deposit] = v.steps as [Extract<(typeof v.steps)[number], { family: "evm" }>, Extract<(typeof v.steps)[number], { family: "evm" }>];
      expect(approve.to).toBe(move.originCurrency);
      expect(deposit.to).toBe(DEPOSITORY);
      expect(approve.data).toBe(evmTx(cloneQuote(f), "approve").data);
      expect(deposit.data).toBe(evmTx(cloneQuote(f), "deposit").data);
    }
  });

  it("covers both coins, both directions of the 18/6 decimals, and all three origin chains", () => {
    const moves = loadFixtures().map(moveOf);
    expect(new Set(moves.map((m) => m.originChain))).toEqual(new Set(["ethereum", "bsc", "solana"]));
    expect(new Set(moves.map((m) => m.destChain))).toEqual(new Set(["ethereum", "bsc", "solana"]));
    expect(moves.some((m) => m.originChain === "bsc" && m.destChain === "ethereum")).toBe(true);
    expect(moves.some((m) => m.originChain === "ethereum" && m.destChain === "bsc")).toBe(true);
    expect(new Set(moves.map((m) => m.amount)).size).toBeGreaterThan(3);
  });
});

describe("who gets paid and who is refunded", () => {
  it.each(loadFixtures().map((f) => [f.name, f] as const))("refuses a recipient that is not ours: %s", async (_name, f) => {
    const dest = moveOf(f).destChain;
    const stranger = dest === "solana" ? STRANGER_SOL : STRANGER_EVM;
    // The quote's summary says so.
    refused(await run(f, (q) => (q.details.recipient = stranger)), "wallet_mismatch", /recipient/);
    // The order, as read, pays a stranger.
    refused(await run(f, (q) => (orderOf(q).output.payments[0]!.recipient = stranger)), "wallet_mismatch", /destination wallet/);
    // A forger's answer is consistent: the order is changed and its id recomputed, and every other field still looks right.
    refused(
      await run(
        f,
        forge((q) => {
          orderOf(q).output.payments[0]!.recipient = stranger;
        }),
      ),
      "wallet_mismatch",
      /destination wallet/,
    );
    // The asked-for recipient is not the one in the answer.
    refused(await run(f, undefined, { recipient: stranger }), "wallet_mismatch");
  });

  it.each(loadFixtures().map((f) => [f.name, f] as const))("refuses a refund that does not go back to the source wallet: %s", async (_name, f) => {
    const move = moveOf(f);
    const stranger = move.originChain === "solana" ? STRANGER_SOL : STRANGER_EVM;
    const originRefund = (q: RelayQuote) => orderOf(q).inputs[0]!.refunds.find((r) => r.recipient.toLowerCase() === move.refundTo.toLowerCase())!;
    refused(
      await run(
        f,
        forge((q) => {
          originRefund(q).recipient = stranger;
        }),
      ),
      "wallet_mismatch",
      /refunds to a wallet/,
    );
    refused(
      await run(
        f,
        forge((q) => {
          orderOf(q).inputs[0]!.refunds = orderOf(q).inputs[0]!.refunds.filter((r) => r !== originRefund(q));
        }),
      ),
      "wallet_mismatch",
    );
    refused(await run(f, undefined, { refundTo: stranger }), "wallet_mismatch");
    // A refund to the destination wallet is allowed (it is ours); to a stranger on that chain is not.
    const destStranger = move.destChain === "solana" ? STRANGER_SOL : STRANGER_EVM;
    refused(
      await run(f, (q) => {
        const dest = orderOf(q).inputs[0]!.refunds.find((r) => r !== originRefund(q))!;
        dest.recipient = destStranger;
        reseal(q);
      }),
      "wallet_mismatch",
    );
  });

  it("refuses a sender that is not the source wallet", async () => {
    for (const name of [ETH_TO_SOL, SOL_TO_BSC]) {
      const f = fixture(name);
      refused(await run(f, (q) => (q.details.sender = moveOf(f).originChain === "solana" ? STRANGER_SOL : STRANGER_EVM)), "wallet_mismatch", /sender/);
      refused(await run(f, undefined, { user: moveOf(f).originChain === "solana" ? STRANGER_SOL : STRANGER_EVM }), "wallet_mismatch");
    }
  });

  it("refuses an order whose id is not the hash of its data, and any quote without an order", async () => {
    const f = fixture(ETH_TO_SOL);
    refused(await run(f, (q) => (orderOf(q).salt = "0x01")), "order_mismatch", /hash/);
    refused(await run(f, (q) => (q.protocol!.v2.orderId = `0x${"11".repeat(32)}`)), "order_mismatch", /hash/);
    refused(await run(f, (q) => delete q.protocol), "no_order");
  });

  it("refuses an order that is not a plain payment to one wallet", async () => {
    const f = fixture(ETH_TO_SOL);
    refused(
      await run(
        f,
        forge((q) => {
          orderOf(q).version = "v2";
        }),
      ),
      "order_mismatch",
      /version/,
    );
    refused(await run(f, (q) => (orderOf(q).fees = [{ recipient: "x" }])), "order_mismatch", /fees/);
    refused(await run(f, (q) => (orderOf(q).output.calls = ["0x00"])), "order_mismatch", /calls/);
    refused(
      await run(
        f,
        forge((q) => {
          orderOf(q).output.payments.push({ ...orderOf(q).output.payments[0]! });
        }),
      ),
      "order_mismatch",
      /exactly one output/,
    );
    refused(
      await run(
        f,
        forge((q) => {
          orderOf(q).inputs.push(structuredClone(orderOf(q).inputs[0]!));
        }),
      ),
      "order_mismatch",
      /exactly one input/,
    );
    refused(
      await run(
        f,
        forge((q) => {
          orderOf(q).output.payments[0]!.currency = CHAIN_STABLES.solana[1]!.address;
        }),
      ),
      "order_mismatch",
      /coin other than/,
    );
    // An order for a chain the hash cannot be redone for is refused by what it says, before any hash.
    refused(await run(f, (q) => (orderOf(q).output.chainId = "bnb")), "order_mismatch", /chain other than the destination/);
    refused(
      await run(
        f,
        forge((q) => {
          orderOf(q).inputs[0]!.payment.amount = String(BigInt(orderOf(q).inputs[0]!.payment.amount) + 1n);
        }),
      ),
      "order_mismatch",
      /input/,
    );
    refused(await run(f, (q) => (orderOf(q).inputs[0]!.refunds[0]!.chainId = "base")), "order_mismatch", /neither/);
    refused(
      await run(
        f,
        forge((q) => {
          orderOf(q).inputs[0]!.refunds[0]!.currency = CHAIN_STABLES.ethereum[1]!.address;
        }),
      ),
      "order_mismatch",
      /refunds in a coin/,
    );
  });

  it("refuses a fill or refund contract that is not Relay's pinned router", async () => {
    const eth = fixture(ETH_TO_SOL);
    const evmRefund = (q: RelayQuote) => orderOf(q).inputs[0]!.refunds.find((r) => r.chainId === "ethereum")!;
    const stranger = `0x${"0".repeat(24)}${STRANGER_EVM.slice(2).toLowerCase()}`;
    refused(
      await run(
        eth,
        forge((q) => {
          evmRefund(q).extraData = stranger as Hex;
        }),
      ),
      "order_mismatch",
      /router/,
    );
    refused(
      await run(
        eth,
        forge((q) => {
          orderOf(q).output.extraData = "0x01";
        }),
      ),
      "order_mismatch",
      /router/,
    );
    const bsc = fixture(SOL_TO_BSC);
    refused(
      await run(
        bsc,
        forge((q) => {
          orderOf(q).output.extraData = stranger as Hex;
        }),
      ),
      "order_mismatch",
      /router/,
    );
    // The v3 router is accepted as well as v3.2.
    const v3 = `0x${"0".repeat(24)}b92fe925dc43a0ecde6c8b1a2709c170ec4fff4f` as Hex;
    expect(
      (
        await run(
          bsc,
          forge((q) => {
            orderOf(q).output.extraData = v3;
          }),
        )
      ).ok,
    ).toBe(true);
  });

  it("refuses payment details that name another depository, coin or amount", async () => {
    for (const name of [ETH_TO_SOL, SOL_TO_BSC]) {
      const f = fixture(name);
      const stranger = moveOf(f).originChain === "solana" ? STRANGER_SOL : STRANGER_EVM;
      refused(await run(f, (q) => (q.protocol!.v2.paymentDetails.depository = stranger)), "order_mismatch", /payment details/);
      refused(await run(f, (q) => (q.protocol!.v2.paymentDetails.amount = "1")), "order_mismatch", /payment details/);
      refused(await run(f, (q) => (q.protocol!.v2.paymentDetails.chainId = "bnb")), "order_mismatch", /payment details/);
    }
  });
});

describe("what is asked: chains, coins, exact amount", () => {
  it.each(loadFixtures().map((f) => [f.name, f] as const))("refuses an amount off by one, either way: %s", async (_name, f) => {
    const amount = moveOf(f).amount;
    refused(await run(f, undefined, { amount: amount + 1n }), "route_mismatch", /instead of/);
    refused(await run(f, undefined, { amount: amount - 1n }), "route_mismatch", /instead of/);
    // A forger who changes the amount everywhere, and reseals, is still not what we asked for.
    refused(
      await run(f, (q) => {
        q.details.currencyIn.amount = String(amount + 1n);
        orderOf(q).inputs[0]!.payment.amount = String(amount + 1n);
        q.protocol!.v2.paymentDetails.amount = String(amount + 1n);
        reseal(q);
      }),
      "route_mismatch",
    );
  });

  it.each(loadFixtures().map((f) => [f.name, f] as const))("refuses another coin than the one asked for: %s", async (_name, f) => {
    const move = moveOf(f);
    const other = (chain: typeof move.originChain, current: string) => CHAIN_STABLES[chain].find((s) => s.address !== current)!.address;
    refused(await run(f, undefined, { destCurrency: other(move.destChain, move.destCurrency) }), "route_mismatch", /output/);
    refused(await run(f, undefined, { originCurrency: other(move.originChain, move.originCurrency) }), "route_mismatch", /input/);
    refused(await run(f, (q) => (q.details.currencyOut.currency.address = other(move.destChain, move.destCurrency))), "route_mismatch", /output/);
    refused(await run(f, (q) => (q.details.currencyOut.currency.chainId = 8453)), "route_mismatch", /output/);
    refused(await run(f, (q) => (q.details.currencyIn.currency.chainId = 8453)), "route_mismatch", /input/);
  });

  it("refuses moves it does not make", async () => {
    const f = fixture(ETH_TO_SOL);
    refused(
      await run(f, undefined, { destChain: "ethereum", destCurrency: CHAIN_STABLES.ethereum[0]!.address, recipient: moveOf(f).user }),
      "unsupported_route",
      /one chain/,
    );
    refused(await run(f, undefined, { originCurrency: "0x0000000000000000000000000000000000000000" }), "unsupported_route", /CHAIN_STABLES/);
    refused(await run(f, undefined, { destCurrency: "So11111111111111111111111111111111111111112" }), "unsupported_route");
    refused(await run(f, undefined, { destChain: "base" as never }), "unsupported_route");
  });

  it("refuses expectations that make no sense instead of guessing", async () => {
    const f = fixture(ETH_TO_SOL);
    refused(await run(f, undefined, { amount: 0n }), "bad_expectation");
    refused(await run(f, undefined, { maxFeePct: Number.NaN }), "bad_expectation");
    refused(await run(f, undefined, { maxFeePct: -1 }), "bad_expectation");
    refused(await run(f, undefined, { maxFeePct: 100 }), "bad_expectation");
    refused(await run(f, undefined, { maxSlippagePct: 120 }), "bad_expectation");
    refused(await run(f, undefined, { now: 0 }), "bad_expectation");
    refused(await run(f, undefined, { recipient: "not a wallet" }), "bad_expectation");
    refused(await run(f, undefined, { user: moveOf(f).recipient }), "bad_expectation");
    refused(await run(f, undefined, { maxPriorityLamports: -5 }), "bad_expectation");
  });

  it("refuses an answer that does not have the documented shape", async () => {
    const f = fixture(ETH_TO_SOL);
    for (const raw of [null, "quote", {}, { requestId: "0x1", steps: [] }]) {
      const v = await verifyRelayQuote(raw, expectedFor(f));
      refused(v, "malformed");
    }
    refused(await run(f, (q) => (q.steps = [])), "malformed");
    refused(await run(f, (q) => (q.requestId = "0x1234")), "malformed");
    refused(await run(f, (q) => (evmTx(q, "deposit").value = "-1")), "malformed");
    refused(await run(f, (q) => (evmTx(q, "deposit").data = "0xzz" as Hex)), "malformed");
  });
});

describe("cost, floor and expiry", () => {
  it("compares dollars, not base units: 18-decimal USDT on BNB Smart Chain against 6-decimal USDT on Ethereum", async () => {
    // The coins alone: the network fee has its own test (test/lanes/full-cost.test.ts).
    const noGas = (q: RelayQuote) => void delete q.fees;
    const f = fixture(BSC_TO_ETH);
    const out = BigInt(orderOf(cloneQuote(f)).output.payments[0]!.expectedAmount);
    const inScaled = moveOf(f).amount; // 10 USDT in 18 decimals
    const outScaled = out * 10n ** 12n;
    const costPpm = Number(((inScaled - outScaled) * 1_000_000n) / inScaled);
    expect(costPpm).toBeGreaterThan(0);
    expect(costPpm).toBeLessThan(20_000); // under 2%: the recorded quote is a normal one
    expect((await run(f, noGas, { maxFeePct: (costPpm + 1) / 10_000 })).ok).toBe(true);
    refused(await run(f, noGas, { maxFeePct: (costPpm - 1) / 10_000 }), "fee_over_limit", /over the/);
    // The same in the other direction: 6 decimals in, 18 out.
    const g = fixture("ethereum-usdt-to-bsc-usdc-10");
    const gOut = BigInt(orderOf(cloneQuote(g)).output.payments[0]!.expectedAmount);
    const gIn = moveOf(g).amount * 10n ** 12n;
    const gCost = Number(((gIn - gOut) * 1_000_000n) / gIn);
    expect((await run(g, noGas, { maxFeePct: (gCost + 1) / 10_000 })).ok).toBe(true);
    refused(await run(g, noGas, { maxFeePct: (gCost - 1) / 10_000 }), "fee_over_limit");
  });

  it("refuses a quote whose output has been cut, even when everything else is consistent", async () => {
    for (const name of [ETH_TO_SOL, SOL_TO_BSC]) {
      const f = fixture(name);
      const cut = (q: RelayQuote) => {
        const p = orderOf(q).output.payments[0]!;
        const expectedAmount = (BigInt(p.expectedAmount) * 90n) / 100n;
        p.expectedAmount = String(expectedAmount);
        p.minimumAmount = String((expectedAmount * 997n) / 1000n);
        q.details.currencyOut.amount = p.expectedAmount;
        q.details.currencyOut.minimumAmount = p.minimumAmount;
        reseal(q);
      };
      refused(await run(f, cut), "fee_over_limit", /costs/);
      expect((await run(f, cut, { maxFeePct: 11 })).ok).toBe(true);
    }
  });

  it("bounds the floor the order guarantees, not only the quoted output", async () => {
    const f = fixture(ETH_TO_SOL);
    const loose = (q: RelayQuote) => {
      const p = orderOf(q).output.payments[0]!;
      p.minimumAmount = String((BigInt(p.expectedAmount) * 90n) / 100n); // a solver could fill 10% under the quote
      q.details.currencyOut.minimumAmount = p.minimumAmount;
      reseal(q);
    };
    refused(await run(f, loose), "slippage_over_limit", /guarantees/);
    expect((await run(f, loose, { maxSlippagePct: 10.5 })).ok).toBe(true);
    // The floor in the answer's summary has to be the order's.
    refused(await run(f, (q) => (q.details.currencyOut.minimumAmount = "1")), "order_mismatch", /output the quote shows/);
    refused(
      await run(f, (q) => (q.details.currencyOut.amount = String(BigInt(q.details.currencyOut.amount) + 1n))),
      "order_mismatch",
      /output the quote shows/,
    );
  });

  it("refuses an expired order, an order about to expire, and a clock in milliseconds", async () => {
    const f = fixture(ETH_TO_SOL);
    const deadline = orderOf(cloneQuote(f)).output.deadline;
    expect((await run(f, undefined, { now: deadline - 120 })).ok).toBe(true);
    refused(await run(f, undefined, { now: deadline - 30 }), "expired");
    refused(await run(f, undefined, { now: deadline }), "expired");
    refused(await run(f, undefined, { now: deadline + 3600 }), "expired", /too close or past|has expired/);
    // Passing Date.now() by mistake reads as the far future: refused, never accepted.
    refused(await run(f, undefined, { now: deadline * 1000 }), "expired");
  });
});

describe("EVM origin: the approval and the deposit", () => {
  it.each(EVM_ORIGIN)("refuses an unlimited approval, or any approval above the amount: %s", async (name) => {
    const f = fixture(name);
    refused(await run(f, (q) => redoApprove(q, { amount: maxUint256 })), "unlimited_approval", /unlimited/);
    refused(await run(f, (q) => redoApprove(q, { amount: moveOf(f).amount + 1n })), "unlimited_approval", /more than/);
    refused(await run(f, (q) => redoApprove(q, { amount: moveOf(f).amount - 1n })), "wrong_amount", /less than/);
  });

  it.each(EVM_ORIGIN)("refuses an approval to any spender but the pinned depository: %s", async (name) => {
    const f = fixture(name);
    refused(await run(f, (q) => redoApprove(q, { spender: STRANGER_EVM })), "wrong_spender");
    // Relay's own router is not the spender of a deposit either.
    refused(await run(f, (q) => redoApprove(q, { spender: "0x0729e2a4716d9f7dd17858d5d504426d228697f7" })), "wrong_spender");
  });

  it.each(EVM_ORIGIN)("refuses transactions that go anywhere but the token (approval) and the depository (deposit): %s", async (name) => {
    const f = fixture(name);
    refused(await run(f, (q) => (evmTx(q, "deposit").to = STRANGER_EVM)), "wrong_target", /deposit/);
    refused(await run(f, (q) => (evmTx(q, "deposit").to = "0x0729e2a4716d9f7dd17858d5d504426d228697f7")), "wrong_target");
    refused(await run(f, (q) => (evmTx(q, "approve").to = STRANGER_EVM)), "wrong_target", /approve/);
  });

  it.each(EVM_ORIGIN)("refuses native value on a token transfer, and another sender or chain: %s", async (name) => {
    const f = fixture(name);
    refused(await run(f, (q) => (evmTx(q, "deposit").value = "1")), "bad_value");
    refused(await run(f, (q) => (evmTx(q, "approve").value = "1")), "bad_value");
    refused(await run(f, (q) => (evmTx(q, "deposit").from = STRANGER_EVM)), "wallet_mismatch");
    refused(await run(f, (q) => (evmTx(q, "approve").chainId = 8453)), "route_mismatch");
  });

  it.each(EVM_ORIGIN)("refuses a deposit whose calldata names another depositor, token, amount or order: %s", async (name) => {
    const f = fixture(name);
    const move = moveOf(f);
    refused(await run(f, (q) => redoDeposit(q, { depositor: STRANGER_EVM })), "wallet_mismatch", /depositor/);
    refused(await run(f, (q) => redoDeposit(q, { depositor: "0x0000000000000000000000000000000000000000" })), "wallet_mismatch", /depositor/);
    refused(await run(f, (q) => redoDeposit(q, { token: STRANGER_EVM })), "bad_calldata", /token/);
    refused(await run(f, (q) => redoDeposit(q, { amount: move.amount - 1n })), "wrong_amount");
    refused(await run(f, (q) => redoDeposit(q, { amount: move.amount + 1n })), "wrong_amount");
    refused(await run(f, (q) => redoDeposit(q, { id: `0x${"22".repeat(32)}` })), "order_mismatch", /id of the verified order/);
  });

  it.each(EVM_ORIGIN)("refuses calldata that is not exactly the call it decodes to: %s", async (name) => {
    const f = fixture(name);
    refused(await run(f, (q) => (evmTx(q, "deposit").data = `${evmTx(q, "deposit").data}00` as Hex)), "bad_calldata", /depositErc20/);
    refused(await run(f, (q) => (evmTx(q, "approve").data = `${evmTx(q, "approve").data}00` as Hex)), "bad_calldata", /approve/);
    // The overload that takes the whole allowance has no amount to check.
    refused(
      await run(f, (q) => {
        const { args } = decodeFunctionData({ abi: DEPOSIT, data: evmTx(q, "deposit").data });
        evmTx(q, "deposit").data = encodeFunctionData({ abi: DEPOSIT_NO_AMOUNT, functionName: "depositErc20", args: [args[0], args[1], args[3]] });
      }),
      "bad_calldata",
    );
    refused(await run(f, (q) => (evmTx(q, "deposit").data = "0x")), "bad_calldata");
    refused(await run(f, (q) => (evmTx(q, "deposit").data = evmTx(q, "approve").data)), "bad_calldata");
  });

  it.each(EVM_ORIGIN)("refuses steps other than an approval then a deposit: %s", async (name) => {
    const f = fixture(name);
    const extra = (q: RelayQuote) => q.steps.push({ id: "swap", kind: "transaction", items: [{ data: evmTx(q, "deposit") }] });
    refused(await run(f, extra), "unexpected_step", /approval then a deposit/);
    refused(await run(f, (q) => q.steps.reverse()), "unexpected_step");
    refused(await run(f, (q) => (q.steps = q.steps.filter((s) => s.id === "approve"))), "unexpected_step");
    refused(await run(f, (q) => (q.steps[1]!.kind = "signature")), "unexpected_step", /not an EVM transaction/);
    refused(await run(f, (q) => q.steps[1]!.items.push(structuredClone(q.steps[1]!.items[0]!))), "unexpected_step", /exactly one transaction/);
    refused(await run(f, (q) => (q.steps[1]!.items = [])), "unexpected_step", /exactly one transaction/);
    refused(await run(f, (q) => (q.steps[1]!.items[0]!.data = { instructions: [] })), "unexpected_step", /not an EVM transaction/);
  });

  it("takes a quote without the approval step, as Relay builds it when the allowance already covers the amount", async () => {
    const f = fixture(ETH_TO_SOL);
    const v = await run(f, (q) => (q.steps = q.steps.filter((s) => s.id === "deposit")));
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.steps.map((s) => s.id)).toEqual(["deposit"]);
  });

  it("does not carry the quote's gas fields into what is signed", async () => {
    const f = fixture(ETH_TO_SOL);
    const v = await run(f, (q) => {
      Object.assign(evmTx(q, "deposit"), { gas: "99999999", maxFeePerGas: "9999999999999", maxPriorityFeePerGas: "9999999999999" });
    });
    expect(v.ok).toBe(true);
    if (v.ok) for (const step of v.steps) expect(Object.keys(step).sort()).toEqual(["chainId", "data", "family", "from", "id", "to", "value"]);
  });
});

describe("Solana origin: one deposit instruction", () => {
  const f = fixture(SOL_TO_BSC);
  const move = moveOf(f);
  const keyAt = (q: RelayQuote, i: number) => relayInstruction(q).keys[i]!;

  it("refuses an instruction of a program that is not on the allowlist", async () => {
    const add =
      (programId: string, data = "") =>
      (q: RelayQuote) =>
        solanaTx(q).instructions.push({ programId, keys: [], data });
    refused(await run(f, add("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr")), "unexpected_program", /allowlist/);
    refused(await run(f, add("11111111111111111111111111111111", "02000000e803000000000000")), "unexpected_program");
    refused(await run(f, add("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "0300000000000000")), "unexpected_program", /allowlist/);
    refused(await run(f, add("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", "09")), "unexpected_program");
    refused(await run(f, add("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4")), "unexpected_program");
    refused(await run(f, add(STRANGER_SOL)), "unexpected_program");
  });

  it("refuses a second deposit, or none", async () => {
    refused(await run(f, (q) => solanaTx(q).instructions.push(structuredClone(relayInstruction(q)))), "unexpected_instruction", /exactly one Relay deposit/);
    refused(await run(f, (q) => (solanaTx(q).instructions = [])), "unexpected_instruction", /found 0/);
  });

  it("refuses a signature that is not the wallet's", async () => {
    refused(await run(f, (q) => (keyAt(q, 3).isSigner = true)), "bad_accounts", /signature other/);
    refused(await run(f, (q) => (keyAt(q, 0).isSigner = true)), "bad_accounts", /signature other/);
    refused(await run(f, (q) => (keyAt(q, 1).isSigner = false)), "bad_accounts", /sender has the wrong flags/);
  });

  it("refuses accounts that are not the wallet's own, the pinned vault, the asked mint and the canonical token accounts", async () => {
    const bend = (i: number, role: RegExp) => async () => refused(await run(f, (q) => (keyAt(q, i).pubkey = STRANGER_SOL)), "bad_accounts", role);
    await bend(1, /signature other/)(); // the sender is the signer: another sender is another signer
    await bend(2, /depositor/)();
    await bend(3, /vault is not/)();
    await bend(4, /mint/)();
    await bend(5, /sender_token_account/)();
    await bend(6, /vault_token_account/)();
    await bend(7, /token_program/)();
    await bend(8, /associated_token_program/)();
    await bend(9, /system_program/)();
    refused(await run(f, (q) => (keyAt(q, 7).pubkey = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")), "bad_accounts", /token_program/);
    // The wallet's token account of the other coin is not the account of the coin asked for.
    refused(await run(f, (q) => (keyAt(q, 5).pubkey = keyAt(q, 6).pubkey)), "bad_accounts", /sender_token_account/);
  });

  it("refuses wrong flags and a wrong number of accounts", async () => {
    refused(await run(f, (q) => (keyAt(q, 3).isWritable = true)), "bad_accounts", /vault has the wrong flags/);
    refused(await run(f, (q) => (keyAt(q, 6).isWritable = false)), "bad_accounts", /wrong flags/);
    refused(await run(f, (q) => relayInstruction(q).keys.pop()), "bad_accounts", /accounts of deposit_token/);
    refused(
      await run(f, (q) => relayInstruction(q).keys.push({ pubkey: STRANGER_SOL, isSigner: false, isWritable: false })),
      "bad_accounts",
      /accounts of deposit_token/,
    );
  });

  it("refuses an instruction that is not deposit_token for exactly the amount, carrying the verified order's id", async () => {
    refused(await run(f, (q) => patchRelayData(q, (d) => (d[8] = d[8]! + 1))), "wrong_amount");
    refused(await run(f, (q) => patchRelayData(q, (d) => (d[8] = d[8]! - 1))), "wrong_amount");
    refused(await run(f, (q) => patchRelayData(q, (d) => (d[0] = d[0]! ^ 1))), "bad_calldata", /deposit_token/);
    refused(await run(f, (q) => (relayInstruction(q).data += "00")), "bad_calldata", /deposit_token/);
    refused(await run(f, (q) => (relayInstruction(q).data = relayInstruction(q).data.slice(0, 32))), "bad_calldata");
    refused(await run(f, (q) => patchRelayData(q, (d) => (d[47] = d[47]! ^ 1))), "order_mismatch", /id of the verified order/);
    // The amount is a u64 read little-endian: a big one does not hide in the high bytes.
    refused(await run(f, (q) => patchRelayData(q, (d) => (d[15] = 1))), "wrong_amount");
  });

  it("takes a compute-budget price and limit up to the allowed priority fee, and nothing else of that program", async () => {
    const budget = (data: number[]) => (q: RelayQuote) =>
      solanaTx(q).instructions.unshift({ programId: "ComputeBudget111111111111111111111111111111", keys: [], data: Buffer.from(data).toString("hex") });
    const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
    const u64 = (n: number) => [...u32(n % 2 ** 32), ...u32(Math.floor(n / 2 ** 32))];
    const ok = await run(f, (q) => {
      budget([2, ...u32(200_000)])(q);
      budget([3, ...u64(1_000)])(q);
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.steps[0]!.family === "svm" && ok.steps[0]!.instructions).toHaveLength(3);
    refused(await run(f, (q) => budget([3, ...u64(50_000_000)])(q)), "priority_fee");
    refused(await run(f, (q) => budget([3, ...u64(60_000_000)])(q), { maxPriorityLamports: 10_000_000 }), "priority_fee", /allowed maximum/);
    expect((await run(f, (q) => budget([3, ...u64(50_000_000)])(q), { maxPriorityLamports: 10_000_000_000, maxFeePct: 99 })).ok).toBe(true);
    // 100,000.1 lamports are paid as 100,001: over a cap of 100,000.
    const over = (q: RelayQuote) => (budget([2, ...u32(100_000)])(q), budget([3, ...u64(1_000_001)])(q));
    refused(await run(f, over, { maxPriorityLamports: 100_000 }), "priority_fee");
    refused(await run(f, budget([1, ...u32(256 * 1024)])), "unexpected_instruction", /only a limit and a price/);
    refused(await run(f, budget([4, ...u32(64_000)])), "unexpected_instruction");
    refused(await run(f, budget([])), "unexpected_instruction");
    refused(
      await run(f, (q) =>
        solanaTx(q).instructions.unshift({
          programId: "ComputeBudget111111111111111111111111111111",
          keys: [{ pubkey: move.user, isSigner: false, isWritable: false }],
          data: "0200000000",
        }),
      ),
      "unexpected_instruction",
      /names accounts/,
    );
  });

  it("bounds the priority fee by what the transaction may use when it names no limit, and allows each budget instruction once", async () => {
    const CB = "ComputeBudget111111111111111111111111111111";
    const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
    const u64 = (n: number) => [...u32(n % 2 ** 32), ...u32(Math.floor(n / 2 ** 32))];
    const budget = (data: number[]) => (q: RelayQuote) =>
      void solanaTx(q).instructions.unshift({ programId: CB, keys: [], data: Buffer.from(data).toString("hex") });
    const create = (q: RelayQuote) =>
      void solanaTx(q).instructions.unshift({
        programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
        keys: [
          move.user,
          keyAt(q, 5).pubkey,
          move.user,
          move.originCurrency,
          "11111111111111111111111111111111",
          "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        ].map((pubkey, i) => ({ pubkey, isSigner: i === 0, isWritable: i < 2 })),
        data: "01",
      });
    // No limit: the runtime gives 200,000 units per instruction (at most 1,400,000), so two instructions may use 400,000 and the fee is
    // priced on that. 400,000 micro-lamports a unit over 400,000 units is 160,000 lamports, above the 100,000 allowed.
    refused(
      await run(f, (q) => {
        create(q);
        budget([3, ...u64(400_000)])(q);
      }),
      "priority_fee",
    );
    // The same price over the deposit alone (200,000 units, 80,000 lamports) is within the allowance.
    expect((await run(f, budget([3, ...u64(400_000)]))).ok).toBe(true);
    // A limit that is named is the limit.
    expect(
      (
        await run(f, (q) => {
          create(q);
          budget([2, ...u32(200_000)])(q);
          budget([3, ...u64(400_000)])(q);
        })
      ).ok,
    ).toBe(true);
    // Each instruction of the budget program once, and one account opened.
    refused(await run(f, (q) => (budget([2, ...u32(100_000)])(q), budget([2, ...u32(1_400_000)])(q))), "unexpected_instruction", /more than one/);
    refused(await run(f, (q) => (budget([3, ...u64(1)])(q), budget([3, ...u64(2)])(q))), "unexpected_instruction", /more than one/);
    refused(await run(f, (q) => (create(q), create(q))), "unexpected_instruction", /more than one/);
  });

  it("takes the wallet opening its own account for the coin it spends, and nothing else of the associated-token program", async () => {
    const ata = (q: RelayQuote) => keyAt(q, 5).pubkey;
    const create = (q: RelayQuote, patch: (keys: string[]) => void, data = "01") => {
      const keys = [move.user, ata(q), move.user, move.originCurrency, "11111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"];
      patch(keys);
      solanaTx(q).instructions.unshift({
        programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
        keys: keys.map((pubkey, i) => ({ pubkey, isSigner: i === 0, isWritable: i < 2 })),
        data,
      });
    };
    expect((await run(f, (q) => create(q, () => undefined))).ok).toBe(true);
    expect((await run(f, (q) => create(q, () => undefined, ""))).ok).toBe(true);
    refused(await run(f, (q) => create(q, (k) => (k[2] = STRANGER_SOL))), "unexpected_instruction", /own account/); // an account for someone else
    refused(await run(f, (q) => create(q, (k) => (k[1] = STRANGER_SOL))), "unexpected_instruction");
    refused(await run(f, (q) => create(q, (k) => (k[3] = STRANGER_SOL))), "unexpected_instruction");
    refused(await run(f, (q) => create(q, () => undefined, "02")), "unexpected_instruction"); // RecoverNested
    refused(await run(f, (q) => create(q, (k) => (k[0] = STRANGER_SOL))), "bad_accounts"); // a stranger would have to sign
  });

  it("refuses Ethereum-shaped steps, more steps, or another step id", async () => {
    refused(await run(f, (q) => (q.steps[0]!.id = "approve")), "unexpected_step", /exactly one deposit/);
    refused(await run(f, (q) => q.steps.push(structuredClone(q.steps[0]!))), "unexpected_step", /exactly one deposit/);
    refused(await run(f, (q) => (q.steps[0]!.items = [])), "unexpected_step", /exactly one transaction/);
    refused(await run(f, (q) => (q.steps[0]!.kind = "signature")), "unexpected_step", /not a Solana transaction/);
    refused(
      await run(f, (q) => (q.steps[0]!.items[0]!.data = { from: "0x0", to: "0x0", data: "0x", value: "0", chainId: 1 })),
      "unexpected_step",
      /not a Solana transaction/,
    );
  });
});

describe("what is not a refusal", () => {
  it("refuses an order whose solver is not an EVM address as an order that cannot be hashed", async () => {
    refused(await run(fixture(ETH_TO_SOL), (q) => (orderOf(q).solver = "F7p3dFrjRTbtRp8FRF6qHLomXbKRBzpvBLjtQcfcgmNe")), "order_mismatch", /solver/);
  });

  it("lets a bug in the caller's input surface instead of reporting it as a refusal", async () => {
    const f = fixture(ETH_TO_SOL);
    await expect(verifyRelayQuote(f.response, { ...expectedFor(f), amount: Symbol("amount") as never })).rejects.toThrow(TypeError);
  });
});

describe("a pinned address that cannot be verified refuses its chain", () => {
  it("names the chain and says it has no pinned depository", async () => {
    const f = fixture(ETH_TO_SOL);
    const { RELAY_EVM_DEPOSITORY } = await import("../../src/chains/relay/contracts.ts");
    const saved = RELAY_EVM_DEPOSITORY.ethereum;
    delete RELAY_EVM_DEPOSITORY.ethereum;
    try {
      refused(await run(f), "unsupported_route", /No Relay depository is pinned for ethereum/);
    } finally {
      RELAY_EVM_DEPOSITORY.ethereum = saved;
    }
  });
});

describe("what is signed", () => {
  it("names the source wallet in lowercase, from what was asked and not from the quote's spelling", async () => {
    const f = fixture(BSC_TO_ETH);
    const v = await run(f, (q) => {
      evmTx(q, "deposit").from = evmTx(q, "deposit").from.toUpperCase().replace("0X", "0x");
    });
    expect(v.ok).toBe(true);
    if (v.ok && v.steps[0]?.family === "evm") expect(v.steps[0].from).toBe(moveOf(f).user.toLowerCase());
  });
});
