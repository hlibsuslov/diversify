import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** Throw from a handler to answer with a JSON-RPC error (viem maps code 3 to a revert, -32000 to InvalidInput). */
export class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(message: string, code = -32000, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/**
 * Throw from a handler to fail the HTTP request instead of answering it: an error status with a body (text, or JSON for
 * an object: a failing node, or the proxy or rate limiter in front of it), a reset connection, or no answer at all (the
 * client gives up on its own timeout).
 */
export class HttpFailure extends Error {
  readonly failure: { status: number; body: unknown } | "reset" | "silence";
  constructor(failure: HttpFailure["failure"]) {
    super(typeof failure === "string" ? failure : `HTTP ${failure.status}`);
    this.failure = failure;
  }
}

export type RpcHandler = (params: unknown[]) => unknown;

export interface FakeRpc {
  url: string;
  calls: { method: string; params: unknown[] }[];
  /** What it answers, method by method; may be changed while it runs. */
  handlers: Record<string, RpcHandler>;
  close(): Promise<void>;
}

/** Minimal local JSON-RPC node: no network access, answers only the methods in `handlers`. */
export async function startFakeRpc(handlers: Record<string, RpcHandler>): Promise<FakeRpc> {
  const calls: FakeRpc["calls"] = [];

  const answer = (request: { id: unknown; method: string; params?: unknown[] }) => {
    const params = request.params ?? [];
    calls.push({ method: request.method, params });
    const handler = handlers[request.method];
    if (!handler) {
      return { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `fake rpc: no handler for ${request.method}` } };
    }
    try {
      return { jsonrpc: "2.0", id: request.id, result: handler(params) };
    } catch (err) {
      if (err instanceof RpcError) {
        return { jsonrpc: "2.0", id: request.id, error: { code: err.code, message: err.message, data: err.data } };
      }
      throw err;
    }
  };

  const silent: ServerResponse[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      let response: unknown;
      try {
        response = Array.isArray(parsed) ? parsed.map(answer) : answer(parsed);
      } catch (err) {
        if (!(err instanceof HttpFailure)) throw err;
        const { failure } = err;
        if (failure === "reset") req.socket.resetAndDestroy();
        else if (failure === "silence") silent.push(res);
        else {
          const text = typeof failure.body === "string";
          res.statusCode = failure.status;
          res.setHeader("content-type", text ? "text/plain" : "application/json");
          res.end(text ? failure.body : JSON.stringify(failure.body));
        }
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(response));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    handlers,
    close: () => {
      for (const res of silent.splice(0)) res.destroy();
      return new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

export const HASH_A = `0x${"a".repeat(64)}` as const;

/** A receipt in the shape eth_getTransactionReceipt returns. */
export function rpcReceipt(overrides: Record<string, unknown> = {}) {
  return {
    transactionHash: HASH_A,
    transactionIndex: "0x0",
    blockHash: `0x${"b".repeat(64)}`,
    blockNumber: "0x64",
    from: "0x1111111111111111111111111111111111111111",
    to: "0x2222222222222222222222222222222222222222",
    cumulativeGasUsed: "0x5208",
    gasUsed: "0x5208",
    effectiveGasPrice: "0x3b9aca00",
    contractAddress: null,
    logs: [],
    logsBloom: `0x${"0".repeat(512)}`,
    status: "0x1",
    type: "0x2",
    ...overrides,
  };
}

const hex = (n: bigint) => `0x${n.toString(16)}`;

/** eth_feeHistory answer: `blocks` rows of [p10, p50, p90] rewards and a next-block base fee. */
export function rpcFeeHistory(nextBaseFee: bigint, rewards: [bigint, bigint, bigint], blocks = 10) {
  return {
    oldestBlock: "0x64",
    baseFeePerGas: Array.from({ length: blocks + 1 }, () => hex(nextBaseFee)),
    gasUsedRatio: Array.from({ length: blocks }, () => 0.5),
    reward: Array.from({ length: blocks }, () => rewards.map(hex)),
  };
}
