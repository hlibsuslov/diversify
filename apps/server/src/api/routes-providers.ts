import { CHAINS, ProviderSettingsUpdate, ProviderSettingsView, ProviderTestRequest, ProviderTestResult, type ChainKey } from "@diversify/shared";
import type { App } from "../app.ts";
import { loadConfig } from "../config.ts";
import { KEY_PROVIDERS, type KeyField, type KeyProbe, keyProvider } from "../engine/key-providers.ts";
import { RPC_CHAINS, applyProviderSettings, maskKey, maskUrl, providerSettings, saveProviderSettings, validRpcUrl } from "../engine/providers.ts";
import { redactSecrets } from "../lib/redact.ts";
import { HttpError, requireOwner, type ZodApi } from "./request.ts";

/**
 * The provider settings of this installation (engine/providers.ts), for the owner to enter and check in the panel:
 *
 *   GET  /api/providers        what each setting is for, where its value comes from (environment, panel, default), masked
 *   PUT  /api/providers        save (owner only); each setting says whether it applies at once or at the next start
 *   POST /api/providers/test   one request to the provider with the given or the configured value (owner only); nothing is saved
 */

/** A key's test, its answer read as the engine would: one it can't use fails the test, though the provider took the key. */
async function judged<T extends { ok: boolean; message: string }>(probe: KeyProbe, ask: (read: (res: Response) => Promise<boolean>) => Promise<T>): Promise<T> {
  let problem: string | null = null;
  const result = await ask(async (res) => {
    if (res.ok && probe.unreadable)
      problem = probe.unreadable(
        await res.json().catch((err: unknown) => {
          // Not JSON is an answer the engine can't read; a body that never came is a failed request.
          if (err instanceof SyntaxError) return null;
          throw err;
        }),
      );
    return res.ok;
  });
  return problem === null ? result : { ...result, ok: false, message: problem };
}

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
        applies: "now" as const,
      };
    });
    const keyItems = KEY_PROVIDERS.map((k) => {
      const fromEnv = e.fromEnv[k.field];
      const value = fromEnv ? e[k.field] : saved[k.field];
      return {
        id: k.id,
        kind: "key" as const,
        label: k.label,
        purpose: k.purpose,
        source: fromEnv ? ("env" as const) : value ? ("panel" as const) : ("none" as const),
        values: value ? [maskKey(value)] : [],
        required: false,
        freeTier: k.freeTier,
        getItAt: k.getItAt,
        effect: k.env,
        applies: k.applies === "restart" ? ("restart" as const) : ("now" as const),
        unlocks: { role: k.unlocks.role, chains: [...k.unlocks.chains] },
        ...("venue" in k && { venue: k.venue }),
      };
    });
    // What the engine runs with now, against what it would start with: only a key read at start can differ (the others are handed over on save).
    const running = app.config;
    const wouldRun = applyProviderSettings(e, app.store);
    const restartRequired = KEY_PROVIDERS.some((k) => k.applies === "restart" && wouldRun[k.field] !== running[k.field]);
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
    // A key goes by its provider's id (`keys`) or by its field (the four older ones): either way it ends up as one patch of fields.
    const { rpc: _rpc, keys: byId = {}, ...byField } = req.body;
    const patch: Partial<Record<KeyField, string | null>> = { ...byField };
    for (const [id, value] of Object.entries(byId)) {
      const provider = keyProvider(id);
      if (!provider) throw new HttpError(400, "bad_provider", `Unknown provider ${id}`);
      patch[provider.field] = value;
    }
    saveProviderSettings(app.store, patch);
    // RPC endpoints go to the owner's data sources and apply at once (the chain's driver is rebuilt), as Settings › Networks & keys does.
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
    // A key that applies at once: the running configuration takes the value (the environment's, else the one just saved), then the provider hands it to what uses it.
    const touched = KEY_PROVIDERS.filter((k) => k.field in patch);
    if (touched.some((k) => k.applies !== "restart")) {
      const next = applyProviderSettings(env(), app.store);
      for (const k of touched) {
        if (k.applies === "restart") continue;
        app.config[k.field] = next[k.field];
        k.applies(app);
      }
    }
    // The values themselves never reach the log.
    app.bus.log(
      "warn",
      "security.providers",
      `Provider settings changed: ${[...Object.keys(rpc).map((c) => `rpc:${c}`), ...touched.map((k) => k.field)].join(", ")}`,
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
    const k = keyProvider(id);
    if (!k) throw new HttpError(400, "bad_provider", `Unknown provider ${id}`);
    const key = req.body.value ?? (e.fromEnv[k.field] ? e[k.field] : saved[k.field]);
    if (!key) throw new HttpError(400, "not_set", `${k.label} is not set`, "Enter a key to test it.");
    const probe = k.probe(key, { pythUrl: e.pythUrl });
    const result = await judged(probe, (read) => timed(probe.target, () => fetch(probe.url, { ...probe.init, signal: signal() }), read));
    return { id, ok: result.ok, results: [result] };
  });
}
