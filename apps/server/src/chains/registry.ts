import { CHAINS, errorCodeOf, type ChainKey, type ChainStatus, type ProviderStatus, type Sources } from "@diversify/shared";
import { isSolanaError } from "@solana/kit";
import { normalizeError } from "../lib/errors.ts";
import type { Config } from "../config.ts";
import { redactSecrets } from "../lib/redact.ts";
import type { Store } from "../db/store.ts";
import { EvmDriver } from "./evm/driver.ts";
import { COW_NETWORK, CowApiClient } from "./evm/cow-api.ts";
import { KyberApiClient } from "./evm/kyber-api.ts";
import { KYBER_ROUTER } from "./evm/kyber-guard.ts";
import { UNIVERSAL_ROUTER } from "./evm/uniswap-guard.ts";
import { MockDriver } from "./mock/driver.ts";
import { SolanaDriver } from "./solana/driver.ts";
import type { ChainDriver } from "./types.ts";
import type { VenueLog } from "./venue.ts";

interface Health {
  healthy: boolean;
  head: string | null;
  lastError: string | null;
  lastCheckedAt: string | null;
}

/** How long a failed look at a chain counts as "down now". */
const DOWN_FRESH_MS = 10 * 60_000;

/** Creates drivers lazily (no RPC traffic for chains without wallets) and tracks their health. */
export class ChainRegistry {
  private drivers = new Map<ChainKey, ChainDriver>();
  private health = new Map<ChainKey, Health>();
  private config: Config;
  private store: Store;
  private venueLog: VenueLog;
  readonly mock = new MockDriver();

  /** `venueLog` is where the execution venues (Jupiter /order, Uniswap Trading API, KyberSwap) say why a route was not used. */
  constructor(config: Config, store: Store, venueLog: VenueLog = () => undefined) {
    this.config = config;
    this.store = store;
    this.venueLog = venueLog;
  }

  /** The Uniswap Trading API is offered on this chain: a Universal Router is pinned for it (Ethereum, BNB Chain). */
  uniswapRouterPinned(chain: ChainKey): boolean {
    const id = CHAINS[chain].evmChainId;
    return id !== undefined && UNIVERSAL_ROUTER[id] !== undefined;
  }

  /** One client for every chain: the rate limit of KyberSwap's host is shared by them, and a driver made anew keeps the cool-down. */
  private kyberApi: KyberApiClient | null = null;
  private kyberClient(): KyberApiClient {
    this.kyberApi ??= new KyberApiClient({ apiKey: this.config.kyberApiKey });
    return this.kyberApi;
  }

  /** KyberSwap is offered on this chain: a router is pinned for it (Ethereum, BNB Chain). */
  kyberRouterPinned(chain: ChainKey): boolean {
    const id = CHAINS[chain].evmChainId;
    return id !== undefined && KYBER_ROUTER[id] !== undefined;
  }

  /** One for every chain, as KyberSwap's: the limit is per caller. It keeps nothing but its pace. */
  private readonly cowApi = new CowApiClient();

  /** CoW Protocol's price is read on this chain (Ethereum, BNB Chain). */
  cowPriced(chain: ChainKey): boolean {
    const id = CHAINS[chain].evmChainId;
    return id !== undefined && COW_NETWORK[id] !== undefined;
  }

  enabled(chain: ChainKey): boolean {
    return this.config.chains.includes(chain);
  }

  get(chain: ChainKey): ChainDriver {
    if (!this.enabled(chain)) throw new Error(`Chain ${chain} is disabled (DIVERSIFY_CHAINS)`);
    let d = this.drivers.get(chain);
    if (!d) {
      d = this.create(chain);
      this.drivers.set(chain, d);
    }
    return d;
  }

  private create(chain: ChainKey): ChainDriver {
    const meta = CHAINS[chain];
    const confirmations = this.store.getSettings().confirmations[chain] ?? meta.defaultConfirmations;
    if (meta.kind === "mock") return this.mock;
    const rpc = this.rpcUrls(chain);
    if (meta.kind === "evm") {
      return new EvmDriver({
        chain,
        rpcUrls: rpc,
        confirmations,
        vaultFactory: this.config.vaultFactory[chain],
        uniswapApi: { apiKey: this.config.uniswapApiKey, settings: () => this.store.getSettings().venues.uniswapApi, onVenue: this.venueLog },
        kyberApi: { client: this.kyberClient(), settings: () => this.store.getSettings().venues.kyberswap, onVenue: this.venueLog },
        cowApi: this.cowApi,
      });
    }
    return new SolanaDriver({
      chain,
      rpcUrl: rpc[0]!,
      fallbackRpcUrls: rpc.slice(1),
      commitment: confirmations > 1 ? "finalized" : "confirmed",
      jupiterBaseUrl: this.config.jupiterUrl,
      jupiterApiKey: this.config.jupiterApiKey,
      jupiterOrder: () => this.store.getSettings().venues.jupiterOrder,
      onVenue: this.venueLog,
    });
  }

  /** RPC endpoints for a chain: the owner's own (Settings › Networks & keys), else DIVERSIFY_RPC_*, else the public defaults. */
  rpcUrls(chain: ChainKey, own: Sources["rpc"] = this.store.getSettings().sources.rpc): string[] {
    const urls = own[chain];
    return urls && urls.length > 0 ? urls : this.config.rpc[chain];
  }

  /** Drop cached drivers (all, or one chain) so new settings (confirmations, RPC endpoints) apply. */
  reset(chain?: ChainKey): void {
    if (chain) {
      if (chain !== "mock") this.drivers.delete(chain);
      return;
    }
    for (const k of this.drivers.keys()) if (k !== "mock") this.drivers.delete(k);
  }

  reportOk(chain: ChainKey, head: bigint): void {
    this.health.set(chain, { healthy: true, head: head.toString(), lastError: null, lastCheckedAt: new Date().toISOString() });
  }
  reportError(chain: ChainKey, err: unknown): void {
    const prev = this.health.get(chain);
    this.health.set(chain, { healthy: false, head: prev?.head ?? null, lastError: errorMessage(err), lastCheckedAt: new Date().toISOString() });
  }

  /**
   * The chain's last error when the monitor's last look at it failed, or null: it answered, nobody looked yet, or the look is older
   * than the monitor leaves a failing chain alone (it backs off to its idle interval at most). An old "down" says nothing: the monitor
   * may have stopped, and whoever asks must not wait on it for ever.
   */
  down(chain: ChainKey, nowMs: number): string | null {
    const h = this.health.get(chain);
    if (!h || h.healthy || !h.lastCheckedAt) return null;
    const fresh = Math.max(DOWN_FRESH_MS, 3 * this.config.pollIdleMs);
    return nowMs - Date.parse(h.lastCheckedAt) > fresh ? null : (h.lastError ?? "no answer");
  }

  /** Health of each RPC endpoint of the chains in use (Solana: per-endpoint circuit breakers). */
  providerStatus(): ProviderStatus[] {
    const out: ProviderStatus[] = [];
    for (const [chain, driver] of this.drivers) if (driver instanceof SolanaDriver) out.push(...driver.rpcPool.status(chain));
    return out;
  }

  status(): ChainStatus[] {
    const own = this.store.getSettings().sources.rpc;
    return (Object.keys(CHAINS) as ChainKey[]).map((key) => {
      const meta = CHAINS[key];
      const h = this.health.get(key);
      const rpc = this.rpcUrls(key, own)[0];
      return {
        key,
        kind: meta.kind,
        name: meta.name,
        nativeSymbol: meta.nativeSymbol,
        nativeDecimals: meta.nativeDecimals,
        testnet: meta.testnet,
        enabled: this.enabled(key),
        rpcHost: rpc ? safeHost(rpc) : key === "mock" ? "in-memory" : null,
        healthy: h?.healthy ?? false,
        head: h?.head ?? null,
        lastError: h?.lastError ?? null,
        lastErrorCode: h?.lastError ? errorCodeOf(h.lastError, null) : null,
        lastCheckedAt: h?.lastCheckedAt ?? null,
        dexes: meta.dexes,
        vaultAvailable: Boolean(this.config.vaultFactory[key]?.trim()),
      };
    });
  }
}

/** Host only: RPC URLs often carry API keys in the path or query. */
function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid url";
  }
}

/** An error as text that is safe to store and show: RPC clients quote the URL they called, API key included (see redactSecrets). */
export function errorMessage(err: unknown): string {
  // SDK errors are read from their structured fields: their text in production is an encoded "run npx … to decode" line.
  if (isSolanaError(err)) return normalizeError(err).message;
  const raw = err instanceof Error ? ((err as Error & { shortMessage?: string }).shortMessage ?? err.message) : String(err);
  const msg = redactSecrets(raw.replace(/;?\s*Decode this error by running[\s\S]*$/i, ""));
  return msg.length > 500 ? `${msg.slice(0, 500)}…` : msg;
}
