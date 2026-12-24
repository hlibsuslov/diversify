import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { Client, type ClientOptions } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Each test starts the whole server as a process of its own: seconds, more when the computer is busy.
vi.setConfig({ testTimeout: 20_000 });
import { createTools } from "../src/tools.ts";
import { overviewFixture } from "./helpers.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const whoami = {
  kind: "apikey",
  scope: "read",
  permissions: { read: true, control: false, manageStrategies: false, trade: false, transfer: false, withdraw: false },
  vaultUnlocked: true,
  tradingMode: "paper",
  killSwitch: false,
};

let api: Server;
beforeAll(async () => {
  api = createServer((req, res) => {
    const body = { "/api/overview": overviewFixture, "/api/whoami": whoami }[req.url ?? ""];
    if (req.url === "/api/strategies") {
      res.writeHead(409, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "state", message: `upstream said ${req.headers.authorization}` }));
    }
    const answer = () => {
      res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(body ?? { error: "not_found", message: "no route" }));
    };
    if (req.url === "/api/overview") setTimeout(answer, 300);
    else answer();
  });
  await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
});
afterAll(() => api.close());

/** The server as a client starts it: a process of its own, talking over stdio. */
async function start(options: ClientOptions) {
  const client = new Client({ name: "test", version: "0" }, options);
  const env = { PATH: process.env.PATH ?? "", DIVERSIFY_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`, DIVERSIFY_API_KEY: "k" };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [MAIN], env, stderr: "ignore" }));
  return client;
}

describe("diversify mcp serve", () => {
  it("serves with the key saved under a profile, and stdout carries the protocol alone", async () => {
    const folder = mkdtempSync(join(tmpdir(), "mcp-serve-"));
    const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const profiles = { bot: { url, credential: { kind: "key", key: "k" } } };
    writeFileSync(join(folder, "credentials.json"), JSON.stringify({ version: 1, current: null, engines: {}, profiles }), { mode: 0o600 });
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const env = { PATH: process.env.PATH ?? "", DIVERSIFY_CONFIG_DIR: folder };
    const ask = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_overview", arguments: {} } },
    ];
    try {
      const child = spawn(process.execPath, [cli, "mcp", "serve", "--profile", "bot"], { env, stdio: ["pipe", "pipe", "pipe"] });
      child.stdin.end(ask.map((m) => `${JSON.stringify(m)}\n`).join(""));
      const [out, err, code] = await Promise.all([text(child.stdout), text(child.stderr), new Promise((done) => child.on("exit", done))]);
      const answers = out
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(answers.map((a) => a.id)).toEqual([1, 2]);
      expect(answers[1].result.structuredContent).toMatchObject({ tradingMode: "paper" });
      expect(err).toContain("with a read key (profile bot)");
      expect(code).toBe(0);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("both protocol versions over stdio", () => {
  it.each<[string, ClientOptions, string]>([
    ["a client from before 2026", {}, "2025-11-25"],
    ["a current client", { versionNegotiation: { mode: "auto" } }, "2026-07-28"],
  ])("%s sees the key's tools, calls one, and has unknown arguments refused", async (_who, options, version) => {
    const client = await start(options);
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe(version);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(
        createTools()
          .filter((t) => t.scope === "read")
          .map((t) => t.name)
          .sort(),
      );
      expect(tools.every((t) => t.inputSchema.type === "object" && t.inputSchema.additionalProperties === false)).toBe(true);
      expect((await client.callTool({ name: "get_overview", arguments: {} })).structuredContent).toMatchObject({ tradingMode: "paper" });
      const extra = await client.callTool({ name: "get_overview", arguments: { verbose: true } });
      expect(extra.isError).toBe(true);
      expect(extra.structuredContent).toMatchObject({ error: { code: "invalid_arguments", retryable: false } });
    } finally {
      await client.close();
    }
  });
});

/** What a script gets that writes its requests and closes stdin at once. */
async function piped(...messages: object[]) {
  const env = {
    PATH: process.env.PATH ?? "",
    DIVERSIFY_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    DIVERSIFY_API_KEY: "SECRETKEYabc123def456",
  };
  const child = spawn(process.execPath, [MAIN], { env });
  let [out, err] = ["", ""];
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const init = { id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } } };
  child.stdin.end([init, { method: "notifications/initialized" }, ...messages].map((m) => `${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`).join(""));
  const code = await new Promise((done) => child.on("close", done));
  const answers = out
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { id: number; result?: { structuredContent?: object }; error?: { message: string } });
  return { code, answers, out, err };
}

describe("stdin that closes early", () => {
  it("gets every answer first, and no answer or error shows the key", async () => {
    const { code, answers, out, err } = await piped(
      { id: 2, method: "tools/call", params: { name: "get_overview", arguments: {} } },
      { id: 3, method: "resources/read", params: { uri: "diversify://strategies" } },
      { id: 4 },
    );
    expect(code).toBe(0);
    expect(answers.find((a) => a.id === 2)?.result?.structuredContent).toMatchObject({ tradingMode: "paper" });
    expect(answers.find((a) => a.id === 3)?.error?.message).toContain("[redacted]");
    expect(out + err).not.toContain("SECRETKEY");
    expect(err.split("\n").every((l) => l.length < 400)).toBe(true);
  });
});
