import { NATIVE } from "@diversify/shared";
import { encodeFunctionData, zeroAddress } from "viem";
import type { Address, Hex } from "viem";
import type {
  PreparedTx,
  SwapQuote,
  UnsignedTxRequest,
  VaultInit,
  VaultState,
  VaultSupport,
  VaultTokenPolicy,
} from "../types.ts";
import { erc20Abi, v3FactoryAbi } from "./abis.ts";
import type { EvmClient } from "./client.ts";
import type { EvmChainConfig, V3Dex } from "./dexes.ts";
import { MarketOffTwapError, NoRouteError, VaultPoolsNotAllowedError, isExecutionFailure } from "./errors.ts";
import { BPS, candidatePaths, encodeV3Path, toAddress } from "./math.ts";
import { bestRoute } from "./quote.ts";
import type { Route } from "./quote.ts";
import { checkedQuote } from "./swap.ts";
import type { EvmTxPayload } from "./swap.ts";
import { VAULT_ROUTER_KIND, diversifyVaultAbi, diversifyVaultFactoryAbi } from "./vault-abi.ts";

/** The vault's pool allowlist is read at most this often per pool while building swaps. */
const POOL_CACHE_MS = 60_000;
/** suggestPools answers (pool depth moves slowly) are reused this long. */
const SUGGEST_CACHE_MS = 300_000;
const MAX_UINT128 = (1n << 128n) - 1n;
const MIN_TWAP_WINDOW_SEC = 60;
const MAX_UINT32 = 0xffff_ffff;

export interface EvmVaultOptions {
  chainName: string;
  client: EvmClient;
  cfg: EvmChainConfig;
  /** DiversifyVaultFactory on this chain, null when vault mode is not configured here. */
  factory: Address | null;
  /** Shown in the "not configured" error, e.g. DIVERSIFY_VAULT_FACTORY_BSC_TESTNET. */
  factoryEnvName: string;
}

/** bytes32 salt as 0x + 64 hex characters (the factory namespaces it by owner). */
export function toSalt(salt: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(salt)) throw new Error("Vault salt must be a 0x-prefixed 32-byte hex string");
  return salt.toLowerCase() as Hex;
}

function toUint128(value: bigint, what: string): bigint {
  if (value < 0n || value > MAX_UINT128) throw new Error(`${what} must fit in uint128`);
  return value;
}

function toTokenConfig(p: VaultTokenPolicy) {
  return {
    token: toAddress(p.token),
    policy: {
      maxPerTrade: toUint128(p.maxPerTrade, "maxPerTrade"),
      maxPerDay: toUint128(p.maxPerDay, "maxPerDay"),
      allowIn: p.allowIn,
      allowOut: p.allowOut,
      allowHop: p.allowHop,
    },
  };
}

function routerKindOf(dex: V3Dex): number {
  return dex.routerKind === "swaprouter02" ? VAULT_ROUTER_KIND.v3Router02 : VAULT_ROUTER_KIND.v3Classic;
}

function shortAddress(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-4)}`;
}

/**
 * Constructor arguments of `DiversifyVaultFactory.create`. Fixed here, not by the caller: the wrapped native token of
 * the chain, no service fee (feeBps 0, no recipient), no unchecked (V2) routes, and as routers the chain's V3
 * routers with the struct shape each one needs (Uniswap SwapRouter02 = V3Router02; Pancake's classic SwapRouter,
 * the one in dexes.ts, = V3Classic).
 */
export function buildInitParams(cfg: EvmChainConfig, init: VaultInit) {
  const maxSlippageBps = init.maxSlippageBps;
  if (!Number.isInteger(maxSlippageBps) || maxSlippageBps < 0 || maxSlippageBps > Number(BPS)) {
    throw new Error("maxSlippageBps must be an integer between 0 and 10000");
  }
  const twap = init.twapWindowSec;
  if (!Number.isInteger(twap) || twap < MIN_TWAP_WINDOW_SEC || twap > MAX_UINT32) {
    throw new Error(`twapWindowSec must be an integer of at least ${MIN_TWAP_WINDOW_SEC}`);
  }
  return {
    operator: toAddress(init.operator),
    guardian: init.guardian === null ? zeroAddress : toAddress(init.guardian),
    wrappedNative: toAddress(cfg.wrappedNative.address),
    feeRecipient: zeroAddress,
    feeBps: 0,
    maxSlippageBps,
    twapWindow: twap,
    allowUncheckedRoutes: false,
    gasRefundCapPerTx: toUint128(init.gasRefundCapPerTx, "gasRefundCapPerTx"),
    gasRefundCapPerDay: toUint128(init.gasRefundCapPerDay, "gasRefundCapPerDay"),
    tokens: init.tokens.map(toTokenConfig),
    routers: cfg.dexes.flatMap((dex) => (dex.kind === "v3" ? [{ router: toAddress(dex.router), kind: routerKindOf(dex) }] : [])),
    destinations: init.destinations.map(toAddress),
    pools: init.pools.map(toAddress),
  };
}

/**
 * Non-custodial vault mode for one EVM chain (DiversifyVault.sol in hlibsuslov/diversify-vaults). Owner actions are
 * returned as unsigned transactions for the user's wallet; operator actions are PreparedTx with `from` = operator and
 * `to` = the vault.
 */
export class EvmVault implements VaultSupport {
  readonly ownerTx: VaultSupport["ownerTx"];

  private readonly o: EvmVaultOptions;
  private readonly poolFlags = new Map<string, { at: number; allowed: boolean }>();
  private readonly suggestions = new Map<string, { at: number; pools: Address[] }>();

  constructor(options: EvmVaultOptions) {
    this.o = options;
    this.ownerTx = {
      create: (owner, salt, init) => this.createTx(owner, salt, init),
      setTokenPolicies: (vault, policies) =>
        this.unsigned(
          vault,
          encodeFunctionData({ abi: diversifyVaultAbi, functionName: "setTokenPolicies", args: [policies.map(toTokenConfig)] }),
        ),
      setDestination: (vault, destination, allowed) =>
        this.unsigned(
          vault,
          encodeFunctionData({ abi: diversifyVaultAbi, functionName: "setDestination", args: [toAddress(destination), allowed] }),
        ),
      setPools: (vault, pools, allowed) =>
        this.unsigned(
          vault,
          encodeFunctionData({ abi: diversifyVaultAbi, functionName: "setPools", args: [pools.map(toAddress), allowed] }),
        ),
      setOperator: (vault, operator) =>
        this.unsigned(vault, encodeFunctionData({ abi: diversifyVaultAbi, functionName: "setOperator", args: [toAddress(operator)] })),
      pause: (vault) => this.unsigned(vault, encodeFunctionData({ abi: diversifyVaultAbi, functionName: "pause" })),
      unpause: (vault) => this.unsigned(vault, encodeFunctionData({ abi: diversifyVaultAbi, functionName: "unpause" })),
      withdrawAll: (vault, tokens, to) => {
        const recipient = toAddress(to);
        if (recipient === zeroAddress) throw new Error("withdrawAll needs a recipient address");
        // Native coin is always included by the contract; "native" in the list is not a token.
        const list = tokens.filter((t) => t !== NATIVE).map(toAddress);
        return this.unsigned(vault, encodeFunctionData({ abi: diversifyVaultAbi, functionName: "withdrawAll", args: [list, recipient] }));
      },
    };
  }

  factory(): string | null {
    return this.o.factory;
  }

  private requireFactory(): Address {
    if (!this.o.factory) {
      throw new Error(`Vault mode is not configured on ${this.o.chainName}: set ${this.o.factoryEnvName}`);
    }
    return this.o.factory;
  }

  private unsigned(to: string, data: Hex): UnsignedTxRequest {
    return { chainId: this.o.cfg.evmChainId, to: toAddress(to), data, value: "0" };
  }

  private async hasCode(address: Address): Promise<boolean> {
    const code = await this.o.client.getCode({ address });
    return code !== undefined && code !== "0x";
  }

  // --- addresses and state ----------------------------------------------------------------------------

  async predict(owner: string, salt: string): Promise<string> {
    const vault = await this.o.client.readContract({
      address: this.requireFactory(),
      abi: diversifyVaultFactoryAbi,
      functionName: "predict",
      args: [toAddress(owner), toSalt(salt)],
    });
    return vault.toLowerCase();
  }

  async readVault(vault: string, tokens: string[], pools?: string[]): Promise<VaultState> {
    const address = toAddress(vault);
    if (!(await this.hasCode(address))) {
      return { deployed: false, owner: null, operator: null, paused: false, policies: [], allowedPools: [] };
    }
    const wanted = [...new Set(tokens.filter((t) => t !== NATIVE).map(toAddress))];
    const queried = pools ? [...new Set(pools.map(toAddress))] : await this.suggestedPoolAddresses(wanted);
    const read = <F extends "owner" | "operator" | "paused">(functionName: F) =>
      this.o.client.readContract({ address, abi: diversifyVaultAbi, functionName });
    try {
      const [owner, operator, paused, policies, flags] = await Promise.all([
        read("owner"),
        read("operator"),
        read("paused"),
        Promise.all(
          wanted.map((token) =>
            this.o.client.readContract({ address, abi: diversifyVaultAbi, functionName: "tokenPolicy", args: [token] }),
          ),
        ),
        this.allowedFlags(address, queried, 0),
      ]);
      return {
        deployed: true,
        owner: owner.toLowerCase(),
        operator: operator === zeroAddress ? null : operator.toLowerCase(),
        paused,
        policies: policies.map(([maxPerTrade, maxPerDay, allowIn, allowOut, allowHop], i) => ({
          token: wanted[i] as string,
          maxPerTrade,
          maxPerDay,
          allowIn,
          allowOut,
          allowHop,
        })),
        allowedPools: queried.filter((pool) => flags.get(pool) === true),
      };
    } catch (err) {
      if (isExecutionFailure(err)) throw new Error(`${address} has code but is not a diversify vault`, { cause: err });
      throw err;
    }
  }

  // --- pool allowlist -----------------------------------------------------------------------------------

  /** Allowlist flags for `pools`, reading only those not seen within `maxAgeMs`. */
  private async allowedFlags(vault: Address, pools: readonly Address[], maxAgeMs: number): Promise<Map<Address, boolean>> {
    const now = Date.now();
    const flags = new Map<Address, boolean>();
    const missing: Address[] = [];
    for (const pool of new Set(pools)) {
      const hit = this.poolFlags.get(`${vault}/${pool}`);
      if (hit && now - hit.at < maxAgeMs) flags.set(pool, hit.allowed);
      else missing.push(pool);
    }
    const fresh = await Promise.all(
      missing.map((pool) =>
        this.o.client.readContract({ address: vault, abi: diversifyVaultAbi, functionName: "allowedPool", args: [pool] }),
      ),
    );
    missing.forEach((pool, i) => {
      const allowed = fresh[i] === true;
      this.poolFlags.set(`${vault}/${pool}`, { at: now, allowed });
      flags.set(pool, allowed);
    });
    return flags;
  }

  /**
   * For every token, the deepest existing V3 pool towards each hub (wrapped native and the stablecoins), plus the
   * deepest pool between every two hubs, so one- and two-hop routes work. Depth = the hub-side token balance held by
   * the pool (comparable across fee tiers; in-range liquidity() is not). Empty pools are ignored.
   */
  async suggestPools(tokens: string[]): Promise<string[]> {
    return this.suggestedPoolAddresses(tokens);
  }

  private async suggestedPoolAddresses(tokens: string[]): Promise<Address[]> {
    const wanted = [...new Set(tokens.filter((t) => t !== NATIVE).map(toAddress))].sort();
    const cacheKey = wanted.join(",");
    const cached = this.suggestions.get(cacheKey);
    if (cached && Date.now() - cached.at <= SUGGEST_CACHE_MS) return [...cached.pools];

    const { cfg, client } = this.o;
    const hubs = [cfg.wrappedNative, ...cfg.stables].map((h) => toAddress(h.address));
    // Each pair names the token whose pool balance measures depth: the hub side.
    const pairs = new Map<string, { a: Address; b: Address; depth: Address }>();
    const addPair = (a: Address, b: Address, depth: Address) => {
      if (a === b) return;
      pairs.set(a < b ? `${a}/${b}` : `${b}/${a}`, { a, b, depth });
    };
    for (const token of wanted) for (const hub of hubs) addPair(token, hub, hub);
    hubs.forEach((a, i) => hubs.slice(i + 1).forEach((b) => addPair(a, b, a)));

    const dexes = cfg.dexes.filter((d): d is V3Dex => d.kind === "v3");
    const lookups = dexes.flatMap((dex) =>
      [...pairs.values()].flatMap((pair) => dex.feeTiers.map((fee) => ({ dex, pair, fee }))),
    );
    if (lookups.length === 0) return [];
    const found = await client.multicall({
      allowFailure: false,
      contracts: lookups.map((l) => ({
        address: l.dex.factory,
        abi: v3FactoryAbi,
        functionName: "getPool" as const,
        args: [l.pair.a, l.pair.b, l.fee] as const,
      })),
    });
    const existing = lookups.flatMap((lookup, i) => {
      const pool = found[i];
      return pool === undefined || pool === zeroAddress ? [] : [{ ...lookup, pool: pool.toLowerCase() as Address }];
    });
    const balances = existing.length
      ? await client.multicall({
          allowFailure: false,
          contracts: existing.map((e) => ({
            address: e.pair.depth,
            abi: erc20Abi,
            functionName: "balanceOf" as const,
            args: [e.pool] as const,
          })),
        })
      : [];

    const deepest = new Map<string, { pool: Address; depth: bigint }>();
    existing.forEach((e, i) => {
      const depth = balances[i] ?? 0n;
      const key = `${e.pair.a}/${e.pair.b}`;
      const best = deepest.get(key);
      if (depth > 0n && (!best || depth > best.depth)) deepest.set(key, { pool: e.pool, depth });
    });
    const pools = [...new Set([...deepest.values()].map((d) => d.pool))];
    this.suggestions.set(cacheKey, { at: Date.now(), pools });
    return [...pools];
  }

  // --- owner transactions ---------------------------------------------------------------------------------

  private async createTx(owner: string, salt: string, init: VaultInit): Promise<UnsignedTxRequest> {
    const factory = this.requireFactory();
    const ownerAddress = toAddress(owner);
    const params = buildInitParams(this.o.cfg, init);
    // A wrong factory address would "succeed" without creating anything, and an existing vault reverts: catch both
    // before the user pays for a transaction.
    if (!(await this.hasCode(factory))) {
      throw new Error(`No contract at the configured vault factory ${factory} on ${this.o.chainName}`);
    }
    const predicted = toAddress(await this.predict(ownerAddress, salt));
    if (await this.hasCode(predicted)) throw new Error(`A vault already exists at ${predicted}`);
    return this.unsigned(
      factory,
      encodeFunctionData({ abi: diversifyVaultFactoryAbi, functionName: "create", args: [ownerAddress, toSalt(salt), params] }),
    );
  }

  // --- operator transactions ------------------------------------------------------------------------------

  private operatorTx(label: string, vault: Address, operator: Address, data: Hex, dependsOnPrevious: boolean): PreparedTx {
    const payload: EvmTxPayload = { to: vault, data, value: "0" };
    return dependsOnPrevious
      ? { label, payload, from: operator, dependsOnPrevious: true }
      : { label, payload, from: operator };
  }

  async buildForward(vault: string, operator: string, asset: string, to: string, amount: bigint): Promise<PreparedTx[]> {
    if (asset === NATIVE) throw new Error("Vault mode cannot forward the native coin: only bought tokens are forwarded");
    if (amount <= 0n) throw new Error("Forward amount must be positive");
    const data = encodeFunctionData({
      abi: diversifyVaultAbi,
      functionName: "forward",
      args: [toAddress(asset), amount, toAddress(to)],
    });
    return [this.operatorTx("forward", toAddress(vault), toAddress(operator), data, false)];
  }

  /**
   * Vault mode accepts V3 routes only, and only through pools the owner allowlisted. When requesting quotes for a
   * vault, pass `dexes` limited to the chain's V3 DEXes (uniswap-v3 / pancake-v3): a V2 winner is refused here, and
   * a V3 quote whose pools are not all allowlisted is re-routed over the allowlisted pools (VaultPoolsNotAllowedError
   * when there are none: the owner has to sign a setPools update).
   */
  async buildSwap(quote: SwapQuote, vault: string, operator: string): Promise<PreparedTx[]> {
    const { cfg, client, chainName } = this.o;
    const { dex, payload } = checkedQuote(cfg, chainName, quote);
    if (quote.assetOut === NATIVE) {
      throw new Error("Vault mode cannot output the native coin: request a token as assetOut (or top up gas from the owner's wallet)");
    }
    if (dex.kind !== "v3" || payload.kind !== "v3") {
      const v3 = cfg.dexes.filter((d) => d.kind === "v3").map((d) => d.id).join(", ");
      throw new Error(`Vault mode supports V3 routes only, but the quote is from ${dex.id}; quote with dexes: [${v3}]`);
    }
    const vaultAddress = toAddress(vault);
    const operatorAddress = toAddress(operator);
    const nativeIn = quote.assetIn === NATIVE;

    const route = await this.allowlistedRoute(vaultAddress, dex, payload.path.map(toAddress), payload.fees, quote);
    const path = encodeV3Path(route.tokens, route.fees);

    const [floorQuote, feeBps] = await Promise.all([
      client.readContract({
        address: vaultAddress,
        abi: diversifyVaultAbi,
        functionName: "quoteV3",
        args: [toAddress(dex.router), path, quote.amountIn],
      }),
      client.readContract({ address: vaultAddress, abi: diversifyVaultAbi, functionName: "feeBps" }),
    ]);
    const minOutFloor = floorQuote[1];
    // The vault swaps amountIn minus its service fee, so the quote (made for the full amount) overstates the output.
    const net = (value: bigint): bigint => (value * (BPS - BigInt(feeBps))) / BPS;
    const expectedOut = net(route.expectedOut);
    const minOut = net(route.minOut) > minOutFloor ? net(route.minOut) : minOutFloor;
    if (minOut > expectedOut) {
      throw new MarketOffTwapError(
        `The pool pays ${expectedOut} but the vault's TWAP guard requires at least ${minOut}: the market is off its recent average, skip this trade`,
      );
    }

    const data = encodeFunctionData({
      abi: diversifyVaultAbi,
      functionName: "swapV3",
      args: [toAddress(dex.router), path, quote.amountIn, minOut],
    });
    const txs: PreparedTx[] = [];
    if (nativeIn) {
      const wrap = encodeFunctionData({ abi: diversifyVaultAbi, functionName: "wrapNative", args: [quote.amountIn] });
      txs.push(this.operatorTx("wrap", vaultAddress, operatorAddress, wrap, false));
    }
    txs.push(this.operatorTx("swap", vaultAddress, operatorAddress, data, txs.length > 0));
    return txs;
  }

  /**
   * The quote's own route when every pool on it is allowlisted; otherwise the best route over allowlisted pools only
   * (re-discovered and re-quoted, keeping the engine's slippage ratio).
   */
  private async allowlistedRoute(
    vault: Address,
    dex: V3Dex,
    path: Address[],
    fees: number[],
    quote: SwapQuote,
  ): Promise<{ tokens: Address[]; fees: number[]; expectedOut: bigint; minOut: bigint }> {
    const { client, cfg } = this.o;
    const own = await Promise.all(
      fees.map((fee, i) =>
        client.readContract({
          address: dex.factory,
          abi: v3FactoryAbi,
          functionName: "getPool",
          args: [path[i] as Address, path[i + 1] as Address, fee],
        }),
      ),
    );
    const ownPools = own.map((p) => p.toLowerCase() as Address);
    const ownFlags = await this.allowedFlags(vault, ownPools, POOL_CACHE_MS);
    if (ownPools.every((pool) => pool !== zeroAddress && ownFlags.get(pool) === true)) {
      return { tokens: path, fees, expectedOut: quote.expectedOut, minOut: quote.minOut };
    }

    const tokenIn = path[0] as Address;
    const tokenOut = path[path.length - 1] as Address;
    const intermediates = [cfg.wrappedNative, ...cfg.stables].map((t) => toAddress(t.address));
    let found: Route[] = [];
    let kept = 0;
    try {
      const best = await bestRoute(client, [dex], candidatePaths(tokenIn, tokenOut, intermediates), quote.amountIn, async (routes) => {
        found = routes;
        const flags = await this.allowedFlags(vault, routes.flatMap((r) => r.pools), POOL_CACHE_MS);
        const allowed = routes.filter((r) => r.pools.every((pool) => flags.get(pool) === true));
        kept = allowed.length;
        return allowed;
      });
      // Keep the engine's slippage tolerance: minOut / expectedOut of the original quote.
      const minOut = (best.out * quote.minOut) / quote.expectedOut;
      return { tokens: best.route.tokens, fees: best.route.fees, expectedOut: best.out, minOut: minOut > 0n ? minOut : 1n };
    } catch (err) {
      if (err instanceof NoRouteError && found.length > 0 && kept === 0) {
        const missing = [...new Set(found.flatMap((r) => r.pools))].slice(0, 8);
        throw new VaultPoolsNotAllowedError(
          `The vault only routes through pools its owner allowlisted, and no route from ${shortAddress(tokenIn)} to ${shortAddress(tokenOut)} uses one: sign the policy update (setPools) to allow ${missing.join(", ")}`,
          missing,
        );
      }
      throw err;
    }
  }
}
