import { decodeFunctionData, encodeFunctionResult, parseAbi } from "viem";
import type { Abi, Hex } from "viem";
import { RpcError } from "./fake-rpc.ts";
import type { RpcHandler } from "./fake-rpc.ts";

export const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";

const multicall3Abi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);

/** A function's result as viem's encodeFunctionResult wants it (single output: the value; several: an array). */
export type ContractFn = (args: readonly unknown[]) => unknown;

export interface FakeContract {
  abi: Abi;
  fns: Record<string, ContractFn>;
}

export interface FakeChain {
  handlers: Record<string, RpcHandler>;
  /** Every (contract, function) the fake served, in order, including calls made through Multicall3. */
  served: { to: string; fn: string }[];
}

/**
 * Serves eth_call (with Multicall3 aggregate3) and eth_getCode from in-memory contracts. A call to an address without
 * a contract answers "0x", like a real node. Throw an RpcError from a function to make the call revert.
 */
export function fakeChain(contracts: Record<string, FakeContract>, withCode: readonly string[] = []): FakeChain {
  const byAddress = new Map(Object.entries(contracts).map(([address, c]) => [address.toLowerCase(), c]));
  const codes = new Set([...byAddress.keys(), ...withCode.map((a) => a.toLowerCase())]);
  const served: FakeChain["served"] = [];

  const call = (to: string, data: Hex): Hex => {
    const contract = byAddress.get(to.toLowerCase());
    if (!contract) return "0x";
    const { functionName, args } = decodeFunctionData({ abi: contract.abi, data });
    const fn = contract.fns[functionName];
    if (!fn) throw new RpcError(`execution reverted: fake ${to} does not serve ${functionName}`, 3);
    served.push({ to: to.toLowerCase(), fn: functionName });
    return encodeFunctionResult({ abi: contract.abi, functionName, result: fn(args ?? []) } as never);
  };

  const handlers: Record<string, RpcHandler> = {
    eth_getCode: ([address]) => (codes.has(String(address).toLowerCase()) ? "0x6001600155" : "0x"),
    eth_call: ([tx]) => {
      const { to, data } = tx as { to: string; data: Hex };
      if (to.toLowerCase() !== MULTICALL3) return call(to, data);
      const { args } = decodeFunctionData({ abi: multicall3Abi, data });
      const [calls] = args as [readonly { target: string; allowFailure: boolean; callData: Hex }[]];
      const results = calls.map((c) => {
        try {
          return { success: true, returnData: call(c.target, c.callData) };
        } catch (err) {
          if (!c.allowFailure) throw err;
          return { success: false, returnData: "0x" as Hex };
        }
      });
      return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results });
    },
  };
  return { handlers, served };
}
