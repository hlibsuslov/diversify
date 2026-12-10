import type { Address } from "viem";
import type { RiskFlag, TokenMeta } from "../types.ts";
import { erc20Abi } from "./abis.ts";
import type { EvmClient } from "./client.ts";
import type { Dex, EvmChainConfig } from "./dexes.ts";
import { NoRouteError, NotTokenError, isExecutionFailure } from "./errors.ts";
import { candidatePaths, toAddress } from "./math.ts";
import { bestRoute } from "./quote.ts";

// EIP-1967 storage slots: keccak256("eip1967.proxy.implementation") - 1 and keccak256("eip1967.proxy.beacon") - 1.
const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const BEACON_SLOT = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";

export interface AnalyzeContext {
  client: EvmClient;
  config: EvmChainConfig;
  chainName: string;
  /** DEXes to probe for a way back to the wrapped native / a stablecoin. */
  dexes: readonly Dex[];
  getTokenMeta(asset: string): Promise<TokenMeta>;
}

async function slotIsSet(client: EvmClient, address: Address, slot: `0x${string}`): Promise<boolean> {
  const value = await client.getStorageAt({ address, slot });
  return value !== undefined && BigInt(value) !== 0n;
}

async function readOwner(client: EvmClient, address: Address): Promise<Address | null> {
  try {
    return await client.readContract({ address, abi: erc20Abi, functionName: "owner" });
  } catch (err) {
    if (isExecutionFailure(err)) return null;
    throw err;
  }
}

/**
 * Best-effort static and market checks. NOT covered: transfer taxes and sell-only honeypots. A reliable probe
 * needs eth_simulateV1 (not available on the public BSC/Ethereum RPCs we fall back to) or state-overridden
 * eth_call against a token whose balance/allowance storage slots are known, so it is skipped rather than guessed.
 */
export async function analyzeEvmToken(ctx: AnalyzeContext, asset: string): Promise<RiskFlag[]> {
  const { client, config } = ctx;
  const address = toAddress(asset);
  const flags: RiskFlag[] = [];

  const code = await client.getCode({ address });
  if (!code || code === "0x") {
    return [{ code: "no-code", severity: "danger", message: `No contract code at ${address} on ${ctx.chainName}` }];
  }

  const [implementation, beacon, owner, meta] = await Promise.all([
    slotIsSet(client, address, IMPLEMENTATION_SLOT),
    slotIsSet(client, address, BEACON_SLOT),
    readOwner(client, address),
    ctx.getTokenMeta(address).then(
      (m) => m,
      (err: unknown) => {
        if (err instanceof NotTokenError) return null;
        throw err;
      },
    ),
  ]);

  if (implementation || beacon) {
    flags.push({
      code: "proxy",
      severity: "warn",
      message: "Upgradeable proxy (EIP-1967): the token logic can be replaced by its admin",
    });
  }
  if (owner !== null) {
    flags.push({
      code: "owner",
      severity: "info",
      message:
        BigInt(owner) === 0n
          ? "Has owner() and ownership is renounced"
          : `Has owner() = ${owner}; privileged functions may exist`,
    });
  }

  if (meta === null) {
    flags.push({ code: "not-erc20", severity: "danger", message: "Contract does not answer decimals(): not a usable ERC-20" });
    return flags;
  }
  if (meta.decimals < 6 || meta.decimals > 18) {
    flags.push({ code: "unusual-decimals", severity: "warn", message: `Unusual decimals: ${meta.decimals}` });
  }

  const wrapped = config.wrappedNative.address.toLowerCase();
  const stables = config.stables.map((s) => s.address.toLowerCase());
  if (address !== wrapped && !stables.includes(address)) {
    if (!(await hasSellRoute(ctx, address, meta.decimals))) {
      flags.push({
        code: "no-sell-route",
        severity: "danger",
        message: `No DEX route from this token back to ${config.wrappedNative.symbol} or a stablecoin on ${ctx.chainName}`,
      });
    }
  }
  return flags;
}

/**
 * Why a token's output can't be trusted to arrive whole at a third party, or null when nothing speaks against it. A V3 router
 * checks the amount the POOL paid out; a token that takes a fee when it moves delivers less to the recipient and nothing on
 * chain notices (V2's fee-on-transfer variants check the recipient's own balance, V3 has no such variant). So a token that is
 * not the wrapped native or a configured stablecoin passes only when it can't change its own transfer rules: it has code, is no
 * upgradeable proxy, and has no active owner. A tax fixed in an immutable token can't be seen from here; the receipt measures
 * what arrived and a shortfall is reported (Executor.track).
 */
export async function transferRuleRisk(client: EvmClient, config: EvmChainConfig, token: Address): Promise<string | null> {
  const known = [config.wrappedNative, ...config.stables].map((t) => t.address.toLowerCase());
  if (known.includes(token.toLowerCase())) return null;
  const code = await client.getCode({ address: token });
  if (!code || code === "0x") return "there is no contract at the token address";
  const [implementation, beacon, owner] = await Promise.all([
    slotIsSet(client, token, IMPLEMENTATION_SLOT),
    slotIsSet(client, token, BEACON_SLOT),
    readOwner(client, token),
  ]);
  if (implementation || beacon) return "the token is an upgradeable proxy, so its transfer rules can change";
  if (owner !== null && BigInt(owner) !== 0n) return `the token has an active owner (${owner}) that may be able to change its transfer rules`;
  return null;
}

/** Can one whole token be sold for the wrapped native or a stablecoin on any enabled DEX? */
async function hasSellRoute(ctx: AnalyzeContext, token: Address, decimals: number): Promise<boolean> {
  const { config } = ctx;
  const amount = 10n ** BigInt(Math.min(decimals, 30));
  const intermediates = [config.wrappedNative.address, ...config.stables.map((s) => s.address)].map(toAddress);
  for (const target of intermediates) {
    try {
      await bestRoute(ctx.client, ctx.dexes, candidatePaths(token, target, intermediates), amount);
      return true;
    } catch (err) {
      if (!(err instanceof NoRouteError)) throw err;
    }
  }
  return false;
}
