import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanSources,
  defaultSources,
  explorerName,
  explorerPresetId,
  explorerPresets,
  explorerUrl,
  RpcTestResult,
  setExplorerOverrides,
  Settings,
  SourcesPatch,
} from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiKeyAllowed, buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { EvmDriver } from "../src/chains/evm/driver.ts";
import { loadConfig } from "../src/config.ts";

const ADDR = "0x1111111111111111111111111111111111111111";
const SECRET_RPC = "https://eth-mainnet.example.com/v2/SECRET-API-KEY";

describe("explorerUrl overrides", () => {
  afterEach(() => setExplorerOverrides({}));

  it("uses the built-in explorer until the owner sets one, then every call site follows", () => {
    expect(explorerUrl("ethereum", "tx", "0xabc")).toBe("https://etherscan.io/tx/0xabc");
    setExplorerOverrides({
      ethereum: { tx: "http://localhost:5100/tx/{}", address: "http://localhost:5100/address/{}", token: "http://localhost:5100/address/{}" },
    });
    expect(explorerUrl("ethereum", "tx", "0xabc")).toBe("http://localhost:5100/tx/0xabc");
    expect(explorerUrl("ethereum", "token", ADDR)).toBe(`http://localhost:5100/address/${ADDR}`);
    expect(explorerUrl("bsc", "tx", "0xabc")).toBe("https://bscscan.com/tx/0xabc");
    expect(explorerName("ethereum")).toBe("Otterscan (local)");
    expect(explorerName("bsc")).toBe("BscScan");
    setExplorerOverrides({});
    expect(explorerUrl("ethereum", "tx", "0xabc")).toBe("https://etherscan.io/tx/0xabc");
  });

  it("names a custom explorer by its host and ignores the simulator and unknown chains", () => {
    const t = { tx: "https://scan.my.example/tx/{}", address: "https://scan.my.example/a/{}", token: "https://scan.my.example/t/{}" };
    setExplorerOverrides({ solana: t, mock: t, nonsense: t } as never);
    expect(explorerName("solana")).toBe("scan.my.example");
    expect(explorerUrl("mock", "tx", "x")).toBe("#tx/x");
    expect(explorerPresetId("solana", t)).toBe("custom");
  });

  it("does not let the value rewrite the template", () => {
    setExplorerOverrides({ solana: { tx: "https://x.example/{}", address: "https://x.example/{}", token: "https://x.example/{}" } });
    expect(explorerUrl("solana", "tx", "$&$1")).toBe("https://x.example/$&$1");
  });

  it("offers a built-in first and recognises each preset by its templates", () => {
    for (const chain of ["ethereum", "bsc", "solana", "sepolia", "bsc-testnet", "solana-devnet"] as const) {
      const presets = explorerPresets(chain);
      expect(presets[0]!.id).toBe("default");
      for (const p of presets) expect(explorerPresetId(chain, p.templates)).toBe(p.id);
    }
    expect(explorerPresets("solana").map((p) => p.name)).toEqual(["Solscan", "SolanaFM", "Solana Explorer"]);
    expect(explorerPresets("ethereum").map((p) => p.id)).toEqual(["default", "blockscout", "blockscout-local", "otterscan-local"]);
    expect(explorerPresets("mock")).toEqual([]);
  });
});

describe("sources validation", () => {
  const tpl = (url: string) => ({ tx: url, address: url, token: url });
  const explorer = (url: string) => SourcesPatch.safeParse({ explorers: { ethereum: tpl(url) } }).success;

  it("accepts https, and http only for local hosts, with {} in the explorer template", () => {
    expect(explorer("https://eth.blockscout.com/tx/{}")).toBe(true);
    expect(explorer("http://localhost:4000/tx/{}")).toBe(true);
    expect(explorer("http://127.0.0.1:4000/tx/{}")).toBe(true);
    expect(explorer("http://192.168.1.20/tx/{}")).toBe(true);
    expect(explorer("http://[::1]:5100/tx/{}")).toBe(true);
    expect(explorer("http://blockscout:4000/tx/{}")).toBe(true);
    expect(explorer("http://my-node.local/tx/{}")).toBe(true);
    expect(explorer("https://eth.blockscout.com/tx/{}?x=1")).toBe(true);
  });

  it("rejects remote http, other schemes, a missing {}, credentials and stray braces", () => {
    expect(explorer("http://etherscan.io/tx/{}")).toBe(false);
    expect(explorer("http://8.8.8.8/tx/{}")).toBe(false);
    expect(explorer("javascript:alert({})")).toBe(false);
    expect(explorer("ftp://example.com/{}")).toBe(false);
    expect(explorer("https://etherscan.io/tx/")).toBe(false);
    expect(explorer("https://user:pass@etherscan.io/tx/{}")).toBe(false);
    expect(explorer("https://etherscan.io/tx/{hash}")).toBe(false);
    expect(explorer("https://{}.example.com/")).toBe(false);
    expect(explorer("not a url {}")).toBe(false);
  });

  it("checks custom checkers for {address} and known placeholders only", () => {
    const checker = (urlTemplate: string) => SourcesPatch.safeParse({ checkers: { disabled: [], custom: [{ id: "c1", name: "Mine", urlTemplate }] } }).success;
    expect(checker("https://check.example/{chainId}/{address}")).toBe(true);
    expect(checker("https://check.example/{chain}?token={address}")).toBe(true);
    expect(checker("http://localhost:9000/{address}")).toBe(true);
    expect(checker("https://check.example/{chainId}")).toBe(false);
    expect(checker("https://check.example/{token}/{address}")).toBe(false);
    expect(checker("http://check.example/{address}")).toBe(false);
    expect(SourcesPatch.safeParse({ checkers: { disabled: ["nope"], custom: [] } }).success).toBe(false);
  });

  it("needs {prompt} for a custom AI assistant", () => {
    const ai = (target: string, customTemplate: string | null) => SourcesPatch.safeParse({ aiAssistant: { target, customTemplate } }).success;
    expect(ai("claude", null)).toBe(true);
    expect(ai("custom", "http://localhost:3000/?q={prompt}")).toBe(true);
    expect(ai("custom", null)).toBe(false);
    expect(ai("custom", "https://ai.example/?q=")).toBe(false);
    expect(ai("gemini", null)).toBe(false);
  });

  it("validates RPC URLs and per-chain limits", () => {
    const rpc = (urls: string[], chain = "ethereum") => SourcesPatch.safeParse({ rpc: { [chain]: urls } }).success;
    expect(rpc([SECRET_RPC, "http://localhost:8545"])).toBe(true);
    expect(rpc(["http://node.example.com:8545"])).toBe(false);
    expect(rpc(["wss://node.example.com"])).toBe(false);
    expect(rpc(["https://{}"])).toBe(false);
    expect(rpc(Array.from({ length: 6 }, (_, i) => `https://n${i}.example.com`))).toBe(false);
    expect(rpc(["https://n.example.com"], "mock")).toBe(false);
  });

  it("drops built-in explorers, empty and repeated RPC lists", () => {
    const cleaned = cleanSources({
      explorers: { ethereum: explorerPresets("ethereum")[0]!.templates, bsc: tpl("https://bsc.example/tx/{}") },
      rpc: { ethereum: ["https://a.example", "https://a.example", "https://b.example"], bsc: [] },
    });
    expect(Object.keys(cleaned.explorers!)).toEqual(["bsc"]);
    expect(cleaned.rpc).toEqual({ ethereum: ["https://a.example", "https://b.example"] });
    expect(Settings.shape.sources.safeParse(defaultSources()).success).toBe(true);
  });
});

let dir: string;
let app: App;
let server: FastifyInstance;
let rpcServer: Server | null = null;

async function boot(env: Record<string, string> = {}) {
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,ethereum,bsc", DIVERSIFY_AUTH: "none", ...env }));
  server = await buildServer(app);
}

async function call<T = unknown>(
  method: "GET" | "POST" | "PATCH",
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

function addKey(scope: "read" | "admin", secret: string) {
  app.store.db
    .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(secret, "agent", scope, createHash("sha256").update(secret).digest("hex"), new Date().toISOString());
  return { authorization: `Bearer ${secret}` };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-sources-"));
  await boot();
});
afterEach(async () => {
  await server.close();
  app.stop();
  rpcServer?.close();
  rpcServer = null;
  setExplorerOverrides({});
  rmSync(dir, { recursive: true, force: true });
});

describe("RPC precedence and driver reset", () => {
  it("prefers the owner's endpoints over DIVERSIFY_RPC_* over the defaults", async () => {
    expect(app.chains.rpcUrls("ethereum")).toEqual(["https://ethereum-rpc.publicnode.com"]);
    await server.close();
    app.stop();
    await boot({ DIVERSIFY_RPC_ETHEREUM: "https://env.example/rpc" });
    expect(app.chains.rpcUrls("ethereum")).toEqual(["https://env.example/rpc"]);
    expect(app.chains.status().find((c) => c.key === "ethereum")?.rpcHost).toBe("env.example");

    const res = await call("PATCH", "/api/settings/sources", { rpc: { ethereum: ["http://localhost:8545", "https://own.example/rpc"] } });
    expect(res.status).toBe(200);
    expect(app.chains.rpcUrls("ethereum")).toEqual(["http://localhost:8545", "https://own.example/rpc"]);
    expect(app.chains.rpcUrls("bsc")).toEqual(["https://bsc-rpc.publicnode.com", "https://bsc-dataseed.bnbchain.org"]);
    expect(app.chains.status().find((c) => c.key === "ethereum")?.rpcHost).toBe("localhost:8545");

    // Clearing the list falls back to the environment again.
    await call("PATCH", "/api/settings/sources", { rpc: {} });
    expect(app.chains.rpcUrls("ethereum")).toEqual(["https://env.example/rpc"]);
  });

  it("rebuilds only the chain whose endpoints changed", async () => {
    const eth = app.chains.get("ethereum");
    const bsc = app.chains.get("bsc");
    expect(eth).toBeInstanceOf(EvmDriver);
    expect(app.chains.get("ethereum")).toBe(eth);

    expect((await call("PATCH", "/api/settings/sources", { rpc: { ethereum: ["http://localhost:8545"] } })).status).toBe(200);
    expect(app.chains.get("ethereum")).not.toBe(eth);
    expect(app.chains.get("bsc")).toBe(bsc);
    const rebuilt = app.chains.get("ethereum");

    // Saving the same endpoints again changes nothing.
    await call("PATCH", "/api/settings/sources", { rpc: { ethereum: ["http://localhost:8545"] } });
    expect(app.chains.get("ethereum")).toBe(rebuilt);
    // Unrelated parts of the sources do not touch drivers either.
    await call("PATCH", "/api/settings/sources", { aiAssistant: { target: "claude", customTemplate: null } });
    expect(app.chains.get("ethereum")).toBe(rebuilt);
  });
});

describe("saving data sources", () => {
  it("stores them, applies the explorers at once and again after a restart, and audits without leaking URLs", async () => {
    const t = { tx: "http://localhost:5100/tx/{}", address: "http://localhost:5100/address/{}", token: "http://localhost:5100/address/{}" };
    const res = await call<Settings>("PATCH", "/api/settings/sources", {
      explorers: { ethereum: t, bsc: explorerPresets("bsc")[0]!.templates },
      rpc: { ethereum: [SECRET_RPC] },
      checkers: { disabled: ["tokensniffer"], custom: [{ id: "c1", name: "Mine", urlTemplate: "https://check.example/{chainId}/{address}" }] },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.sources.explorers).toEqual({ ethereum: t });
    expect(res.body.sources.rpc.ethereum).toEqual([SECRET_RPC]);
    expect(res.body.sources.checkers.disabled).toEqual(["tokensniffer"]);
    expect(explorerUrl("ethereum", "tx", "0xabc")).toBe("http://localhost:5100/tx/0xabc");
    expect((await call<Settings>("GET", "/api/settings")).body.sources.aiAssistant).toEqual({ target: "chatgpt", customTemplate: null });

    const audit = app.store.listEvents({ type: "settings.audit", limit: 10 });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.data).toMatchObject({ changed: ["explorers", "checkers", "rpc"], rpcHosts: { ethereum: ["eth-mainnet.example.com"] } });
    expect(JSON.stringify(audit)).not.toContain("SECRET-API-KEY");

    await server.close();
    app.stop();
    setExplorerOverrides({});
    await boot();
    expect(explorerUrl("ethereum", "tx", "0xabc")).toBe("http://localhost:5100/tx/0xabc");
    expect(app.chains.rpcUrls("ethereum")).toEqual([SECRET_RPC]);
  });

  it("rejects invalid sources and leaves the saved ones alone", async () => {
    expect((await call("PATCH", "/api/settings/sources", { rpc: { ethereum: ["http://node.example.com"] } })).status).toBe(400);
    expect(
      (
        await call("PATCH", "/api/settings/sources", {
          explorers: { ethereum: { tx: "https://x.example/", address: "https://x.example/{}", token: "https://x.example/{}" } },
        })
      ).status,
    ).toBe(400);
    expect((await call<Settings>("GET", "/api/settings")).body.sources).toEqual(defaultSources());
    expect(app.store.listEvents({ type: "settings.audit", limit: 10 })).toHaveLength(0);
  });

  it("reads settings saved before sources existed", async () => {
    app.store.setKv("settings", { tradingMode: "paper", killSwitch: false });
    expect((await call<Settings>("GET", "/api/settings")).body.sources).toEqual(defaultSources());
  });
});

describe("data sources are owner-only", () => {
  it("keeps API keys out of the endpoints, whatever their scope", async () => {
    const admin = addKey("admin", "acr_admin");
    const read = addKey("read", "acr_read");
    for (const [method, url, body] of [
      ["PATCH", "/api/settings/sources", { rpc: { ethereum: ["https://evil.example"] } }],
      ["POST", "/api/settings/sources/rpc-test", { chain: "ethereum", url: "http://127.0.0.1:9" }],
    ] as const) {
      for (const key of [admin, read]) expect((await call(method, url, body, key)).status, `${method} ${url}`).toBe(403);
    }
    expect(app.chains.rpcUrls("ethereum")).toEqual(["https://ethereum-rpc.publicnode.com"]);

    for (const scope of ["admin", "read", "control"] as const) {
      expect(apiKeyAllowed(scope, "PATCH", "/api/settings/sources")).toBe(false);
      expect(apiKeyAllowed(scope, "POST", "/api/settings/sources/rpc-test")).toBe(false);
      expect(apiKeyAllowed(scope, "GET", "/api/settings")).toBe(true);
    }
  });

  it("ignores sources sent through the general settings patch", async () => {
    const admin = addKey("admin", "acr_admin");
    const res = await call<Settings>(
      "PATCH",
      "/api/settings",
      { maxDepositAgeSec: 600, sources: { ...defaultSources(), rpc: { ethereum: ["https://evil.example"] } } },
      admin,
    );
    expect(res.status).toBe(200);
    expect(res.body.maxDepositAgeSec).toBe(600);
    expect(app.chains.rpcUrls("ethereum")).toEqual(["https://ethereum-rpc.publicnode.com"]);
  });

  it("shows API keys where the RPC points, not the key inside the URL", async () => {
    await call("PATCH", "/api/settings/sources", { rpc: { ethereum: [SECRET_RPC, "http://localhost:8545"] } });
    const own = await call<Settings>("GET", "/api/settings");
    expect(own.body.sources.rpc.ethereum).toEqual([SECRET_RPC, "http://localhost:8545"]);
    const seen = await call<Settings>("GET", "/api/settings", undefined, addKey("read", "acr_read"));
    expect(seen.body.sources.rpc.ethereum).toEqual(["https://eth-mainnet.example.com/***", "http://localhost:8545"]);
    expect(JSON.stringify(seen.body)).not.toContain("SECRET-API-KEY");
  });
});

/** A JSON-RPC node that answers from a table of method -> result. */
async function fakeNode(results: Record<string, unknown>): Promise<string> {
  rpcServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const { id, method } = JSON.parse(raw) as { id: number; method: string };
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          method in results ? { jsonrpc: "2.0", id, result: results[method] } : { jsonrpc: "2.0", id, error: { code: -32601, message: "no such method" } },
        ),
      );
    });
  });
  await new Promise<void>((resolve) => rpcServer!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(rpcServer!.address() as AddressInfo).port}`;
}

describe("RPC test endpoint", () => {
  const test = (chain: string, url: string) => call<RpcTestResult>("POST", "/api/settings/sources/rpc-test", { chain, url });

  it("reports block height and latency of a healthy EVM node, without saving anything", async () => {
    const url = await fakeNode({ eth_chainId: "0x1", eth_blockNumber: "0x1312d00" });
    const res = await test("ethereum", url);
    expect(res.status).toBe(200);
    expect(RpcTestResult.safeParse(res.body).success).toBe(true);
    expect(res.body).toMatchObject({ ok: true, blockHeight: "20000000", error: null });
    expect(res.body.latencyMs).toBeGreaterThanOrEqual(0);
    expect(app.store.getSettings().sources.rpc).toEqual({});
  });

  it("catches an endpoint for the wrong network", async () => {
    const url = await fakeNode({ eth_chainId: "0xaa36a7", eth_blockNumber: "0x10" });
    const res = await test("ethereum", url);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toContain("Wrong network");
  });

  it("probes Solana and checks its cluster", async () => {
    const url = await fakeNode({ getGenesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d", getBlockHeight: 345_000_000 });
    expect((await test("solana", url)).body).toMatchObject({ ok: true, blockHeight: "345000000" });
    const wrong = await test("solana-devnet", url);
    expect(wrong.body.ok).toBe(false);
    expect(wrong.body.error).toContain("Wrong network");
  });

  it("explains a node that is down or is not JSON-RPC, and refuses unsafe URLs", async () => {
    const url = await fakeNode({});
    expect((await test("ethereum", url)).body).toMatchObject({ ok: false, blockHeight: null });
    rpcServer!.close();
    rpcServer = null;
    const down = await test("ethereum", url);
    expect(down.body.ok).toBe(false);
    expect(down.body.error).toMatch(/Cannot connect/);
    expect((await test("ethereum", "http://node.example.com")).status).toBe(400);
    expect((await test("mock", "http://127.0.0.1:9")).status).toBe(400);
  });
});
