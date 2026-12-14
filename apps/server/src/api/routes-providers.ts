import { CHAINS, ProviderSettingsUpdate, ProviderSettingsView, ProviderTestRequest, ProviderTestResult, type ChainKey } from "@diversify/shared";
import type { App } from "../app.ts";
import { loadConfig } from "../config.ts";
import { RPC_CHAINS, applyProviderSettings, maskKey, maskUrl, providerSettings, saveProviderSettings, validRpcUrl } from "../engine/providers.ts";
import { redactSecrets } from "../lib/redact.ts";
import { HttpError, requireOwner, type ZodApi } from "./http.ts";

/**
 * The provider settings of this installation (engine/providers.ts), for the owner to enter and check in the panel:
 *
 *   GET  /api/providers        what each setting is for, where its value comes from (environment, panel, default), masked
 *   PUT  /api/providers        save (owner only); takes effect at the next start
 *   POST /api/providers/test   one request to the provider with the given or the configured value (owner only); nothing is saved
 */

const KEYS = {
  jupiter: {
    field: "jupiterApiKey" as const,
    label: "Jupiter API key",
    purpose: "Solana swap quotes and routes. Without a key: one request every 2 s; with the free key: one a second.",
    freeTier: "Free tier available",
    getItAt: "https://portal.jup.ag",
  },
  uniswap: {
    field: "uniswapApiKey" as const,
    label: "Uniswap Trading API key",
    purpose: "Ethereum and BNB Chain swap quotes from Uniswap's router. Quotes are read-only until the Uniswap venue is turned on in Settings.",
    freeTier: "Free developer key",
    getItAt: "https://developers.uniswap.org/dashboard",
  },
  pyth: {
    field: "pythApiKey" as const,
    label: "Pyth (Hermes) API key",
    purpose: "A second reference price for tokenized stocks, besides the issuer's.",
    freeTier: "Key on request",
    getItAt: "https://docs.pyth.network/price-feeds",
  },
  coingecko: {
    field: "coingeckoApiKey" as const,
    label: "CoinGecko demo key",
    purpose: "Market-cap ranking of the trusted crypto universe; the keyless limits are enough for the daily sync.",
    freeTier: "Free demo key",
    getItAt: "https://www.coingecko.com/en/api",
  },
};

export function registerProviderRoutes(r: ZodApi, app: App): void {
  // The environment as it is, to tell what it set apart from what the panel saved.
  const env = () => loadConfig();

  const view = () => {
    const saved = providerSettings(app.store);
    const e = env();
    const enabled = RPC_CHAINS.filter((c) => app.chains.enabled(c));
    // RPC endpoints are the owner's data sources (settings.sources.rpc): they apply at once and win over DIVERSIFY_RPC_*.
    const own = app.store.getSettings().sources.rpc;
    const rpcItems = enabled.map((chain) => {
      const panel = own[chain] ?? [];
      const urls = app.chains.rpcUrls(chain, own);
      return {
        id: `rpc:${chain}`,
        kind: "rpc" as const,
        label: `${CHAINS[chain].name} RPC endpoints`,
        purpose: "Balances, deposits, sending and confirming. Several endpoints: when one rate-limits or refuses, the next is used.",
        source: panel.length ? ("panel" as const) : e.fromEnv.rpc[chain] ? ("env" as const) : urls.length ? ("default" as const) : ("none" as const),
        values: urls.map(maskUrl),
        required: true,
        freeTier: "Public endpoints work (rate-limited); free tiers of RPC providers are steadier",
        getItAt: "Any Solana/EVM RPC provider of your choice",
        effect: `DIVERSIFY_RPC_${chain.toUpperCase().replace("-", "_")}`,
      };
    });
    const keyItems = Object.entries(KEYS).map(([id, k]) => {
      const fromEnv = e.fromEnv[k.field];
      const value = fromEnv ? e[k.field] : saved[k.field];
      return {
        id,
        kind: "key" as const,
        label: k.label,
        purpose: k.purpose,
        source: fromEnv ? ("env" as const) : value ? ("panel" as const) : ("none" as const),
        values: value ? [maskKey(value)] : [],
        required: false,
        freeTier: k.freeTier,
        getItAt: k.getItAt,
        effect: `DIVERSIFY_${k.field.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`,
      };
    });
    // What the engine runs with now, against what it would start with: saved changes wait for a restart.
    const running = app.config;
    const wouldRun = applyProviderSettings(e, app.store);
    const restartRequired = wouldRun.pythApiKey !== running.pythApiKey || wouldRun.coingeckoApiKey !== running.coingeckoApiKey;
    return { items: [...rpcItems, ...keyItems], restartRequired };
  };

  r.get("/api/providers", { schema: { response: { 200: ProviderSettingsView } } }, async () => view());

  r.put("/api/providers", { schema: { body: ProviderSettingsUpdate, response: { 200: ProviderSettingsView } } }, async (req) => {
    requireOwner(req, "changing the provider settings");
    const rpc: Partial<Record<ChainKey, string[]>> = {};
    for (const [chain, urls] of Object.entries(req.body.rpc ?? {})) {
      if (!RPC_CHAINS.includes(chain as ChainKey)) throw new HttpError(400, "bad_chain", `Unknown chain ${chain}`);
      const bad = urls.find((u) => !validRpcUrl(u));
      if (bad) throw new HttpError(400, "bad_url", "An RPC endpoint must be an http(s) or wss URL");
      rpc[chain as ChainKey] = urls.map((u) => u.trim());
    }
    const { rpc: _rpc, ...keys } = req.body;
    saveProviderSettings(app.store, keys);
    // RPC endpoints go to the owner's data sources and apply at once (the chain's driver is rebuilt), as Settings › Data sources does.
    if (Object.keys(rpc).length) {
      const sources = app.store.getSettings().sources;
      const next = { ...sources.rpc };
      for (const [chain, urls] of Object.entries(rpc) as [ChainKey, string[]][]) {
        if (urls.length) next[chain] = urls;
        else delete next[chain];
        app.chains.reset(chain);
      }
      app.store.updateSettings({ sources: { ...sources, rpc: next } });
    }
    // The Jupiter key applies at once too: the running configuration takes it and the Solana driver is rebuilt with it.
    if ("jupiterApiKey" in keys) {
      const e2 = env();
      app.config.jupiterApiKey = e2.fromEnv.jupiterApiKey ? e2.jupiterApiKey : (providerSettings(app.store).jupiterApiKey ?? e2.jupiterApiKey);
      for (const c of RPC_CHAINS) if (CHAINS[c].kind === "solana") app.chains.reset(c);
    }
    // So does the Uniswap key: the EVM drivers are rebuilt with it.
    if ("uniswapApiKey" in keys) {
      const e2 = env();
      app.config.uniswapApiKey = e2.fromEnv.uniswapApiKey ? e2.uniswapApiKey : (providerSettings(app.store).uniswapApiKey ?? e2.uniswapApiKey);
      for (const c of RPC_CHAINS) if (CHAINS[c].kind === "evm") app.chains.reset(c);
    }
    // The values themselves never reach the log.
    app.bus.log(
      "warn",
      "security.providers",
      `Provider settings changed: ${[...Object.keys(rpc).map((c) => `rpc:${c}`), ...["jupiterApiKey", "uniswapApiKey", "pythApiKey", "coingeckoApiKey"].filter((k) => k in req.body)].join(", ")}`,
    );
    return view();
  });

  r.post("/api/providers/test", { schema: { body: ProviderTestRequest, response: { 200: ProviderTestResult } } }, async (req) => {
    requireOwner(req, "testing provider settings");
    const { id } = req.body;
    const e = env();
    const saved = providerSettings(app.store);
    const timed = async (target: string, run: () => Promise<Response>, ok: (res: Response) => Promise<boolean> = async (res) => res.ok) => {
      const started = Date.now();
      try {
        const res = await run();
        const good = await ok(res);
        return {
          target,
          ok: good,
          latencyMs: Date.now() - started,
          message: good
            ? "OK"
            : `HTTP ${res.status}${res.status === 401 || res.status === 403 ? " (the key is refused)" : res.status === 429 ? " (rate limited)" : ""}`,
        };
      } catch (err) {
        return { target, ok: false, latencyMs: null, message: redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 200) };
      }
    };
    const signal = () => AbortSignal.timeout(8_000);
    if (id.startsWith("rpc:")) {
      const chain = id.slice(4) as ChainKey;
      if (!RPC_CHAINS.includes(chain)) throw new HttpError(400, "bad_chain", `Unknown chain ${chain}`);
      const urls = req.body.value ? [req.body.value] : app.chains.rpcUrls(chain);
      if (req.body.value && !validRpcUrl(req.body.value)) throw new HttpError(400, "bad_url", "An RPC endpoint must be an http(s) URL");
      const method = CHAINS[chain].kind === "solana" ? "getSlot" : "eth_blockNumber";
      const results = [];
      for (const url of urls.filter((u) => u.startsWith("http"))) {
        results.push(
          await timed(
            maskUrl(url),
            () =>
              fetch(url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
                signal: signal(),
              }),
            async (res) => res.ok && !("error" in ((await res.json().catch(() => ({ error: true }))) as object)),
          ),
        );
      }
      return { id, ok: results.length > 0 && results.every((r) => r.ok), results };
    }
    const k = KEYS[id as keyof typeof KEYS];
    if (!k) throw new HttpError(400, "bad_provider", `Unknown provider ${id}`);
    const key = req.body.value ?? (e.fromEnv[k.field] ? e[k.field] : saved[k.field]);
    if (!key) throw new HttpError(400, "not_set", `${k.label} is not set`, "Enter a key to test it.");
    const result =
      id === "jupiter"
        ? await timed("api.jup.ag", () =>
            fetch(
              "https://api.jup.ag/swap/v1/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=1000000",
              {
                headers: { "x-api-key": key },
                signal: signal(),
              },
            ),
          )
        : id === "uniswap"
          ? await timed("trade-api.gateway.uniswap.org", () =>
              fetch("https://trade-api.gateway.uniswap.org/v1/quote", {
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
                signal: signal(),
              }),
            )
          : id === "pyth"
            ? await timed("hermes", () =>
                fetch(`${e.pythUrl ?? "https://pyth.dourolabs.app/hermes"}/v2/price_feeds?query=AAPL&asset_type=equity`, {
                  headers: { authorization: `Bearer ${key}` },
                  signal: signal(),
                }),
              )
            : await timed("coingecko", () => fetch("https://api.coingecko.com/api/v3/ping", { headers: { "x-cg-demo-api-key": key }, signal: signal() }));
    return { id, ok: result.ok, results: [result] };
  });
}
