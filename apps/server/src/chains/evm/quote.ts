import { zeroAddress } from "viem";
import type { Address } from "viem";
import { v2RouterAbi, v3FactoryAbi, v3QuoterAbi } from "./abis.ts";
import type { EvmClient } from "./client.ts";
import type { Dex, V3Dex } from "./dexes.ts";
import { NoRouteError, errorText, isExecutionFailure } from "./errors.ts";
import { encodeV3Path, feeCombinations, feeLabel } from "./math.ts";

/** One concrete way to swap: a DEX, a token path and (V3 only) a fee tier and the pool address per hop. */
export interface Route {
  dex: Dex;
  tokens: Address[];
  fees: number[];
  /** V3: the pool of each hop (what an owner's pool allowlist is about). Empty for V2. */
  pools: Address[];
}

export interface RouteQuote {
  route: Route;
  out: bigint;
}

function pairKey(a: Address, b: Address): string {
  return a < b ? `${a}/${b}` : `${b}/${a}`;
}

/** V3 pools that exist for the hops of `paths`, found with a single Multicall3 request. */
async function discoverV3Routes(client: EvmClient, dex: V3Dex, paths: readonly Address[][]): Promise<Route[]> {
  const pairs = new Map<string, [Address, Address]>();
  for (const path of paths) {
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i] as Address;
      const b = path[i + 1] as Address;
      pairs.set(pairKey(a, b), [a, b]);
    }
  }
  const lookups = [...pairs.entries()].flatMap(([key, [a, b]]) => dex.feeTiers.map((fee) => ({ key, a, b, fee })));
  const pools = await client.multicall({
    allowFailure: false,
    contracts: lookups.map((l) => ({
      address: dex.factory,
      abi: v3FactoryAbi,
      functionName: "getPool" as const,
      args: [l.a, l.b, l.fee] as const,
    })),
  });

  // Per pair: the fee tiers that have a pool, and that pool's address.
  const poolByPairFee = new Map<string, Address>();
  const feesByPair = new Map<string, number[]>();
  lookups.forEach((lookup, i) => {
    const pool = pools[i];
    if (pool === undefined || pool === zeroAddress) return;
    poolByPairFee.set(`${lookup.key}@${lookup.fee}`, pool.toLowerCase() as Address);
    const fees = feesByPair.get(lookup.key) ?? [];
    fees.push(lookup.fee);
    feesByPair.set(lookup.key, fees);
  });

  const routes: Route[] = [];
  for (const tokens of paths) {
    const hopFees = tokens.slice(0, -1).map((token, i) => feesByPair.get(pairKey(token, tokens[i + 1] as Address)) ?? []);
    if (hopFees.some((fees) => fees.length === 0)) continue;
    for (const fees of feeCombinations(hopFees)) {
      const hopPools = fees.map(
        (fee, i) => poolByPairFee.get(`${pairKey(tokens[i] as Address, tokens[i + 1] as Address)}@${fee}`) as Address,
      );
      routes.push({ dex, tokens, fees, pools: hopPools });
    }
  }
  return routes;
}

async function discoverRoutes(client: EvmClient, dex: Dex, paths: readonly Address[][]): Promise<Route[]> {
  if (dex.kind === "v2") return paths.map((tokens) => ({ dex, tokens, fees: [], pools: [] }));
  return discoverV3Routes(client, dex, paths);
}

/** Output amount for `amountIn` along `route`. Throws on revert (missing pair / pool, no liquidity). */
export async function quoteRoute(client: EvmClient, route: Route, amountIn: bigint): Promise<bigint> {
  const { dex } = route;
  if (dex.kind === "v2") {
    const amounts = await client.readContract({
      address: dex.router,
      abi: v2RouterAbi,
      functionName: "getAmountsOut",
      args: [amountIn, route.tokens],
    });
    return amounts[amounts.length - 1] ?? 0n;
  }
  const { result } = await client.simulateContract({
    address: dex.quoter,
    abi: v3QuoterAbi,
    functionName: "quoteExactInput",
    args: [encodeV3Path(route.tokens, route.fees), amountIn],
  });
  return result[0];
}

/**
 * Quotes every candidate route on every DEX in parallel and returns the one with the highest output.
 * Throws NoRouteError when every failure is a plain revert (no pair / pool / liquidity); an RPC failure
 * is rethrown instead, so callers never mistake an outage for "no liquidity".
 * `routeFilter` narrows the discovered routes before they are quoted (vault mode: only allowlisted pools).
 */
export async function bestRoute(
  client: EvmClient,
  dexes: readonly Dex[],
  paths: readonly Address[][],
  amountIn: bigint,
  routeFilter?: (routes: Route[]) => Promise<Route[]>,
): Promise<RouteQuote> {
  const failures: unknown[] = [];

  const discovered = await Promise.allSettled(dexes.map((dex) => discoverRoutes(client, dex, paths)));
  let routes: Route[] = [];
  for (const result of discovered) {
    if (result.status === "fulfilled") routes.push(...result.value);
    else failures.push(result.reason);
  }
  if (routeFilter) routes = await routeFilter(routes);

  const quoted = await Promise.allSettled(
    routes.map(async (route): Promise<RouteQuote> => ({ route, out: await quoteRoute(client, route, amountIn) })),
  );
  let best: RouteQuote | null = null;
  for (const result of quoted) {
    if (result.status === "rejected") failures.push(result.reason);
    else if (result.value.out > 0n && (best === null || result.value.out > best.out)) best = result.value;
  }
  if (best) return best;

  const infra = failures.find((failure) => !isExecutionFailure(failure));
  if (infra !== undefined) throw infra;
  const detail = failures.length ? ` (${errorText(failures[0]).slice(0, 160)})` : "";
  throw new NoRouteError(`No route with liquidity on ${dexes.map((d) => d.id).join(", ")}${detail}`);
}

/**
 * "WBNB → CAKE (pancake-v3 0.25%)", "WETH → USDC → PEPE (uniswap-v3 0.05%/1%)", "WETH → USDT (uniswap-v2)".
 * `unwrapTo` appends the native coin when the last hop is unwrapped: "USDC → WETH (uniswap-v3 0.05%) → ETH".
 */
export function routeLabel(route: Route, symbolOf: (token: Address) => string, unwrapTo?: string): string {
  const hops = route.tokens.map(symbolOf).join(" → ");
  const detail = route.dex.kind === "v3" ? `${route.dex.id} ${route.fees.map(feeLabel).join("/")}` : route.dex.id;
  return `${hops} (${detail})${unwrapTo ? ` → ${unwrapTo}` : ""}`;
}
