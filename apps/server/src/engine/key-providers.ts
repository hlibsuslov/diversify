import { CHAINS, MAINNET_CHAINS, type ChainKey, type ProviderKeyRole, type Settings } from "@diversify/shared";
import type { App } from "../app.ts";
import { KYBER_GATEWAY_URL } from "../chains/evm/kyber-api.ts";
import { KYBER_ROUTER } from "../chains/evm/kyber-guard.ts";
import { UNIVERSAL_ROUTER } from "../chains/evm/uniswap-guard.ts";
import { relayKeyProbe } from "../chains/relay/client.ts";
import { RELAY_CHAINS } from "../chains/relay/contracts.ts";

/**
 * The service keys this server can take, in one table: what each is called, where its value comes from (DIVERSIFY_*, else the
 * panel), what it serves, how it is checked and how a saved change reaches the running engine. The configuration (config.ts), the
 * saved settings and the merge (providers.ts), the API (api/routes-providers.ts) and the panel's list are all derived from it, so a
 * new key is one entry here and its words in the panel.
 *
 * These are service credentials, not wallet keys: they give access to a provider's quota, never to funds.
 */

/** The request that proves a key: one small, read-only call that the provider answers differently for a good key and a bad one. */
export interface KeyProbe {
  /** The host shown next to the result. */
  target: string;
  url: string;
  init: RequestInit;
  /** Why an answer to a good key is still of no use to the engine, or null. Absent: any answer will do. */
  unreadable?: (answer: unknown) => string | null;
}

type Rebuild = (app: Pick<App, "config" | "chains" | "relay">) => void;

interface KeyProviderDef {
  /** The id the panel and the API use (`GET /api/providers`, `keys` of `PUT`, `POST /api/providers/test`). */
  id: string;
  /** The field of the configuration and of the saved settings. */
  field: string;
  /** The environment variable that wins over the panel. */
  env: string;
  label: string;
  purpose: string;
  freeTier: string;
  getItAt: string;
  /** What the key serves, and on which chains (none: not tied to a chain). No key is needed to run; each one lifts a limit or adds a source. */
  unlocks: { role: ProviderKeyRole; chains: readonly ChainKey[] };
  /** The execution venue that is quoted but cannot run without this key (the panel links the venue to it). */
  venue?: keyof Settings["venues"];
  /** "restart": read once at start. A function: called after a save with the new value already in `app.config`, it hands the key to what is running. */
  applies: "restart" | Rebuild;
  probe: (key: string, context: { pythUrl: string | undefined }) => KeyProbe;
}

const chainsOfKind = (kind: "evm" | "solana") => (Object.keys(CHAINS) as ChainKey[]).filter((c) => CHAINS[c].kind === kind);
/** The mainnets a venue's router is pinned for, as the registry offers it (uniswapRouterPinned, kyberRouterPinned). */
const pinnedOn = (routers: Readonly<Record<number, unknown>>) =>
  MAINNET_CHAINS.filter((c) => {
    const id = CHAINS[c].evmChainId;
    return id !== undefined && routers[id] !== undefined;
  });
/** The drivers read their key when they are created: dropping them makes the next use take the new one. */
const rebuildDrivers =
  (kind: "evm" | "solana"): Rebuild =>
  (app) => {
    for (const chain of chainsOfKind(kind)) app.chains.reset(chain);
  };

export const KEY_PROVIDERS = [
  {
    id: "jupiter",
    field: "jupiterApiKey",
    env: "DIVERSIFY_JUPITER_API_KEY",
    label: "Jupiter API key",
    purpose: "Solana swap quotes and routes. Without a key: one request every 2 s; with the free key: one a second.",
    freeTier: "Free tier available",
    getItAt: "https://portal.jup.ag",
    unlocks: { role: "swaps", chains: ["solana"] },
    applies: rebuildDrivers("solana"),
    probe: (key) => ({
      target: "api.jup.ag",
      url: "https://api.jup.ag/swap/v1/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=1000000",
      init: { headers: { "x-api-key": key } },
    }),
  },
  {
    id: "uniswap",
    field: "uniswapApiKey",
    env: "DIVERSIFY_UNISWAP_API_KEY",
    label: "Uniswap Trading API key",
    purpose: "Ethereum and BNB Chain swap quotes from Uniswap's router. Quotes are read-only until the Uniswap venue is turned on in Settings.",
    freeTier: "Free developer key",
    getItAt: "https://developers.uniswap.org/dashboard",
    unlocks: { role: "swaps", chains: pinnedOn(UNIVERSAL_ROUTER) },
    venue: "uniswapApi",
    applies: rebuildDrivers("evm"),
    probe: (key) => ({
      target: "trade-api.gateway.uniswap.org",
      url: "https://trade-api.gateway.uniswap.org/v1/quote",
      init: {
        method: "POST",
        headers: { "x-api-key": key, "content-type": "application/json" },
        // A small price-only quote: the key is checked by the answer (a bad one is refused before any route is looked for).
        body: JSON.stringify({
          type: "EXACT_INPUT",
          amount: "1000000000000000",
          tokenInChainId: 1,
          tokenOutChainId: 1,
          tokenIn: "0x0000000000000000000000000000000000000000",
          tokenOut: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        }),
      },
    }),
  },
  {
    id: "kyber",
    field: "kyberApiKey",
    env: "DIVERSIFY_KYBER_API_KEY",
    label: "KyberSwap API key",
    purpose: "Ethereum and BNB Chain quotes from KyberSwap's aggregator. Without a key the public host answers about three requests a second.",
    freeTier: "Key on request",
    getItAt: "https://docs.kyberswap.com/developer-guide/start-here/rate-limits-and-client-id",
    unlocks: { role: "swaps", chains: pinnedOn(KYBER_ROUTER) },
    // One KyberSwap client is shared by every chain and keeps its cool-down, so a new key is read at the next start.
    applies: "restart",
    probe: (key) => ({
      target: "api.kyberswap.com",
      url: `${KYBER_GATEWAY_URL}/ethereum/api/v1/routes?tokenIn=0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE&tokenOut=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48&amountIn=1000000000000000`,
      init: { headers: { "x-api-key": key, "x-client-id": "diversify" } },
    }),
  },
  {
    id: "relay",
    field: "relayApiKey",
    env: "DIVERSIFY_RELAY_API_KEY",
    label: "Relay API key",
    purpose: "Moves USDT/USDC between a strategy's own chains. Without a key Relay slows them from 2027-01-09 and stops them on 2027-02-23.",
    freeTier: "Free key, self-serve",
    getItAt: "https://dashboard.relay.link",
    unlocks: { role: "transfers", chains: [...RELAY_CHAINS] },
    applies: (app) => app.relay.setApiKey(app.config.relayApiKey),
    probe: (key) => ({ target: "api.relay.link", ...relayKeyProbe(key) }),
  },
  {
    id: "pyth",
    field: "pythApiKey",
    env: "DIVERSIFY_PYTH_API_KEY",
    label: "Pyth (Hermes) API key",
    purpose: "A second reference price for tokenized stocks, besides the issuer's.",
    freeTier: "Key on request",
    getItAt: "https://docs.pyth.network/price-feeds",
    unlocks: { role: "prices", chains: [] },
    applies: "restart",
    probe: (key, { pythUrl }) => ({
      target: "hermes",
      url: `${pythUrl ?? "https://pyth.dourolabs.app/hermes"}/v2/price_feeds?query=AAPL&asset_type=equity`,
      init: { headers: { authorization: `Bearer ${key}` } },
    }),
  },
  {
    id: "coingecko",
    field: "coingeckoApiKey",
    env: "DIVERSIFY_COINGECKO_API_KEY",
    label: "CoinGecko demo key",
    purpose: "Market-cap ranking and prices (market cap, 24h volume and change) of the top 1000 coins; works without a key, a key makes it steadier.",
    freeTier: "Free demo key",
    getItAt: "https://www.coingecko.com/en/api",
    unlocks: { role: "ranking", chains: [] },
    applies: "restart",
    probe: (key) => ({ target: "coingecko", url: "https://api.coingecko.com/api/v3/ping", init: { headers: { "x-cg-demo-api-key": key } } }),
  },
] as const satisfies readonly KeyProviderDef[];

export type KeyProvider = (typeof KEY_PROVIDERS)[number];
/** The configuration and saved-settings field of a key. */
export type KeyField = KeyProvider["field"];

export const keyProvider = (id: string): KeyProvider | undefined => KEY_PROVIDERS.find((k) => k.id === id);
