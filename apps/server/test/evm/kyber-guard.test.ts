import { concat, encodeFunctionData, getAddress, parseAbi, toFunctionSelector } from "viem";
import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { KYBER_EXECUTORS, KYBER_ROUTER, KyberGuardError, assertSafeKyberSwap } from "../../src/chains/evm/kyber-guard.ts";
import {
  ATTACKER,
  buildOf,
  CASES,
  type CaseName,
  executionOf,
  intentOf,
  PAID,
  RECIPIENT_CASES,
  recipientCase,
  routesOf,
  tampered,
  txOf,
  WALLET,
} from "./kyber-fixtures.ts";

/**
 * The guard against what KyberSwap really answered (recorded 2026-12-18, see kyber-fixtures.ts) and against the same answers with one thing
 * changed, the way a hostile or broken API could send them.
 */

const names = Object.keys(CASES) as CaseName[];
const refuses = (tx: ReturnType<typeof txOf>, intent: ReturnType<typeof intentOf>, code: string) => {
  try {
    assertSafeKyberSwap(tx, intent);
  } catch (err) {
    expect(err).toBeInstanceOf(KyberGuardError);
    expect((err as KyberGuardError).code).toBe(code);
    return;
  }
  expect.unreachable(`the guard let it through, expected ${code}`);
};

describe("the pinned router and executor", () => {
  it("are what KyberSwap's routes and builds named on both chains", () => {
    for (const name of names) {
      const chainId = CASES[name].chainId;
      expect(routesOf(name).data.routerAddress).toBe(KYBER_ROUTER[chainId]);
      expect(routesOf(name).data.routeSummary.routerAddress).toBe(KYBER_ROUTER[chainId]);
      expect(buildOf(name).data.routerAddress).toBe(KYBER_ROUTER[chainId]);
    }
    expect(KYBER_ROUTER[1]).toBe(KYBER_ROUTER[56]);
  });

  it("have one executor per chain, the callTarget of every recorded build", () => {
    for (const name of names) {
      let callTarget = "";
      tampered(name, (e) => {
        callTarget = e.callTarget;
      });
      expect(KYBER_EXECUTORS[CASES[name].chainId]).toEqual([getAddress(callTarget)]);
    }
  });
});

describe("what KyberSwap really built", () => {
  it.each(names)("%s passes, guaranteeing the router's floor", (name) => {
    const out = assertSafeKyberSwap(txOf(name), intentOf(name));
    // Encoding what was decoded gives the recording back, byte for byte: the guard's check for bytes it does not read relies on it.
    expect(tampered(name, () => undefined).data.toLowerCase()).toBe(txOf(name).data.toLowerCase());
    expect(out.guaranteedOut).toBeGreaterThanOrEqual(intentOf(name).minOut - 1n);
    expect(out.executor).toBe(KYBER_EXECUTORS[CASES[name].chainId]![0]);
  });

  it("includes an Ondo token on BNB Chain routed through the pmm-1 market maker", () => {
    expect(
      routesOf("bsc-usdt-tslaon-10k")
        .data.routeSummary.route.flat()
        .map((h) => h.exchange),
    ).toContain("pmm-1");
    expect(() => assertSafeKyberSwap(txOf("bsc-usdt-tslaon-10k"), intentOf("bsc-usdt-tslaon-10k"))).not.toThrow();
  });
});

describe("the transaction itself", () => {
  const name: CaseName = "eth-usdc-tslaon-10k";

  it("refuses another router, another chain and a value that is not the amount spent", () => {
    refuses({ ...txOf(name), to: ATTACKER }, intentOf(name), "wrong_router");
    refuses({ ...txOf(name), to: KYBER_ROUTER[1]!.replace("6131", "6132") }, intentOf(name), "wrong_router");
    refuses({ ...txOf(name), chainId: 56 }, intentOf(name), "wrong_chain");
    refuses({ ...txOf(name), value: "1" }, intentOf(name), "wrong_value");
    refuses({ ...txOf("eth-eth-usdc"), value: "0" }, intentOf("eth-eth-usdc"), "wrong_value");
    refuses({ ...txOf("eth-eth-usdc"), value: (CASES["eth-eth-usdc"].amountIn + 1n).toString() }, intentOf("eth-eth-usdc"), "wrong_value");
    refuses({ ...txOf(name), chainId: 137 }, intentOf(name, { chainId: 137 }), "no_router");
  });

  it("refuses every other entry point of the router, and anything that is not a call of `swap`", () => {
    const real = txOf(name).data as Hex;
    const body = `0x${real.slice(10)}` as Hex;
    const other = (signature: string) => concat([toFunctionSelector(signature), body]);
    for (const signature of [
      "swapGeneric((address,address,bytes,(address,address,address[],uint256[],address[],uint256[],address,uint256,uint256,uint256,bytes),bytes))",
      "swapSimpleMode(address,(address,address,address[],uint256[],address[],uint256[],address,uint256,uint256,uint256,bytes),bytes,bytes)",
      "rescueFunds(address,uint256)",
    ])
      refuses({ ...txOf(name), data: other(signature) }, intentOf(name), "not_swap");
    refuses({ ...txOf(name), data: "0xdeadbeef" }, intentOf(name), "not_swap");
    refuses({ ...txOf(name), data: "0x" }, intentOf(name), "not_swap");
    const transfer = encodeFunctionData({ abi: parseAbi(["function transfer(address to, uint256 amount)"]), functionName: "transfer", args: [ATTACKER, 1n] });
    refuses({ ...txOf(name), data: transfer }, intentOf(name), "not_swap");
    // A second call hidden behind the first, and a selector with its argument cut short.
    refuses({ ...txOf(name), data: `${real}${"00".repeat(32)}` }, intentOf(name), "extra_bytes");
    refuses({ ...txOf(name), data: real.slice(0, real.length - 64) as Hex }, intentOf(name), "not_swap");
  });

  it("refuses to pay anyone but the wallet", () => {
    refuses(
      tampered(name, (e) => {
        e.desc.dstReceiver = ATTACKER;
      }),
      intentOf(name),
      "wrong_recipient",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.dstReceiver = "0x0000000000000000000000000000000000000000";
      }),
      intentOf(name),
      "wrong_recipient",
    );
    refuses(txOf(name), intentOf(name, { wallet: ATTACKER }), "wrong_recipient");
  });

  it("pays the recipient chosen for the buy when one was asked for, exactly that one, and says who it pays", () => {
    const RECIPIENT = getAddress("0x00000000000000000000000000000000000000cc");
    const toRecipient = tampered(name, (e) => {
      e.desc.dstReceiver = RECIPIENT;
    });
    expect(assertSafeKyberSwap(toRecipient, intentOf(name, { recipient: RECIPIENT })).recipient).toBe(RECIPIENT);
    expect(assertSafeKyberSwap(txOf(name), intentOf(name)).recipient).toBe(WALLET);
    // Any other address, the wallet included: the build has to name the one that was asked for.
    refuses(toRecipient, intentOf(name, { recipient: ATTACKER }), "wrong_recipient");
    refuses(toRecipient, intentOf(name), "wrong_recipient");
    refuses(txOf(name), intentOf(name, { recipient: RECIPIENT }), "wrong_recipient");
    // Everything else is still held to the wallet's swap: a recipient changes one field.
    refuses(
      tampered(name, (e) => {
        e.desc.dstReceiver = RECIPIENT;
        e.desc.feeReceivers = [ATTACKER];
        e.desc.feeAmounts = [1n];
      }),
      intentOf(name, { recipient: RECIPIENT }),
      "fee",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.dstReceiver = RECIPIENT;
        e.desc.minReturnAmount -= 2n;
      }),
      intentOf(name, { recipient: RECIPIENT }),
      "floor",
    );
  });

  it("refuses a floor below the one asked for, but allows the one unit Kyber's own rounding takes", () => {
    const floor = intentOf(name).minOut;
    const withFloor = (n: bigint) =>
      tampered(name, (e) => {
        e.desc.minReturnAmount = n;
      });
    expect(() => assertSafeKyberSwap(withFloor(floor), intentOf(name))).not.toThrow();
    expect(() => assertSafeKyberSwap(withFloor(floor - 1n), intentOf(name))).not.toThrow();
    refuses(withFloor(floor - 2n), intentOf(name), "floor");
    refuses(withFloor((floor * 99n) / 100n), intentOf(name), "floor");
    refuses(withFloor(1n), intentOf(name), "floor");
    refuses(withFloor(0n), intentOf(name), "floor");
    // The same transaction held to a higher floor than it guarantees.
    refuses(txOf(name), intentOf(name, { minOut: intentOf(name).minOut + 10n }), "floor");
  });

  it("refuses a fee, whoever it is for", () => {
    refuses(
      tampered(name, (e) => {
        e.desc.feeReceivers = [ATTACKER];
        e.desc.feeAmounts = [1n];
      }),
      intentOf(name),
      "fee",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.feeReceivers = [ATTACKER];
      }),
      intentOf(name),
      "fee",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.feeAmounts = [10n];
      }),
      intentOf(name),
      "fee",
    );
  });

  it("refuses another token in or out, the same token on both sides, or another amount", () => {
    const dai = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
    refuses(
      tampered(name, (e) => {
        e.desc.srcToken = dai;
      }),
      intentOf(name),
      "wrong_token_in",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.dstToken = dai;
      }),
      intentOf(name),
      "wrong_token_out",
    );
    refuses(txOf(name), intentOf(name, { tokenOut: dai }), "wrong_token_out");
    refuses(txOf(name), intentOf(name, { tokenIn: dai }), "wrong_token_in");
    refuses(
      tampered(name, (e) => {
        e.desc.dstToken = e.desc.srcToken;
      }),
      intentOf(name, { tokenOut: CASES[name].tokenIn }),
      "same_token",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.amount += 1n;
      }),
      intentOf(name),
      "wrong_amount",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.amount -= 1n;
      }),
      intentOf(name),
      "wrong_amount",
    );
    refuses(txOf(name), intentOf(name, { amountIn: CASES[name].amountIn * 2n }), "wrong_amount");
    // The native coin where a token was asked for, and the other way round.
    refuses(
      tampered(name, (e) => {
        e.desc.dstToken = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
      }),
      intentOf(name),
      "wrong_token_out",
    );
    refuses(txOf("eth-usdc-eth"), intentOf("eth-usdc-eth", { tokenOut: CASES[name].tokenOut }), "wrong_token_out");
  });

  it("sends the input to the executor alone, all of it", () => {
    refuses(
      tampered(name, (e) => {
        e.desc.srcReceivers = [ATTACKER];
      }),
      intentOf(name),
      "src_receivers",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.srcReceivers = [e.callTarget, ATTACKER];
        e.desc.srcAmounts = [e.desc.amount - 1n, 1n];
      }),
      intentOf(name),
      "src_receivers",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.srcAmounts = [e.desc.amount - 1n];
      }),
      intentOf(name),
      "src_receivers",
    );
    refuses(
      tampered(name, (e) => {
        e.desc.srcReceivers = [];
      }),
      intentOf(name),
      "src_receivers",
    );
    // A native-coin swap moves no token.
    refuses(
      tampered("eth-eth-usdc", (e) => {
        e.desc.srcReceivers = [e.callTarget];
        e.desc.srcAmounts = [e.desc.amount];
      }),
      intentOf("eth-eth-usdc"),
      "src_receivers",
    );
  });

  it("runs only through the pinned executor, with nothing approved and a route to run", () => {
    refuses(
      tampered(name, (e) => {
        e.callTarget = ATTACKER;
        e.desc.srcReceivers = [ATTACKER];
      }),
      intentOf(name),
      "wrong_executor",
    );
    refuses(
      tampered(name, (e) => {
        e.approveTarget = ATTACKER;
      }),
      intentOf(name),
      "approve_target",
    );
    refuses(
      tampered(name, (e) => {
        e.targetData = "0x";
      }),
      intentOf(name),
      "no_route",
    );
  });

  it("refuses a permit and any flag that changes what the router does", () => {
    refuses(
      tampered(name, (e) => {
        e.desc.permit = "0x1234";
      }),
      intentOf(name),
      "permit",
    );
    for (const flag of [0x01n, 0x02n, 0x04n, 0x08n, 0x10n, 0x20n, 0x40n, 0x80n, 0x100n, 0x400n])
      refuses(
        tampered(name, (e) => {
          e.desc.flags = 0x200n | flag;
        }),
        intentOf(name),
        "flags",
      );
    expect(() =>
      assertSafeKyberSwap(
        tampered(name, (e) => {
          e.desc.flags = 0n;
        }),
        intentOf(name),
      ),
    ).not.toThrow();
  });

  it("holds a native-out swap to the native coin and a native-in swap to its value", () => {
    expect(() => assertSafeKyberSwap(txOf("eth-usdc-eth"), intentOf("eth-usdc-eth"))).not.toThrow();
    expect(() => assertSafeKyberSwap(txOf("bsc-bnb-usdt"), intentOf("bsc-bnb-usdt"))).not.toThrow();
    refuses(txOf("eth-usdc-eth"), intentOf("eth-usdc-eth", { tokenOut: CASES["eth-usdc-tslaon-10k"].tokenOut }), "wrong_token_out");
  });
});

describe.each(RECIPIENT_CASES)("what KyberSwap built for another recipient than the sender (recorded 2026-12-25): %s", (name) => {
  const { intent, toSender, toRecipient } = recipientCase(name);

  it("is accepted for exactly that recipient, by the pinned router and executor, and for nobody else", () => {
    const checked = assertSafeKyberSwap(toRecipient, { ...intent, recipient: PAID });
    expect(checked.recipient).toBe(PAID);
    expect(KYBER_EXECUTORS[intent.chainId]).toContain(checked.executor);
    expect(getAddress(toRecipient.to)).toBe(KYBER_ROUTER[intent.chainId]);
    // Kyber rounds its floor down where ours rounds up: one base unit, which the guard allows.
    expect(checked.guaranteedOut).toBeGreaterThanOrEqual(intent.minOut - 1n);
    expect(assertSafeKyberSwap(toSender, intent).recipient).toBe(intent.wallet);
    for (const [tx, wanted] of [
      [toRecipient, intent],
      [toRecipient, { ...intent, recipient: ATTACKER }],
      [toSender, { ...intent, recipient: PAID }],
    ] as const)
      expect(() => assertSafeKyberSwap(tx, wanted)).toThrow(expect.objectContaining({ code: "wrong_recipient" }));
  });

  it("differs from the build that pays the sender in the receiver alone, beside the build's own signature, deadline and note", () => {
    const [a, b] = [executionOf(toSender), executionOf(toRecipient)];
    expect(getAddress(b.desc.dstReceiver)).toBe(PAID);
    expect({ ...b, targetData: "", clientData: "", desc: { ...b.desc, dstReceiver: "" } }).toEqual({
      ...a,
      targetData: "",
      clientData: "",
      desc: { ...a.desc, dstReceiver: "" },
    });
    // In the executor's data, which the guard does not read and the router's own check of dstReceiver's balance makes harmless: the
    // receiver, a signature over the build (65 bytes) and its deadline (the two builds were asked seconds apart).
    const bare = (address: string) => address.slice(2).toLowerCase();
    const masked = (data: string) => `${data.slice(0, 290)}${data.slice(440, 1120)}${data.slice(1136)}`.toLowerCase();
    expect(b.targetData).toHaveLength(a.targetData.length);
    expect(masked(b.targetData)).toBe(masked(a.targetData).replaceAll(bare(intent.wallet), bare(PAID)));
    expect(masked(b.targetData)).toContain(bare(PAID));
    expect([toRecipient.value, toRecipient.to]).toEqual([toSender.value, toSender.to]);
  });
});
