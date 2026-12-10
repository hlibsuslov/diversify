import { decodeFunctionData } from "viem";
import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { erc20Abi, swapRouter02Abi, swapRouterAbi, v2RouterAbi } from "../../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import type { Dex } from "../../src/chains/evm/dexes.ts";
import { encodeV3Path } from "../../src/chains/evm/math.ts";
import { ADDRESS_THIS, approveTx, parseTxPayload, swapCall, transferTx } from "../../src/chains/evm/swap.ts";
import type { SwapPayload } from "../../src/chains/evm/swap.ts";

const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f";
const RECIPIENT = "0x3333333333333333333333333333333333333333";
const DEADLINE = 1_800_000_300n;

function dex(chain: "ethereum" | "bsc", id: string): Dex {
  const found = EVM_CHAIN_CONFIG[chain].dexes.find((d) => d.id === id);
  if (!found) throw new Error(`no ${id} on ${chain}`);
  return found;
}

/** viem decodes addresses in EIP-55 form; the driver emits lowercase. Compare case-insensitively. */
const lower = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)).toLowerCase());

const base = { amountIn: 1_000_000n, minOut: 990_000n, recipient: RECIPIENT as `0x${string}`, deadline: DEADLINE };

describe("V2 swap calldata", () => {
  const payload: SwapPayload = { v: 1, kind: "v2", path: [USDC, WETH, DAI], fees: [], nativeIn: false, nativeOut: false };

  it("token input uses the fee-on-transfer variant with the exact amounts", () => {
    const uni = dex("ethereum", "uniswap-v2");
    const call = swapCall({ dex: uni, payload, ...base });
    expect(call.to).toBe(uni.kind === "v2" && uni.router);
    expect(call.value).toBe(0n);
    const decoded = decodeFunctionData({ abi: v2RouterAbi, data: call.data });
    expect(decoded.functionName).toBe("swapExactTokensForTokensSupportingFeeOnTransferTokens");
    expect(lower(decoded.args)).toEqual(lower([1_000_000n, 990_000n, [USDC, WETH, DAI], RECIPIENT, DEADLINE]));
  });

  it("native input sends msg.value and uses the ETH variant", () => {
    const native: SwapPayload = { ...payload, path: [WETH, USDC], nativeIn: true };
    const call = swapCall({ dex: dex("bsc", "pancake-v2"), payload: native, ...base });
    expect(call.value).toBe(1_000_000n);
    const decoded = decodeFunctionData({ abi: v2RouterAbi, data: call.data });
    expect(decoded.functionName).toBe("swapExactETHForTokensSupportingFeeOnTransferTokens");
    expect(lower(decoded.args)).toEqual(lower([990_000n, [WETH, USDC], RECIPIENT, DEADLINE]));
  });
});

describe("V3 swap calldata", () => {
  const payload: SwapPayload = { v: 1, kind: "v3", path: [USDC, WETH, DAI], fees: [500, 3000], nativeIn: false, nativeOut: false };
  const path = encodeV3Path(payload.path, payload.fees);

  it("Uniswap SwapRouter02: exactInput without deadline, wrapped in multicall(deadline, ...)", () => {
    const uni = dex("ethereum", "uniswap-v3");
    const call = swapCall({ dex: uni, payload, ...base });
    expect(call.value).toBe(0n);
    const outer = decodeFunctionData({ abi: swapRouter02Abi, data: call.data });
    expect(outer.functionName).toBe("multicall");
    const [deadline, inner] = outer.args as [bigint, `0x${string}`[]];
    expect(deadline).toBe(DEADLINE);
    expect(inner).toHaveLength(1);
    const exact = decodeFunctionData({ abi: swapRouter02Abi, data: inner[0] as `0x${string}` });
    expect(exact.functionName).toBe("exactInput");
    expect(lower(exact.args)).toEqual(lower([{ path, recipient: RECIPIENT, amountIn: 1_000_000n, amountOutMinimum: 990_000n }]));
  });

  it("PancakeSwap SwapRouter: exactInput with the deadline inside the struct", () => {
    const pancake = dex("bsc", "pancake-v3");
    const call = swapCall({ dex: pancake, payload, ...base });
    const decoded = decodeFunctionData({ abi: swapRouterAbi, data: call.data });
    expect(decoded.functionName).toBe("exactInput");
    expect(lower(decoded.args)).toEqual(
      lower([{ path, recipient: RECIPIENT, deadline: DEADLINE, amountIn: 1_000_000n, amountOutMinimum: 990_000n }]),
    );
  });

  it("native input rides on msg.value for both router kinds", () => {
    const native: SwapPayload = { ...payload, path: [WETH, USDC], fees: [500], nativeIn: true };
    expect(swapCall({ dex: dex("ethereum", "uniswap-v3"), payload: native, ...base }).value).toBe(1_000_000n);
    expect(swapCall({ dex: dex("bsc", "pancake-v3"), payload: native, ...base }).value).toBe(1_000_000n);
  });

  it("refuses a payload of the wrong family", () => {
    expect(() => swapCall({ dex: dex("ethereum", "uniswap-v2"), payload, ...base })).toThrow(/V2/);
    expect(() => swapCall({ dex: dex("ethereum", "uniswap-v3"), payload: { ...payload, kind: "v2", fees: [] }, ...base })).toThrow(
      /V3/,
    );
  });
});

describe("native output (gas top-up)", () => {
  const tokenToNative = (kind: "v2" | "v3", fees: number[]): SwapPayload => ({
    v: 1,
    kind,
    path: [USDC, WETH],
    fees,
    nativeIn: false,
    nativeOut: true,
  });

  it("V2 uses swapExactTokensForETHSupportingFeeOnTransferTokens paying the recipient directly", () => {
    const call = swapCall({ dex: dex("ethereum", "uniswap-v2"), payload: tokenToNative("v2", []), ...base });
    expect(call.value).toBe(0n);
    const decoded = decodeFunctionData({ abi: v2RouterAbi, data: call.data });
    expect(decoded.functionName).toBe("swapExactTokensForETHSupportingFeeOnTransferTokens");
    expect(lower(decoded.args)).toEqual(lower([1_000_000n, 990_000n, [USDC, WETH], RECIPIENT, DEADLINE]));
  });

  it("Uniswap SwapRouter02: multicall(deadline, [exactInput to address(2), unwrapWETH9(minOut, recipient)])", () => {
    const call = swapCall({ dex: dex("ethereum", "uniswap-v3"), payload: tokenToNative("v3", [500]), ...base });
    expect(call.value).toBe(0n);
    const outer = decodeFunctionData({ abi: swapRouter02Abi, data: call.data });
    expect(outer.functionName).toBe("multicall");
    const [deadline, steps] = outer.args as unknown as [bigint, Hex[]];
    expect(deadline).toBe(DEADLINE);
    expect(steps).toHaveLength(2);

    const exact = decodeFunctionData({ abi: swapRouter02Abi, data: steps[0] as Hex });
    expect(exact.functionName).toBe("exactInput");
    expect(lower(exact.args)).toEqual(
      lower([{ path: encodeV3Path([USDC, WETH], [500]), recipient: ADDRESS_THIS, amountIn: 1_000_000n, amountOutMinimum: 990_000n }]),
    );
    const unwrap = decodeFunctionData({ abi: swapRouter02Abi, data: steps[1] as Hex });
    expect(unwrap.functionName).toBe("unwrapWETH9");
    expect(lower(unwrap.args)).toEqual(lower([990_000n, RECIPIENT]));
  });

  it("PancakeSwap SwapRouter: multicall([exactInput to the router itself, unwrapWETH9(minOut, recipient)])", () => {
    const pancake = dex("bsc", "pancake-v3");
    const call = swapCall({ dex: pancake, payload: tokenToNative("v3", [2500]), ...base });
    expect(call.value).toBe(0n);
    const outer = decodeFunctionData({ abi: swapRouterAbi, data: call.data });
    expect(outer.functionName).toBe("multicall");
    const [steps] = outer.args as unknown as [Hex[]];
    expect(steps).toHaveLength(2);

    const exact = decodeFunctionData({ abi: swapRouterAbi, data: steps[0] as Hex });
    expect(lower(exact.args)).toEqual(
      lower([
        {
          path: encodeV3Path([USDC, WETH], [2500]),
          recipient: pancake.router,
          deadline: DEADLINE,
          amountIn: 1_000_000n,
          amountOutMinimum: 990_000n,
        },
      ]),
    );
    const unwrap = decodeFunctionData({ abi: swapRouterAbi, data: steps[1] as Hex });
    expect(unwrap.functionName).toBe("unwrapWETH9");
    expect(lower(unwrap.args)).toEqual(lower([990_000n, RECIPIENT]));
  });

  it("two-hop native output unwraps only at the end", () => {
    const payload: SwapPayload = { v: 1, kind: "v3", path: [DAI, USDC, WETH], fees: [100, 500], nativeIn: false, nativeOut: true };
    const call = swapCall({ dex: dex("ethereum", "uniswap-v3"), payload, ...base });
    const [, steps] = decodeFunctionData({ abi: swapRouter02Abi, data: call.data }).args as unknown as [bigint, Hex[]];
    expect(steps).toHaveLength(2);
    const exact = decodeFunctionData({ abi: swapRouter02Abi, data: steps[0] as Hex });
    expect((exact.args as unknown as [{ path: string }])[0].path).toBe(encodeV3Path([DAI, USDC, WETH], [100, 500]));
  });

  it("refuses the native coin on both sides", () => {
    const both: SwapPayload = { v: 1, kind: "v2", path: [WETH, USDC], fees: [], nativeIn: true, nativeOut: true };
    expect(() => swapCall({ dex: dex("ethereum", "uniswap-v2"), payload: both, ...base })).toThrow(/both sides/);
  });

  it("the SwapRouter02 sentinel is address(2)", () => {
    expect(ADDRESS_THIS).toBe("0x0000000000000000000000000000000000000002");
  });
});

describe("approve and transfer transactions", () => {
  it("approve carries the exact amount and depends on the previous tx when asked", () => {
    const reset = approveTx("approve-reset", USDC, RECIPIENT, 0n, false);
    const approve = approveTx("approve", USDC, RECIPIENT, 123n, true);
    expect(reset.dependsOnPrevious).toBeUndefined();
    expect(approve.dependsOnPrevious).toBe(true);
    const parsed = parseTxPayload(approve.payload);
    expect(parsed.to).toBe(USDC);
    expect(parsed.value).toBe(0n);
    expect(lower(decodeFunctionData({ abi: erc20Abi, data: parsed.data }).args)).toEqual(lower([RECIPIENT, 123n]));
  });

  it("native transfer is a plain value transfer, token transfer calls transfer()", () => {
    const native = parseTxPayload(transferTx("native", RECIPIENT, 5n).payload);
    expect(native).toMatchObject({ to: RECIPIENT, data: "0x", value: 5n });
    const token = parseTxPayload(transferTx(USDC, RECIPIENT, 7n).payload);
    expect(token.to).toBe(USDC);
    expect(token.value).toBe(0n);
    expect(lower(decodeFunctionData({ abi: erc20Abi, data: token.data }).args)).toEqual(lower([RECIPIENT, 7n]));
  });

  it("payloads survive JSON serialisation (no bigints)", () => {
    const tx = approveTx("approve", USDC, RECIPIENT, 10n ** 30n, false);
    expect(parseTxPayload(JSON.parse(JSON.stringify(tx.payload)))).toEqual(parseTxPayload(tx.payload));
  });

  it("rejects malformed payloads", () => {
    expect(() => parseTxPayload({ to: USDC, data: "nothex", value: "0" })).toThrow();
    expect(() => parseTxPayload({ to: USDC, data: "0x", value: "-1" })).toThrow();
    expect(() => parseTxPayload({ to: "bad", data: "0x", value: "0" })).toThrow();
    expect(() => parseTxPayload(null)).toThrow();
  });
});
