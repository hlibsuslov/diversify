import type { SignedTx } from "../../src/chains/types.ts";
import { privateKeyToAccount } from "viem/accounts";
import { keccak256 } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import { EvmDriver } from "../../src/chains/evm/driver.ts";
import { HttpFailure, startFakeRpc, type FakeRpc, type RpcHandler } from "./fake-rpc.ts";

/** One node of several that takes a request and never answers (BNB Smart Chain, 2026-12-23): it must not hold a confirmation up. */

const nodes: FakeRpc[] = [];
afterEach(async () => {
  await Promise.all(nodes.splice(0).map((n) => n.close()));
});
const node = async (handlers: Record<string, RpcHandler>) => {
  const n = await startFakeRpc(handlers);
  nodes.push(n);
  return n;
};
const METHODS = ["eth_getTransactionReceipt", "eth_blockNumber", "eth_getTransactionCount"];
const hanging = () =>
  node(
    Object.fromEntries(
      METHODS.map((m) => [
        m,
        () => {
          throw new HttpFailure("silence");
        },
      ]),
    ),
  );

async function signedTx(): Promise<SignedTx> {
  const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
  const raw = await account.signTransaction({ type: "legacy", chainId: 56, nonce: 5, gas: 21_000n, gasPrice: 1n, to: account.address, value: 0n });
  return { hash: keccak256(raw), raw, validity: { nonce: 5 } };
}
const receipt = (hash: string, status: "0x0" | "0x1") => ({
  transactionHash: hash,
  blockHash: `0x${"22".repeat(32)}`,
  blockNumber: "0x64",
  transactionIndex: "0x0",
  from: `0x${"33".repeat(20)}`,
  to: `0x${"44".repeat(20)}`,
  cumulativeGasUsed: "0x5208",
  gasUsed: "0x5208",
  effectiveGasPrice: "0x1",
  contractAddress: null,
  logs: [],
  logsBloom: `0x${"00".repeat(256)}`,
  status,
  type: "0x0",
});

describe("a node that hangs, before one that answers", () => {
  it("costs a confirmation about 2 s once, and the requests after it nothing", async () => {
    const signed = await signedTx();
    let mined = false;
    const bad = await hanging();
    const good = await node({
      eth_getTransactionReceipt: () => (mined ? receipt(signed.hash, "0x1") : null),
      eth_blockNumber: () => "0x64",
      eth_getTransactionCount: () => "0x5",
    });
    const driver = new EvmDriver({ chain: "bsc", rpcUrls: [bad.url, good.url], confirmations: 3 });
    const started = Date.now();
    // Three requests, as after an approval was sent; each waited 10 s for the first node.
    expect(await driver.getTxStatus(signed)).toEqual({ state: "pending" });
    mined = true;
    expect(await driver.getTxStatus(signed)).toMatchObject({ state: "confirmed", height: 100n });
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(bad.calls).toHaveLength(1);
  }, 60_000);

  it("leaves the verdict to the receipt: a reverted transaction is failed, an unknown one with an unused nonce pending", async () => {
    const signed = await signedTx();
    const bad = await hanging();
    const good = await node({ eth_getTransactionReceipt: () => receipt(signed.hash, "0x0") });
    const driver = new EvmDriver({ chain: "bsc", rpcUrls: [bad.url, good.url], confirmations: 3 });
    expect(await driver.getTxStatus(signed)).toMatchObject({ state: "failed" });
  }, 60_000);

  it("asks again only the node that was cut short, not one that refused", async () => {
    const signed = await signedTx();
    const limited = await node({
      eth_getTransactionReceipt: () => {
        throw new HttpFailure({ status: 429, body: "Too many requests" });
      },
    });
    const driver = new EvmDriver({ chain: "bsc", rpcUrls: [limited.url, "http://127.0.0.1:1"], confirmations: 3 });
    await expect(driver.getTxStatus(signed)).rejects.toThrow();
    // Once in each of the two rounds, as before there was a time limit.
    expect(limited.calls).toHaveLength(2);
  }, 60_000);

  it("still waits for a slow node when the others fail", async () => {
    const signed = await signedTx();
    const http = await import("node:http");
    const slow = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const { id } = JSON.parse(body) as { id: number };
        setTimeout(
          () => res.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id, result: receipt(signed.hash, "0x1") })),
          3_000,
        );
      });
    });
    await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${(slow.address() as { port: number }).port}`;
      const driver = new EvmDriver({ chain: "bsc", rpcUrls: [url, "http://127.0.0.1:1"], confirmations: 3 });
      expect(await driver.getTxStatus(signed)).toMatchObject({ state: "confirmed" });
    } finally {
      slow.closeAllConnections();
      slow.close();
    }
  }, 60_000);
});
