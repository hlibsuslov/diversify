import { zeroAddress, encodeFunctionData } from "viem";
import type { Address } from "viem";
import { describe, expect, it } from "vitest";
import { assertSafeUniswapSwap, UniswapGuardError, type UniswapSwapIntent, type UniswapSwapTx } from "../../src/chains/evm/uniswap-guard.ts";
import {
  ADDRESS_THIS,
  AMOUNT,
  ATTACKER,
  DAI,
  intent,
  MIN_OUT,
  MSG_SENDER,
  NOW,
  pull,
  ROUTER,
  swapTx,
  sweep,
  unwrap,
  USDC,
  v2Swap,
  v3Path,
  v3Swap,
  WALLET,
  WETH,
  wrap,
} from "./uniswap-fixtures.ts";
import { parseAbi } from "viem";

const EXECUTE = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
  "function execute(bytes commands, bytes[] inputs) payable",
]);

/** The guard has to accept what a classic route looks like and refuse everything that sends the wallet's money anywhere else. */

const refuses = (tx: UniswapSwapTx, i: UniswapSwapIntent, text: RegExp) => {
  expect(() => assertSafeUniswapSwap(tx, i)).toThrow(UniswapGuardError);
  expect(() => assertSafeUniswapSwap(tx, i)).toThrow(text);
};

describe("a classic route as the Trading API builds it", () => {
  it("accepts a single V3 swap the router pulls the tokens for, paying the wallet (as msg.sender or by address)", () => {
    for (const recipient of [MSG_SENDER, WALLET]) {
      expect(assertSafeUniswapSwap(swapTx([v3Swap(recipient, AMOUNT, MIN_OUT, true)]), intent())).toEqual({ guaranteedOut: MIN_OUT });
    }
  });

  it("accepts tokens pulled into the router first, a V2 swap, and a transaction without a deadline", () => {
    const tx = swapTx([pull(USDC, ADDRESS_THIS, AMOUNT), v2Swap(MSG_SENDER, AMOUNT, MIN_OUT, false)], { deadline: null });
    expect(assertSafeUniswapSwap(tx, intent()).guaranteedOut).toBe(MIN_OUT);
    // Case of the addresses is not significant.
    expect(
      assertSafeUniswapSwap({ ...tx, to: ROUTER.toLowerCase(), from: WALLET.toLowerCase() }, intent({ wallet: WALLET.toLowerCase() as Address })),
    ).toBeDefined();
  });

  it("accepts a split route paid to the router and swept to the wallet, with a unit of rounding lost per leg", () => {
    const half = AMOUNT / 2n;
    const tx = swapTx([
      pull(USDC, ADDRESS_THIS, AMOUNT),
      v3Swap(ADDRESS_THIS, half, 0n, false),
      v2Swap(ADDRESS_THIS, half, 0n, false),
      sweep(DAI, MSG_SENDER, MIN_OUT),
    ]);
    expect(assertSafeUniswapSwap(tx, intent()).guaranteedOut).toBe(MIN_OUT);
    const rounded = swapTx([v3Swap(MSG_SENDER, half, MIN_OUT / 2n - 1n, true), v2Swap(MSG_SENDER, half, MIN_OUT / 2n - 1n, true, [USDC, WETH, DAI])]);
    expect(assertSafeUniswapSwap(rounded, intent()).guaranteedOut).toBe(MIN_OUT - 2n);
  });

  it("accepts the native coin in (wrapped by the router, carried as value) and out (unwrapped for the wallet)", () => {
    const buy = swapTx([wrap(ADDRESS_THIS, AMOUNT), v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, false, v3Path(WETH, 500, DAI))], { value: AMOUNT });
    expect(assertSafeUniswapSwap(buy, intent({ tokenIn: null }))).toBeDefined();
    const sell = swapTx([pull(USDC, ADDRESS_THIS, AMOUNT), v3Swap(ADDRESS_THIS, AMOUNT, 0n, false, v3Path(USDC, 500, WETH)), unwrap(MSG_SENDER, MIN_OUT)]);
    expect(assertSafeUniswapSwap(sell, intent({ tokenOut: null }))).toEqual({ guaranteedOut: MIN_OUT });
    const sweepNative = swapTx([
      pull(USDC, ADDRESS_THIS, AMOUNT),
      v3Swap(ADDRESS_THIS, AMOUNT, 0n, false, v3Path(USDC, 500, WETH)),
      sweep(zeroAddress, WALLET, MIN_OUT),
    ]);
    expect(assertSafeUniswapSwap(sweepNative, intent({ tokenOut: null }))).toBeDefined();
  });
});

describe("refusing a transaction that is not that", () => {
  const ok = () => swapTx([v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, true)]);

  it("a native-coin buy that hands the wallet the wrapped coin instead (a swap or a sweep of WETH)", () => {
    refuses(
      swapTx([pull(USDC, ADDRESS_THIS, AMOUNT), v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, false, v3Path(USDC, 500, WETH))]),
      intent({ tokenOut: null }),
      /wrapped coin to the wallet/,
    );
    refuses(
      swapTx([pull(USDC, ADDRESS_THIS, AMOUNT), v3Swap(ADDRESS_THIS, AMOUNT, 0n, false, v3Path(USDC, 500, WETH)), sweep(WETH, WALLET, MIN_OUT)]),
      intent({ tokenOut: null }),
      /token other than the one being bought/,
    );
  });

  it("a router, chain, sender or value other than the pinned ones", () => {
    refuses({ ...ok(), to: ATTACKER }, intent(), /not the Universal Router/);
    refuses({ ...ok(), chainId: 56 }, intent(), /another chain/);
    refuses(ok(), intent({ chainId: 56 }), /another chain/);
    refuses(ok(), intent({ chainId: 137 }), /No Universal Router is pinned/);
    refuses({ ...ok(), from: ATTACKER }, intent(), /another wallet/);
    refuses({ ...ok(), value: "1" }, intent(), /value is not the amount spent/);
    refuses(
      { ...swapTx([wrap(ADDRESS_THIS, AMOUNT), v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, false, v3Path(WETH, 500, DAI))], { value: AMOUNT - 1n }) },
      intent({ tokenIn: null }),
      /value/,
    );
    refuses({ ...ok(), value: "-1" }, intent(), /value/);
  });

  it("calldata that is not a Universal Router execute call, or whose commands and inputs differ", () => {
    refuses({ ...ok(), data: "0xdeadbeef" }, intent(), /not a Universal Router execute call/);
    refuses({ ...ok(), data: encodeFunctionData({ abi: EXECUTE, functionName: "execute", args: ["0x", [], BigInt(NOW + 60)] }) }, intent(), /do not match/);
    refuses(
      {
        ...ok(),
        data: encodeFunctionData({
          abi: EXECUTE,
          functionName: "execute",
          args: ["0x0000", [v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, true).input], BigInt(NOW + 60)],
        }),
      },
      intent(),
      /do not match/,
    );
  });

  it("a deadline in the past or more than forty minutes ahead", () => {
    refuses(swapTx([v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, true)], { deadline: BigInt(NOW - 1) }), intent(), /deadline/);
    refuses(swapTx([v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, true)], { deadline: BigInt(NOW + 41 * 60) }), intent(), /deadline/);
  });

  it("any command but the six it allows, allow-revert included", () => {
    const base = v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, true);
    for (const id of [0x01, 0x03, 0x05, 0x06, 0x09, 0x0a, 0x0d, 0x0e, 0x10, 0x11, 0x14, 0x21, 0x80, 0x40]) {
      refuses(swapTx([base, { id, input: "0x" }]), intent(), /does not allow/);
    }
    refuses(swapTx([{ ...base, id: 0x80 }]), intent(), /does not allow/);
  });

  it("a swap, pull, wrap, unwrap or sweep that sends money anywhere but the router or the wallet", () => {
    refuses(swapTx([v3Swap(ATTACKER, AMOUNT, MIN_OUT, true)]), intent(), /pays someone other than the wallet/);
    refuses(swapTx([pull(USDC, ATTACKER, AMOUNT), v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, false)]), intent(), /somewhere other than the router/);
    refuses(
      swapTx([wrap(ATTACKER, AMOUNT), v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, false, v3Path(WETH, 500, DAI))], { value: AMOUNT }),
      intent({ tokenIn: null }),
      /somewhere other than the router/,
    );
    refuses(
      swapTx([pull(USDC, ADDRESS_THIS, AMOUNT), v3Swap(ADDRESS_THIS, AMOUNT, 0n, false, v3Path(USDC, 500, WETH)), unwrap(ATTACKER, MIN_OUT)]),
      intent({ tokenOut: null }),
      /someone other than the wallet/,
    );
    refuses(
      swapTx([pull(USDC, ADDRESS_THIS, AMOUNT), v3Swap(ADDRESS_THIS, AMOUNT, 0n, false), sweep(DAI, ATTACKER, MIN_OUT)]),
      intent(),
      /someone other than the wallet/,
    );
  });

  it("a token, path or side that does not belong to the swap", () => {
    refuses(swapTx([pull(DAI, ADDRESS_THIS, AMOUNT), v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, false)]), intent(), /pulls a token other/);
    refuses(swapTx([v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, true, v3Path(DAI, 500, USDC))]), intent(), /does not run from the input to the output/);
    refuses(swapTx([v2Swap(MSG_SENDER, AMOUNT, MIN_OUT, true, [USDC, WETH])]), intent(), /does not run from the input to the output/);
    refuses(swapTx([v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, true, "0x1234")]), intent(), /unexpected length/);
    refuses(
      swapTx([pull(USDC, ADDRESS_THIS, AMOUNT), v3Swap(ADDRESS_THIS, AMOUNT, 0n, false), sweep(WETH, WALLET, MIN_OUT)]),
      intent(),
      /sweep moves a token other/,
    );
    refuses(
      swapTx([v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, true, v3Path(WETH, 500, DAI))], { value: AMOUNT }),
      intent({ tokenIn: null }),
      /pulls tokens from the wallet in a swap that spends the native coin/,
    );
    refuses(swapTx([wrap(ADDRESS_THIS, AMOUNT), v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, true)]), intent(), /does not spend it/);
    refuses(swapTx([pull(USDC, ADDRESS_THIS, AMOUNT), v3Swap(ADDRESS_THIS, AMOUNT, 0n, false), unwrap(MSG_SENDER, MIN_OUT)]), intent(), /does not buy it/);
    refuses(
      swapTx([wrap(ADDRESS_THIS, AMOUNT), pull(USDC, ADDRESS_THIS, AMOUNT), v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, false, v3Path(WETH, 500, DAI))], {
        value: AMOUNT,
      }),
      intent({ tokenIn: null }),
      /pulls a token other/,
    );
  });

  it("amounts that do not add up: more or less than approved spent, input left in the router, output left in it, less than the minimum", () => {
    refuses(swapTx([v3Swap(MSG_SENDER, AMOUNT + 1n, MIN_OUT, true)]), intent(), /spend 1000001 instead of 1000000/);
    refuses(swapTx([v3Swap(MSG_SENDER, AMOUNT - 1n, MIN_OUT, true)]), intent(), /instead of/);
    refuses(swapTx([pull(USDC, ADDRESS_THIS, AMOUNT * 2n), v3Swap(MSG_SENDER, AMOUNT, MIN_OUT, false)]), intent(), /different amount than its swaps use/);
    refuses(swapTx([pull(USDC, ADDRESS_THIS, AMOUNT), v3Swap(ADDRESS_THIS, AMOUNT, 0n, false)]), intent(), /nothing sends its output on/);
    refuses(swapTx([v3Swap(MSG_SENDER, AMOUNT, MIN_OUT - 2n, true)]), intent(), /below the approved minimum/);
    refuses(swapTx([pull(USDC, ADDRESS_THIS, AMOUNT)]), intent(), /no swap/);
  });

  it("an input the router cannot read as its command's arguments", () => {
    refuses(swapTx([{ id: 0x00, input: "0x1234" }]), intent(), /Command 1 cannot be read/);
  });
});
