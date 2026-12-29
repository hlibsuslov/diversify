#!/usr/bin/env node
/**
 * The API and the built panel over a seeded data directory, on loopback, without the engine's loops and without a network: DexScreener
 * and DefiLlama answer with the stored prices after `--latency` ms, every other address fails (docs/design/data-speed.md).
 *
 *   node scripts/data-speed/serve.mjs <data dir> [--port=8941] [--latency=300] [--prices=fresh|stale]
 *
 * GET /api/portfolio and the like are then measured with measure.mjs. Prints one line per request: ms, bytes, path.
 */
import { createApp } from "../../apps/server/src/app.ts";
import { buildServer } from "../../apps/server/src/api/http.ts";
import { loadConfig } from "../../apps/server/src/config.ts";

const dir = process.argv[2];
const flag = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
if (!dir || dir.startsWith("--")) {
  console.error("node scripts/data-speed/serve.mjs <data dir> [--port=8941] [--latency=300] [--prices=fresh|stale]");
  process.exit(2);
}
const latency = Number(flag("latency", 300));
let app;
const outgoing = {};
let told = "{}";
const priceOf = (chain, address) => app.store.db.prepare("SELECT price_usd FROM tokens WHERE chain = ? AND address = ?").get(chain, address)?.price_usd;
globalThis.fetch = async (input) => {
  const url = String(input?.url ?? input);
  const host = URL.canParse(url) ? new URL(url).host : url;
  outgoing[host] = (outgoing[host] ?? 0) + 1;
  await new Promise((resolve) => setTimeout(resolve, latency));
  const llama = /coins\.llama\.fi\/prices\/current\/([^?]+)/.exec(url);
  if (llama) {
    const coins = {};
    for (const coin of decodeURIComponent(llama[1]).split(",")) {
      const [chain, address] = coin.split(":");
      const price = priceOf(chain, address);
      if (price) coins[coin] = { price, decimals: 9, symbol: "T", timestamp: Math.floor(Date.now() / 1000), confidence: 0.99 };
    }
    return new Response(JSON.stringify({ coins }), { headers: { "content-type": "application/json" } });
  }
  const m = /dexscreener\.com\/tokens\/v1\/(\w+)\/([^?]+)/.exec(url);
  if (!m) throw new TypeError("fetch failed");
  const pairs = m[2].split(",").flatMap((address) => {
    const priceUsd = priceOf(m[1], address);
    if (!priceUsd) return [];
    const token = { address, symbol: "T", name: "T" };
    return [
      {
        chainId: m[1],
        dexId: "x",
        url: "https://dexscreener.com/x",
        pairAddress: address,
        baseToken: token,
        quoteToken: { address: "usd", symbol: "USDC", name: "USDC" },
        priceUsd: String(priceUsd),
        liquidity: { usd: 2e6 },
        volume: { h24: 5e5 },
        priceChange: { h24: 1 },
      },
    ];
  });
  return new Response(JSON.stringify(pairs), { headers: { "content-type": "application/json" } });
};

const port = flag("port", "8941");
app = await createApp(
  loadConfig({
    DIVERSIFY_DATA_DIR: dir,
    DIVERSIFY_PORT: port,
    DIVERSIFY_CHAINS: "solana,bsc",
    DIVERSIFY_AUTH: "none",
    DIVERSIFY_WEB_DIR: flag("web", "apps/web/dist"),
  }),
);
// The market service keeps held tokens fresh every 5 minutes while the engine runs; here their age is set once.
const at = flag("prices", "fresh") === "fresh" ? Date.now() + 3_600_000 : Date.now() - 600_000;
app.store.db.prepare("UPDATE tokens SET market = json_set(market, '$.updatedAt', ?) WHERE market IS NOT NULL").run(new Date(at).toISOString());
const server = await buildServer(app);
server.addHook("onResponse", async (req, reply) => {
  if (req.url.startsWith("/api/")) console.log(`${reply.elapsedTime.toFixed(0)} ms\t${reply.getHeader("content-length") ?? "-"}\t${req.url}`);
});
// The panel asks for the vault first. A password for made-up data; no wallet here has a key.
await server.inject({ method: "POST", url: `/api/vault/${app.vault.initialized ? "unlock" : "init"}`, payload: { password: "synthetic data only" } });
await server.listen({ host: "127.0.0.1", port: Number(port) });
console.log(`ready http://127.0.0.1:${port}`);
// Requests to the outside so far, by host.
setInterval(() => {
  const line = JSON.stringify(outgoing);
  if (line === told) return;
  told = line;
  console.log(`outgoing ${line}`);
}, 1_000);
