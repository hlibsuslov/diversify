import { CHAINS, type ChainKey, type RpcTestResult } from "@diversify/shared";

const TIMEOUT_MS = 8_000;

/** Genesis hashes of the Solana clusters, to tell a devnet endpoint from a mainnet one. */
const SOLANA_GENESIS: Partial<Record<ChainKey, string>> = {
  solana: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  "solana-devnet": "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
};

class ProbeError extends Error {}

async function call(url: string, method: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    });
  } catch (err) {
    const e = err as { name?: string; cause?: { code?: string } };
    if (e.name === "TimeoutError") throw new ProbeError(`No answer within ${TIMEOUT_MS / 1000} s`);
    throw new ProbeError(e.cause?.code ? `Cannot connect (${e.cause.code})` : "Cannot connect");
  }
  if (!res.ok) throw new ProbeError(`HTTP ${res.status}`);
  let body: { result?: unknown; error?: { code?: number; message?: string } };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    throw new ProbeError("Not a JSON-RPC endpoint");
  }
  if (body.error) throw new ProbeError(`RPC error ${body.error.code ?? ""}: ${String(body.error.message ?? "").slice(0, 120)}`.trim());
  if (body.result === undefined) throw new ProbeError("Not a JSON-RPC endpoint");
  return body.result;
}

async function timed(url: string, method: string): Promise<{ result: unknown; ms: number }> {
  const start = performance.now();
  const result = await call(url, method);
  return { result, ms: Math.round(performance.now() - start) };
}

/**
 * Asks one RPC endpoint for its chain identity and block height, without saving or using it for
 * anything else. Only numbers and short messages come back, never the endpoint's response body.
 */
export async function probeRpc(chain: ChainKey, url: string): Promise<RpcTestResult> {
  const meta = CHAINS[chain];
  try {
    if (meta.kind === "evm") {
      const [id, head] = await Promise.all([call(url, "eth_chainId"), timed(url, "eth_blockNumber")]);
      const chainId = typeof id === "string" ? Number.parseInt(id, 16) : NaN;
      if (chainId !== meta.evmChainId)
        throw new ProbeError(`Wrong network: chain id ${Number.isFinite(chainId) ? chainId : "unknown"}, expected ${meta.evmChainId} (${meta.name})`);
      if (typeof head.result !== "string" || !/^0x[0-9a-f]+$/i.test(head.result)) throw new ProbeError("Unexpected block number");
      return { ok: true, blockHeight: BigInt(head.result).toString(), latencyMs: head.ms, error: null };
    }
    if (meta.kind === "solana") {
      const [genesis, head] = await Promise.all([call(url, "getGenesisHash"), timed(url, "getBlockHeight")]);
      const expected = SOLANA_GENESIS[chain];
      if (expected && genesis !== expected) throw new ProbeError(`Wrong network: this endpoint is not ${meta.name}`);
      if (typeof head.result !== "number" || !Number.isInteger(head.result)) throw new ProbeError("Unexpected block height");
      return { ok: true, blockHeight: String(head.result), latencyMs: head.ms, error: null };
    }
    throw new ProbeError("The simulator has no RPC");
  } catch (err) {
    return { ok: false, blockHeight: null, latencyMs: null, error: err instanceof ProbeError ? err.message : "Unexpected error" };
  }
}
